import { Harness, Session, World, stamp } from '../harness';
import { cancelChallan, expectDemandsAgree, expectStockBooksAgree, failDelivery, orderLines, sumBy, tileLine } from '../stock-helpers';

/**
 * Goods that come back from a delivery, and what the customer keeps (reviewer's findings, 23 Dec 2026):
 * one batch held in two pieces, part boxes, broken tiles bought by the box, and loads that must go together.
 */
describe('stock: goods that came back, part boxes and complete-only loads', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const SIGNED = { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true };
  const loadRaw = (orders: any[], input: Record<string, any> = {}) => admin.gqlRaw(`mutation($input: MakeDispatchLoadInput!) { makeDispatchLoad(input: $input) }`, {
    input: { idempotencyKey: `HT-LOAD-${stamp()}`, transportMode: 'own_vehicle', vehicleNumber: 'GJ 05 XX 0101', orders, ...input },
  });
  const load = async (orders: any[], input: Record<string, any> = {}) => {
    const r = await loadRaw(orders, input);
    if (r.errors?.length) throw new Error(r.errors.map((e: any) => e.message).join('; '));
    return r.data.makeDispatchLoad;
  };
  const line = async (orderId: string) => (await orderLines(h, orderId))[0];
  const send = async (orderId: string, quantity: number, input: Record<string, any> = {}) => load([{ salesOrderId: orderId, lines: [{ salesOrderLineId: (await line(orderId)).id, quantity }] }], input);
  const slipLines = (challanId: string) => h.prisma.dispatchLine.findMany({ where: { challanId }, orderBy: { createdAt: 'asc' } });
  const cameBack = async (slip: string, cameBackGood: number, cameBackDamaged: number) => {
    const r = await admin.gqlRaw(`mutation($id: ID!, $lines: [PartDeliveryLineInput!]!, $proof: ConfirmDeliveryInput!) { confirmPartDelivery(id: $id, lines: $lines, reason: "Broken on the way", proof: $proof) }`,
      { id: slip, lines: [{ dispatchLineId: (await slipLines(slip))[0].id, cameBackGood, cameBackDamaged }], proof: SIGNED });
    if (r.errors?.length) throw new Error(r.errors.map((e: any) => e.message).join('; '));
  };
  const deliver = (ids: string[]) => admin.gqlRaw(`mutation($ids: [ID!]!, $proof: ConfirmDeliveryInput!) { confirmDeliveries(ids: $ids, proof: $proof) }`, { ids, proof: SIGNED });
  const left = (ids: string[]) => admin.gqlRaw(`mutation($ids: [ID!]!) { markSlipsLeft(ids: $ids) }`, { ids });
  const cancelRaw = (id: string) => admin.gqlRaw(`mutation($id: ID!) { cancelSalesOrder(id: $id, reason: "Entered by mistake") }`, { id });
  const reduceRaw = (salesOrderLineId: string, newQuantity: number) => admin.gqlRaw(`mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`, { input: { salesOrderLineId, newQuantity, reason: 'Customer needs less' } });
  const detailLine = async (id: string) => (await admin.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id })).salesOrderDetail;
  /** A box-only tile: sold and received in full boxes, never in loose pieces. */
  const boxTile = async (w: World, perBox: number, allowLoose = false) => {
    const sku = `HT-BOX-${stamp()}`;
    const p = (await admin.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name } }`, {
      input: {
        sku, internalCode: sku, name: `Box tile ${sku}`, category: 'Tiles', brand: 'Harness', finish: 'Glossy', unit: 'BOX', baseUom: 'PC', purchaseUom: 'BOX', salesUom: 'BOX', piecesPerPack: perBox, allowLoose,
        defaultMrpInclusive: 590, defaultNrpInclusive: 500, floorPriceInclusive: 400, priceRateBasis: 'PIECE', priceUom: 'PC', mrpSource: 'MANUAL', taxClass: 'GST_18',
      },
    })).createProduct;
    return { ...p, piecesPerPack: perBox } as { id: string; sku: string; name: string; piecesPerPack: number };
  };
  const receiveBoxes = (w: World, tile: { id: string }, boxes: number) => admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, {
    input: { vendorName: 'Harness tiles', locationId: w.location.id, reason: 'Box stock', idempotencyKey: `HT-BX-${stamp()}`, lines: JSON.stringify([{ productId: tile.id, boxes, enteredUnitCost: 400, rateUom: 'PC', shadeNotMarked: true }]) },
  });
  /** One order line that holds one batch in two pieces (4, then 2 more when another order let go), all six sent. */
  const twoPieces = async () => {
    const w = await h.world(admin, { stock: 6 });
    const other = await w.directOrder({ qty: 2 });
    const order = await w.directOrder({ qty: 6 });
    await w.cancelOrder(other.id, 'Entered by mistake');
    const held = await h.prisma.lotReservation.findMany({ where: { salesOrderLineId: (await line(order.id)).id, status: 'reserved' } });
    expect(held.map((row) => row.quantity).sort()).toEqual([2, 4]);
    expect(new Set(held.map((row) => row.lotId)).size).toBe(1);
    return { w, order, slip: (await send(order.id, 6)).slips[0].id as string };
  };

  describe('one batch held in two pieces', () => {
    it.each([[5, 0], [0, 5], [3, 2]])('%i good and %i broken came back: every piece is posted once', async (good, broken) => {
      const { w, order, slip } = await twoPieces();
      await cameBack(slip, good, broken);
      expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 5, reserved: good, damaged: broken, available: 0 });
      await expectDemandsAgree(h, { salesOrderId: order.id });
      expect(await line(order.id)).toMatchObject({ dispatchedQuantity: 1, deliveredQuantity: 1, reservedQuantity: good, backorderedQuantity: broken });
      const posted = await h.prisma.inventoryLotLedgerEntry.findMany({ where: { referenceId: slip, onHandDelta: { gt: 0 } } });
      expect(sumBy(posted, (row) => row.onHandDelta)).toBe(5);
      if (!good) return;
      await send(order.id, good);
      expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: broken, reserved: 0, damaged: broken });
    });

    it('a failed delivery brought back and sent again, twice over', async () => {
      const { w, order, slip } = await twoPieces();
      await failDelivery(admin, slip, 'Site was closed');
      await cancelChallan(admin, slip, 'Goods came back to the godown');
      expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 6, reserved: 6 });
      const again = (await send(order.id, 6)).slips[0].id;
      expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 0, reserved: 0 });
      await failDelivery(admin, again, 'Site was closed');
      await cancelChallan(admin, again, 'Goods came back to the godown');
      expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 6, reserved: 6 });
      await deliver([(await send(order.id, 6)).slips[0].id]);
      expect((await w.order(order.id))!.status).toBe('delivered');
      expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 0, reserved: 0 });
    });

    it('customer returns in two steps go back to the same batch, never to a made-up one', async () => {
      const { w, order, slip } = await twoPieces();
      // As slips sent before this fix still read: the same batch written twice.
      const row = (await slipLines(slip))[0];
      await h.prisma.dispatchLine.update({ where: { id: row.id }, data: { metadata: { ...(row.metadata as any), lotAllocations: [{ lotId: row.lotId, locationId: row.locationId, quantity: 4 }, { lotId: row.lotId, locationId: row.locationId, quantity: 2 }] } } });
      await deliver([slip]);
      await w.returnGoods({ challanId: slip, salesOrderId: order.id, qty: 3 });
      await w.returnGoods({ challanId: slip, salesOrderId: order.id, qty: 3 });
      expect(await h.prisma.inventoryLot.count({ where: { productId: w.product.id } })).toBe(1);
      expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 6 });
    });
  });

  describe('pieces the customer kept, less than a full box', () => {
    const sentBoxes = async (boxes: number) => {
      const w = await h.world(admin, { stock: 0 });
      const tile = await boxTile(w, 4, true);
      await receiveBoxes(w, tile, boxes);
      const order = await w.directOrder({ lines: [tileLine(w, tile, boxes)] });
      return { w, tile, order, slip: (await send(order.id, boxes * 4)).slips[0].id as string };
    };

    it('an order cannot be cancelled while the customer has any piece', async () => {
      const { w, tile, order, slip } = await sentBoxes(1);
      await cameBack(slip, 0, 1);
      expect((await line(order.id)).dispatchedQuantity).toBe(0); // no whole box is with the customer
      expect((await cancelRaw(order.id)).errors?.[0]?.message).toMatch(/3 pc of .* left the warehouse and have not come back/);
      expect((await detailLine(order.id)).canCancel).toBe(false);
      expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 1, damaged: 1 });
      const kept = (await slipLines(slip)).find((row) => row.status === 'delivered')!;
      await admin.gql(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: {
        salesOrderId: order.id, challanId: slip, customerId: w.customer.id, locationId: w.location.id, reason: 'Extra quantity left over', refundMode: 'store_credit', refundAmount: 0, receive: true, idempotencyKey: `HT-RET-${stamp()}`,
        lines: JSON.stringify([{ dispatchLineId: kept.id, productId: tile.id, sku: tile.sku, name: tile.name, quantity: 3, disposition: 'resell' }]),
      } });
      expect((await cancelRaw(order.id)).errors).toBeUndefined();
      expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 4, reserved: 0, damaged: 1 });
    });

    it('a line cannot be reduced below what the customer has, rounded up to a full box', async () => {
      const { tile, order, slip } = await sentBoxes(2);
      await cameBack(slip, 0, 1); // 7 of 8 pieces kept
      const own = await line(order.id);
      const total = (await h.prisma.salesOrder.findUnique({ where: { id: order.id } }))!.totalAmount;
      expect((await reduceRaw(own.id, 1)).errors?.[0]?.message).toMatch(/1 Box \+ 3 pc of .* already left.*cannot go below 2 Box/);
      expect((await detailLine(order.id)).lines[0]).toMatchObject({ lowestQuantity: 2, sentText: '1 Box + 3 pc' });
      expect((await h.prisma.salesOrder.findUnique({ where: { id: order.id } }))!.totalAmount).toEqual(total);
      expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 1, damaged: 1 });
    });

    it('reducing to that lowest quantity keeps exactly the pieces still owed', async () => {
      const w = await h.world(admin, { stock: 0 });
      const tile = await boxTile(w, 4, true);
      await receiveBoxes(w, tile, 3);
      const order = await w.directOrder({ lines: [tileLine(w, tile, 4)] }); // 3 boxes held, 1 waiting
      const slip = (await send(order.id, 8)).slips[0].id;
      await cameBack(slip, 1, 0); // 7 kept, 1 back and held with the third box
      expect((await reduceRaw((await line(order.id)).id, 2)).errors).toBeUndefined();
      expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 5, reserved: 1, available: 4 });
      await expectDemandsAgree(h, { salesOrderId: order.id });
      await deliver([slip, (await send(order.id, 1)).slips[0].id]);
      expect((await w.order(order.id))!.status).toBe('delivered');
    });
  });

  it('broken pieces of a box-only tile are bought as a full box, and the order takes only what it waits for', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxTile(w, 4);
    await receiveBoxes(w, tile, 2);
    const order = await w.directOrder({ lines: [tileLine(w, tile, 2)] });
    const slip = (await send(order.id, 8)).slips[0].id;
    await cameBack(slip, 0, 1);
    const own = await line(order.id);
    const waiting = await h.prisma.reservation.findFirst({ where: { salesOrderLineId: own.id, status: 'backordered' } });
    expect(waiting!.quantity).toBe(1);
    const demand = await h.prisma.purchaseDemand.findFirst({ where: { sourceReservationId: waiting!.id } });
    expect(demand).toMatchObject({ quantity: 4, status: 'open' });

    // A PO raised and cancelled leaves the need at a full box.
    const raise = async () => (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness tile supplier', demandIds: [demand!.id] } })).createPurchaseOrder;
    const first = await raise();
    await admin.gql(`mutation($id: ID!) { cancelPurchaseOrder(id: $id, reason: "Supplier cannot deliver") }`, { id: first.id });
    expect(await h.prisma.purchaseDemand.findUnique({ where: { id: demand!.id } })).toMatchObject({ quantity: 4, status: 'open' });

    const po = await raise();
    const [poLine] = await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    expect(poLine.orderedQuantity).toBe(4);
    await admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, {
      input: { purchaseOrderId: po.id, idempotencyKey: `HT-RPO-${stamp()}`, lines: JSON.stringify([{ purchaseOrderLineId: poLine.id, boxes: 1, enteredUnitCost: 400, rateUom: 'PC', shadeNotMarked: true }]) },
    });
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 5, reserved: 1, damaged: 1, available: 3 });
    await expectDemandsAgree(h, { salesOrderId: order.id });
    await deliver([(await send(order.id, 1)).slips[0].id]);
    expect(await line(order.id)).toMatchObject({ dispatchedQuantity: 2, deliveredQuantity: 2, backorderedQuantity: 0 });
    expect((await w.order(order.id))!.status).toBe('delivered');
    expect(await h.prisma.purchaseDemand.count({ where: { sourceOrderId: order.id, status: { in: ['open', 'ordered', 'partial_received'] } } })).toBe(0);
  });

  it('ordering one more box while a broken piece is waited for still asks the supplier for full boxes', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxTile(w, 4);
    await receiveBoxes(w, tile, 2);
    const order = await w.directOrder({ lines: [tileLine(w, tile, 2)] });
    await cameBack((await send(order.id, 8)).slips[0].id, 0, 1);
    const own = await line(order.id);
    await admin.gql(`mutation($input: IncreaseOrderLineInput!) { increaseOrderLine(input: $input) }`, { input: { salesOrderLineId: own.id, newQuantity: 3, reason: 'Customer needs more' } });
    const waiting = await h.prisma.reservation.findMany({ where: { salesOrderLineId: own.id, status: 'backordered' } });
    expect(sumBy(waiting, (row) => row.quantity)).toBe(5);
    const demands = await h.prisma.purchaseDemand.findMany({ where: { sourceReservationId: { in: waiting.map((row) => row.id) }, status: 'open' } });
    expect(sumBy(demands, (row) => row.quantity)).toBe(8);
  });

  describe('deliver complete only, over two godowns', () => {
    const twoGodowns = async (o: { extra?: number } = {}) => {
      const w = await h.world(admin, { stock: 2 });
      const second = await w.createLocation();
      await w.receiveGoods({ qty: 2, locationId: second.id });
      const order = await w.directOrder({ qty: 4 + (o.extra || 0) });
      await h.prisma.salesOrder.update({ where: { id: order.id }, data: { deliverComplete: true } });
      const own = await line(order.id);
      const made = await load([{ salesOrderId: order.id, lines: [{ salesOrderLineId: own.id, quantity: 4 }], ...(o.extra ? { partSendReason: 'Site needs these items first' } : {}) }], { leavesNow: false });
      expect(made.slips).toHaveLength(2);
      return { w, order, ids: made.slips.map((slip: any) => slip.id) as string[] };
    };
    const one = (id: string) => admin.gqlRaw(`mutation($id: ID!) { updateChallanStatus(id: $id, status: "dispatched") { id } }`, { id });

    it('its slips leave together: not one by one, and not after the other was cancelled', async () => {
      const { w, order, ids } = await twoGodowns();
      expect((await left([ids[0]])).errors?.[0]?.message).toMatch(/deliver complete only/);
      expect((await one(ids[1])).errors?.[0]?.message).toMatch(/deliver complete only/);
      expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 4, reserved: 4 });
      await cancelChallan(admin, ids[1], 'Wrong items on the slip');
      expect((await left([ids[0]])).errors?.[0]?.message).toMatch(/deliver complete only/);
      await cancelChallan(admin, ids[0], 'Wrong items on the slip');
      const again = await send(order.id, 4, { leavesNow: false });
      expect((await left(again.slips.map((slip: any) => slip.id))).errors).toBeUndefined();
      expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 0, reserved: 0 });
    });

    it("an owner's reason for the load covers its slips one by one; a failed one can go again", async () => {
      const { ids } = await twoGodowns({ extra: 1 });
      expect((await left([ids[0]])).errors).toBeUndefined();
      await failDelivery(admin, ids[0], 'Site was closed');
      expect((await left([ids[0]])).errors).toBeUndefined();
      expect((await one(ids[1])).errors).toBeUndefined();
    });
  });

  it('the older transport call follows the load: one slip of several is refused, a load of one changes whole', async () => {
    const a = await h.world(admin, { stock: 2 }); const b = await h.world(admin, { stock: 2 });
    const x = await a.directOrder({ qty: 2 }); const y = await b.directOrder({ qty: 2 });
    const both = await load([{ salesOrderId: x.id, lines: [{ salesOrderLineId: (await line(x.id)).id, quantity: 1 }] }, { salesOrderId: y.id, lines: [{ salesOrderLineId: (await line(y.id)).id, quantity: 1 }] }], { leavesNow: false });
    const change = (id: string) => admin.gqlRaw(`mutation($id: ID!, $input: ChallanTransportUpdateInput!) { updateChallanTransport(id: $id, input: $input) }`, { id, input: { transportMode: 'vehicle', vehicleNo: 'gj 05 xx 0909', driverName: 'Driver Nine' } });
    expect((await change(both.slips[0].id)).errors?.[0]?.message).toMatch(/every slip of this load/);
    expect((await h.prisma.dispatchChallan.findMany({ where: { loadId: both.id } })).every((row) => row.vehicleNumber === 'GJ 05 XX 0101')).toBe(true);
    const single = await send(x.id, 1, { leavesNow: false, freightCost: 700, loadingCost: 50 });
    expect((await change(single.slips[0].id)).errors).toBeUndefined();
    expect(await h.prisma.dispatchChallan.findUnique({ where: { id: single.slips[0].id } })).toMatchObject({ vehicleNumber: 'GJ 05 XX 0909' });
    const saved = (await h.prisma.dispatchLoad.findUnique({ where: { id: single.id } }))!;
    expect([saved.vehicleNumber, Number(saved.freightCost), Number(saved.loadingCost)]).toEqual(['GJ 05 XX 0909', 700, 50]);
  });
});
