import { Harness, Session, World, stamp } from '../harness';
import { orderLines } from '../stock-helpers';
import { Transport, message, ok } from '../transport-helpers';

/** Freight on incoming goods beside the buying cost, and margin with every freight in it. */
describe('transport: incoming freight and margin', () => {
  let h: Harness; let admin: Session; let t: Transport;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); t = new Transport(h, admin); });
  afterAll(async () => { await h.close(); });

  const receive = async (w: World, lines: any[], freight?: any) => ok(await admin.gqlRaw(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: {
    vendorName: 'Harness vendor', locationId: w.location.id, reason: 'Harness', idempotencyKey: `HT-G-${stamp()}`, freight, lines: JSON.stringify(lines.map((line) => ({ rateUom: 'PC', ...line }))),
  } }), 'createManualGoodsReceipt');
  /** Through a purchase order, where a rate may still be missing when the goods come. */
  const receivePo = async (lines: Array<{ productId: string; quantity: number; rate?: number }>, freight?: any, locationId?: string) => {
    const po = ok(await admin.gqlRaw(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: `Vendor ${stamp()}`, lines: JSON.stringify(lines.map((line) => ({ productId: line.productId, quantity: line.quantity, ...(line.rate ? { enteredUnitCost: line.rate, unitCost: line.rate } : {}), rateUom: 'PC' }))) } }), 'createPurchaseOrder');
    const poLines = await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    return ok(await admin.gqlRaw(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input: { purchaseOrderId: po.id, idempotencyKey: `HT-R-${stamp()}`, locationId, freight, lines: JSON.stringify(lines.map((line) => ({ purchaseOrderLineId: poLines.find((row) => row.productId === line.productId)!.id, receivedQuantity: line.quantity }))) } }), 'receivePurchaseOrder');
  };
  const lots = async (receiptId: string) => (await h.prisma.inventoryLot.findMany({ where: { sourceId: receiptId }, orderBy: { lotNumber: 'asc' }, include: { balances: true } }));
  const paise = (lot: any) => Math.round(Number(lot.freightUnitCost) * Number(lot.balances[0].onHand) * 100);
  const correct = (id: string, freight: any, s = admin, reason = 'Quantity was typed wrong') => s.gqlRaw(`mutation($id: ID!, $freight: GoodsReceiptFreightInput!, $reason: String!) { correctReceiptFreight(id: $id, freight: $freight, reason: $reason) }`, { id, freight, reason });
  const items = async (w: World, weights: Array<number | null>) => Promise.all(weights.map(async (weightKg) => {
    const product = await w.createProduct({});
    if (weightKg) await h.prisma.product.update({ where: { id: product.id }, data: { weightKg } });
    return product;
  }));

  it('is spread over the batches exactly: by weight, else by value, else by quantity, and stock value does not move', async () => {
    const w = await h.world(admin, { stock: 0 });
    const [a, b, c] = await items(w, [2.5, 7, 0.333]);
    const rows = [{ productId: a.id, receivedQuantity: 7, enteredUnitCost: 100 }, { productId: b.id, receivedQuantity: 3, enteredUnitCost: 10 }, { productId: c.id, receivedQuantity: 11, enteredUnitCost: 1 }];
    const byWeight = await lots((await receive(w, rows, { terms: 'we_pay', amount: 1000.01, transporterName: `In ${stamp()}` })).id);
    // 17.5, 21 and 3.663 kg of 42.163.
    expect(byWeight.map(paise)).toEqual([41506, 49807, 8688]);
    expect(byWeight.map((lot) => (lot.metadata as any).freightAmount)).toEqual([415.06, 498.07, 86.88]);
    expect(byWeight.map((lot) => Number(lot.unitCost))).toEqual([100, 10, 1]);

    const [d, e] = await items(w, [5, null]); // one has no weight: by value, 200 and 100
    const byValue = await lots((await receive(w, [{ productId: d.id, receivedQuantity: 2, enteredUnitCost: 100 }, { productId: e.id, receivedQuantity: 1, enteredUnitCost: 100 }], { terms: 'in_bill', amount: 100 })).id);
    expect(byValue.map(paise)).toEqual([6667, 3333]);
    const [f, g] = await items(w, [null, null]); // a rate is still missing: by quantity
    const byQuantity = await lots((await receivePo([{ productId: f.id, quantity: 1, rate: 100 }, { productId: g.id, quantity: 3 }], { terms: 'we_pay', amount: 10 })).id);
    expect(byQuantity.map(paise)).toEqual([250, 750]);
    const plain = await lots((await receive(w, rows)).id);
    expect(plain.map((lot) => Number(lot.freightUnitCost))).toEqual([0, 0, 0]);
    expect(message(await admin.gqlRaw(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'X', idempotencyKey: `HT-G-${stamp()}`, freight: { terms: 'supplier_pays', amount: 5 }, lines: JSON.stringify([{ productId: a.id, receivedQuantity: 1, enteredUnitCost: 1, rateUom: 'PC' }]) } }))).toMatch(/supplier pays this freight/);
  });

  it('a purchase order receipt carries it too, and it can be corrected, with history, never below what is paid', async () => {
    const w = await h.world(admin, { stock: 0 });
    const po = ok(await admin.gqlRaw(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: `Vendor ${stamp()}`, lines: JSON.stringify([{ productId: w.product.id, quantity: 10, unitCost: 700, enteredUnitCost: 700, rateUom: 'PC' }]) } }), 'createPurchaseOrder');
    const poLine = (await h.prisma.purchaseOrderLine.findFirst({ where: { purchaseOrderId: po.id } }))!;
    const name = `PO carrier ${stamp()}`;
    const receipt = ok(await admin.gqlRaw(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input: { purchaseOrderId: po.id, idempotencyKey: `HT-R-${stamp()}`, freight: { terms: 'we_pay', amount: 333.33, transporterName: name }, lines: JSON.stringify([{ purchaseOrderLineId: poLine.id, receivedQuantity: 6 }, { purchaseOrderLineId: poLine.id, receivedQuantity: 4 }]) } }), 'receivePurchaseOrder');
    expect((await lots(receipt.id)).map(paise)).toEqual([20000, 13333]);
    expect(await h.prisma.transporter.count({ where: { name } })).toBe(1);

    ok(await t.payRaw([{ forType: 'receipt', forId: receipt.id, amount: 100 }]), 'payFreight');
    expect(message(await correct(receipt.id, { terms: 'we_pay', amount: 99, transporterName: name }))).toMatch(/₹100 of this freight is already paid/);
    expect(message(await correct(receipt.id, { terms: 'supplier_pays' }))).toMatch(/already paid/);
    const change = { terms: 'we_pay', amount: 500, transporterName: name.toUpperCase(), lrNumber: 'LR-5' };
    expect(message(await correct(receipt.id, change, await h.as('inventory_manager')))).toMatch(/Only the owner or an admin/); // they cannot see it
    ok(await correct(receipt.id, change), 'correctReceiptFreight');
    expect((await lots(receipt.id)).map(paise)).toEqual([30000, 20000]);
    expect((await lots(receipt.id)).map((lot) => Number(lot.unitCost))).toEqual([700, 700]);
    const saved = (await h.prisma.goodsReceiptNote.findUnique({ where: { id: receipt.id } }))!;
    expect((saved.metadata as any).corrections).toMatchObject([{ kind: 'freight', reason: 'Quantity was typed wrong', before: { freightCost: 333.33 }, after: { freightCost: 500, lrNumber: 'LR-5' } }]);
    expect((await correct(receipt.id, { terms: 'supplier_pays' }, await h.as('sales'))).errors?.length).toBe(1);
  });

  it("an order's margin holds charges, buying cost, incoming freight and its part of the trip; an order without freight reads as before", async () => {
    const w = await h.world(admin, { stock: 0, rate: 1000 });
    await h.prisma.product.update({ where: { id: w.product.id }, data: { weightKg: 10 } });
    await receive(w, [{ productId: w.product.id, receivedQuantity: 10, enteredUnitCost: 700 }], { terms: 'we_pay', amount: 50 }); // 5 a piece
    const order = await w.directOrder({ qty: 4 });
    ok(await admin.gqlRaw(`mutation($id: ID!, $charges: String!, $reason: String!) { setOrderCharges(salesOrderId: $id, charges: $charges, reason: $reason) }`, { id: order.id, reason: 'Rate agreed with the customer', charges: JSON.stringify([{ kind: 'freight', amount: 250 }]) }), 'setOrderCharges');
    const margin = async (id: string, s = admin) => (await s.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id })).salesOrderDetail.money.margin;
    expect(await margin(order.id)).toBeNull(); // nothing sent yet

    const line = (await orderLines(h, order.id))[0];
    const other = await t.ready(1, { weightKg: 20 });
    const load = await t.load({ freightTerms: 'charged', freightCost: 300, orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: line.id, quantity: 4 }] }, other.entry] });
    // Goods 4,000 + charges 250 - buying 2,800 - incoming 20 - 200 of the trip (40 of 60 kg) = 1,230
    expect(await margin(order.id)).toEqual({ goods: 4000, charges: 250, buying: 2800, incomingFreight: 20, outgoingFreight: 200, margin: 1230, percent: 28.9, missingCost: [], partSent: false });
    const detail = (await (await h.as('dispatch_ops')).gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: order.id })).salesOrderDetail;
    expect([detail.money.margin, detail.money.seesMargin]).toEqual([null, false]);

    // One came back: the margin follows what the customer kept.
    const [slipLine] = await h.prisma.dispatchLine.findMany({ where: { challanId: load.slips[0].id } });
    ok(await t.part(load.slips[0].id, [{ dispatchLineId: slipLine.id, cameBackGood: 1 }]), 'confirmPartDelivery');
    expect(await margin(order.id)).toMatchObject({ goods: 3000, buying: 2100, incomingFreight: 15, outgoingFreight: 200, partSent: true });
    ok(await t.costs(load.id, { freightTerms: 'customer_pays' }), 'saveTripCosts');
    expect(await margin(order.id)).toMatchObject({ outgoingFreight: 0 });

    const old = await h.world(admin, { stock: 2 }); const plain = await old.directOrder({ qty: 2 }); await old.ship(plain.id);
    expect(await margin(plain.id)).toEqual({ goods: 2000, charges: 0, buying: 1400, incomingFreight: 0, outgoingFreight: 0, margin: 600, percent: 30, missingCost: [], partSent: false });
    const unpriced = await h.world(admin, { stock: 0 }); await receivePo([{ productId: unpriced.product.id, quantity: 1 }], undefined, unpriced.location.id);
    const unknown = await unpriced.directOrder({ qty: 1 }); await unpriced.ship(unknown.id);
    expect(await margin(unknown.id)).toMatchObject({ margin: null, percent: null, missingCost: [unpriced.product.name] });
  });

  it('the realised margin report takes freight off, and says so only when there is some', async () => {
    const w = await h.world(admin, { stock: 0, rate: 1000 });
    const id = (await admin.gql(`{ reportCatalog }`)).reportCatalog.find((row: any) => row.title === 'Realised gross margin').id;
    const report = async () => (await admin.gql(`query($id: String!, $search: String) { reportingReport(reportId: $id, search: $search, pageSize: 200) }`, { id, search: w.product.sku })).reportingReport;
    await receive(w, [{ productId: w.product.id, receivedQuantity: 2, enteredUnitCost: 700 }], { terms: 'we_pay', amount: 60 });
    const order = await w.directOrder({ qty: 2, paymentMode: 'credit' }); const line = (await orderLines(h, order.id))[0];
    const load = await t.load({ freightCost: 100, orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: line.id, quantity: 2 }] }] });
    await w.invoice(order.id, load.slips[0].id);
    const found = await report();
    const card = (id: string) => found.summary.find((row: any) => row.id === id)?.current;
    expect(card('outgoing_freight')).toBeGreaterThanOrEqual(100);
    expect(Math.round((card('covered_revenue') - card('covered_cost') - card('incoming_freight') - card('outgoing_freight')) * 100)).toBe(Math.round(card('gross_margin') * 100));
    expect((found.rows.items || found.rows).find((row: any) => row.sku === w.product.sku)).toMatchObject({ taxableValue: 2000, capturedCost: 1400, incomingFreight: 60, outgoingFreight: 100, grossMargin: 440, marginPercent: 22 });
  });
});
