import { stockFactor } from '../common/stock-units';
import { withSerializableRetry } from '../common/serializable-retry';
import { creditOrdersWithoutMoney } from './credit-tracking';
// One reading of "where does this order stand for money", used by the order page, the
// order book, the dispatch screens and the cash collections desk. Worked out in paise,
// for many orders at once with a fixed number of queries, straight from the receipts,
// allocations and credit notes (never from a stored total that could be stale):
//
//   bill      = the order's total now (after reductions and cancelled lines, with GST, and with
//               the freight, loading and unloading the customer pays), less
//               goods returned before they were invoiced and not sent again (the invoice
//               leaves those out; no credit note is made for them, so nothing counts twice)
//   received  = receipt money that belongs to this order
//                 = what receipts paid on this order's invoices (from any receipt, so an
//                   advance applied at invoice issue is counted once, on the invoice)
//                 + what is still unapplied on receipts taken against this order
//               less cash paid back on its credit notes (refunds).
//               A voided receipt counts nothing; a refunded advance leaves nothing unapplied.
//   credits   = credit notes for goods returned on this order, plus credit from elsewhere
//               applied to its invoices, less its own credit used on other orders
//   balance   = bill - credits - received (never below zero; the rest is "extra paid")
//
// A credit order normally carries no money here (credit-tracking.ts): `tracked` is false and nothing is due on it.

const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
const rupees = (value: number) => value / 100;

export const ADVANCE_KEY_PREFIX = 'sales-order-advance:';

export type OrderMoney = {
  salesOrderId: string;
  paymentMode: string;
  cancelled: boolean;
  /** False for a credit order that is only a tag and a dispatch job: balance is 0 and says nothing about what is owed. */
  tracked: boolean;
  /** The order total as stored (after reductions and cancelled lines, with GST and charges). */
  orderTotal: number;
  /** Freight, loading and unloading inside orderTotal. */
  chargesTotal: number;
  /** Goods returned before they were invoiced and not sent again: not billed, so not owed. */
  returnedBeforeInvoice: number;
  /** What the customer owes for: order total less goods returned before invoicing. */
  bill: number;
  /** Advance taken when the order was made (still counted, before any refund). */
  advance: number;
  /** Money received for this order, net of refunds paid back. */
  received: number;
  refunded: number;
  credits: number;
  balance: number;
  /** Received more than the bill: the extra sits on the customer's account. */
  extraPaid: number;
  hasInvoices: boolean;
  lastPaymentAt: Date | null;
  /** Order-level payment word for a cash order. */
  status: 'paid' | 'part_paid' | 'not_paid' | 'cancelled' | 'credit';
};

