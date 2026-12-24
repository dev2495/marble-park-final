import { loadOrderMoney } from './order-money';

// One definition of "money due": what customers owe for goods that have already left the shop,
// whether or not an invoice was made. Built on the same money reading as the order page, so an
// order never shows one balance there and another here.
//
//   due on an order = value of the goods sent (their share of the goods on the order, with GST)
//                     + freight, loading and unloading, all of it once anything has gone
//                     - goods returned before billing - credits - money received,
//                     never more than the order's balance and never below zero.
//                     A fully sent order therefore shows exactly its balance.
//   due from a customer = the sum over their orders, less money the shop already holds for
//                     them that no order needs (kept on account, left on a cancelled order,
//                     or paid above another order's bill), never below zero. So it is never
//                     more than the closing balance of their month.

const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
const CHUNK = 1000;

export type SentDueOrder = {
  salesOrderId: string; orderNumber: string; customerId: string; paymentMode: string; createdAt: Date; billTo: any;
  sentValue: number; fullySent: boolean; balance: number; received: number; due: number;
};
export type SentDueCustomer = { orders: SentDueOrder[]; onOrders: number; held: number; due: number };
export type SentDue = { total: number; orderCount: number; byCustomer: Map<string, SentDueCustomer> };

/** Rupees of the order that have left: the goods sent, and every charge once anything has gone. */
export function sentValueOf(order: { totalAmount: unknown; chargesTotal: unknown }, lines: Parameters<typeof sentShare>[0]) {
  if (!lines.some((line) => Number(line.orderedQuantity || 0) > 0 && Number(line.dispatchedQuantity || 0) > 0)) return 0;
  const charges = paise(order.chargesTotal);
  return (Math.round((paise(order.totalAmount) - charges) * sentShare(lines)) + charges) / 100;
}

/** Share of the goods on the order that has left, by line value (0 to 1). */
export function sentShare(lines: Array<{ orderedQuantity: unknown; dispatchedQuantity: unknown; lineTotal: unknown }>) {
  const live = lines.filter((line) => Number(line.orderedQuantity || 0) > 0);
  if (!live.length) return 0;
  if (live.every((line) => Number(line.dispatchedQuantity || 0) >= Number(line.orderedQuantity))) return 1;
  const part = (line: any) => Math.min(1, Math.max(0, Number(line.dispatchedQuantity || 0)) / Number(line.orderedQuantity));
  const value = live.reduce((sum, line) => sum + Number(line.lineTotal || 0), 0);
  if (value <= 0) return 0;
  return live.reduce((sum, line) => sum + Number(line.lineTotal || 0) * part(line), 0) / value;
}

