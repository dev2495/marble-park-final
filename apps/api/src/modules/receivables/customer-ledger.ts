import { BadRequestException } from '@nestjs/common';
import { documentParty } from '@marble-park/pricing-contract/document-party';
import { ADVANCE_KEY_PREFIX, returnsBeforeInvoice } from './order-money';
import { creditOrdersWithoutMoney } from './credit-tracking';
import { dayText } from './payment-date';
import { refundedFrom } from './receivables.service';

// One customer's ledger, the way the shop talks about it: orders on one side, advances, payments and goods
// returned on the other, with a running balance. It works whether or not invoices are made here, and stands
// on the same rows as the Monthly tab (customer-months.ts), so both always close at the same figure:
//
//   balance = orders - money received + money paid back - goods returned
//   above zero the customer owes it, below zero the shop holds it for them.
//
// A credit order is not in it when credit orders carry no money (credit-tracking.ts).
// An order counts with its value as it stands today, on the day it was made. A cancelled order is not in it.
// Money that was moved between orders is still one payment on the day it came, with where it went beneath it.

const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
export const ADVANCE_SOURCE = 'customer_advance';

export type PaymentUse = { orderId: string | null; orderNumber: string | null; amount: number };
export type PaymentStory = {
  /** The receipt the customer was given. */
  root: any;
  /** What came in that day, whatever happened to it since. */
  received: number;
  isAdvance: boolean;
  uses: PaymentUse[];
  /** Still with the shop, not needed by any order. */
  kept: number;
  /** Given back to the customer, from any part of it. */
  paidBack: number;
  receiptIds: string[];
};

/** Posted receipts of one customer, parts put back together with the receipt they came from. `extraBy`: paise of a receipt its live order does not need. */
export async function loadPaymentStories(db: any, customerId: string, extraBy: Map<string, number> = new Map()): Promise<PaymentStory[]> {
  const payments: any[] = await db.customerPayment.findMany({ where: { customerId, status: 'posted' }, orderBy: [{ receivedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] });
  const orderIds = Array.from(new Set(payments.map((row) => row.salesOrderId).filter(Boolean)));
  const orders: any[] = orderIds.length ? await db.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, orderNumber: true, status: true } }) : [];
  const orderBy = new Map(orders.map((row) => [row.id, row]));
  const paymentBy = new Map(payments.map((row) => [row.id, row]));
  const rootOf = (row: any): any => {
    let current = row;
    for (let steps = 0; steps < 100; steps += 1) {
      const from = paymentBy.get(current.metadata?.splitFrom?.paymentId);
      if (!from) break;
      current = from;
    }
    return current;
  };
  const families = new Map<string, any[]>();
  for (const row of payments) { const root = rootOf(row).id; families.set(root, [...(families.get(root) || []), row]); }
  return [...families].map(([rootId, members]) => {
    const root = paymentBy.get(rootId);
    const uses = new Map<string, PaymentUse>();
    const use = (key: string, order: any, value: number) => { if (value > 0) uses.set(key, { orderId: order?.id || null, orderNumber: order?.orderNumber || null, amount: (uses.get(key)?.amount || 0) + value }); };
    let received = 0; let kept = 0; let paidBack = 0;
    for (const row of members) {
      const order: any = orderBy.get(row.salesOrderId);
      const counted = paise(row.amount) - paise(refundedFrom(row));
      received += paise(row.amount);
      paidBack += paise(refundedFrom(row));
      // Paid above what its order still needs (the order was made smaller): that part is free again.
      const extra = order && order.status !== 'cancelled' ? Math.min(counted, extraBy.get(row.id) || 0) : 0;
      kept += extra;
      if (order && order.status !== 'cancelled') use(order.id, order, counted - extra);
      else { kept += paise(row.unappliedAmount); use('bills', null, counted - paise(row.unappliedAmount)); }
    }
    return {
      root, received: received / 100, kept: kept / 100, paidBack: paidBack / 100, receiptIds: members.map((row) => row.id),
      isAdvance: root.metadata?.source === ADVANCE_SOURCE || String(root.idempotencyKey || '').startsWith(ADVANCE_KEY_PREFIX),
      uses: [...uses.values()].map((row) => ({ ...row, amount: row.amount / 100 })),
    };
  });
}

function day(value: string | null | undefined, end = false) {
  if (!value) return null;
  const text = dayText(value);
  if (!text) throw new BadRequestException('Enter a valid date.');
  const parsed = new Date(`${text}T00:00:00+05:30`);
  return end ? new Date(parsed.getTime() + 86400000) : parsed;
}

type Row = {
  id: string; at: Date; kind: 'order' | 'advance' | 'payment' | 'refund' | 'return'; title: string; number: string | null; orderId: string | null; orderNumber: string | null;
  paymentId?: string; paymentMode?: string | null; reference?: string | null; billedAs?: string | null; uses?: PaymentUse[]; kept?: number; debit: number; credit: number;
};
const RANK: Record<Row['kind'], number> = { order: 0, advance: 1, payment: 1, return: 2, refund: 3 };