export async function loadOrderMoney(db: any, orderIds: string[]): Promise<Map<string, OrderMoney>> {
  const result = new Map<string, OrderMoney>();
  const ids = Array.from(new Set(orderIds.filter(Boolean)));
  if (!ids.length) return result;
  const [orders, invoices, payments, creditNotes]: any[] = await Promise.all([
    db.salesOrder.findMany({ where: { id: { in: ids } }, select: { id: true, totalAmount: true, chargesTotal: true, status: true, paymentMode: true } }),
    db.salesInvoice.findMany({ where: { salesOrderId: { in: ids }, status: { not: 'void' } }, select: { id: true, salesOrderId: true } }),
    db.customerPayment.findMany({ where: { salesOrderId: { in: ids }, status: 'posted' }, select: { id: true, salesOrderId: true, amount: true, unappliedAmount: true, idempotencyKey: true, receivedAt: true } }),
    db.creditNote.findMany({ where: { salesOrderId: { in: ids }, status: 'issued' }, select: { id: true, salesOrderId: true, amount: true, refundMode: true } }),
  ]);
  const invoiceOrder = new Map<string, string>((invoices as any[]).map((row) => [row.id, row.salesOrderId]));
  const creditOrder = new Map<string, string>((creditNotes as any[]).map((row) => [row.id, row.salesOrderId]));
  const invoiceIds = [...invoiceOrder.keys()];
  const creditIds = [...creditOrder.keys()];
  const [paymentAllocations, creditAllocations]: any[] = await Promise.all([
    invoiceIds.length
      ? db.customerAllocation.findMany({ where: { salesInvoiceId: { in: invoiceIds }, sourceType: 'CustomerPayment', status: 'posted' }, select: { sourceId: true, salesInvoiceId: true, amount: true } })
      : [],
    invoiceIds.length || creditIds.length
      ? db.customerAllocation.findMany({
        where: { sourceType: 'CreditNote', status: 'posted', OR: [...(invoiceIds.length ? [{ salesInvoiceId: { in: invoiceIds } }] : []), ...(creditIds.length ? [{ sourceId: { in: creditIds } }] : [])] },
        select: { sourceId: true, salesInvoiceId: true, amount: true },
      })
      : [],
  ]);
  const returnedBefore = await loadReturnedBeforeInvoice(db, ids);
  // Receipts from the customer's account (or another order) that paid this order's invoices: when they came in.
  const outsidePaymentIds = Array.from(new Set((paymentAllocations as any[]).map((row) => row.sourceId))) as string[];
  const outsidePayments: any[] = outsidePaymentIds.length
    ? await db.customerPayment.findMany({ where: { id: { in: outsidePaymentIds } }, select: { id: true, receivedAt: true } })
    : [];
  const receivedAtById = new Map<string, Date>(outsidePayments.map((row) => [row.id, row.receivedAt]));

  type Sums = { received: number; refunded: number; credits: number; advance: number; invoices: number; last: Date | null };
  const sums = new Map<string, Sums>();
  const at = (id: string) => { if (!sums.has(id)) sums.set(id, { received: 0, refunded: 0, credits: 0, advance: 0, invoices: 0, last: null }); return sums.get(id)!; };
  const touch = (row: Sums, when: Date | null | undefined) => { if (when && (!row.last || new Date(when) > row.last)) row.last = new Date(when); };

  for (const invoice of invoices as any[]) at(invoice.salesOrderId).invoices += 1;
  for (const row of paymentAllocations as any[]) {
    const orderId = invoiceOrder.get(row.salesInvoiceId);
    if (!orderId) continue;
    const sum = at(orderId);
    sum.received += paise(row.amount);
    touch(sum, receivedAtById.get(row.sourceId));
  }
  for (const payment of payments as any[]) {
    const sum = at(payment.salesOrderId);
    sum.received += paise(payment.unappliedAmount);
    if (String(payment.idempotencyKey || '') === `${ADVANCE_KEY_PREFIX}${payment.salesOrderId}`) sum.advance += paise(payment.amount);
    touch(sum, payment.receivedAt);
  }
  for (const note of creditNotes as any[]) {
    const sum = at(note.salesOrderId);
    sum.credits += paise(note.amount);
    if (String(note.refundMode || '').toLowerCase() === 'refund') sum.refunded += paise(note.amount);
  }
  for (const row of creditAllocations as any[]) {
    const fromOrder = creditOrder.get(row.sourceId) || null;
    const toOrder = invoiceOrder.get(row.salesInvoiceId) || null;
    if (fromOrder === toOrder) continue; // a credit note used on its own order is already in its credits
    if (toOrder) at(toOrder).credits += paise(row.amount); // credit from elsewhere paid this order
    if (fromOrder) at(fromOrder).credits -= paise(row.amount); // this order's credit was used elsewhere
  }

  const withMoney = new Set([...(invoices as any[]), ...(payments as any[]), ...(creditNotes as any[])].map((row) => row.salesOrderId));
  // Read only for credit orders with nothing on them, so lists of cash orders cost nothing more.
  const bare = (orders as any[]).filter((order) => order.paymentMode !== 'cash' && !withMoney.has(order.id)).map((order) => order.id);
  const onlyTag = bare.length ? await creditOrdersWithoutMoney(db, { id: { in: bare } }) : new Map();

  for (const order of orders as any[]) {
    const sum = at(order.id);
    const tracked = !onlyTag.has(order.id);
    const cancelled = order.status === 'cancelled';
    const orderTotal = paise(order.totalAmount);
    // Goods that came back are not owed; the freight that took them there still is.
    const charges = Math.min(orderTotal, paise(order.chargesTotal));
    const returned = Math.min(orderTotal - charges, returnedBefore.get(order.id) || 0);
    const bill = orderTotal - returned;
    const received = sum.received - sum.refunded;
    const open = bill - sum.credits - received;
    const balance = cancelled || !tracked ? 0 : Math.max(0, open);
    const extraPaid = cancelled || !tracked ? 0 : Math.max(0, -open);
    const status: OrderMoney['status'] = cancelled ? 'cancelled' : !tracked ? 'credit' : balance <= 0 ? 'paid' : received > 0 || sum.credits > 0 ? 'part_paid' : 'not_paid';
    result.set(order.id, {
      salesOrderId: order.id, paymentMode: order.paymentMode, cancelled, tracked,
      orderTotal: rupees(orderTotal), chargesTotal: rupees(charges), returnedBeforeInvoice: rupees(returned), bill: rupees(bill), advance: rupees(sum.advance), received: rupees(received), refunded: rupees(sum.refunded), credits: rupees(sum.credits),
      balance: rupees(balance), extraPaid: rupees(extraPaid), hasInvoices: sum.invoices > 0, lastPaymentAt: sum.last, status,
    });
  }
  return result;
}

