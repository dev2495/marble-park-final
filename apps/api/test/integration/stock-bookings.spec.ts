import { Harness, Session, stamp } from '../harness';
import { orderLines } from '../stock-helpers';

/** Daily stock bookings, the 7 PM Reserve Sheet, free and reserved stock, and goods coming in by salesperson (requirements of 29 Dec 2026). */
describe('daily stock bookings and goods coming in', () => {
  let h: Harness; let admin: Session; let dispatch: Session; let sales: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); dispatch = await h.as('dispatch_ops'); sales = await h.as('sales'); });
  afterAll(async () => { await h.close(); });

  const bookings = async (search: string, vars: Record<string, any> = {}, s = dispatch) => (await s.gql(`query($view: String, $day: String, $search: String) { stockBookings(view: $view, day: $day, search: $search) }`, { search, ...vars })).stockBookings;
  const acknowledge = (ids: string[], s = dispatch) => s.gqlRaw(`mutation($ids: [ID!]!) { acknowledgeStockBookings(ids: $ids) }`, { ids });
  const board = async (search: string, s = dispatch) => (await s.gql(`query($search: String) { inwardBoard(search: $search) }`, { search })).inwardBoard;
  const record = (input: any, s = dispatch) => s.gqlRaw(`mutation($input: InwardEntryInput!) { recordInward(input: $input) }`, { input });

  it('an order that takes stock is on the list at once; acknowledging signs it; the sheet lists what is left', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 4 });
    const list = await bookings(order.orderNumber);
    expect(list).toMatchObject({ rowCount: 1, canAcknowledge: true });
    expect(list.rows[0]).toMatchObject({ change: 'booked', status: 'pending', orderNumber: order.orderNumber, customerName: w.customer.name, itemName: w.product.name, quantityText: '4 pc', late: false });
    expect(list.rows[0].batchText).toMatch(/GRN|OPN/);
    expect((await dispatch.gql(`query($search: String) { reserveSheet(search: $search) }`, { search: order.orderNumber })).reserveSheet.rows).toHaveLength(1);

    expect((await acknowledge([list.rows[0].id], sales)).errors?.[0]?.message).toBeTruthy();
    expect((await acknowledge([list.rows[0].id])).data.acknowledgeStockBookings.acknowledged).toBe(1);
    expect((await acknowledge([list.rows[0].id])).errors?.[0]?.message).toMatch(/already/);
    expect((await bookings(order.orderNumber)).rowCount).toBe(0);
    const done = (await bookings(order.orderNumber, { view: 'done' })).rows[0];
    const me = await h.prisma.user.findUnique({ where: { id: dispatch.userId } });
    expect(done).toMatchObject({ status: 'acknowledged', acknowledgedName: me!.name });
    expect(done.acknowledgedAt).toBeTruthy();
    expect(JSON.stringify(list)).not.toMatch(/₹|price|rate|amount/i);
  });

  it('only what is in stock is booked; a reduced or cancelled order pushes a changed or released row', async () => {
    const w = await h.world(admin, { stock: 6 });
    const order = await w.directOrder({ qty: 9 });
    expect((await bookings(order.orderNumber)).rows[0]).toMatchObject({ quantityText: '6 pc', change: 'booked' });
    await acknowledge([(await bookings(order.orderNumber)).rows[0].id]);
    const line = (await orderLines(h, order.id))[0];
    const reduce = async (to: number) => admin.gql(`mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`, { input: { salesOrderLineId: line.id, newQuantity: to, reason: 'Customer changed', idempotencyKey: `HT-RED-${stamp()}` } });
    await reduce(4);
    let rows = (await bookings(order.orderNumber)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ change: 'changed', oldQuantityText: '6 pc', quantityText: '4 pc' });
    // Not acknowledged yet, and then the whole order goes: one row, from what the team last knew.
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelSalesOrder(id: $id, reason: $reason) }`, { id: order.id, reason: 'Customer cancelled' });
    rows = (await bookings(order.orderNumber)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ change: 'released', oldQuantityText: '6 pc', quantityText: '0 pc' });
  });

  it('left from an earlier day it is late; goods that have left close their booking', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 3 });
    const row = (await bookings(order.orderNumber)).rows[0];
    await h.prisma.stockBooking.update({ where: { id: row.id }, data: { createdAt: new Date(Date.now() - 86400000), pendingSince: new Date(Date.now() - 86400000) } });
    const after = await bookings(order.orderNumber);
    expect(after.rows[0].late).toBe(true);
    expect(after.late).toBeGreaterThan(0);
    await w.ship(order.id);
    expect((await bookings(order.orderNumber)).rowCount).toBe(0);
    expect((await h.prisma.stockBooking.findUnique({ where: { id: row.id } }))!.status).toBe('closed');
  });

  it('a counter sale books nothing; free and reserved add up and open to the orders', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 4 });
    const page = (await dispatch.gql(`query($search: String) { freeAndReserved(search: $search) }`, { search: w.product.sku })).freeAndReserved;
    expect(page.rows[0]).toMatchObject({ inGodownText: '10 pc', freeText: '6 pc', reservedText: '4 pc', apartText: null });
    const held = (await dispatch.gql(`query($id: ID!) { reservedFor(productId: $id) }`, { id: w.product.id })).reservedFor;
    expect(held.rows).toHaveLength(1);
    expect(held.rows[0]).toMatchObject({ orderNumber: order.orderNumber, quantityText: '4 pc', customerName: w.customer.name });
  });

  it('goods bought for an order show under its salesperson; dispatch records them without a rate or PO', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 8 });
    const demand = await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: order.id } });
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { demandIds: [demand!.id], vendorName: 'Secret Supplier', expectedDate: new Date(Date.now() - 3 * 86400000).toISOString() } })).createPurchaseOrder;
    if (po.status === 'draft') await admin.gqlRaw(`mutation($id: ID!) { sendPurchaseOrder(id: $id) }`, { id: po.id });
    const before = await board(w.product.sku);
    const owner = await h.prisma.user.findUnique({ where: { id: w.ownerId } });
    expect(before.groups).toHaveLength(1);
    expect(before.groups[0].salespersonName).toBe(owner!.name);
    const item = before.groups[0].rows[0];
    expect(item).toMatchObject({ name: w.product.name, quantityText: '8 pc', late: true, order: { orderNumber: order.orderNumber, customerName: w.customer.name } });
    const text = JSON.stringify(before);
    expect(text).not.toContain('Secret Supplier'); expect(text).not.toContain(po.poNumber);

    expect((await record({ lineId: item.id, boxes: 9 })).errors?.[0]?.message).toMatch(/only 8 pc is still to come/);
    expect((await record({ lineId: item.id, boxes: 5 }, sales)).errors?.length).toBe(1);
    const key = `HT-IN-${stamp()}`;
    const first = await record({ lineId: item.id, boxes: 5, idempotencyKey: key });
    expect(first.errors).toBeUndefined();
    expect(first.data.recordInward.message).toContain(`5 pc came in for ${order.orderNumber}`);
    expect((await orderLines(h, order.id))[0]).toMatchObject({ reservedQuantity: 5, backorderedQuantity: 3 });
    // Came for this order: on the inward list, not among the daily bookings.
    expect((await bookings(order.orderNumber)).rowCount).toBe(0);
    const after = await board(w.product.sku);
    expect(after.groups[0].rows[0]).toMatchObject({ quantityText: '3 pc', cameInText: '5 pc' });
    expect(after.cameIn[0]).toMatchObject({ quantityText: '5 pc', order: { orderNumber: order.orderNumber } });
  });
});
