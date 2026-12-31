import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash } from 'crypto';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { effectivePermissionsForUser } from '../auth/rbac';
import { computeStockAlertState } from '../inventory/stock-alerts';
import { sweepSoldOutOneOffs } from '../common/one-off';
import { cashWork } from '../receivables/cash-work';
import { PAPERS, PAPER_DAYS, daysUntil, paperWarnings } from '../transport/transport-links';
import { isAreaStock } from '../common/stock-units';
import { stockText } from '../common/stone-view';

type Work = {
  title: string; message: string; entityType: string; entityId: string; href: string;
  targetUserId?: string | null; targetRole?: string; targetPermission?: string;
  priority?: string; dueAt?: Date | null; actionLabel: string;
};

/** Database-backed inbox projector. Source scans heal missed action events. The transaction
 * advisory lock prevents duplicate work across API replicas; a failed scan cannot resolve tasks. */
@Injectable()
export class NotificationsWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  lastSuccessAt: Date | null = null;
  lastError: string | null = null;
  constructor(private prisma: PrismaService, private moduleRef: ModuleRef) {}
  onModuleInit() {
    if (process.env.NOTIFICATIONS_WORKER_DISABLED === '1') return;
    this.timer = setInterval(() => void this.tick(), 60000);
    this.timer.unref();
    void this.tick();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      // A short lease row replaces the old single 60 second transaction: replicas
      // still never run the projection twice at once, but each batch commits on its own.
      if (await this.acquireLease()) {
        try { await this.runCycle(); } finally { await this.releaseLease(); }
        this.lastSuccessAt = new Date(); this.lastError = null;
      }
    } catch (error) {
      this.lastError = (error as Error).message;
      this.logger.error('Notification projection failed; existing work preserved; retry in 60 seconds', (error as Error).stack);
    } finally {
      // Delivery must continue even if a business-source query is temporarily broken.
      try { await this.deliver(); } catch (error) { this.logger.error('Notification delivery cycle failed; retry in 60 seconds', (error as Error).stack); }
      this.running = false;
    }
  }

  private static readonly LEASE_KEY = 'system:notification-worker';
  private static readonly CYCLE_BUDGET_MS = 40000;
  private sourceCursor = 0;

  /** Takes the worker lease for 5 minutes (a crashed worker frees itself). Uses the heartbeat row's dueAt. */
  private async acquireLease(): Promise<boolean> {
    const now = new Date();
    await this.prisma.notification.upsert({ where: { taskKey: NotificationsWorker.LEASE_KEY },
      create: { id: 'notification-worker-heartbeat', taskKey: NotificationsWorker.LEASE_KEY, title: 'Notification service', message: 'Healthy', type: 'system_heartbeat', status: 'resolved', deliveredAt: now, reconciledAt: now },
      update: {} });
    const taken = await this.prisma.notification.updateMany({
      where: { taskKey: NotificationsWorker.LEASE_KEY, OR: [{ dueAt: null }, { dueAt: { lt: now } }] },
      data: { dueAt: new Date(now.getTime() + 5 * 60000) },
    });
    return taken.count === 1;
  }

  private async releaseLease() {
    await this.prisma.notification.updateMany({ where: { taskKey: NotificationsWorker.LEASE_KEY }, data: { dueAt: null, reconciledAt: new Date(), deliveredAt: new Date() } })
      .catch((error) => this.logger.error(`Could not release the notification lease: ${error?.message}`));
  }

  /**
   * One pass over the work sources. Each source is read in batches of 100, every
   * batch is its own short transaction, and a source is only closed out (tasks that
   * no longer match are resolved) after all of its batches succeeded. The pass stops
   * after a time budget and the next minute continues with the next source, so
   * a slow table can never block new notifications.
   */
  private async runCycle() {
    const users = await this.prisma.user.findMany({ where: { active: true }, select: { id: true, role: true, permissionOverrides: true } });
    const now = new Date();
    const audience = (n: any) => users.filter(u => n.targetUserId ? n.targetUserId === u.id : n.targetPermission
      ? effectivePermissionsForUser(u).includes(n.targetPermission)
      : n.targetRole === u.role || (n.targetRole === 'owner_admin' && ['owner','admin'].includes(u.role)));
    const defs: Array<{ name: string; run: () => Promise<void> }> = [];
    /**
     * Saves one batch of tasks. A task that says the same as last time is only marked as seen, all of
     * them in one statement: most tasks do not change from one minute to the next, and saving each one
     * again took over ten seconds of every minute with a year of orders (Dec 2026).
     */
    const saveBatch = async (tx: any, passStart: Date, rule: string, works: Work[]) => {
      if (!works.length) return;
      const byKey = new Map(works.map((work) => [`${rule}:${work.entityId}`, work]));
      const known = new Map<string, any>((await tx.notification.findMany({ where: { taskKey: { in: Array.from(byKey.keys()) } } })).map((row: any) => [row.taskKey, row]));
      const same: string[] = [];
      const receipts: Array<{ notificationId: string; userId: string }> = [];
      for (const [taskKey, work] of byKey) {
        // Missing assignees are routed to the explicit fallback team, never broadcast.
        const targetUserId = work.targetUserId && users.some(u => u.id === work.targetUserId) ? work.targetUserId : null;
        const targetRole = targetUserId ? null : (work.targetRole || (work.targetPermission ? null : 'owner_admin'));
        const id = `work_${createHash('sha256').update(taskKey).digest('hex').slice(0, 32)}`;
        const old = known.get(taskKey);
        const reopened = old?.status === 'resolved';
        const says = { title: work.title, message: work.message, entityType: work.entityType, entityId: work.entityId,
          href: work.href, targetUserId, targetRole, targetPermission: targetUserId ? null : work.targetPermission || null,
          priority: work.priority || 'normal', dueAt: work.dueAt || null, category: 'action', status: 'open', resolvedAt: null };
        const metadata = { actionLabel: work.actionLabel, rule };
        const unchanged = old && !old.deliveryError && old.metadata?.actionLabel === metadata.actionLabel && old.metadata?.rule === rule
          && Object.entries(says).every(([key, value]) => (value instanceof Date ? value.getTime() === old[key]?.getTime() : value === old[key]));
        const data = { ...says, metadata, reconciledAt: passStart, deliveredAt: passStart, deliveryError: null };
        const n = unchanged ? old : await tx.notification.upsert({ where: { taskKey }, create: { id, taskKey, type: rule, ...data },
          update: { ...data, ...(reopened ? { createdAt: passStart, assignedUserId: null } : {}) } });
        if (unchanged) same.push(n.id);
        const eligible = audience(n);
        if (n.assignedUserId && !eligible.some(u => u.id === n.assignedUserId)) await tx.notification.update({ where: { id: n.id }, data: { assignedUserId: null } });
        for (const u of eligible) receipts.push({ notificationId: n.id, userId: u.id });
        if (reopened || (old && old.priority !== n.priority)) await tx.notificationRecipient.updateMany({ where: { notificationId: n.id }, data: { readAt: null, archivedAt: null, snoozedUntil: null } });
      }
      if (same.length) await tx.notification.updateMany({ where: { id: { in: same } }, data: { reconciledAt: passStart, deliveredAt: passStart } });
      if (receipts.length) {
        // Only the receipts not there yet, so an unchanged batch writes none.
        const there = new Set((await tx.notificationRecipient.findMany({ where: { notificationId: { in: Array.from(new Set(receipts.map((row) => row.notificationId))) } }, select: { notificationId: true, userId: true } })).map((row: any) => `${row.notificationId}:${row.userId}`));
        const missing = receipts.filter((row) => !there.has(`${row.notificationId}:${row.userId}`));
        if (missing.length) await tx.notificationRecipient.createMany({ data: missing, skipDuplicates: true });
      }
    };
    /** Reads one model in id order, 100 rows per short transaction. */
    const scanBatches = async (model: string, where: any, include: any, each: (tx: any, rows: any[]) => Promise<void>) => {
      let lastId: string | undefined;
      for (;;) {
        const rows: any[] = await this.prisma.$transaction(async tx => {
          const found = await (tx as any)[model].findMany({ where: lastId ? { AND: [where, { id: { gt: lastId } }] } : where, ...(include ? { include } : {}), orderBy: { id: 'asc' }, take: 100 });
          await each(tx, found);
          return found;
        }, { timeout: 20000, maxWait: 3000 });
        if (rows.length < 100) break;
        lastId = rows[rows.length - 1].id;
      }
    };
    const source = async (model: string, where: any, include: any, rule: string, map: (r: any) => Work | null) => {
      defs.push({ name: rule, run: async () => {
        const passStart = new Date();
        await scanBatches(model, where, include, (tx, rows) => saveBatch(tx, passStart, rule, rows.map(map).filter((work): work is Work => Boolean(work))));
        // Only reached when every batch succeeded, so a failed scan cannot resolve tasks.
        await this.prisma.notification.updateMany({ where: { type: rule, category: 'action', status: 'open', reconciledAt: { lt: passStart } }, data: { status: 'resolved', resolvedAt: passStart, assignedUserId: null } });
      } });
    };
        await source('leadIntent', { status: { in: ['pending_quote','in_quote'] } }, null, 'work_intent', r => ({
          title: r.status === 'in_quote' ? 'Quote preparation in progress' : 'Selection waiting for a quote',
          message: `${r.intentType.replaceAll('_',' ')} · ${Array.isArray(r.rows) ? r.rows.length : 0} selections. Open the intent to build the quotation.`,
          entityType: 'LeadIntent', entityId: r.id, targetUserId: r.lockedBy, targetPermission: 'quotes.manage',
          href: `/dashboard/intents?intentId=${r.id}`, actionLabel: 'Open selection',
        }));
        await source('quote', { status: { notIn: ['cancelled','superseded','closed','lost','expired','won','confirmed','converted'] }, OR: [{ pricingStatus: 'incomplete' }, { approvalStatus: 'pending' }] }, { customer: true }, 'work_quote', r => ({
          title: r.pricingStatus === 'incomplete' ? 'Complete quotation pricing' : 'Review quotation price',
          message: `${r.quoteNumber} · ${r.customer.name}. ${r.pricingStatus === 'incomplete' ? 'Complete missing MRP before sharing.' : 'Price approval is required before confirmation.'}`,
          entityType: 'Quote', entityId: r.id, targetUserId: r.pricingStatus === 'incomplete' ? r.ownerId : null,
          targetRole: 'owner_admin', priority: 'high', href: `/dashboard/quotes/${r.id}`, actionLabel: r.pricingStatus === 'incomplete' ? 'Review pricing' : 'Review exception',
        }));
        await source('followUpTask', { status: { in: ['pending','open'] }, dueAt: { lte: now }, lead: { stage: { notIn: ['lost','cancelled'] } } }, { lead: true }, 'work_followup', r => ({
          title: 'Customer follow-up due', message: `${r.lead.title} · ${r.notes}`, entityType: 'FollowUpTask', entityId: r.id,
          targetUserId: r.ownerId, targetRole: 'owner_admin', dueAt: r.dueAt, href: `/dashboard/leads/${r.leadId}`, actionLabel: 'Record follow-up',
        }));
        await source('collectionTask', { status: 'open' }, null, 'work_collection', r => ({
          title: r.dueAt && r.dueAt < now ? 'Collection follow-up overdue' : 'Collection task assigned', message: r.note || 'Review the customer account and record the collection outcome.',
          entityType: 'CollectionTask', entityId: r.id, targetUserId: r.ownerId, targetPermission: 'payments.manage', priority: r.priority,
          dueAt: r.dueAt, href: `/dashboard/payments?customerId=${r.customerId}`, actionLabel: 'Open customer account',
        }));
        await source('paymentRequest', { status: 'waiting' }, null, 'work_cash', r => cashWork(r, now));
        await source('salesInvoice', { status: { notIn: ['void','cancelled','draft'] }, openAmount: { gt: 0 }, dueDate: { lt: now } }, null, 'work_invoice', r => ({
          title: 'Invoice payment overdue', message: `${r.invoiceNumber} · ₹${Number(r.openAmount).toLocaleString('en-IN')} outstanding. Review allocations before contacting the customer.`,
          entityType: 'SalesInvoice', entityId: r.id, targetPermission: 'payments.manage', dueAt: r.dueDate,
          href: `/dashboard/payments?customerId=${r.customerId}`, actionLabel: 'Review outstanding invoice',
        }));
        await source('purchaseOrder', { status: { in: ['ordered','sent','partial_received'] }, expectedDate: { lt: now } }, null, 'work_po', r => ({
          title: 'Purchase order delivery overdue', message: `${r.poNumber} · ${r.vendorName}. Check the remaining delivery with the supplier.`, entityType: 'PurchaseOrder', entityId: r.id,
          targetPermission: 'procurement.manage', dueAt: r.expectedDate, href: `/dashboard/procurement/po/${r.id}`, actionLabel: 'Open purchase order',
        }));
        await source('purchaseOrder', { status: { not: 'cancelled' }, lines: { some: { OR: [{ costStatus: 'missing' }, { unitCost: { lte: 0 } }, { netUnitCost: { lte: 0 } }] } } }, null, 'work_po_cost', r => ({
          title: 'Purchase order rates pending', message: `${r.poNumber} · ${r.vendorName}. Add confirmed supplier rates when received. This does not block inward.`,
          entityType: 'PurchaseOrder', entityId: r.id, targetRole: 'owner_admin',
          href: `/dashboard/procurement/cost-readiness?search=${encodeURIComponent(r.poNumber)}`, actionLabel: 'Complete PO rates',
        }));
        await source('inventoryLot', { status: 'active', sourceType: { not: 'grn' }, OR: [{ unitCost: { lte: 0 } }, { costStatus: { in: ['pending','missing'] } }] }, { product: true }, 'work_cost', r => ({
          title: 'Supplier cost still pending', message: `${r.product.sku} · ${r.lotNumber}. Received ${r.receivedAt.toISOString().slice(0,10)}. Add the actual supplier cost when available; inward remains valid.`,
          entityType: 'InventoryLot', entityId: r.id, targetRole: 'owner_admin',
          dueAt: new Date(r.receivedAt.getTime() + 20 * 86400000), href: r.sourceType === 'grn'
            ? `/dashboard/procurement/cost-readiness?search=${encodeURIComponent(r.product.sku)}`
            : `/dashboard/inventory?search=${encodeURIComponent(r.product.sku)}&lotId=${r.id}`, actionLabel: 'Complete supplier cost',
        }));
        for (const [model, number, rule, href] of [
          ['stockCountSession','countNumber','work_count','/dashboard/inventory/stock-count'],
          ['openingStockSession','sessionNumber','work_opening','/dashboard/inventory/opening-stock'],
          ['stockAdjustmentApproval','reason','work_adjustment','/dashboard/inventory/control'],
        ]) await source(model, { status: model === 'stockAdjustmentApproval' ? 'pending' : 'submitted' }, null, rule, r => ({
          title: 'Stock approval required', message: `${r[number]} · Review the quantities and reasons before posting.`, entityType: model, entityId: r.id,
          targetRole: 'owner_admin', href: `${href}?recordId=${r.id}`, actionLabel: 'Review stock request', priority: 'high',
        }));
        await source('dispatchJob', { status: { notIn: ['delivered','cancelled','completed'] } }, { salesOrder: true, customer: true }, 'work_dispatch', r => ({
          title: r.dueDate < now ? 'Dispatch follow-up overdue' : 'Order awaiting fulfilment',
          message: `${r.salesOrder?.orderNumber || 'Order'} · ${r.customer.name} · ${r.status.replaceAll('_',' ')}. Check reserved and pending quantities before dispatch.`,
          entityType: 'DispatchJob', entityId: r.id, targetPermission: 'dispatch.manage', dueAt: r.dueDate,
          href: `/dashboard/dispatch?search=${encodeURIComponent(r.salesOrder?.orderNumber || r.customer.name)}`, actionLabel: 'Review fulfilment',
        }));
        // One task for each vehicle and paper; it closes by itself once the date is moved on.
        for (const paper of PAPERS) await source('vehicle', { status: 'active', [paper.field]: { lte: new Date(now.getTime() + (PAPER_DAYS + 1) * 86400000) } }, null, `work_vehicle_${paper.key}`, r => {
          const warning = paperWarnings(r, now).find(row => row.key === paper.key);
          return warning ? {
            title: warning.text, message: `${r.displayNumber}. Renew it, then write the new date on the vehicle.`, entityType: 'Vehicle', entityId: r.id, targetPermission: 'transport.manage',
            priority: warning.expired ? 'high' : 'normal', dueAt: warning.till, href: `/dashboard/transport?tab=fleet&search=${encodeURIComponent(r.displayNumber)}`, actionLabel: 'Open the vehicle',
          } : null;
        });
        await source('dispatchChallan', { status: 'dispatched', ewayValidTill: { lt: now } }, { customer: true }, 'work_eway', r => (daysUntil(r.ewayValidTill, now)! < 0 ? {
          title: 'E-way bill ran out on the road', message: `${r.challanNumber} · ${r.customer.name}. The goods are not delivered yet. Extend the e-way bill, or close the slip if they are.`, entityType: 'DispatchChallan', entityId: r.id,
          targetPermission: 'transport.manage', priority: 'high', dueAt: r.ewayValidTill, href: r.loadId ? `/dashboard/transport/trip/${r.loadId}` : `/dashboard/dispatch?search=${encodeURIComponent(r.challanNumber)}`, actionLabel: 'Open the trip',
        } : null));
        await source('documentJob', { status: 'failed' }, null, 'work_document', r => ({
          title: 'Document generation needs attention', message: `${r.documentType.replaceAll('_',' ')} failed. Review the source record and try again after correcting the issue.`,
          entityType: 'DocumentJob', entityId: r.id, targetUserId: r.generatedBy, targetRole: 'owner_admin', priority: 'high',
          href: r.entityType === 'Quote' ? `/dashboard/quotes/${r.entityId}` : r.entityType === 'SalesOrder' ? `/dashboard/orders?search=${encodeURIComponent(r.entityId)}` : '/dashboard/documents', actionLabel: 'Review document',
        }));
        await source('inventoryBalance', { AND: [
          { OR: [{ lowStockThreshold: { gt: 0 } }, { criticalStockThreshold: { gt: 0 } }] },
          { OR: [{ onHand: { gt: 0 } }, { reserved: { gt: 0 } }, { product: { inventoryLots: { some: {} } } }] },
        ] }, { product: true }, 'work_stock', r => {
          const state = computeStockAlertState(r.available, r.lowStockThreshold, r.criticalStockThreshold);
          // One-off items are never reordered: no low-stock task for them.
          if (!['warning','critical'].includes(state) || r.product.status !== 'active' || r.product.lifecycle === 'one_off') return null;
          return { title: state === 'critical' ? 'Critical stock shortage' : 'Low stock: review replenishment',
            message: `${r.product.sku} · ${isAreaStock(r.product) ? stockText(r.product, r.available) : r.available} available. Review existing inward orders before purchasing.`, entityType: 'Product', entityId: r.productId,
            targetPermission: 'procurement.manage', priority: state === 'critical' ? 'high' : 'normal',
            href: `/dashboard/procurement?view=demand&search=${encodeURIComponent(r.product.sku)}`, actionLabel: 'Review replenishment' };
        });
        // Audit-backed import outcomes are durable updates, not perpetually open tasks.
        defs.push({ name: 'import_attention', run: async () => {
          await scanBatches('auditEvent', { createdAt: { gte: new Date(now.getTime() - 30 * 86400000) }, action: { in: ['excel_import.blocked','excel_import.failed','tile_import.failed','catalogue_import.failed'] } }, null, async (tx, rows) => { for (const row of rows) {
            const taskKey = `import-event:${row.id}`;
            await tx.notification.upsert({ where: { taskKey }, update: {}, create: {
              id: `import_${row.id}`, taskKey, type: 'import_attention', category: 'updates', targetUserId: row.actorUserId,
              title: 'Import requires review', message: row.summary, entityType: row.entityType, entityId: row.entityId,
              href: '/dashboard/master-data/imports', createdAt: row.createdAt, metadata: { actionLabel: 'Review import', auditEventId: row.id },
            } });
          } });
        } });
        // Quotes past their valid-until date become expired. The quotes module owns
        // the rule; it is looked up at run time so this worker keeps working until that
        // method exists. Accepted names: expireOverdueQuotes / sweepExpiredQuotes.
        defs.push({ name: 'quote_expiry', run: async () => {
          let quotes: any = null;
          try {
            const { QuotesService } = await import('../quotes/quotes.service');
            quotes = this.moduleRef.get(QuotesService, { strict: false });
          } catch (error) { this.logger.warn(`Quote expiry sweep not available: ${(error as Error).message}`); quotes = null; }
          const sweep = quotes && (quotes.expireOverdueQuotes || quotes.sweepExpiredQuotes);
          if (typeof sweep === 'function') await sweep.call(quotes);
        } });
        // An item quoted without a price takes it once it is set. The price desk does this at once; this catches what it missed.
        defs.push({ name: 'quote_missing_prices', run: async () => {
          const { QuotesService } = await import('../quotes/quotes.service');
          await this.moduleRef.get(QuotesService, { strict: false }).fillMissingPrices();
        } });
        // Sold-out one-off items are archived here, once a minute under the worker lease (one
        // replica at a time). Each item is re-checked in its own Serializable transaction, so a
        // GRN, quote or order that touches it at the same moment wins and the item stays.
        defs.push({ name: 'one_off_sweep', run: async () => { await sweepSoldOutOneOffs(this.prisma); } });
        // Run the sources one after another from where the last pass stopped, within the time budget.
        const startedAt = Date.now();
        const total = defs.length;
        let ran = 0;
        let failures = 0;
        while (ran < total && Date.now() - startedAt < NotificationsWorker.CYCLE_BUDGET_MS) {
          const def = defs[this.sourceCursor % total];
          this.sourceCursor = (this.sourceCursor + 1) % total;
          ran += 1;
          try { await def.run(); } catch (error) {
            failures += 1;
            this.logger.error(`Notification source ${def.name} failed; its existing work is kept`, (error as Error).stack);
          }
        }
        if (ran < total) this.logger.warn(`Notification pass stopped after ${ran} of ${total} sources (time budget); continuing next minute`);
        if (failures) throw new Error(`${failures} notification source(s) failed`);
  }

  async deliver() {
    // Each event has its own atomic delivery and retry state. Unique receipts make retries safe.
    const pending = await this.prisma.notification.findMany({ where: { deliveredAt: null, OR: [{ retryAt: null }, { retryAt: { lte: new Date() } }] }, orderBy: { createdAt: 'asc' }, take: 200 });
    for (const n of pending) {
      try {
        await this.prisma.$transaction(async tx => {
          const users = await tx.user.findMany({ where: { active: true, ...(n.targetUserId ? { id: n.targetUserId } : n.targetRole ? { role: n.targetRole === 'owner_admin' ? { in: ['owner','admin'] } : n.targetRole } : { id: '__no_broadcast__' }) } });
          for (const u of users) {
            // Coalesce repeated informational updates for the same record, retaining history.
            if (n.entityId) await tx.notificationRecipient.updateMany({ where: { userId: u.id, archivedAt: null, notification: { category: 'updates', type: n.type, entityId: n.entityId, id: { not: n.id }, createdAt: { lte: n.createdAt } } }, data: { archivedAt: new Date() } });
            const archivedAt = ['stock_warning','stock_critical'].includes(n.type) ? new Date() : null;
            await tx.notificationRecipient.upsert({ where: { notificationId_userId: { notificationId: n.id, userId: u.id } }, create: { notificationId: n.id, userId: u.id, archivedAt }, update: archivedAt ? { archivedAt } : {} });
          }
          await tx.notification.update({ where: { id: n.id }, data: { deliveredAt: new Date(), deliveryError: null, retryAt: null } });
        });
      } catch (error) {
        await this.prisma.notification.update({ where: { id: n.id }, data: { deliveryAttempts: { increment: 1 }, deliveryError: 'Delivery failed; automatic retry scheduled', retryAt: new Date(Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(n.deliveryAttempts,6))) } });
        this.logger.error(`Delivery failed for ${n.id}`, (error as Error).stack);
      }
    }
  }
}