/**
 * Orders that may still owe money; the rest need not be read. A paid cash order is left out, one with goods
 * returned is read again. A credit order is always read: its stored status follows its invoices only, so it says
 * "paid" while goods that are not billed yet are still to pay.
 */
export const MAY_STILL_OWE = [{ paymentMode: { not: 'cash' } }, { paymentStatus: { not: 'paid' } }, { lineItems: { some: { returnedQuantity: { gt: 0 } } } }];

/**
 * What is still to pay over every order of `where`, by the same reading as each row, and the value of credit
 * orders that carry no money (known from the order alone, so their money is not read). Cancelled orders owe nothing.
 */
export async function openBalanceOf(db: any, where: Record<string, any>, batch = 1000): Promise<{ balance: number; creditOnly: number }> {
  const live = { AND: [where, { status: { not: 'cancelled' } }] };
  const [orders, onlyTag]: [Array<{ id: string }>, Map<string, { total: number }>] = await Promise.all([
    db.salesOrder.findMany({ where: { AND: [live, { OR: MAY_STILL_OWE }] }, select: { id: true } }),
    creditOrdersWithoutMoney(db, live),
  ]);
  const ids = orders.map((order) => order.id).filter((id) => !onlyTag.has(id));
  let balance = 0;
  for (let start = 0; start < ids.length; start += batch) {
    for (const row of (await loadOrderMoney(db, ids.slice(start, start + batch))).values()) balance += paise(row.balance);
  }
  return { balance: rupees(balance), creditOnly: rupees([...onlyTag.values()].reduce((sum, row) => sum + paise(row.total), 0)) };
}

/**
 * paymentStatus stored on a cash order, from its money reading: paid when nothing is due,
 * advance / partial when part is in (before / after an invoice), pending_cash /
 * awaiting_payment when nothing is in yet.
 */
export function cashPaymentStatus(money: OrderMoney): string {
  if (money.balance <= 0 && (money.bill > 0 || money.received > 0)) return 'paid';
  if (money.received > 0 || money.credits > 0) return money.hasInvoices ? 'partial' : 'advance';
  return money.hasInvoices ? 'awaiting_payment' : 'pending_cash';
}

/**
 * The payment status to store on an order. A live cash order follows its money reading. A credit
 * order follows its invoices (`fromInvoices`), which never carry the charges: with those still to
 * pay it is not "paid" yet.
 */
export async function storedPaymentStatusTx(tx: any, salesOrderId: string, order: { paymentMode: string; status: string; chargesTotal?: unknown }, fromInvoices: string) {
  if (order.status === 'cancelled') return fromInvoices;
  if (order.paymentMode !== 'cash' && !(fromInvoices === 'paid' && Number(order.chargesTotal || 0) > 0)) return fromInvoices;
  const money = (await loadOrderMoney(tx, [salesOrderId])).get(salesOrderId);
  if (!money) return fromInvoices;
  return order.paymentMode === 'cash' ? cashPaymentStatus(money) : money.balance > 0 ? 'partial' : 'paid';
}

