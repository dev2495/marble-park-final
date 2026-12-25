import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { ulid } from 'ulid';
import { documentParty } from '@marble-park/pricing-contract/document-party';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { hasPermission } from '../auth/rbac';
import { isPrivileged, type SessionUser } from '../auth/session-context';
import { indianMobile } from '../common/phone';
import { withSerializableRetry } from '../common/serializable-retry';
import { ADVANCE_KEY_PREFIX, loadOrderMoney, resyncCashPaymentStatuses, type OrderMoney } from './order-money';
import { refuseMoneyOnCreditOrder } from './credit-tracking';
import { ReceivablesService, correctionRefusal, refundEntries } from './receivables.service';
import { PaymentRequestsService } from './payment-requests.service';
import { CustomerAdvancesService, canPutBack } from './customer-advances.service';
import { dayText, indiaDay, paymentDate, paymentMode, paymentReference } from './payment-date';

// Cash orders: the customer pays the shop for the order (advance, then the rest), unlike
// credit orders that are billed and collected on the customer's account. This service is
// the money side of a cash order: its ledger, the "payment due" lists, payments recorded
// from the order, and reminders / promises to pay (kept as order audit events).

export const REMINDER_ACTION = 'order.payment_reminder';
export const PROMISE_ACTION = 'order.payment_promise';
const REMINDER_CHANNELS = ['whatsapp', 'call'];
/** Who may send a reminder or note a promise: the people who talk to the customer. */
export const REMINDER_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff'];

const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
const money2 = (value: number) => Math.round(value * 100) / 100;
const iso = (value: unknown) => (value ? new Date(value as any).toISOString() : null);
const DAY = 86400000;

type Stage = 'not_dispatched' | 'part_dispatched' | 'dispatched' | 'delivered';

function canSeeAll(user: SessionUser) {
  return isPrivileged(user) || user.role === 'office_staff' || user.role === 'dispatch_ops';
}

/** Start of today and of this month in India time. */
function indiaDayStart(now = new Date()) {
  const india = new Date(now.getTime() + 330 * 60000);
  return new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), india.getUTCDate()) - 330 * 60000);
}
function indiaMonthStart(now = new Date()) {
  const india = new Date(now.getTime() + 330 * 60000);
  return new Date(Date.UTC(india.getUTCFullYear(), india.getUTCMonth(), 1) - 330 * 60000);
}