export async function customerLedger(db: any, customer: any, args: { from?: string | null; to?: string | null; skip?: number | null; take?: number | null } = {}, extraBy?: Map<string, number>) {
  const from = day(args.from); const to = day(args.to, true);
  if (from && to && from >= to) throw new BadRequestException('The start date must be before the end date.');
  const [orders, stories, refunds, credits]: [any[], PaymentStory[], any[], any[]] = await Promise.all([
    db.salesOrder.findMany({ where: { customerId: customer.id }, select: { id: true, orderNumber: true, status: true, channel: true, totalAmount: true, createdAt: true, billTo: true } }),
    loadPaymentStories(db, customer.id, extraBy),
    db.customerLedgerEntry.findMany({ where: { customerId: customer.id, sourceType: { in: ['AdvanceRefund', 'CreditNoteRefund'] } }, select: { id: true, debit: true, effectiveAt: true, metadata: true } }),
    db.creditNote.findMany({ where: { customerId: customer.id, status: 'issued' }, select: { id: true, creditNoteNumber: true, amount: true, issuedAt: true, salesOrderId: true } }),
  ]);
  const orderBy = new Map(orders.map((row) => [row.id, row]));
  // A credit order that is only a tag and a dispatch job is told in one line, never counted.
  const onlyTag = await creditOrdersWithoutMoney(db, { customerId: customer.id, status: { not: 'cancelled' } });
  const live = orders.filter((row) => row.status !== 'cancelled' && !onlyTag.has(row.id));
  const returned = live.length ? await returnsBeforeInvoice(db, live.map((row) => row.id)) : [];
  const billedAs = (order: any) => { if (!order) return null; const party = documentParty(order, customer); return party.isOtherName ? party.billTo.name : null; };
  const onOrder = (id: string | null | undefined) => { const order = id ? orderBy.get(id) : null; return { orderId: order?.id || null, orderNumber: order?.orderNumber || null }; };
  const rows: Row[] = [
    ...live.map((row): Row => ({ id: `order:${row.id}`, at: row.createdAt, kind: 'order', title: row.channel === 'counter' ? 'Counter sale' : 'Order', number: row.orderNumber, ...onOrder(row.id), billedAs: billedAs(row), debit: paise(row.totalAmount), credit: 0 })),
    ...stories.map(({ root, received, isAdvance, uses, kept }): Row => ({
      id: `pay:${root.id}`, at: root.receivedAt, kind: isAdvance ? 'advance' : 'payment', title: isAdvance ? 'Advance received' : 'Payment received', number: root.receiptNumber,
      ...onOrder(uses.length === 1 && !kept ? uses[0].orderId : null), billedAs: billedAs(uses.length === 1 && uses[0].orderId ? orderBy.get(uses[0].orderId) : null),
      paymentId: root.id, paymentMode: root.paymentMode, reference: root.reference || null, uses, kept, debit: 0, credit: paise(received),
    })),
    ...refunds.map((row): Row => ({ id: `refund:${row.id}`, at: row.effectiveAt, kind: 'refund', title: 'Money paid back', number: row.metadata?.receiptNumber || null, ...onOrder(row.metadata?.salesOrderId), paymentMode: row.metadata?.paymentMode || 'cash', debit: paise(row.debit), credit: 0 })),
    ...credits.map((row): Row => ({ id: `credit:${row.id}`, at: row.issuedAt, kind: 'return', title: 'Goods returned', number: row.creditNoteNumber, ...onOrder(row.salesOrderId), debit: 0, credit: paise(row.amount) })),
    ...returned.map((row, index): Row => ({ id: `return:${row.orderId}:${index}`, at: row.at, kind: 'return', title: 'Goods returned', number: null, ...onOrder(row.orderId), debit: 0, credit: row.value })),
  ].filter((row) => row.debit || row.credit);
  rows.sort((a, b) => a.at.getTime() - b.at.getTime() || RANK[a.kind] - RANK[b.kind] || a.id.localeCompare(b.id));

  const effect = (list: Row[]) => list.reduce((sum, row) => sum + row.debit - row.credit, 0);
  const opening = effect(from ? rows.filter((row) => row.at < from) : []);
  const within = rows.filter((row) => (!from || row.at >= from) && (!to || row.at < to));
  const total = (kinds: Row['kind'][], side: 'debit' | 'credit') => within.filter((row) => kinds.includes(row.kind)).reduce((sum, row) => sum + row[side], 0) / 100;
  const take = Math.min(Math.max(Math.trunc(Number(args.take || 100)), 1), 5000);
  const skip = Math.max(Math.trunc(Number(args.skip || 0)), 0);
  let running = opening + effect(within.slice(0, skip));
  const pageOpening = running;
  return {
    customer, from: from?.toISOString() || null, to: to?.toISOString() || null,
    openingBalance: opening / 100, pageOpeningBalance: pageOpening / 100, closingBalance: (opening + effect(within)) / 100,
    totals: { ordered: total(['order'], 'debit'), received: total(['advance', 'payment'], 'credit'), returned: total(['return'], 'credit'), paidBack: total(['refund'], 'debit') },
    entries: within.slice(skip, skip + take).map((row) => { running += row.debit - row.credit; return { ...row, at: row.at.toISOString(), debit: row.debit / 100, credit: row.credit / 100, balance: running / 100 }; }),
    total: within.length, skip, take,
    creditOrders: { count: onlyTag.size, value: [...onlyTag.values()].reduce((sum, row) => sum + paise(row.total), 0) / 100 },
  };
}

/** What a receipt paper says about its money: the full sum that came in, and where it went. */
export async function receiptStory(db: any, payment: any) {
  if (payment.status !== 'posted') return null;
  const story = (await loadPaymentStories(db, payment.customerId)).find((row) => row.receiptIds.includes(payment.id));
  if (!story) return null;
  return { isRoot: story.root.id === payment.id, orderIds: story.uses.map((row) => row.orderId), rootReceiptNumber: story.root.receiptNumber, received: story.received, isAdvance: story.isAdvance, uses: story.uses, kept: story.kept, paidBack: story.paidBack };
}