/**
 * Value (paise) per order of goods returned before they were invoiced and not sent again.
 * A return before invoicing carries no credit note (returns refuse one), and the invoice
 * leaves the returned quantity out, so the customer does not owe for it.
 * Today no flow sends a customer-returned unit again (nothing re-reserves it), but if one ever
 * does, that unit is billed again and must not also be taken off. So "sent again" is read from
 * the challan lines themselves (the order line's sent count stops at the ordered quantity):
 * whatever went out to the customer beyond the ordered quantity is a re-send, taken off the
 * pre-invoice returns first. Lines that came back on a failed delivery ('returned') never
 * reached the customer and do not count as sent.
 */
export async function loadReturnedBeforeInvoice(db: any, orderIds: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (!orderIds.length) return result;
  for (const row of await returnsBeforeInvoice(db, orderIds)) result.set(row.orderId, (result.get(row.orderId) || 0) + row.value);
  return result;
}

/** The same returns for every order that is not cancelled, each with its customer and the day it came back. */
export async function listReturnedBeforeInvoice(db: any, leaveOut: { has(id: string): boolean } = new Set<string>()): Promise<Array<{ customerId: string; at: Date; value: number }>> {
  const rows = (await returnsBeforeInvoice(db, null)).filter((row) => !leaveOut.has(row.orderId));
  const ids = Array.from(new Set(rows.map((row) => row.orderId)));
  const orders: any[] = ids.length ? await db.salesOrder.findMany({ where: { id: { in: ids }, status: { not: 'cancelled' } }, select: { id: true, customerId: true } }) : [];
  const customerOf = new Map(orders.map((row) => [row.id, row.customerId]));
  return rows.filter((row) => customerOf.has(row.orderId)).map((row) => ({ customerId: customerOf.get(row.orderId)!, at: row.at, value: row.value }));
}

/** Goods returned before billing, per return, for some orders or for all of them. */
export async function returnsBeforeInvoice(db: any, orderIds: string[] | null): Promise<Array<{ orderId: string; at: Date; value: number }>> {
  const result: Array<{ orderId: string; at: Date; value: number }> = [];
  const rows: any[] = await db.returnLine.findMany({
    where: { status: 'received', dispatchLine: { is: { salesOrderId: orderIds ? { in: orderIds } : { not: null } } } },
    select: { quantity: true, grossLineTotal: true, metadata: true, returnOrderId: true, dispatchLine: { select: { salesOrderId: true, salesOrderLineId: true } } },
    orderBy: { id: 'asc' },
  });
  const before = rows.filter((row) => !(row.metadata as any)?.sourceInvoiceLineId && row.dispatchLine?.salesOrderId);
  if (!before.length) return result;
  const returnOrders: any[] = await db.returnOrder.findMany({ where: { id: { in: Array.from(new Set(before.map((row) => row.returnOrderId))) } }, select: { id: true, receivedAt: true, createdAt: true } });
  const cameBackAt = new Map<string, Date>(returnOrders.map((row) => [row.id, new Date(row.receivedAt || row.createdAt)]));
  const lineIds = Array.from(new Set(before.map((row) => row.dispatchLine.salesOrderLineId).filter(Boolean))) as string[];
  const [lines, sentRows]: any[] = await Promise.all([
    lineIds.length ? db.salesOrderLine.findMany({ where: { id: { in: lineIds } }, select: { id: true, productId: true, orderedQuantity: true } }) : [],
    lineIds.length ? db.dispatchLine.groupBy({ by: ['salesOrderLineId'], where: { salesOrderLineId: { in: lineIds }, status: { in: ['dispatched', 'delivered', 'failed_delivery'] } }, _sum: { dispatchedQuantity: true } }) : [],
  ]);
  const productIds = Array.from(new Set((lines as any[]).map((row) => row.productId).filter(Boolean))) as string[];
  const products: any[] = productIds.length ? await db.product.findMany({ where: { id: { in: productIds } }, select: { id: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true } }) : [];
  const factorBy = new Map(products.map((row) => [row.id, stockFactor(row)]));
  const lineById = new Map((lines as any[]).map((row) => [row.id, row]));
  const sentBy = new Map((sentRows as any[]).map((row) => [row.salesOrderLineId, Number(row._sum?.dispatchedQuantity || 0)]));
  // Per order line: returned value and quantity (base units, like the challan lines).
  const byLine = new Map<string, { orderId: string; value: number; quantity: number; lineId: string | null; parts: Array<{ at: Date; value: number }> }>();
  for (const row of before) {
    const key = row.dispatchLine.salesOrderLineId || `order:${row.dispatchLine.salesOrderId}`;
    const entry = byLine.get(key) || { orderId: row.dispatchLine.salesOrderId, value: 0, quantity: 0, lineId: row.dispatchLine.salesOrderLineId || null, parts: [] as Array<{ at: Date; value: number }> };
    entry.parts.push({ at: cameBackAt.get(row.returnOrderId) || new Date(), value: paise(row.grossLineTotal) });
    entry.value += paise(row.grossLineTotal);
    entry.quantity += Number(row.quantity || 0);
    byLine.set(key, entry);
  }
  for (const entry of byLine.values()) {
    let share = 1;
    const line = entry.lineId ? lineById.get(entry.lineId) : null;
    if (line && entry.quantity > 0) {
      const orderedBase = Number(line.orderedQuantity || 0) * (line.productId ? factorBy.get(line.productId) || 1 : 1);
      const resent = Math.max(0, (sentBy.get(line.id) || 0) - orderedBase);
      share = Math.max(0, entry.quantity - resent) / entry.quantity;
    }
    // Split the counted value over the returns it came from; the last one takes the rounding.
    let left = Math.round(entry.value * share);
    entry.parts.forEach((part, index) => {
      const value = index === entry.parts.length - 1 ? left : Math.min(left, Math.round(part.value * share));
      left -= value;
      if (value) result.push({ orderId: entry.orderId, at: part.at, value });
    });
  }
  return result;
}