@Injectable()
export class CashOrdersService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CashOrdersService.name);
  constructor(private prisma: PrismaService, private audit: AuditService, private receivables: ReceivablesService, private requests: PaymentRequestsService, private advances: CustomerAdvancesService) {}

  /**
   * At every API start, re-check each live cash order's stored paymentStatus against its money
   * reading (older code could store 'paid' for an order only partly invoiced). Runs in the
   * background, writes only orders that are wrong. Off in tests and with CASH_STATUS_RESYNC=off.
   */
  onApplicationBootstrap() {
    if (process.env.NODE_ENV === 'test' || String(process.env.CASH_STATUS_RESYNC || '').toLowerCase() === 'off') return;
    setTimeout(() => {
      resyncCashPaymentStatuses(this.prisma)
        .then((result) => this.logger.log(`Cash order payment status check: ${result.checked} checked, ${result.changed} corrected${result.fixed.length ? ` (${result.fixed.slice(0, 20).map((row) => `${row.orderNumber} ${row.from}->${row.to}`).join(', ')})` : ''}`))
        .catch((error) => this.logger.error(`Cash order payment status check failed: ${error?.message || error}`));
    }, 2000).unref?.();
  }

  private async orderFor(salesOrderId: string, user: SessionUser, db: any = this.prisma) {
    const order = await db.salesOrder.findUnique({ where: { id: salesOrderId } });
    if (!order) throw new NotFoundException('Sales order not found.');
    if (!canSeeAll(user) && order.ownerId !== user.id) throw new ForbiddenException('This sales order is restricted');
    return order;
  }

  /** Dispatch stage per order and when goods first left / were last delivered. */
  private async stages(orderIds: string[]) {
    const result = new Map<string, { stage: Stage; firstDispatchedAt: Date | null; deliveredAt: Date | null }>();
    if (!orderIds.length) return result;
    const [lines, challans]: any[] = await Promise.all([
      this.prisma.salesOrderLine.groupBy({ by: ['salesOrderId'], where: { salesOrderId: { in: orderIds }, orderedQuantity: { gt: 0 } }, _sum: { orderedQuantity: true, dispatchedQuantity: true, deliveredQuantity: true, returnedQuantity: true } } as any),
      this.prisma.dispatchChallan.groupBy({ by: ['salesOrderId'], where: { salesOrderId: { in: orderIds }, status: { in: ['dispatched', 'delivered', 'failed_delivery'] } }, _min: { dispatchedAt: true }, _max: { deliveredAt: true } } as any),
    ]);
    const challanBy = new Map((challans as any[]).map((row) => [row.salesOrderId, row]));
    const linesBy = new Map((lines as any[]).map((row) => [row.salesOrderId, row._sum || {}]));
    for (const id of orderIds) {
      const sum: any = linesBy.get(id) || {};
      // Two decimals: sums of sq ft must compare equal whatever order they were added in.
      const two = (value: unknown) => Math.round(Number(value || 0) * 100) / 100;
      const ordered = two(sum.orderedQuantity);
      const sent = two(sum.dispatchedQuantity);
      const delivered = two(sum.deliveredQuantity);
      const stage: Stage = ordered > 0 && delivered >= ordered ? 'delivered' : ordered > 0 && sent >= ordered ? 'dispatched' : sent > 0 ? 'part_dispatched' : 'not_dispatched';
      const challan: any = challanBy.get(id);
      result.set(id, { stage, firstDispatchedAt: challan?._min?.dispatchedAt || null, deliveredAt: challan?._max?.deliveredAt || null });
    }
    return result;
  }

  /** Last reminder, number of reminders and the latest promise to pay, per order. */
  private async followUps(orderIds: string[]) {
    const result = new Map<string, { lastReminder: any; reminderCount: number; promise: any }>();
    if (!orderIds.length) return result;
    const events: any[] = await this.prisma.auditEvent.findMany({
      where: { entityType: 'SalesOrder', entityId: { in: orderIds }, action: { in: [REMINDER_ACTION, PROMISE_ACTION] } },
      orderBy: { createdAt: 'desc' },
      take: 5000,
    });
    const userIds = Array.from(new Set(events.map((row) => row.actorUserId)));
    const users: any[] = userIds.length ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
    const nameOf = new Map(users.map((row) => [row.id, row.name]));
    for (const event of events) {
      const entry = result.get(event.entityId) || { lastReminder: null, reminderCount: 0, promise: null };
      const meta = (event.metadata || {}) as any;
      if (event.action === REMINDER_ACTION) {
        entry.reminderCount += 1;
        if (!entry.lastReminder) entry.lastReminder = { at: iso(event.createdAt), by: nameOf.get(event.actorUserId) || null, channel: meta.channel || 'whatsapp', payBy: meta.payBy || null };
      } else if (!entry.promise) {
        entry.promise = { promisedOn: meta.promisedOn || null, note: meta.note || '', at: iso(event.createdAt), by: nameOf.get(event.actorUserId) || null };
      }
      result.set(event.entityId, entry);
    }
    return result;
  }

  private moneyFields(money: OrderMoney) {
    return { tracked: money.tracked, bill: money.bill, orderTotal: money.orderTotal, chargesTotal: money.chargesTotal, returnedBeforeInvoice: money.returnedBeforeInvoice, advance: money.advance, received: money.received, refunded: money.refunded, credits: money.credits, balance: money.balance, extraPaid: money.extraPaid, moneyStatus: money.status, lastPaymentAt: iso(money.lastPaymentAt) };
  }

  /**
   * The order page Money tab: the order's position and a ledger that adds up to it,
   * oldest first with a running balance. Same reading as every list (order-money.ts).
   */
  async orderMoney(salesOrderId: string, user: SessionUser) {
    const order = await this.orderFor(salesOrderId, user);
    const [moneyMap, customer, owner, invoices, ownPayments, creditNotes] = await Promise.all([
      loadOrderMoney(this.prisma, [order.id]),
      this.prisma.customer.findUnique({ where: { id: order.customerId } }),
      this.prisma.user.findUnique({ where: { id: order.ownerId }, select: { id: true, name: true } }),
      this.prisma.salesInvoice.findMany({ where: { salesOrderId: order.id }, orderBy: { issueDate: 'asc' } }),
      this.prisma.customerPayment.findMany({ where: { salesOrderId: order.id }, orderBy: { receivedAt: 'asc' } }),
      this.prisma.creditNote.findMany({ where: { salesOrderId: order.id, status: 'issued' }, orderBy: { issuedAt: 'asc' } }),
    ]);
    const money = moneyMap.get(order.id)!;
    const liveInvoiceIds = (invoices as any[]).filter((row) => row.status !== 'void').map((row) => row.id);
    const creditIds = (creditNotes as any[]).map((row) => row.id);
    const ownIds = (ownPayments as any[]).map((row) => row.id);
    const [onOrderInvoices, ownElsewhere, creditMoves]: any[] = await Promise.all([
      liveInvoiceIds.length ? this.prisma.customerAllocation.findMany({ where: { salesInvoiceId: { in: liveInvoiceIds }, sourceType: 'CustomerPayment', status: 'posted' } }) : [],
      ownIds.length ? this.prisma.customerAllocation.findMany({ where: { sourceType: 'CustomerPayment', sourceId: { in: ownIds }, status: 'posted', ...(liveInvoiceIds.length ? { salesInvoiceId: { notIn: liveInvoiceIds } } : {}) } }) : [],
      liveInvoiceIds.length || creditIds.length
        ? this.prisma.customerAllocation.findMany({ where: { sourceType: 'CreditNote', status: 'posted', OR: [...(liveInvoiceIds.length ? [{ salesInvoiceId: { in: liveInvoiceIds } }] : []), ...(creditIds.length ? [{ sourceId: { in: creditIds } }] : [])] } })
        : [],
    ]);
    // Receipts not taken on this order that paid its invoices (from the customer's account).
    const ownSet = new Set(ownIds);
    const outsideIds = Array.from(new Set((onOrderInvoices as any[]).filter((row) => !ownSet.has(row.sourceId)).map((row) => row.sourceId))) as string[];
    const outside: any[] = outsideIds.length ? await this.prisma.customerPayment.findMany({ where: { id: { in: outsideIds } } }) : [];
    const people = Array.from(new Set([...(ownPayments as any[]), ...outside].flatMap((row) => [row.createdBy, row.voidedBy, row.metadata?.movedToOrder?.by, row.metadata?.splitFrom?.by, ...refundEntries(row).map((refund) => refund.paidBy)]).concat((creditNotes as any[]).map((row) => row.createdBy)).filter(Boolean))) as string[];
    const users: any[] = people.length ? await this.prisma.user.findMany({ where: { id: { in: people } }, select: { id: true, name: true } }) : [];
    const nameOf = new Map(users.map((row) => [row.id, row.name]));

    const [corrections, requests] = await Promise.all([this.receivables.paymentChanges(ownIds), this.requests.onOrders([order.id], user)]);
    const changesOf = (id: string) => corrections.filter((row) => row.paymentId === id);
    const mayCorrect = hasPermission(user, 'payments.manage');
    /** The receipt as the correction form needs it, only for people who may correct it. */
    const correctable = (payment: any) => (mayCorrect && !correctionRefusal(payment)
      ? { id: payment.id, receiptNumber: payment.receiptNumber, amount: Number(payment.amount), paymentMode: payment.paymentMode, reference: payment.reference, notes: payment.notes, receivedAt: iso(payment.receivedAt), updatedAt: iso(payment.updatedAt) }
      : null);

    type Row = { canPutBack?: boolean; changes?: any[]; correctable?: any; id: string; at: string; kind: string; title: string; detail: string; amount: number; effect: number; by: string | null; paymentId?: string | null; receiptNumber?: string | null; paymentMode?: string | null; reference?: string | null; status?: string; posted?: string };
    const rows: Row[] = [];
    rows.push({ id: `bill:${order.id}`, at: iso(order.createdAt)!, kind: 'bill', title: 'Order value', detail: [order.orderNumber, 'with GST', money.chargesTotal > 0 ? `${(order.charges as any[] || []).map((row) => `${row.label} ₹${Number(row.amount).toLocaleString('en-IN')}`).join(', ')} included` : null].filter(Boolean).join(' · '), amount: Number(order.totalAmount || 0), effect: paise(order.totalAmount), by: owner?.name || null });
    if (money.returnedBeforeInvoice > 0) {
      const lastReturn: any = await this.prisma.returnOrder.findFirst({ where: { salesOrderId: order.id, status: { not: 'cancelled' } }, orderBy: { createdAt: 'desc' }, select: { returnNumber: true, receivedAt: true, createdAt: true } });
      rows.push({ id: `rbi:${order.id}`, at: iso(lastReturn?.receivedAt || lastReturn?.createdAt || order.updatedAt)!, kind: 'credit', title: 'Returned before invoice', detail: `Goods taken back before billing${lastReturn?.returnNumber ? ` · ${lastReturn.returnNumber}` : ''}. Not billed, not owed.`, amount: money.returnedBeforeInvoice, effect: -paise(money.returnedBeforeInvoice), by: null });
    }
    const elsewhereBy = new Map<string, number>();
    for (const row of ownElsewhere as any[]) elsewhereBy.set(row.sourceId, (elsewhereBy.get(row.sourceId) || 0) + paise(row.amount));
    for (const payment of ownPayments as any[]) {
      const isAdvance = String(payment.idempotencyKey || '') === `${ADVANCE_KEY_PREFIX}${order.id}`;
      const meta = (payment.metadata || {}) as any;
      const waited = meta.cashRequest;
      // An advance the customer had left with the shop, now counted for this order.
      const use = meta.splitFrom?.advanceUse ? { ...meta.splitFrom, from: meta.splitFrom.receiptNumber } : meta.movedToOrder?.advanceUse ? meta.movedToOrder : null;
      const base = { canPutBack: mayCorrect && order.status !== 'cancelled' && canPutBack(payment), changes: changesOf(payment.id), correctable: correctable(payment), paymentId: payment.id, receiptNumber: payment.receiptNumber, paymentMode: payment.paymentMode, reference: payment.reference || null, by: nameOf.get(use?.by || payment.createdBy) || null, posted: iso(payment.createdAt)! };
      const title = isAdvance ? 'Advance received' : use ? 'Advance used' : meta.splitFrom ? 'Payment moved from another order' : 'Payment received';
      if (payment.status === 'void') {
        rows.push({ id: `pay:${payment.id}`, at: iso(payment.receivedAt)!, kind: 'void', title: meta.putBack ? 'Advance put back' : `${title} (cancelled)`, detail: `${payment.receiptNumber}${meta.voidReason ? ` · ${meta.voidReason}` : ''}`, amount: Number(payment.amount || 0), effect: 0, status: 'void', ...base });
        continue;
      }
      const counted = paise(payment.amount) - (elsewhereBy.get(payment.id) || 0);
      rows.push({ id: `pay:${payment.id}`, at: iso(payment.receivedAt)!, kind: isAdvance ? 'advance' : 'payment', title, detail: [payment.receiptNumber, use ? `Counted for this order on ${new Date(use.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}${use.from ? `, from receipt ${use.from}` : ''}` : payment.notes && !isAdvance ? payment.notes : null, waited ? `Taken by ${waited.takenByName || 'a colleague'} on ${indiaDay(waited.takenAt)}, confirmed by the office` : null, meta.backdated ? `Entered ${indiaDay(payment.createdAt)}${meta.backdated.reason ? `: ${meta.backdated.reason}` : ''}` : null].filter(Boolean).join(' · '), amount: counted / 100, effect: -counted, status: 'posted', ...base });
      if (elsewhereBy.get(payment.id)) rows.push({ id: `moved:${payment.id}`, at: iso(payment.updatedAt)!, kind: 'note', title: 'Part used on another order', detail: `${payment.receiptNumber}: ${(elsewhereBy.get(payment.id)! / 100).toFixed(2)} applied to another order's invoice`, amount: 0, effect: 0, by: null });
      // An advance shows no notes, so a part moved away gets its own line.
      if (isAdvance) (Array.isArray(meta.splits) ? meta.splits : []).filter((row: any) => !row.returned).forEach((row: any) => rows.push({ id: `split:${row.paymentId}`, at: row.at || iso(payment.updatedAt)!, kind: 'note', title: 'Part moved to another order', detail: `${Number(row.amount).toFixed(2)} of ${payment.receiptNumber} moved to ${row.toOrderNumber || 'the customer account'} as ${row.receiptNumber}`, amount: 0, effect: 0, by: null }));
      refundEntries(payment).forEach((refund, index) => rows.push({ id: `refund:${payment.id}${index ? `:${index + 1}` : ''}`, at: refund.paidAt || iso(payment.updatedAt)!, kind: 'refund', title: refund.kind === 'extra' ? 'Extra payment refunded' : 'Advance refunded', detail: `${payment.receiptNumber} · ${String(refund.paymentMode || 'cash').replaceAll('_', ' ')}`, amount: Number(refund.amount), effect: paise(refund.amount), by: nameOf.get(refund.paidBy) || null }));
    }
    const fromOutside = new Map<string, number>();
    for (const row of onOrderInvoices as any[]) if (!ownSet.has(row.sourceId)) fromOutside.set(row.sourceId, (fromOutside.get(row.sourceId) || 0) + paise(row.amount));
    for (const payment of outside) {
      const counted = fromOutside.get(payment.id) || 0;
      rows.push({ id: `acct:${payment.id}`, at: iso(payment.receivedAt)!, kind: 'payment', title: 'Paid from customer account', detail: payment.receiptNumber, amount: counted / 100, effect: -counted, paymentId: payment.id, receiptNumber: payment.receiptNumber, paymentMode: payment.paymentMode, reference: payment.reference || null, by: nameOf.get(payment.createdBy) || null, status: 'posted' });
    }
    const creditSet = new Set(creditIds);
    const liveSet = new Set(liveInvoiceIds);
    for (const note of creditNotes as any[]) {
      rows.push({ id: `cn:${note.id}`, at: iso(note.issuedAt)!, kind: 'credit', title: 'Goods returned', detail: `Credit note ${note.creditNoteNumber}`, amount: Number(note.amount || 0), effect: -paise(note.amount), by: nameOf.get(note.createdBy) || null });
      if (String(note.refundMode || '').toLowerCase() === 'refund') rows.push({ id: `cnr:${note.id}`, at: (note.metadata as any)?.refundPaidAt || iso(note.issuedAt)!, kind: 'refund', title: 'Refund paid in cash', detail: `Against ${note.creditNoteNumber}`, amount: Number(note.amount || 0), effect: paise(note.amount), by: nameOf.get(note.createdBy) || null });
    }
    for (const row of creditMoves as any[]) {
      const mine = creditSet.has(row.sourceId); const onMine = liveSet.has(row.salesInvoiceId);
      if (mine === onMine) continue;
      rows.push(mine
        ? { id: `cno:${row.id}`, at: iso(row.createdAt)!, kind: 'refund', title: 'Credit used on another order', detail: 'Return credit applied elsewhere', amount: Number(row.amount || 0), effect: paise(row.amount), by: null }
        : { id: `cni:${row.id}`, at: iso(row.createdAt)!, kind: 'credit', title: 'Credit from another return', detail: 'Customer credit applied to this order', amount: Number(row.amount || 0), effect: -paise(row.amount), by: null });
    }
    const [bill, ...rest] = rows;
    // By day (India time), then by when it was entered: a payment dated "today" from a date
    // field still comes after the advance taken earlier that day.
    const sortKey = (row: Row) => `${new Date(new Date(row.at).getTime() + 330 * 60000).toISOString().slice(0, 10)}|${row.posted || row.at}`;
    rest.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
    let running = 0;
    const ledger = [bill, ...rest].map((row) => { running += row.effect; return { ...row, effect: row.effect / 100, balance: running / 100 }; });

    const [stage, follow] = await Promise.all([this.stages([order.id]), this.followUps([order.id])]);
    const st = stage.get(order.id)!;
    const party = documentParty(order, customer);
    const canRecordPayment = hasPermission(user, 'payments.record') && order.status !== 'cancelled' && money.tracked;
    const held = canRecordPayment && money.balance > 0 ? await this.advances.held(order.customerId) : null;
    return {
      salesOrderId: order.id, orderNumber: order.orderNumber, paymentMode: order.paymentMode, paymentStatus: order.paymentStatus, paymentTerms: order.paymentTerms || '',
      status: order.status, createdAt: iso(order.createdAt),
      customer: customer ? { id: customer.id, name: customer.name, mobile: customer.mobile, city: customer.city } : null,
      billToLabel: party.label, whatsappNumber: indianMobile(customer?.mobile) ? `91${indianMobile(customer?.mobile)}` : null,
      owner, ...this.moneyFields(money),
      stage: st.stage, firstDispatchedAt: iso(st.firstDispatchedAt), deliveredAt: iso(st.deliveredAt),
      ledger, ledgerBalance: money.tracked ? running / 100 : 0,
      lastReminder: follow.get(order.id)?.lastReminder || null, reminderCount: follow.get(order.id)?.reminderCount || 0, promise: follow.get(order.id)?.promise || null,
      canRecordPayment,
      // Money the customer left with the shop that this order could use.
      advanceHeld: held ? { available: held.available, waiting: held.waiting } : null,
      // Money entered but not confirmed: shown, never counted. Refused money stays in sight for whoever entered it.
      cashWaiting: requests.filter((row) => row.status === 'waiting'), cashNotReceived: requests.filter((row) => row.status === 'not_received'),
      canRemind: REMINDER_ROLES.includes(user.role) && order.status !== 'cancelled' && money.tracked,
    };
  }

  /** Balance due on many orders at once (dispatch cards): cash orders with money due only. */
  async cashOrderBalances(orderIds: string[], user: SessionUser) {
    const ids = Array.from(new Set((orderIds || []).filter(Boolean))).slice(0, 300);
    if (!ids.length) return [];
    const where: any = { id: { in: ids }, paymentMode: 'cash', status: { not: 'cancelled' } };
    // The dispatch screen shows every order to whoever may dispatch; a salesperson sees their own.
    if (!canSeeAll(user) && !hasPermission(user, 'dispatch.manage')) where.ownerId = user.id;
    const orders: any[] = await this.prisma.salesOrder.findMany({ where, select: { id: true } });
    const money = await loadOrderMoney(this.prisma, orders.map((row) => row.id));
    return orders.map((row) => ({ salesOrderId: row.id, balance: money.get(row.id)?.balance || 0 })).filter((row) => row.balance > 0);
  }

  /**
   * Cash orders with money still due, newest dispatch problems first. Totals are for every due
   * cash order the user can see; the filters change the list, never the totals.
   */
  async cashOrdersDue(args: { stage?: string | null; ownerId?: string | null; minDays?: number | null; search?: string | null; take?: number | null }, user: SessionUser) {
    const scope: any = { paymentMode: 'cash' };
    if (!canSeeAll(user)) scope.ownerId = user.id;
    // A cash order's stored paymentStatus follows the money reading on every money change
    // (cashOrderStatusTx) and is re-checked for every cash order at API start
    // (resyncCashPaymentStatuses); a received return syncs it too. So 'paid' orders can be
    // skipped. Orders with any return are still always read: should a returned unit ever be
    // sent again (no flow does that today), it would make a paid order owe again with no
    // money event to sync its status.
    const where: any = { ...scope, status: { not: 'cancelled' }, OR: [{ paymentStatus: { not: 'paid' } }, { lineItems: { some: { returnedQuantity: { gt: 0 } } } }] };
    const orders: any[] = await this.prisma.salesOrder.findMany({ where, select: { id: true, orderNumber: true, customerId: true, ownerId: true, billTo: true, createdAt: true, paymentStatus: true, paymentTerms: true, promisedDate: true }, orderBy: { createdAt: 'desc' } });
    const moneyMap = await loadOrderMoney(this.prisma, orders.map((row) => row.id));
    const due = orders.filter((row) => (moneyMap.get(row.id)?.balance || 0) > 0);
    const ids = due.map((row) => row.id);
    const customerIds = Array.from(new Set(due.map((row) => row.customerId)));
    const ownerIds = Array.from(new Set(due.map((row) => row.ownerId)));
    const [stages, follow, customers, owners] = await Promise.all([
      this.stages(ids), this.followUps(ids),
      customerIds.length ? this.prisma.customer.findMany({ where: { id: { in: customerIds } }, select: { id: true, name: true, mobile: true, city: true } }) : [],
      ownerIds.length ? this.prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true } }) : [],
    ]);
    const customerBy = new Map((customers as any[]).map((row) => [row.id, row]));
    const ownerBy = new Map((owners as any[]).map((row) => [row.id, row]));
    const now = new Date();
    const waitingRows = await this.requests.onOrders(ids, user, ['waiting']);
    const waitingOn = (id: string) => money2(waitingRows.filter((row) => row.order?.id === id).reduce((sum, row) => sum + row.amount, 0));
    const all = due.map((order) => {
      const money = moneyMap.get(order.id)!;
      const st = stages.get(order.id)!;
      const customer: any = customerBy.get(order.customerId) || null;
      const f = follow.get(order.id);
      const mobile = indianMobile(customer?.mobile);
      return {
        salesOrderId: order.id, orderNumber: order.orderNumber, createdAt: iso(order.createdAt), paymentStatus: order.paymentStatus, paymentTerms: order.paymentTerms || '',
        customer, billToLabel: documentParty(order, customer).label, whatsappNumber: mobile ? `91${mobile}` : null,
        owner: ownerBy.get(order.ownerId) || null, ...this.moneyFields(money), cashWaiting: waitingOn(order.id),
        stage: st.stage, firstDispatchedAt: iso(st.firstDispatchedAt), deliveredAt: iso(st.deliveredAt),
        daysSinceDispatch: st.firstDispatchedAt ? Math.max(0, Math.floor((now.getTime() - new Date(st.firstDispatchedAt).getTime()) / DAY)) : null,
        lastReminder: f?.lastReminder || null, reminderCount: f?.reminderCount || 0, promise: f?.promise || null,
      };
    });
    const sent = (row: any) => row.stage !== 'not_dispatched';
    const stage = String(args.stage || 'all');
    const search = String(args.search || '').trim().toLowerCase();
    const minDays = Math.max(0, Number(args.minDays || 0));
    const rows = all.filter((row) => {
      if (stage === 'not_dispatched' && sent(row)) return false;
      if (stage === 'dispatched' && !['dispatched', 'part_dispatched'].includes(row.stage)) return false;
      if (stage === 'delivered' && row.stage !== 'delivered') return false;
      if (stage === 'sent' && !sent(row)) return false;
      if (args.ownerId && row.owner?.id !== args.ownerId) return false;
      if (minDays > 0 && (row.daysSinceDispatch ?? -1) < minDays) return false;
      if (search && ![row.orderNumber, row.customer?.name, row.customer?.mobile, row.customer?.city, row.billToLabel].join(' ').toLowerCase().includes(search)) return false;
      return true;
    }).sort((a, b) => (Number(sent(b)) - Number(sent(a))) || ((b.daysSinceDispatch ?? -1) - (a.daysSinceDispatch ?? -1)) || (b.balance - a.balance));
    const take = Math.min(Math.max(Number(args.take || 200), 1), 500);

    // Money in today and this month on cash orders: receipts less refunds paid back on them
    // (advance refunds and cash refunds on returns), by the day the money moved.
    const monthStart = indiaMonthStart(now);
    const dayStart = indiaDayStart(now);
    const [monthPayments, monthRefunds]: any[] = await Promise.all([
      this.prisma.customerPayment.findMany({ where: { status: 'posted', receivedAt: { gte: monthStart }, salesOrderId: { not: null } }, select: { salesOrderId: true, amount: true, receivedAt: true } }),
      this.prisma.customerLedgerEntry.findMany({ where: { sourceType: { in: ['AdvanceRefund', 'CreditNoteRefund'] }, effectiveAt: { gte: monthStart } }, select: { debit: true, effectiveAt: true, metadata: true } }),
    ]);
    const refunds = (monthRefunds as any[]).map((row) => ({ salesOrderId: row.metadata?.salesOrderId || null, amount: -Number(row.debit || 0), receivedAt: row.effectiveAt })).filter((row) => row.salesOrderId);
    const movedIds = Array.from(new Set([...monthPayments, ...refunds].map((row: any) => row.salesOrderId))) as string[];
    const cashMoved = movedIds.length ? await this.prisma.salesOrder.findMany({ where: { ...scope, id: { in: movedIds } }, select: { id: true } }) : [];
    const cashIds = new Set((cashMoved as any[]).map((row) => row.id));
    const onCash = [...monthPayments, ...refunds].filter((row: any) => cashIds.has(row.salesOrderId));
    const sum = (list: any[]) => money2(list.reduce((total, row) => total + Number(row.amount || 0), 0));
    const totalOf = (list: any[]) => money2(list.reduce((total, row) => total + row.balance, 0));
    const sentRows = all.filter(sent);
    return {
      rows: rows.slice(0, take), total: rows.length,
      totals: {
        dueOrders: all.length, totalDue: totalOf(all),
        dispatchedUnpaidOrders: sentRows.length, dispatchedUnpaid: totalOf(sentRows),
        notDispatchedDue: totalOf(all.filter((row) => !sent(row))),
        collectedToday: sum(onCash.filter((row) => new Date(row.receivedAt) >= dayStart)), collectedThisMonth: sum(onCash),
      },
      owners: Array.from(new Map(all.filter((row) => row.owner).map((row) => [row.owner!.id, row.owner])).values()).sort((a: any, b: any) => String(a.name).localeCompare(String(b.name))),
      canRecordPayment: hasPermission(user, 'payments.record'),
      canRemind: REMINDER_ROLES.includes(user.role),
    };
  }

  /**
   * A payment taken against an order, from the order page or a due list. Never more than the balance
   * (read and written in one serializable transaction); a repeated key returns the first result.
   * Money from someone who may not confirm it waits instead of counting (payment-requests.service.ts).
   */
  async recordOrderPayment(input: { salesOrderId: string; amount: number; paymentMode: string; reference?: string | null; receivedAt?: string | null; notes?: string | null; idempotencyKey: string }, user: SessionUser) {
    const key = String(input.idempotencyKey || '').trim();
    if (key.length < 8) throw new BadRequestException('Missing payment key. Close the form and try again.');
    const mode = paymentMode(input.paymentMode);
    const amount = money2(Number(input.amount || 0));
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Enter the amount received.');
    const reference = paymentReference(mode, input.reference);
    const date = paymentDate(input.receivedAt, mode);
    const { payment, request, created } = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const order = await this.orderFor(input.salesOrderId, user, tx);
      const entry = {
        customerId: order.customerId, salesOrderId: order.id, paymentMode: mode, amount, reference, receivedAt: date.receivedAt, backdated: date.backdated,
        notes: String(input.notes || '').trim().slice(0, 2000), autoAllocate: true, idempotencyKey: key, source: 'order_money',
      };
      const repeated = await this.requests.repeatedTx(tx, entry);
      if (repeated) return repeated;
      if (order.status === 'cancelled') throw new BadRequestException(`${order.orderNumber} is cancelled. Nothing is due on it.`);
      await refuseMoneyOnCreditOrder(tx, order.id);
      const money = (await loadOrderMoney(tx, [order.id])).get(order.id)!;
      if (money.balance <= 0) throw new BadRequestException(`${order.orderNumber} is already paid in full.`);
      if (paise(amount) > paise(money.balance)) throw new BadRequestException(`That is more than the balance due (₹${money.balance.toLocaleString('en-IN')}). Record the extra on the customer account instead.`);
      const waiting = (await this.requests.waitsTx(tx, mode, user.id)) ? await this.requests.waitingOnOrderTx(tx, order.id) : 0;
      if (paise(amount) + paise(waiting) > paise(money.balance)) throw new BadRequestException(`₹${waiting.toLocaleString('en-IN')} is already waiting for the office on ${order.orderNumber}, and only ₹${money.balance.toLocaleString('en-IN')} is due. Withdraw that one first if it was wrong.`);
      return this.requests.takeTx(tx, entry, user.id);
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    if (created && payment) {
      await this.audit.record({ actorUserId: user.id, action: 'payment.post', entityType: 'CustomerPayment', entityId: payment.id, summary: `Posted receipt ${payment.receiptNumber} against order`, metadata: { customerId: payment.customerId, salesOrderId: payment.salesOrderId, amount: payment.amount, paymentMode: payment.paymentMode, source: 'order_money' } });
    }
    return {
      payment: payment ? { id: payment.id, receiptNumber: payment.receiptNumber, amount: Number(payment.amount), paymentMode: payment.paymentMode, reference: payment.reference, receivedAt: iso(payment.receivedAt) } : null,
      request: request && !payment ? { id: request.id, status: request.status, amount: Number(request.amount) } : null,
      order: await this.orderMoney(input.salesOrderId, user),
    };
  }

  /** The customer's advance counted for an order that is already made. Never more than the order still needs. */
  async useAdvanceOnOrder(input: { salesOrderId: string; amount: number; idempotencyKey: string }, user: SessionUser) {
    const key = String(input.idempotencyKey || '').trim();
    if (key.length < 8) throw new BadRequestException('Missing payment key. Close the form and try again.');
    const amount = money2(Number(input.amount || 0));
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Enter how much of the advance to use.');
    await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const order = await this.orderFor(input.salesOrderId, user, tx);
      const again = await tx.auditEvent.findFirst({ where: { action: 'payment.advance_used', entityType: 'SalesOrder', entityId: order.id, metadata: { path: ['idempotencyKey'], equals: key } } });
      if (again) {
        const before = Number((again.metadata as any)?.amount || 0);
        if (paise(before) !== paise(amount)) throw new BadRequestException(`₹${before.toLocaleString('en-IN')} of the advance was already used with this form. Close it and open it again to use more.`);
        return;
      }
      if (order.status === 'cancelled') throw new BadRequestException(`${order.orderNumber} is cancelled. Nothing is due on it.`);
      await refuseMoneyOnCreditOrder(tx, order.id, 'an advance or payment cannot be used on it');
      const money = (await loadOrderMoney(tx, [order.id])).get(order.id)!;
      const waiting = await this.requests.waitingOnOrderTx(tx, order.id);
      if (paise(amount) + paise(waiting) > paise(money.balance)) {
        throw new BadRequestException(money.balance <= 0 ? `${order.orderNumber} is already paid in full.` : `${order.orderNumber} needs only ₹${Math.max(0, money2(money.balance - waiting)).toLocaleString('en-IN')} more${waiting ? ` (₹${waiting.toLocaleString('en-IN')} is waiting for the office)` : ''}.`);
      }
      const parts = await this.advances.useTx(tx, { customerId: order.customerId, order: { id: order.id, orderNumber: order.orderNumber }, amount }, user.id);
      await this.advances.usedAuditTx(tx, order, amount, parts, user.id, key);
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    return this.orderMoney(input.salesOrderId, user);
  }

  /** An order follow-up (reminder or promise) as an audit event, written once per key. */
  private async followUpEvent(action: string, salesOrderId: string, key: string, user: SessionUser, build: (order: any, money: OrderMoney) => { summary: string; metadata: Record<string, any> }) {
    const cleanKey = String(key || '').trim();
    if (cleanKey.length < 8) throw new BadRequestException('Missing request key. Try again.');
    if (!REMINDER_ROLES.includes(user.role)) throw new ForbiddenException('This action is restricted');
    return withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const order = await this.orderFor(salesOrderId, user, tx);
      const existing = await tx.auditEvent.findFirst({ where: { action, entityType: 'SalesOrder', entityId: order.id, metadata: { path: ['idempotencyKey'], equals: cleanKey } } });
      if (existing) return existing;
      if (order.status === 'cancelled') throw new BadRequestException(`${order.orderNumber} is cancelled.`);
      const money = (await loadOrderMoney(tx, [order.id])).get(order.id)!;
      if (money.balance <= 0) throw new BadRequestException(`${order.orderNumber} has nothing due.`);
      const { summary, metadata } = build(order, money);
      return tx.auditEvent.create({ data: { id: ulid(), actorUserId: user.id, action, entityType: 'SalesOrder', entityId: order.id, summary, metadata: { ...metadata, idempotencyKey: cleanKey, balance: money.balance, customerId: order.customerId } } });
    }, { isolationLevel: 'Serializable', timeout: 20000 }), 3, 'Someone else updated this order at the same moment. Please try again.');
  }

  async recordReminder(input: { salesOrderId: string; channel?: string | null; payBy?: string | null; idempotencyKey: string }, user: SessionUser) {
    const channel = String(input.channel || 'whatsapp').toLowerCase();
    if (!REMINDER_CHANNELS.includes(channel)) throw new BadRequestException('Unknown reminder channel.');
    const payBy = input.payBy ? dayText(input.payBy) : null;
    if (input.payBy && !payBy) throw new BadRequestException('Enter a valid pay-by date.');
    await this.followUpEvent(REMINDER_ACTION, input.salesOrderId, input.idempotencyKey, user, (order, money) => ({
      summary: `Payment reminder for ${order.orderNumber} by ${channel === 'call' ? 'phone call' : 'WhatsApp'} (₹${money.balance.toLocaleString('en-IN')} due)`,
      metadata: { channel, payBy },
    }));
    return this.orderMoney(input.salesOrderId, user);
  }

  async recordPromise(input: { salesOrderId: string; promisedOn: string; note?: string | null; idempotencyKey: string }, user: SessionUser) {
    const promisedOn = dayText(input.promisedOn);
    if (!promisedOn) throw new BadRequestException('Choose the date the customer promised to pay.');
    const note = String(input.note || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    await this.followUpEvent(PROMISE_ACTION, input.salesOrderId, input.idempotencyKey, user, (order, money) => ({
      summary: `Customer promised to pay ₹${money.balance.toLocaleString('en-IN')} for ${order.orderNumber} on ${promisedOn}`,
      metadata: { promisedOn, note },
    }));
    return this.orderMoney(input.salesOrderId, user);
  }
}
