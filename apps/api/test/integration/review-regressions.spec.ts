import { Harness, Session, World, stamp } from '../harness';
import { expectDemandsAgree, expectStockBooksAgree, orderLines, tileLine } from '../stock-helpers';

/**
 * Regressions for the independent review of the 29 Nov release.
 * - Purchase demand quantities have one meaning (common/demand-status.ts): after any mix of fills,
 *   moves, releases, reduces and PO changes, a line's demands not on a PO equal what it still waits
 *   for that no open PO covers (expectDemandsAgree).
 * - The same item in two rooms: each line counts its own reservations.
 * - Reducing a line down to what was delivered finishes the order.
 * - A salesperson sees only their own orders in the "who holds / who waits" lists and batch warnings.
 * - Two people changing the same stock at once get a plain answer, never a raw database error.
 * - Reduce-line money keeps the order's own pricing; deliver complete counts stock held at any godown;
 *   the order book's free-stock check asks only for the orders on screen.
 */
describe('review regressions: demand, two rooms, reduce, access, concurrency, money, dispatch', () => {
  let h: Harness; let admin: Session; let manager: Session; let owner: Session; let sales: Session;
  beforeAll(async () => {
    h = await Harness.boot();
    admin = await h.as('admin'); manager = await h.as('sales_manager'); owner = await h.as('owner'); sales = await h.as('sales');
  });
  afterAll(async () => { await h.close(); });

  const MOVE = `mutation($input: MoveOrderStockInput!) { moveOrderStock(input: $input) }`;
  const RELEASE = `mutation($input: ReleaseOrderStockInput!) { releaseOrderStock(input: $input) }`;
  const REDUCE = `mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`;
  const sum = (rows: any[]) => rows.reduce((t, r) => t + Number(r.quantity || 0), 0);
  const waitingOf = async (lineId: string) => sum(await h.prisma.reservation.findMany({ where: { salesOrderLineId: lineId, status: 'backordered' } }));
  const heldOf = async (lineId: string) => sum(await h.prisma.reservation.findMany({ where: { salesOrderLineId: lineId, status: 'reserved' } }));
  const demand = async (id: string) => (await h.prisma.purchaseDemand.findUnique({ where: { id } }))!;
  const demandOfLine = async (lineId: string) => {
    const rows = await h.prisma.reservation.findMany({ where: { salesOrderLineId: lineId }, orderBy: { createdAt: 'asc' } });
    return (await h.prisma.purchaseDemand.findFirst({ where: { sourceReservationId: { in: rows.map((r) => r.id) } }, orderBy: { createdAt: 'asc' } }))!;
  };
  const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(0.02);

  /** Stock books and purchase demands agree for these orders. */
  async function agree(productId: string, ...orderIds: string[]) {
    await expectStockBooksAgree(h, productId);
    for (const salesOrderId of orderIds) await expectDemandsAgree(h, { salesOrderId });
  }

  const manualGrn = (w: World, qty: number, o: { productId?: string; locationId?: string } = {}) => admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, {
    input: {
      vendorName: 'Harness vendor', locationId: o.locationId || w.location.id, reason: 'Review regression', idempotencyKey: `HT-RR-${stamp()}`,
      lines: JSON.stringify([{ productId: o.productId || w.product.id, receivedQuantity: qty, enteredUnitCost: 700, rateUom: 'PC' }]),
    },
  });
  async function buy(demandIds: string[]) {
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', demandIds } })).createPurchaseOrder;
    const lines = await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    return { id: po.id as string, lines };
  }
  const receivePo = (w: World, po: { id: string; lines: any[] }, qty: number) => admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, {
    input: { purchaseOrderId: po.id, locationId: w.location.id, idempotencyKey: `HT-RR-${stamp()}`, lines: JSON.stringify([{ purchaseOrderLineId: po.lines[0].id, receivedQuantity: qty, enteredUnitCost: 700, rateUom: 'PC' }]) },
  });
  const cancelPo = (id: string) => admin.gql(`mutation($id: ID!, $reason: String!) { cancelPurchaseOrder(id: $id, reason: $reason) }`, { id, reason: 'Supplier cannot supply' });
  const reduce = (lineId: string, newQuantity: number, reason = 'Customer changed the quantity') => manager.gql(REDUCE, { input: { salesOrderLineId: lineId, newQuantity, reason, idempotencyKey: `HT-RR-${stamp()}` } }).then((d) => d.reduceOrderLine);
  const move = (fromLineId: string, toLineId: string, quantity: number) => manager.gql(MOVE, { input: { fromSalesOrderLineId: fromLineId, toSalesOrderLineId: toLineId, quantity, reason: 'Counter sale', idempotencyKey: `HT-RR-${stamp()}` } }).then((d) => d.moveOrderStock);
  const release = (lineId: string, quantity: number) => manager.gql(RELEASE, { input: { salesOrderLineId: lineId, quantity, reason: 'Customer will collect later', idempotencyKey: `HT-RR-${stamp()}` } }).then((d) => d.releaseOrderStock);

  // ------------------------------------------------------------ blocker: one meaning for demand quantity

  it('10 ordered, 4 came in, reduce to 7: the line waits 3 and its open demand asks for 3', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 10, paymentMode: 'credit' });
    const [line] = await orderLines(h, order.id);
    const need = await demandOfLine(line.id);
    await manualGrn(w, 4);
    expect(await demand(need.id)).toMatchObject({ quantity: 6, status: 'open', receivedQuantity: 0 });
    expect((await demand(need.id)).metadata).toMatchObject({ allocatedQuantity: 4, originalQuantity: 10 });
    await agree(w.product.id, order.id);

    await reduce(line.id, 7);
    expect(await waitingOf(line.id)).toBe(3);
    expect(await demand(need.id)).toMatchObject({ quantity: 3, status: 'open' });
    await agree(w.product.id, order.id);

    const po = await buy([need.id]);
    expect(po.lines.map((row) => row.orderedQuantity)).toEqual([3]);
    await agree(w.product.id, order.id);
  });

  it('move 2 into a line that waits 6 after a part fill of 4: it waits 4 and its open demand asks for 4', async () => {
    const w = await h.world(admin, { stock: 2 });
    const holder = await w.directOrder({ qty: 2, paymentMode: 'credit' });
    const target = await w.directOrder({ qty: 10, paymentMode: 'credit' });
    const [hLine] = await orderLines(h, holder.id);
    const [tLine] = await orderLines(h, target.id);
    const need = await demandOfLine(tLine.id);
    await manualGrn(w, 4);
    expect(await waitingOf(tLine.id)).toBe(6);
    await agree(w.product.id, holder.id, target.id);

    await move(hLine.id, tLine.id, 2);
    expect(await waitingOf(tLine.id)).toBe(4);
    expect(await demand(need.id)).toMatchObject({ quantity: 4, status: 'open' });
    await agree(w.product.id, holder.id, target.id);
  });

  it('any mix of fills, release, move, reduce, PO, outside fill, PO cancel and receipt keeps demands equal to what waits', async () => {
    const w = await h.world(admin, { stock: 0 });
    const a = await w.directOrder({ qty: 10, paymentMode: 'credit' });
    const [aLine] = await orderLines(h, a.id);
    await agree(w.product.id, a.id);

    await manualGrn(w, 4); // a holds 4, waits 6
    expect({ held: await heldOf(aLine.id), waiting: await waitingOf(aLine.id) }).toEqual({ held: 4, waiting: 6 });
    await agree(w.product.id, a.id);

    await release(aLine.id, 2); // nobody else waits: 2 free, a waits 8
    expect({ held: await heldOf(aLine.id), waiting: await waitingOf(aLine.id) }).toEqual({ held: 2, waiting: 8 });
    await agree(w.product.id, a.id);

    const b = await w.directOrder({ qty: 5, paymentMode: 'credit' }); // takes the 2 free, waits 3
    const [bLine] = await orderLines(h, b.id);
    expect({ held: await heldOf(bLine.id), waiting: await waitingOf(bLine.id) }).toEqual({ held: 2, waiting: 3 });
    await agree(w.product.id, a.id, b.id);

    await move(aLine.id, bLine.id, 2); // a holds nothing, owed 2; b waits 1
    expect({ held: await heldOf(aLine.id), waiting: await waitingOf(aLine.id) }).toEqual({ held: 0, waiting: 10 });
    expect(await waitingOf(bLine.id)).toBe(1);
    await agree(w.product.id, a.id, b.id);

    await reduce(aLine.id, 5); // a waits 5: the owed 2 stay, ordinary waiting goes first
    expect(await waitingOf(aLine.id)).toBe(5);
    expect(sum(await h.prisma.reservation.findMany({ where: { salesOrderLineId: aLine.id, status: 'backordered', owed: true } }))).toBe(2);
    await agree(w.product.id, a.id, b.id);

    // The ordinary waiting of a goes on a PO.
    const ordinary = (await h.prisma.reservation.findFirst({ where: { salesOrderLineId: aLine.id, status: 'backordered', owed: false } }))!;
    const da = (await h.prisma.purchaseDemand.findFirst({ where: { sourceReservationId: ordinary.id } }))!;
    const po = await buy([da.id]);
    expect(po.lines.map((row) => row.orderedQuantity)).toEqual([ordinary.quantity]);
    await agree(w.product.id, a.id, b.id);

    // Stock from elsewhere: owed first, then the rest by the usual rule. A demand on a PO keeps its quantity.
    await manualGrn(w, 2);
    await agree(w.product.id, a.id, b.id);
    await manualGrn(w, 1);
    expect((await demand(da.id)).quantity).toBe(ordinary.quantity);
    await agree(w.product.id, a.id, b.id);

    // Off the PO again: the demand comes back to exactly what its row still waits for.
    await cancelPo(po.id);
    const rowNow = (await h.prisma.reservation.findUnique({ where: { id: ordinary.id } }))!;
    const daNow = await demand(da.id);
    expect({ quantity: daNow.quantity, orderedQuantity: daNow.orderedQuantity, status: daNow.status }).toEqual({ quantity: rowNow.quantity, orderedQuantity: 0, status: 'open' });
    await agree(w.product.id, a.id, b.id);

    // Bought again and received in full: a holds all it still needs.
    const again = await buy([da.id]);
    expect(again.lines.map((row) => row.orderedQuantity)).toEqual([rowNow.quantity]);
    await receivePo(w, again, rowNow.quantity);
    expect(await h.prisma.reservation.findUnique({ where: { id: ordinary.id } })).toMatchObject({ status: 'reserved' });
    expect((await demand(da.id)).status).toBe('allocated');
    await agree(w.product.id, a.id, b.id);
    expect((await heldOf(aLine.id)) + (await waitingOf(aLine.id))).toBe(5);
  });

  it('a PO cancelled after stock from elsewhere filled part of its order asks only for what still waits', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    const [line] = await orderLines(h, order.id);
    const need = await demandOfLine(line.id);
    const po = await buy([need.id]);
    await manualGrn(w, 2);
    expect(await demand(need.id)).toMatchObject({ quantity: 5, status: 'ordered' });
    expect(await waitingOf(line.id)).toBe(3);
    await agree(w.product.id, order.id);

    await cancelPo(po.id);
    expect(await demand(need.id)).toMatchObject({ quantity: 3, orderedQuantity: 0, status: 'open' });
    await agree(w.product.id, order.id);
    expect((await buy([need.id])).lines.map((row) => row.orderedQuantity)).toEqual([3]);
    await agree(w.product.id, order.id);
  });

  // ------------------------------------------------------------ major 2: same item in two rooms

  /** Order line rows against the line's own reservations, per room. */
  async function rooms(orderId: string) {
    const out: any[] = [];
    for (const l of await orderLines(h, orderId)) {
      const rs = await h.prisma.reservation.findMany({ where: { salesOrderLineId: l.id } });
      out.push({
        area: l.area, rowReserved: l.reservedQuantity, rowWaiting: l.backorderedQuantity,
        resReserved: sum(rs.filter((r) => r.status === 'reserved')), resWaiting: sum(rs.filter((r) => r.status === 'backordered')),
      });
    }
    return out;
  }
  const expectRoomsAgree = (rows: any[]) => {
    for (const row of rows) expect({ area: row.area, reserved: row.rowReserved, waiting: row.rowWaiting }).toEqual({ area: row.area, reserved: row.resReserved, waiting: row.resWaiting });
  };
  const detailLines = async (orderId: string) => ((await admin.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: orderId })).salesOrderDetail.lines as any[])
    .map((l) => ({ area: l.area, ready: l.ready, waiting: l.waiting }));

  it('two rooms, release on room 1: the stock goes to room 2 and each line shows its own', async () => {
    const w = await h.world(admin, { stock: 10 });
    const q = await w.createQuote([w.line({ qty: 10, area: 'Bathroom' }), w.line({ qty: 10, area: 'Kitchen' })]);
    const order = await w.convertQuote(q.id);
    const [bath] = await orderLines(h, order.id);
    expectRoomsAgree(await rooms(order.id));
    await agree(w.product.id, order.id);

    await release(bath.id, 10);
    await agree(w.product.id, order.id);
    const after = await rooms(order.id);
    expectRoomsAgree(after);
    expect(after.map((r) => ({ area: r.area, reserved: r.rowReserved, waiting: r.rowWaiting }))).toEqual([
      { area: 'Bathroom', reserved: 0, waiting: 10 }, { area: 'Kitchen', reserved: 10, waiting: 0 },
    ]);
    expect(await detailLines(order.id)).toEqual([{ area: 'Bathroom', ready: 0, waiting: 10 }, { area: 'Kitchen', ready: 10, waiting: 0 }]);
  });

  it('two rooms, PO bought for room 2 only: the receipt fills room 2 and the rows say room 2', async () => {
    const w = await h.world(admin, { stock: 0 });
    const q = await w.createQuote([w.line({ qty: 5, area: 'Bathroom' }), w.line({ qty: 5, area: 'Kitchen' })]);
    const order = await w.convertQuote(q.id);
    const [, kitchen] = await orderLines(h, order.id);
    const d2 = await demandOfLine(kitchen.id);
    const po = await buy([d2.id]);
    await agree(w.product.id, order.id);
    await receivePo(w, po, 5);
    await agree(w.product.id, order.id);
    const after = await rooms(order.id);
    expectRoomsAgree(after);
    expect(after.map((r) => ({ area: r.area, reserved: r.rowReserved, waiting: r.rowWaiting }))).toEqual([
      { area: 'Bathroom', reserved: 0, waiting: 5 }, { area: 'Kitchen', reserved: 5, waiting: 0 },
    ]);
    expect(await detailLines(order.id)).toEqual([{ area: 'Bathroom', ready: 0, waiting: 5 }, { area: 'Kitchen', ready: 5, waiting: 0 }]);
  });

  // ------------------------------------------------------------ major 3: reduce down to what was delivered

  it('4 ordered, 2 delivered, reduce to 2: the order and its dispatch job are delivered and leave the queue', async () => {
    const w = await h.world(admin, { stock: 2 });
    const order = await w.directOrder({ qty: 4, paymentMode: 'credit' });
    const { challan } = await w.ship(order.id);
    await w.deliver(challan.id);
    const [line] = await orderLines(h, order.id);
    expect(line.deliveredQuantity).toBe(2);
    await agree(w.product.id, order.id);

    const r = await reduce(line.id, 2, 'Rest not needed');
    expect(r.orderStatus).toBe('delivered');
    expect(r.message).toContain('the order is now delivered');
    const job = (await h.prisma.dispatchJob.findUnique({ where: { salesOrderId: order.id } }))!;
    expect({ order: (await w.order(order.id))!.status, job: job.status }).toEqual({ order: 'delivered', job: 'delivered' });
    expect(await h.prisma.reservation.count({ where: { salesOrderId: order.id, status: 'backordered' } })).toBe(0);
    expect(await h.prisma.purchaseDemand.count({ where: { sourceOrderId: order.id, status: { in: ['open', 'ordered', 'partial_received'] } } })).toBe(0);
    expect(await h.prisma.notification.count({ where: { type: 'work_dispatch', status: 'open', entityType: 'DispatchJob', entityId: job.id } })).toBe(0);
    await agree(w.product.id, order.id);
  });

  it('cancelling the last line still to send, the others delivered, finishes the order', async () => {
    const w = await h.world(admin, { stock: 2 });
    const other = await w.createProduct({ rate: 500 });
    const order = await w.directOrder({ lines: [w.line({ qty: 2 }), w.line({ qty: 3, productId: other.id, sku: other.sku, name: other.name, rate: 500 })], paymentMode: 'credit' });
    const { challan } = await w.ship(order.id);
    await w.deliver(challan.id);
    expect((await w.order(order.id))!.status).not.toBe('delivered');
    const waitingLine = (await orderLines(h, order.id)).find((l) => l.productId === other.id)!;
    const need = await demandOfLine(waitingLine.id);
    await reduce(waitingLine.id, 0, 'Customer bought it elsewhere');
    const job = (await h.prisma.dispatchJob.findUnique({ where: { salesOrderId: order.id } }))!;
    expect({ order: (await w.order(order.id))!.status, job: job.status }).toEqual({ order: 'delivered', job: 'delivered' });
    expect((await demand(need.id)).status).toBe('cancelled');
    await agree(w.product.id, order.id);
    await agree(other.id, order.id);
  });

  // ------------------------------------------------------------ major 4 / minor 6: sales access

  it('a salesperson sees only their own orders in the holder and waiting lists', async () => {
    const w = await h.world(admin, { stock: 5 });
    w.ownerId = sales.userId;
    const mineHeld = await w.directOrder({ qty: 2, paymentMode: 'credit' });
    w.ownerId = manager.userId;
    const otherHeld = await w.directOrder({ qty: 3, paymentMode: 'credit' });
    const otherWaiting = await w.directOrder({ qty: 2, paymentMode: 'credit' });
    w.ownerId = sales.userId;
    const mineWaiting = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    await agree(w.product.id, mineHeld.id, otherHeld.id, otherWaiting.id, mineWaiting.id);

    const ids = (rows: any[]) => rows.map((r: any) => r.salesOrderId);
    const holders = (await sales.gql(`query($id: ID!) { orderStockHolders(productId: $id) }`, { id: w.product.id })).orderStockHolders;
    const waiting = (await sales.gql(`query($id: ID!) { orderLinesWaitingFor(productId: $id) }`, { id: w.product.id })).orderLinesWaitingFor;
    const positions = (await sales.gql(`query($ids: [ID!]!) { orderStockPositions(productIds: $ids) }`, { ids: [w.product.id] })).orderStockPositions;
    expect(ids(holders)).toEqual([mineHeld.id]);
    expect(ids(waiting)).toEqual([mineWaiting.id]);
    expect(ids(positions[0].holders)).toEqual([mineHeld.id]);

    const all = (await manager.gql(`query($id: ID!) { orderStockHolders(productId: $id) }`, { id: w.product.id })).orderStockHolders;
    expect(ids(all).sort()).toEqual([mineHeld.id, otherHeld.id].sort());
    // Stores read who holds an item on the Inventory "Held for" panel (every order, read-only).
    const stores = (await (await h.as('inventory_manager')).gql(`query($id: ID!) { orderStockHolders(productId: $id) }`, { id: w.product.id })).orderStockHolders;
    expect(ids(stores).sort()).toEqual([mineHeld.id, otherHeld.id].sort());
    const allWaiting = (await manager.gql(`query($id: ID!) { orderLinesWaitingFor(productId: $id) }`, { id: w.product.id })).orderLinesWaitingFor;
    expect(ids(allWaiting).sort()).toEqual([mineWaiting.id, otherWaiting.id].sort());
  });

  it('batch warnings refuse a pick list that is not the order\'s own', async () => {
    const w = await h.world(admin, { stock: 0 });
    w.ownerId = manager.userId;
    await w.receiveGoods({ qty: 2 });
    await w.receiveGoods({ qty: 2 });
    const other = await w.directOrder({ qty: 4, paymentMode: 'credit' });
    const pick = (await admin.gql(`mutation($input: CreatePickListInput!) { createPickList(input: $input) }`, { input: { salesOrderId: other.id, locationId: w.location.id } })).createPickList;
    w.ownerId = sales.userId;
    await w.receiveGoods({ qty: 1 });
    const mine = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    await agree(w.product.id, other.id, mine.id);
    const QUERY = `query($o: ID!, $p: ID) { orderBatchWarnings(salesOrderId: $o, pickListId: $p) }`;
    const refused = await sales.gqlRaw(QUERY, { o: mine.id, p: pick.id });
    expect(refused.errors?.[0]?.message).toBe('That pick list is not for this order.');
    expect(refused.data?.orderBatchWarnings ?? null).toBeNull();
    const own = await admin.gqlRaw(QUERY, { o: other.id, p: pick.id });
    expect(own.errors).toBeUndefined();
    expect(Array.isArray(own.data.orderBatchWarnings)).toBe(true);
  });

  // ------------------------------------------------------------ major 5: concurrency

  it('two moves of the same 5 held to two orders at once: one wins, the other gets a plain answer', async () => {
    const w = await h.world(admin, { stock: 5 });
    const a = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    const b = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    const c = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    const [la] = await orderLines(h, a.id); const [lb] = await orderLines(h, b.id); const [lc] = await orderLines(h, c.id);
    const results = await Promise.all([
      manager.gqlRaw(MOVE, { input: { fromSalesOrderLineId: la.id, toSalesOrderLineId: lb.id, quantity: 5, reason: 'race 1', idempotencyKey: `HT-RR-${stamp()}` } }),
      owner.gqlRaw(MOVE, { input: { fromSalesOrderLineId: la.id, toSalesOrderLineId: lc.id, quantity: 5, reason: 'race 2', idempotencyKey: `HT-RR-${stamp()}` } }),
    ]);
    expect(results.filter((r) => !r.errors?.length)).toHaveLength(1);
    const loser = results.find((r) => r.errors?.length)!;
    expect(loser.errors![0].message).not.toMatch(/prisma|40001|serializ|Invalid/i);
    expect(sum(await h.prisma.reservation.findMany({ where: { salesOrderId: { in: [a.id, b.id, c.id] }, status: 'reserved' } }))).toBe(5);
    await agree(w.product.id, a.id, b.id, c.id);
  });

  it('the same move sent twice at once with one key moves once and both get the result', async () => {
    const w = await h.world(admin, { stock: 5 });
    const a = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    const b = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    const [la] = await orderLines(h, a.id); const [lb] = await orderLines(h, b.id);
    const input = { fromSalesOrderLineId: la.id, toSalesOrderLineId: lb.id, quantity: 2, reason: 'double click', idempotencyKey: `HT-RR-${stamp()}` };
    const results = await Promise.all([manager.gqlRaw(MOVE, { input }), manager.gqlRaw(MOVE, { input })]);
    expect(results.map((r) => r.errors?.[0]?.message || 'ok')).toEqual(['ok', 'ok']);
    expect(results.filter((r) => r.data?.moveOrderStock?.repeated)).toHaveLength(1);
    expect(sum(await h.prisma.reservation.findMany({ where: { salesOrderId: b.id, status: 'reserved' } }))).toBe(2);
    expect(await h.prisma.auditEvent.count({ where: { action: 'order.stock_moved_in', entityId: b.id } })).toBe(1);
    await agree(w.product.id, a.id, b.id);
  });

  // ------------------------------------------------------------ reduce-line money

  it('direct order (GST on top): 4 → 3 takes a quarter of that line off', async () => {
    const w = await h.world(admin, { stock: 20 });
    const other = await w.createProduct({ rate: 500 });
    await w.receiveGoods({ qty: 5, productId: other.id });
    const order = await w.directOrder({ lines: [w.line({ qty: 4 }), w.line({ qty: 2, productId: other.id, sku: other.sku, name: other.name, rate: 500 })], paymentMode: 'credit' });
    const before = (await w.order(order.id))!;
    const l1 = (await orderLines(h, order.id)).find((l) => l.productId === w.product.id)!;
    const r = await reduce(l1.id, 3, 'Customer needs 3');
    const after = (await w.order(order.id))!;
    near(Number(after.totalAmount), Number(before.totalAmount) - Number(l1.grossLineTotal) / 4);
    near(Number(r.newLineTotal), Number(r.oldLineTotal) * 0.75);
    await agree(w.product.id, order.id);
  });

  it('quote order with a 10% quote discount: 4 → 2 halves the order and the line', async () => {
    const w = await h.world(admin, { stock: 20 });
    const q = (await admin.gql(`mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id } }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, title: `RR ${stamp()}`, lines: JSON.stringify([w.line({ qty: 4 })]), discountPercent: 10 },
    })).createQuote;
    const order = await w.convertQuote(q.id);
    const before = (await w.order(order.id))!;
    const [l1] = await orderLines(h, order.id);
    await reduce(l1.id, 2, 'Half');
    const after = (await w.order(order.id))!;
    const [l1After] = await orderLines(h, order.id);
    near(Number(after.totalAmount), Number(before.totalAmount) / 2);
    near(Number(l1After.grossLineTotal), Number(l1.grossLineTotal) / 2);
    await agree(w.product.id, order.id);
  });

  // ------------------------------------------------------------ minor 7: deliver complete, two godowns

  it('deliver complete with all stock held in two godowns: the first godown\'s challan needs no override', async () => {
    const w = await h.world(admin, { stock: 3 });
    const second = await w.createLocation();
    await w.receiveGoods({ qty: 2, locationId: second.id });
    const order = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    await manager.gql(`mutation($id: ID!, $value: Boolean!, $reason: String) { setOrderDeliverComplete(salesOrderId: $id, value: $value, reason: $reason) }`, { id: order.id, value: true, reason: 'One site, one delivery' });
    await agree(w.product.id, order.id);
    const first = await w.pick(order.id);
    expect((await w.challan(order.id, first.id)).status).toBe('pending');
    const other = await w.pick(order.id, { locationId: second.id });
    expect((await w.challan(order.id, other.id)).status).toBe('pending');
    expect(await h.prisma.auditEvent.count({ where: { entityId: order.id, action: 'order.deliver_complete_override' } })).toBe(0);
    await agree(w.product.id, order.id);
  });

  it('deliver complete with everything in one godown: a challan for part of the pick still needs the owner', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 10, paymentMode: 'credit' });
    await manager.gql(`mutation($id: ID!, $value: Boolean!, $reason: String) { setOrderDeliverComplete(salesOrderId: $id, value: $value, reason: $reason) }`, { id: order.id, value: true, reason: 'One truck to the site' });
    const pick = await w.pick(order.id);
    const job = (await h.prisma.dispatchJob.findUnique({ where: { salesOrderId: order.id } }))!;
    const partChallan = (s: Session, extra: any = {}) => s.gqlRaw(`mutation($input: CreateChallanInput!) { createChallan(input: $input) { id status } }`, {
      input: {
        jobId: job.id, salesOrderId: order.id, pickListId: pick.id, lines: JSON.stringify([{ pickLineId: pick.lines[0].id, dispatchQty: 3 }]),
        driverName: 'Harness driver', driverPhone: '9000000001', vehicleNo: 'GJ-00-HT', packages: 1, ...extra,
      },
    });
    const refused = await partChallan(await h.as('dispatch_ops'));
    expect(refused.errors?.[0]?.message).toBe(`${order.orderNumber} is set to deliver complete only. Held here but not on this challan: ${w.product.sku} 7 pc. An owner can override.`);
    expect((await partChallan(await h.as('dispatch_ops'), { overrideDeliverComplete: { reason: 'Site asked' } })).errors?.[0]?.message).toContain('Only an owner');
    expect(await h.prisma.dispatchChallan.count({ where: { salesOrderId: order.id } })).toBe(0);
    const allowed = await partChallan(owner, { overrideDeliverComplete: { reason: 'Site wants 3 today' } });
    expect(allowed.errors).toBeUndefined();
    expect(await h.prisma.auditEvent.count({ where: { entityId: order.id, action: 'order.deliver_complete_override' } })).toBe(1);
    await agree(w.product.id, order.id);
  });

  it('deliver complete with one piece still waiting: the message names only the piece not held', async () => {
    const w = await h.world(admin, { stock: 3 });
    const second = await w.createLocation();
    await w.receiveGoods({ qty: 2, locationId: second.id });
    const order = await w.directOrder({ qty: 6, paymentMode: 'credit' });
    await manager.gql(`mutation($id: ID!, $value: Boolean!, $reason: String) { setOrderDeliverComplete(salesOrderId: $id, value: $value, reason: $reason) }`, { id: order.id, value: true, reason: 'One site, one delivery' });
    const pick = await w.pick(order.id);
    const job = (await h.prisma.dispatchJob.findUnique({ where: { salesOrderId: order.id } }))!;
    const refused = await admin.gqlRaw(`mutation($input: CreateChallanInput!) { createChallan(input: $input) { id status } }`, {
      input: { jobId: job.id, salesOrderId: order.id, pickListId: pick.id, driverName: 'Harness driver', driverPhone: '9000000001', vehicleNo: 'GJ-00-HT', packages: 1 },
    });
    expect(refused.errors?.[0]?.message).toBe(`${order.orderNumber} is set to deliver complete only. Not ready: ${w.product.sku} 1 pc. An owner can override.`);
    await agree(w.product.id, order.id);
  });

  // ------------------------------------------------------------ minor 9: order book free-stock check

  /** 200 waiting with 150 free on the shelf: the stuck state the repair run exists for. */
  async function stuckOrder(w: World, qty = 200, free = 150, productId?: string) {
    const lines = productId ? [w.line({ qty, productId })] : undefined;
    const order = await w.directOrder(lines ? { lines, paymentMode: 'credit' } : { qty, paymentMode: 'credit' });
    await h.prisma.reservation.updateMany({ where: { salesOrderId: order.id, status: 'backordered' }, data: { status: 'test_hidden' } });
    await w.receiveGoods({ qty: free, productId });
    await h.prisma.reservation.updateMany({ where: { salesOrderId: order.id, status: 'test_hidden' }, data: { status: 'backordered' } });
    return order;
  }

  it('free stock, order waiting: only the orders asked for, and items whose free stock can fill nothing are skipped', async () => {
    const w1 = await h.world(admin, { stock: 0 });
    const w2 = await h.world(admin, { stock: 0 });
    const a = await stuckOrder(w1);
    const b = await stuckOrder(w2);
    const FREE = `query($ids: [ID!], $productId: ID) { waitingOrdersWithFreeStock(salesOrderIds: $ids, productId: $productId, take: 500) }`;
    const onlyA = (await admin.gql(FREE, { ids: [a.id] })).waitingOrdersWithFreeStock;
    expect(onlyA.map((r: any) => r.salesOrderId)).toEqual([a.id]);
    expect(onlyA[0]).toMatchObject({ productId: w1.product.id, waitingQuantity: 200, freeQuantity: 150, canFillQuantity: 150 });
    const both = (await admin.gql(FREE, { ids: [a.id, b.id] })).waitingOrdersWithFreeStock;
    expect(both.map((r: any) => r.salesOrderId).sort()).toEqual([a.id, b.id].sort());
    expect((await admin.gql(FREE, { ids: [] })).waitingOrdersWithFreeStock).toEqual([]);

    // A box-only tile with fewer loose pieces free than a box: nothing can fill, so it is not listed.
    const tileSku = `HT-TILE-${stamp()}`;
    const tile = (await admin.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name } }`, {
      input: {
        sku: tileSku, internalCode: tileSku, name: `Harness tile ${tileSku}`, category: 'Tiles', brand: 'Harness', finish: 'Glossy',
        unit: 'BOX', baseUom: 'PC', purchaseUom: 'BOX', salesUom: 'BOX', piecesPerPack: 10, allowLoose: false,
        defaultMrpInclusive: 590, defaultNrpInclusive: 500, floorPriceInclusive: 400, priceRateBasis: 'PIECE', priceUom: 'PC', mrpSource: 'MANUAL', taxClass: 'GST_18',
      },
    })).createProduct;
    const tileOrder = await w1.directOrder({
      lines: [tileLine(w1, { ...tile, piecesPerPack: 10 }, 2) as any],
      paymentMode: 'credit',
    });
    await h.prisma.reservation.updateMany({ where: { salesOrderId: tileOrder.id, status: 'backordered' }, data: { status: 'test_hidden' } });
    await w1.receiveGoods({ qty: 5, productId: tile.id });
    await h.prisma.reservation.updateMany({ where: { salesOrderId: tileOrder.id, status: 'test_hidden' }, data: { status: 'backordered' } });
    expect((await admin.gql(FREE, { ids: [tileOrder.id] })).waitingOrdersWithFreeStock).toEqual([]);
    expect((await admin.gql(FREE, { ids: null, productId: tile.id })).waitingOrdersWithFreeStock).toEqual([]);
  });
});
