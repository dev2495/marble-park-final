import { Harness, Session, World, stamp } from '../harness';
import { expectStockBooksAgree, orderLines, tileLine } from '../stock-helpers';
import { evaluateStockAlertTransitionsTx } from '../../src/modules/inventory/stock-alerts';
import { stockStatus } from '../../src/modules/common/stock-status';
import { publicToken } from '../../src/modules/products/public-catalogue.service';

/**
 * Workstream B: one-off items (came in once, will not be restocked). A normal Product row with
 * lifecycle 'one_off': quick add from a quote (also tiles), inline on a manual GRN, blocked order
 * beyond what is left, "Supplier can get more" (make regular), no alerts/reorder/website, archived
 * by the sold-out sweep, and regular items unchanged.
 */
describe('one-off items', () => {
  let h: Harness; let admin: Session; let sales: Session; let manager: Session;
  beforeAll(async () => {
    h = await Harness.boot();
    admin = await h.as('admin');
    sales = await h.as('sales');
    manager = await h.as('sales_manager');
  });
  afterAll(async () => { await h.close(); });

  const QUICK = `mutation($input: QuickAddProductInput!) { quickAddProduct(input: $input) }`;
  const MAKE_REGULAR = `mutation($id: ID!, $reason: String) { makeProductRegular(id: $id, reason: $reason) { id lifecycle status } }`;
  const SWEEP = `mutation { archiveSoldOutOneOffItems }`;
  const SEARCH = `query($q: String!) { globalSearch(query: $q) { products } }`;
  const GRN = `mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`;

  const product = (id: string) => h.prisma.product.findUnique({ where: { id } });
  const held = async (orderId: string) => (await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, status: 'reserved' } })).reduce((t, r) => t + r.quantity, 0);
  const waiting = async (orderId: string) => (await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, status: 'backordered' } })).reduce((t, r) => t + r.quantity, 0);
  const errorOf = (r: { errors?: any[] }) => (r.errors || []).map((e) => e.message).join(' | ');

  async function quickOneOff(s: Session, extra: Record<string, any> = {}) {
    const name = `Clearance basin ${stamp()}`;
    const res = await s.gql(QUICK, { input: { oneOff: true, name, category: 'Faucets', mrp: 2360, unit: 'PC', brand: 'Harness', ...extra } });
    return res.quickAddProduct as any;
  }
  const lineFor = (w: World, p: any, qty: number) => w.line({ qty, productId: p.id, sku: p.sku, name: p.name, rate: 2000 });
  async function grnLines(s: Session, w: World, lines: any[], key = `HT-OO-GRN-${stamp()}`) {
    return (await s.gql(GRN, { input: { vendorName: 'Harness clearance vendor', locationId: w.location.id, reason: 'One-off lot arrived', idempotencyKey: key, lines: JSON.stringify(lines) } })).createManualGoodsReceipt;
  }

  it('quick add in one-off mode (by sales): OO code, no stock, alerts off, follow-up and inward note for stores', async () => {
    const p = await quickOneOff(sales);
    expect(p.lifecycle).toBe('one_off');
    expect(p.sku).toMatch(/^OO-\d{4}-\d{4}$/);
    expect(p.internalCode).toBe(p.sku);
    expect(p).toMatchObject({ category: 'Faucets', unit: 'PC', baseUom: 'PC', salesUom: 'PC', priceRateBasis: 'PIECE', priceUom: 'PC', status: 'active' });
    expect(Number(p.defaultMrpInclusive)).toBe(2360);
    expect(p.tags).toEqual(expect.arrayContaining(['follow-up']));
    const balance = await h.prisma.inventoryBalance.findUnique({ where: { productId: p.id } });
    expect(balance).toMatchObject({ onHand: 0, available: 0, lowStockThreshold: 0 });
    expect(await h.prisma.inventoryLot.count({ where: { productId: p.id } })).toBe(0);
    expect(await h.prisma.auditEvent.count({ where: { entityId: p.id, action: 'product.one_off_create' } })).toBe(1);
    expect(await h.prisma.notification.count({ where: { entityId: p.id, type: 'one_off_inward', targetRole: 'inventory_manager' } })).toBe(1);
    const queue = (await admin.gql(`query { followUpQueue }`)).followUpQueue as any[];
    const item = queue.find((row) => row.id === p.id);
    expect(item).toMatchObject({ label: 'One-off item' });
    expect(item.missing).toContain('Inward on a GRN');
    // Two in a row get the next serial.
    const next = await quickOneOff(sales);
    expect(Number(next.sku.slice(-4))).toBe(Number(p.sku.slice(-4)) + 1);
  });

  it('regular quick add is unchanged: tiles still go to Tile Master, sales staff cannot quick add a regular SKU', async () => {
    const tile = await admin.gqlRaw(QUICK, { input: { name: `Regular tile ${stamp()}`, category: 'Tiles', mrp: 100 } });
    expect(errorOf(tile)).toMatch(/Tile Master/);
    const regular = await sales.gqlRaw(QUICK, { input: { name: `Regular sku ${stamp()}`, category: 'Faucets', mrp: 100 } });
    expect(errorOf(regular)).toMatch(/restricted/i);
    const ok = (await admin.gql(QUICK, { input: { name: `Regular sku ${stamp()}`, category: 'Faucets', mrp: 100 } })).quickAddProduct;
    expect(ok.lifecycle).toBe('regular');
    expect(ok.sku).toMatch(/^QA-/);
  });

  it('quick add of a one-off tile takes size, pieces and sq ft per box, and quotes and orders in boxes like a Tile Master tile', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await quickOneOff(sales, { category: 'Tiles', name: `Last lot tile ${stamp()}`, size: '600 x 1200 mm', piecesPerBox: 2, sqftPerBox: 15.5, mrp: 1500, mrpPer: 'BOX' });
    expect(tile).toMatchObject({ unit: 'BOX', baseUom: 'PC', purchaseUom: 'BOX', salesUom: 'BOX', piecesPerPack: 2, coveragePerPack: 15.5, priceRateBasis: 'PIECE', priceUom: 'PC', dimensions: '600 x 1200 mm', allowLoose: false });
    expect(Number(tile.defaultMrpInclusive)).toBe(750); // ₹1500 a box of 2 = ₹750 a piece
    const areaTile = await quickOneOff(sales, { category: 'Tiles', name: `Area tile ${stamp()}`, size: '800 x 800 mm', piecesPerBox: 3, sqftPerBox: 20.67, mrp: 95, mrpPer: 'SQFT' });
    expect(areaTile).toMatchObject({ priceRateBasis: 'AREA', priceUom: 'SQFT', coveragePerPack: 20.67 });
    const missing = await sales.gqlRaw(QUICK, { input: { oneOff: true, category: 'Tiles', name: `No size ${stamp()}`, mrp: 100, piecesPerBox: 2, sqftPerBox: 10 } });
    expect(errorOf(missing)).toMatch(/tile size/i);

    // Stores inward 5 boxes (10 pieces); the tile then sells in boxes, held in pieces.
    await grnLines(admin, w, [{ productId: tile.id, boxes: 5, enteredUnitCost: 900, rateUom: 'BOX' }]);
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 10, available: 10 });
    const t = { id: tile.id, sku: tile.sku, name: tile.name, piecesPerPack: 2 };
    const quote = await w.createQuote([tileLine(w, t, 3, 750)]);
    const order = await w.convertQuote(quote.id);
    expect(await held(order.id)).toBe(6);
    expect((await orderLines(h, order.id))[0]).toMatchObject({ orderedQuantity: 3, reservedQuantity: 3, backorderedQuantity: 0 });
    // 2 boxes left: 3 more is refused, in boxes.
    const quote2 = await w.createQuote([tileLine(w, t, 3, 750)]);
    const refused = await admin.gqlRaw(`mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`, {
      input: { quoteId: quote2.id, paymentMode: 'credit', idempotencyKey: `HT-OO-${stamp()}`, lines: JSON.stringify((await w.quoteFulfillment(quote2.id)).lines.map((l: any) => ({ quoteLineId: l.id, quantity: 3 }))) },
    });
    expect(errorOf(refused)).toBe(`Only 2 Box left. ${tile.name} is a one-off item and will not be restocked.`);
    await expectStockBooksAgree(h, tile.id);
  });

  it('a quote may go beyond the stock; an order beyond it is refused with the message, within it is fine', async () => {
    const w = await h.world(admin, { stock: 0 });
    const p = await quickOneOff(sales);
    await w.receiveGoods({ productId: p.id, qty: 5 });
    const quote = await w.createQuote([lineFor(w, p, 8)]);
    expect(quote.id).toBeTruthy();
    const search = (await sales.gql(SEARCH, { q: p.sku })).globalSearch.products as any[];
    expect(search.find((row) => row.id === p.id)).toMatchObject({ lifecycle: 'one_off', oneOff: { available: 5, unit: 'PC', label: 'One-off · 5 PC left' } });

    const fromQuote = await admin.gqlRaw(`mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`, {
      input: { quoteId: quote.id, paymentMode: 'credit', idempotencyKey: `HT-OO-${stamp()}`, lines: JSON.stringify((await w.quoteFulfillment(quote.id)).lines.map((l: any) => ({ quoteLineId: l.id, quantity: 8 }))) },
    });
    const message = `Only 5 PC left. ${p.name} is a one-off item and will not be restocked.`;
    expect(errorOf(fromQuote)).toBe(message);
    expect(fromQuote.errors?.[0]?.extensions).toMatchObject({ code: 'ONE_OFF_SHORT', field: p.id });
    const direct = await admin.gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', idempotencyKey: `HT-OO-${stamp()}`, lines: JSON.stringify([lineFor(w, p, 3), { ...lineFor(w, p, 3), area: 'Kitchen' }]) },
    });
    expect(errorOf(direct)).toBe(message); // 3 + 3 in two rooms is 6
    expect(await h.prisma.salesOrderLine.count({ where: { productId: p.id } })).toBe(0);

    const order = await w.convertQuote(quote.id, { picks: { 0: 5 } });
    expect(await held(order.id)).toBe(5);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 5, reserved: 5, available: 0 });
  });

  it('"Supplier can get more": the item turns regular and the order then waits with a purchase demand', async () => {
    const w = await h.world(admin, { stock: 0 });
    const p = await quickOneOff(sales);
    await w.receiveGoods({ productId: p.id, qty: 5 });
    const refused = await admin.gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', idempotencyKey: `HT-OO-${stamp()}`, lines: JSON.stringify([lineFor(w, p, 8)]) },
    });
    expect(errorOf(refused)).toMatch(/^Only 5 PC left\./);
    // Sales staff cannot take that call.
    expect(errorOf(await sales.gqlRaw(MAKE_REGULAR, { id: p.id, reason: 'Supplier can get more' }))).toMatch(/restricted/i);
    const made = (await manager.gql(MAKE_REGULAR, { id: p.id, reason: 'Supplier can get more' })).makeProductRegular;
    expect(made).toMatchObject({ lifecycle: 'regular', status: 'active' });
    expect(await h.prisma.auditEvent.count({ where: { entityId: p.id, action: 'product.made_regular' } })).toBe(1);
    expect((await h.prisma.inventoryBalance.findUnique({ where: { productId: p.id } }))?.lowStockThreshold).toBe(5);

    const order = await w.directOrder({ lines: [lineFor(w, p, 8)] });
    expect(await held(order.id)).toBe(5);
    expect(await waiting(order.id)).toBe(3);
    const demand = await h.prisma.purchaseDemand.findMany({ where: { sourceOrderId: order.id, productId: p.id } });
    expect(demand.reduce((t, d) => t + d.quantity, 0)).toBe(3);
    await expectStockBooksAgree(h, p.id);
  });

  it('a manual GRN creates a new one-off item, its lot and its stock in one receipt (tile in boxes too); sales cannot post a GRN', async () => {
    const w = await h.world(admin, { stock: 0 });
    const basinName = `GRN clearance basin ${stamp()}`;
    const tileName = `GRN last lot tile ${stamp()}`;
    const key = `HT-OO-GRN-${stamp()}`;
    const lines = [
      { newOneOff: { name: basinName, category: 'Sanitaryware', unit: 'PC', mrp: 5900, brand: 'Harness' }, receivedQuantity: 3, enteredUnitCost: 2500, rateUom: 'PC' },
      { newOneOff: { name: tileName, category: 'Tiles', size: '600 x 600 mm', piecesPerBox: 4, sqftPerBox: 15.5, mrp: 80, mrpPer: 'SQFT' }, boxes: 7, enteredUnitCost: 1200, rateUom: 'BOX' },
      { productId: w.product.id, receivedQuantity: 2, enteredUnitCost: 700, rateUom: 'PC' },
    ];
    const blocked = await sales.gqlRaw(GRN, { input: { vendorName: 'Harness', locationId: w.location.id, reason: 'x', idempotencyKey: `HT-OO-GRN-${stamp()}`, lines: JSON.stringify(lines) } });
    expect(errorOf(blocked)).toMatch(/restricted/i);
    expect(await h.prisma.product.count({ where: { name: basinName } })).toBe(0);

    const grn = await grnLines(admin, w, lines, key);
    const again = await grnLines(admin, w, lines, key); // a retry with the same key posts nothing new
    expect(again.id).toBe(grn.id);
    const receiptLines = await h.prisma.goodsReceiptLine.findMany({ where: { goodsReceiptNoteId: grn.id }, orderBy: { id: 'asc' } });
    expect(receiptLines).toHaveLength(3);
    const basin = await h.prisma.product.findFirstOrThrow({ where: { name: basinName } });
    const tile = await h.prisma.product.findFirstOrThrow({ where: { name: tileName } });
    expect(await h.prisma.product.count({ where: { name: { in: [basinName, tileName] } } })).toBe(2);
    expect(basin).toMatchObject({ lifecycle: 'one_off', category: 'Sanitaryware', unit: 'PC' });
    expect(tile).toMatchObject({ lifecycle: 'one_off', unit: 'BOX', baseUom: 'PC', piecesPerPack: 4, priceRateBasis: 'AREA', priceUom: 'SQFT' });
    for (const p of [basin, tile]) {
      const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: p.id } });
      expect(lot).toMatchObject({ sourceType: 'manual_grn', sourceId: grn.id });
      expect(receiptLines.some((l) => l.productId === p.id && l.lotId === lot.id)).toBe(true);
    }
    expect(await expectStockBooksAgree(h, basin.id)).toMatchObject({ onHand: 3, available: 3 });
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 28, available: 28 });
    const audit = await h.prisma.auditEvent.findFirstOrThrow({ where: { entityId: grn.id, action: 'grn.manual_post' } });
    expect(audit.summary).toContain(basin.sku);
    expect(await h.prisma.auditEvent.count({ where: { entityId: { in: [basin.id, tile.id] }, action: 'product.one_off_create' } })).toBe(2);
  });

  it('a one-off added from a quote with no stock: the order waits, the GRN fills it, then more is refused', async () => {
    const w = await h.world(admin, { stock: 0 });
    const p = await quickOneOff(sales);
    const order = await w.directOrder({ lines: [lineFor(w, p, 4)] });
    expect(await waiting(order.id)).toBe(4);
    await grnLines(admin, w, [{ productId: p.id, receivedQuantity: 6, enteredUnitCost: 900, rateUom: 'PC' }]);
    expect(await held(order.id)).toBe(4);
    expect(await waiting(order.id)).toBe(0);
    expect((await orderLines(h, order.id))[0]).toMatchObject({ reservedQuantity: 4, backorderedQuantity: 0 });
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 6, reserved: 4, available: 2 });
    const more = await admin.gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', idempotencyKey: `HT-OO-${stamp()}`, lines: JSON.stringify([lineFor(w, p, 3)]) },
    });
    expect(errorOf(more)).toBe(`Only 2 PC left. ${p.name} is a one-off item and will not be restocked.`);
  });

  it('one-off items raise no low-stock alert, no reorder suggestion and are never "running low"', async () => {
    const w = await h.world(admin, { stock: 0 });
    const oneOff = await quickOneOff(sales);
    await w.receiveGoods({ productId: oneOff.id, qty: 2 });
    const regular = await w.createProduct({ name: `Regular alert ${stamp()}` });
    await w.receiveGoods({ productId: regular.id, qty: 2 });
    // Even when someone sets alert levels and a reorder point on the one-off:
    for (const id of [oneOff.id, regular.id]) {
      await h.prisma.inventoryBalance.update({ where: { productId: id }, data: { lowStockThreshold: 5, criticalStockThreshold: 3 } });
      await h.prisma.reorderPolicy.upsert({ where: { productId: id }, update: { reorderPoint: 10, reorderQuantity: 10, status: 'active', updatedAt: new Date() }, create: { id: `HT-RP-${stamp()}`, productId: id, reorderPoint: 10, reorderQuantity: 10, updatedAt: new Date() } });
    }
    await h.prisma.notification.deleteMany({ where: { entityId: { in: [oneOff.id, regular.id] }, type: { in: ['stock_warning', 'stock_critical'] } } });
    for (const id of [oneOff.id, regular.id]) {
      await h.prisma.$transaction((tx) => evaluateStockAlertTransitionsTx(tx, { productId: id, previousAvailable: 20, nextAvailable: 2 }));
    }
    expect(await h.prisma.notification.count({ where: { entityId: oneOff.id, type: { in: ['stock_warning', 'stock_critical'] } } })).toBe(0);
    expect(await h.prisma.notification.count({ where: { entityId: regular.id, type: { in: ['stock_warning', 'stock_critical'] } } })).toBeGreaterThan(0);

    const catalog = (await admin.gql(`query { reportCatalog }`)).reportCatalog as any[];
    const reorder = catalog.find((row) => row.title === 'Reorder exception list');
    expect(reorder).toBeTruthy();
    const report = (await admin.gql(`query($id: String!, $size: Int) { reportingReport(reportId: $id, pageSize: $size) }`, { id: reorder.id, size: 500 })).reportingReport;
    const suggested = (report.rows?.items || []).map((row: any) => row.sku);
    expect(suggested).toContain(regular.sku);
    expect(suggested).not.toContain(oneOff.sku);

    expect(stockStatus({ everStocked: true, onHand: 2, available: 2, threshold: 5, lifecycle: 'one_off' })).toBe('Healthy');
    expect(stockStatus({ everStocked: true, onHand: 2, available: 2, threshold: 5, lifecycle: 'regular' })).toBe('Running low');
    // MRP readiness lists leave them out.
    const readiness = (await admin.gql(`query($search: String) { productPricingReadinessPage(search: $search, status: "all") }`, { search: oneOff.sku })).productPricingReadinessPage;
    expect(readiness.rows.map((row: any) => row.id)).not.toContain(oneOff.id);
  });

  it('one-off items are hidden from the public catalogue, share links and staff customer links', async () => {
    const w = await h.world(admin, { stock: 1 });
    const p = await quickOneOff(sales);
    const regularToken = publicToken(14);
    const oneOffToken = publicToken(14);
    await h.prisma.product.update({ where: { id: w.product.id }, data: { publicToken: regularToken } as any });
    await h.prisma.product.update({ where: { id: p.id }, data: { publicToken: oneOffToken } as any });
    const Q = `query($t: String!) { publicCatalogueProduct(token: $t) }`;
    const regular = (await h.publicGql(Q, { t: regularToken })).data.publicCatalogueProduct;
    const hidden = (await h.publicGql(Q, { t: oneOffToken })).data.publicCatalogueProduct;
    if (regular.enabled) expect(regular.product).toBeTruthy();
    expect(hidden.product ?? null).toBeNull();
    const link = await admin.gqlRaw(`query($id: ID!) { productCustomerLink(productId: $id) }`, { id: p.id });
    expect(errorOf(link)).toMatch(/not shown on the website/);
    const share = await admin.gqlRaw(`mutation($input: CatalogueShareInput!) { createCatalogueShare(input: $input) }`, { input: { productIds: [w.product.id, p.id], title: 'Harness' } });
    expect(errorOf(share)).toMatch(/one-off item/);
  });

  it('a sold-out one-off leaves item search and is archived by the sweep; one still on an open quote stays; make regular brings it back', async () => {
    const w = await h.world(admin, { stock: 0 });
    const sold = await quickOneOff(sales);
    const quoted = await quickOneOff(sales);
    const neverIn = await quickOneOff(sales);
    await w.receiveGoods({ productId: sold.id, qty: 2 });
    await w.receiveGoods({ productId: quoted.id, qty: 1 });
    const order = await w.directOrder({ lines: [lineFor(w, sold, 2), { ...lineFor(w, quoted, 1), area: 'Bath' }], paymentMode: 'credit' });
    await w.ship(order.id);
    expect(await expectStockBooksAgree(h, sold.id)).toMatchObject({ onHand: 0 });
    expect(await expectStockBooksAgree(h, quoted.id)).toMatchObject({ onHand: 0 });
    await w.createQuote([lineFor(w, quoted, 1)]); // still asked for on an open quote
    const before = (await sales.gql(SEARCH, { q: sold.sku })).globalSearch.products as any[];
    expect(before.map((row) => row.id)).toContain(sold.id);

    await admin.gql(SWEEP);
    expect(await product(sold.id)).toMatchObject({ status: 'archived', lifecycle: 'one_off' });
    expect(await product(quoted.id)).toMatchObject({ status: 'active' });
    expect(await product(neverIn.id)).toMatchObject({ status: 'active' }); // still to be inwarded
    expect(await h.prisma.auditEvent.count({ where: { entityId: sold.id, action: 'product.one_off_archived' } })).toBe(1);
    const after = (await sales.gql(SEARCH, { q: sold.sku })).globalSearch.products as any[];
    expect(after.map((row) => row.id)).not.toContain(sold.id);
    // History intact: lot, ledger and the order line are still there.
    expect(await h.prisma.inventoryLot.count({ where: { productId: sold.id } })).toBe(1);
    expect(await h.prisma.salesOrderLine.count({ where: { salesOrderId: order.id, productId: sold.id } })).toBe(1);
    // Inventory people only.
    expect(errorOf(await sales.gqlRaw(SWEEP))).toMatch(/restricted/i);

    const back = (await admin.gql(MAKE_REGULAR, { id: sold.id, reason: 'It does come again' })).makeProductRegular;
    expect(back).toMatchObject({ lifecycle: 'regular', status: 'active' });
    const found = (await sales.gql(SEARCH, { q: sold.sku })).globalSearch.products as any[];
    expect(found.find((row) => row.id === sold.id)).toMatchObject({ lifecycle: 'regular' });
    expect(found.find((row) => row.id === sold.id)?.oneOff).toBeUndefined();
  });

  it('regular items behave exactly as before: an order beyond stock waits with a purchase demand', async () => {
    const w = await h.world(admin, { stock: 2 });
    expect((await product(w.product.id))?.lifecycle).toBe('regular');
    const order = await w.directOrder({ qty: 5 });
    expect(await held(order.id)).toBe(2);
    expect(await waiting(order.id)).toBe(3);
    const demand = await h.prisma.purchaseDemand.findMany({ where: { sourceOrderId: order.id } });
    expect(demand.reduce((t, d) => t + d.quantity, 0)).toBe(3);
    const search = (await sales.gql(SEARCH, { q: w.product.sku })).globalSearch.products as any[];
    expect(search.find((row) => row.id === w.product.id)?.oneOff).toBeUndefined();
    await admin.gql(SWEEP);
    expect((await product(w.product.id))?.status).toBe('active');
    await expectStockBooksAgree(h, w.product.id);
  });
});