export async function loadSentDue(db: any, scope: { customerId?: string; salesOrderIds?: string[] } = {}): Promise<SentDue> {
  const orders: any[] = await db.salesOrder.findMany({
    where: {
      status: { not: 'cancelled' },
      ...(scope.customerId ? { customerId: scope.customerId } : {}),
      ...(scope.salesOrderIds ? { id: { in: scope.salesOrderIds } } : {}),
      lineItems: { some: { dispatchedQuantity: { gt: 0 } } },
      // A paid cash order is skipped, the same as on the cash collections list. A credit order is
      // always read: its stored status follows invoices only, and the goods may not be billed.
      OR: [{ paymentMode: { not: 'cash' } }, { paymentStatus: { not: 'paid' } }, { lineItems: { some: { returnedQuantity: { gt: 0 } } } }],
    },
    select: {
      id: true, orderNumber: true, customerId: true, paymentMode: true, createdAt: true, billTo: true,
      lineItems: { select: { orderedQuantity: true, dispatchedQuantity: true, lineTotal: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  const byCustomer = new Map<string, SentDueCustomer>();
  let orderCount = 0;
  for (let start = 0; start < orders.length; start += CHUNK) {
    const chunk = orders.slice(start, start + CHUNK);
    const money = await loadOrderMoney(db, chunk.map((row) => row.id));
    for (const order of chunk) {
      const reading = money.get(order.id);
      if (!reading) continue;
      const share = sentShare(order.lineItems);
      const sent = paise(sentValueOf({ totalAmount: reading.orderTotal, chargesTotal: reading.chargesTotal }, order.lineItems));
      const balance = paise(reading.balance);
      const due = share >= 1 ? balance
        : Math.min(balance, Math.max(0, sent - paise(reading.returnedBeforeInvoice) - paise(reading.credits) - paise(reading.received)));
      if (due <= 0) continue;
      orderCount += 1;
      const entry = byCustomer.get(order.customerId) || { orders: [], onOrders: 0, held: 0, due: 0 };
      entry.orders.push({
        salesOrderId: order.id, orderNumber: order.orderNumber, customerId: order.customerId, paymentMode: order.paymentMode, createdAt: order.createdAt, billTo: order.billTo,
        sentValue: sent / 100, fullySent: share >= 1, balance: balance / 100, received: reading.received, due: due / 100,
      });
      entry.onOrders += due;
      byCustomer.set(order.customerId, entry);
    }
  }
  // One order's own due never depends on the customer's other money, so an order list skips it.
  const heldBy = scope.salesOrderIds ? new Map<string, number>() : await loadHeldMoney(db, [...byCustomer.keys()]);
  let total = 0;
  for (const [customerId, entry] of byCustomer) {
    const kept = heldBy.get(customerId) || 0;
    const due = Math.max(0, entry.onOrders - kept);
    total += due;
    entry.onOrders /= 100; entry.held = kept / 100; entry.due = due / 100;
  }
  return { total: total / 100, orderCount, byCustomer };
}

/** Paise the shop holds for each customer that no order needs. `receiptsOnly` leaves out credit for returned goods: what an order can use as an advance. */
export async function loadHeldMoney(db: any, customerIds: string[], receiptsOnly = false): Promise<Map<string, number>> {
  const held = new Map<string, number>();
  if (!customerIds.length) return held;
  const add = (id: string, value: number) => { if (value > 0) held.set(id, (held.get(id) || 0) + value); };
  const [receipts, allNotes]: any[] = await Promise.all([
    db.customerPayment.findMany({ where: { customerId: { in: customerIds }, status: 'posted', unappliedAmount: { gt: 0 } }, select: { customerId: true, salesOrderId: true, unappliedAmount: true } }),
    db.creditNote.findMany({ where: { customerId: { in: customerIds }, status: 'issued', unappliedAmount: { gt: 0 } }, select: { customerId: true, salesOrderId: true, unappliedAmount: true } }),
  ]);
  const notes: any[] = receiptsOnly ? [] : allNotes;
  // Extra paid on a live order always sits in a receipt or a credit note with money left, so these are all the orders to read.
  const orderIds = Array.from(new Set([...receipts, ...notes].map((row: any) => row.salesOrderId).filter(Boolean))) as string[];
  const orders: any[] = orderIds.length ? await db.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, customerId: true, status: true } }) : [];
  const live = orders.filter((row) => row.status !== 'cancelled');
  const liveIds = new Set(live.map((row) => row.id));
  for (const row of [...receipts, ...notes]) if (!row.salesOrderId || !liveIds.has(row.salesOrderId)) add(row.customerId, paise(row.unappliedAmount));
  for (let start = 0; start < live.length; start += CHUNK) {
    const chunk = live.slice(start, start + CHUNK);
    const money = await loadOrderMoney(db, chunk.map((row) => row.id));
    for (const order of chunk) {
      const extra = paise(money.get(order.id)?.extraPaid);
      add(order.customerId, receiptsOnly ? Math.min(extra, receipts.filter((row: any) => row.salesOrderId === order.id).reduce((sum: number, row: any) => sum + paise(row.unappliedAmount), 0)) : extra);
    }
  }
  return held;
}
