/**
 * Cash orders: one money reading per order (bill - received - credits = balance), payments from
 * the order, the "payment due" list, reminders and promises, and the Net 30 due date.
 */
import { Harness, Session, stamp } from '../harness';

describe('cash order money', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const money = (s: Session, id: string) => s.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id }).then((d) => d.orderMoney);
  const due = (s: Session, vars: Record<string, any> = {}) => s.gql(`query($stage: String, $search: String) { cashOrdersDue(stage: $stage, search: $search) }`, vars).then((d) => d.cashOrdersDue);
  const pay = (s: Session, salesOrderId: string, amount: number, extra: Record<string, any> = {}) => s.gqlRaw(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, {
    input: { salesOrderId, amount, paymentMode: 'cash', idempotencyKey: `HT-OP-${stamp()}`, ...extra },
  });
  const remind = (s: Session, salesOrderId: string, key: string, payBy?: string) => s.gqlRaw(`mutation($input: PaymentReminderInput!) { recordPaymentReminder(input: $input) }`, { input: { salesOrderId, channel: 'whatsapp', idempotencyKey: key, payBy } });
  const ledgerSum = (m: any) => Math.round(m.ledger.reduce((sum: number, row: any) => sum + row.effect, 0) * 100) / 100;

  it('advance + part payment + payment after the invoice: right balance, nothing counted twice', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 1, advance: 500 });
    const bill = Number((await w.order(order.id))!.totalAmount);
    expect(bill).toBeGreaterThan(1000);

    let m = await money(admin, order.id);
    expect(m).toMatchObject({ bill, advance: 500, received: 500, balance: bill - 500, moneyStatus: 'part_paid', stage: 'not_dispatched' });

    const first = await pay(admin, order.id, 300, { paymentMode: 'upi', reference: 'UPI-111' });
    expect(first.errors).toBeUndefined();
    m = first.data.recordOrderPayment.order;
    expect(m.received).toBe(800);
    expect(m.balance).toBeCloseTo(bill - 800, 2);
    expect(ledgerSum(m)).toBeCloseTo(m.balance, 2);
    expect(m.ledger.map((row: any) => row.kind)).toEqual(['bill', 'advance', 'payment']);
    expect(m.ledger[2]).toMatchObject({ paymentMode: 'upi', reference: 'UPI-111', amount: 300 });
    expect((await w.order(order.id))!.paymentStatus).toBe('advance');

    // A UPI payment needs its reference; more than the balance is refused.
    expect((await pay(admin, order.id, 10, { paymentMode: 'upi' })).errors?.[0]?.message).toMatch(/reference/i);
    expect((await pay(admin, order.id, bill)).errors?.[0]?.message).toMatch(/more than the balance/i);

    // Ship and invoice: the advance and the payment are applied to the invoice, still counted once.
    const { challan } = await w.ship(order.id);
    const invoice = await w.invoice(order.id, challan.id);
    m = await money(admin, order.id);
    expect(m.received).toBe(800);
    expect(m.balance).toBeCloseTo(bill - 800, 2);
    expect(m.stage).toBe('dispatched');
    expect(Number((await h.prisma.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } })).openAmount)).toBeCloseTo(bill - 800, 2);
    expect((await w.order(order.id))!.paymentStatus).toBe('partial');

    // Shown under "dispatched, payment pending".
    const list = await due(admin, { stage: 'sent', search: order.orderNumber });
    expect(list.rows).toHaveLength(1);
    expect(list.rows[0]).toMatchObject({ salesOrderId: order.id, stage: 'dispatched', balance: m.balance });
    expect(list.rows[0].daysSinceDispatch).toBe(0);
    expect(list.totals.dispatchedUnpaid).toBeGreaterThanOrEqual(m.balance);

    // A payment after the invoice goes onto the invoice; the order balance drops by exactly that.
    const key = `HT-OP-${stamp()}`;
    const after = await pay(admin, order.id, 200, { idempotencyKey: key });
    expect(after.errors).toBeUndefined();
    const again = await pay(admin, order.id, 200, { idempotencyKey: key }); // double click
    expect(again.data.recordOrderPayment.payment.id).toBe(after.data.recordOrderPayment.payment.id);
    // The same key with another amount or mode is a different payment: refused, not swallowed.
    const receiptNo = after.data.recordOrderPayment.payment.receiptNumber;
    expect((await pay(admin, order.id, 150, { idempotencyKey: key })).errors?.[0]?.message).toContain(`already saved as ${receiptNo}`);
    expect((await pay(admin, order.id, 200, { idempotencyKey: key, paymentMode: 'card' })).errors?.[0]?.message).toContain(`already saved as ${receiptNo}`);
    const generic = await admin.gqlRaw(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, salesOrderId: order.id, paymentMode: 'cash', amount: 999, idempotencyKey: key } });
    expect(generic.errors?.[0]?.message).toContain(`already saved as ${receiptNo}`);
    m = await money(admin, order.id);
    expect(m.received).toBe(1000);
    expect(m.balance).toBeCloseTo(bill - 1000, 2);
    expect(ledgerSum(m)).toBeCloseTo(m.balance, 2);
    const allocation = await h.prisma.customerAllocation.findFirst({ where: { sourceId: after.data.recordOrderPayment.payment.id, salesInvoiceId: invoice.id, status: 'posted' } });
    expect(Number(allocation?.amount)).toBe(200);
    const audit = await h.prisma.auditEvent.findFirst({ where: { action: 'payment.post', entityId: after.data.recordOrderPayment.payment.id } });
    expect(audit?.metadata).toMatchObject({ salesOrderId: order.id, source: 'order_money' });

    // The order book row and the order page read the same balance.
    const detail = (await admin.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: order.id })).salesOrderDetail;
    expect(detail.money.due).toBeCloseTo(m.balance, 2);
    expect(detail.money.received).toBe(1000);

    // Final payment: paid, gone from the due list.
    const last = await pay(admin, order.id, m.balance);
    expect(last.errors).toBeUndefined();
    m = await money(admin, order.id);
    expect(m).toMatchObject({ balance: 0, moneyStatus: 'paid' });
    expect((await w.order(order.id))!.paymentStatus).toBe('paid');
    expect((await due(admin, { search: order.orderNumber })).rows).toHaveLength(0);
    expect((await pay(admin, order.id, 1)).errors?.[0]?.message).toMatch(/already paid/i);
  });

  it('reminders and promises are recorded once per key and show on the order and the list', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1, advance: 100 });
    const key = `HT-REM-${stamp()}`;
    const r1 = await remind(admin, order.id, key, '2026-12-10');
    expect(r1.errors).toBeUndefined();
    expect((await remind(admin, order.id, key)).errors).toBeUndefined();
    const m = r1.data.recordPaymentReminder;
    expect(m.reminderCount).toBe(1);
    expect(m.lastReminder).toMatchObject({ channel: 'whatsapp', payBy: '2026-12-10' });
    expect(await h.prisma.auditEvent.count({ where: { action: 'order.payment_reminder', entityId: order.id } })).toBe(1);

    const promise = await admin.gqlRaw(`mutation($input: PaymentPromiseInput!) { recordPaymentPromise(input: $input) }`, { input: { salesOrderId: order.id, promisedOn: '2026-12-12', note: 'Will pay by cheque', idempotencyKey: `HT-PRM-${stamp()}` } });
    expect(promise.errors).toBeUndefined();
    const row = (await due(admin, { search: order.orderNumber })).rows[0];
    expect(row).toMatchObject({ reminderCount: 1, stage: 'not_dispatched' });
    expect(row.promise).toMatchObject({ promisedOn: '2026-12-12', note: 'Will pay by cheque' });
    expect(row.lastReminder.at).toBeTruthy();
  });

  it('credit orders stay out of the cash flow', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    expect((await due(admin, { search: order.orderNumber })).rows).toHaveLength(0);
    expect((await pay(admin, order.id, 100)).errors?.[0]?.message).toMatch(/credit order/i);
    const m = await money(admin, order.id);
    expect(m.canRecordPayment).toBe(false);
    expect((await w.order(order.id))!.paymentStatus).toBe('credit');
  });

  it('a voided receipt puts the balance back', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1 });
    const bill = Number((await w.order(order.id))!.totalAmount);
    const paid = await pay(admin, order.id, 400);
    expect(paid.errors).toBeUndefined();
    expect((await money(admin, order.id)).balance).toBeCloseTo(bill - 400, 2);
    await admin.gql(`mutation($id: ID!, $reason: String) { voidCustomerPayment(id: $id, reason: $reason) }`, { id: paid.data.recordOrderPayment.payment.id, reason: 'Cheque bounced' });
    const m = await money(admin, order.id);
    expect(m.balance).toBeCloseTo(bill, 2);
    expect(m.received).toBe(0);
    expect(m.ledger.find((row: any) => row.kind === 'void')).toBeTruthy();
    expect(ledgerSum(m)).toBeCloseTo(bill, 2);
    expect((await w.order(order.id))!.paymentStatus).toBe('pending_cash');
  });

  it('a cash refund on a return reduces both the bill and the money in', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 2 });
    const bill = Number((await w.order(order.id))!.totalAmount);
    const before = (await due(admin)).totals;
    expect((await pay(admin, order.id, bill)).errors).toBeUndefined();
    const { challan } = await w.ship(order.id);
    await w.deliver(challan.id);
    await w.invoice(order.id, challan.id);
    await w.returnGoods({ challanId: challan.id, salesOrderId: order.id, qty: 1, refundAmount: bill / 2, refundMode: 'refund' });
    const m = await money(admin, order.id);
    expect(m.credits).toBeCloseTo(bill / 2, 2);
    expect(m.received).toBeCloseTo(bill / 2, 2);
    expect(m.balance).toBe(0);
    expect(ledgerSum(m)).toBeCloseTo(0, 2);
    // Collected today / this month are net of the cash paid back.
    const after = (await due(admin)).totals;
    expect(after.collectedToday - before.collectedToday).toBeCloseTo(bill / 2, 2);
    expect(after.collectedThisMonth - before.collectedThisMonth).toBeCloseTo(bill / 2, 2);
  });

  it('a refunded advance on a cancelled order does not count as collected', async () => {
    const w = await h.world(admin, { stock: 5 });
    const before = (await due(admin)).totals;
    const order = await w.directOrder({ qty: 1, advance: 300 });
    await w.cancelOrder(order.id);
    const receipt = await h.prisma.customerPayment.findFirstOrThrow({ where: { salesOrderId: order.id } });
    await admin.gql(`mutation($id: ID!, $reason: String!) { refundOrderAdvance(paymentId: $id, reason: $reason) }`, { id: receipt.id, reason: 'Order cancelled' });
    const after = (await due(admin)).totals;
    expect(after.collectedToday - before.collectedToday).toBeCloseTo(0, 2);
    expect((await due(admin, { search: order.orderNumber })).rows).toHaveLength(0);
  });

  it('paid cash orders keep paymentStatus "paid", so the due list can skip them', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1 });
    const bill = Number((await w.order(order.id))!.totalAmount);
    expect((await w.order(order.id))!.paymentStatus).toBe('pending_cash');
    expect((await due(admin, { search: order.orderNumber })).rows).toHaveLength(1);
    const paid = await pay(admin, order.id, bill);
    expect((await w.order(order.id))!.paymentStatus).toBe('paid');
    expect((await due(admin, { search: order.orderNumber })).rows).toHaveLength(0);
    // Voiding the receipt brings it back: status and list follow the money.
    await admin.gql(`mutation($id: ID!) { voidCustomerPayment(id: $id) }`, { id: paid.data.recordOrderPayment.payment.id });
    expect((await w.order(order.id))!.paymentStatus).toBe('pending_cash');
    expect((await due(admin, { search: order.orderNumber })).rows).toHaveLength(1);
  });

  it('Net 30 terms give an invoice due 30 days after issue', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    await h.prisma.salesOrder.update({ where: { id: order.id }, data: { paymentTerms: 'Net 30' } });
    const { challan } = await w.ship(order.id);
    const invoice = await w.invoice(order.id, challan.id);
    const row = await h.prisma.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
    const days = Math.round((row.dueDate!.getTime() - row.issueDate.getTime()) / 86400000);
    expect(days).toBe(30);
  });
});
