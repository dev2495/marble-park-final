import { Harness, Session } from '../harness';
import { assertLedger, createUser, loginAs } from '../money-support';
import { Transport, message, ok, withRight } from '../transport-helpers';

/** Money the driver brings back with a signed slip: the same rules as all money, saved with the delivery. */
describe('transport: money at the door', () => {
  let h: Harness; let admin: Session; let office: Session; let dispatch: Session; let godown: Session; let t: Transport;
  beforeAll(async () => {
    h = await Harness.boot(); admin = await h.as('admin'); t = new Transport(h, admin);
    const hand = await createUser(h, admin, 'dispatch_ops');
    dispatch = await loginAs(h, hand.email, hand.password);
    // Someone who is not dispatch staff, closes slips, and may not record payments.
    const keeper = await createUser(h, admin, 'inventory_manager');
    await h.prisma.user.update({ where: { id: keeper.id }, data: { permissionOverrides: { 'dispatch.manage': true } } });
    godown = await loginAs(h, keeper.email, keeper.password);
    const user = await createUser(h, admin, 'office_staff');
    // Someone in the office who also closes slips: may record payments and confirm cash.
    await h.prisma.user.update({ where: { id: user.id }, data: { permissionOverrides: { 'dispatch.manage': true } } });
    office = await loginAs(h, user.email, user.password);
  });
  afterAll(async () => { await h.close(); });

  const sent = async (count = 1, qty = 1) => {
    const rows: Array<Awaited<ReturnType<Transport['ready']>>> = [];
    for (let index = 0; index < count; index += 1) rows.push(await t.ready(qty));
    const load = await t.load({ orders: rows.map((row) => row.entry) });
    return rows.map((row, index) => ({ ...row, slip: load.slips[index].id as string, load }));
  };
  const payments = (salesOrderId: string) => h.prisma.customerPayment.findMany({ where: { salesOrderId }, orderBy: { createdAt: 'asc' } });
  const requests = (salesOrderId: string) => h.prisma.paymentRequest.findMany({ where: { salesOrderId } });
  const balance = async (id: string) => (await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id })).orderMoney.balance;
  const status = async (id: string) => (await h.prisma.dispatchChallan.findUniqueOrThrow({ where: { id } })).status;
  const confirm = (s: Session, id: string, keep = false) => s.gqlRaw(`mutation($id: ID!, $keep: Boolean) { confirmCash(id: $id, keepOnAccount: $keep) }`, { id, keep });

  it('several slips, each with its own money; one press is one payment', async () => {
    const [a, b, c] = await sent(3); // 1,180 each
    const money = [{ forId: a.slip, amount: 1180, paymentMode: 'upi', reference: 'UTR-1' }, { forId: b.slip, amount: 500.5, paymentMode: 'cheque', reference: '000123' }];
    const mine = t.as(office); const ids = [a.slip, b.slip, c.slip];
    const results = await Promise.all([mine.deliver(ids, money), mine.deliver(ids, money)]);
    expect(results.filter((row) => !row.errors).length).toBeGreaterThan(0);
    expect((await mine.deliver(ids, money)).errors).toBeUndefined();
    expect((await payments(a.order.id)).map((row) => [Number(row.amount), row.paymentMode, row.reference, row.status])).toEqual([[1180, 'upi', 'UTR-1', 'posted']]);
    expect((await payments(b.order.id)).map((row) => Number(row.amount))).toEqual([500.5]);
    expect(await payments(c.order.id)).toHaveLength(0);
    expect([await balance(a.order.id), await balance(b.order.id), await balance(c.order.id)]).toEqual([0, 679.5, 1180]);
    for (const row of [a, b]) await assertLedger(h, admin, row.w.customer.id);
    // The slip is closed: other money belongs on the order.
    expect(message(await mine.deliver([c.slip], [{ forId: c.slip, amount: 10, paymentMode: 'upi', reference: 'LATE' }]))).toMatch(/already closed/);
  });

  it('dispatch staff enter no money: the delivery is refused with it, and saved without it', async () => {
    const [a] = await sent(1);
    expect(message(await t.as(dispatch).deliver([a.slip], [{ forId: a.slip, amount: 1000, paymentMode: 'cash' }]))).toMatch(/Dispatch does not enter amounts/);
    expect([await status(a.slip), (await requests(a.order.id)).length]).toEqual(['dispatched', 0]);
    ok(await t.as(dispatch).deliver([a.slip]), 'confirmDeliveries');
    expect([await status(a.slip), await balance(a.order.id)]).toEqual(['delivered', 1180]);
  });

  it('others who close slips may hand it in without the right to record payments, and then it always waits', async () => {
    const [a, b] = await sent(2);
    const mine = t.as(godown);
    ok(await mine.deliver([a.slip, b.slip], [{ forId: a.slip, amount: 1000, paymentMode: 'cash' }, { forId: b.slip, amount: 1180, paymentMode: 'upi', reference: 'UTR-9' }]), 'confirmDeliveries');
    expect((await requests(a.order.id)).map((row) => [Number(row.amount), row.paymentMode, row.status, row.requestedBy])).toEqual([[1000, 'cash', 'waiting', godown.userId]]);
    expect((await requests(b.order.id)).map((row) => [row.paymentMode, row.status])).toEqual([['upi', 'waiting']]); // UPI waits too
    expect(await payments(a.order.id)).toHaveLength(0);
    expect(await balance(a.order.id)).toBe(1180); // nothing counts before the office has it
    ok(await confirm(office, (await requests(a.order.id))[0].id), 'confirmCash');
    expect(await balance(a.order.id)).toBe(180);
    await assertLedger(h, admin, a.w.customer.id);

    // It is only for a slip they are closing: no other way in, and none at all when an owner switched the right off.
    expect((await godown.gqlRaw(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: b.order.id, amount: 1, paymentMode: 'cash', idempotencyKey: 'door-test-key' } })).errors?.length).toBe(1);
    const [c] = await sent(1);
    await withRight(h, godown, 'payments.record', false, async () => {
      expect(message(await mine.deliver([c.slip], [{ forId: c.slip, amount: 5, paymentMode: 'cash' }]))).toMatch(/may not enter money/);
    });
    expect(await status(c.slip)).toBe('dispatched'); // money refused: the delivery is not saved either
    expect(message(await mine.deliver([c.slip], [{ forId: a.slip, amount: 5, paymentMode: 'cash' }]))).toMatch(/not being closed/);
  });

  it('never more than the order needs without saying so', async () => {
    const [a] = await sent(1); const mine = t.as(office);
    const over = { forId: a.slip, amount: 1500, paymentMode: 'upi', reference: 'UTR-2' };
    expect(message(await mine.deliver([a.slip], [over]))).toMatch(/needs only ₹1,180 more.*₹320 goes to the customer's account/);
    expect(await status(a.slip)).toBe('dispatched');
    ok(await mine.deliver([a.slip], [{ ...over, keepOnAccount: true }]), 'confirmDeliveries');
    const all = await h.prisma.customerPayment.findMany({ where: { customerId: a.w.customer.id }, orderBy: { amount: 'desc' } });
    expect(all.map((row) => [Number(row.amount), row.salesOrderId])).toEqual([[1180, a.order.id], [320, null]]);
    ok(await mine.deliver([a.slip], [{ ...over, keepOnAccount: true }]), 'confirmDeliveries');
    expect(await h.prisma.customerPayment.count({ where: { customerId: a.w.customer.id } })).toBe(2);
    await assertLedger(h, admin, a.w.customer.id);

    // Money already waiting counts: the same cash is not entered twice.
    const [b] = await sent(1);
    const salesperson = t.as(godown);
    await h.prisma.paymentRequest.create({ data: { id: `ht-wait-${b.slip}`, idempotencyKey: `ht-wait-${b.slip}`, customerId: b.w.customer.id, salesOrderId: b.order.id, amount: 1000, requestedBy: office.userId, updatedAt: new Date() } });
    expect(message(await salesperson.deliver([b.slip], [{ forId: b.slip, amount: 1180, paymentMode: 'cash' }]))).toMatch(/needs only ₹180 more \(₹1,000 is already waiting/);
    ok(await salesperson.deliver([b.slip], [{ forId: b.slip, amount: 180, paymentMode: 'cash' }]), 'confirmDeliveries');
  });

  it('a mode with a slip or a bank entry needs its number, and a wrong one saves nothing', async () => {
    const [a] = await sent(1);
    expect(message(await t.deliver([a.slip], [{ forId: a.slip, amount: 100, paymentMode: 'upi' }]))).toMatch(/payment reference/);
    expect(message(await t.deliver([a.slip], [{ forId: a.slip, amount: 100, paymentMode: 'shells' }]))).toMatch(/how the customer paid/);
    expect(message(await t.deliver([a.slip], [{ forId: a.slip, amount: 5, paymentMode: 'cash' }, { forId: a.slip, amount: 6, paymentMode: 'cash' }]))).toMatch(/once/);
    expect([await status(a.slip), (await payments(a.order.id)).length]).toEqual(['dispatched', 0]);
  });

  it('a part delivery takes money in the same save', async () => {
    const [a] = await sent(1, 4); // 4,720
    const [line] = await h.prisma.dispatchLine.findMany({ where: { challanId: a.slip } });
    const work = () => t.as(godown).part(a.slip, [{ dispatchLineId: line.id, cameBackGood: 1 }], { forId: a.slip, amount: 3540, paymentMode: 'cash' });
    ok(await work(), 'confirmPartDelivery'); ok(await work(), 'confirmPartDelivery');
    expect((await requests(a.order.id)).map((row) => Number(row.amount))).toEqual([3540]);
    expect((await t.trip(a.load.id)).collected).toEqual({ received: 0, waiting: 3540, notReceived: 0 });
  });

  it('a pickup handed over as the load is made can be paid at once', async () => {
    const a = await t.ready(2);
    const input = { idempotencyKey: `HT-PICK-${a.order.id}`, transportMode: 'self_pickup', vehicleNumber: undefined, collectedBy: 'Site person', orders: [a.entry], money: [{ forId: a.order.id, amount: 2360, paymentMode: 'card', reference: '4411' }] };
    const load = await t.as(office).load(input);
    expect((await t.as(office).load(input)).id).toBe(load.id);
    expect((await payments(a.order.id)).map((row) => [Number(row.amount), row.paymentMode])).toEqual([[2360, 'card']]);
    expect(await balance(a.order.id)).toBe(0);
    const b = await t.ready(1);
    expect(message(await t.loadRaw({ orders: [b.entry], money: [{ forId: b.order.id, amount: 1, paymentMode: 'cash' }] }))).toMatch(/when the slip is closed/);
    await assertLedger(h, admin, a.w.customer.id);
  });

  it('five people at once, each with their own customer: nobody is refused because of the others', async () => {
    const rows: Array<Awaited<ReturnType<Transport['ready']>>> = [];
    for (let index = 0; index < 5; index += 1) rows.push(await t.ready(1, { weightKg: 3 }));
    const made = await Promise.all(rows.map((row) => t.loadRaw({ orders: [row.entry], freightCost: 100 })));
    expect(made.map(message)).toEqual(['', '', '', '', '']);
    const slips = made.map((result) => result.data.makeDispatchLoad.slips[0].id as string);
    const closed = await Promise.all(slips.map((id, index) => t.as(office).deliver([id], [{ forId: id, amount: 1180, paymentMode: 'upi', reference: `UTR-${index}` }])));
    expect(closed.map(message)).toEqual(['', '', '', '', '']);
    for (const row of rows) expect((await payments(row.order.id)).map((payment) => Number(payment.amount))).toEqual([1180]);
    expect(await Promise.all(made.map((result) => t.shares(result.data.makeDispatchLoad.id)))).toEqual([[10000], [10000], [10000], [10000], [10000]]);
  });
});
