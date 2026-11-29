import { Harness, Session, World, stamp } from '../harness';
import { expectStockBooksAgree, orderLines, tileLine } from '../stock-helpers';

/**
 * Phase 1 of the 29 Nov release: stock reaches the orders waiting for it.
 * Part fills (whole boxes for box-only tiles), the order the receipt was bought for first,
 * then owed rows, earliest promise date, oldest; honest purchase demand status; the repair run.
 */
describe('stock: waiting orders are filled in part, bought-for order first', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const sum = (rows: any[]) => rows.reduce((t, r) => t + Number(r.quantity || 0), 0);
  const held = async (orderId: string) => sum(await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, status: 'reserved' } }));
  const waiting = async (orderId: string) => sum(await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, status: 'backordered' } }));
  const line = async (orderId: string) => (await orderLines(h, orderId))[0];
  const demandOf = async (orderId: string) => (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: orderId } }))!;
  const demand = async (id: string) => (await h.prisma.purchaseDemand.findUnique({ where: { id } }))!;

  /** A tile sold by the box, stocked by the piece, that may not be sold loose. */
  async function boxOnlyTile(w: World, perBox = 10) {
    const sku = `HT-TILE-${stamp()}`;
    const p = (await w.s.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name } }`, {
      input: {
        sku, internalCode: sku, name: `Harness tile ${sku}`, category: 'Tiles', brand: 'Harness', finish: 'Glossy',
        unit: 'BOX', baseUom: 'PC', purchaseUom: 'BOX', salesUom: 'BOX', piecesPerPack: perBox, allowLoose: false,
        defaultMrpInclusive: 590, defaultNrpInclusive: 500, floorPriceInclusive: 400,
        priceRateBasis: 'PIECE', priceUom: 'PC', mrpSource: 'MANUAL', taxClass: 'GST_18',
      },
    })).createProduct as { id: string; sku: string; name: string };
    expect((await h.prisma.product.findUnique({ where: { id: p.id } }))!.allowLoose).toBe(false);
    return { ...p, piecesPerPack: perBox };
  }

  async function buy(demandIds: string[]) {
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', demandIds } })).createPurchaseOrder;
    const poLines = await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    return { id: po.id as string, lines: poLines };
  }

  function receive(w: World, purchaseOrderId: string, rows: any[]) {
    return admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, {
      input: { purchaseOrderId, locationId: w.location.id, idempotencyKey: `HT-PF-${stamp()}`, lines: JSON.stringify(rows) },
    });
  }

  /**
   * Holds agree with themselves for one order and product: every reserved row's quantity is the sum
   * of its live lot allocations, and the order line's reserved / waiting counts match its rows.
   */
  async function expectHoldsAgree(orderId: string, productId: string, perBox = 1) {
    await expectStockBooksAgree(h, productId);
    const rows = await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, productId }, include: { lotAllocations: true } });
    for (const r of rows.filter((row) => row.status === 'reserved')) {
      expect({ reservation: r.id, lots: sum(r.lotAllocations.filter((a) => a.status === 'reserved')) }).toEqual({ reservation: r.id, lots: r.quantity });
    }
    for (const r of rows.filter((row) => row.status === 'backordered')) {
      expect(r.lotAllocations.filter((a) => a.status === 'reserved')).toEqual([]);
    }
    const orderLine = (await orderLines(h, orderId)).find((l) => l.productId === productId)!;
    const reservedBase = sum(rows.filter((r) => r.status === 'reserved'));
    const waitingBase = sum(rows.filter((r) => r.status === 'backordered'));
    expect({ reserved: orderLine.reservedQuantity, backordered: orderLine.backorderedQuantity })
      .toEqual({ reserved: Math.floor(reservedBase / perBox), backordered: Math.ceil(waitingBase / perBox) });
  }

  it('200 Box waiting, 100 Box received: holds 100 and waits 100; a second receipt of 100 completes it', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    const order = await w.directOrder({ lines: [tileLine(w, tile, 200) as any], paymentMode: 'credit' });
    expect(await waiting(order.id)).toBe(2000);
    const backorder = (await h.prisma.reservation.findFirst({ where: { salesOrderId: order.id, status: 'backordered' } }))!;
    const need = await demandOf(order.id);
    expect(need.sourceReservationId).toBe(backorder.id);
    const po = await buy([need.id]);

    await receive(w, po.id, [{ purchaseOrderLineId: po.lines[0].id, boxes: 100, enteredUnitCost: 4000, rateUom: 'BOX' }]);
    expect(await held(order.id)).toBe(1000);
    expect(await waiting(order.id)).toBe(1000);
    expect(await line(order.id)).toMatchObject({ reservedQuantity: 100, backorderedQuantity: 100, status: 'partial_ready' });
    // The waiting row keeps its id (the demand still points at what waits); the filled part is a new row.
    const after = await h.prisma.reservation.findMany({ where: { salesOrderId: order.id } });
    expect(after.find((r) => r.id === backorder.id)).toMatchObject({ status: 'backordered', quantity: 1000 });
    expect((after.find((r) => r.status === 'reserved')!.metadata as any).splitFrom).toBe(backorder.id);
    const partly = await demand(need.id);
    expect(partly.status).toBe('partial_received');
    expect(partly.receivedQuantity).toBe(1000);
    expect((partly.metadata as any).allocatedQuantity).toBe(1000);
    expect((partly.metadata as any).lastReceipt).toMatchObject({ toOwnOrder: 1000, givenTo: [] });
    const audit = await h.prisma.auditEvent.findFirst({ where: { entityId: order.id, action: 'order.stock_filled' } });
    expect(audit!.summary).toContain('100 of 200 Box');
    expect(audit!.metadata).toMatchObject({ salesOrderId: order.id, sku: tile.sku, quantity: 100, unit: 'Box', source: 'goods_receipt', completed: false });
    expect((audit!.metadata as any).grnNumber).toBeTruthy();
    const note = await h.prisma.notification.findFirst({ where: { entityId: order.id, title: 'Part of a backorder reserved' } });
    expect(note!.href).toBe(`/dashboard/orders/${order.id}`);
    expect(note!.message).toContain('100 of 200 Box reserved, 100 Box still waiting');
    await expectHoldsAgree(order.id, tile.id, 10);

    // Pending inward still lists it as active (the order still waits).
    const page = (await admin.gql(`query($search: String) { purchaseDemandPage(search: $search, take: 10) }`, { search: (await w.order(order.id))!.orderNumber })).purchaseDemandPage;
    expect(page.items.map((row: any) => row.id)).toContain(need.id);
    const row = page.items.find((r: any) => r.id === need.id);
    expect(row.orderHolds).toMatchObject({ reservedQuantity: 100, waitingQuantity: 100, unit: 'BOX' });

    await receive(w, po.id, [{ purchaseOrderLineId: po.lines[0].id, boxes: 100 }]);
    expect(await held(order.id)).toBe(2000);
    expect(await waiting(order.id)).toBe(0);
    expect(await line(order.id)).toMatchObject({ reservedQuantity: 200, backorderedQuantity: 0, status: 'reserved' });
    expect((await demand(need.id)).status).toBe('allocated');
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 2000, reserved: 2000, available: 0 });
    await expectHoldsAgree(order.id, tile.id, 10);
  });

  it('200 Box received with 1 piece damaged: holds 199 whole boxes and waits for 1 Box', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    const order = await w.directOrder({ lines: [tileLine(w, tile, 200) as any], paymentMode: 'credit' });
    const need = await demandOf(order.id);
    const po = await buy([need.id]);
    await receive(w, po.id, [{ purchaseOrderLineId: po.lines[0].id, boxes: 200, damagedQuantity: 1, enteredUnitCost: 4000, rateUom: 'BOX' }]);
    expect(await held(order.id)).toBe(1990);
    expect(await waiting(order.id)).toBe(10);
    expect(await line(order.id)).toMatchObject({ reservedQuantity: 199, backorderedQuantity: 1, status: 'partial_ready' });
    // Every piece came in, but the order does not hold all of it: not "received, waiting to dispatch".
    const after = await demand(need.id);
    expect(after.receivedQuantity).toBe(1999);
    expect(after.status).toBe('partial_received');
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 2000, damaged: 1, reserved: 1990, available: 9 });
    await expectHoldsAgree(order.id, tile.id, 10);
  });

  it('a receipt goes first to the order it was bought for, the rest to the older order', async () => {
    const w = await h.world(admin, { stock: 0 });
    const older = await w.directOrder({ qty: 5 });
    const newer = await w.directOrder({ qty: 5 });
    const olderNeed = await demandOf(older.id);
    const newerNeed = await demandOf(newer.id);
    const po = await buy([newerNeed.id]);
    await receive(w, po.id, [{ purchaseOrderLineId: po.lines[0].id, receivedQuantity: 5, enteredUnitCost: 500, rateUom: 'PC' }]);
    expect(await held(newer.id)).toBe(5);
    expect(await held(older.id)).toBe(0);
    expect((await demand(newerNeed.id)).status).toBe('allocated');

    // A second, unrelated receipt (manual GRN, no demand) goes by the normal order: the older order.
    await w.receiveGoods({ qty: 2 });
    expect(await held(older.id)).toBe(2);
    expect(await waiting(older.id)).toBe(3);
    const olderAfter = await demand(olderNeed.id);
    expect(olderAfter.status).toBe('open');
    expect((olderAfter.metadata as any).allocatedQuantity).toBe(2);
    await expectHoldsAgree(newer.id, w.product.id);
    await expectHoldsAgree(older.id, w.product.id);
  });

  it('a receipt larger than the bought-for order gives the rest to the next order, and says where it went', async () => {
    const w = await h.world(admin, { stock: 0 });
    const older = await w.directOrder({ qty: 4 });
    const newer = await w.directOrder({ qty: 3 });
    const newerNeed = await demandOf(newer.id);
    // Bought with extra on the same line: the PO line asks for more than the shortage.
    const po = await buy([newerNeed.id]);
    await h.prisma.purchaseOrderLine.update({ where: { id: po.lines[0].id }, data: { orderedQuantity: 6 } });
    await receive(w, po.id, [{ purchaseOrderLineId: po.lines[0].id, receivedQuantity: 6, enteredUnitCost: 500, rateUom: 'PC' }]);
    expect(await held(newer.id)).toBe(3);
    expect(await held(older.id)).toBe(3);
    expect(await waiting(older.id)).toBe(1);
    const after = await demand(newerNeed.id);
    expect(after.status).toBe('allocated');
    const olderNumber = (await w.order(older.id))!.orderNumber;
    expect((after.metadata as any).lastReceipt).toMatchObject({ toOwnOrder: 3, givenTo: [{ orderNumber: olderNumber, quantity: 3 }] });
    await expectHoldsAgree(newer.id, w.product.id);
    await expectHoldsAgree(older.id, w.product.id);
  });

  it('an owed row beats an older ordinary one; an earlier promise date beats an older order with no promise', async () => {
    const w = await h.world(admin, { stock: 0 });
    const older = await w.directOrder({ qty: 3 });
    const owedOrder = await w.directOrder({ qty: 3 });
    await h.prisma.reservation.updateMany({ where: { salesOrderId: owedOrder.id, status: 'backordered' }, data: { owed: true } });
    await w.receiveGoods({ qty: 3 });
    expect(await held(owedOrder.id)).toBe(3);
    expect(await held(older.id)).toBe(0);

    const w2 = await h.world(admin, { stock: 0 });
    const noPromise = await w2.directOrder({ qty: 3 });
    const promised = await w2.directOrder({ qty: 3 });
    await h.prisma.salesOrder.update({ where: { id: noPromise.id }, data: { promisedDate: null } });
    await h.prisma.salesOrder.update({ where: { id: promised.id }, data: { promisedDate: new Date(Date.now() + 3 * 86400000) } });
    await w2.receiveGoods({ qty: 4 });
    expect(await held(promised.id)).toBe(3);
    expect(await held(noPromise.id)).toBe(1);
    await expectHoldsAgree(promised.id, w2.product.id);
    await expectHoldsAgree(noPromise.id, w2.product.id);
  });

  it('at order time a box-only tile holds whole boxes: 60 Box with 503 pc free holds 50 Box, waits 10 Box, 3 pc stay free', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 503, productId: tile.id, unitCost: 40 });
    const order = await w.directOrder({ lines: [tileLine(w, tile, 60) as any], paymentMode: 'credit' });
    expect(await held(order.id)).toBe(500);
    expect(await waiting(order.id)).toBe(100);
    expect(await line(order.id)).toMatchObject({ reservedQuantity: 50, backorderedQuantity: 10, status: 'partial_ready' });
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 503, reserved: 500, available: 3 });
    expect((await demandOf(order.id)).quantity).toBe(100);
    const audit = await h.prisma.auditEvent.findFirst({ where: { entityId: order.id, action: 'order.stock_reserved' } });
    expect(audit!.metadata).toMatchObject({ salesOrderId: order.id, sku: tile.sku, quantity: 50, unit: 'BOX', waitingQuantity: 10 });
    await expectHoldsAgree(order.id, tile.id, 10);

    // 7 more pieces: 10 pc free is one whole box for the waiting order.
    await w.receiveGoods({ qty: 7, productId: tile.id, unitCost: 40 });
    expect(await held(order.id)).toBe(510);
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 510, reserved: 510, available: 0 });
    await expectHoldsAgree(order.id, tile.id, 10);
  });

  it('an item counted in pieces part-fills any quantity', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 10 });
    await w.receiveGoods({ qty: 3 });
    expect(await held(order.id)).toBe(3);
    expect(await waiting(order.id)).toBe(7);
    expect(await line(order.id)).toMatchObject({ reservedQuantity: 3, backorderedQuantity: 7, status: 'partial_ready' });
    await w.receiveGoods({ qty: 4 });
    expect(await held(order.id)).toBe(7);
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 7, reserved: 7, available: 0 });
    await expectHoldsAgree(order.id, w.product.id);
  });

  /** The old rule's stuck state: 200 waiting, 150 free on the shelf, nothing reserved. */
  async function stuckOrder(w: World) {
    const order = await w.directOrder({ qty: 200 });
    // Hide the waiting row while the stock comes in so the new rule cannot fill it, then put it back.
    await h.prisma.reservation.updateMany({ where: { salesOrderId: order.id, status: 'backordered' }, data: { status: 'test_hidden' } });
    await w.receiveGoods({ qty: 150 });
    await h.prisma.reservation.updateMany({ where: { salesOrderId: order.id, status: 'test_hidden' }, data: { status: 'backordered' } });
    expect(await held(order.id)).toBe(0);
    expect(await waiting(order.id)).toBe(200);
    return order;
  }

  it('rerunStockAllocation repairs a stuck order; waitingOrdersWithFreeStock lists it first; a sales user may not run the repair over every item', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await stuckOrder(w);
    const list = (await admin.gql(`query($productId: ID) { waitingOrdersWithFreeStock(productId: $productId) }`, { productId: w.product.id })).waitingOrdersWithFreeStock;
    expect(list[0]).toMatchObject({ salesOrderId: order.id, productId: w.product.id, sku: w.product.sku, waitingQuantity: 200, freeQuantity: 150, canFillQuantity: 150 });
    const forOrder = (await admin.gql(`query($id: ID) { waitingOrdersWithFreeStock(salesOrderId: $id) }`, { id: order.id })).waitingOrdersWithFreeStock;
    expect(forOrder.map((r: any) => r.salesOrderId)).toEqual([order.id]);

    const sales = await h.as('sales');
    const refused = await sales.gqlRaw(`mutation { rerunStockAllocation }`);
    expect(refused.errors?.[0]?.message).toMatch(/restricted/i);
    expect(await held(order.id)).toBe(0);

    const result = (await admin.gql(`mutation($id: ID) { rerunStockAllocation(salesOrderId: $id) }`, { id: order.id })).rerunStockAllocation;
    expect(result.checkedProducts).toBe(1);
    expect(result.filled).toEqual([expect.objectContaining({ salesOrderId: order.id, sku: w.product.sku, quantity: 150, unit: 'pc' })]);
    expect(await held(order.id)).toBe(150);
    expect(await waiting(order.id)).toBe(50);
    expect(await h.prisma.auditEvent.count({ where: { entityId: order.id, action: 'order.allocation_rerun' } })).toBe(1);
    expect(await h.prisma.auditEvent.count({ where: { entityId: order.id, action: 'order.stock_filled', metadata: { path: ['source'], equals: 'allocation_rerun' } } })).toBe(1);
    expect((await admin.gql(`query($productId: ID) { waitingOrdersWithFreeStock(productId: $productId) }`, { productId: w.product.id })).waitingOrdersWithFreeStock).toEqual([]);
    await expectHoldsAgree(order.id, w.product.id);
  });

  it('the repair run with no arguments fills every stuck item', async () => {
    const w1 = await h.world(admin, { stock: 0 });
    const w2 = await h.world(admin, { stock: 0 });
    const a = await stuckOrder(w1);
    const b = await stuckOrder(w2);
    const stockUser = await h.as('inventory_manager');
    const result = (await stockUser.gql(`mutation { rerunStockAllocation }`)).rerunStockAllocation;
    expect(result.checkedProducts).toBeGreaterThanOrEqual(2);
    expect(result.filled.map((f: any) => f.salesOrderId)).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(await held(a.id)).toBe(150);
    expect(await held(b.id)).toBe(150);
    await expectHoldsAgree(a.id, w1.product.id);
    await expectHoldsAgree(b.id, w2.product.id);
  });

  it('a special-order receipt on a direct order sets the goods aside without looking up a quote', async () => {
    const w = await h.world(admin, { stock: 0 });
    const code = `SPT-${stamp()}`;
    const special = {
      sku: code, tileCode: code, name: `Special tile ${code}`, type: 'tile', category: 'Tiles', brand: 'Harness', finish: '600x600 Matt', tileSize: '600x600 mm',
      unit: 'BOX', qty: 6, listPrice: 1500, mrp: 1770, mrpRateBasis: 'BOX', specialRate: 1500, discountPercent: 0, taxRate: 18, area: 'Living room',
    };
    // The older shape: a product-less tile line on a direct order (no quote).
    const order = await w.directOrder({ qty: 6 });
    await h.prisma.reservation.deleteMany({ where: { salesOrderId: order.id } });
    await h.prisma.purchaseDemand.deleteMany({ where: { sourceOrderId: order.id } });
    const saved = (await w.order(order.id))!;
    expect(saved.quoteId).toBeNull();
    const jsonLines = (Array.isArray(saved.lines) ? saved.lines : JSON.parse(String(saved.lines || '[]'))) as any[];
    await h.prisma.salesOrder.update({ where: { id: order.id }, data: { lines: jsonLines.map((l) => ({ ...l, ...special, productId: null, lineKey: l.lineKey })) } });
    await h.prisma.salesOrderLine.updateMany({ where: { salesOrderId: order.id }, data: { productId: null, sku: code, unit: 'BOX', category: 'Tiles', reservedQuantity: 0, backorderedQuantity: 0 } as any });
    await admin.gql(`query { purchaseDemandQueue }`);
    const need = (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: order.id, sourceType: 'tile_special_order' } }))!;
    const po = await buy([need.id]);

    // Prisma writes "prisma:error ..." through console.log / console.error; the old code logged one here.
    const errors: string[] = [];
    const capture = (...args: any[]) => { errors.push(args.map(String).join(' ')); };
    const spies = [jest.spyOn(console, 'error').mockImplementation(capture), jest.spyOn(console, 'log').mockImplementation(capture), jest.spyOn(console, 'warn').mockImplementation(capture)];
    try {
      await receive(w, po.id, [{ purchaseOrderLineId: po.lines[0].id, boxes: 6, enteredUnitCost: 900, rateUom: 'BOX' }]);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    expect(errors.filter((e) => /quote\.findUnique|prisma/i.test(e))).toEqual([]);
    expect((await line(order.id)).allocatedQuantity).toBe(6);
    expect((await demand(need.id)).status).toBe('allocated');
    const audit = await h.prisma.auditEvent.findFirst({ where: { entityId: order.id, action: 'order.stock_filled' } });
    expect(audit!.metadata).toMatchObject({ salesOrderId: order.id, sku: code, quantity: 6, unit: 'BOX', source: 'goods_receipt', specialOrder: true });
    const note = await h.prisma.notification.findFirst({ where: { entityId: order.id, title: 'Special-order item arrived', targetRole: null } });
    expect(note!.href).toBe(`/dashboard/orders/${order.id}`);
  });
});
