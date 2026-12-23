import { Harness, Session, stamp } from '../harness';
import { Transport, message, ok, today, withRight } from '../transport-helpers';

/** What we owe for transport, and what was paid: never more than is due, never twice, never deleted. */
describe('transport: freight to pay', () => {
  let h: Harness; let admin: Session; let office: Session; let t: Transport;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); office = await h.as('office_staff'); t = new Transport(h, admin); });
  afterAll(async () => { await h.close(); });

  const trip = async (name: string, freightCost: number, extra: Record<string, any> = {}) => {
    const row = await t.ready(1);
    return { ...row, load: await t.load({ orders: [row.entry], transportMode: 'transporter', transporterName: name, vehicleNumber: `GJ 05 ${stamp().slice(-6)}`, freightCost, ...extra }) };
  };
  const group = async (name: string) => (await t.dues(name)).groups.find((row: any) => row.name === name);
  const line = (load: any, amount: number) => ({ forType: 'load', forId: load.id, amount });
  const receive = async (name: string, amount: number, terms = 'we_pay') => {
    const w = await h.world(admin, { stock: 0 });
    return ok(await admin.gqlRaw(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: {
      vendorName: 'Harness vendor', locationId: w.location.id, reason: 'Harness', idempotencyKey: `HT-G-${stamp()}`, freight: { terms, amount, transporterName: name, lrNumber: 'LR-IN-1', vehicleNumber: 'gj 01 zz 1' },
      lines: JSON.stringify([{ productId: w.product.id, receivedQuantity: 3, enteredUnitCost: 100, rateUom: 'PC' }]),
    } }), 'createManualGoodsReceipt');
  };

  it('is due once the vehicle has left, together with incoming deliveries, a group for each transporter', async () => {
    const name = `Due ${stamp()}`;
    const waiting = await trip(name, 500, { leavesNow: false });
    expect(await group(name)).toBeUndefined();
    ok(await t.left(waiting.load.slips.map((slip: any) => slip.id)), 'markSlipsLeft');
    await trip(name, 250.5, { loadingCost: 49.5 });
    await trip(name, 0, { freightTerms: 'customer_pays' });
    const receipt = await receive(name, 1200); // the transporter is saved here, and the trips before it are matched by name
    await receive(`Supplier ${stamp()}`, 0, 'supplier_pays'); await receive(name, 90, 'in_bill');
    const due = (await group(name))!;
    expect([due.total, due.count, Boolean(due.transporterId)]).toEqual([2000, 3, true]);
    expect(due.rows.find((row: any) => row.forType === 'receipt')).toMatchObject({ forId: receipt.id, due: 1200, lrNumber: 'LR-IN-1', supplierName: 'Harness vendor' });
    const own = await t.ready(1);
    const ours = await t.load({ orders: [own.entry], loadingCost: 60 });
    expect((await t.dues(ours.loadNumber)).groups[0]).toMatchObject({ name: 'Our vehicles', transporterId: null, total: 60 });
  });

  it('pays in parts, never more than is due, once for one key, and nothing goes below what is paid', async () => {
    const name = `Pay ${stamp()}`;
    const a = await trip(name, 1000.1); const b = await trip(name, 400);
    const mine = t.as(office);
    expect(message(await mine.payRaw([line(a.load, 1000.11)]))).toMatch(/only ₹1,000.1 is still to pay/);
    const key = `HT-KEY-${stamp()}`;
    const lines = [line(a.load, 600.05), line(b.load, 400)];
    const [x, y] = await Promise.all([mine.payRaw(lines, { idempotencyKey: key, billNumber: 'BILL-88' }), mine.payRaw(lines, { idempotencyKey: key, billNumber: 'BILL-88' })]);
    const first = ok(x, 'payFreight');
    expect(ok(y, 'payFreight').id).toBe(first.id);
    expect(first).toMatchObject({ amount: 1000.05, paidTo: name, status: 'paid', billNumber: 'BILL-88' });
    expect(message(await mine.payRaw([line(a.load, 1)], { idempotencyKey: key }))).toMatch(/already saved/);
    expect((await group(name))!.total).toBe(400.05);
    expect(message(await t.costs(a.load.id, { freightCost: 600 }))).toMatch(/₹600.05 is already paid/);
    expect(message(await t.costs(a.load.id, { freightTerms: 'customer_pays' }))).toMatch(/already paid/);
    ok(await t.costs(a.load.id, { freightCost: 600.05 }), 'saveTripCosts');
    expect(await group(name)).toBeUndefined();
    const found = ok(await mine.s.gqlRaw(`{ freightPayments(search: "bill-88") }`), 'freightPayments');
    expect(found.rows.some((row: any) => row.id === first.id)).toBe(true);

    // Cancelled with a reason: kept, and to pay again.
    expect(message(await mine.cancelPayment(first.id, ''))).toMatch(/Choose why/);
    expect(ok(await mine.cancelPayment(first.id), 'cancelFreightPayment')).toMatchObject({ status: 'cancelled', cancelReason: 'Entered twice' });
    ok(await mine.cancelPayment(first.id), 'cancelFreightPayment');
    expect((await group(name))!.total).toBe(1000.05);
    expect(await h.prisma.reasonUse.count({ where: { entityId: first.id, use: 'freight_cancel' } })).toBe(1);
    expect(await h.prisma.auditEvent.count({ where: { entityId: a.load.id, action: { in: ['freight.paid', 'freight.payment_cancelled'] } } })).toBe(2);
  });

  it('two people paying the same trip: one wins, the other is told', async () => {
    const a = await trip(`Race ${stamp()}`, 700);
    const results = await Promise.all([t.as(office).payRaw([line(a.load, 700)]), t.payRaw([line(a.load, 700)])]);
    expect(results.filter((row) => row.errors?.length)).toHaveLength(1);
    expect(message(results.find((row) => row.errors)!)).toMatch(/nothing left to pay|paying the same freight/);
    const paid = await h.prisma.freightPaymentLine.findMany({ where: { forId: a.load.id }, include: { payment: true } });
    expect(paid.map((row) => Number(row.amount))).toEqual([700]);
  });

  it('one payment is for one transporter; the date and the reference follow the rule for payments', async () => {
    const a = await trip(`One ${stamp()}`, 100); const b = await trip(`Two ${stamp()}`, 100);
    expect(message(await t.payRaw([line(a.load, 100), line(b.load, 100)]))).toMatch(/one transporter/);
    expect(message(await t.payRaw([line(a.load, 100)], { paidOn: today(1) }))).toMatch(/future/);
    expect(message(await t.payRaw([line(a.load, 100)], { paymentMode: 'cash', reference: undefined, paidOn: today(-1) }))).toMatch(/dated today/);
    expect(message(await t.payRaw([line(a.load, 100)], { paymentMode: 'neft', reference: '' }))).toMatch(/reference/);
    expect(message(await t.payRaw([line(a.load, 0)]))).toMatch(/above zero/);
    await h.prisma.dispatchLoad.update({ where: { id: a.load.id }, data: { createdAt: new Date(Date.now() - 9 * 86400000) } });
    expect(message(await t.payRaw([line(a.load, 100)], { paidOn: today(-10) }))).toMatch(/cannot be before/);
    ok(await t.payRaw([line(a.load, 100)], { paidOn: today(-9) }), 'payFreight');
  });

  it('a trip cancelled after it left owes nothing until someone enters what must still be paid', async () => {
    const name = `Gone ${stamp()}`;
    const a = await trip(name, 800);
    ok(await t.payRaw([line(a.load, 300)]), 'payFreight');
    ok(await t.fail(a.load.slips[0].id), 'reportFailedDelivery'); ok(await t.cancel(a.load.slips[0].id), 'cancelChallan');
    expect(Number((await t.row(a.load.id)).freightCost)).toBe(300); // what is paid stays
    expect(await group(name)).toBeUndefined();
    expect((await t.trips({ view: 'action', search: a.load.loadNumber })).rows[0].flags.map((flag: any) => flag.key)).toEqual(['no_freight', 'to_close']);
    ok(await t.costs(a.load.id, { freightCost: 450 }), 'saveTripCosts');
    expect((await t.trips({ view: 'action', search: a.load.loadNumber })).rows[0].flags.map((flag: any) => flag.key)).toEqual(['to_close']);
    expect((await group(name))!.total).toBe(150);
    expect(await t.shares(a.load.id)).toEqual([45000]); // the cost stays with the slip it was for
  });

  it('touches no customer money, and only people with the right may pay', async () => {
    const a = await trip(`Quiet ${stamp()}`, 90);
    const count = async () => Promise.all([h.prisma.customerPayment.count(), h.prisma.customerLedgerEntry.count(), h.prisma.paymentRequest.count()]);
    const before = await count();
    const order = await h.prisma.salesOrder.findUnique({ where: { id: a.order.id } });
    const payment = ok(await t.payRaw([line(a.load, 90)]), 'payFreight');
    expect(await count()).toEqual(before);
    expect(await h.prisma.salesOrder.findUnique({ where: { id: a.order.id } })).toEqual(order);
    const dispatch = await h.as('dispatch_ops');
    expect((await dispatch.gqlRaw(`{ freightDues }`)).errors).toBeUndefined();
    expect((await t.as(dispatch).payRaw([line(a.load, 1)])).errors?.length).toBe(1);
    expect((await t.as(dispatch).cancelPayment(payment.id)).errors?.length).toBe(1);
    await withRight(h, office, 'transport.pay', false, async () => { expect((await t.as(office).payRaw([line(a.load, 1)])).errors?.length).toBe(1); });
  });
});
