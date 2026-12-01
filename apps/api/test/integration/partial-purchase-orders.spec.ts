import { Harness, Session, World, stamp } from '../harness';
import { cancelOrder, expectDemandsAgree, expectStockBooksAgree, tileLine } from '../stock-helpers';

/**
 * Part purchase orders (1 Dec 2026): an order line waits for 200; staff put 100 on a PO now and
 * leave the rest on the pending list for a later PO (same or another supplier). Without a
 * quantity the whole part still to order goes on the PO, exactly as before.
 */
describe('procurement: a purchase demand can go on purchase orders in parts', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const sum = (rows: any[]) => rows.reduce((t, r) => t + Number(r.quantity || 0), 0);
  const held = async (orderId: string) => sum(await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, status: 'reserved' } }));
  const waiting = async (orderId: string) => sum(await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, status: 'backordered' } }));
  const demandOf = async (orderId: string) => (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: orderId } }))!;
  const demand = async (id: string) => (await h.prisma.purchaseDemand.findUnique({ where: { id } }))!;

  const createPoRaw = (demandId: string, part: Record<string, any> | null, vendorName = 'Harness supplier') => admin.gqlRaw(
    `mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`,
    { input: { vendorName, demandIds: [demandId], ...(part ? { lines: JSON.stringify([{ purchaseDemandId: demandId, ...part }]) } : {}) } },
  );
  async function buy(demandId: string, part: Record<string, any> | null, vendorName?: string) {
    const r = await createPoRaw(demandId, part, vendorName);
    if (r.errors?.length) throw new Error(r.errors[0].message);
    const po = r.data.createPurchaseOrder;
    const lines = await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    return { id: po.id as string, poNumber: po.poNumber as string, line: lines[0] };
  }
  /** Receives one PO line; the supplier rate goes on the first receipt only (then it is locked). */
  const receive = (w: World, purchaseOrderId: string, purchaseOrderLineId: string, receivedQuantity: number, rate = true) => admin.gql(
    `mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`,
    { input: { purchaseOrderId, locationId: w.location.id, idempotencyKey: `HT-PPO-${stamp()}`, lines: JSON.stringify([{ purchaseOrderLineId, receivedQuantity, ...(rate ? { enteredUnitCost: 700, rateUom: 'PC' } : {}) }]) } },
  );
  const cancelPo = (id: string) => admin.gql(`mutation($id: ID!, $reason: String!) { cancelPurchaseOrder(id: $id, reason: $reason) }`, { id, reason: 'Supplier cannot supply' });
  const manualGrn = (w: World, qty: number) => admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, {
    input: {
      vendorName: 'Harness vendor', locationId: w.location.id, reason: 'Part PO test', idempotencyKey: `HT-PPO-M-${stamp()}`,
      lines: JSON.stringify([{ productId: w.product.id, receivedQuantity: qty, enteredUnitCost: 700, rateUom: 'PC' }]),
    },
  });
  /** The demand as the procurement and pending-inward pages read it. */
  async function queueRow(demandId: string, sku: string) {
    const page = (await admin.gql(`query($search: String) { purchaseDemandPage(search: $search, status: "everything", take: 40) }`, { search: sku })).purchaseDemandPage;
    return page.items.find((row: any) => row.id === demandId);
  }

  it('200 waiting: PO 100, the other 100 stays to order, a second PO from another supplier, receipts fill the order', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 200 });
    const need = await demandOf(order.id);
    expect(need.quantity).toBe(200);

    const first = await buy(need.id, { quantity: 100 }, 'Supplier A');
    expect(first.line.orderedQuantity).toBe(100);
    let d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'open', quantity: 200, ordered: 100 });
    let row = await queueRow(need.id, w.product.sku);
    expect({ onPo: row.onPoQuantity, toOrder: row.toOrderQuantity, parts: row.purchaseOrderParts.map((p: any) => [p.poNumber, p.quantity]) })
      .toEqual({ onPo: 100, toOrder: 100, parts: [[first.poNumber, 100]] });
    await expectDemandsAgree(h, { salesOrderId: order.id });

    // The audit and the PO line record the part.
    const audit = (await h.prisma.auditEvent.findFirst({ where: { action: 'purchase_order.create', entityId: first.id } }))!;
    expect((audit.metadata as any).demandParts).toEqual([expect.objectContaining({ demandId: need.id, quantity: 100, toOrderBefore: 200, leftToOrder: 100, part: true })]);
    expect((first.line.metadata as any).demandPart).toEqual({ quantity: 100, toOrderBefore: 200, leftToOrder: 100 });

    // More than is still to order is refused.
    const over = await createPoRaw(need.id, { quantity: 150 }, 'Supplier B');
    expect(over.errors?.[0]?.message).toMatch(/only 100 .*still to order/);

    const second = await buy(need.id, null, 'Supplier B');
    expect(second.line.orderedQuantity).toBe(100);
    d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'ordered', quantity: 200, ordered: 200 });
    row = await queueRow(need.id, w.product.sku);
    expect({ toOrder: row.toOrderQuantity, parts: row.purchaseOrderParts.length }).toEqual({ toOrder: 0, parts: 2 });
    const again = await createPoRaw(need.id, null);
    expect(again.errors?.[0]?.message).toMatch(/already on/);
    await expectDemandsAgree(h, { salesOrderId: order.id });

    // First PO in two goes, then the second: the order is filled, nothing is bought twice.
    await receive(w, first.id, first.line.id, 40);
    expect([await held(order.id), await waiting(order.id)]).toEqual([40, 160]);
    d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, received: d.receivedQuantity }).toEqual({ status: 'partial_received', quantity: 200, received: 40 });
    await expectDemandsAgree(h, { salesOrderId: order.id });
    await receive(w, first.id, first.line.id, 60, false);
    expect([await held(order.id), await waiting(order.id)]).toEqual([100, 100]);
    await expectDemandsAgree(h, { salesOrderId: order.id });
    await receive(w, second.id, second.line.id, 100);
    expect([await held(order.id), await waiting(order.id)]).toEqual([200, 0]);
    d = await demand(need.id);
    expect({ status: d.status, received: d.receivedQuantity }).toEqual({ status: 'allocated', received: 200 });
    await expectStockBooksAgree(h, w.product.id);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('a part received before the rest is ordered: the rest can still go on a PO', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 200 });
    const need = await demandOf(order.id);
    const first = await buy(need.id, { quantity: 100 });
    await receive(w, first.id, first.line.id, 100);
    let d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, received: d.receivedQuantity, ordered: d.orderedQuantity }).toEqual({ status: 'partial_received', quantity: 200, received: 100, ordered: 100 });
    expect((await queueRow(need.id, w.product.sku)).toOrderQuantity).toBe(100);
    await expectDemandsAgree(h, { salesOrderId: order.id });
    const second = await buy(need.id, null);
    expect(second.line.orderedQuantity).toBe(100);
    d = await demand(need.id);
    expect({ status: d.status, ordered: d.orderedQuantity }).toEqual({ status: 'ordered', ordered: 200 });
    await receive(w, second.id, second.line.id, 100);
    expect([await held(order.id), await waiting(order.id)]).toEqual([200, 0]);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('cancelling one of two POs puts back only its own part', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 200 });
    const need = await demandOf(order.id);
    const first = await buy(need.id, { quantity: 100 }, 'Supplier A');
    const second = await buy(need.id, { quantity: 60 }, 'Supplier B');
    let d = await demand(need.id);
    expect({ status: d.status, ordered: d.orderedQuantity }).toEqual({ status: 'open', ordered: 160 });
    await expectDemandsAgree(h, { salesOrderId: order.id });

    await cancelPo(first.id);
    d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'open', quantity: 200, ordered: 60 });
    const row = await queueRow(need.id, w.product.sku);
    expect({ onPo: row.onPoQuantity, toOrder: row.toOrderQuantity, parts: row.purchaseOrderParts.map((p: any) => p.poNumber) }).toEqual({ onPo: 60, toOrder: 140, parts: [second.poNumber] });
    expect((await h.prisma.purchaseOrderLine.findUnique({ where: { id: second.line.id } }))!.status).toBe('ordered');
    await expectDemandsAgree(h, { salesOrderId: order.id });

    // The second PO cancelled too: wholly off a PO again, as before.
    await cancelPo(second.id);
    d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'open', quantity: 200, ordered: 0 });
    await expectDemandsAgree(h, { salesOrderId: order.id });
    const third = await buy(need.id, null);
    expect(third.line.orderedQuantity).toBe(200);
    expect((await demand(need.id)).status).toBe('ordered');
  });

  it('stock from elsewhere shrinks only the part not on a PO', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 200 });
    const need = await demandOf(order.id);
    const po = await buy(need.id, { quantity: 100 });
    await manualGrn(w, 50);
    let d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'open', quantity: 150, ordered: 100 });
    expect((await queueRow(need.id, w.product.sku)).toOrderQuantity).toBe(50);
    await expectDemandsAgree(h, { salesOrderId: order.id });

    // More than the part to order: the PO part stays, the demand is now wholly on its PO.
    await manualGrn(w, 120);
    expect(await waiting(order.id)).toBe(30);
    d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'ordered', quantity: 100, ordered: 100 });
    await expectDemandsAgree(h, { salesOrderId: order.id });

    await receive(w, po.id, po.line.id, 100);
    expect([await held(order.id), await waiting(order.id)]).toEqual([200, 0]);
    await expectStockBooksAgree(h, w.product.id);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('reducing the order takes the part still to order first, then marks the PO part', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 200 });
    const need = await demandOf(order.id);
    await buy(need.id, { quantity: 100 });
    const line = (await h.prisma.salesOrderLine.findFirst({ where: { salesOrderId: order.id } }))!;
    await admin.gql(`mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`, {
      input: { salesOrderLineId: line.id, newQuantity: 50, reason: 'Customer needs less', idempotencyKey: `HT-PPO-RD-${stamp()}` },
    });
    const d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'ordered', quantity: 100, ordered: 100 });
    expect((d.metadata as any).notNeededByOrder?.[0]?.quantity).toBe(50);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('cancelling the order drops the part still to order; the PO part stays on its PO', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 200 });
    const need = await demandOf(order.id);
    await buy(need.id, { quantity: 100 });
    await cancelOrder(admin, order.id);
    const d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'ordered', quantity: 100, ordered: 100 });
    expect((d.metadata as any).sourceOrderCancelled?.notOnPoDropped).toBe(100);
  });

  it('quote → order → part PO → order cancelled: the part still to order is dropped, the PO part stays', async () => {
    const w = await h.world(admin, { stock: 0 });
    const quote = await w.createQuote([w.line({ qty: 200 })]);
    const order = await w.convertQuote(quote.id);
    const need = await demandOf(order.id);
    expect(need.quantity).toBe(200);
    const po = await buy(need.id, { quantity: 100 });
    await cancelOrder(admin, order.id);
    const d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'ordered', quantity: 100, ordered: 100 });
    expect((d.metadata as any).sourceOrderCancelled?.notOnPoDropped).toBe(100);
    expect((await h.prisma.purchaseOrderLine.findUnique({ where: { id: po.line.id } }))!.status).toBe('ordered');
    await expectDemandsAgree(h, { salesOrderId: order.id });
    // The quote clean-up afterwards finds nothing more to drop.
    await w.cancelQuote(quote.id);
    const after = await demand(need.id);
    expect({ status: after.status, quantity: after.quantity }).toEqual({ status: 'ordered', quantity: 100 });
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('quote clean-up of an order cancelled before it settled its demands uses the same rule', async () => {
    const w = await h.world(admin, { stock: 0 });
    const other: any = await w.createProduct();
    const quote = await w.createQuote([w.line({ qty: 200 }), w.line({ qty: 30, productId: other.id, sku: other.sku, name: other.name })]);
    const order = await w.convertQuote(quote.id);
    const demands = await h.prisma.purchaseDemand.findMany({ where: { sourceOrderId: order.id }, orderBy: { quantity: 'desc' } });
    const [partOrdered, neverOrdered] = demands;
    expect([partOrdered.quantity, neverOrdered.quantity]).toEqual([200, 30]);
    await buy(partOrdered.id, { quantity: 100 });
    // An order left cancelled with its demands untouched (as older data may be): the quote clean-up settles them.
    await h.prisma.salesOrder.update({ where: { id: order.id }, data: { status: 'cancelled' } });
    await h.prisma.reservation.updateMany({ where: { salesOrderId: order.id }, data: { status: 'released' } });
    await w.cancelQuote(quote.id);
    const part = await demand(partOrdered.id);
    expect({ status: part.status, quantity: part.quantity, ordered: part.orderedQuantity }).toEqual({ status: 'ordered', quantity: 100, ordered: 100 });
    expect((part.metadata as any).sourceOrderCancelled?.notOnPoDropped).toBe(100);
    expect((await demand(neverOrdered.id)).status).toBe('cancelled');
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('two taps at once ordering the rest of a demand never order more than it needs', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 200 });
    const need = await demandOf(order.id);
    await buy(need.id, { quantity: 100 });
    const results = await Promise.all([
      createPoRaw(need.id, { quantity: 100 }, 'Supplier A'),
      createPoRaw(need.id, null, 'Supplier B'),
      createPoRaw(need.id, { quantity: 60 }, 'Supplier C'),
    ]);
    const ok = results.filter((r) => !r.errors?.length);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results.filter((x) => x.errors?.length)) {
      expect(r.errors![0].message).toMatch(/already on|still to order|at the same moment/);
    }
    const lines = await h.prisma.purchaseOrderLine.findMany({ where: { purchaseDemandId: need.id } });
    const onOrder = lines.reduce((t, line) => t + line.orderedQuantity, 0);
    expect(onOrder).toBeLessThanOrEqual(200);
    const d = await demand(need.id);
    expect(d.orderedQuantity).toBe(onOrder);
    expect(d.orderedQuantity).toBeLessThanOrEqual(d.quantity);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('without a quantity the whole demand goes on the PO, as before', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 5 });
    const need = await demandOf(order.id);
    const po = await buy(need.id, null);
    expect(po.line.orderedQuantity).toBe(5);
    expect((po.line.metadata as any).demandPart).toBeUndefined();
    const d = await demand(need.id);
    expect({ status: d.status, quantity: d.quantity, ordered: d.orderedQuantity }).toEqual({ status: 'ordered', quantity: 5, ordered: 5 });
    const audit = (await h.prisma.auditEvent.findFirst({ where: { action: 'purchase_order.create', entityId: po.id } }))!;
    expect((audit.metadata as any).demandParts).toEqual([expect.objectContaining({ quantity: 5, leftToOrder: 0, part: false })]);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('rejects a zero, fractional or too large part', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 20 });
    const need = await demandOf(order.id);
    expect((await createPoRaw(need.id, { quantity: 0 })).errors?.[0]?.message).toMatch(/positive whole number/);
    expect((await createPoRaw(need.id, { quantity: 2.5 })).errors?.[0]?.message).toMatch(/whole number/);
    expect((await createPoRaw(need.id, { quantity: 21 })).errors?.[0]?.message).toMatch(/only 20 .*still to order/);
    expect(await h.prisma.purchaseOrderLine.count({ where: { purchaseDemandId: need.id } })).toBe(0);
    expect((await demand(need.id)).status).toBe('open');
  });

  it('a boxed tile is ordered in parts of whole boxes', async () => {
    const w = await h.world(admin, { stock: 0 });
    const sku = `HT-PPO-TILE-${stamp()}`;
    const tile = { ...(await admin.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name } }`, {
      input: {
        sku, internalCode: sku, name: `Harness tile ${sku}`, category: 'Tiles', brand: 'Harness', finish: 'Glossy',
        unit: 'BOX', baseUom: 'PC', purchaseUom: 'BOX', salesUom: 'BOX', piecesPerPack: 10, allowLoose: false,
        defaultMrpInclusive: 590, defaultNrpInclusive: 500, floorPriceInclusive: 400,
        priceRateBasis: 'PIECE', priceUom: 'PC', mrpSource: 'MANUAL', taxClass: 'GST_18',
      },
    })).createProduct, piecesPerPack: 10 };
    const order = await w.directOrder({ lines: [tileLine(w, tile, 20) as any], paymentMode: 'credit' });
    const need = await demandOf(order.id);
    expect(need.quantity).toBe(200);

    expect((await createPoRaw(need.id, { quantity: 105 })).errors?.[0]?.message).toMatch(/whole boxes/);
    const first = await buy(need.id, { boxes: 7 });
    expect(first.line.orderedQuantity).toBe(70);
    const second = await buy(need.id, { quantity: 50 });
    expect(second.line.orderedQuantity).toBe(50);
    let d = await demand(need.id);
    expect({ status: d.status, ordered: d.orderedQuantity }).toEqual({ status: 'open', ordered: 120 });
    const row = await queueRow(need.id, tile.sku);
    expect(row.toOrderQuantity).toBe(80);
    await expectDemandsAgree(h, { salesOrderId: order.id });

    const third = await buy(need.id, null);
    expect(third.line.orderedQuantity).toBe(80);
    d = await demand(need.id);
    expect({ status: d.status, ordered: d.orderedQuantity }).toEqual({ status: 'ordered', ordered: 200 });
    await admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, {
      input: { purchaseOrderId: first.id, locationId: w.location.id, idempotencyKey: `HT-PPO-T-${stamp()}`, lines: JSON.stringify([{ purchaseOrderLineId: first.line.id, boxes: 7, enteredUnitCost: 4000, rateUom: 'BOX' }]) },
    });
    expect([await held(order.id), await waiting(order.id)]).toEqual([70, 130]);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });
});
