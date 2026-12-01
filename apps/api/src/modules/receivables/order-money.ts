// One reading of "where does this order stand for money", used by the order page, the
// order book, the dispatch screens and the cash collections desk. Worked out in paise,
// for many orders at once with a fixed number of queries, straight from the receipts,
// allocations and credit notes (never from a stored total that could be stale):
//
//   bill      = the order's total now (after reductions and cancelled lines, with GST)
//   received  = receipt money that belongs to this order
//                 = what receipts paid on this order's invoices (from any receipt, so an
//                   advance applied at invoice issue is counted once, on the invoice)
//                 + what is still unapplied on receipts taken against this order
//               less cash paid back on its credit notes (refunds).
//               A voided receipt counts nothing; a refunded advance leaves nothing unapplied.
//   credits   = credit notes for goods returned on this order, plus credit from elsewhere
//               applied to its invoices, less its own credit used on other orders
//   balance   = bill - credits - received (never below zero; the rest is "extra paid")

const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
const rupees = (value: number) => value / 100;

export const ADVANCE_KEY_PREFIX = 'sales-order-advance:';

export type OrderMoney = {
  salesOrderId: string;
  paymentMode: string;
  cancelled: boolean;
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
  status: 'paid' | 'part_paid' | 'not_paid' | 'cancelled';
};

export async function loadOrderMoney(db: any, orderIds: string[]): Promise<Map<string, OrderMoney>> {
  const result = new Map<string, OrderMoney>();
  const ids = Array.from(new Set(orderIds.filter(Boolean)));
  if (!ids.length) return result;
  const [orders, invoices, payments, creditNotes]: any[] = await Promise.all([
    db.salesOrder.findMany({ where: { id: { in: ids } }, select: { id: true, totalAmount: true, status: true, paymentMode: true } }),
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

  for (const order of orders as any[]) {
    const sum = at(order.id);
    const cancelled = order.status === 'cancelled';
    const bill = paise(order.totalAmount);
    const received = sum.received - sum.refunded;
    const open = bill - sum.credits - received;
    const balance = cancelled ? 0 : Math.max(0, open);
    const extraPaid = cancelled ? 0 : Math.max(0, -open);
    const status: OrderMoney['status'] = cancelled ? 'cancelled' : balance <= 0 ? 'paid' : received > 0 || sum.credits > 0 ? 'part_paid' : 'not_paid';
    result.set(order.id, {
      salesOrderId: order.id, paymentMode: order.paymentMode, cancelled,
      bill: rupees(bill), advance: rupees(sum.advance), received: rupees(received), refunded: rupees(sum.refunded), credits: rupees(sum.credits),
      balance: rupees(balance), extraPaid: rupees(extraPaid), hasInvoices: sum.invoices > 0, lastPaymentAt: sum.last, status,
    });
  }
  return result;
}

/**
 * paymentStatus stored on a cash order, from its money reading: paid when nothing is due,
 * advance / partial when part is in (before / after an invoice), pending_cash /
 * awaiting_payment when nothing is in yet.
 */
export function cashPaymentStatus(money: OrderMoney): string {
  if (money.balance <= 0 && money.bill > 0) return 'paid';
  if (money.received > 0 || money.credits > 0) return money.hasInvoices ? 'partial' : 'advance';
  return money.hasInvoices ? 'awaiting_payment' : 'pending_cash';
}
