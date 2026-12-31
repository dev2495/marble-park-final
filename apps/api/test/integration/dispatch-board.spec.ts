import { Harness, Session } from '../harness';
import { expectStockBooksAgree, orderLines } from '../stock-helpers';

/** The dispatch team's screen (client brief, 4 Dec 2026): ready / out for delivery / delivered, one-step slip, signed challans. */
describe('dispatch board: arrived goods, one-step slip, signed-challan delivery', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const board = async (vars: { tab?: string; search?: string; ownerId?: string; page?: number; pageSize?: number }) =>
    (await admin.gql(`query($tab: String, $search: String, $ownerId: String, $page: Float, $pageSize: Float) {
      dispatchBoard(tab: $tab, search: $search, ownerId: $ownerId, page: $page, pageSize: $pageSize)
    }`, vars)).dispatchBoard;
  const makeSlipRaw = (input: Record<string, any>) => admin.gqlRaw(`mutation($input: MakeDispatchSlipInput!) { makeDispatchSlip(input: $input) }`, { input });
  const makeSlip = async (input: Record<string, any>) => {
    const r = await makeSlipRaw(input);
    if (r.errors?.length) throw new Error(r.errors.map((e: any) => e.message).join('; '));
    return r.data.makeDispatchSlip;
  };
  const confirmRaw = (id: string, input: Record<string, any>) => admin.gqlRaw(`mutation($id: ID!, $input: ConfirmDeliveryInput!) { confirmDelivery(id: $id, input: $input) }`, { id, input });

  it('arrived stock shows under its salesperson; a slip needs only the vehicle; delivery needs both signed challans', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 4 });
    const owner = await h.prisma.user.findUnique({ where: { id: (await w.order(order.id))!.ownerId } });

    const ready = await board({ tab: 'ready', search: w.customer.name });
    expect(ready.counts).toMatchObject({ ready: 1, out: 0, delivered: 0 });
    expect(ready.rows[0]).toMatchObject({ salesOrderId: order.id, salesperson: { id: owner!.id, name: owner!.name } });
    expect(ready.rows[0].lines).toHaveLength(1);
    expect(ready.rows[0].lines[0]).toMatchObject({ quantity: 4, stillToCome: null });
    expect(ready.salespeople.map((p: any) => p.id)).toContain(owner!.id);

    // Vehicle number is required, and nothing moves in the godown when it is missing.
    expect((await makeSlipRaw({ salesOrderId: order.id, vehicleNo: '' })).errors?.length).toBeGreaterThan(0);
    expect(await h.prisma.pickList.count({ where: { salesOrderId: order.id } })).toBe(0);

    const made = await makeSlip({ salesOrderId: order.id, vehicleNo: 'gj 15 at 4412' });
    expect(made.slips).toHaveLength(1);
    expect(made.slips[0].status).toBe('dispatched');
    const challan = (await h.prisma.dispatchChallan.findUnique({ where: { id: made.slips[0].id } }))!;
    expect(challan).toMatchObject({ vehicleNumber: 'GJ 15 AT 4412', driverName: null, contactPhone: '' });

    const after = await board({ tab: 'out', search: w.customer.name });
    expect(after.counts).toMatchObject({ ready: 0, out: 1, delivered: 0 });
    expect(after.rows[0]).toMatchObject({ challanNumber: challan.challanNumber, status: 'dispatched', vehicleNumber: 'GJ 15 AT 4412' });
    expect(after.rows[0].items[0].quantityText).toMatch(/^4 /);

    // No signed copy is refused.
    expect((await confirmRaw(challan.id, { proofType: 'signed_challan', partyChallanSigned: false, driverChallanSigned: false })).errors?.[0]?.message).toMatch(/signed by the customer, or by the driver/);
    const ok = await confirmRaw(challan.id, { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true });
    expect(ok.errors).toBeUndefined();

    const done = await board({ tab: 'delivered', search: w.customer.name });
    expect(done.counts).toMatchObject({ ready: 0, out: 0, delivered: 1 });
    expect(done.rows[0].proof).toMatchObject({ partyChallanSigned: true, driverChallanSigned: true, proofType: 'signed_challan' });
    expect((await orderLines(h, order.id))[0]).toMatchObject({ dispatchedQuantity: 4, deliveredQuantity: 4 });
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 6, reserved: 0 });
  });

  it('a slip kept at the godown leaves the ready list and waits as "loading" until the tempo leaves', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 2 });
    const made = await makeSlip({ salesOrderId: order.id, vehicleNo: 'DD 03 B 7781', driverName: 'Suresh', driverPhone: '9898989898', sendNow: false });
    expect(made.slips[0].status).toBe('pending');
    const view = await board({ tab: 'out', search: w.customer.name });
    expect(view.counts).toMatchObject({ ready: 0, out: 1 });
    expect(view.rows[0]).toMatchObject({ status: 'pending', driverName: 'Suresh', driverPhone: '9898989898' });
    await w.dispatch(made.slips[0].id);
    expect((await orderLines(h, order.id))[0].dispatchedQuantity).toBe(2);
    await expectStockBooksAgree(h, w.product.id);
  });

  it('a pick someone already finished goes on the slip as it is; no second pick is made', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 3 });
    const pick = await w.pick(order.id);
    const made = await makeSlip({ salesOrderId: order.id, vehicleNo: 'GJ 01 AB 1234' });
    expect(made.slips).toHaveLength(1);
    expect(await h.prisma.pickList.count({ where: { salesOrderId: order.id } })).toBe(1);
    expect((await h.prisma.pickList.findUnique({ where: { id: pick.id } }))!.status).toBe('dispatched');
    expect((await orderLines(h, order.id))[0].dispatchedQuantity).toBe(3);
  });

  it('part stock: what arrived goes now, the rest shows as still to come and is ready again when it arrives', async () => {
    const w = await h.world(admin, { stock: 3 });
    const order = await w.directOrder({ qty: 5 });
    const first = await board({ tab: 'ready', search: w.customer.name });
    expect(first.rows[0].lines[0]).toMatchObject({ quantity: 3 });
    expect(first.rows[0].lines[0].stillToCome).toMatch(/^2 /);
    await makeSlip({ salesOrderId: order.id, vehicleNo: 'GJ 01 AB 1234' });
    expect((await board({ tab: 'ready', search: w.customer.name })).counts.ready).toBe(0);

    await w.receiveGoods({ qty: 2 });
    const second = await board({ tab: 'ready', search: w.customer.name });
    expect(second.counts.ready).toBe(1);
    expect(second.rows[0].lines[0]).toMatchObject({ quantity: 2, stillToCome: null });
    await makeSlip({ salesOrderId: order.id, vehicleNo: 'GJ 01 AB 1234' });
    expect((await orderLines(h, order.id))[0].dispatchedQuantity).toBe(5);
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ reserved: 0 });
  });

  it('pages the out-for-delivery list and filters by salesperson', async () => {
    const w = await h.world(admin, { stock: 12 });
    for (let i = 0; i < 6; i++) {
      const order = await w.directOrder({ qty: 1 });
      await makeSlip({ salesOrderId: order.id, vehicleNo: 'GJ 01 AB 1234' });
    }
    const one = await board({ tab: 'out', search: w.customer.name, pageSize: 5 });
    expect(one).toMatchObject({ total: 6, page: 1, pageCount: 2, pageSize: 5 });
    expect(one.rows).toHaveLength(5);
    const two = await board({ tab: 'out', search: w.customer.name, pageSize: 5, page: 2 });
    expect(two.rows).toHaveLength(1);
    expect(new Set([...one.rows, ...two.rows].map((r: any) => r.id)).size).toBe(6);
    // A page past the end comes back as the last page.
    expect((await board({ tab: 'out', search: w.customer.name, pageSize: 5, page: 9 })).page).toBe(2);
    const someoneElse = await h.prisma.user.findFirst({ where: { id: { not: w.ownerId } } });
    expect((await board({ tab: 'out', search: w.customer.name, ownerId: someoneElse!.id })).total).toBe(0);
    expect((await board({ tab: 'out', search: w.customer.name, ownerId: w.ownerId })).total).toBe(6);
  });
});
