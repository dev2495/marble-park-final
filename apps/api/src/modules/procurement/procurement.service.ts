import { BadRequestException, Injectable, NotFoundException, Logger } from '@nestjs/common';
import { bought, costReplacementsTx } from '../supplier-returns/supplier-return-stock';
import { coverFromCancelledOrdersTx, hasCoverToMove, spareIncoming } from '../common/incoming-cover';
import { ulid } from 'ulid';
import { highestNumber, nextDocumentNumber } from '../common/sequence';
import { assertInventoryPeriodOpenTx, isTileSelectionLine, normalizeJsonLines, quoteLineKey } from '../common/stock-posting';
import { applyLotStockPostingTx } from '../common/lot-stock-posting';
import { fillBackordersTx, type BackorderFill } from '../common/backorder-fill';
import { withSerializableRetry } from '../common/serializable-retry';
import { indiaDateWhere, parseDayKey } from '../common/india-time';
import { ACTIVE_DEMAND_STATUSES, TERMINAL_DEMAND_STATUSES, activeDemandStatus, closeFinishedDemandsTx, demandNotOnPoQuantity, demandOnPoQuantity, demandOnPurchaseOrder, demandStillToCome, notOnPoQuantity } from '../common/demand-status';
import { pricePoLines } from '../common/po-pricing';
import { PrismaService } from '../prisma/prisma.service';
import { indiaDay, reportRange } from '../reporting/reporting-time';
import { baseUnit, isAreaStock, sameUnitTotal, stockFactor } from '../common/stock-units';
import { stoneArea } from '../common/stone';
import { readCost, readQty, readUnit, stockText, stoneView, typedStock } from '../common/stone-view';
import { createOneOffProductTx, normalizeOneOffInput, type OneOffInput, type OneOffSpec } from '../common/one-off';
import { cleanShade } from '../common/shade';
import { readOptionalReason, readReason, saveReasonUse, type Reason } from '../reasons/reasons';
import { readReceiptFreightTx, spreadReceiptFreightTx, type ReceiptFreightInput } from '../transport/receipt-freight';
import { remarksByOrderLine } from '../common/line-remarks';

const SQFT_PER_SQM = 10.7639104;

export interface CreatePurchaseOrderInput {
  demandIds?: string[];
  lines?: any;
  vendorId?: string;
  vendorName?: string;
  expectedDate?: Date;
  notes?: string;
  /** Optional header discount % (0–100). Blank/0 = none. */
  discountPercent?: number;
  /** Optional GST % (0–100). Blank/0/null = no GST. */
  taxRate?: number | null;
}

export interface ReceivePurchaseOrderInput {
  purchaseOrderId: string;
  supplierChallan?: string;
  supplierBill?: string;
  receivedDate?: Date;
  notes?: string;
  locationId?: string;
  lines?: any;
  idempotencyKey?: string;
  freight?: ReceiptFreightInput;
}

export interface ManualGoodsReceiptInput {
  vendorId?: string;
  vendorName: string;
  supplierChallan?: string;
  supplierBill?: string;
  receivedDate?: Date;
  idempotencyKey?: string;
  reason?: string;
  notes?: string;
  locationId?: string;
  lines?: any;
  freight?: ReceiptFreightInput;
}

export interface CorrectGoodsReceiptInput {
  goodsReceiptNoteId: string;
  receivedDate: Date;
  vendorId?: string;
  vendorName?: string;
  supplierChallan?: string;
  supplierBill?: string;
  notes?: string;
  reason: string;
  expectedUpdatedAt: Date;
}

/** How a stock quantity reads in a message: "210.50 sq ft" for stone, "12 PC" otherwise. */
const say = (item: any, quantity: number) => (isAreaStock(item) ? stockText(item, quantity) : `${quantity} ${String(item?.baseUom || item?.unit || 'PC').toUpperCase()}`);

/** The slabs of a stone receipt, kept on its lot. Null for anything else, or when only a total was typed. */
function receivedSlabs(row: any, product: any) {
  return isAreaStock(product) && row?.slabs !== undefined ? stoneArea(row, 'Received').slabs || undefined : undefined;
}

@Injectable()
export class ProcurementService {
  private readonly logger = new Logger(ProcurementService.name);
  constructor(private prisma: PrismaService) {}

  async purchaseDemandQueue(args?: { status?: string; take?: number }) {
    await this.refreshDemands();
    const take = this.limit(args?.take, 250);
    const rows = await (this.prisma as any).purchaseDemand.findMany({
      where: this.demandStatusWhere(args?.status),
      orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
      take,
    });
    return this.decorateDemands(rows);
  }

  /**
   * "All active" (no status, 'all' or 'active') = still waiting on a supplier. Received,
   * allocated, closed and cancelled rows show only when that status is picked; 'everything'
   * lists every row ever raised.
   */
  private demandStatusWhere(status?: string) {
    const value = String(status || '').trim();
    if (!value || value === 'all' || value === 'active') return { status: { in: ACTIVE_DEMAND_STATUSES } };
    if (value === 'everything') return {};
    // "open" rows split the way their pill reads: nothing on a PO yet, or part on a PO with the rest
    // still to order. "Not on a PO yet" used to list both (Dec 2026).
    const f = (this.prisma as any).purchaseDemand.fields;
    if (value === 'not_on_po') return { status: 'open', orderedQuantity: { lte: f.receivedQuantity } };
    if (value === 'part_on_po') return { status: 'open', orderedQuantity: { gt: f.receivedQuantity } };
    return { status: value };
  }

