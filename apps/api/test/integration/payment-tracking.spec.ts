import { Harness, Session, World, stamp } from '../harness';
import { assertLedger, dashboardKpis, delivered, invoiceRow, isRefused, paise } from '../money-support';
import { orderLines } from '../stock-helpers';

/**
 * Payment tracking without billing:
 *  - money due = goods that have left and are not paid for, billed or not
 *  - extra money after an order is reduced can be paid back or used on another order, once
 *  - each customer's month adds up, and the current closing equals the open orders
 * assertLedger runs after every money step.
 */
describe('money: dues on goods sent, extra payments, customer months', () => {
  let h: Harness; let admin: Session; let manager: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); manager = await h.as('sales_manager'); });
  afterAll(async () => { await h.close(); });

  const account = async (id: string) => (await admin.gql(`query($id: ID!) { customerAccount(customerId: $id) }`, { id })).customerAccount;
  const orderMoney = async (id: string) => (await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id })).orderMoney;
  const total = async (id: string) => Number((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id } })).totalAmount);
  const refund = (s: Session, id: string, mode = 'cash') => s.gqlRaw(`mutation($id: ID!, $mode: String) { refundOrderAdvance(paymentId: $id, reason: "Order was reduced", refundMode: $mode) }`, { id, mode });
  const toOrder = (s: Session, id: string, order: string) => s.gqlRaw(`mutation($id: ID!, $order: ID!) { moveReceiptToOrder(paymentId: $id, salesOrderId: $order, reason: "Use on the next order") }`, { id, order });
  const reduce = async (orderId: string, to: number) => admin.gql(`mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`, { input: { salesOrderLineId: (await orderLines(h, orderId))[0].id, newQuantity: to, reason: 'Customer needs fewer', idempotencyKey: stamp() } });
  const months = async (search: string, month?: string) => (await admin.gql(`query($month: String, $search: String) { customerMonths(month: $month, search: $search, take: 5000) }`, { month, search })).customerMonths;
  const ledgerOf = async (id: string) => (await assertLedger(h, admin, id)).ledger;

  /** The current closing must equal the open orders less extra, unused and cancelled-order money. */
  async function assertMonth(w: World) {
    const orders = await h.prisma.salesOrder.findMany({ where: { customerId: w.customer.id, status: { not: 'cancelled' } } });
    let expected = 0;
    for (const order of orders) { const m = await orderMoney(order.id); expected += paise(m.balance) - paise(m.extraPaid); }
    const loose = await h.prisma.customerPayment.findMany({ where: { customerId: w.customer.id, status: 'posted' } });
    const live = new Set(orders.map((row) => row.id));
    for (const row of loose) if (!row.salesOrderId || !live.has(row.salesOrderId)) expected -= paise(row.unappliedAmount);
    const view = await months(w.customer.name);
    const row = view.rows.find((r: any) => r.customerId === w.customer.id);
    expect(paise(row?.closing)).toBe(expected);
    expect(paise(row.sentDue)).toBeLessThanOrEqual(Math.max(0, expected)); // never more than the closing balance
    expect(paise(row.closing)).toBe(paise(row.opening) + paise(row.ordered) - paise(row.received) - paise(row.returned));
    return row;
  }

  it('goods sent and not paid for are due at once, with no invoice, for cash and credit orders', async () => {
    const w = await h.world(admin, { stock: 20 });
    const before = paise((await dashboardKpis(admin)).sentDue);
    const waiting = await w.directOrder({ qty: 1, paymentMode: 'credit' }); // nothing sent: not due yet
    expect((await account(w.customer.id)).summary.sentDue).toBe(0);
    const credit = await delivered(w, { qty: 2 });
    const cash = await w.directOrder({ qty: 3, paymentMode: 'cash' }); await w.ship(cash.id);
    const owed = paise(await total(credit.order.id)) + paise(await total(cash.id));
    let view = await account(w.customer.id);
    expect(paise(view.summary.sentDue)).toBe(owed);
    expect(view.sentDueOrders.map((r: any) => r.salesOrderId).sort()).toEqual([credit.order.id, cash.id].sort());
    expect(view.sentDueOrders.map((r: any) => r.salesOrderId)).not.toContain(waiting.id);
    expect(paise((await dashboardKpis(admin)).sentDue) - before).toBe(owed);
    const page = (await admin.gql(`query($s: String) { receivablesDashboard(search: $s) }`, { s: w.customer.name })).receivablesDashboard;
    expect(paise(page.accounts.find((r: any) => r.customerId === w.customer.id).sentDue)).toBe(owed); // listed before any receipt or invoice

    await w.receipt({ amount: 500, salesOrderId: credit.order.id });
    expect(paise((await account(w.customer.id)).summary.sentDue)).toBe(owed - 50000);
    await w.receipt({ amount: 300 }); // on account, no order
    view = await account(w.customer.id);
    expect(paise(view.summary.sentDue)).toBe(owed - 80000);
    // Billing the goods does not count them twice.
    await w.invoice(credit.order.id, credit.challan.id);
    expect(paise((await account(w.customer.id)).summary.sentDue)).toBe(owed - 80000);
    await ledgerOf(w.customer.id);
    await assertMonth(w);
  });

  it('a part sent order is due only for what has left', async () => {
    const w = await h.world(admin, { stock: 4 });
    const o = await w.directOrder({ qty: 10, paymentMode: 'credit' });
    await w.ship(o.id);
    const all = paise(await total(o.id));
    expect(paise((await account(w.customer.id)).summary.sentDue)).toBe(Math.round(all * 0.4));
    await w.receipt({ amount: (all * 0.3) / 100, salesOrderId: o.id });
    expect(paise((await account(w.customer.id)).summary.sentDue)).toBe(Math.round(all * 0.1));
    await w.receipt({ amount: (all * 0.3) / 100, salesOrderId: o.id });
    expect((await account(w.customer.id)).summary.sentDue).toBe(0);
  });

  it('extra money after a reduction: paid back once, owner only, and the order stays paid', async () => {
    const w = await h.world(admin, { stock: 10 });
    const o = await w.directOrder({ qty: 5, paymentMode: 'cash' });
    const paid = await total(o.id);
    const p = await w.receipt({ amount: paid, salesOrderId: o.id });
    expect((await refund(admin, p.id)).errors?.[0]?.message).toMatch(/live order.*needs this money/);
    await reduce(o.id, 3);
    const extra = paise(paid) - paise(await total(o.id));
    const offered = (await account(w.customer.id)).spareReceipts;
    expect(offered.map((r: any) => [r.paymentId, r.kind, paise(r.spare)])).toEqual([[p.id, 'extra', extra]]);
    expect(isRefused((await refund(manager, p.id)).errors)).toBe(true);
    const both = await Promise.all([refund(admin, p.id, 'upi'), refund(admin, p.id, 'upi')]);
    both.forEach((r) => expect(r.errors).toBeUndefined());
    const outs = await h.prisma.customerLedgerEntry.findMany({ where: { sourceType: 'AdvanceRefund', sourceId: p.id } });
    expect(outs.map((r) => paise(r.debit))).toEqual([extra]);
    const money = await orderMoney(o.id);
    expect([money.balance, money.extraPaid, money.paymentStatus]).toEqual([0, 0, 'paid']);
    expect(paise(money.ledgerBalance)).toBe(0);
    await ledgerOf(w.customer.id);
    // Reduced again: the second extra is a second pay-back, recorded on its own.
    await reduce(o.id, 2);
    expect((await refund(admin, p.id)).errors).toBeUndefined();
    const all = await h.prisma.customerLedgerEntry.findMany({ where: { sourceType: 'AdvanceRefund', sourceId: p.id } });
    expect(all).toHaveLength(2);
    expect(all.reduce((sum, r) => sum + paise(r.debit), 0)).toBe(paise(paid) - paise(await total(o.id)));
    const after = await orderMoney(o.id);
    expect(after.ledger.filter((r: any) => r.kind === 'refund')).toHaveLength(2);
    expect(paise(after.ledgerBalance)).toBe(0);
    expect((await admin.gqlRaw(`mutation($id: ID!) { voidCustomerPayment(id: $id, reason: "Wrong") }`, { id: p.id })).errors?.[0]?.message).toMatch(/already refunded/);
    await ledgerOf(w.customer.id);
    await assertMonth(w);
  });

  it('refunded money does not come back to life when an invoice is voided', async () => {
    const w = await h.world(admin, { stock: 10 });
    const o = await w.directOrder({ qty: 5, paymentMode: 'cash' });
    const p = await w.receipt({ amount: await total(o.id), salesOrderId: o.id });
    await reduce(o.id, 3);
    expect((await refund(admin, p.id)).errors).toBeUndefined();
    const { challan } = await w.ship(o.id); await w.deliver(challan.id);
    const inv = await w.invoice(o.id, challan.id);
    expect(paise((await invoiceRow(w, inv.id)).openAmount)).toBe(0);
    await admin.gql(`mutation($id: ID!) { voidSalesInvoice(id: $id, reason: "Wrong invoice") }`, { id: inv.id });
    expect(paise((await h.prisma.customerPayment.findUniqueOrThrow({ where: { id: p.id } })).unappliedAmount)).toBe(paise(await total(o.id)));
    expect((await orderMoney(o.id)).extraPaid).toBe(0);
    await ledgerOf(w.customer.id);
  });

  it('extra money moves to another order as its own receipt; the day\'s collection does not change', async () => {
    const w = await h.world(admin, { stock: 30 });
    const a = await w.directOrder({ qty: 5, paymentMode: 'cash' });
    const b = await w.directOrder({ qty: 4, paymentMode: 'cash' });
    const paid = await total(a.id);
    const p = await w.receipt({ amount: paid, salesOrderId: a.id });
    expect((await toOrder(manager, p.id, b.id)).errors?.[0]?.message).toMatch(/needs this money/);
    await reduce(a.id, 3);
    const extra = paise(paid) - paise(await total(a.id));
    const before = await dashboardKpis(admin);
    const ledger = await ledgerOf(w.customer.id);
    const moved = await toOrder(manager, p.id, b.id);
    expect(moved.errors).toBeUndefined();
    const part = moved.data.moveReceiptToOrder;
    expect([part.salesOrderId, paise(part.amount)]).toEqual([b.id, extra]);
    const [first, second] = [await orderMoney(a.id), await orderMoney(b.id)];
    expect([first.balance, first.extraPaid, first.paymentStatus]).toEqual([0, 0, 'paid']);
    expect(paise(second.received)).toBe(extra);
    expect(second.paymentStatus).toBe('advance');
    const after = await dashboardKpis(admin);
    expect(after.currentMonthReceipts).toBe(before.currentMonthReceipts);
    expect(after.currentMonthCollections).toBe(before.currentMonthCollections);
    expect(await ledgerOf(w.customer.id)).toBe(ledger);
    expect((await toOrder(manager, p.id, b.id)).data.moveReceiptToOrder.id).toBe(part.id); // a double click moves nothing more
    expect(await h.prisma.customerPayment.count({ where: { salesOrderId: b.id } })).toBe(1);
    // Voiding: the moved part first, then the receipt it came from.
    const voidIt = (id: string) => admin.gqlRaw(`mutation($id: ID!) { voidCustomerPayment(id: $id, reason: "Cheque bounced") }`, { id });
    expect((await voidIt(p.id)).errors?.[0]?.message).toMatch(new RegExp(`Cancel ${part.receiptNumber} first`));
    expect((await voidIt(part.id)).errors).toBeUndefined();
    // Voiding the part undoes the move: the money is extra on the first order again.
    expect(paise((await h.prisma.customerPayment.findUniqueOrThrow({ where: { id: p.id } })).amount)).toBe(paise(paid));
    expect([paise((await orderMoney(a.id)).extraPaid), (await orderMoney(b.id)).received]).toEqual([extra, 0]);
    expect((await dashboardKpis(admin)).currentMonthReceipts).toBe(before.currentMonthReceipts);
    expect(await ledgerOf(w.customer.id)).toBe(ledger);
    expect((await voidIt(p.id)).errors).toBeUndefined();
    expect(await ledgerOf(w.customer.id)).toBe(0);
    await assertMonth(w);
  });

  it('money on account or on a cancelled order can pay another order, never above what it owes', async () => {
    const w = await h.world(admin, { stock: 30 });
    const target = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    const due = await total(target.id);
    const { challan } = await w.ship(target.id); await w.deliver(challan.id);
    const inv = await w.invoice(target.id, challan.id);
    const gone = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    const adv = await w.receipt({ amount: 200, salesOrderId: gone.id });
    await w.cancelOrder(gone.id, 'Customer changed mind');
    expect((await toOrder(manager, adv.id, target.id)).errors).toBeUndefined();
    const row = await h.prisma.customerPayment.findUniqueOrThrow({ where: { id: adv.id } });
    expect([row.salesOrderId, Number(row.unappliedAmount)]).toEqual([target.id, 0]); // whole receipt moved, and paid the invoice
    expect(paise((await invoiceRow(w, inv.id)).openAmount)).toBe(paise(due) - 20000);
    await ledgerOf(w.customer.id);

    const next = await w.directOrder({ qty: 1, paymentMode: 'cash' });
    const nextDue = await total(next.id);
    const onAccount = await admin.gql(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, paymentMode: 'upi', reference: 'HT-REF', amount: nextDue + 700, autoAllocate: false, idempotencyKey: stamp() } });
    expect((await toOrder(manager, onAccount.recordCustomerPayment.id, next.id)).errors).toBeUndefined();
    expect((await orderMoney(next.id)).balance).toBe(0);
    expect(paise((await h.prisma.customerPayment.findUniqueOrThrow({ where: { id: onAccount.recordCustomerPayment.id } })).unappliedAmount)).toBe(70000);
    const other = await h.world(admin, { stock: 1 });
    const foreign = await other.directOrder({ qty: 1, paymentMode: 'cash' });
    expect((await toOrder(manager, onAccount.recordCustomerPayment.id, foreign.id)).errors?.[0]?.message).toMatch(/same customer/);
    expect(isRefused((await toOrder(await h.as('sales'), onAccount.recordCustomerPayment.id, next.id)).errors)).toBe(true);
    await ledgerOf(w.customer.id);
    await assertMonth(w);
  });

  it('two receipts: the amount shown is the amount recorded, and a changed amount is refused', async () => {
    const w = await h.world(admin, { stock: 10 });
    const o = await w.directOrder({ qty: 5, paymentMode: 'cash' });
    const half = await total(o.id) / 2;
    const first = await w.receipt({ amount: half, salesOrderId: o.id });
    const second = await w.receipt({ amount: half, salesOrderId: o.id });
    await reduce(o.id, 2); // 60% of the order is extra: all of the newer receipt and 10% from the older
    const shown = new Map<string, number>((await account(w.customer.id)).spareReceipts.map((r: any) => [r.paymentId, r.spare]));
    expect([paise(shown.get(first.id)), paise(shown.get(second.id))]).toEqual([paise(half * 0.2), paise(half)]);
    const pay = (id: string, amount: number) => admin.gqlRaw(`mutation($id: ID!, $a: Float) { refundOrderAdvance(paymentId: $id, reason: "Order was reduced", shownAmount: $a) }`, { id, a: amount });
    expect((await pay(first.id, half)).errors?.[0]?.message).toMatch(/The amount is now/);
    expect((await pay(first.id, shown.get(first.id)!)).errors).toBeUndefined();
    const out = await h.prisma.customerLedgerEntry.findMany({ where: { sourceType: 'AdvanceRefund', sourceId: first.id } });
    expect(out.map((r) => paise(r.debit))).toEqual([paise(half * 0.2)]);
    expect((await account(w.customer.id)).spareReceipts.map((r: any) => [r.paymentId, paise(r.spare)])).toEqual([[second.id, paise(half)]]);
    await ledgerOf(w.customer.id); await assertMonth(w);
  });

  it('after a refund: the reduce message, the cancel message and the cash board use the money really held', async () => {
    const w = await h.world(admin, { stock: 10 });
    const board = async () => paise((await admin.gql(`query { cashOrdersDue }`)).cashOrdersDue.totals.collectedThisMonth);
    const start = await board();
    const o = await w.directOrder({ qty: 5, paymentMode: 'cash' });
    const paid = await total(o.id);
    const p = await w.receipt({ amount: paid, salesOrderId: o.id });
    await reduce(o.id, 3);
    expect((await refund(admin, p.id)).errors).toBeUndefined();
    const again = (await reduce(o.id, 2)).reduceOrderLine;
    expect(paise(again.paidOver)).toBe(paise(paid) / 5);
    const cancelled = await w.cancelOrder(o.id, 'Customer changed mind');
    expect(paise(cancelled.advance.amount)).toBe(paise(paid) * 3 / 5);
    const net = await board() - start;
    expect((await admin.gqlRaw(`mutation($id: ID!) { moveAdvanceToAccount(paymentId: $id, reason: "Keep for next order") }`, { id: p.id })).errors).toBeUndefined();
    expect(net).toBe(paise(paid) * 3 / 5);
    expect((await admin.gqlRaw(`mutation($id: ID!) { moveAdvanceToAccount(paymentId: $id, reason: "Keep for next order") }`, { id: p.id })).errors).toBeUndefined(); // double click
    expect(await board() - start).toBe(0); // the kept part left the cash board with its order; nothing goes below zero
    const view = await account(w.customer.id);
    expect(paise(view.summary.spareMoney)).toBe(paise(paid) * 3 / 5);
    await ledgerOf(w.customer.id); await assertMonth(w);
  });

  it('money held for the customer comes off what they owe', async () => {
    const w = await h.world(admin, { stock: 10 });
    const gone = await w.directOrder({ qty: 1, paymentMode: 'cash' });
    await w.receipt({ amount: await total(gone.id), salesOrderId: gone.id });
    await w.cancelOrder(gone.id, 'Customer changed mind');
    const sent = await delivered(w, { qty: 2 });
    const view = await account(w.customer.id);
    expect(paise(view.summary.sentDue)).toBe(paise(await total(sent.order.id)) - paise(await total(gone.id)));
    expect(paise(view.sentDueOrders[0].due)).toBe(paise(await total(sent.order.id)));
    await assertMonth(w);
  });

  it('a quote cannot be cancelled over money that was moved onto its order', async () => {
    const w = await h.world(admin, { stock: 10 });
    const gone = await w.directOrder({ qty: 1, paymentMode: 'cash' });
    const adv = await w.receipt({ amount: 500, salesOrderId: gone.id });
    await w.cancelOrder(gone.id, 'Customer changed mind');
    await admin.gql(`mutation($id: ID!) { moveAdvanceToAccount(paymentId: $id, reason: "Keep for later") }`, { id: adv.id });
    const quote = await w.createQuote([w.line({ qty: 2 })]);
    await admin.gql(`mutation($id: ID!) { confirmQuote(id: $id) { id } }`, { id: quote.id }).catch(() => null);
    const order = await w.convertQuote(quote.id, { paymentMode: 'cash' });
    expect((await toOrder(manager, adv.id, order.id)).errors).toBeUndefined();
    const refused = await admin.gqlRaw(`mutation($id: ID!) { cancelQuote(id: $id, reason: "Customer left") { id } }`, { id: quote.id });
    expect(refused.errors?.[0]?.message).toMatch(/has a receipt/);
    expect((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: order.id } })).status).not.toBe('cancelled');
  });

  it('a customer\'s months join up across the month end in India time, with returns, refunds and cancelled orders', async () => {
    const w = await h.world(admin, { stock: 40 });
    const now = new Date(Date.now() + 330 * 60000);
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 330 * 60000);
    const last = new Date(start.getTime() - 1000); // 11:59:59 pm on the last day of last month
    const lastMonth = new Date(last.getTime() + 330 * 60000).toISOString().slice(0, 7);
    const old = await delivered(w, { qty: 4 });
    await h.prisma.salesOrder.update({ where: { id: old.order.id }, data: { createdAt: last } });
    const p = await w.receipt({ amount: 1000, salesOrderId: old.order.id });
    await h.prisma.customerPayment.update({ where: { id: p.id }, data: { receivedAt: last } });
    const oldTotal = paise(await total(old.order.id));
    // This month: one unit comes back before billing, a new order, a payment, and a cancelled order.
    await w.returnGoods({ challanId: old.challan.id, salesOrderId: old.order.id, qty: 1 });
    const fresh = await w.directOrder({ qty: 2, paymentMode: 'cash' });
    await w.receipt({ amount: 750, salesOrderId: fresh.id });
    const dropped = await w.directOrder({ qty: 1, paymentMode: 'cash' }); await w.cancelOrder(dropped.id, 'Not needed');

    const past = (await months(w.customer.name, lastMonth)).rows[0];
    expect([past.opening, paise(past.ordered), past.received, past.returned].map(Number)).toEqual([0, oldTotal, 1000, 0]);
    const row = await assertMonth(w);
    expect(paise(row.opening)).toBe(paise(past.closing));
    expect(row.orders).toBe(1);
    expect(paise(row.returned)).toBe(oldTotal / 4);
    expect(row.received).toBe(750);
    expect((await admin.gqlRaw(`query { customerMonths(month: "2999-01") }`)).errors?.[0]?.message).toMatch(/not started/);
    expect((await admin.gqlRaw(`query { customerMonths(month: "2026-13") }`)).errors?.[0]?.message).toMatch(/Choose a month/);
    expect(isRefused((await (await h.as('sales')).gqlRaw(`query { customerMonths }`)).errors)).toBe(true);
    const everyone = await months('');
    const sum = (key: string) => everyone.rows.reduce((t: number, r: any) => t + paise(r[key]), 0);
    for (const key of ['opening', 'ordered', 'received', 'returned', 'closing']) expect(paise(everyone.totals[key])).toBe(sum(key));
  });
});
