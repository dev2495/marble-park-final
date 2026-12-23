/** Payment dates and corrections: the day the money came, changed later with full history. Cash is always today and never corrected. */
import { Harness, Session, World, stamp } from '../harness';
import { assertLedger, delivered, invoiceRow, isRefused, paise } from '../money-support';

const PAY = `mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`;
const CORRECT = `mutation($id: ID!, $input: CorrectPaymentInput!, $reason: String!, $at: String!) { correctPayment(id: $id, input: $input, reason: $reason, expectedUpdatedAt: $at) }`;

describe('payment date and corrections', () => {
  let h: Harness; let admin: Session; let manager: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); manager = await h.as('sales_manager'); });
  afterAll(async () => { await h.close(); });

  const said = (r: { errors?: any[] }) => String(r.errors?.[0]?.message || '');
  const day = (back: number) => new Date(Date.now() + 330 * 60000 - back * 86400000).toISOString().slice(0, 10);
  const row = (id: string) => h.prisma.customerPayment.findUniqueOrThrow({ where: { id } });
  const total = async (id: string) => Number((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id } })).totalAmount);
  const orderMoney = async (id: string) => (await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id })).orderMoney;
  const pay = (salesOrderId: string, amount: number, extra: Record<string, any> = {}) => admin.gqlRaw(PAY, { input: { salesOrderId, amount, paymentMode: 'upi', reference: 'UPI-1', idempotencyKey: `HT-PC-${stamp()}`, ...extra } });
  const paid = async (salesOrderId: string, amount: number, extra: Record<string, any> = {}) => row((await pay(salesOrderId, amount, extra)).data.recordOrderPayment.payment.id);
  const fix = async (id: string, input: Record<string, any>, o: { s?: Session; reason?: string; at?: Date } = {}) => {
    const now = await row(id);
    return (o.s || manager).gqlRaw(CORRECT, { id, reason: o.reason ?? 'Amount was typed wrong', at: (o.at || now.updatedAt).toISOString(),
      input: { receivedAt: new Date(now.receivedAt.getTime() + 330 * 60000).toISOString().slice(0, 10), amount: Number(now.amount), paymentMode: now.paymentMode, reference: now.reference, notes: now.notes, ...input } });
  };
  const ledgerRows = (sourceId: string) => h.prisma.customerLedgerEntry.findMany({ where: { sourceId }, orderBy: { createdAt: 'asc' } });
  const statement = async (w: World, to: string) => (await admin.gql(`query($id: ID!, $to: String) { customerStatement(customerId: $id, to: $to, take: 5000) }`, { id: w.customer.id, to })).customerStatement;

  it('cash is always today; other modes take any day up to today, with no reason, and stay marked', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 2 });
    expect(said(await pay(order.id, 10, { paymentMode: 'cash', reference: null, receivedAt: day(1) }))).toMatch(/Cash is always dated today/);
    expect((await pay(order.id, 10, { paymentMode: 'cash', reference: null, receivedAt: day(0) })).errors).toBeUndefined();
    expect(said(await pay(order.id, 10, { receivedAt: day(-1) }))).toMatch(/future/);
    const late = await paid(order.id, 20, { receivedAt: day(9) });
    expect(late.receivedAt.toISOString()).toBe(new Date(`${day(9)}T12:00:00+05:30`).toISOString());
    expect((late.metadata as any).backdated).toEqual({ day: day(9) });
    const [note] = await h.prisma.notification.findMany({ where: { entityId: late.id, targetRole: 'owner' } });
    expect(note.message).toContain(`Dated ${day(9)}, entered ${day(0)}`);
    // The customer account form has the same rules.
    const account = (extra: any) => admin.gqlRaw(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, amount: 5, idempotencyKey: stamp(), ...extra } });
    expect(said(await account({ paymentMode: 'cash', receivedAt: day(2) }))).toMatch(/Cash is always dated today/);
    expect(said(await account({ paymentMode: 'neft' }))).toMatch(/reference/i);
    expect((await account({ paymentMode: 'neft', reference: 'N1', receivedAt: day(2) })).errors).toBeUndefined();
    // So does an advance on a new order.
    const direct = await admin.gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, { input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', advanceAmount: 10, advancePaymentMode: 'upi', idempotencyKey: stamp(), lines: JSON.stringify([w.line({ qty: 1 })]) } });
    expect(said(direct)).toMatch(/reference/i);
  });

  it('date, amount, mode and reference change on the same receipt; ledger, statement, balance and month agree', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 3 });
    const bill = await total(order.id);
    const p = await paid(order.id, 1000);
    const done = await fix(p.id, { amount: 800, receivedAt: day(6), paymentMode: 'neft', reference: 'NEFT-7', notes: 'From their HDFC account' });
    expect(done.errors).toBeUndefined();
    const now = await row(p.id);
    expect(now).toMatchObject({ receiptNumber: p.receiptNumber, amount: 800, unappliedAmount: 800, paymentMode: 'neft', reference: 'NEFT-7', status: 'posted' });
    expect(now.receivedAt.toISOString()).toBe(new Date(`${day(6)}T12:00:00+05:30`).toISOString());
    expect(await orderMoney(order.id)).toMatchObject({ received: 800, balance: bill - 800, paymentStatus: 'advance' });
    expect(Number((await w.order(order.id))!.advanceAmount)).toBe(800);
    const entries = await ledgerRows(p.id);
    expect(entries[0]).toMatchObject({ sourceType: 'CustomerPayment', credit: 1000 }); // the first entry is never edited
    expect(entries.slice(1).map((e) => [e.debit, e.credit]).sort()).toEqual([[0, 800], [1000, 0]]);
    expect((await assertLedger(h, admin, w.customer.id)).ledger).toBe(-800);
    expect((await statement(w, day(3))).closingBalance).toBe(-800); // counted from the day the money came
    expect((await statement(w, day(8))).closingBalance).toBe(0);
    // A second correction starts from the corrected figures.
    expect((await fix(p.id, { amount: 950 })).errors).toBeUndefined();
    expect((await statement(w, day(3))).closingBalance).toBe(-950);
    expect((await assertLedger(h, admin, w.customer.id)).ledger).toBe(-950);

    const changes = await h.prisma.customerPaymentChange.findMany({ where: { paymentId: p.id }, orderBy: { changedAt: 'asc' } });
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({ reason: 'Amount was typed wrong', changedBy: manager.userId, before: { amount: 1000, paymentMode: 'upi', reference: 'UPI-1' }, after: { amount: 800, paymentMode: 'neft', reference: 'NEFT-7' } });
    const view = (await admin.gql(`query($id: ID!) { customerPayment(id: $id) }`, { id: p.id })).customerPayment;
    expect(view.changes.map((c: any) => [c.before.amount, c.after.amount])).toEqual([[800, 950], [1000, 800]]);
    expect(await h.prisma.reasonUse.count({ where: { use: 'payment_correct', entityId: p.id } })).toBe(2);
    const month = (await admin.gql(`query($s: String) { customerMonths(search: $s, take: 5000) }`, { s: w.customer.name })).customerMonths.rows[0];
    expect(paise(month.closing)).toBe(paise(bill) - 95000);
    // Cancelled later: the ledger goes back to nothing.
    await admin.gql(`mutation($id: ID!) { voidCustomerPayment(id: $id, reason: "Entered twice") }`, { id: p.id });
    expect((await assertLedger(h, admin, w.customer.id)).ledger).toBe(0);
  });

  it('only a reference changes: no ledger entry, but it is in the history', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1 });
    const p = await paid(order.id, 100, { receivedAt: day(4) });
    expect((await fix(p.id, { reference: 'UPI-2' }, { reason: 'Reference was wrong' })).errors).toBeUndefined();
    expect(await ledgerRows(p.id)).toHaveLength(1);
    const now = await row(p.id);
    expect([now.reference, now.receivedAt.getTime()]).toEqual(['UPI-2', p.receivedAt.getTime()]);
    expect((now.metadata as any).backdated).toEqual({ day: day(4) });
    expect((await fix(p.id, { receivedAt: day(0) }, { reason: 'Date was wrong' })).errors).toBeUndefined();
    expect((await row(p.id)).metadata).not.toHaveProperty('backdated');
    expect(said(await fix(p.id, {}))).toMatch(/Nothing was changed/);
  });

  it('refused: cash, into cash, too much, below what is matched, no reason, a stale screen, void, refunded, moved, and no right', async () => {
    const w = await h.world(admin, { stock: 20 });
    const order = await w.directOrder({ qty: 2 });
    const bill = await total(order.id);
    const cash = await row((await pay(order.id, 50, { paymentMode: 'cash', reference: null })).data.recordOrderPayment.payment.id);
    expect(said(await fix(cash.id, { amount: 40 }))).toMatch(/Cash cannot be corrected/);
    const p = await paid(order.id, 100);
    expect(said(await fix(p.id, { paymentMode: 'cash', reference: null }))).toMatch(/changed to cash/);
    expect(said(await fix(p.id, { paymentMode: 'cheque', reference: '' }))).toMatch(/cheque number/);
    expect(said(await fix(p.id, { amount: bill }))).toMatch(/more than/);
    expect((await fix(p.id, { amount: bill - 50 })).errors).toBeUndefined(); // exactly what the order can take
    expect(said(await fix(p.id, { amount: 90 }, { reason: '' }))).toMatch(/reason/i);
    expect(said(await fix(p.id, { amount: 90 }, { at: p.updatedAt }))).toMatch(/changed after you opened/);
    for (const role of ['sales', 'office_staff']) expect(isRefused((await fix(p.id, { amount: 90 }, { s: await h.as(role) })).errors)).toBe(true);
    expect(said(await fix(p.id, { receivedAt: day(-1) }))).toMatch(/future/);

    const sent = await delivered(w, { qty: 1 });
    const inv = await w.invoice(sent.order.id, sent.challan.id);
    const due = Number((await invoiceRow(w, inv.id)).totalAmount);
    const matched = await w.receipt({ amount: due, salesOrderId: sent.order.id });
    expect(said(await fix(matched.id, { amount: due - 1 }))).toMatch(/matched/);
    await admin.gql(`mutation($id: ID!) { voidCustomerPayment(id: $id, reason: "Cheque bounced") }`, { id: matched.id });
    expect(said(await fix(matched.id, { amount: 5 }))).toMatch(/cancelled/);

    const gone = await w.directOrder({ qty: 1 });
    const back = await paid(gone.id, 300); const moved = await paid(gone.id, 200);
    await w.cancelOrder(gone.id, 'Not needed');
    await admin.gql(`mutation($id: ID!) { refundOrderAdvance(paymentId: $id, reason: "Order was cancelled") }`, { id: back.id });
    await admin.gql(`mutation($id: ID!) { moveAdvanceToAccount(paymentId: $id, reason: "Order was cancelled") }`, { id: moved.id });
    expect(said(await fix(back.id, { amount: 5 }))).toMatch(/paid back/);
    expect(said(await fix(moved.id, { amount: 5 }))).toMatch(/moved/);
    await assertLedger(h, admin, w.customer.id);
  });

  it('a payment cannot be corrected into "other", and "other" cannot grow without the right to confirm money', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1 });
    const p = await paid(order.id, 100);
    expect(said(await fix(p.id, { paymentMode: 'other', reference: null }, { s: admin }))).toMatch(/changed to Other/);
    expect(said(await fix(p.id, { paymentMode: 'card', reference: '' }))).toMatch(/card slip number/);
    const other = await paid(order.id, 100, { paymentMode: 'other', reference: null });
    expect((await fix(other.id, { notes: 'Gift voucher' })).errors).toBeUndefined();
    expect((await fix(other.id, { amount: 90 })).errors).toBeUndefined();
    expect(said(await fix(other.id, { amount: 95 }))).toMatch(/new payment/);
    expect((await fix(other.id, { amount: 95 }, { s: admin })).errors).toBeUndefined();
    await assertLedger(h, admin, w.customer.id);
  });

  it('a correction into another month: statement, customer months and the balance agree, both months, both ways', async () => {
    const w = await h.world(admin, { stock: 10 });
    const sent = await delivered(w, { qty: 2 });
    await w.invoice(sent.order.id, sent.challan.id); // billed in full, so the statement and the order speak of the same goods
    const bill = paise(await total(sent.order.id));
    const made = await paid(sent.order.id, 700);
    const lastDay = day(Number(day(0).slice(8))); // the last day of last month, India time
    const check = async (amount: number, before: boolean) => {
      const at = async (month: string) => paise((await admin.gql(`query($m: String, $s: String) { customerMonths(month: $m, search: $s) }`, { m: month, s: w.customer.name })).customerMonths.rows[0]?.closing);
      const closing = async (to: string) => paise((await statement(w, to)).closingBalance);
      const past = before ? -amount * 100 : 0;
      expect([await at(lastDay.slice(0, 7)), await closing(lastDay)]).toEqual([past, past]);
      const now = bill - amount * 100;
      expect([await at(day(0).slice(0, 7)), await closing(day(0)), paise((await orderMoney(sent.order.id)).balance)]).toEqual([now, now, now]);
      expect(paise((await assertLedger(h, admin, w.customer.id)).ledger)).toBe(now);
    };
    await check(700, false);
    await admin.gql(`mutation($id: ID!) { voidCustomerPayment(id: $id, reason: "Entered twice") }`, { id: made.id });
    // Kept off the invoice, so the amount may also go down.
    const free = (await admin.gql(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, salesOrderId: sent.order.id, paymentMode: 'upi', reference: 'U1', amount: 700, autoAllocate: false, idempotencyKey: stamp() } })).recordCustomerPayment;
    for (const [input, amount, before] of [[{ receivedAt: lastDay }, 700, true], [{ amount: 650 }, 650, true], [{ amount: 800, receivedAt: day(0) }, 800, false], [{ amount: 820, receivedAt: lastDay }, 820, true]] as const) {
      expect((await fix(free.id, input)).errors).toBeUndefined();
      await check(amount, before);
    }
  });

  it('cancelling a payment needs a reason; an old open screen can still send its late reason', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1 });
    const old = await pay(order.id, 10, { receivedAt: day(3), backdateReason: 'Entered late' });
    expect(old.errors).toBeUndefined();
    expect(((await row(old.data.recordOrderPayment.payment.id)).metadata as any).backdated).toEqual({ day: day(3) });
    expect((await admin.gqlRaw(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, paymentMode: 'upi', reference: 'U', amount: 5, receivedAt: day(3), backdateReason: 'Entered late', idempotencyKey: stamp() } })).errors).toBeUndefined();
    const id = old.data.recordOrderPayment.payment.id;
    for (const reason of [undefined, '', '  ']) expect(said(await admin.gqlRaw(`mutation($id: ID!, $reason: String) { voidCustomerPayment(id: $id, reason: $reason) }`, { id, reason }))).toMatch(/why this payment is cancelled/);
    expect((await row(id)).status).toBe('posted');
  });

  it('two corrections at the same moment: one is saved, the other is told', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1 });
    const p = await paid(order.id, 100);
    const both = await Promise.all([fix(p.id, { amount: 110 }, { at: p.updatedAt }), fix(p.id, { amount: 120 }, { at: p.updatedAt, s: admin })]);
    expect(both.filter((r) => !r.errors)).toHaveLength(1);
    expect(await h.prisma.customerPaymentChange.count({ where: { paymentId: p.id } })).toBe(1);
    await assertLedger(h, admin, w.customer.id);
  });
});