  async purchaseOrders(args?: { status?: string; take?: number }) {
    const where: any = {};
    if (args?.status && args.status !== 'all') where.status = args.status;
    const orders = await (this.prisma as any).purchaseOrder.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: this.limit(args?.take, 100),
    });
    return this.attachPoLines(orders);
  }

  async purchaseOrder(id: string) {
    const order = await (this.prisma as any).purchaseOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Purchase order not found');
    const [decorated] = await this.attachPoLines([order]);
    return decorated;
  }

  async goodsReceiptNotes(args?: { purchaseOrderId?: string; take?: number }) {
    const where: any = {};
    if (args?.purchaseOrderId) where.purchaseOrderId = args.purchaseOrderId;
    const notes = await (this.prisma as any).goodsReceiptNote.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: this.limit(args?.take, 80),
    });
    return this.decorateGrns(notes);
  }

  async purchaseDemandPage(args?: { search?: string; status?: string; sort?: string; skip?: number; take?: number }) {
    await this.refreshDemands();
    const where: any = this.demandStatusWhere(args?.status);
    const search = String(args?.search || '').trim();
    if (search) {
      // A sales order number (e.g. SO/2026/0257) finds the demand that order raised.
      const orders = await (this.prisma as any).salesOrder.findMany({ where: { orderNumber: { contains: search, mode: 'insensitive' } }, select: { id: true }, take: 50 });
      where.OR = [
        { sku: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
        { vendorName: { contains: search, mode: 'insensitive' } },
        { sourceLineKey: { contains: search, mode: 'insensitive' } },
        ...(orders.length ? [{ sourceOrderId: { in: orders.map((order: any) => order.id) } }] : []),
      ];
    }
    const take = this.limit(args?.take, 40);
    const skip = Math.max(0, Number(args?.skip || 0));
    const orderBy: any = args?.sort === 'oldest' ? [{ createdAt: 'asc' }, { id: 'asc' }]
      : args?.sort === 'sku_asc' ? [{ sku: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }]
      : args?.sort === 'shortage_desc' ? [{ quantity: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }]
      : args?.sort === 'eta_asc' ? [{ expectedDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }, { id: 'asc' }]
      : [{ priority: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }];
    const [rows, total] = await Promise.all([
      (this.prisma as any).purchaseDemand.findMany({ where, orderBy, skip, take }),
      (this.prisma as any).purchaseDemand.count({ where }),
    ]);
    const items = await this.decorateDemands(rows);
    return { items, total, skip, take, hasNext: skip + items.length < total };
  }

  /** Status groups of the PO register (5 Dec 2026): each tab lists exactly what its count counts. */
  private static readonly PO_STATUS_GROUPS: Record<string, string[]> = {
    // `sent` and `partial` are older words for the same states; they still count in the right tab.
    open: ['draft', 'ordered', 'sent', 'partial_received', 'partial'],
    waiting: ['draft', 'ordered', 'sent'],
    partial_received: ['partial_received', 'partial'],
    received: ['received', 'closed'],
    cancelled: ['cancelled'],
  };

  async purchaseOrderPage(args?: { search?: string; status?: string; kind?: string; sort?: string; dateFrom?: string; dateTo?: string; skip?: number; take?: number }) {
    const base: any = {};
    const search = String(args?.search || '').trim();
    if (search) base.OR = [
      { poNumber: { contains: search, mode: 'insensitive' } },
      { vendorName: { contains: search, mode: 'insensitive' } },
      { notes: { contains: search, mode: 'insensitive' } },
      { lines: { some: { OR: [
        { sku: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
      ] } } },
    ];
    // "For an order" = at least one line buys for a waiting order; "restock" = none does.
    if (args?.kind === 'order') base.lines = { some: { purchaseDemandId: { not: null } } };
    if (args?.kind === 'restock') base.lines = { none: { purchaseDemandId: { not: null } } };
    const date = this.dateWindow(args?.dateFrom, args?.dateTo);
    if (date) base.createdAt = date;
    const groups = ProcurementService.PO_STATUS_GROUPS;
    const where: any = { ...base };
    const statusKey = String(args?.status || 'all');
    if (groups[statusKey]) where.status = { in: groups[statusKey] };
    else if (statusKey !== 'all') where.status = statusKey;
    const take = this.limit(args?.take, 30);
    const skip = Math.max(0, Number(args?.skip || 0));
    const orderBy: any = args?.sort === 'oldest' ? [{ createdAt: 'asc' }, { id: 'asc' }]
      : args?.sort === 'po_asc' ? [{ poNumber: 'asc' }, { id: 'asc' }]
      : args?.sort === 'vendor_asc' ? [{ vendorName: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }]
      : args?.sort === 'value_desc' ? [{ grandTotal: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]
      : args?.sort === 'eta_asc' ? [{ expectedDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }]
      : [{ createdAt: 'desc' }, { id: 'desc' }];
    const count = (statuses?: string[]) => (this.prisma as any).purchaseOrder.count({ where: statuses ? { ...base, status: { in: statuses } } : base });
    const [rows, total, waiting, partial, received, cancelled, all] = await Promise.all([
      (this.prisma as any).purchaseOrder.findMany({ where, orderBy, skip, take }),
      (this.prisma as any).purchaseOrder.count({ where }),
      count(groups.waiting), count(groups.partial_received), count(groups.received), count(groups.cancelled), count(),
    ]);
    const items = await this.decoratePoProgress(await this.attachPoLines(rows));
    return {
      items, total, skip, take, hasNext: skip + items.length < total,
      counts: { waiting, partial_received: partial, received, cancelled, all, open: waiting + partial },
    };
  }

  /**
   * Adds what the register and PO page show: per line and per PO ordered / received / cancelled /
   * still to come, the orders it buys for, ETA state and whether a rate is pending.
   */
  private async decoratePoProgress(orders: any[]) {
    const demandOrderIds = Array.from(new Set(orders.flatMap((order: any) => (order.lines || []).map((line: any) => line.demand?.sourceOrderId).filter(Boolean)))) as string[];
    const salesOrders = demandOrderIds.length
      ? await (this.prisma as any).salesOrder.findMany({ where: { id: { in: demandOrderIds } }, select: { id: true, orderNumber: true, customer: { select: { name: true } } } })
      : [];
    const soMap = new Map(salesOrders.map((so: any) => [so.id, { id: so.id, orderNumber: so.orderNumber, customerName: so.customer?.name || '' }] as const));
    const today = indiaDay(new Date());
    return orders.map((order: any) => {
      const lines = (order.lines || []).map((line: any) => {
        const ordered = Number(line.orderedQuantity || 0);
        const received = Number(line.receivedQuantity || 0);
        const cancelled = Number(line.cancelledQuantity || 0);
        const forOrder = line.demand?.sourceOrderId ? soMap.get(line.demand.sourceOrderId) || null : null;
        return { ...line, stillToCome: Math.max(0, ordered - received - cancelled), forOrder, ratePending: line.costStatus === 'missing' };
      });
      // Stone is added in sq ft on its own: with pieces or boxes on the same PO it is a second figure.
      const stoneLines = lines.filter((line: any) => isAreaStock(line.product || line));
      const others = lines.filter((line: any) => !stoneLines.includes(line));
      const sumOf = (rows: any[], key: string) => rows.reduce((total: number, line: any) => total + readQty(line.product || line, line[key]), 0);
      const totals = (rows: any[]) => Object.fromEntries([['ordered', 'orderedQuantity'], ['received', 'receivedQuantity'], ['cancelled', 'cancelledQuantity'], ['stillToCome', 'stillToCome']].map(([name, key]) => [name, Math.round(sumOf(rows, key) * 100) / 100]));
      const forOrders = Array.from(new Map(lines.filter((line: any) => line.forOrder).map((line: any) => [line.forOrder.id, line.forOrder])).values());
      const receivable = ['ordered', 'sent', 'partial_received', 'partial'].includes(order.status);
      const eta = order.expectedDate ? indiaDay(new Date(order.expectedDate)) : null;
      return {
        ...order,
        lines,
        progress: {
          ...totals(others.length ? others : stoneLines),
          units: others.length || !stoneLines.length ? Array.from(new Set(others.map((line: any) => line.unit || 'PC'))).join('/') : 'SQFT',
          stone: others.length && stoneLines.length ? totals(stoneLines) : null,
        },
        kind: lines.some((line: any) => line.purchaseDemandId) ? 'order' : 'restock',
        forOrders,
        ratePending: lines.some((line: any) => line.ratePending),
        canReceive: receivable,
        etaState: receivable && eta ? (eta < today ? 'late' : eta === today ? 'today' : null) : null,
      };
    });
  }

  /** One PO with everything the PO page shows: lines, GRNs against it, who made it, its history. */
  async purchaseOrderDetail(id: string) {
    const order = await (this.prisma as any).purchaseOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Purchase order not found');
    const [decorated] = await this.decoratePoProgress(await this.attachPoLines([order]));
    const [notes, creator] = await Promise.all([
      (this.prisma as any).goodsReceiptNote.findMany({ where: { purchaseOrderId: id }, orderBy: [{ receivedDate: 'desc' }, { createdAt: 'desc' }] }),
      order.createdBy ? this.prisma.user.findUnique({ where: { id: order.createdBy }, select: { id: true, name: true } }).catch(() => null) : null,
    ]);
    // The PO's own events plus each receipt posted or corrected against it, newest first.
    const events = await (this.prisma as any).auditEvent.findMany({
      where: { OR: [{ entityType: 'PurchaseOrder', entityId: id }, ...(notes.length ? [{ entityType: 'GoodsReceiptNote', entityId: { in: notes.map((note: any) => note.id) } }] : [])] },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });
    const grns = await this.decorateGrns(notes);
    const receiverIds = Array.from(new Set([...grns.map((grn: any) => grn.receivedBy), ...events.map((event: any) => event.actorUserId)].filter(Boolean))) as string[];
    const people = receiverIds.length ? await this.prisma.user.findMany({ where: { id: { in: receiverIds } }, select: { id: true, name: true } }) : [];
    const nameOf = new Map(people.map((person: any) => [person.id, person.name] as const));
    return {
      ...decorated,
      createdByName: creator?.name || '',
      cancellation: order.metadata?.cancellation || null,
      grns: grns.map((grn: any) => ({
        ...grn,
        receivedByName: nameOf.get(grn.receivedBy) || '',
        lines: grn.lines.map((line: any) => ({
          ...line,
          godown: line.location || line.lot?.balances?.[0]?.location?.name || '',
          lotNumber: line.lot?.lotNumber || line.lot?.lotCode || line.lotId || '',
        })),
      })),
      history: events.map((event: any) => ({ id: event.id, action: event.action, summary: event.summary, at: event.createdAt, by: nameOf.get(event.actorUserId) || '' })),
    };
  }

  async goodsReceiptPage(args?: { search?: string; source?: string; sort?: string; dateFrom?: string; dateTo?: string; skip?: number; take?: number }) {
    const where: any = {};
    if (args?.source === 'po') where.purchaseOrderId = { not: null };
    if (args?.source === 'manual') where.purchaseOrderId = null;
    const search = String(args?.search || '').trim();
    if (search) where.OR = [
      { grnNumber: { contains: search, mode: 'insensitive' } },
      { vendorName: { contains: search, mode: 'insensitive' } },
      { supplierChallan: { contains: search, mode: 'insensitive' } },
      { supplierBill: { contains: search, mode: 'insensitive' } },
      { lines: { some: { OR: [
        { sku: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { lotId: { contains: search, mode: 'insensitive' } },
      ] } } },
    ];
    const date = this.dateWindow(args?.dateFrom, args?.dateTo);
    if (date) where.receivedDate = date;
    const take = this.limit(args?.take, 30);
    const skip = Math.max(0, Number(args?.skip || 0));
    const orderBy: any = args?.sort === 'oldest' ? [{ receivedDate: 'asc' }, { id: 'asc' }]
      : args?.sort === 'grn_asc' ? [{ grnNumber: 'asc' }, { id: 'asc' }]
      : args?.sort === 'vendor_asc' ? [{ vendorName: 'asc' }, { receivedDate: 'desc' }, { id: 'desc' }]
      : [{ receivedDate: 'desc' }, { id: 'desc' }];
    const [rows, total] = await Promise.all([
      (this.prisma as any).goodsReceiptNote.findMany({ where, orderBy, skip, take }),
      (this.prisma as any).goodsReceiptNote.count({ where }),
    ]);
    const items = await this.decorateGrns(rows);
    return { items, total, skip, take, hasNext: skip + items.length < total };
  }

  async purchaseOrderCostReadinessPage(args?: { search?: string; skip?: number; take?: number }) {
    const search = String(args?.search || '').trim();
    const where: any = {
      status: { not: 'cancelled' },
      lines: { some: { OR: [{ costStatus: 'missing' }, { unitCost: { lte: 0 } }, { netUnitCost: { lte: 0 } }] } },
    };
    if (search) where.AND = [{ OR: [
      { poNumber: { contains: search, mode: 'insensitive' } },
      { vendorName: { contains: search, mode: 'insensitive' } },
      { lines: { some: { OR: [
        { sku: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
      ] } } },
    ] }];
    const take = this.limit(args?.take, 20);
    const skip = Math.max(0, Number(args?.skip || 0));
    const [orders, total] = await Promise.all([
      (this.prisma as any).purchaseOrder.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take }),
      (this.prisma as any).purchaseOrder.count({ where }),
    ]);
    const items = await this.attachPoLines(orders);
    const decorated = items.map((order: any) => {
      const missingLines = (order.lines || []).filter((line: any) => Number(line.unitCost || 0) <= 0 || Number(line.netUnitCost || 0) <= 0 || line.costStatus === 'missing');
      return {
        ...order,
        missingLineCount: missingLines.length,
        receivedMissingLineCount: missingLines.filter((line: any) => Number(line.receivedQuantity || 0) > 0).length,
        awaitingInwardMissingLineCount: missingLines.filter((line: any) => Number(line.receivedQuantity || 0) <= 0).length,
        missingLines,
      };
    });
    return {
      items: decorated,
      total,
      missingLineTotal: decorated.reduce((sum: number, order: any) => sum + Number(order.missingLineCount || 0), 0),
      receivedMissingLineTotal: decorated.reduce((sum: number, order: any) => sum + Number(order.receivedMissingLineCount || 0), 0),
      skip,
      take,
      hasNext: skip + decorated.length < total,
    };
  }

  async completePurchaseOrderCosts(input: { purchaseOrderId: string; lines?: any; reason?: string }, actorUserId: string) {
    const purchaseOrderId = String(input.purchaseOrderId || '').trim();
    if (!purchaseOrderId) throw new BadRequestException('Purchase order is required');
    const given = await readReason(this.prisma, 'cost_fix', input.reason, { min: 3, missing: 'Enter a clear reason for recording the delayed supplier rate' });
    const reason = given.text;
    const order = await (this.prisma as any).purchaseOrder.findUnique({ where: { id: purchaseOrderId } });
    if (!order) throw new NotFoundException('Purchase order not found');
    if (String(order.status || '') === 'cancelled') throw new BadRequestException(`${order.poNumber} is cancelled and cannot be repriced`);
    const rows = await (this.prisma as any).purchaseOrderLine.findMany({ where: { purchaseOrderId }, orderBy: { createdAt: 'asc' } });
    const missing = rows.filter((row: any) => Number(row.unitCost || 0) <= 0 || Number(row.netUnitCost || 0) <= 0 || row.costStatus === 'missing');
    if (!missing.length) return this.purchaseOrder(purchaseOrderId);
    const enteredRows = this.normalizeLines(input.lines);
    const enteredById = new Map(enteredRows.map((row: any) => [String(row.purchaseOrderLineId || row.id || ''), row]));
    const selectedMissing = missing.filter((row: any) => enteredById.has(row.id));
    if (!selectedMissing.length) throw new BadRequestException('Enter at least one supplier rate to save');
    const productIds = Array.from(new Set(rows.map((row: any) => row.productId).filter(Boolean))) as string[];
    const products = productIds.length ? await this.prisma.product.findMany({ where: { id: { in: productIds } } }) : [];
    const productMap = new Map(products.map((product: any) => [product.id, product] as const));
    const normalized = rows.map((row: any) => {
      if (!selectedMissing.includes(row)) {
        const unitCost = Number(row.unitCost || 0);
        return {
          row,
          enteredUnitCost: Number(row.enteredUnitCost || unitCost || 0),
          rateUom: String(row.rateUom || row.unit || 'PC'),
          rateUomFactor: Number(row.rateUomFactor || 1),
          unitCost: Number.isFinite(unitCost) && unitCost > 0 ? unitCost : 0,
          selected: false,
        };
      }
      const product: any = productMap.get(row.productId);
      if (!product) throw new BadRequestException(`${row.sku} must be linked to Product Master before its PO rate can be completed`);
      return { row, ...this.normalizePurchaseRate(enteredById.get(row.id), product, `${row.sku} purchase rate`), selected: true };
    });
    const priced = pricePoLines(
      normalized.map((item: any) => ({ orderedQuantity: Number(item.row.orderedQuantity || 0), unitCost: item.unitCost })),
      { discountPercent: order.discountPercent, taxRate: order.taxRate },
    );

    await this.prisma.$transaction(async (tx: any) => {
      const finalizedLineIds: string[] = [];
      const finalizedReceiptLineIds: string[] = [];
      const finalizedLotIds: string[] = [];
      const backfilledInvoiceLineIds: string[] = [];
      const lotCostChanges: Array<{ lotId: string; previousUnitCost: number; newUnitCost: number }> = [];
      for (let index = 0; index < normalized.length; index += 1) {
        const item: any = normalized[index];
        if (!item.selected) continue;
        const commercial = priced.lines[index];
        const netUnitCost = this.unitCostOf(commercial.taxableValue / Math.max(1, commercial.orderedQuantity));
        await tx.purchaseOrderLine.update({
          where: { id: item.row.id },
          data: {
            enteredUnitCost: item.enteredUnitCost,
            rateUom: item.rateUom,
            rateUomFactor: item.rateUomFactor,
            unitCost: commercial.unitCost,
            netUnitCost,
            costStatus: 'complete',
            discountPercent: commercial.discountPercent,
            taxRate: commercial.taxRate,
            taxableValue: commercial.taxableValue,
            taxAmount: commercial.taxAmount,
            lineTotal: commercial.lineTotal,
            metadata: {
              ...(item.row.metadata || {}),
              costStatus: Number(item.row.receivedQuantity || 0) > 0 ? 'confirmed_after_inward' : 'confirmed_before_inward',
              enteredRate: item.enteredUnitCost,
              rateUom: item.rateUom,
              rateUomFactor: item.rateUomFactor,
              normalizedBaseUnitCost: commercial.unitCost,
              netBaseUnitCost: netUnitCost,
              lineGross: commercial.lineGross,
              lineDiscount: commercial.lineDiscount,
              supplierRateFinalizedAt: new Date().toISOString(),
              supplierRateFinalizationReason: reason,
            },
            updatedAt: new Date(),
          },
        });
        finalizedLineIds.push(item.row.id);

        const receiptLines = await tx.goodsReceiptLine.findMany({ where: { purchaseOrderLineId: item.row.id } });
        for (const receiptLine of receiptLines) {
          await tx.goodsReceiptLine.update({
            where: { id: receiptLine.id },
            data: {
              unitCost: netUnitCost,
              costStatus: 'complete',
              metadata: {
                ...(receiptLine.metadata || {}),
                costSource: 'purchase_order_delayed_net_snapshot',
                delayedSupplierRateFinalizedAt: new Date().toISOString(),
                delayedSupplierRateFinalizationReason: reason,
              },
            },
          });
          finalizedReceiptLineIds.push(receiptLine.id);
        }

        const lots = await tx.inventoryLot.findMany({ where: { sourceLineId: { in: receiptLines.map((row: any) => row.id) } } });
        for (const lot of lots) {
          await tx.inventoryLot.update({
            where: { id: lot.id },
            data: {
              unitCost: netUnitCost,
              costStatus: 'complete',
              metadata: {
                ...(lot.metadata || {}),
                costSource: 'purchase_order_delayed_net_snapshot',
                delayedSupplierRateFinalizedAt: new Date().toISOString(),
                delayedSupplierRateFinalizationReason: reason,
                poCostSnapshot: {
                  ...((lot.metadata || {})?.poCostSnapshot || {}),
                  enteredRate: item.enteredUnitCost,
                  rateUom: item.rateUom,
                  rateUomFactor: item.rateUomFactor,
                  preDiscountBaseUnitCost: commercial.unitCost,
                  netBaseUnitCost: netUnitCost,
                  discountPercent: commercial.discountPercent,
                  taxRate: commercial.taxRate,
                },
              },
              updatedAt: new Date(),
            },
          });
          finalizedLotIds.push(lot.id);
          // A cost finalization is not a stock movement. Keep the exact before /
          // after values in the audited commercial event instead of inventing a
          // zero-quantity ledger row (the stock ledger intentionally requires a
          // positive movement quantity).
          lotCostChanges.push({ lotId: lot.id, previousUnitCost: readCost(productMap.get(item.row.productId), lot.unitCost), newUnitCost: readCost(productMap.get(item.row.productId), netUnitCost) });
        }

        // Goods a supplier sent in place of these, while their cost was not known yet.
        const replacements = await costReplacementsTx(tx, lots.map((lot: any) => lot.id), netUnitCost);
        finalizedLotIds.push(...replacements);
        for (const lotId of replacements) lotCostChanges.push({ lotId, previousUnitCost: 0, newUnitCost: readCost(productMap.get(item.row.productId), netUnitCost) });

        if (lots.length) {
          const dispatchLines = await tx.dispatchLine.findMany({ where: { lotId: { in: [...lots.map((lot: any) => lot.id), ...replacements] } }, select: { id: true } });
          const invoiceLines = dispatchLines.length ? await tx.salesInvoiceLine.findMany({
            where: { dispatchLineId: { in: dispatchLines.map((row: any) => row.id) }, costSnapshot: null },
            select: { id: true },
          }) : [];
          if (invoiceLines.length) {
            await tx.salesInvoiceLine.updateMany({
              where: { id: { in: invoiceLines.map((row: any) => row.id) }, costSnapshot: null },
              // An invoice line of stone counts sq ft, so its cost is per sq ft.
              data: { costSnapshot: isAreaStock(productMap.get(item.row.productId)) ? netUnitCost * 100 : netUnitCost, costSnapshotSource: 'InventoryLot.delayed_purchase_cost', costSnapshotAt: new Date() },
            });
            backfilledInvoiceLineIds.push(...invoiceLines.map((row: any) => row.id));
          }
        }
      }
      // Freight shared by buying value was shared without these rates: share it again on each receipt.
      const receipts = await tx.goodsReceiptLine.findMany({ where: { id: { in: finalizedReceiptLineIds } }, select: { goodsReceiptNoteId: true } });
      for (const receiptId of new Set<string>(receipts.map((row: any) => row.goodsReceiptNoteId))) await spreadReceiptFreightTx(tx, receiptId);
      await this.refreshPurchaseOrderCommercialTotalsTx(tx, order);
      await tx.auditEvent.create({
        data: {
          id: ulid(),
          actorUserId,
          action: 'purchase_order.cost_finalize_late',
          entityType: 'PurchaseOrder',
          entityId: purchaseOrderId,
          summary: `Finalized delayed supplier rates for ${order.poNumber}`,
          metadata: {
            reason,
            lineIds: finalizedLineIds,
            receiptLineIds: finalizedReceiptLineIds,
            lotIds: finalizedLotIds,
            lotCostChanges,
            backfilledInvoiceLineIds,
            stockQuantityChanged: false,
          },
        },
      });
      await saveReasonUse(tx, given, { entityType: 'PurchaseOrder', entityId: purchaseOrderId, actorUserId });
    }, { timeout: 15000 });
    return this.purchaseOrder(purchaseOrderId);
  }

  async createPurchaseOrder(input: CreatePurchaseOrderInput, actorUserId: string) {
    // A list opened before an order was cancelled may still offer goods that are already coming.
    if (input.demandIds?.length) await this.refreshDemands();
    const demandIds = Array.from(new Set((input.demandIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
    const lineInputs = this.normalizeLines(input.lines);
    const demandCostInputs = lineInputs.filter((line: any) => String(line.purchaseDemandId || '').trim());
    const directInputs = lineInputs.filter((line: any) => !String(line.purchaseDemandId || '').trim());
    if (!demandIds.length && !directInputs.length) throw new BadRequestException('Select purchase demand or add at least one Product Master line');

    const demands = demandIds.length ? await (this.prisma as any).purchaseDemand.findMany({
      // Closed, cancelled, received and allocated demands are finished: never bought again.
      where: { id: { in: demandIds }, status: { in: ACTIVE_DEMAND_STATUSES } },
      orderBy: { createdAt: 'asc' },
    }) : [];
    if (demandIds.length && demands.length !== demandIds.length) {
      throw new BadRequestException('One or more selected demand rows changed or are no longer available. Refresh the queue and select again.');
    }
    const selectedDemandIds = new Set(demands.map((demand: any) => demand.id));
    const unknownDemandCost = demandCostInputs.find((line: any) => !selectedDemandIds.has(String(line.purchaseDemandId)));
    if (unknownDemandCost) throw new BadRequestException('A demand cost override does not belong to the selected purchase demand');
    // A special-order tile line has no Product Master item; it is bought by its own code and unit.
    const invalidDemand = demands.find((demand: any) => !demand.productId && demand.sourceType !== 'tile_special_order');
    if (invalidDemand) throw new BadRequestException(`${invalidDemand.sku} must be linked to a Product Master SKU before purchase ordering`);
    if (directInputs.some((line: any) => !String(line.productId || '').trim())) throw new BadRequestException('Every direct PO line must select a Product Master SKU');
    const directProductIds = directInputs.map((line: any) => String(line.productId).trim());
    const demandProductIds = demands.map((demand: any) => String(demand.productId || '').trim()).filter(Boolean);
    const productIds = Array.from(new Set([...directProductIds, ...demandProductIds]));
    const products = productIds.length ? await this.prisma.product.findMany({ where: { id: { in: productIds }, status: 'active' } }) : [];
    const productById = new Map(products.map((product: any) => [product.id, product]));
    const demandCostById = new Map(demandCostInputs.map((line: any) => [String(line.purchaseDemandId), line]));
    const demandLines = demands.map((demand: any) => {
      const product: any = demand.productId
        ? productById.get(String(demand.productId || ''))
        : this.specialOrderUnitProduct(demand);
      if (!product) throw new BadRequestException(`${demand.sku} is not an active Product Master SKU`);
      const captured: any = demandCostById.get(demand.id) || {};
      const legacyCost = Number((demand.metadata || {})?.unitCost || 0);
      const rate = this.normalizeOptionalPurchaseRate({
        ...captured,
        enteredUnitCost: captured.enteredUnitCost ?? captured.unitCost ?? legacyCost,
      }, product, `${demand.sku} purchase rate`);
      // Optional part quantity (base units, or boxes + loose pieces): the rest stays to order on a later PO.
      const requested = this.demandPartRequest(captured, product, demand);
      return { demand, product, requested, ...rate };
    });
    const requestedByDemand = new Map<string, number>();
    for (const row of demandLines) if (row.requested !== null) requestedByDemand.set(row.demand.id, row.requested);
    const parts = await this.demandPartsToOrderTx(this.prisma as any, demands, requestedByDemand);
    // What goes on this PO for each demand: the part asked for, else all of it still to order.
    const partOf = (demand: any) => {
      const part = parts.get(demand.id)!;
      const quantity = requestedByDemand.get(demand.id) ?? part.free;
      const product = demandLines.find((row: any) => row.demand.id === demand.id)?.product;
      const factor = product ? stockFactor(product) : 1;
      // A boxed tile is bought in whole boxes; only the last loose tail of a demand may be ordered as it is.
      if (factor > 1 && !isAreaStock(product) && quantity < part.free && quantity % factor !== 0) {
        throw new BadRequestException(`${demand.sku}: order whole boxes (${factor} ${String(product?.baseUom || 'PC').toUpperCase()} per box). ${quantity} is not a whole number of boxes.`);
      }
      return { ...part, quantity, rest: part.free - quantity };
    };
    const demandParts = new Map<string, ReturnType<typeof partOf>>(demands.map((demand: any) => [demand.id, partOf(demand)] as const));
    const directLines = directInputs.map((line: any, index: number) => {
      const product: any = productById.get(String(line.productId || ''));
      if (!product) throw new BadRequestException(`Direct PO line ${index + 1} is not an active Product Master SKU`);
      const orderedQuantity = this.baseQuantity(line, product, `${product.sku} quantity`);
      const rate = this.normalizeOptionalPurchaseRate(line, product, `${product.sku} purchase rate`);
      return { product, orderedQuantity, ...rate, unit: String(product.baseUom || 'PC'), note: String(line.note || '').trim(), orderedInput: this.uomSnapshot(line, product) };
    });

    const selectedPreferredVendors = new Set(
      demands.map((demand: any) => String(demand.preferredVendorId || '').trim()).filter(Boolean),
    );
    const selectedVendorNames = new Set(
      demands.map((demand: any) => String(demand.vendorName || '').trim().toLowerCase()).filter(Boolean),
    );
    if (!input.vendorId && (selectedPreferredVendors.size > 1 || selectedVendorNames.size > 1)) {
      throw new BadRequestException('Selected demand lines belong to different suppliers. Choose one supplier explicitly or create separate purchase orders.');
    }

    const vendor = input.vendorId
      ? await (this.prisma as any).vendor.findUnique({ where: { id: input.vendorId } }).catch(() => null)
      : null;
    const vendorName = String(input.vendorName || vendor?.name || demands[0]?.vendorName || '').trim();
    if (!vendorName) throw new BadRequestException('Vendor name is required to create a purchase order');

    const poNumber = await this.generatePoNumber();
    const expectedDate = input.expectedDate ? new Date(input.expectedDate) : null;

    // Build commercial line drafts, then price once (header discount + GST).
    const commercialDrafts: Array<{
      kind: 'demand' | 'direct';
      demand?: any;
      product?: any;
      orderedQuantity: number;
      unitCost: number;
      enteredUnitCost: number;
      rateUom: string;
      rateUomFactor: number;
      costStatus: 'complete' | 'missing';
      unit: string;
      note?: string;
      sku: string;
      name: string;
      category: string;
      brand: string;
      finish: string | null;
      productId: string | null;
      purchaseDemandId?: string;
      orderedInput?: any;
    }> = [
      ...demandLines.map(({ demand, product, unitCost, enteredUnitCost, rateUom, rateUomFactor, costStatus }) => ({
        kind: 'demand' as const,
        demand,
        product,
        // The part asked for, else what the demand still has to buy and is on no PO yet
        // (quantity counts what already came in: common/demand-status.ts).
        orderedQuantity: demandParts.get(demand.id)!.quantity,
        unitCost,
        enteredUnitCost,
        rateUom,
        rateUomFactor,
        costStatus,
        unit: String(product.baseUom || 'PC'),
        sku: demand.sku,
        name: demand.name,
        category: demand.category,
        brand: demand.brand,
        finish: demand.finish || null,
        productId: demand.productId || null,
        purchaseDemandId: demand.id,
      })),
      ...directLines.map((row) => ({
        kind: 'direct' as const,
        product: row.product,
        orderedQuantity: row.orderedQuantity,
        unitCost: row.unitCost,
        enteredUnitCost: row.enteredUnitCost,
        rateUom: row.rateUom,
        rateUomFactor: row.rateUomFactor,
        costStatus: row.costStatus,
        unit: row.unit,
        note: row.note,
        orderedInput: row.orderedInput,
        sku: row.product.sku,
        name: row.product.name,
        category: row.product.category,
        brand: row.product.brand,
        finish: row.product.finish || null,
        productId: row.product.id,
      })),
    ];
    if (!commercialDrafts.length) throw new BadRequestException('No purchase order lines to create');

    const costCoverage = this.poCostCoverage(commercialDrafts);

    const priced = pricePoLines(
      commercialDrafts.map((row) => ({ orderedQuantity: row.orderedQuantity, unitCost: row.unitCost })),
      { discountPercent: input.discountPercent, taxRate: input.taxRate },
    );

    // One strict transaction, retried on a clash: two taps ordering the rest of the same demand at the
    // same moment cannot both pass the fresh check below; the one that loses retries and is refused.
    const po = await withSerializableRetry(() => this.prisma.$transaction(async (tx: any) => {
      // Checked again inside the transaction, on fresh rows, so a double tap cannot buy the same shortfall twice.
      const freshDemands = demands.length ? await tx.purchaseDemand.findMany({ where: { id: { in: demands.map((demand: any) => demand.id) } } }) : [];
      const freshParts = await this.demandPartsToOrderTx(tx, freshDemands, new Map(demands.map((demand: any) => [demand.id, demandParts.get(demand.id)!.quantity] as const)));
      const freshById = new Map(freshDemands.map((demand: any) => [demand.id, demand] as const));
      const order = await tx.purchaseOrder.create({
        data: {
          id: ulid(),
          poNumber,
          vendorId: input.vendorId || vendor?.id || null,
          vendorName,
          status: 'ordered',
          expectedDate,
          orderedAt: new Date(),
          createdBy: actorUserId,
          notes: input.notes || '',
          discountPercent: priced.totals.discountPercent,
          taxRate: priced.totals.taxRate > 0 ? priced.totals.taxRate : null,
          subtotal: priced.totals.subtotal,
          discountAmount: priced.totals.discountAmount,
          taxableValue: priced.totals.taxableValue,
          taxAmount: priced.totals.taxAmount,
          grandTotal: priced.totals.grandTotal,
          metadata: {
            source: demandIds.length && directLines.length ? 'mixed_purchase_order' : demandIds.length ? 'purchase_demand_queue' : 'direct_product_master',
            demandIds,
            demandParts: this.demandPartsAudit(demands, demandParts),
            directLineCount: directLines.length,
            commercial: {
              discountPercent: priced.totals.discountPercent,
              taxRate: priced.totals.taxRate,
              grandTotal: priced.totals.grandTotal,
              ...costCoverage,
            },
          },
          updatedAt: new Date(),
        },
      });

      for (let index = 0; index < commercialDrafts.length; index += 1) {
        const draft = commercialDrafts[index];
        const commercial = priced.lines[index];
        const netUnitCost = this.unitCostOf(commercial.taxableValue / Math.max(1, commercial.orderedQuantity));
        if (draft.kind === 'demand') {
          const demand = draft.demand;
          await tx.purchaseOrderLine.create({
            data: {
              id: ulid(),
              purchaseOrderId: order.id,
              purchaseDemandId: demand.id,
              productId: demand.productId || null,
              sku: demand.sku,
              name: demand.name,
              category: demand.category,
              brand: demand.brand,
              finish: demand.finish || null,
              // Demand quantities are in the product's base unit (pieces for a boxed tile).
              unit: String(draft.product?.baseUom || demand.unit || 'PC').toUpperCase(),
              orderedQuantity: commercial.orderedQuantity,
              enteredUnitCost: draft.enteredUnitCost,
              rateUom: draft.rateUom,
              rateUomFactor: draft.rateUomFactor,
              unitCost: commercial.unitCost,
              netUnitCost,
              costStatus: draft.costStatus,
              discountPercent: commercial.discountPercent,
              taxRate: commercial.taxRate,
              taxableValue: commercial.taxableValue,
              taxAmount: commercial.taxAmount,
              lineTotal: commercial.lineTotal,
              status: 'ordered',
              metadata: {
                sourceLineKey: demand.sourceLineKey,
                sourceOrderId: demand.sourceOrderId,
                sourceQuoteId: demand.sourceQuoteId,
                customerId: demand.customerId,
                ownerId: demand.ownerId,
                costStatus: draft.costStatus === 'complete' ? 'confirmed_on_po' : 'pending_supplier_rate',
                enteredRate: draft.costStatus === 'complete' ? draft.enteredUnitCost : null,
                rateUom: draft.rateUom,
                rateUomFactor: draft.rateUomFactor,
                normalizedBaseUnitCost: commercial.unitCost,
                netBaseUnitCost: netUnitCost,
                lineGross: commercial.lineGross,
                lineDiscount: commercial.lineDiscount,
                ...(demandParts.get(demand.id)!.rest > 0 ? { demandPart: { quantity: commercial.orderedQuantity, toOrderBefore: demandParts.get(demand.id)!.free, leftToOrder: demandParts.get(demand.id)!.rest } } : {}),
              },
              updatedAt: new Date(),
            },
          });
          if (input.vendorId && demand.productId) {
            await tx.productVendor.upsert({
              where: { productId_vendorId: { productId: demand.productId, vendorId: input.vendorId } },
              update: {
                vendorName,
                preferred: true,
                status: 'active',
                updatedAt: new Date(),
                metadata: { source: 'purchase_order', poNumber },
              },
              create: {
                id: ulid(),
                productId: demand.productId,
                vendorId: input.vendorId,
                vendorName,
                preferred: true,
                status: 'active',
                updatedAt: new Date(),
                metadata: { source: 'purchase_order', poNumber },
              },
            });
            await tx.reorderPolicy.upsert({
              where: { productId: demand.productId },
              update: {
                preferredVendorId: input.vendorId,
                reorderQuantity: Math.max(Number(demand.quantity || 0), 1),
                reorderPoint: 0,
                updatedAt: new Date(),
              },
              create: {
                id: ulid(),
                productId: demand.productId,
                preferredVendorId: input.vendorId,
                reorderQuantity: Math.max(Number(demand.quantity || 0), 1),
                reorderPoint: 0,
                updatedAt: new Date(),
              },
            });
          }
          const live: any = freshById.get(demand.id) || demand;
          const livePart = freshParts.get(demand.id)!;
          const onThisPo = commercial.orderedQuantity;
          const leftToOrder = Math.max(0, livePart.free - onThisPo);
          await tx.purchaseDemand.update({
            where: { id: demand.id },
            data: {
              // `ordered` once all of it is on purchase orders; while part is still to order it stays
              // open / partly received and remains on the pending list (common/demand-status.ts).
              status: leftToOrder > 0 ? activeDemandStatus({ ...live, status: 'open', orderedQuantity: Number(live.receivedQuantity || 0) + livePart.onPo + onThisPo }) : 'ordered',
              // In total on purchase orders, what already came in included: received + open PO parts + this PO line.
              orderedQuantity: Math.max(Number(live.orderedQuantity || 0), Number(live.receivedQuantity || 0) + livePart.onPo + onThisPo),
              vendorName,
              preferredVendorId: input.vendorId || demand.preferredVendorId || null,
              expectedDate,
              updatedAt: new Date(),
            },
          });
          continue;
        }

        const product: any = draft.product;
        await tx.purchaseOrderLine.create({
          data: {
            id: ulid(),
            purchaseOrderId: order.id,
            productId: product.id,
            sku: product.sku,
            name: product.name,
            category: product.category,
            brand: product.brand,
            finish: product.finish || null,
            unit: draft.unit,
            orderedQuantity: commercial.orderedQuantity,
            enteredUnitCost: draft.enteredUnitCost,
            rateUom: draft.rateUom,
            rateUomFactor: draft.rateUomFactor,
            unitCost: commercial.unitCost,
            netUnitCost,
            costStatus: draft.costStatus,
            discountPercent: commercial.discountPercent,
            taxRate: commercial.taxRate,
            taxableValue: commercial.taxableValue,
            taxAmount: commercial.taxAmount,
            lineTotal: commercial.lineTotal,
            status: 'ordered',
            metadata: {
              source: 'direct_product_master',
              internalCode: product.internalCode || null,
              note: draft.note || null,
              orderedInput: (draft as any).orderedInput || null,
              costStatus: draft.costStatus === 'complete' ? 'confirmed_on_po' : 'pending_supplier_rate',
              enteredRate: draft.costStatus === 'complete' ? draft.enteredUnitCost : null,
              rateUom: draft.rateUom,
              rateUomFactor: draft.rateUomFactor,
              normalizedBaseUnitCost: commercial.unitCost,
              netBaseUnitCost: netUnitCost,
              lineGross: commercial.lineGross,
              lineDiscount: commercial.lineDiscount,
            },
            updatedAt: new Date(),
          },
        });
        if (input.vendorId) {
          await tx.productVendor.upsert({
            where: { productId_vendorId: { productId: product.id, vendorId: input.vendorId } },
            update: { vendorName, preferred: true, status: 'active', updatedAt: new Date(), metadata: { source: 'direct_purchase_order', poNumber } },
            create: { id: ulid(), productId: product.id, vendorId: input.vendorId, vendorName, preferred: true, status: 'active', updatedAt: new Date(), metadata: { source: 'direct_purchase_order', poNumber } },
          });
          await tx.reorderPolicy.upsert({
            where: { productId: product.id },
            update: { preferredVendorId: input.vendorId, reorderQuantity: commercial.orderedQuantity, reorderPoint: 0, updatedAt: new Date() },
            create: { id: ulid(), productId: product.id, preferredVendorId: input.vendorId, reorderQuantity: commercial.orderedQuantity, reorderPoint: 0, updatedAt: new Date() },
          });
        }
      }

      await tx.auditEvent.create({
        data: {
          id: ulid(),
          actorUserId,
          action: 'purchase_order.create',
          entityType: 'PurchaseOrder',
          entityId: order.id,
          summary: `Created ${order.poNumber} for ${vendorName}`,
          metadata: {
            demandIds,
            // Per demand: how much went on this PO and how much is left to order on a later one.
            demandParts: stoneView(this.demandPartsAudit(demands, demandParts)),
            directLineCount: directLines.length,
            discountPercent: priced.totals.discountPercent,
            taxRate: priced.totals.taxRate,
            grandTotal: priced.totals.grandTotal,
            ...costCoverage,
          },
        },
      });
      return order;
    }, { isolationLevel: 'Serializable', timeout: 30000 }), 3, 'Someone ordered these items at the same moment. Refresh the pending list and try again.');

    return this.purchaseOrder(po.id);
  }

  /**
   * What of each demand may still go on a purchase order. A demand may be on several POs, each its
   * own line, as long as together they never cover more than it still has to bring in: the free
   * part is its part not on a PO (common/demand-status.ts), never more than the open PO lines leave
   * uncovered. A demand with no open PO line can be bought in full (as always). Throws when a demand
   * has nothing left to order or a requested part is more than that.
   */
  private async demandPartsToOrderTx(client: any, demands: any[], requested: Map<string, number>) {
    const out = new Map<string, { free: number; onPo: number; openPoNumbers: string[] }>();
    const ids = demands.map((demand: any) => demand.id).filter(Boolean);
    if (!ids.length) return out;
    const lines = await client.purchaseOrderLine.findMany({
      where: {
        purchaseDemandId: { in: ids },
        status: { notIn: ['cancelled', 'partial_received_cancelled', 'received'] },
        purchaseOrder: { status: { in: ['draft', 'ordered', 'partial_received'] } },
      },
      include: { purchaseOrder: { select: { poNumber: true } } },
    });
    const openByDemand = new Map<string, { quantity: number; poNumbers: string[] }>();
    for (const line of lines) {
      const left = Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0) - Number(line.cancelledQuantity || 0);
      if (left <= 0) continue;
      const entry = openByDemand.get(line.purchaseDemandId) || { quantity: 0, poNumbers: [] };
      entry.quantity += left;
      const poNumber = line.purchaseOrder?.poNumber || 'an open purchase order';
      if (!entry.poNumbers.includes(poNumber)) entry.poNumbers.push(poNumber);
      openByDemand.set(line.purchaseDemandId, entry);
    }
    for (const demand of demands) {
      const open = openByDemand.get(demand.id);
      const still = demandStillToCome(demand);
      // With open PO lines the larger of what the demand and its lines say is on order counts.
      const onPo = open ? Math.min(still, Math.max(demandOnPoQuantity(demand), open.quantity)) : 0;
      const free = Math.max(0, still - onPo);
      const where = open?.poNumbers.join(', ') || 'an open purchase order';
      if (free <= 0) {
        throw new BadRequestException(`${demand.sku} is already on ${where}. Receive or cancel that order before buying it again.`);
      }
      const want = requested.get(demand.id);
      if (want !== undefined && want > free) {
        const amount = (quantity: number) => (isAreaStock(demand) ? say(demand, quantity) : String(quantity));
        throw new BadRequestException(`${demand.sku}: only ${say(demand, free)} is still to order${open ? ` (${amount(onPo)} already on ${where})` : ''}. Enter ${amount(free)} or less.`);
      }
      out.set(demand.id, { free, onPo, openPoNumbers: open?.poNumbers || [] });
    }
    return out;
  }

  /**
   * The optional part quantity on a demand line of a new PO, in base units: `quantity` (base units)
   * or `boxes` + `loosePieces`. Null when none was given (the whole part still to order goes on).
   */
  private demandPartRequest(captured: any, product: any, demand: any): number | null {
    const given = (value: any) => value !== undefined && value !== null && String(value).trim() !== '';
    const hasPack = given(captured?.boxes) || given(captured?.packs) || given(captured?.loosePieces);
    if (isAreaStock(product) && given(captured?.sqft)) return this.baseQuantity({ sqft: captured.sqft }, product, `${demand.sku} quantity to order`);
    if (!hasPack && !given(captured?.quantity) && !given(captured?.orderedQuantity)) return null;
    return this.baseQuantity(
      hasPack ? { boxes: captured.boxes, packs: captured.packs, loosePieces: captured.loosePieces } : { quantity: captured.quantity ?? captured.orderedQuantity },
      product,
      `${demand.sku} quantity to order`,
    );
  }

  private demandPartsAudit(demands: any[], parts: Map<string, { quantity: number; free: number; rest: number }>) {
    return demands.map((demand: any) => {
      const part = parts.get(demand.id);
      return { demandId: demand.id, sku: demand.sku, unit: demand.unit, quantity: part?.quantity ?? 0, toOrderBefore: part?.free ?? 0, leftToOrder: part?.rest ?? 0, part: Boolean(part && part.rest > 0) };
    });
  }

  async updatePurchaseOrderStatus(id: string, status: string, actorUserId: string) {
    const allowed = ['draft', 'ordered', 'partial_received', 'received', 'closed'];
    if (status === 'cancelled') {
      throw new BadRequestException('Use cancelPurchaseOrder with a cancellation reason. Purchase orders are never deleted or silently cancelled.');
    }
    if (!allowed.includes(status)) throw new BadRequestException(`Invalid purchase order status: ${status}`);
    const order = await (this.prisma as any).purchaseOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Purchase order not found');
    if (['cancelled', 'closed'].includes(String(order.status || '')) && order.status !== status) {
      throw new BadRequestException(`${order.poNumber} is ${order.status} and cannot be reopened through a status update.`);
    }
    if (order.status === status) return this.purchaseOrder(id);
    // Received and part received come only from goods receipts, which also move
    // stock and demand. This call may only send a draft or close a finished order.
    if (['partial_received', 'received'].includes(status)) {
      throw new BadRequestException('Received quantities come from a goods receipt. Post a receipt against this order instead.');
    }
    if (status === 'draft') throw new BadRequestException(`${order.poNumber} has already been placed and cannot go back to draft.`);
    if (status === 'ordered' && order.status !== 'draft') {
      throw new BadRequestException(`${order.poNumber} is ${String(order.status).replace(/_/g, ' ')}; only a draft can be marked as ordered.`);
    }
    if (status === 'closed') {
      const lines = await (this.prisma as any).purchaseOrderLine.findMany({ where: { purchaseOrderId: id } });
      const stillToCome = lines.some((line: any) => Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0) - Number(line.cancelledQuantity || 0) > 0);
      if (stillToCome) throw new BadRequestException(`${order.poNumber} still has items to receive. Receive them, or cancel the order with a reason so the shortfall goes back to purchase demand.`);
    }
    const update: any = { status, updatedAt: new Date() };
    if (status === 'ordered') update.orderedAt = order.orderedAt || new Date();
    if (status === 'closed') update.closedAt = new Date();
    const updated = await (this.prisma as any).purchaseOrder.update({ where: { id }, data: update });
    await (this.prisma as any).auditEvent.create({
      data: {
        id: ulid(),
        actorUserId,
        action: 'purchase_order.status',
        entityType: 'PurchaseOrder',
        entityId: id,
        summary: `${order.poNumber} marked ${status}`,
        metadata: { status },
      },
    }).catch(() => null);
    return this.purchaseOrder(updated.id);
  }

  async cancelPurchaseOrder(id: string, reason: string, actorUserId: string) {
    const order = await (this.prisma as any).purchaseOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Purchase order not found');
    if (order.status === 'cancelled') return this.purchaseOrder(id);
    if (order.status === 'received' || order.status === 'closed') {
      throw new BadRequestException('A received or closed purchase order cannot be cancelled. To send goods back, open Supplier returns and choose its goods receipt.');
    }
    const given = await readReason(this.prisma, 'po_cancel', reason, { missing: 'Enter a cancellation reason.' });
    const cancellationReason = given.text;
    // One strict transaction, retried on a clash: a goods receipt posting at the same moment must
    // either land before the cancel (and be counted) or see the PO already cancelled.
    await withSerializableRetry(() => this.prisma.$transaction(async (tx: any) => {
      const live = await tx.purchaseOrder.findUnique({ where: { id } });
      if (!live || live.status === 'cancelled') return;
      if (live.status === 'received' || live.status === 'closed') {
        throw new BadRequestException('A received or closed purchase order cannot be cancelled. To send goods back, open Supplier returns and choose its goods receipt.');
      }
      const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: id } });
      const demandIds = Array.from(new Set(lines.map((line: any) => line.purchaseDemandId).filter(Boolean))) as string[];
      if (demandIds.length) {
        // Only this PO's own still-to-come part of each demand goes back to the pending list; a part
        // of the same demand on another open PO stays on that PO (common/demand-status.ts).
        const backByDemand = new Map<string, number>();
        for (const line of lines) {
          if (!line.purchaseDemandId) continue;
          const left = Math.max(0, Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0) - Number(line.cancelledQuantity || 0));
          backByDemand.set(line.purchaseDemandId, (backByDemand.get(line.purchaseDemandId) || 0) + left);
        }
        const demands = await tx.purchaseDemand.findMany({ where: { id: { in: demandIds } } });
        for (const demand of demands) {
          const status = String(demand.status || '');
          // A part-on-PO demand is still `open` (or partly received) while the rest is to order.
          const partOnPo = status === 'open' && demandOnPurchaseOrder(demand);
          if (!['ordered', 'partial_received'].includes(status) && !partOnPo) continue;
          const remaining = demandStillToCome(demand);
          if (remaining <= 0) continue;
          const received = Number(demand.receivedQuantity || 0);
          // What other open POs still bring for this demand after this one is off.
          const back = backByDemand.get(demand.id) || 0;
          const orderedLeft = Math.max(received, Number(demand.orderedQuantity || 0) - back);
          const stillOnOtherPo = Math.min(remaining, Math.max(0, orderedLeft - received));
          // Off the PO again: it must once more equal what its order row still waits for
          // (common/demand-status.ts). While it was on the PO, stock from elsewhere may have
          // filled some of the row (or the row was reduced), and that part must not be bought now.
          const row = demand.sourceReservationId ? await tx.reservation.findUnique({ where: { id: demand.sourceReservationId } }) : null;
          const waiting = row ? (row.status === 'backordered' ? Number(row.quantity || 0) : 0) : null;
          if (stillOnOtherPo > 0) {
            // Still part on another open PO: that part stays; the rest of the row is to order again.
            const after = { ...demand, status: 'open', orderedQuantity: received + stillOnOtherPo };
            const quantity = waiting !== null ? notOnPoQuantity(after, waiting) : Number(demand.quantity || 0);
            await tx.purchaseDemand.update({
              where: { id: demand.id },
              data: { status: activeDemandStatus({ ...after, quantity }), orderedQuantity: received + stillOnOtherPo, quantity, updatedAt: new Date() },
            });
            continue;
          }
          if (waiting === 0) {
            await tx.purchaseDemand.update({
              where: { id: demand.id },
              data: { status: received > 0 ? 'received' : 'cancelled', orderedQuantity: received, updatedAt: new Date() },
            });
            continue;
          }
          await tx.purchaseDemand.update({
            where: { id: demand.id },
            data: {
              status: received > 0 ? 'partial_received' : 'open',
              orderedQuantity: Math.max(0, received),
              ...(waiting !== null ? { quantity: notOnPoQuantity({ ...demand, status: 'open', orderedQuantity: received }, waiting) } : {}),
              updatedAt: new Date(),
            },
          });
        }
      }
      for (const line of lines) {
        const remaining = Math.max(0, Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0));
        await tx.purchaseOrderLine.update({
          where: { id: line.id },
          data: {
            cancelledQuantity: Number(line.cancelledQuantity || 0) + remaining,
            status: Number(line.receivedQuantity || 0) > 0 ? 'partial_received_cancelled' : 'cancelled',
            updatedAt: new Date(),
          },
        });
      }
      await tx.purchaseOrder.update({
        where: { id },
        data: {
          status: 'cancelled',
          closedAt: new Date(),
          notes: [String(live.notes || '').trim(), `Cancelled: ${cancellationReason}`].filter(Boolean).join('\n'),
          metadata: { ...(live.metadata || {}), cancellation: { reason: cancellationReason, cancelledAt: new Date().toISOString(), cancelledBy: actorUserId } },
          updatedAt: new Date(),
        },
      });
      await tx.auditEvent.create({
        data: {
          id: ulid(),
          actorUserId,
          action: 'purchase_order.cancel',
          entityType: 'PurchaseOrder',
          entityId: id,
          summary: `Cancelled ${order.poNumber}`,
          metadata: {
            poNumber: order.poNumber,
            vendorName: order.vendorName,
            lineCount: lines.length,
            demandIds,
            statusWas: live.status,
            reason: cancellationReason,
          },
        },
      });
      const items = await tx.product.findMany({ where: { id: { in: lines.map((line: any) => line.productId).filter(Boolean) } }, select: { id: true, baseUom: true, unit: true } });
      const itemById = new Map(items.map((item: any) => [item.id, item]));
      await saveReasonUse(tx, given, {
        entityType: 'PurchaseOrder', entityId: id, actorUserId,
        ...sameUnitTotal(lines.map((line: any) => ({ quantity: Math.max(0, Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0)), unit: baseUnit(itemById.get(line.productId) || line) }))),
      });
    }, { isolationLevel: 'Serializable', timeout: 30000 }), 3, 'Someone changed this purchase order at the same moment. Please try again.');

    return this.purchaseOrder(id);
  }

  /** The same receipt sent twice at one moment (a double tap): the second is answered with the receipt the first one made. */
  async receivePurchaseOrder(input: ReceivePurchaseOrderInput, actorUserId: string) {
    try { return await this.postPurchaseReceipt(input, actorUserId); } catch (error) {
      const key = String((input as any).idempotencyKey || '').trim();
      const made = key ? await (this.prisma as any).goodsReceiptNote.findUnique({ where: { idempotencyKey: key } }) : null;
      if (!made) throw error;
      return (await this.decorateGrns([made]))[0];
    }
  }

  private async postPurchaseReceipt(input: ReceivePurchaseOrderInput, actorUserId: string) {
    const idempotencyKey = String((input as any).idempotencyKey || '').trim() || null;
    if (idempotencyKey) {
      const existing = await (this.prisma as any).goodsReceiptNote.findUnique({ where: { idempotencyKey } });
      if (existing) return (await this.decorateGrns([existing]))[0];
    }
    if (!input.purchaseOrderId) throw new BadRequestException('Purchase order is required for GRN receiving');
    const receivedDate = this.normalizeReceivedDate(input.receivedDate);
    const po = await (this.prisma as any).purchaseOrder.findUnique({ where: { id: input.purchaseOrderId } });
    if (!po) throw new NotFoundException('Purchase order not found');
    if (po.status === 'cancelled' || po.status === 'closed') throw new BadRequestException('This purchase order is closed or cancelled');
    const poLines = await (this.prisma as any).purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    const productIds = Array.from(new Set(poLines.map((line: any) => line.productId).filter(Boolean))) as string[];
    const products = productIds.length ? await this.prisma.product.findMany({ where: { id: { in: productIds } } }) : [];
    const productMap = new Map(products.map((product: any) => [product.id, product]));
    const lineInputs = this.normalizeLines(input.lines);
    // Never infer a full receipt. A browser refresh or an empty form must not
    // silently inward every outstanding line on the purchase order.
    const selected = lineInputs;
    if (!selected.length) throw new BadRequestException('Enter at least one received quantity');

    // Tried again when someone sends or receives the same goods at that moment: each try takes a new number and reads everything afresh.
    const grn = await withSerializableRetry(async () => {
    const grnNumber = await this.generateGrnNumber();
    return this.prisma.$transaction(async (tx: any) => {
      // A back-dated receipt must not land in a closed stock month.
      await assertInventoryPeriodOpenTx(tx, receivedDate);
      // Re-read the PO inside the transaction: a receipt posted a moment ago must count.
      const livePo = await tx.purchaseOrder.findUnique({ where: { id: po.id } });
      if (!livePo || livePo.status === 'cancelled' || livePo.status === 'closed') throw new BadRequestException('This purchase order is closed or cancelled');
      const livePoLines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
      const lineMap = new Map(livePoLines.map((line: any) => [line.id, line]));
      // Two rows for the same PO line (two batches, or a double submit) are added
      // together before checking what is still to come on that line.
      const receivedByLine = new Map<string, number>();
      // One purchase line has one rate, typed on any of its rows.
      const rateRowByLine = new Map<string, any>();
      // Stone never measures exactly what was ordered. The receiver says "this is all of it, as measured".
      const measuredLines = new Set<string>();
      for (const row of selected) {
        const line = lineMap.get(String(row.purchaseOrderLineId || '')) as any;
        if (!line) throw new BadRequestException('One GRN line does not belong to this purchase order');
        const product = line.productId ? productMap.get(line.productId) as any : null;
        const received = this.baseQuantity(row, product || this.specialOrderUnitProduct(line), `${line.sku} received quantity`);
        receivedByLine.set(line.id, (receivedByLine.get(line.id) || 0) + received);
        if (row.measured === true) {
          if (!isAreaStock(product)) throw new BadRequestException(`${line.sku} is counted in pieces or boxes. Only granite and other stone can be closed as measured.`);
          measuredLines.add(line.id);
        }
        const rate = row.enteredUnitCost ?? row.unitCost;
        if (rate === undefined || rate === null || String(rate).trim() === '') continue;
        const other = rateRowByLine.get(line.id);
        if (!other) rateRowByLine.set(line.id, row);
        else if (Number(other.enteredUnitCost ?? other.unitCost) !== Number(rate) || String(other.rateUom || '') !== String(row.rateUom || '')) {
          throw new BadRequestException(`${line.sku} has two different rates on this receipt. Enter one rate for the item.`);
        }
      }
      for (const [lineId, total] of receivedByLine.entries()) {
        const line = lineMap.get(lineId) as any;
        const remaining = Math.max(0, Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0) - Number(line.cancelledQuantity || 0));
        const item = line.productId ? productMap.get(line.productId) : null;
        if (measuredLines.has(lineId) && remaining > 0) {
          if (total !== remaining) lineMap.set(lineId, await this.closeAsMeasuredTx(tx, { po, line, product: item, difference: total - remaining, grnNumber, actorUserId }));
          continue;
        }
        if (total > remaining) {
          if (isAreaStock(item) && remaining > 0) {
            throw new BadRequestException(`${line.sku}: ${say(item, total)} entered, ${say(item, total - remaining)} more than the ${say(item, remaining)} still to come on ${po.poNumber}. If the slabs really measure this, choose "This is all of it, as measured".`);
          }
          const amount = (quantity: number) => (isAreaStock(item) ? say(item, quantity) : String(quantity));
          throw new BadRequestException(`${line.sku}: ${amount(total)} entered on this receipt, but only ${amount(remaining)} is still to come on ${po.poNumber}`);
        }
      }
      const runningReceived = new Map<string, number>(livePoLines.map((line: any) => [line.id, Number(line.receivedQuantity || 0)]));
      const capturedRateLineIds: string[] = [];
      const pendingCostLineIds: string[] = [];
      const receiptLocation = input.locationId
        ? await this.resolveStockLocationTx(tx, input.locationId)
        : await this.ensureDefaultLocationTx(tx);
      const note = await tx.goodsReceiptNote.create({
        data: {
          id: ulid(),
          grnNumber,
          idempotencyKey,
          purchaseOrderId: po.id,
          vendorId: po.vendorId || null,
          vendorName: po.vendorName,
          supplierChallan: input.supplierChallan || null,
          supplierBill: input.supplierBill || null,
          receivedDate,
          receivedBy: actorUserId,
          ...(await readReceiptFreightTx(tx, input.freight, actorUserId)),
          status: 'posted',
          notes: input.notes || '',
          updatedAt: new Date(),
        },
      });

      // Rows of one purchase line (one per shade) are posted together, so its waiting order can be
      // given one shade. Their batch numbers keep the order they were typed in.
      const firstRowOf = new Map<string, number>();
      selected.forEach((row: any, index: number) => { const id = String(row.purchaseOrderLineId || ''); if (!firstRowOf.has(id)) firstRowOf.set(id, index); });
      const ordered = selected.map((row: any, lineIndex: number) => ({ row, lineIndex, first: Number(firstRowOf.get(String(row.purchaseOrderLineId || ''))) }))
        .sort((left: any, right: any) => left.first - right.first || left.lineIndex - right.lineIndex);
      const lineTotals = { accepted: 0, damaged: 0 };
      for (const [position, { row, lineIndex, first }] of ordered.entries()) {
        if (lineIndex === first) { lineTotals.accepted = 0; lineTotals.damaged = 0; }
        const lastRowOfLine = ordered[position + 1]?.first !== first;
        const line = lineMap.get(String(row.purchaseOrderLineId || '')) as any;
        if (!line) throw new BadRequestException('One GRN line does not belong to this purchase order');
        const product = line.productId ? productMap.get(line.productId) as any : null;
        const received = this.baseQuantity(row, product || this.specialOrderUnitProduct(line), `${line.sku} received quantity`);
        const damaged = typedStock(product, row.damagedQuantity, `${line.sku} damaged quantity`, { zero: true });
        if (damaged > received) throw new BadRequestException(`${line.sku} damaged quantity cannot exceed received quantity`);
        const accepted = received - damaged;
        lineTotals.accepted += accepted;
        lineTotals.damaged += damaged;
        const shade = this.receivedShade(row, line.productId ? product : null);
        const damageReason = await this.damageReasonTx(tx, row, damaged, line.sku, product);

        const rateRow = rateRowByLine.get(line.id) || row;
        const hasRateAmount = rateRowByLine.has(line.id);
        // An earlier row of this line has just saved the rate: nothing left to enter or refuse.
        const hasRateInput = !capturedRateLineIds.includes(line.id) && (hasRateAmount || row.rateUom !== undefined);
        const rateMissing = String(line.costStatus || '') !== 'complete' || Number(line.unitCost || 0) <= 0 || Number(line.netUnitCost || 0) <= 0;
        let effectiveLine = line;
        if (rateMissing && hasRateAmount) {
          const normalizedRate = this.normalizePurchaseRate(rateRow, product || this.specialOrderUnitProduct(line), `${line.sku} inward supplier rate`);
          const pricedLine = pricePoLines(
            [{ orderedQuantity: Number(line.orderedQuantity || 0), unitCost: normalizedRate.unitCost }],
            { discountPercent: po.discountPercent, taxRate: po.taxRate },
          ).lines[0];
          const netUnitCost = this.unitCostOf(pricedLine.taxableValue / Math.max(1, pricedLine.orderedQuantity));
          effectiveLine = await tx.purchaseOrderLine.update({
            where: { id: line.id },
            data: {
              enteredUnitCost: normalizedRate.enteredUnitCost,
              rateUom: normalizedRate.rateUom,
              rateUomFactor: normalizedRate.rateUomFactor,
              unitCost: pricedLine.unitCost,
              netUnitCost,
              costStatus: 'complete',
              discountPercent: pricedLine.discountPercent,
              taxRate: pricedLine.taxRate,
              taxableValue: pricedLine.taxableValue,
              taxAmount: pricedLine.taxAmount,
              lineTotal: pricedLine.lineTotal,
              metadata: {
                ...(line.metadata || {}),
                costStatus: 'confirmed_during_inward',
                enteredRate: normalizedRate.enteredUnitCost,
                rateUom: normalizedRate.rateUom,
                rateUomFactor: normalizedRate.rateUomFactor,
                normalizedBaseUnitCost: pricedLine.unitCost,
                netBaseUnitCost: netUnitCost,
                lineGross: pricedLine.lineGross,
                lineDiscount: pricedLine.lineDiscount,
                inwardRateCapturedAt: new Date().toISOString(),
                inwardRateCapturedBy: actorUserId,
              },
              updatedAt: new Date(),
            },
          });
          capturedRateLineIds.push(line.id);
          lineMap.set(line.id, effectiveLine);
          await tx.auditEvent.create({
            data: {
              id: ulid(),
              actorUserId,
              action: 'purchase_order.rate_capture_on_inward',
              entityType: 'PurchaseOrderLine',
              entityId: line.id,
              summary: `Captured previously missing supplier rate for ${line.sku} during inward`,
              metadata: {
                purchaseOrderId: po.id,
                poNumber: po.poNumber,
                enteredRate: normalizedRate.enteredUnitCost,
                rateUom: normalizedRate.rateUom,
                normalizedBaseUnitCost: pricedLine.unitCost,
                netBaseUnitCost: netUnitCost,
              },
            },
          });
        } else if (!rateMissing && hasRateInput) {
          throw new BadRequestException(`${line.sku} already has a locked PO rate. Remove receipt-level rate fields.`);
        }
        const receiptCost = this.resolvePoReceiptCost(effectiveLine);
        if (receiptCost.costStatus === 'pending') pendingCostLineIds.push(line.id);

        const receiptLine = await tx.goodsReceiptLine.create({
          data: {
            id: ulid(),
            goodsReceiptNoteId: note.id,
            purchaseOrderLineId: line.id,
            productId: line.productId || null,
            sku: line.sku,
            name: line.name,
            orderedQuantity: Number(line.orderedQuantity || 0),
            receivedQuantity: received,
            acceptedQuantity: accepted,
            damagedQuantity: damaged,
            location: row.location || receiptLocation.name,
            unitCost: receiptCost.unitCost,
            costStatus: receiptCost.costStatus,
            metadata: {
              purchaseDemandId: line.purchaseDemandId,
              note: row.note || '',
              ...(damageReason ? { damageReason: damageReason.text } : {}),
              locationId: receiptLocation.id,
              costSource: receiptCost.source,
              costStatus: receiptCost.costStatus,
              poUnitCost: Number(effectiveLine.unitCost || 0),
              poNetUnitCost: Number(effectiveLine.netUnitCost || 0),
              poEnteredRate: Number(effectiveLine.enteredUnitCost || 0),
              poRateUom: effectiveLine.rateUom,
              poRateUomFactor: Number(effectiveLine.rateUomFactor || 1),
              uomConversion: this.uomSnapshot(row, product),
            },
          },
        });

        let lot: any = null;
        if (line.productId) {
          lot = await tx.inventoryLot.create({
            data: {
              id: ulid(), lotNumber: `${grnNumber}-${String(lineIndex + 1).padStart(3, '0')}`,
              productId: line.productId, sourceType: 'grn', sourceId: note.id, sourceLineId: receiptLine.id,
              supplierBatch: row.supplierBatch || null, qualityStatus: damaged === received ? 'damaged' : 'available',
              receivedAt: note.receivedDate, unitCost: receiptCost.unitCost, status: 'active',
              costStatus: receiptCost.costStatus,
              ...shade, slabs: receivedSlabs(row, product) as any, attributes: { ...(row.attributes || {}), shade: shade.shade, caliber: row.caliber || null, grade: row.grade || null },
              metadata: {
                purchaseOrderId: po.id,
                purchaseOrderLineId: line.id,
                costSource: receiptCost.source,
                costStatus: receiptCost.costStatus,
                poCostSnapshot: {
                  enteredRate: Number(effectiveLine.enteredUnitCost || 0),
                  rateUom: effectiveLine.rateUom,
                  rateUomFactor: Number(effectiveLine.rateUomFactor || 1),
                  preDiscountBaseUnitCost: Number(effectiveLine.unitCost || 0),
                  netBaseUnitCost: Number(effectiveLine.netUnitCost || 0),
                  discountPercent: Number(effectiveLine.discountPercent || 0),
                  taxRate: Number(effectiveLine.taxRate || 0),
                },
                uomConversion: this.uomSnapshot(row, product),
              },
              createdBy: actorUserId, updatedAt: new Date(),
            },
          });
          await tx.goodsReceiptLine.update({ where: { id: receiptLine.id }, data: { lotId: lot.id } });
        }

        await saveReasonUse(tx, damageReason, { entityType: 'GoodsReceiptNote', entityId: note.id, actorUserId, quantity: damaged, unit: baseUnit(product || this.specialOrderUnitProduct(line)) });

        const lineReceived = Number(runningReceived.get(line.id) || 0) + accepted;
        runningReceived.set(line.id, lineReceived);
        const lineStatus = lineReceived >= Number(line.orderedQuantity || 0) ? 'received' : 'partial_received';
        await tx.purchaseOrderLine.update({
          where: { id: line.id },
          data: { receivedQuantity: lineReceived, status: lineStatus, updatedAt: new Date() },
        });

        if (line.productId && lot) {
          await this.addReceivedStockTx(tx, {
            productId: line.productId,
            lotId: lot.id,
            receivedQuantity: received,
            damagedQuantity: damaged,
            unitCost: receiptCost.unitCost,
            costSource: receiptCost.source,
            reason: `GRN ${grnNumber} against ${po.poNumber}`,
            actorUserId,
            locationId: receiptLocation.id,
            referenceId: note.id,
            sourceDocumentNo: grnNumber,
            // Business date of the receipt, so a back-dated receipt counts in its own stock period.
            effectiveAt: receivedDate,
          });
        }
        if (!lastRowOfLine) continue;

        // Everything received on this line is in stock now. The order it was bought for
        // (PO line -> purchase demand -> its waiting reservation) is filled first.
        const lineAccepted = lineTotals.accepted;
        const demand = line.purchaseDemandId ? await tx.purchaseDemand.findUnique({ where: { id: line.purchaseDemandId } }) : null;
        const specialOrder = demand && !line.productId && lineAccepted > 0
          ? await this.allocateSpecialOrderReceiptTx(tx, demand, lineAccepted, actorUserId, note.id, grnNumber)
          : null;

        let fills: BackorderFill[] = [];
        if (line.productId && lineAccepted > 0) {
          fills = await this.autoReserveBackordersTx(tx, line.productId, actorUserId, {
            preferReservationIds: demand?.sourceReservationId && !TERMINAL_DEMAND_STATUSES.includes(String(demand.status || '')) ? [demand.sourceReservationId] : [],
            // These goods came on the demand's own PO: they fill its PO part, never its part still to order.
            incomingForDemand: demand ? { demandId: demand.id, quantity: lineAccepted } : null,
            sourceDocumentNo: grnNumber,
          });
        }

        if (demand) {
          // Read again: the fill above may have marked it allocated or added to what its order holds.
          const live = (await tx.purchaseDemand.findUnique({ where: { id: demand.id } })) || demand;
          const demandReceived = Number(live.receivedQuantity || 0) + lineAccepted;
          const demandStatus = await this.demandStatusAfterReceiptTx(tx, live, demandReceived, specialOrder);
          const ownFill = fills.filter((fill) => fill.reservationId === live.sourceReservationId).reduce((sum, fill) => sum + fill.quantity, 0);
          const givenTo = fills.filter((fill) => fill.reservationId !== live.sourceReservationId)
            .map((fill) => ({ salesOrderId: fill.salesOrderId, orderNumber: fill.orderNumber, quantity: fill.sellingQuantity, unit: fill.unit, baseQuantity: fill.quantity }));
          const metadata = live.metadata && typeof live.metadata === 'object' && !Array.isArray(live.metadata) ? live.metadata as any : {};
          await tx.purchaseDemand.update({
            where: { id: live.id },
            data: {
              receivedQuantity: demandReceived,
              status: demandStatus,
              metadata: {
                ...metadata,
                lastReceipt: {
                  grnNumber, grnId: note.id, acceptedQuantity: lineAccepted, damagedQuantity: lineTotals.damaged,
                  toOwnOrder: specialOrder ? lineAccepted : ownFill, givenTo, at: new Date().toISOString(),
                },
              },
              updatedAt: new Date(),
            },
          });
          // Goods that arrive after the order was already delivered finish the demand now.
          if (demandStatus === 'received' || demandStatus === 'allocated') await closeFinishedDemandsTx(tx, live.sourceOrderId);
        }
      }

      if (capturedRateLineIds.length || measuredLines.size) await this.refreshPurchaseOrderCommercialTotalsTx(tx, po);
      await this.refreshPurchaseOrderStatusTx(tx, po.id);
      await spreadReceiptFreightTx(tx, note.id);
      await tx.auditEvent.create({
        data: {
          id: ulid(),
          actorUserId,
          action: 'grn.post',
          entityType: 'GoodsReceiptNote',
          entityId: note.id,
          summary: `Posted ${note.grnNumber} for ${po.poNumber}`,
          metadata: { purchaseOrderId: po.id, inwardRateCapturedLineIds: capturedRateLineIds, pendingCostLineIds },
        },
      });
      return note;
    }, { isolationLevel: 'Serializable', timeout: 30000 });
    }, 4, 'Someone was sending or receiving the same goods at that moment. Nothing was saved. Please try again.');

    const [decorated] = await this.decorateGrns([grn]);
    return decorated;
  }

  async createManualGoodsReceipt(input: ManualGoodsReceiptInput, actorUserId: string) {
    const idempotencyKey = String(input.idempotencyKey || '').trim() || null;
    if (idempotencyKey) {
      const existing = await (this.prisma as any).goodsReceiptNote.findUnique({ where: { idempotencyKey } });
      if (existing) return (await this.decorateGrns([existing]))[0];
    }
    const vendor = input.vendorId
      ? await (this.prisma as any).vendor.findUnique({ where: { id: input.vendorId } }).catch(() => null)
      : null;
    const vendorName = String(input.vendorName || vendor?.name || '').trim();
    if (!vendorName) throw new BadRequestException('Vendor name is required');
    const receivedDate = this.normalizeReceivedDate(input.receivedDate);
    const lines = this.normalizeLines(input.lines);
    if (!lines.length) throw new BadRequestException('Add at least one SKU to receive');
    const productIds = Array.from(new Set(lines.map((line: any) => String(line.productId || '').trim()).filter(Boolean)));
    const products = productIds.length ? await this.prisma.product.findMany({ where: { id: { in: productIds } } }) : [];
    const productMap = new Map(products.map((product: any) => [product.id, product]));
    // "+ New one-off item" rows: checked here, and the item is created inside the GRN transaction below.
    const oneOffDrafts = new Map<number, OneOffSpec>();
    for (const [lineIndex, row] of lines.entries()) {
      if (!row?.newOneOff || row.productId) continue;
      const draft = row.newOneOff as OneOffInput;
      const size = draft.tileSizeId ? await this.prisma.tileSize.findUnique({ where: { id: String(draft.tileSizeId) } }) : null;
      if (draft.tileSizeId && (!size || size.status !== 'active')) throw new BadRequestException('Choose an active tile size for the new one-off item, or type the size.');
      const spec = normalizeOneOffInput(draft, size);
      oneOffDrafts.set(lineIndex, { ...spec, vendorId: spec.vendorId || input.vendorId || vendor?.id || null, vendorName: spec.vendorName || vendorName });
    }
    const grn = await withSerializableRetry(async () => {
    const grnNumber = await this.generateGrnNumber();
    // Copies: a try that was undone must not leave its supplier behind for the next one.
    const oneOffSpecs = new Map(Array.from(oneOffDrafts, ([index, spec]) => [index, { ...spec }] as [number, OneOffSpec]));
    return this.prisma.$transaction(async (tx: any) => {
      // A back-dated receipt must not land in a closed stock month.
      await assertInventoryPeriodOpenTx(tx, receivedDate);
      const receiptLocation = input.locationId
        ? await this.resolveStockLocationTx(tx, input.locationId)
        : await this.ensureDefaultLocationTx(tx);
      const why = await readOptionalReason(tx, 'receipt_no_po', input.reason);
      // A typed supplier name that is not in the supplier list is added to it (5 Dec 2026),
      // so the next PO or receipt can pick it. Same name, any case, reuses the existing supplier.
      const supplierId = input.vendorId || vendor?.id || await this.supplierByNameTx(tx, vendorName, actorUserId, grnNumber);
      for (const spec of oneOffSpecs.values()) if (!spec.vendorId) spec.vendorId = supplierId;
      const note = await tx.goodsReceiptNote.create({
        data: {
          id: ulid(),
          idempotencyKey,
          grnNumber,
          vendorId: supplierId,
          vendorName,
          supplierChallan: input.supplierChallan || null,
          supplierBill: input.supplierBill || null,
          receivedDate,
          receivedBy: actorUserId,
          ...(await readReceiptFreightTx(tx, input.freight, actorUserId)),
          notes: [why ? `Reason: ${why.text}` : '', input.notes || ''].filter(Boolean).join(' • '),
          updatedAt: new Date(),
        },
      });

      const createdOneOffs: Array<{ id: string; sku: string; name: string }> = [];
      // Waiting orders are filled after every row is in, so two shades of one item can be weighed together.
      const gained = new Set<string>();
      const came: Array<{ quantity: number; unit: string }> = [];
      for (const [lineIndex, row] of lines.entries()) {
        const oneOffSpec = oneOffSpecs.get(lineIndex);
        const product = (oneOffSpec
          ? await createOneOffProductTx(tx, oneOffSpec, actorUserId, { source: 'manual_grn', grnNumber })
          : productMap.get(String(row.productId || ''))) as any;
        if (!product) throw new BadRequestException('Manual GRN rows must use an existing Product Master SKU, or add a new one-off item');
        if (oneOffSpec) createdOneOffs.push({ id: product.id, sku: product.sku, name: product.name });
        const received = this.baseQuantity(row, product, `${product.sku} received quantity`);
        const damaged = typedStock(product, row.damagedQuantity, `${product.sku} damaged quantity`, { zero: true });
        if (damaged > received) throw new BadRequestException(`${product.sku} damaged quantity cannot exceed received quantity`);
        const accepted = received - damaged;
        const shade = this.receivedShade(row, product);
        const damageReason = await this.damageReasonTx(tx, row, damaged, product.sku, product);
        const manualRate = this.normalizePurchaseRate(row, product, `${product.sku} manual GRN rate`);
        const receiptCost = { unitCost: manualRate.unitCost, source: 'manual_grn_entered_rate' };

        const receiptLine = await tx.goodsReceiptLine.create({
          data: {
            id: ulid(),
            goodsReceiptNoteId: note.id,
            productId: product.id,
            sku: product.sku,
            name: product.name,
            orderedQuantity: received,
            receivedQuantity: received,
            acceptedQuantity: accepted,
            damagedQuantity: damaged,
            location: row.location || receiptLocation.name,
            unitCost: receiptCost.unitCost,
            metadata: {
              manualReason: why?.text || '',
              ...(damageReason ? { damageReason: damageReason.text } : {}),
              locationId: receiptLocation.id,
              costSource: receiptCost.source,
              enteredRate: manualRate.enteredUnitCost,
              rateUom: manualRate.rateUom,
              rateUomFactor: manualRate.rateUomFactor,
              uomConversion: this.uomSnapshot(row, product),
            },
          },
        });

        const lot = await tx.inventoryLot.create({
          data: {
            id: ulid(), lotNumber: `${grnNumber}-${String(lineIndex + 1).padStart(3, '0')}`,
            productId: product.id, sourceType: 'manual_grn', sourceId: note.id, sourceLineId: receiptLine.id,
            supplierBatch: row.supplierBatch || null, qualityStatus: damaged === received ? 'damaged' : 'available',
            receivedAt: note.receivedDate, unitCost: receiptCost.unitCost, status: 'active',
            ...shade, slabs: receivedSlabs(row, product) as any, attributes: { ...(row.attributes || {}), shade: shade.shade, caliber: row.caliber || null, grade: row.grade || null },
            metadata: {
              manualReason: why?.text || '',
              costSource: receiptCost.source,
              enteredRate: manualRate.enteredUnitCost,
              rateUom: manualRate.rateUom,
              rateUomFactor: manualRate.rateUomFactor,
              uomConversion: this.uomSnapshot(row, product),
            },
            createdBy: actorUserId, updatedAt: new Date(),
          },
        });
        await tx.goodsReceiptLine.update({ where: { id: receiptLine.id }, data: { lotId: lot.id } });

        await saveReasonUse(tx, damageReason, { entityType: 'GoodsReceiptNote', entityId: note.id, actorUserId, quantity: damaged, unit: baseUnit(product) });
        came.push({ quantity: received, unit: baseUnit(product) });
        if (received > 0) {
          if (accepted > 0) gained.add(product.id);
          await this.addReceivedStockTx(tx, {
            productId: product.id,
            lotId: lot.id,
            receivedQuantity: received,
            damagedQuantity: damaged,
            unitCost: receiptCost.unitCost,
            costSource: receiptCost.source,
            reason: `Manual GRN ${grnNumber} from ${vendorName}`,
            actorUserId,
            locationId: receiptLocation.id,
            referenceId: note.id,
            sourceDocumentNo: grnNumber,
            effectiveAt: receivedDate,
          });
        }
      }
      for (const productId of gained) await this.autoReserveBackordersTx(tx, productId, actorUserId, { sourceDocumentNo: grnNumber });
      await saveReasonUse(tx, why, { entityType: 'GoodsReceiptNote', entityId: note.id, actorUserId, ...sameUnitTotal(came) });
      await spreadReceiptFreightTx(tx, note.id);

      await tx.auditEvent.create({
        data: {
          id: ulid(),
          actorUserId,
          action: 'grn.manual_post',
          entityType: 'GoodsReceiptNote',
          entityId: note.id,
          summary: `Posted manual GRN ${note.grnNumber} from ${vendorName}${createdOneOffs.length ? ` with new one-off item${createdOneOffs.length === 1 ? '' : 's'} ${createdOneOffs.map((row) => row.sku).join(', ')}` : ''}`,
          metadata: { vendorName, ...(createdOneOffs.length ? { oneOffItems: createdOneOffs } : {}) },
        },
      });
      return note;
      // Same strict mode as the PO receipt: two postings for one item cannot overwrite each other.
    }, { isolationLevel: 'Serializable', timeout: 20000 });
    }, 4, 'Someone was sending or receiving the same goods at that moment. Nothing was saved. Please try again.');

    const [decorated] = await this.decorateGrns([grn]);
    return decorated;
  }

  async correctGoodsReceipt(input: CorrectGoodsReceiptInput, actorUserId: string) {
    const id = String(input.goodsReceiptNoteId || '').trim();
    if (!id) throw new BadRequestException('Goods receipt is required');
    const given = await readReason(this.prisma, 'receipt_correct', input.reason, { min: 8, missing: 'Enter a clear correction reason of at least 8 characters' });
    const reason = given.text;
    const receivedDate = this.normalizeReceivedDate(input.receivedDate);
    const expectedUpdatedAt = new Date(input.expectedUpdatedAt);
    if (!Number.isFinite(expectedUpdatedAt.getTime())) throw new BadRequestException('Refresh the receipt before correcting it');

    const corrected = await this.prisma.$transaction(async (tx: any) => {
      const current = await tx.goodsReceiptNote.findUnique({ where: { id } });
      if (!current) throw new NotFoundException('Goods receipt not found');
      if (new Date(current.updatedAt).getTime() !== expectedUpdatedAt.getTime()) {
        throw new BadRequestException('This receipt changed after you opened it. Refresh and review the latest record before correcting it.');
      }

      let vendorId = current.vendorId;
      let vendorName = current.vendorName;
      if (!current.purchaseOrderId) {
        if (input.vendorId) {
          const vendor = await tx.vendor.findUnique({ where: { id: input.vendorId } });
          if (!vendor || vendor.status !== 'active') throw new BadRequestException('Choose an active supplier');
          vendorId = vendor.id;
          vendorName = vendor.name;
        } else if (input.vendorName !== undefined) {
          vendorName = String(input.vendorName || '').trim();
          vendorId = null;
        }
        if (!vendorName) throw new BadRequestException('Supplier name is required');
      }

      const before = {
        vendorId: current.vendorId || null,
        vendorName: current.vendorName,
        receivedDate: current.receivedDate,
        supplierChallan: current.supplierChallan || null,
        supplierBill: current.supplierBill || null,
        notes: current.notes || '',
      };
      const after = {
        vendorId: vendorId || null,
        vendorName,
        receivedDate,
        supplierChallan: input.supplierChallan === undefined ? current.supplierChallan : String(input.supplierChallan || '').trim() || null,
        supplierBill: input.supplierBill === undefined ? current.supplierBill : String(input.supplierBill || '').trim() || null,
        notes: input.notes === undefined ? current.notes : String(input.notes || '').trim(),
      };
      const changed = JSON.stringify({ ...before, receivedDate: new Date(before.receivedDate).toISOString() })
        !== JSON.stringify({ ...after, receivedDate: new Date(after.receivedDate).toISOString() });
      if (!changed) throw new BadRequestException('Change at least one receipt header field before saving the correction');
      if (new Date(before.receivedDate).getTime() !== new Date(after.receivedDate).getTime()) {
        // Moving a receipt date into, or out of, a closed stock month would change that month's books.
        await assertInventoryPeriodOpenTx(tx, before.receivedDate);
        await assertInventoryPeriodOpenTx(tx, after.receivedDate);
      }

      const correction = {
        correctedAt: new Date().toISOString(),
        correctedBy: actorUserId,
        reason,
        before,
        after,
      };
      const priorMetadata = current.metadata && typeof current.metadata === 'object' ? current.metadata : {};
      const priorCorrections = Array.isArray(priorMetadata.corrections) ? priorMetadata.corrections : [];
      const now = new Date();
      const updated = await tx.goodsReceiptNote.update({
        where: { id },
        data: {
          ...after,
          metadata: { ...priorMetadata, corrections: [...priorCorrections, correction] },
          updatedAt: now,
        },
      });
      const lots = await tx.inventoryLot.updateMany({
        where: { sourceId: id, sourceType: { in: ['grn', 'manual_grn'] } },
        data: { receivedAt: receivedDate, updatedAt: now },
      });
      await tx.auditEvent.create({
        data: {
          id: ulid(),
          actorUserId,
          action: 'grn.correct',
          entityType: 'GoodsReceiptNote',
          entityId: id,
          summary: `Corrected receipt header ${current.grnNumber}`,
          metadata: { reason, before, after, affectedLotCount: lots.count, stockQuantitiesChanged: false },
        },
      });
      await saveReasonUse(tx, given, { entityType: 'GoodsReceiptNote', entityId: id, actorUserId });
      return updated;
    }, { isolationLevel: 'Serializable', timeout: 15000 });

    const [decorated] = await this.decorateGrns([corrected]);
    return decorated;
  }

  async procurementSummary() {
    await this.refreshDemands();
    const today = indiaDay(new Date());
    const { from: todayFrom, to: todayTo } = reportRange(today, today);
    const activePoStatus = ['draft', 'ordered', 'sent', 'partial_received', 'partial'];
    const receivingPoStatus = ['ordered', 'sent', 'partial_received', 'partial'];
    const [
      openDemand,
      orderedDemand,
      partialDemand,
      draftPo,
      orderedPo,
      partialPo,
      overduePurchaseOrders,
      dueTodayPurchaseOrders,
      purchaseOrdersWithoutEta,
      activePoValue,
      valuedPurchaseOrders,
      recentGrn,
      receiptsOfToday,
      expectedOrders,
      goodsReceiptsTotal,
    ] = await Promise.all([
      (this.prisma as any).purchaseDemand.count({ where: { status: 'open' } }),
      (this.prisma as any).purchaseDemand.count({ where: { status: 'ordered' } }),
      (this.prisma as any).purchaseDemand.count({ where: { status: 'partial_received' } }),
      (this.prisma as any).purchaseOrder.count({ where: { status: 'draft' } }),
      (this.prisma as any).purchaseOrder.count({ where: { status: { in: ['ordered', 'sent'] } } }),
      (this.prisma as any).purchaseOrder.count({ where: { status: { in: ['partial_received', 'partial'] } } }),
      (this.prisma as any).purchaseOrder.count({ where: { status: { in: receivingPoStatus }, expectedDate: { lt: todayFrom } } }),
      (this.prisma as any).purchaseOrder.count({ where: { status: { in: receivingPoStatus }, expectedDate: { gte: todayFrom, lte: todayTo } } }),
      (this.prisma as any).purchaseOrder.count({ where: { status: { in: receivingPoStatus }, expectedDate: null } }),
      (this.prisma as any).purchaseOrder.aggregate({ where: { status: { in: activePoStatus } }, _sum: { grandTotal: true } }),
      (this.prisma as any).purchaseOrder.count({ where: { status: { in: activePoStatus }, grandTotal: { gt: 0 } } }),
      (this.prisma as any).goodsReceiptNote.count({ where: { createdAt: { gte: new Date(Date.now() - 86400000 * 7) } } }),
      (this.prisma as any).goodsReceiptNote.findMany({
        where: { receivedDate: { gte: todayFrom, lte: todayTo } },
        select: { id: true, purchaseOrderId: true, supplierChallan: true, supplierBill: true, metadata: true },
      }),
      (this.prisma as any).purchaseOrder.findMany({
        where: { status: { in: receivingPoStatus } },
        orderBy: [{ expectedDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
        take: 6,
      }),
      (this.prisma as any).goodsReceiptNote.count(),
    ]);

    // New goods for ones sent back are not purchases and have no supplier bill to chase.
    const todayReceipts: any[] = bought(receiptsOfToday as any[]);
    const todayReceiptIds = todayReceipts.map((receipt: any) => receipt.id);
    const expectedOrderIds = expectedOrders.map((order: any) => order.id);
    const [todayLines, expectedLines] = await Promise.all([
      todayReceiptIds.length
        ? (this.prisma as any).goodsReceiptLine.findMany({
            where: { goodsReceiptNoteId: { in: todayReceiptIds } },
            select: { productId: true, receivedQuantity: true, acceptedQuantity: true, damagedQuantity: true },
          })
        : Promise.resolve([]),
      expectedOrderIds.length
        ? (this.prisma as any).purchaseOrderLine.findMany({ where: { purchaseOrderId: { in: expectedOrderIds } } })
        : Promise.resolve([]),
    ]);

    const todayProductIds = Array.from(new Set((todayLines as any[]).map((line) => line.productId).filter(Boolean))) as string[];
    const stoneIds = new Set((todayProductIds.length ? await this.prisma.product.findMany({ where: { id: { in: todayProductIds }, baseUom: 'SQFT100' }, select: { id: true } }) : []).map((row) => row.id));
    const todaySum = (key: string, stone: boolean) => (todayLines as any[]).filter((line) => stoneIds.has(line.productId) === stone).reduce((sum, line) => sum + Number(line[key] || 0), 0) / (stone ? 100 : 1);

    const linesByPo = this.groupBy(expectedLines, 'purchaseOrderId');
    const left = (line: any) => Math.max(0, Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0) - Number(line.cancelledQuantity || 0));
    const expectedReceipts = expectedOrders.map((order: any) => {
      const lines = linesByPo.get(order.id) || [];
      return {
        id: order.id,
        poNumber: order.poNumber,
        vendorName: order.vendorName,
        status: order.status,
        expectedDate: order.expectedDate,
        grandTotal: order.grandTotal,
        lineCount: lines.length,
        demandLineCount: lines.filter((line: any) => Boolean(line.purchaseDemandId)).length,
        orderedQuantity: lines.filter((line: any) => !isAreaStock(line)).reduce((sum: number, line: any) => sum + Number(line.orderedQuantity || 0), 0),
        remainingQuantity: lines.filter((line: any) => !isAreaStock(line)).reduce((sum: number, line: any) => sum + left(line), 0),
        orderedSqft: lines.filter((line: any) => isAreaStock(line)).reduce((sum: number, line: any) => sum + Number(line.orderedQuantity || 0), 0) / 100,
        remainingSqft: lines.filter((line: any) => isAreaStock(line)).reduce((sum: number, line: any) => sum + left(line), 0) / 100,
      };
    });

    const manualReceiptsToday = todayReceipts.filter((receipt: any) => !receipt.purchaseOrderId).length;
    const documentExceptionsToday = todayReceipts.filter(
      (receipt: any) => !String(receipt.supplierChallan || '').trim() || !String(receipt.supplierBill || '').trim(),
    ).length;

    return {
      asOf: new Date().toISOString(),
      businessDate: today,
      openDemand,
      orderedDemand,
      partialDemand,
      demandInFlow: openDemand + orderedDemand + partialDemand,
      draftPurchaseOrders: draftPo,
      orderedPurchaseOrders: orderedPo,
      partialPurchaseOrders: partialPo,
      activePurchaseOrders: draftPo + orderedPo + partialPo,
      overduePurchaseOrders,
      dueTodayPurchaseOrders,
      purchaseOrdersWithoutEta,
      activePurchaseOrderValue: Number(activePoValue?._sum?.grandTotal || 0),
      valuedPurchaseOrders,
      receiptsToday: todayReceipts.length,
      manualReceiptsToday,
      replacementReceiptsToday: receiptsOfToday.length - todayReceipts.length,
      receivedUnitsToday: todaySum('receivedQuantity', false),
      acceptedUnitsToday: todaySum('acceptedQuantity', false),
      damagedUnitsToday: todaySum('damagedQuantity', false),
      receivedSqftToday: todaySum('receivedQuantity', true),
      damagedSqftToday: todaySum('damagedQuantity', true),
      documentExceptionsToday,
      recentGrn,
      goodsReceiptsTotal,
      expectedReceipts,
    };
  }

  /**
   * Before the pending list is read or bought from: raise missing demands, then let goods already
   * coming for a cancelled order cover the same customer's new order (common/incoming-cover.ts).
   */
  private async refreshDemands() {
    await this.ensureDemandsForOpenOrders();
    try {
      if (!(await hasCoverToMove(this.prisma))) return;
      await withSerializableRetry(() => this.prisma.$transaction((tx: any) => coverFromCancelledOrdersTx(tx, 'system'), { isolationLevel: 'Serializable', timeout: 30000 }));
    } catch (error) {
      // The list still opens; the goods show as already coming and the next read tries again.
      this.logger.error('Could not move goods of cancelled orders to their replacement orders', (error as Error).stack);
    }
  }

  async ensureDemandsForOpenOrders() {
    const orders = await (this.prisma as any).salesOrder.findMany({
      where: { status: { in: ['open', 'confirmed', 'partial', 'pending'] } },
      orderBy: { createdAt: 'desc' },
      take: 300,
    });
    if (!orders.length) return;

    const orderIds = orders.map((order: any) => order.id);
    const quoteIds = Array.from(new Set(orders.map((order: any) => order.quoteId).filter(Boolean))) as string[];
    const orderById = new Map(orders.map((order: any) => [order.id, order] as const));
    const ordersByQuote = new Map<string, any[]>();
    for (const order of orders as any[]) {
      const matching = ordersByQuote.get(order.quoteId) || [];
      matching.push(order);
      ordersByQuote.set(order.quoteId, matching);
    }
    const reservations = await this.prisma.reservation.findMany({
      where: {
        status: 'backordered',
        OR: [
          { salesOrderId: { in: orderIds } },
          { salesOrderId: null, quoteId: { in: quoteIds } },
        ],
      } as any,
      orderBy: { createdAt: 'asc' },
    });
    const productIds = Array.from(new Set(reservations.map((reservation: any) => reservation.productId).filter(Boolean))) as string[];
    const customerIds = Array.from(new Set(orders.map((order: any) => order.customerId).filter(Boolean))) as string[];
    const ownerIds = Array.from(new Set(orders.map((order: any) => order.ownerId).filter(Boolean))) as string[];
    const [products, customers, owners] = await Promise.all([
      productIds.length ? this.prisma.product.findMany({ where: { id: { in: productIds } } }) : [],
      customerIds.length ? this.prisma.customer.findMany({ where: { id: { in: customerIds } } }) : [],
      ownerIds.length ? this.prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true } }) : [],
    ]) as [any[], any[], Array<{ id: string; name: string | null }>];
    const productMap = new Map(products.map((product: any) => [product.id, product] as const));
    const customerMap = new Map(customers.map((customer: any) => [customer.id, customer] as const));
    const ownerMap = new Map(owners.map((owner: any) => [owner.id, owner] as const));
    const rows: any[] = [];

    for (const reservation of reservations as any[]) {
      const legacyOrders = ordersByQuote.get(reservation.quoteId) || [];
      const order = (reservation.salesOrderId
        ? orderById.get(reservation.salesOrderId)
        : legacyOrders.length === 1 ? legacyOrders[0] : null) as any;
      const product = productMap.get(reservation.productId) as any;
      if (!order || !product) continue;
      rows.push({
        id: ulid(),
        sourceType: 'backorder_reservation',
        sourceLineKey: `reservation:${reservation.id}`,
        sourceOrderId: order.id,
        sourceQuoteId: order.quoteId,
        sourceReservationId: reservation.id,
        customerId: order.customerId,
        ownerId: order.ownerId,
        productId: product.id,
        sku: product.sku,
        name: product.name,
        category: product.category,
        brand: product.brand,
        finish: product.finish,
        unit: String(product.baseUom || 'PC').toUpperCase(),
        quantity: Math.max(1, Number(reservation.quantity || 0)),
        status: 'open',
        vendorName: product.brand || null,
        notes: `${order.orderNumber || 'Sales order'} shortage for ${customerMap.get(order.customerId)?.name || 'customer'}`,
        metadata: { orderNumber: order.orderNumber, customerName: customerMap.get(order.customerId)?.name, ownerName: ownerMap.get(order.ownerId)?.name },
        updatedAt: new Date(),
      });
    }

    // Special-order tile lines (no Product Master item) are bought by their own
    // code and unit. One demand per order line, keyed the way dispatch reads it.
    const tileOrderLines = await (this.prisma as any).salesOrderLine.findMany({
      where: { salesOrderId: { in: orderIds }, productId: null, orderedQuantity: { gt: 0 } },
    }).catch(() => []);
    const tileLinesByOrder = this.groupBy(tileOrderLines, 'salesOrderId');
    for (const order of orders as any[]) {
      const orderLines = tileLinesByOrder.get(order.id) || [];
      if (!orderLines.length) continue;
      normalizeJsonLines(order.lines).forEach((line: any, index: number) => {
        if (String(line?.productId || '').trim() || !isTileSelectionLine(line)) return;
        const quantity = Math.trunc(Number(line.qty || line.quantity || 0));
        if (quantity <= 0) return;
        const lineKey = String(line.lineKey || quoteLineKey(line, index));
        const orderLine = orderLines.find((row: any) => row.lineKey === lineKey) || orderLines.find((row: any) => Number(row.lineNo) === index + 1);
        if (!orderLine) return;
        const code = String(line.tileCode || line.sku || orderLine.sku || '').trim();
        rows.push({
          id: ulid(),
          sourceType: 'tile_special_order',
          sourceLineKey: this.tileDemandKey(order.id, line, index),
          sourceOrderId: order.id,
          sourceQuoteId: order.quoteId || null,
          customerId: order.customerId,
          ownerId: order.ownerId,
          productId: null,
          sku: code || orderLine.sku,
          name: String(line.name || line.description || orderLine.name || code || 'Special-order tile'),
          category: String(line.category || orderLine.category || 'Tiles'),
          brand: String(line.brand || orderLine.brand || ''),
          finish: line.finish || line.tileSize || orderLine.finish || null,
          unit: String(orderLine.unit || line.unit || line.uom || 'BOX').toUpperCase(),
          quantity,
          status: 'open',
          vendorName: line.brand || orderLine.brand || null,
          notes: `${order.orderNumber || 'Sales order'} special-order tile for ${customerMap.get(order.customerId)?.name || 'customer'}`,
          metadata: { orderNumber: order.orderNumber, customerName: customerMap.get(order.customerId)?.name, ownerName: ownerMap.get(order.ownerId)?.name, salesOrderLineId: orderLine.id, orderLineKey: orderLine.lineKey },
          updatedAt: new Date(),
        });
      });
    }

    if (!rows.length) return;
    await (this.prisma as any).purchaseDemand.createMany({ data: rows, skipDuplicates: true });
  }

  private async decorateDemands(rows: any[]) {
    if (!rows.length) return [];
    const customerIds = Array.from(new Set(rows.map((row) => row.customerId).filter(Boolean))) as string[];
    const ownerIds = Array.from(new Set(rows.map((row) => row.ownerId).filter(Boolean))) as string[];
    const orderIds = Array.from(new Set(rows.map((row) => row.sourceOrderId).filter(Boolean))) as string[];
    const productIds = Array.from(new Set(rows.map((row) => row.productId).filter(Boolean))) as string[];
    const [customers, owners, orders, products] = await Promise.all([
      customerIds.length ? this.prisma.customer.findMany({ where: { id: { in: customerIds } } }) : [],
      ownerIds.length ? this.prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true, email: true, role: true, phone: true } }) : [],
      orderIds.length ? (this.prisma as any).salesOrder.findMany({ where: { id: { in: orderIds } } }) : [],
      productIds.length ? this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, sku: true, internalCode: true, baseUom: true, purchaseUom: true, piecesPerPack: true, allowLoose: true } }) : [],
    ]);
    const customerMap = new Map(customers.map((item: any) => [item.id, item] as const));
    const ownerMap = new Map(owners.map((item: any) => [item.id, item] as const));
    const orderMap = new Map(orders.map((item: any) => [item.id, item] as const));
    const productMap = new Map(products.map((item: any) => [item.id, item] as const));
    // What the order line really holds and still waits for (selling units), so the page never
    // says "received" while the order still waits. Stock demands reach their line through the
    // waiting reservation; special-order tile demands name the line in metadata.
    const reservationIds = Array.from(new Set(rows.map((row) => row.sourceReservationId).filter(Boolean))) as string[];
    const reservations = reservationIds.length ? await this.prisma.reservation.findMany({ where: { id: { in: reservationIds } }, select: { id: true, salesOrderLineId: true } }) : [];
    const lineIdByReservation = new Map(reservations.map((item: any) => [item.id, item.salesOrderLineId] as const));
    const lineIdOf = (row: any) => (row.sourceReservationId ? lineIdByReservation.get(row.sourceReservationId) : null) || (row.productId ? null : (row.metadata as any)?.salesOrderLineId) || null;
    const lineIds = Array.from(new Set(rows.map(lineIdOf).filter(Boolean))) as string[];
    // The open purchase orders each demand is on, with what each still brings (a demand may be
    // part on one PO and part on another, or part on a PO and part still to order).
    const openPoLines = await (this.prisma as any).purchaseOrderLine.findMany({
      where: {
        purchaseDemandId: { in: rows.map((row) => row.id) },
        status: { notIn: ['cancelled', 'partial_received_cancelled', 'received'] },
        purchaseOrder: { status: { in: ['draft', 'ordered', 'partial_received'] } },
      },
      select: { purchaseDemandId: true, purchaseOrderId: true, orderedQuantity: true, receivedQuantity: true, cancelledQuantity: true, purchaseOrder: { select: { poNumber: true, vendorName: true, expectedDate: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const poPartsByDemand = new Map<string, any[]>();
    for (const line of openPoLines as any[]) {
      const left = Math.max(0, Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0) - Number(line.cancelledQuantity || 0));
      if (left <= 0) continue;
      poPartsByDemand.set(line.purchaseDemandId, [...(poPartsByDemand.get(line.purchaseDemandId) || []), {
        purchaseOrderId: line.purchaseOrderId, poNumber: line.purchaseOrder?.poNumber || null, vendorName: line.purchaseOrder?.vendorName || null,
        expectedDate: line.purchaseOrder?.expectedDate || null, quantity: left,
      }]);
    }
    const orderLineRows = lineIds.length ? await this.prisma.salesOrderLine.findMany({ where: { id: { in: lineIds } } }) : [];
    const orderLineMap = new Map(orderLineRows.map((item: any) => [item.id, item] as const));
    const holdsOf = (row: any) => {
      const orderLine: any = orderLineMap.get(lineIdOf(row));
      if (!orderLine) return null;
      const reserved = row.productId ? Number(orderLine.reservedQuantity || 0) : Number(orderLine.allocatedQuantity || 0);
      return {
        salesOrderLineId: orderLine.id,
        orderedQuantity: Number(orderLine.orderedQuantity || 0),
        reservedQuantity: reserved,
        waitingQuantity: Number(orderLine.backorderedQuantity || 0),
        dispatchedQuantity: Number(orderLine.dispatchedQuantity || 0),
        unit: String(orderLine.unit || 'PC').toUpperCase(),
      };
    };
    const spareFor = await spareIncoming(this.prisma as any, rows.filter((row) => ACTIVE_DEMAND_STATUSES.includes(String(row.status)) && demandNotOnPoQuantity(row) > 0));
    return rows.map((row) => ({
      ...row,
      customer: row.customerId ? customerMap.get(row.customerId) || null : null,
      owner: row.ownerId ? ownerMap.get(row.ownerId) || null : null,
      salesOrder: row.sourceOrderId ? orderMap.get(row.sourceOrderId) || null : null,
      product: row.productId ? productMap.get(row.productId) || null : null,
      orderHolds: holdsOf(row),
      // quantity counts what already came in; this is what is still to buy (not on a PO) or still to come.
      stillToComeQuantity: demandStillToCome(row),
      onPurchaseOrder: demandOnPurchaseOrder(row),
      // Of what is still to come: on open POs, and still to order (selectable for the next PO).
      onPoQuantity: ACTIVE_DEMAND_STATUSES.includes(String(row.status)) ? demandOnPoQuantity(row) : 0,
      toOrderQuantity: ACTIVE_DEMAND_STATUSES.includes(String(row.status)) ? demandNotOnPoQuantity(row) : 0,
      purchaseOrderParts: poPartsByDemand.get(row.id) || [],
      // The customer order was cancelled but its goods are still on a PO.
      orderCancelled: (orderMap.get(row.sourceOrderId) as any)?.status === 'cancelled',
      // Already coming with no order waiting for it. A warning only: it is not taken off "to order".
      spareIncoming: ACTIVE_DEMAND_STATUSES.includes(String(row.status)) && demandNotOnPoQuantity(row) > 0 ? spareFor(row) : [],
    }));
  }

  /** By demand id: the remark of the order line that asked for the goods. */
  private async demandRemarks(demands: any[]): Promise<Map<string, string>> {
    const ids = demands.map((demand) => demand.sourceReservationId).filter(Boolean) as string[];
    if (!ids.length) return new Map();
    const reservations = await this.prisma.reservation.findMany({ where: { id: { in: ids } }, select: { id: true, salesOrderLineId: true } });
    const remarks = await remarksByOrderLine(this.prisma, reservations.map((row) => row.salesOrderLineId));
    const lineOf = new Map(reservations.map((row) => [row.id, row.salesOrderLineId]));
    return new Map(demands.map((demand): [string, string] => [demand.id, remarks.get(String(lineOf.get(demand.sourceReservationId))) || '']));
  }

  private async attachPoLines(orders: any[]) {
    if (!orders.length) return [];
    const orderIds = orders.map((order) => order.id);
    const vendorIds = Array.from(new Set(orders.map((order) => order.vendorId).filter(Boolean))) as string[];
    const lines = await (this.prisma as any).purchaseOrderLine.findMany({ where: { purchaseOrderId: { in: orderIds } }, orderBy: { createdAt: 'asc' } });
    const demandIds = Array.from(new Set(lines.map((line: any) => line.purchaseDemandId).filter(Boolean)));
    const productIds = Array.from(new Set(lines.map((line: any) => line.productId).filter(Boolean))) as string[];
    const [demands, products, vendors] = await Promise.all([
      demandIds.length ? (this.prisma as any).purchaseDemand.findMany({ where: { id: { in: demandIds } } }) : [],
      productIds.length ? this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, category: true, piecesPerPack: true, allowLoose: true, baseUom: true, purchaseUom: true, salesUom: true, dimensions: true, internalCode: true, tileDesignId: true, tileSizeId: true } }) : [],
      vendorIds.length ? (this.prisma as any).vendor.findMany({ where: { id: { in: vendorIds } } }) : [],
    ]);
    const demandMap = new Map(demands.map((demand: any) => [demand.id, demand] as const));
    const remarks = await this.demandRemarks(demands);
    const productMap = new Map(products.map((product: any) => [product.id, product] as const));
    const vendorMap = new Map(vendors.map((vendor: any) => [vendor.id, vendor] as const));
    const linesByPo = this.groupBy(lines.map((line: any) => {
      const unitCost = Number(line.unitCost || 0);
      const netUnitCost = Number(line.netUnitCost || 0);
      const orderedQuantity = Number(line.orderedQuantity || 0);
      const lineGross = Number(line.metadata?.lineGross ?? (orderedQuantity * unitCost));
      return {
        ...line,
        enteredUnitCost: Number(line.enteredUnitCost || 0),
        rateUomFactor: Number(line.rateUomFactor || 1),
        unitCost,
        netUnitCost,
        effectiveUnitCost: netUnitCost > 0 ? netUnitCost : unitCost,
        costStatus: line.costStatus === 'complete' && unitCost > 0 && netUnitCost > 0 ? 'captured' : 'missing',
        product: line.productId ? productMap.get(line.productId) || null : null,
        lineGross,
        lineDiscount: Number(line.metadata?.lineDiscount ?? 0),
        demand: line.purchaseDemandId ? demandMap.get(line.purchaseDemandId) || null : null,
        remark: remarks.get(line.purchaseDemandId) || '',
      };
    }), 'purchaseOrderId');
    return orders.map((order) => {
      const orderLines = linesByPo.get(order.id) || [];
      const fallbackSubtotal = orderLines.reduce((sum: number, line: any) => sum + Number(line.orderedQuantity || 0) * Number(line.unitCost || 0), 0);
      return {
        ...order,
        vendor: order.vendorId ? vendorMap.get(order.vendorId) || null : null,
        discountPercent: Number(order.discountPercent || 0),
        taxRate: order.taxRate == null ? 0 : Number(order.taxRate || 0),
        subtotal: Number(order.subtotal || 0) || fallbackSubtotal,
        discountAmount: Number(order.discountAmount || 0),
        taxableValue: Number(order.taxableValue || 0) || fallbackSubtotal,
        taxAmount: Number(order.taxAmount || 0),
        grandTotal: Number(order.grandTotal || 0) || fallbackSubtotal,
        lines: orderLines,
      };
    });
  }

  private async decorateGrns(notes: any[]) {
    const grnIds = notes.map((note) => note.id);
    const lines = grnIds.length ? await (this.prisma as any).goodsReceiptLine.findMany({ where: { goodsReceiptNoteId: { in: grnIds } } }) : [];
    const productIds = Array.from(new Set(lines.map((line: any) => line.productId).filter(Boolean))) as string[];
    const lotIds = Array.from(new Set(lines.map((line: any) => line.lotId).filter(Boolean))) as string[];
    const [products, lots] = await Promise.all([
      productIds.length ? this.prisma.product.findMany({ where: { id: { in: productIds } } }) : [],
      lotIds.length ? (this.prisma as any).inventoryLot.findMany({
        where: { id: { in: lotIds } },
        include: { balances: { include: { location: true }, orderBy: { updatedAt: 'desc' } } },
      }) : [],
    ]);
    const productMap = new Map(products.map((product: any) => [product.id, product] as const));
    const lotMap = new Map(lots.map((lot: any) => [lot.id, lot] as const));
    const decoratedLines = lines.map((line: any) => ({
      ...line,
      product: line.productId ? productMap.get(line.productId) || null : null,
      lot: line.lotId ? lotMap.get(line.lotId) || null : null,
    }));
    const byGrn = this.groupBy(decoratedLines, 'goodsReceiptNoteId');
    // The PO number, so a receipt can say which PO it came against and link to it.
    const poIds = Array.from(new Set(notes.map((note: any) => note.purchaseOrderId).filter(Boolean))) as string[];
    const pos = poIds.length ? await (this.prisma as any).purchaseOrder.findMany({ where: { id: { in: poIds } }, select: { id: true, poNumber: true } }) : [];
    const poNumberOf = new Map(pos.map((po: any) => [po.id, po.poNumber] as const));
    const transporterIds = Array.from(new Set(notes.map((note: any) => note.transporterId).filter(Boolean))) as string[];
    const transporters = transporterIds.length ? await this.prisma.transporter.findMany({ where: { id: { in: transporterIds } }, select: { id: true, name: true } }) : [];
    const transporterOf = new Map(transporters.map((row) => [row.id, row.name] as const));
    return notes.map((note) => ({ ...note, freightEntered: Number(note.freightCost) > 0, transporterName: transporterOf.get(note.transporterId) || null, poNumber: note.purchaseOrderId ? poNumberOf.get(note.purchaseOrderId) || null : null, lines: byGrn.get(note.id) || [] }));
  }

  private async allocateSpecialOrderReceiptTx(
    tx: any,
    demand: any,
    acceptedQuantity: number,
    actorUserId: string,
    grnId: string,
    grnNumber: string,
  ): Promise<{ complete: boolean } | null> {
    if (!demand?.sourceOrderId || !demand?.sourceLineKey || acceptedQuantity <= 0) return null;
    const order = await tx.salesOrder.findUnique({ where: { id: demand.sourceOrderId } });
    // A cancelled order takes nothing: the goods are received on the PO but not set aside for it.
    if (!order || ['cancelled', 'closed'].includes(String(order.status || ''))) return null;
    const demandLineId = String((demand.metadata as any)?.salesOrderLineId || '').trim();
    const line = (demandLineId ? await tx.salesOrderLine.findUnique({ where: { id: demandLineId } }) : null)
      || await tx.salesOrderLine.findUnique({
        where: { salesOrderId_lineKey: { salesOrderId: demand.sourceOrderId, lineKey: demand.sourceLineKey } },
      });
    if (!line) return null;

    const nextAllocated = Math.min(Number(line.orderedQuantity || 0), Number(line.allocatedQuantity || 0) + acceptedQuantity);
    const dispatched = Number(line.dispatchedQuantity || 0);
    const remainingAfterDispatch = Math.max(0, Number(line.orderedQuantity || 0) - dispatched);
    const nextBackordered = Math.max(0, remainingAfterDispatch - nextAllocated);
    await tx.salesOrderLine.update({
      where: { id: line.id },
      data: {
        allocatedQuantity: nextAllocated,
        backorderedQuantity: nextBackordered,
        status: nextBackordered <= 0 ? 'ready' : 'partial_ready',
        updatedAt: new Date(),
      },
    });

    // A direct order has no quote: never look one up with an empty id.
    const quote = order.quoteId ? await tx.quote.findUnique({ where: { id: order.quoteId } }) : null;
    if (quote?.leadId) {
      await tx.activity.create({
        data: {
          id: ulid(),
          leadId: quote.leadId,
          quoteId: quote.id,
          userId: quote.ownerId,
          type: 'stock_ready',
          message: `${line.sku || demand.sku} arrived on ${grnNumber}; special-order quantity is ready for dispatch.`,
        },
      });
    }

    await tx.notification.createMany({
      data: [
        {
          id: ulid(),
          title: 'Special-order item arrived',
          message: `${line.sku || demand.sku} has been inwarded for ${order.orderNumber} and is ready for dispatch.`,
          type: 'stock_ready',
          entityType: 'SalesOrder',
          entityId: order.id,
          href: `/dashboard/orders/${order.id}`,
          targetUserId: order.ownerId,
          metadata: { salesOrderId: order.id, grnId, demandId: demand.id },
        },
        {
          id: ulid(),
          title: 'Special-order item arrived',
          message: `${line.sku || demand.sku} has been inwarded for ${order.orderNumber} and is ready for dispatch.`,
          type: 'stock_ready',
          entityType: 'SalesOrder',
          entityId: order.id,
          href: `/dashboard/orders/${order.id}`,
          targetRole: 'owner',
          metadata: { salesOrderId: order.id, grnId, demandId: demand.id },
        },
        {
          id: ulid(),
          title: 'Special-order item arrived',
          message: `${line.sku || demand.sku} has been inwarded for ${order.orderNumber} and is ready for dispatch.`,
          type: 'stock_ready',
          entityType: 'SalesOrder',
          entityId: order.id,
          href: `/dashboard/orders/${order.id}`,
          targetRole: 'admin',
          metadata: { salesOrderId: order.id, grnId, demandId: demand.id },
        },
        {
          id: ulid(),
          title: 'Pending inward item ready',
          message: `${line.sku || demand.sku} is inwarded for ${order.orderNumber}. Dispatch can send it now.`,
          type: 'stock_ready',
          entityType: 'SalesOrder',
          entityId: order.id,
          href: '/dashboard/dispatch',
          targetRole: 'dispatch_ops',
          metadata: { salesOrderId: order.id, grnId, demandId: demand.id },
        },
      ],
    });

    await tx.stockLedgerEntry.create({
      data: {
        id: ulid(),
        productId: null,
        locationId: null,
        type: 'special_order_receipt',
        quantity: acceptedQuantity,
        direction: 'in',
        referenceType: 'GoodsReceiptNote',
        referenceId: grnId,
        sourceDocumentNo: grnNumber,
        reason: `Special-order receipt allocated to ${order.orderNumber}`,
        createdBy: actorUserId,
        metadata: { salesOrderId: order.id, lineKey: demand.sourceLineKey, demandId: demand.id, sku: line.sku || demand.sku },
      },
    });

    const unit = String(line.unit || demand.unit || 'BOX').toUpperCase();
    await tx.auditEvent.create({
      data: {
        id: ulid(), actorUserId, action: 'order.stock_filled', entityType: 'SalesOrder', entityId: order.id,
        summary: `${acceptedQuantity} ${unit} of ${line.sku || demand.sku} (special order) set aside for ${order.orderNumber} from goods receipt ${grnNumber}${nextBackordered > 0 ? `; ${nextBackordered} ${unit} still waiting` : ''}.`,
        metadata: {
          salesOrderId: order.id, salesOrderLineId: line.id, sku: line.sku || demand.sku, quantity: acceptedQuantity, unit,
          remainingQuantity: nextBackordered, completed: nextBackordered <= 0, source: 'goods_receipt', grnNumber, grnId, demandId: demand.id, specialOrder: true,
        },
      },
    });
    return { complete: nextBackordered <= 0 };
  }

  /** The shade of one received row. A tile must say the shade, or that the box has none; other goods have no shade. */
  private receivedShade(row: any, product: any): { shade: string | null; shadeNotMarked: boolean } {
    if (String(product?.category || '').trim().toLowerCase() !== 'tiles') return { shade: null, shadeNotMarked: false };
    const shade = cleanShade(row.shade);
    const shadeNotMarked = row.shadeNotMarked === true;
    if (shade && shadeNotMarked) throw new BadRequestException(`${product.sku}: write the shade or choose "No shade on the box", not both.`);
    if (!shade && !shadeNotMarked) throw new BadRequestException(`${product.sku}: write the shade from the box, or choose "No shade on the box".`);
    return { shade, shadeNotMarked };
  }

  /** Why the pieces came damaged. Asked only when some did. */
  private async damageReasonTx(tx: any, row: any, damaged: number, sku: string, product?: any): Promise<Reason | null> {
    if (damaged <= 0) return null;
    return readReason(tx, 'receipt_damage', row.damageReason, { missing: `${sku}: choose why ${isAreaStock(product) ? say(product, damaged) : damaged} came damaged.` });
  }

  private async addReceivedStockTx(
    tx: any,
    args: { productId: string; lotId: string; receivedQuantity: number; damagedQuantity: number; unitCost?: number; costSource?: string; reason: string; actorUserId: string; locationId?: string; referenceId?: string; sourceDocumentNo?: string; effectiveAt?: Date },
  ) {
    await applyLotStockPostingTx(tx, {
      productId: args.productId,
      lotId: args.lotId,
      idempotencyKey: `grn:${args.referenceId}:${args.lotId}`,
      locationId: String(args.locationId || ''),
      type: 'grn_receipt',
      direction: 'in',
      quantity: args.receivedQuantity,
      onHandDelta: args.receivedQuantity,
      damagedDelta: args.damagedQuantity,
      reason: args.reason,
      referenceType: 'GoodsReceiptNote', referenceId: String(args.referenceId || ''),
      sourceDocumentNo: args.sourceDocumentNo || null,
      createdBy: args.actorUserId,
      unitCost: Number(args.unitCost || 0),
      effectiveAt: args.effectiveAt,
      metadata: { source: 'procurement_service', costSource: args.costSource || 'unspecified', acceptedQuantity: args.receivedQuantity - args.damagedQuantity },
    });
  }

  private async autoReserveBackordersTx(tx: any, productId: string, actorUserId: string, options: { preferReservationIds?: string[]; sourceDocumentNo?: string | null; incomingForDemand?: { demandId: string; quantity: number } | null } = {}) {
    // Shared rule (common/backorder-fill): the order the receipt was bought for first, then owed
    // rows, earliest promise date, oldest; part fills in whole boxes for box-only tiles.
    return fillBackordersTx(tx, productId, {
      actorUserId, source: 'goods_receipt',
      preferReservationIds: (options.preferReservationIds || []).filter(Boolean),
      sourceDocumentNo: options.sourceDocumentNo || null,
      incomingForDemand: options.incomingForDemand || null,
    });
  }

  /**
   * Purchase demand status after a receipt. The status says whether the ORDER holds the
   * goods; receivedQuantity says what came in (approved model, 29 Nov 2026):
   *   allocated         its order holds all of it (reserved, or set aside for a special order)
   *   partial_received  goods came in (some or all) but its order still waits for some
   *   received          goods came in and no live order waits for them (order cancelled, replenishment)
   * A closed or cancelled demand keeps its status.
   */
  private async demandStatusAfterReceiptTx(tx: any, demand: any, receivedTotal: number, specialOrder?: { complete: boolean } | null): Promise<string> {
    const status = String(demand.status || '');
    if (TERMINAL_DEMAND_STATUSES.includes(status)) return status;
    const byQuantity = receivedTotal >= Number(demand.quantity || 0) ? 'received' : receivedTotal > 0 ? 'partial_received' : status;
    if (demand.sourceReservationId) {
      const reservation = await tx.reservation.findUnique({ where: { id: demand.sourceReservationId } });
      if (reservation?.status === 'backordered' && Number(reservation.quantity || 0) > 0) return receivedTotal > 0 ? 'partial_received' : status;
      if (reservation && ['reserved', 'dispatched', 'delivered'].includes(String(reservation.status || ''))) return 'allocated';
      return byQuantity;
    }
    if (specialOrder) return specialOrder.complete ? 'allocated' : receivedTotal > 0 ? 'partial_received' : status;
    return byQuantity;
  }

  private async refreshPurchaseOrderStatusTx(tx: any, purchaseOrderId: string) {
    const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId } });
    // A line is done when what came in plus what was cancelled covers what was ordered.
    const received = lines.filter((line: any) => Number(line.receivedQuantity || 0) + Number(line.cancelledQuantity || 0) >= Number(line.orderedQuantity || 0)).length;
    const partial = lines.some((line: any) => Number(line.receivedQuantity || 0) > 0);
    const status = received === lines.length ? 'received' : partial ? 'partial_received' : 'ordered';
    await tx.purchaseOrder.update({ where: { id: purchaseOrderId }, data: { status, updatedAt: new Date(), closedAt: status === 'received' ? new Date() : undefined } });
  }

  /**
   * Slabs came and measure more or less than was ordered, and nothing else will come: the purchase line now
   * says what was measured, with its value. What an order still misses goes back to the list to buy.
   */
  private async closeAsMeasuredTx(tx: any, args: { po: any; line: any; product: any; difference: number; grnNumber: string; actorUserId: string }): Promise<any> {
    const { po, line, product, difference } = args;
    const orderedQuantity = Number(line.orderedQuantity || 0) + difference;
    const priced = pricePoLines([{ orderedQuantity, unitCost: Number(line.unitCost || 0) }], { discountPercent: po.discountPercent, taxRate: po.taxRate }).lines[0];
    const metadata = line.metadata && typeof line.metadata === 'object' ? line.metadata : {};
    const updated = await tx.purchaseOrderLine.update({
      where: { id: line.id },
      data: {
        orderedQuantity, taxableValue: priced.taxableValue, taxAmount: priced.taxAmount, lineTotal: priced.lineTotal,
        metadata: { ...metadata, lineGross: priced.lineGross, lineDiscount: priced.lineDiscount, measured: { orderedFirst: metadata.measured?.orderedFirst ?? readQty(product, line.orderedQuantity), now: readQty(product, orderedQuantity), grnNumber: args.grnNumber, at: new Date().toISOString(), by: args.actorUserId } },
        updatedAt: new Date(),
      },
    });
    // What the demand has on purchase orders follows this line, more or less, so what other POs still bring stays right.
    const demand = line.purchaseDemandId ? await tx.purchaseDemand.findUnique({ where: { id: line.purchaseDemandId } }) : null;
    if (demand && !TERMINAL_DEMAND_STATUSES.includes(String(demand.status || '')) && demandStillToCome(demand) > 0) {
      const received = Number(demand.receivedQuantity || 0);
      const ordered = Number(demand.orderedQuantity || 0);
      // A demand marked ordered before its orderedQuantity was kept reads as wholly on its PO.
      const before = String(demand.status || '') === 'ordered' && ordered <= received ? Number(demand.quantity || 0) : ordered;
      const orderedNow = Math.max(received, before + difference);
      const after = { ...demand, status: 'open', orderedQuantity: orderedNow };
      const row = demand.sourceReservationId ? await tx.reservation.findUnique({ where: { id: demand.sourceReservationId } }) : null;
      const quantity = row ? notOnPoQuantity(after, row.status === 'backordered' ? Number(row.quantity || 0) : 0) : Number(demand.quantity || 0);
      await tx.purchaseDemand.update({ where: { id: demand.id }, data: { orderedQuantity: orderedNow, quantity, status: activeDemandStatus({ ...after, quantity }), updatedAt: new Date() } });
    }
    await tx.auditEvent.create({ data: {
      id: ulid(), actorUserId: args.actorUserId, action: 'purchase_order.measured', entityType: 'PurchaseOrder', entityId: po.id,
      summary: `${po.poNumber}: ${line.name} measured ${stockText(product, Math.abs(difference))} ${difference > 0 ? 'more' : 'less'} than ordered on ${args.grnNumber}`,
      metadata: { purchaseOrderLineId: line.id, sku: line.sku, before: { ordered: readQty(product, line.orderedQuantity) }, after: { ordered: readQty(product, orderedQuantity) }, unit: readUnit(product), grnNumber: args.grnNumber },
    } });
    return updated;
  }

  private async refreshPurchaseOrderCommercialTotalsTx(tx: any, order: any) {
    const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: order.id }, orderBy: { createdAt: 'asc' } });
    const priced = pricePoLines(
      lines.map((line: any) => ({ orderedQuantity: Number(line.orderedQuantity || 0), unitCost: Number(line.unitCost || 0) })),
      { discountPercent: order.discountPercent, taxRate: order.taxRate },
    );
    const coverage = this.poCostCoverage(lines);
    await tx.purchaseOrder.update({
      where: { id: order.id },
      data: {
        subtotal: priced.totals.subtotal,
        discountAmount: priced.totals.discountAmount,
        taxableValue: priced.totals.taxableValue,
        taxAmount: priced.totals.taxAmount,
        grandTotal: priced.totals.grandTotal,
        metadata: {
          ...(order.metadata || {}),
          commercial: {
            ...((order.metadata || {})?.commercial || {}),
            discountPercent: priced.totals.discountPercent,
            taxRate: priced.totals.taxRate,
            grandTotal: priced.totals.grandTotal,
            ...coverage,
          },
          inwardRateCoverageUpdatedAt: new Date().toISOString(),
        },
        updatedAt: new Date(),
      },
    });
  }

  private normalizeLines(lines: any) {
    if (!lines) return [];
    if (typeof lines === 'string') {
      try {
        const parsed = JSON.parse(lines);
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return Array.isArray(lines) ? lines : [];
  }

  private normalizeReceivedDate(value?: Date | string | null) {
    const date = value ? new Date(value) : new Date();
    if (!Number.isFinite(date.getTime())) throw new BadRequestException('Enter a valid inward date');
    if (indiaDay(date) > indiaDay(new Date())) {
      throw new BadRequestException('Inward date cannot be later than today in India');
    }
    return date;
  }

  private isTileLine(line: any) {
    return line?.type === 'tile' || line?.nonStock === true || String(line?.category || '').toLowerCase() === 'tiles';
  }

  private tileDemandKey(orderId: string, line: any, index: number) {
    return `tile:${orderId}:${String(line.tileCode || line.sku || index).trim()}:${index}`;
  }

  private groupBy(rows: any[], key: string) {
    const grouped = new Map<string, any[]>();
    for (const row of rows || []) {
      const groupKey = String(row[key] || '');
      grouped.set(groupKey, [...(grouped.get(groupKey) || []), row]);
    }
    return grouped;
  }

  private whole(value: any, label: string) {
    const raw = Number(value || 0);
    if (!Number.isFinite(raw) || raw <= 0) throw new BadRequestException(`${label} must be a positive whole number`);
    // Stock is kept in whole units: say so instead of cutting 2.5 down to 2.
    if (!Number.isInteger(raw)) throw new BadRequestException(`${label} must be a whole number (${raw} is not). Stock is counted in whole units.`);
    return raw;
  }

  private wholeOrZero(value: any, label: string) {
    if (value === undefined || value === null || String(value).trim() === '') return 0;
    const raw = Number(value);
    if (!Number.isFinite(raw) || raw < 0) throw new BadRequestException(`${label} cannot be negative`);
    if (!Number.isInteger(raw)) throw new BadRequestException(`${label} must be a whole number (${raw} is not). Stock is counted in whole units.`);
    return raw;
  }

  /** Unit stand-in for a special-order tile line that has no Product Master item: its own unit, one per unit. */
  private specialOrderUnitProduct(line: any) {
    const unit = String(line?.unit || 'PC').trim().toUpperCase() || 'PC';
    return { sku: line?.sku || 'Special order', baseUom: unit, purchaseUom: unit, piecesPerPack: 1, allowLoose: true };
  }

  private baseQuantity(row: any, product: any, label: string) {
    // Stone: slabs (length x width in ft) or a total in sq ft, kept in hundredths.
    if (isAreaStock(product) && (row?.slabs !== undefined || row?.sqft !== undefined)) return stoneArea(row, label).base;
    const hasPackInput = row?.boxes !== undefined || row?.packs !== undefined || row?.loosePieces !== undefined;
    if (!hasPackInput) return this.whole(row?.receivedQuantity ?? row?.quantity ?? row?.orderedQuantity, label);
    // Boxes become base units: pieces for a boxed tile, one each when the base unit is the box itself.
    const piecesPerPack = product ? stockFactor(product) : Math.max(1, Math.trunc(Number(row?.piecesPerPack || 1)));
    const boxes = this.wholeOrZero(row?.boxes ?? row?.packs, `${label} (boxes)`);
    const loosePieces = this.wholeOrZero(row?.loosePieces, `${label} (loose pieces)`);
    if (loosePieces > 0 && product && product.allowLoose === false) throw new BadRequestException(`${product.sku} does not allow loose-piece inward`);
    if (loosePieces > 0 && product && piecesPerPack <= 1 && String(product.baseUom || 'PC').toUpperCase() !== 'PC') throw new BadRequestException(`${product.sku} is stocked by the ${String(product.baseUom).toUpperCase()}; enter whole boxes`);
    const quantity = boxes * piecesPerPack + loosePieces;
    if (quantity <= 0) throw new BadRequestException(`${label} must be greater than zero`);
    return quantity;
  }

  private uomSnapshot(row: any, product: any) {
    const piecesPerPack = product ? stockFactor(product) : Math.max(1, Math.trunc(Number(row?.piecesPerPack || 1)));
    const boxes = row?.boxes === undefined && row?.packs === undefined ? null : Math.max(0, Math.trunc(Number(row?.boxes ?? row?.packs ?? 0)));
    const loosePieces = row?.loosePieces === undefined ? null : Math.max(0, Math.trunc(Number(row?.loosePieces || 0)));
    const baseQuantity = isAreaStock(product) && (row?.slabs !== undefined || row?.sqft !== undefined)
      ? stoneArea(row, 'Quantity').base
      : boxes === null && loosePieces === null
      ? Math.max(0, Math.trunc(Number(row?.receivedQuantity ?? row?.quantity ?? row?.orderedQuantity ?? 0)))
      : Number(boxes || 0) * piecesPerPack + Number(loosePieces || 0);
    return {
      baseUom: String(product?.baseUom || 'PC'),
      purchaseUom: String(product?.purchaseUom || row?.unit || 'PC'),
      piecesPerPack,
      boxes,
      loosePieces,
      baseQuantity,
      capturedAt: new Date().toISOString(),
    };
  }

  /**
   * How many stock units one rate unit covers, 0 when it cannot be worked out. A box, pack or carton is the
   * packing of the item. A tile bought by area covers part of a piece, so its factor is below one.
   */
  private purchaseRateFactor(rateUom: string, product: any): number {
    const baseUom = String(product?.baseUom || 'PC').trim().toUpperCase();
    const purchaseUom = String(product?.purchaseUom || baseUom).trim().toUpperCase();
    const piecesPerPack = Math.max(1, Math.trunc(Number(product?.piecesPerPack || 1)));
    if (rateUom === baseUom) return 1;
    if (rateUom === purchaseUom || ['BOX', 'PACK', 'CARTON'].includes(rateUom)) return piecesPerPack;
    if (rateUom !== 'SQFT' && rateUom !== 'SQM') return 0;
    const sqftPerRateUnit = rateUom === 'SQM' ? SQFT_PER_SQM : 1;
    if (isAreaStock(product)) return sqftPerRateUnit * stockFactor(product);
    const sqftPerPack = Number(product?.coveragePerPack || 0);
    if (!(sqftPerPack > 0)) return 0;
    return (sqftPerRateUnit * (baseUom === 'PC' ? piecesPerPack : 1)) / sqftPerPack;
  }

  private normalizePurchaseRate(row: any, product: any, label: string) {
    const enteredUnitCost = Number(row?.enteredUnitCost ?? row?.unitCost ?? 0);
    if (!Number.isFinite(enteredUnitCost) || enteredUnitCost <= 0) {
      throw new BadRequestException(`${label} must be greater than zero`);
    }
    const baseUom = String(product?.baseUom || 'PC').trim().toUpperCase();
    const purchaseUom = String(product?.purchaseUom || baseUom).trim().toUpperCase();
    const rateUom = String(row?.rateUom || purchaseUom || baseUom).trim().toUpperCase();
    const rateUomFactor = this.purchaseRateFactor(rateUom, product);
    if (rateUomFactor <= 0) {
      throw new BadRequestException(`${label} UOM ${rateUom} cannot be converted to ${baseUom}. ${rateUom === 'SQFT' || rateUom === 'SQM' ? 'Add how much one box covers in Tile Master first.' : 'Update the SKU packing master first.'}`);
    }
    return {
      enteredUnitCost: this.unitCostOf(enteredUnitCost),
      rateUom,
      rateUomFactor,
      unitCost: this.unitCostOf(enteredUnitCost / rateUomFactor),
    };
  }

  private normalizeOptionalPurchaseRate(row: any, product: any, label: string) {
    const raw = row?.enteredUnitCost ?? row?.unitCost;
    if (raw === undefined || raw === null || String(raw).trim() === '' || Number(raw) === 0) {
      const baseUom = String(product?.baseUom || 'PC').trim().toUpperCase();
      const purchaseUom = String(product?.purchaseUom || baseUom).trim().toUpperCase();
      const rateUom = String(row?.rateUom || purchaseUom || baseUom).trim().toUpperCase();
      const rateUomFactor = this.purchaseRateFactor(rateUom, product);
      if (rateUomFactor <= 0) {
        throw new BadRequestException(`${label} UOM ${rateUom} cannot be converted to ${baseUom}. ${rateUom === 'SQFT' || rateUom === 'SQM' ? 'Add how much one box covers in Tile Master first.' : 'Update the SKU packing master first.'}`);
      }
      return { enteredUnitCost: 0, rateUom, rateUomFactor, unitCost: 0, costStatus: 'missing' as const };
    }
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) throw new BadRequestException(`${label} must be a valid positive amount or left blank`);
    return { ...this.normalizePurchaseRate(row, product, label), costStatus: 'complete' as const };
  }

  private poCostCoverage(lines: Array<{ costStatus?: string; unitCost?: any }>) {
    const missingLineCount = lines.filter((line) => line.costStatus !== 'complete' || Number(line.unitCost || 0) <= 0).length;
    const pricedLineCount = Math.max(0, lines.length - missingLineCount);
    return {
      costStatus: missingLineCount ? 'missing' : 'complete',
      commercialValueStatus: missingLineCount === 0 ? 'complete' : pricedLineCount > 0 ? 'partial' : 'pending',
      pricedLineCount,
      missingLineCount,
    };
  }

  private resolvePoReceiptCost(line: any) {
    if (String(line?.costStatus || '') !== 'complete') {
      return { unitCost: 0, source: 'pending_supplier_rate', costStatus: 'pending' as const };
    }
    const value = Number(line?.netUnitCost || 0);
    if (!Number.isFinite(value) || value <= 0) {
      return { unitCost: 0, source: 'pending_supplier_rate', costStatus: 'pending' as const };
    }
    return { unitCost: this.unitCostOf(value), source: 'purchase_order_net_snapshot', costStatus: 'complete' as const };
  }

  /** Cost of one base unit, to six decimals: a box rate split over its pieces, or a sq ft over its hundredths, multiplies back exactly. */
  private unitCostOf(value: any) {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new BadRequestException('Purchase amount must be a valid number');
    return Math.round((number + Number.EPSILON) * 1000000) / 1000000;
  }

  private limit(value: any, fallback: number) {
    return Math.max(1, Math.min(500, Number(value) || fallback));
  }

  /** From-to India days, both included (common/india-time.ts). */
  private dateWindow(dateFrom?: string, dateTo?: string) {
    if (dateFrom && !parseDayKey(dateFrom)) throw new BadRequestException('Invalid start date');
    if (dateTo && !parseDayKey(dateTo)) throw new BadRequestException('Invalid end date');
    if (dateFrom && dateTo && String(dateFrom) > String(dateTo)) throw new BadRequestException('Start date cannot be after end date');
    return indiaDateWhere(null, dateFrom, dateTo);
  }

  /** The supplier with this name (case ignored), or a new active supplier made from a manual GRN. */
  private async supplierByNameTx(tx: any, name: string, actorUserId: string, grnNumber: string): Promise<string> {
    const clean = String(name || '').trim().replace(/\s+/g, ' ');
    const found = await tx.vendor.findFirst({ where: { name: { equals: clean, mode: 'insensitive' } }, orderBy: [{ status: 'asc' }, { createdAt: 'asc' }] });
    if (found) return found.id;
    const created = await tx.vendor.create({
      data: { id: ulid(), name: clean, status: 'active', notes: `Added from manual GRN ${grnNumber}`, metadata: { source: 'manual_grn', grnNumber }, updatedAt: new Date() },
    });
    await tx.auditEvent.create({
      data: { id: ulid(), actorUserId, action: 'master.vendor.save', entityType: 'Vendor', entityId: created.id, summary: `Added supplier ${clean} from ${grnNumber}`, metadata: { source: 'manual_grn', grnNumber } },
    });
    return created.id;
  }

  private async generatePoNumber() {
    return nextDocumentNumber(this.prisma as any, 'purchase_order', 'PO', new Date(), {
      existingNumbers: highestNumber(this.prisma, 'PurchaseOrder', 'poNumber'),
    });
  }

  private async generateGrnNumber() {
    return nextDocumentNumber(this.prisma as any, 'goods_receipt', 'GRN', new Date(), {
      existingNumbers: highestNumber(this.prisma, 'GoodsReceiptNote', 'grnNumber'),
    });
  }

  private async ensureDefaultLocationTx(tx: any) {
    const locations = await tx.stockLocation.findMany({
      where: { status: 'active' },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    const flagged = locations.find((location: any) => location.metadata?.defaultStockScope);
    if (flagged) return flagged;
    const activePlant = locations.find((location: any) => location.type === 'plant');
    if (activePlant) return activePlant;
    const existing = locations.find((location: any) => location.code === 'MAIN') || await tx.stockLocation.findFirst({ where: { code: 'MAIN' } });
    if (existing) return existing;
    return tx.stockLocation.create({
      data: {
        id: ulid(),
        code: 'MAIN',
        name: 'Main Plant / Godown',
        type: 'plant',
        status: 'active',
        sortOrder: 1,
        metadata: { defaultStockScope: true },
        updatedAt: new Date(),
      },
    });
  }

  private async resolveStockLocationTx(tx: any, locationId: string) {
    // A database error passes through: a write conflict must reach the retry, not read as a missing godown.
    const location = locationId ? await tx.stockLocation.findUnique({ where: { id: locationId } }) : null;
    if (!location) throw new BadRequestException('Selected plant / stock location was not found');
    if (location.status !== 'active') throw new BadRequestException('Selected plant / stock location is inactive');
    return location;
  }
}
