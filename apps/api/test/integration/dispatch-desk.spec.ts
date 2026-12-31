import { Harness, Session, World, stamp } from '../harness';
import { cancelChallan, createBoxedTile, expectDemandsAgree, expectStockBooksAgree, failDelivery, lotsAt, orderLines, sumBy, tileLine } from '../stock-helpers';

/** The dispatch desk (plan of 23 Dec 2026, section 3): loads, part quantities, pickup, shades, part deliveries. */
describe('dispatch desk', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await setRule({ mixedShadeOwnerOnly: false, showBalanceOnSlip: true }); await h.close(); });

  const VEHICLE = { transportMode: 'own_vehicle', vehicleNumber: 'GJ 05 XX 0101', driverName: 'Driver One' };
  const SIGNED = { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true };
  const setRule = async (data: Record<string, any>) => {
    const row = await h.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' } });
    if (row) await h.prisma.appSetting.update({ where: { id: row.id }, data });
  };
  const desk = async (vars: Record<string, any> = {}, s = admin) => (await s.gql(`query($stage: String, $search: String, $ownerId: String, $area: String, $goods: String, $locationId: String, $waitingDays: Float, $moneyDue: Boolean, $completeOnly: Boolean, $salesOrderId: String, $page: Float, $pageSize: Float) {
    dispatchDesk(stage: $stage, search: $search, ownerId: $ownerId, area: $area, goods: $goods, locationId: $locationId, waitingDays: $waitingDays, moneyDue: $moneyDue, completeOnly: $completeOnly, salesOrderId: $salesOrderId, page: $page, pageSize: $pageSize)
  }`, vars)).dispatchDesk;
  const LOAD = `mutation($input: MakeDispatchLoadInput!) { makeDispatchLoad(input: $input) }`;
  const loadRaw = (input: Record<string, any>, s = admin) => s.gqlRaw(LOAD, { input: { idempotencyKey: `HT-LOAD-${stamp()}`, ...VEHICLE, ...input } });
  const load = async (input: Record<string, any>, s = admin) => {
    const r = await loadRaw(input, s);
    if (r.errors?.length) throw new Error(r.errors.map((e: any) => e.message).join('; '));
    return r.data.makeDispatchLoad;
  };
  const refused = async (input: Record<string, any>, s = admin) => String((await loadRaw(input, s)).errors?.[0]?.message || '');
  const left = (ids: string[]) => admin.gqlRaw(`mutation($ids: [ID!]!) { markSlipsLeft(ids: $ids) }`, { ids });
  const deliver = (ids: string[], proof: any = SIGNED) => admin.gqlRaw(`mutation($ids: [ID!]!, $proof: ConfirmDeliveryInput!) { confirmDeliveries(ids: $ids, proof: $proof) }`, { ids, proof });
  const partDelivery = (id: string, lines: any[], reason = 'Broken on the way', proof: any = SIGNED) => admin.gqlRaw(
    `mutation($id: ID!, $lines: [PartDeliveryLineInput!]!, $reason: String!, $proof: ConfirmDeliveryInput!) { confirmPartDelivery(id: $id, lines: $lines, reason: $reason, proof: $proof) }`, { id, lines, reason, proof });
  const line = async (orderId: string, index = 0) => (await orderLines(h, orderId))[index];
  const slipLines = (challanId: string) => h.prisma.dispatchLine.findMany({ where: { challanId }, orderBy: { createdAt: 'asc' } });
  /** Tiles received in boxes with a shade written on the box (null: nothing written, as old stock). */
  const receiveTiles = async (w: World, tile: { id: string }, boxes: number, shade: string | null, locationId = w.location.id) => {
    const before = new Set((await h.prisma.inventoryLot.findMany({ where: { productId: tile.id }, select: { id: true } })).map((lot) => lot.id));
    await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, {
      input: { vendorName: 'Harness tiles', locationId, reason: 'Desk test', idempotencyKey: `HT-TG-${stamp()}`, lines: JSON.stringify([{ productId: tile.id, boxes, enteredUnitCost: 400, rateUom: 'PC', ...(shade ? { shade } : { shadeNotMarked: true }) }]) },
    });
    const lot = (await h.prisma.inventoryLot.findMany({ where: { productId: tile.id } })).find((row) => !before.has(row.id))!;
    // Stock from before 23 Dec 2026 has neither a shade nor "not marked": that is how the migration left it.
    await h.prisma.inventoryLot.update({ where: { id: lot.id }, data: shade ? { shade, shadeNotMarked: false } : { shade: null, shadeNotMarked: false } });
    return lot.id;
  };
  const money = async (orderId: string) => (await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id: orderId })).orderMoney;

  it('one vehicle for two customers: a slip each, part quantities, one load; the rest stays ready', async () => {
    const a = await h.world(admin, { stock: 10 }); const b = await h.world(admin, { stock: 5 });
    const one = await a.directOrder({ qty: 6 }); const two = await b.directOrder({ qty: 5 });
    const row = (await desk({ search: a.customer.name })).rows[0];
    expect(row).toMatchObject({ salesOrderId: one.id, salesperson: { id: (await a.order(one.id))!.ownerId } });
    expect(row.due).toBe((await money(one.id)).balance);
    expect(row.lines[0]).toMatchObject({ ordered: { quantity: 6 }, sent: { quantity: 0 }, onSlips: { quantity: 0 }, ready: { quantity: 6 }, toCome: { quantity: 0 }, step: 1 });

    const made = await load({ leavesNow: false, orders: [
      { salesOrderId: one.id, lines: [{ salesOrderLineId: (await line(one.id)).id, quantity: 4 }] },
      { salesOrderId: two.id, lines: [{ salesOrderLineId: (await line(two.id)).id, quantity: 5 }] },
    ] });
    expect(made.slips).toHaveLength(2);
    const slips = await h.prisma.dispatchChallan.findMany({ where: { loadId: made.id } });
    expect(slips.map((s) => [s.status, s.vehicleNumber])).toEqual([['pending', 'GJ 05 XX 0101'], ['pending', 'GJ 05 XX 0101']]);
    expect((await desk({ search: a.customer.name })).rows[0].lines[0]).toMatchObject({ onSlips: { quantity: 4 }, ready: { quantity: 2 } });
    expect(await expectStockBooksAgree(h, a.product.id)).toMatchObject({ onHand: 10, reserved: 6 }); // nothing leaves before the vehicle does

    const loading = await desk({ stage: 'loading', search: 'GJ 05 XX 0101' });
    const trip = loading.rows.find((t: any) => t.loadId === made.id);
    expect(trip).toMatchObject({ vehicleNumber: 'GJ 05 XX 0101', otherSlips: 0 });
    expect(trip.slips).toHaveLength(2);
    // A search for one customer still shows the whole vehicle; the count stays what was found.
    const found = await desk({ stage: 'loading', search: a.customer.name });
    expect([found.counts.loading, found.rows[0].slips.length]).toEqual([1, 2]);

    const ids = made.slips.map((s: any) => s.id);
    expect((await left(ids)).errors).toBeUndefined();
    expect((await left(ids)).errors).toBeUndefined(); // pressed twice: nothing moves again
    expect(await expectStockBooksAgree(h, a.product.id)).toMatchObject({ onHand: 6, reserved: 2 });
    expect(await expectStockBooksAgree(h, b.product.id)).toMatchObject({ onHand: 0, reserved: 0 });
    expect((await h.prisma.dispatchLoad.findUnique({ where: { id: made.id } }))!.leftAt).toBeTruthy();
    expect((await line(one.id)).dispatchedQuantity).toBe(4);

    // With no signed copy nothing is delivered. The driver's copy alone is enough.
    expect((await deliver(ids, { proofType: 'signed_challan', partyChallanSigned: false, driverChallanSigned: false })).errors?.length).toBe(1);
    expect((await h.prisma.dispatchChallan.findMany({ where: { id: { in: ids } } })).every((s) => s.status === 'dispatched')).toBe(true);
    expect((await deliver(ids, { proofType: 'signed_challan', driverChallanSigned: true })).errors).toBeUndefined();
    expect(((await h.prisma.dispatchChallan.findUnique({ where: { id: ids[0] } }))!.proof as any)).toMatchObject({ partyChallanSigned: false, driverChallanSigned: true });
    expect((await line(two.id)).deliveredQuantity).toBe(5);
    expect((await b.order(two.id))!.status).toBe('delivered');
    expect((await a.order(one.id))!.status).toBe('open');
  });

  it('all slips or none: one wrong line leaves nothing behind; the same key makes one load', async () => {
    const a = await h.world(admin, { stock: 4 }); const b = await h.world(admin, { stock: 4 });
    const one = await a.directOrder({ qty: 4 }); const two = await b.directOrder({ qty: 4 });
    const good = { salesOrderId: one.id, lines: [{ salesOrderLineId: (await line(one.id)).id, quantity: 4 }] };
    expect(await refused({ orders: [good, { salesOrderId: two.id, lines: [{ salesOrderLineId: (await line(two.id)).id, quantity: 9 }] }] })).toMatch(/only 4 pc is left to send/);
    expect(await h.prisma.dispatchChallan.count({ where: { salesOrderId: { in: [one.id, two.id] } } })).toBe(0);
    expect(await h.prisma.pickList.count({ where: { salesOrderId: one.id } })).toBe(0);
    expect(await expectStockBooksAgree(h, a.product.id)).toMatchObject({ onHand: 4, reserved: 4 });

    const input = { idempotencyKey: `HT-SAME-${stamp()}`, orders: [good] };
    const [x, y] = await Promise.all([load(input), load(input)]);
    expect(x.id).toBe(y.id);
    expect((await load(input)).id).toBe(x.id);
    expect(await h.prisma.dispatchChallan.count({ where: { salesOrderId: one.id } })).toBe(1);
    expect(await expectStockBooksAgree(h, a.product.id)).toMatchObject({ onHand: 0, reserved: 0 });
  });

  it('two people loading the same goods: one wins, the other is told plainly', async () => {
    const w = await h.world(admin, { stock: 3 });
    const order = await w.directOrder({ qty: 3 });
    const orders = [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await line(order.id)).id, quantity: 3 }] }];
    const results = await Promise.all([loadRaw({ orders }), loadRaw({ orders, vehicleNumber: 'GJ 05 XX 0202' })]);
    const failed = results.filter((r) => r.errors?.length);
    expect(failed).toHaveLength(1);
    expect(failed[0].errors![0].message).toMatch(/left to send|Someone else is loading/);
    expect(await h.prisma.dispatchChallan.count({ where: { salesOrderId: order.id } })).toBe(1);
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 0, reserved: 0 });
  });

  it('transport: vehicle number, transporter name and one customer per pickup are checked before anything moves', async () => {
    const a = await h.world(admin, { stock: 2 }); const b = await h.world(admin, { stock: 2 });
    const one = await a.directOrder({ qty: 2 }); const two = await b.directOrder({ qty: 2 });
    const rowOf = async (id: string) => ({ salesOrderId: id, lines: [{ salesOrderLineId: (await line(id)).id, quantity: 2 }] });
    const orders = [await rowOf(one.id), await rowOf(two.id)];
    expect(await refused({ orders, vehicleNumber: '' })).toMatch(/vehicle number/);
    expect(await refused({ orders, transportMode: 'transporter' })).toMatch(/transporter's name/);
    expect(await refused({ orders, transportMode: 'self_pickup' })).toMatch(/one customer/);
    expect(await h.prisma.pickList.count({ where: { salesOrderId: { in: [one.id, two.id] } } })).toBe(0);
    const made = await load({ orders, transportMode: 'transporter', transporterName: 'Fast Movers', freightCost: 1250.5, loadingCost: 200, leavesNow: false });
    const saved = (await h.prisma.dispatchLoad.findUnique({ where: { id: made.id } }))!;
    expect([Number(saved.freightCost), Number(saved.loadingCost), saved.transporterName]).toEqual([1250.5, 200, 'Fast Movers']);

    // The vehicle changes for the whole load, never for one slip of it, and not after it left.
    const ids = made.slips.map((s: any) => s.id);
    const change = (some: string[], input: any) => admin.gqlRaw(`mutation($ids: [ID!]!, $input: LoadTransportInput!) { changeLoadTransport(ids: $ids, input: $input) }`, { ids: some, input });
    expect((await change([ids[0]], { ...VEHICLE, vehicleNumber: 'GJ 05 XX 0909' })).errors?.[0]?.message).toMatch(/every slip of this load/);
    expect((await change(ids, { ...VEHICLE, vehicleNumber: 'GJ 05 XX 0909', freightCost: 900 })).errors).toBeUndefined();
    expect((await h.prisma.dispatchChallan.findMany({ where: { id: { in: ids } } })).map((s) => [s.vehicleNumber, s.transporterName])).toEqual([['GJ 05 XX 0909', null], ['GJ 05 XX 0909', null]]);
    await left(ids);
    expect((await change(ids, VEHICLE)).errors?.[0]?.message).toMatch(/already left/);
  });

  it('customer pickup: no vehicle, handed over now with the customer signature only', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 5 });
    const id = (await line(order.id)).id;
    const now = await load({ transportMode: 'self_pickup', vehicleNumber: undefined, driverName: undefined, collectedBy: 'Site person', orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 2 }] }] });
    const slip = (await h.prisma.dispatchChallan.findUnique({ where: { id: now.slips[0].id } }))!;
    expect(slip).toMatchObject({ status: 'delivered', transportMode: 'self_pickup', vehicleNumber: null, driverName: 'Site person' });
    expect(slip.proof).toMatchObject({ partyChallanSigned: true, driverChallanSigned: false, receivedByName: 'Site person' });
    expect(await line(order.id)).toMatchObject({ dispatchedQuantity: 2, deliveredQuantity: 2 });

    const later = await load({ transportMode: 'self_pickup', vehicleNumber: undefined, leavesNow: false, orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 3 }] }] });
    expect(later.slips[0].status).toBe('pending');
    expect((await deliver([later.slips[0].id], { proofType: 'signed_challan', partyChallanSigned: false })).errors?.[0]?.message).toMatch(/signed by the customer/);
    expect((await deliver([later.slips[0].id], { proofType: 'signed_challan', partyChallanSigned: true })).errors).toBeUndefined();
    expect((await w.order(order.id))!.status).toBe('delivered');
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 0, reserved: 0 });
  });

  it('box tiles: full boxes only, over two godowns, one slip per godown', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await createBoxedTile(w, 4);
    const second = await w.createLocation();
    const lotA = await receiveTiles(w, tile, 3, 'A1');
    const lotB = await receiveTiles(w, tile, 3, 'A1', second.id);
    const order = await w.directOrder({ lines: [tileLine(w, tile, 5)] });
    const id = (await line(order.id)).id;
    const row = (await desk({ salesOrderId: order.id })).rows[0].lines[0];
    expect(row).toMatchObject({ step: 4, piecesPerBox: 4, soldBy: 'BOX', isTile: true, ready: { quantity: 20, text: '5 Box' } });
    expect(sumBy(row.batches, (b: any) => b.quantity)).toBe(20);
    expect(row.batches.every((b: any) => b.shade === 'A1')).toBe(true);
    expect(await refused({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 6 }] }] })).toMatch(/full boxes of 4/);
    // 16 pieces are whole boxes together, though each godown's part is not.
    const made = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 16, batches: [{ lotId: lotA, locationId: w.location.id, quantity: 10 }, { lotId: lotB, locationId: second.id, quantity: 6 }] }] }] });
    expect(made.slips).toHaveLength(2);
    expect((await line(order.id)).dispatchedQuantity).toBe(4);
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 8, reserved: 4 });
    expect((await lotsAt(h, tile.id, second.id))[0].onHand).toBe(6);
  });

  it('two shades of one item need a reason; the reason is kept; "owner only" holds; an unwritten shade is only noted', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await createBoxedTile(w, 2);
    await receiveTiles(w, tile, 3, '12'); await receiveTiles(w, tile, 2, '04');
    const order = await w.directOrder({ lines: [tileLine(w, tile, 5)] });
    const id = (await line(order.id)).id;
    const all = { salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 10 }] };
    expect(await refused({ orders: [all] })).toMatch(/two shades would go for .*Shade 04 and Shade 12/);
    expect(await h.prisma.dispatchChallan.count({ where: { salesOrderId: order.id } })).toBe(0);

    // Three boxes fit in one shade: the batch choice keeps to it. The other shade later is asked about.
    await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 6 }] }] });
    expect(new Set((await h.prisma.dispatchLine.findMany({ where: { salesOrderId: order.id }, include: { lot: true } })).map((l) => l.lot!.shade))).toEqual(new Set(['12']));
    expect((await desk({ salesOrderId: order.id })).rows[0].lines[0]).toMatchObject({ sentShades: ['12'], ready: { quantity: 4 } });
    const rest = { salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 4 }] };
    expect(await refused({ orders: [rest] })).toMatch(/two shades/);

    await setRule({ mixedShadeOwnerOnly: true });
    const dispatchUser = await h.as('dispatch_ops');
    const reason = 'Customer saw both and agreed';
    expect(await refused({ orders: [{ ...rest, mixedShadeReason: reason }] }, dispatchUser)).toMatch(/Only an owner can allow it/);
    await setRule({ mixedShadeOwnerOnly: false });
    const made = await load({ orders: [{ ...rest, mixedShadeReason: reason }] }, dispatchUser);
    const use = await h.prisma.reasonUse.findFirst({ where: { use: 'mixed_shades', entityId: made.slips[0].id } });
    expect(use).toMatchObject({ label: reason, actorUserId: dispatchUser.userId });
    expect(use!.reasonCodeId).toBeTruthy();
    expect(await h.prisma.auditEvent.count({ where: { action: 'order.mixed_shades_sent', entityId: order.id } })).toBe(1);

    const other = await createBoxedTile(w, 2);
    await receiveTiles(w, other, 1, '7'); await receiveTiles(w, other, 1, null);
    const plain = await w.directOrder({ lines: [tileLine(w, other, 2)] });
    const sent = await load({ orders: [{ salesOrderId: plain.id, lines: [{ salesOrderLineId: (await line(plain.id)).id, quantity: 4 }] }] });
    expect(sent.unsureShades).toHaveLength(1);
  });

  it('swapping a held batch changes only which batch is held', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await createBoxedTile(w, 2);
    const oldLot = await receiveTiles(w, tile, 2, '12');
    const order = await w.directOrder({ lines: [tileLine(w, tile, 2)] });
    const newLot = await receiveTiles(w, tile, 3, '04');
    const id = (await line(order.id)).id;
    const choices = (await admin.gql(`query($id: ID!) { dispatchBatchChoices(salesOrderLineId: $id) }`, { id })).dispatchBatchChoices;
    expect(choices).toEqual([expect.objectContaining({ lotId: newLot, shade: '04', quantity: 6 })]);
    const swap = (quantity: number) => admin.gqlRaw(`mutation($input: SwapHeldBatchInput!) { swapHeldBatch(input: $input) }`, { input: { salesOrderLineId: id, fromLotId: oldLot, toLotId: newLot, locationId: w.location.id, quantity } });
    expect((await swap(20)).errors?.[0]?.message).toMatch(/Only/);
    expect((await swap(4)).errors).toBeUndefined();
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 10, reserved: 4, available: 6 });
    const held = await h.prisma.lotReservation.findMany({ where: { salesOrderLineId: id, status: 'reserved' } });
    expect(held.map((row) => [row.lotId, row.quantity])).toEqual([[newLot, 4]]);
    await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 4 }] }] });
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 6, reserved: 0 });
  });

  it('not all delivered: good pieces are held again, broken ones set aside, the order still owes them and the money does not move', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 10 });
    const id = (await line(order.id)).id;
    const before = await money(order.id);
    const made = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 10 }] }] });
    const slip = made.slips[0].id;
    const dl = (await slipLines(slip))[0];
    expect((await partDelivery(slip, [{ dispatchLineId: dl.id, cameBackGood: 8, cameBackDamaged: 3 }])).errors?.[0]?.message).toMatch(/only 10 went out/);
    expect((await partDelivery(slip, [{ dispatchLineId: dl.id, cameBackGood: 10 }])).errors?.[0]?.message).toMatch(/Delivery failed/);
    expect((await partDelivery(slip, [{ dispatchLineId: dl.id, cameBackGood: 0 }])).errors?.[0]?.message).toMatch(/Enter what came back/);
    expect((await partDelivery(slip, [{ dispatchLineId: dl.id, cameBackGood: 1 }], '')).errors?.[0]?.message).toMatch(/Choose why/);
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 0 });

    expect((await partDelivery(slip, [{ dispatchLineId: dl.id, cameBackGood: 3, cameBackDamaged: 1 }])).errors).toBeUndefined();
    expect((await partDelivery(slip, [{ dispatchLineId: dl.id, cameBackGood: 3, cameBackDamaged: 1 }])).errors).toBeUndefined(); // pressed twice
    const rows = await slipLines(slip);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === dl.id)).toMatchObject({ status: 'delivered', packedQuantity: 6, dispatchedQuantity: 6, deliveredQuantity: 6, returnedQuantity: 0, cameBackGood: 0, cameBackDamaged: 0 });
    expect(rows.find((row) => row.id !== dl.id)).toMatchObject({ status: 'returned', dispatchedQuantity: 4, deliveredQuantity: 0, returnedQuantity: 0, cameBackGood: 3, cameBackDamaged: 1 });
    expect((await desk({ stage: 'delivered', salesOrderId: order.id })).rows[0].items).toEqual([expect.objectContaining({ quantity: 10, text: '10 pc', cameBackText: '3 pc came back, 1 pc broken' })]);
    expect(await line(order.id)).toMatchObject({ orderedQuantity: 10, dispatchedQuantity: 6, deliveredQuantity: 6, returnedQuantity: 0, reservedQuantity: 3, backorderedQuantity: 1 });
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 4, reserved: 3, damaged: 1, available: 0 });
    await expectDemandsAgree(h, { salesOrderId: order.id });
    expect((await w.order(order.id))!.status).toBe('open');
    expect(await h.prisma.reasonUse.findFirst({ where: { use: 'delivery_short', entityId: slip } })).toMatchObject({ label: 'Broken on the way' });
    const after = await money(order.id);
    expect([after.bill, after.balance]).toEqual([before.bill, before.balance]);

    // The good ones go again at once; the broken one when new stock comes.
    expect((await desk({ salesOrderId: order.id })).rows[0].lines[0]).toMatchObject({ sent: { quantity: 6 }, ready: { quantity: 3 }, toCome: { quantity: 1 } });
    await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 3 }] }] });
    await w.receiveGoods({ qty: 1 });
    const last = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 1 }] }] });
    const ids = (await h.prisma.dispatchChallan.findMany({ where: { salesOrderId: order.id, status: 'dispatched' } })).map((row) => row.id);
    expect(ids).toContain(last.slips[0].id);
    await deliver(ids);
    expect(await line(order.id)).toMatchObject({ dispatchedQuantity: 10, deliveredQuantity: 10 });
    expect((await w.order(order.id))!.status).toBe('delivered');
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 1, reserved: 0, damaged: 1 });
  });

  it('not all delivered on an order made from a quote, over two batches and part boxes: the books and the order agree', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await createBoxedTile(w, 4);
    await receiveTiles(w, tile, 1, 'A'); await receiveTiles(w, tile, 2, 'A');
    const quote = await w.createQuote([tileLine(w, tile, 3) as any]);
    const order = await w.convertQuote(quote.id);
    const id = (await line(order.id)).id;
    const made = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 12 }] }] });
    const lines = await slipLines(made.slips[0].id);
    expect(lines).toHaveLength(2);
    const small = lines.find((l) => l.packedQuantity === 4)!; const big = lines.find((l) => l.packedQuantity === 8)!;
    expect((await partDelivery(made.slips[0].id, [{ dispatchLineId: small.id, cameBackDamaged: 4 }, { dispatchLineId: big.id, cameBackGood: 3 }])).errors).toBeUndefined();
    expect(await line(order.id)).toMatchObject({ dispatchedQuantity: 1, deliveredQuantity: 1 }); // 5 pieces are one whole box
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 7, reserved: 3, damaged: 4 });
    const row = (await desk({ salesOrderId: order.id })).rows[0].lines[0];
    expect(row).toMatchObject({ sent: { quantity: 5 }, ready: { quantity: 3 }, toCome: { quantity: 4 } });
    await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 3 }] }] });
    expect(await line(order.id)).toMatchObject({ dispatchedQuantity: 2 });
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 4, reserved: 0, damaged: 4 });
  });

  it('goods bought only for an order: what came back good can go again, broken pieces are bought again', async () => {
    // Older orders carry tile lines with no Product Master item (see stock-special-order.spec.ts).
    const w = await h.world(admin, { stock: 0 });
    const code = `SPT-${stamp()}`;
    const order = await w.directOrder({ qty: 6 });
    await h.prisma.reservation.deleteMany({ where: { salesOrderId: order.id } });
    const json = ((await w.order(order.id))!.lines as any[]).map((l) => ({ ...l, productId: null, sku: code, tileCode: code, name: `Special tile ${code}`, type: 'tile', category: 'Tiles', unit: 'BOX', qty: 6 }));
    await h.prisma.salesOrder.update({ where: { id: order.id }, data: { lines: json } });
    await h.prisma.salesOrderLine.updateMany({ where: { salesOrderId: order.id }, data: { productId: null, sku: code, unit: 'BOX', category: 'Tiles', reservedQuantity: 0, backorderedQuantity: 0, allocatedQuantity: 6 } });
    const id = (await line(order.id)).id;
    const demand = { sourceType: 'tile_special_order', sourceOrderId: order.id, sku: code, name: code, category: 'Tiles', brand: 'Harness', unit: 'BOX', updatedAt: new Date() };
    await h.prisma.purchaseDemand.create({ data: { ...demand, id: `D${stamp()}`, sourceLineKey: `tile:${order.id}:${code}:0`, quantity: 6, orderedQuantity: 6, receivedQuantity: 6, status: 'received', metadata: { salesOrderLineId: id } } });
    const made = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 6 }] }] });
    const slip = made.slips[0].id;
    expect((await partDelivery(slip, [{ dispatchLineId: (await slipLines(slip))[0].id, cameBackGood: 2, cameBackDamaged: 1 }])).errors).toBeUndefined();
    expect(await line(order.id)).toMatchObject({ dispatchedQuantity: 3, deliveredQuantity: 3, allocatedQuantity: 2, backorderedQuantity: 1 });
    expect((await desk({ salesOrderId: order.id })).rows[0].lines[0]).toMatchObject({ specialOrder: true, sent: { quantity: 3 }, ready: { quantity: 2, text: '2 Box' }, toCome: { quantity: 1 } });
    expect(await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: order.id, sourceType: 'tile_special_order', status: 'open' } })).toMatchObject({ quantity: 1, sku: code });
    expect(await refused({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 3 }] }] })).toMatch(/only 2 Box is left/);
    await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 2 }] }] });
    expect(await line(order.id)).toMatchObject({ dispatchedQuantity: 5, allocatedQuantity: 0 });
  });

  it('goods the customer kept can still be returned later, and only those', async () => {
    const w = await h.world(admin, { stock: 6 });
    const order = await w.directOrder({ qty: 6 });
    const made = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await line(order.id)).id, quantity: 6 }] }] });
    const slip = made.slips[0].id;
    await partDelivery(slip, [{ dispatchLineId: (await slipLines(slip))[0].id, cameBackGood: 2 }], 'Customer refused some pieces');
    // The returns screen offers delivered rows only: the four pieces the customer has.
    const kept = (await slipLines(slip)).find((row) => row.deliveredQuantity > 0)!;
    const giveBack = (quantity: number) => admin.gqlRaw(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, {
      input: {
        salesOrderId: order.id, challanId: slip, customerId: w.customer.id, locationId: w.location.id, reason: 'Harness return', refundMode: 'store_credit', refundAmount: 0, receive: true, idempotencyKey: `HT-RET-${stamp()}`,
        lines: JSON.stringify([{ dispatchLineId: kept.id, productId: kept.productId, sku: w.product.sku, name: w.product.name, quantity, disposition: 'resell' }]),
      },
    });
    expect((await giveBack(5)).errors?.[0]?.message).toMatch(/only 4 delivered/);
    expect((await giveBack(4)).errors).toBeUndefined();
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 6, reserved: 2 });
    // The bill drops by what was returned after delivery, not by what came back at the door.
    const reading = await money(order.id);
    expect(reading.returnedBeforeInvoice).toBeCloseTo(reading.orderTotal * 4 / 6, 1);
  });

  it('boxed tiles: a failed trip, then a real return, count only what the customer gave back', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await createBoxedTile(w, 4);
    await receiveTiles(w, tile, 10, 'A1');
    const order = await w.directOrder({ lines: [tileLine(w, tile, 10)] } as any);
    const all = async () => load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await line(order.id)).id, quantity: 40 }] }] });
    const first = (await all()).slips[0].id;
    await failDelivery(admin, first);
    await cancelChallan(admin, first);
    const second = (await all()).slips[0].id;
    await deliver([second]);
    const [kept] = await slipLines(second);
    await admin.gql(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: {
      salesOrderId: order.id, challanId: second, customerId: w.customer.id, locationId: w.location.id, reason: 'Extra quantity left over', refundMode: 'store_credit', refundAmount: 0, receive: true, idempotencyKey: `HT-RET-${stamp()}`,
      lines: JSON.stringify([{ dispatchLineId: kept.id, productId: tile.id, sku: tile.sku, name: tile.name, quantity: 8, disposition: 'resell' }]),
    } });
    expect(await line(order.id)).toMatchObject({ orderedQuantity: 10, deliveredQuantity: 10, returnedQuantity: 2 });
  });

  it('a billed slip refuses "not all delivered" until the invoice is void', async () => {
    const w = await h.world(admin, { stock: 3 });
    const quote = await w.createQuote([w.line({ qty: 3 })]);
    const order = await w.convertQuote(quote.id);
    const made = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await line(order.id)).id, quantity: 3 }] }] });
    await w.invoice(order.id, made.slips[0].id);
    const r = await partDelivery(made.slips[0].id, [{ dispatchLineId: (await slipLines(made.slips[0].id))[0].id, cameBackGood: 1 }]);
    expect(r.errors?.[0]?.message).toMatch(/already billed/);
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 0 });
  });

  it('an invoice after a part delivery bills only what the customer kept', async () => {
    const w = await h.world(admin, { stock: 5 });
    const quote = await w.createQuote([w.line({ qty: 5 })]);
    const order = await w.convertQuote(quote.id);
    const made = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await line(order.id)).id, quantity: 5 }] }] });
    const slip = made.slips[0].id;
    await partDelivery(slip, [{ dispatchLineId: (await slipLines(slip))[0].id, cameBackGood: 3, cameBackDamaged: 1 }]);
    const kept = (await slipLines(slip)).filter((row) => row.status === 'delivered');
    const invoice = (await admin.gql(`mutation($input: IssueSalesInvoiceInput!) { issueSalesInvoice(input: $input) }`, { input: { salesOrderId: order.id, dispatchLineIds: kept.map((row) => row.id), idempotencyKey: `HT-INV-${stamp()}` } })).issueSalesInvoice;
    const total = Number((await w.order(order.id))!.totalAmount);
    const bill = (await h.prisma.salesInvoice.findUnique({ where: { id: invoice.id }, include: { lines: true } }))!;
    expect(sumBy(bill.lines, (row) => row.quantity)).toBe(1);
    expect(Number(bill.totalAmount)).toBeCloseTo(total / 5, 1);
    expect((await money(order.id)).balance).toBeCloseTo(total, 2);
  });

  it('deliver complete only: part of it needs an owner and a reason; other godowns on the same load count', async () => {
    const w = await h.world(admin, { stock: 3 });
    const order = await w.directOrder({ qty: 5 });
    await h.prisma.salesOrder.update({ where: { id: order.id }, data: { deliverComplete: true } });
    const part = { salesOrderId: order.id, lines: [{ salesOrderLineId: (await line(order.id)).id, quantity: 3 }] };
    const dispatchUser = await h.as('dispatch_ops');
    expect(await refused({ orders: [part] })).toMatch(/deliver complete only/);
    expect(await refused({ orders: [{ ...part, partSendReason: 'Site needs these items first' }] }, dispatchUser)).toMatch(/Only an owner/);
    expect((await desk({ salesOrderId: order.id, completeOnly: true })).counts.ready).toBe(0);
    const made = await load({ orders: [{ ...part, partSendReason: 'Site needs these items first' }] });
    expect(await h.prisma.auditEvent.count({ where: { action: 'order.deliver_complete_override', entityId: order.id } })).toBe(1);
    expect(await h.prisma.reasonUse.count({ where: { use: 'part_send', entityId: made.slips[0].id } })).toBe(1);

    const second = await w.createLocation();
    const p = await w.createProduct();
    await w.receiveGoods({ qty: 2, productId: p.id }); await w.receiveGoods({ qty: 2, productId: p.id, locationId: second.id });
    const both = await w.directOrder({ lines: [w.line({ qty: 4, productId: p.id, sku: p.sku, name: p.name })] });
    await h.prisma.salesOrder.update({ where: { id: both.id }, data: { deliverComplete: true } });
    expect((await desk({ salesOrderId: both.id, completeOnly: true })).counts.ready).toBe(1);
    expect((await load({ orders: [{ salesOrderId: both.id, lines: [{ salesOrderLineId: (await line(both.id)).id, quantity: 4 }] }] })).slips).toHaveLength(2);
  });

  it('a cancelled slip puts its goods straight back under Ready to send, with no pick list left open', async () => {
    const w = await h.world(admin, { stock: 4 });
    const order = await w.directOrder({ qty: 4 });
    const id = (await line(order.id)).id;
    const made = await load({ leavesNow: false, orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 4 }] }] });
    expect((await desk({ salesOrderId: order.id })).counts).toMatchObject({ ready: 0, loading: 1 });
    expect((await admin.gqlRaw(`mutation($id: ID!) { cancelChallan(id: $id, reason: "no", releasePick: true) }`, { id: made.slips[0].id })).errors?.length).toBe(1);
    await admin.gql(`mutation($id: ID!) { cancelChallan(id: $id, reason: "Vehicle did not come", releasePick: true) }`, { id: made.slips[0].id });
    expect((await desk({ salesOrderId: order.id })).counts).toMatchObject({ ready: 1, loading: 0 });
    expect(await h.prisma.pickList.count({ where: { salesOrderId: order.id, status: { not: 'cancelled' } } })).toBe(0);
    expect((await h.prisma.reasonUse.findFirst({ where: { use: 'slip_cancel', entityId: made.slips[0].id } }))!.reasonCodeId).toBeTruthy();
    await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 4 }] }] });
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 0, reserved: 0 });
  });

  it('a pick list left open by hand does not block a load, whatever stage it reached', async () => {
    const w = await h.world(admin, { stock: 12 });
    const order = await w.directOrder({ qty: 12 });
    const id = (await line(order.id)).id;
    const pick = (await admin.gql(`mutation($input: CreatePickListInput!) { createPickList(input: $input) }`, { input: { salesOrderId: order.id, locationId: w.location.id } })).createPickList;
    await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 2 }] }] });
    expect((await h.prisma.pickList.findUnique({ where: { id: pick.id } }))!.status).toBe('cancelled');
    // A packed pick with part of it on a slip: the desk takes from the rest.
    const packed = await w.pick(order.id);
    const job = (await h.prisma.dispatchJob.findUnique({ where: { salesOrderId: order.id } }))!;
    await admin.gql(`mutation($input: CreateChallanInput!) { createChallan(input: $input) { id } }`, { input: { jobId: job.id, salesOrderId: order.id, pickListId: packed.id, vehicleNo: 'GJ 05 XX 0101', lines: JSON.stringify([{ pickLineId: packed.lines[0].id, dispatchQty: 4 }]) } });
    expect((await desk({ salesOrderId: order.id })).rows[0].lines[0]).toMatchObject({ sent: { quantity: 2 }, onSlips: { quantity: 4 }, ready: { quantity: 6 } });
    await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: id, quantity: 6 }] }] });
    const waiting = await h.prisma.dispatchChallan.findMany({ where: { salesOrderId: order.id, status: 'pending' } });
    await left(waiting.map((row) => row.id));
    expect((await line(order.id)).dispatchedQuantity).toBe(12);
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 0, reserved: 0 });
    expect(await h.prisma.pickList.count({ where: { salesOrderId: order.id, status: { notIn: ['dispatched', 'cancelled'] } } })).toBe(0);
  });

  it('a failed delivery stays on the road list with its reason, and can go again or come back', async () => {
    const w = await h.world(admin, { stock: 2 });
    const order = await w.directOrder({ qty: 2 });
    const made = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await line(order.id)).id, quantity: 2 }] }] });
    await failDelivery(admin, made.slips[0].id, 'Site was closed');
    const road = await desk({ stage: 'road', salesOrderId: order.id });
    expect(road.counts.road).toBe(1);
    expect(road.rows[0].slips[0]).toMatchObject({ status: 'failed_delivery', failedReason: 'Site was closed' });
    expect((await deliver([made.slips[0].id])).errors?.length).toBe(1);
    await left([made.slips[0].id]);
    await failDelivery(admin, made.slips[0].id, 'Customer not reachable');
    await cancelChallan(admin, made.slips[0].id, 'Goods came back to the godown');
    expect((await desk({ salesOrderId: order.id })).rows[0].lines[0].ready.quantity).toBe(2);
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 2, reserved: 2 });
  });

  it('filters, counts, the download and waiting goods agree', async () => {
    const w = await h.world(admin, { stock: 3 });
    const order = await w.directOrder({ qty: 5 });
    const waiting = await desk({ stage: 'waiting', salesOrderId: order.id });
    expect(waiting.counts).toMatchObject({ waiting: 1, ready: 1, loading: 0, road: 0, delivered: 0 });
    expect(waiting.rows[0]).toMatchObject({ orderNumber: (await w.order(order.id))!.orderNumber, line: { toCome: { quantity: 2 } }, supply: { ordered: false, text: 'Not ordered from a supplier yet' } });
    expect((await desk({ salesOrderId: order.id, completeOnly: true })).counts.ready).toBe(0);
    expect((await desk({ salesOrderId: order.id, moneyDue: true })).counts.ready).toBe(1);
    expect((await desk({ salesOrderId: order.id, waitingDays: 3 })).counts.ready).toBe(0);
    expect((await desk({ salesOrderId: order.id, goods: 'Faucets', locationId: w.location.id })).counts.ready).toBe(1);
    expect((await desk({ salesOrderId: order.id, goods: 'Something else' })).counts).toMatchObject({ ready: 0, waiting: 0 });
    const file = (await admin.gql(`query($id: String) { dispatchDeskList(stage: "ready", salesOrderId: $id) }`, { id: order.id })).dispatchDeskList;
    const cell = (name: string) => file.rows[0][file.columns.indexOf(name)];
    expect([cell('Ordered'), cell('Ready to send'), cell('Still to come'), cell('Left to send')]).toEqual([5, 3, 2, 5]);
  });

  it('who may look and who may act', async () => {
    const w = await h.world(admin, { stock: 1 });
    const order = await w.directOrder({ qty: 1 });
    const orders = [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await line(order.id)).id, quantity: 1 }] }];
    const sales = await h.as('sales');
    expect((await sales.gqlRaw(`{ dispatchDesk }`)).errors?.length).toBe(1);
    expect((await loadRaw({ orders }, sales)).errors?.length).toBe(1);
    const stock = await h.as('inventory_manager');
    expect((await desk({ salesOrderId: order.id }, stock)).counts.ready).toBe(1);
  });

  it('the slip carries the shade and never an amount', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await createBoxedTile(w, 2);
    await receiveTiles(w, tile, 1, '12');
    const order = await w.directOrder({ lines: [tileLine(w, tile, 1)] });
    const made = await load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await line(order.id)).id, quantity: 2 }] }] });
    const read = async () => (await admin.gql(`query($id: ID!) { dispatchChallan(id: $id) }`, { id: made.slips[0].id })).dispatchChallan;
    const slip = await read();
    expect(slip.lines[0].shadeText).toBe('Shade 12');
    await setRule({ showBalanceOnSlip: true });
    expect(await read()).not.toHaveProperty('stillToPay');
  });
});