/**
 * Makes every live cash order's stored paymentStatus match its money reading. Idempotent and
 * safe to run any time (startup, or by hand). Orders are read in batches; each one that looks
 * wrong is read again and written inside its own short serializable transaction (the same
 * isolation money writes use), so a payment saved in between is never overwritten.
 */
export async function resyncCashPaymentStatuses(db: any, opts: { batch?: number } = {}) {
  const batch = Math.max(50, Math.min(1000, Number(opts.batch || 500)));
  let cursor: string | null = null;
  let checked = 0; let changed = 0;
  const fixed: Array<{ orderNumber: string; from: string; to: string }> = [];
  for (;;) {
    const orders: any[] = await db.salesOrder.findMany({
      where: { paymentMode: 'cash', status: { not: 'cancelled' } },
      select: { id: true, orderNumber: true, paymentStatus: true },
      orderBy: { id: 'asc' }, take: batch, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (!orders.length) break;
    const money = await loadOrderMoney(db, orders.map((row) => row.id));
    for (const order of orders) {
      const reading = money.get(order.id);
      if (!reading) continue;
      checked += 1;
      if (cashPaymentStatus(reading) === order.paymentStatus) continue;
      const result: { from: string; to: string } | null = await withSerializableRetry(() => db.$transaction(async (tx: any) => {
        const fresh = await tx.salesOrder.findUnique({ where: { id: order.id }, select: { paymentStatus: true, paymentMode: true, status: true } });
        if (!fresh || fresh.paymentMode !== 'cash' || fresh.status === 'cancelled') return null;
        const now = (await loadOrderMoney(tx, [order.id])).get(order.id);
        const next = now ? cashPaymentStatus(now) : fresh.paymentStatus;
        if (next === fresh.paymentStatus) return null;
        await tx.salesOrder.update({ where: { id: order.id }, data: { paymentStatus: next, updatedAt: new Date() } });
        return { from: fresh.paymentStatus as string, to: next };
      }, { isolationLevel: 'Serializable', timeout: 15000 }));
      if (result) { changed += 1; fixed.push({ orderNumber: order.orderNumber, ...result }); }
    }
    cursor = orders[orders.length - 1].id;
    if (orders.length < batch) break;
  }
  return { checked, changed, fixed };
}
