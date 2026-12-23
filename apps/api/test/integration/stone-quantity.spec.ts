/** Granite and stone: one awkward quantity (37.35 sq ft) all the way through, exact at every step. */
import { Harness, Session, World, stamp } from '../harness';
import { expectDemandsAgree, expectStockBooksAgree, lotsAt, orderLines } from '../stock-helpers';
import { paise } from '../money-support';

let h: Harness; let admin: Session; let w: World;
beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
afterAll(async () => { await h.close(); });

const stone = async (extra: Record<string, any> = {}) => (await admin.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name } }`, { input: {
  sku: `HT-STONE-${stamp()}`, name: 'Harness black granite', category: 'Granite', brand: 'Harness', finish: 'Polished', stoneType: 'granite', thicknessMm: 18,
  defaultMrpInclusive: 140, defaultNrpInclusive: 140, floorPriceInclusive: 100, mrpSource: 'MANUAL', taxClass: 'GST_18', ...extra,
} })).createProduct as { id: string; sku: string; name: string };
const line = (p: { id: string; sku: string; name: string }, qty: number) => ({ ...w.line({ qty, productId: p.id, sku: p.sku, name: p.name, rate: 140 }), category: 'Granite', finish: 'Polished', unit: 'SQFT', mrpRateBasis: 'AREA' });
const receive = async (p: { id: string }, row: Record<string, any>) => (await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: {
  vendorName: 'Harness quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: `HT-SG-${stamp()}`, lines: JSON.stringify([{ productId: p.id, enteredUnitCost: 85.5, rateUom: 'SQFT', ...row }]) } })).createManualGoodsReceipt;
const refuse = async (run: Promise<any>) => run.then(() => '', (error) => String(error.message));
const send = async (orderId: string, base: number) => {
  const [l] = await orderLines(h, orderId);
  return (await admin.gql(`mutation($input: MakeDispatchLoadInput!) { makeDispatchLoad(input: $input) }`, { input: { idempotencyKey: `HT-SL-${stamp()}`, transportMode: 'own_vehicle', vehicleNumber: 'GJ 05 XX 0101', orders: [{ salesOrderId: orderId, lines: [{ salesOrderLineId: l.id, quantity: base }] }] } })).makeDispatchLoad.slips[0].id as string;
};
const deliver = (id: string) => admin.gql(`mutation($ids: [ID!]!, $proof: ConfirmDeliveryInput!) { confirmDeliveries(ids: $ids, proof: $proof) }`, { ids: [id], proof: { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true } });

describe('stone in sq ft', () => {
  beforeAll(async () => { w = await h.world(admin, { stock: 1 }); });

  it('is always stocked in hundredths, whatever units the screen sends; tiles and stocked items cannot turn into stone', async () => {
    const p = await stone({ unit: 'PC', baseUom: 'PC', piecesPerPack: 7 });
    expect(await h.prisma.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ unit: 'SQFT', baseUom: 'SQFT100', piecesPerPack: 100, coveragePerPack: 1, priceRateBasis: 'AREA', priceUom: 'SQFT', allowLoose: true, stoneType: 'granite', thicknessMm: 18 });
    await admin.gql(`mutation($id: ID!, $input: UpdateProductInput!) { updateProduct(id: $id, input: $input) { id } }`, { id: p.id, input: { unit: 'BOX', name: 'Renamed granite' } });
    expect(await h.prisma.product.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({ name: 'Renamed granite', unit: 'SQFT', baseUom: 'SQFT100' });
    expect(await refuse(stone({ category: 'Tiles' }))).toMatch(/own category/);
    expect(await refuse(admin.gql(`mutation($id: ID!, $input: UpdateProductInput!) { updateProduct(id: $id, input: $input) { id } }`, { id: w.product.id, input: { stoneType: 'marble' } }))).toMatch(/new item/);
  });

  it('37.35 sq ft: slabs in, quote, two orders, send in parts, return, and nothing is lost', async () => {
    const p = await stone();
    // 9.5 x 3 = 28.50, 9.25 x 3 = 27.75, 8 x 2.75 = 22.00, 7.33 x 2.67 = 19.5711 -> 19.57
    await receive(p, { slabs: [[9.5, 3], [9.25, 3], [8, 2.75], [7.33, 2.67]].map(([lengthFt, widthFt]) => ({ lengthFt, widthFt })) });
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 9782, reserved: 0 });
    const [balance] = await lotsAt(h, p.id, w.location.id) as any[];
    const lot = await h.prisma.inventoryLot.findUniqueOrThrow({ where: { id: balance.lotId } });
    expect([Number(lot.unitCost), (lot.slabs as any[]).map((slab) => slab.sqft)]).toEqual([0.855, [28.5, 27.75, 22, 19.57]]);

    const quote = await w.createQuote([line(p, 37.35)] as any);
    const row = await h.prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
    // 37.35 x 140 = 5,229.00; GST 18% = 941.22
    expect(Number(row.commercialTotal)).toBe(6170.22);
    expect((row.lines as any[])[0]).toMatchObject({ qty: 37.35, unit: 'SQFT', baseUom: 'SQFT100' });
    const first = await w.convertQuote(quote.id, { picks: { 0: 12.1 }, paymentMode: 'cash' });
    expect(await refuse(w.convertQuote(quote.id, { picks: { 0: 25.26 }, paymentMode: 'cash' }))).toMatch(/only 25.25 remaining/);
    const second = await w.convertQuote(quote.id, { picks: { 0: 25.25 }, paymentMode: 'cash' });
    const totals = await Promise.all([first, second].map((o) => h.prisma.salesOrder.findUniqueOrThrow({ where: { id: o.id } })));
    expect(totals.reduce((sum, o) => sum + paise(o.totalAmount), 0)).toBe(617022);
    expect((await h.prisma.quoteLine.findMany({ where: { quoteId: quote.id } }))[0]).toMatchObject({ quantity: 37.35, orderedQuantity: 37.35, status: 'fully_ordered' });
    expect((await orderLines(h, second.id))[0]).toMatchObject({ orderedQuantity: 25.25, reservedQuantity: 25.25, backorderedQuantity: 0 });
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 9782, reserved: 3735 });

    const slip = await send(second.id, 1005);
    expect((await orderLines(h, second.id))[0]).toMatchObject({ dispatchedQuantity: 10.05, reservedQuantity: 15.2 });
    await deliver(slip);
    await deliver(await send(second.id, 1520));
    expect((await orderLines(h, second.id))[0]).toMatchObject({ dispatchedQuantity: 25.25, deliveredQuantity: 25.25, reservedQuantity: 0 });
    expect((await w.order(second.id))!.status).toBe('delivered');
    const kept = await h.prisma.dispatchLine.findFirstOrThrow({ where: { challanId: slip } });
    await admin.gql(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: { salesOrderId: second.id, challanId: slip, customerId: w.customer.id, locationId: w.location.id, reason: 'Extra quantity left over', refundMode: 'store_credit', refundAmount: 0, receive: true, idempotencyKey: stamp(), lines: JSON.stringify([{ dispatchLineId: kept.id, productId: p.id, sku: p.sku, name: p.name, quantity: 337, disposition: 'resell' }]) } });
    expect((await orderLines(h, second.id))[0].returnedQuantity).toBe(3.37);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 9782 - 2525 + 337, reserved: 1210 });
  });

  it('less than one sq ft, more than is in stock, and a change of the order stay exact', async () => {
    const p = await stone();
    await receive(p, { sqft: 10.25 });
    const small = await w.createQuote([line(p, 0.5)] as any);
    const half = await w.convertQuote(small.id, { paymentMode: 'cash' });
    expect(Number((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: half.id } })).totalAmount)).toBe(82.6);
    const order = await w.directOrder({ lines: [line(p, 20.4)] as any });
    expect((await orderLines(h, order.id))[0]).toMatchObject({ orderedQuantity: 20.4, reservedQuantity: 9.75, backorderedQuantity: 10.65 });
    await expectDemandsAgree(h, { salesOrderId: order.id });
    await receive(p, { sqft: 10.65 });
    expect((await orderLines(h, order.id))[0]).toMatchObject({ reservedQuantity: 20.4, backorderedQuantity: 0 });
    const [l] = await orderLines(h, order.id);
    await admin.gql(`mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`, { input: { salesOrderLineId: l.id, newQuantity: 7.77, reason: 'Customer needs less', idempotencyKey: stamp() } });
    expect((await orderLines(h, order.id))[0]).toMatchObject({ orderedQuantity: 7.77, reservedQuantity: 7.77 });
    // 7.77 x 140 = 1,087.80 + 18% 195.80 = 1,283.60
    expect(Number((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: order.id } })).totalAmount)).toBe(1283.6);
    await admin.gql(`mutation($input: IncreaseOrderLineInput!) { increaseOrderLine(input: $input) }`, { input: { salesOrderLineId: l.id, newQuantity: 8.01, reason: 'Customer needs more', idempotencyKey: stamp() } });
    expect((await orderLines(h, order.id))[0]).toMatchObject({ orderedQuantity: 8.01, reservedQuantity: 8.01 });
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 2090, reserved: 851 });
  });

  it('sizes a computer cannot hold exactly go out in full, and the rest of a quote is exact', async () => {
    const p = await stone();
    await receive(p, { sqft: 900 });
    let sent = 0;
    for (const sqft of [64.1, 0.29, 2.01, 128.2, 1.15, 8.2]) {
      const order = await w.directOrder({ lines: [line(p, sqft)] as any });
      const base = Math.round(sqft * 100); sent += base;
      await deliver(await send(order.id, base));
      expect((await orderLines(h, order.id))[0]).toMatchObject({ dispatchedQuantity: sqft, deliveredQuantity: sqft, reservedQuantity: 0, backorderedQuantity: 0 });
      expect((await w.order(order.id))!.status).toBe('delivered');
    }
    // What waits is exact from the first save, not only after stock comes in.
    const short = await stone(); await receive(short, { sqft: 96.73 });
    const waits = await w.directOrder({ lines: [line(short, 100.1)] as any });
    expect((await orderLines(h, waits.id))[0]).toMatchObject({ reservedQuantity: 96.73, backorderedQuantity: 3.37 });
    expect((await h.prisma.auditEvent.findFirstOrThrow({ where: { entityId: waits.id, action: 'order.stock_reserved' } })).summary).toContain('3.37 SQFT waiting');
    // Many small parts of one order add up to exactly the order.
    const parts = await w.directOrder({ lines: [line(p, 6.41)] as any });
    for (const base of [10, 29, 201, 57, 115, 229]) await deliver(await send(parts.id, base));
    expect((await orderLines(h, parts.id))[0]).toMatchObject({ dispatchedQuantity: 6.41, deliveredQuantity: 6.41 });
    expect((await w.order(parts.id))!.status).toBe('delivered');
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 90000 - sent - 641, reserved: 0 });
    for (const [whole, first, rest] of [[10.3, 0.1, 10.2], [100.4, 33.3, 67.1], [0.3, 0.1, 0.2]]) {
      const quote = await w.createQuote([line(p, whole)] as any);
      await w.convertQuote(quote.id, { picks: { 0: first }, paymentMode: 'cash' });
      expect((await w.quoteFulfillment(quote.id)).lines[0].remaining).toBe(rest);
      await w.convertQuote(quote.id, { paymentMode: 'cash' });
      expect((await h.prisma.quoteLine.findFirstOrThrow({ where: { quoteId: quote.id } }))).toMatchObject({ orderedQuantity: whole, status: 'fully_ordered' });
    }
  });

  it('three decimals are refused with a clear message; other goods still take whole numbers only', async () => {
    const p = await stone();
    expect(await refuse(w.createQuote([line(p, 1.234)] as any))).toMatch(/two decimals/);
    expect(await refuse(receive(p, { sqft: 1.234 }))).toMatch(/two decimals/);
    expect(await refuse(receive(p, { slabs: [{ lengthFt: 9, widthFt: 0 }] }))).toMatch(/slab 1 needs/);
    expect(await refuse(w.createQuote([w.line({ qty: 1.5 })]))).toMatch(/whole/);
  });

  it('a purchase order at Rs 85.50 a sq ft: billed and costed to the paisa', async () => {
    const p = await stone();
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness quarry', taxRate: 18, lines: JSON.stringify([{ productId: p.id, sqft: 1237.45, enteredUnitCost: 85.5, rateUom: 'SQFT' }]) } })).createPurchaseOrder;
    const row: any = await h.prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
    // 1,237.45 x 85.50 = 1,05,801.98 (105801.975); GST 19,044.36
    expect([Number(row.taxableValue), Number(row.grandTotal)]).toEqual([105801.98, 124846.34]);
    const poLine = await h.prisma.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
    expect([poLine.orderedQuantity, Number(poLine.unitCost)]).toEqual([123745, 0.855]);
    await admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input: { purchaseOrderId: po.id, locationId: w.location.id, idempotencyKey: stamp(), lines: JSON.stringify([{ purchaseOrderLineId: poLine.id, sqft: 1237.45 }]) } });
    expect((await h.prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status).toBe('received');
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 123745 });
  });
});
