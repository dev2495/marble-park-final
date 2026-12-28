/** Stone on every screen, report and download: sq ft with two decimals, never the hundredths stock is kept in. */
import { Harness, Session, World, stamp } from '../harness';
import { expectStockBooksAgree, lotsAt } from '../stock-helpers';

let h: Harness; let admin: Session; let w: World;
beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); w = await h.world(admin, { stock: 7 }); });
afterAll(async () => { await h.close(); });

type Item = { id: string; sku: string; name: string };
const save = async (extra: Record<string, any> = {}) => (await admin.gql(`mutation($input: StoneItemInput!) { saveStoneItem(input: $input) }`, { input: { name: `Harness stone ${stamp()}`, stoneType: 'granite', mrp: 140, rate: 120, lowestRate: 100, thicknessMm: 18, colour: 'Black', finish: 'Polished', ...extra } })).saveStoneItem as Item & Record<string, any>;
const line = (p: Item, qty: number) => ({ ...w.line({ qty, productId: p.id, sku: p.sku, name: p.name, rate: 140 }), category: 'Granite', finish: 'Polished', unit: 'SQFT', mrpRateBasis: 'AREA' });
const receive = async (p: Item, row: Record<string, any>) => (await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: {
  vendorName: 'Harness quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: `HT-SS-${stamp()}`, lines: JSON.stringify([{ productId: p.id, enteredUnitCost: 85.5, rateUom: 'SQFT', ...row }]) } })).createManualGoodsReceipt;
const refuse = async (run: Promise<any>) => run.then(() => '', (error) => String(error.message));
const PRODUCT = `mutation($input: CreateProductInput!) { createProduct(input: $input) { id } }`;

/** Every number of hundredths the database holds for this item, as it would look if a screen printed it. */
async function hundredths(productId: string): Promise<string[]> {
  const db: any = h.prisma;
  const rows = [
    ...await db.inventoryLotBalance.findMany({ where: { lot: { productId } } }), ...await db.inventoryBalance.findMany({ where: { productId } }),
    ...await db.inventoryLotLedgerEntry.findMany({ where: { productId } }), ...await db.purchaseDemand.findMany({ where: { productId } }),
    ...await db.purchaseOrderLine.findMany({ where: { productId } }), ...await db.goodsReceiptLine.findMany({ where: { productId } }),
    ...await db.stockCountLine.findMany({ where: { productId } }), ...await db.stockTransferLine.findMany({ where: { productId } }),
    ...await db.reservation.findMany({ where: { productId } }), ...await db.openingStockLine.findMany({ where: { productId } }), ...await db.stockAdjustmentApproval.findMany({ where: { productId } }),
  ];
  const found = new Set<number>();
  for (const row of rows) for (const [key, value] of Object.entries(row)) if (typeof value === 'number' && Math.abs(value) >= 1000 && !/cost|value|threshold|reorder/i.test(key)) found.add(Math.abs(value));
  return Array.from(found).map(String);
}
/** Where in a reply the hundredths are, for example "lines.0.quantity 21357". */
const shapes = (value: string) => [value, Number(value).toLocaleString('en-IN')];
/** 21357, 21,357 or 21357.00, but not a part of a longer code. */
const anyOf = (texts: string[]) => new RegExp(`(^|[^\\w.,-])-?(?:${texts.join('|')})(\\.0+)?($|[^\\w,.]|[.,](?!\\d))`);
const built = new Map<string, RegExp>();
const pattern = (texts: string[]) => { const key = texts.join('|'); if (!built.has(key)) built.set(key, anyOf(texts)); return built.get(key)!; };
function leaks(reply: any, raw: string[], path = '', all = pattern(raw.flatMap(shapes))): string[] {
  if (reply && typeof reply === 'object') return Object.entries(reply).filter(([key]) => key !== 'idempotencyKey').flatMap(([key, value]) => leaks(value, raw, path ? `${path}.${key}` : key, all));
  if (reply == null || typeof reply === 'boolean') return [];
  // A document number (GRN/2026/1129-001) is not a quantity.
  const text = String(reply).replace(/\b[A-Z]{2,}\/\d{4}\/\d+(-\d+)?/g, '');
  // One look for all of them; which one it was matters only when something is found.
  return all.test(text) ? raw.filter((value) => pattern(shapes(value)).test(text)).map((value) => `${path} ${value}`) : [];
}
/** Totals over everything in the database. What they said before this stone existed cannot be its hundredths. */
const TOTALS: Array<[string, string]> = [['report reasons', '{ ownerReport(kind: "reasons") }'], ['managementReport', '{ managementReport }'], ['procurementSummary', '{ procurementSummary }'], ['inventoryDashboard', '{ inventoryDashboard { stats summary } }'], ['ownerCommandCenter', '{ ownerCommandCenter }']];
const PIECES = /[\d,.]+ (?:pc|box|kg|bag|set)\b/g;
function leaves(reply: any, path = ''): string[] {
  if (reply && typeof reply === 'object') return Object.entries(reply).flatMap(([key, value]) => leaves(value, path ? `${path}.${key}` : key));
  return [`${path} ${reply}`, ...(typeof reply === 'string' ? reply.match(PIECES) || [] : [])];
}
/** The reply without the leaves, and the piece totals inside a text, that already stood there. */
function onlyNew(reply: any, old: Set<string>, path = ''): any {
  if (reply && typeof reply === 'object') return Object.fromEntries(Object.entries(reply).map(([key, value]) => [key, onlyNew(value, old, path ? `${path}.${key}` : key)]));
  if (old.has(`${path} ${reply}`)) return null;
  return typeof reply === 'string' ? reply.replace(PIECES, (text) => (old.has(text) ? '' : text)) : reply;
}
async function sheetText(file: { contentBase64: string }) {
  const workbook = new (require('exceljs').Workbook)();
  await workbook.xlsx.load(Buffer.from(file.contentBase64, 'base64'));
  const cells: any[] = [];
  workbook.eachSheet((sheet: any) => sheet.eachRow((row: any) => row.eachCell((cell: any) => cells.push(cell.value))));
  return cells;
}

describe('registering stone', () => {
  it('needs no units; the code is made from the name; supplier, colour and rates are kept', async () => {
    const vendor = await h.prisma.vendor.create({ data: { id: `v-${stamp()}`, name: `Harness quarry ${stamp()}`, status: 'active', updatedAt: new Date() } as any });
    const name = `Galaxy ${stamp()}`;
    const item = await save({ name, vendorId: vendor.id });
    expect(item).toMatchObject({ name, stoneType: 'granite', category: 'Granite', colour: 'Black', mrp: 140, rate: 120, lowestRate: 100, thicknessMm: 18 });
    expect(item.sku).toMatch(/^GALAXY-/);
    expect(await h.prisma.product.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ baseUom: 'SQFT100', unit: 'SQFT', priceUom: 'SQFT' });
    const second = await save({ name });
    expect(second.sku).toBe(`${item.sku}-2`);
    const changed = await save({ id: item.id, name, colour: 'Dark black', mrp: 150, reason: 'New price list from the company', vendorId: vendor.id });
    expect(changed).toMatchObject({ mrp: 150, colour: 'Dark black' });
    await receive(item, { sqft: 213.57 });
    const page = (await admin.gql(`query($search: String) { stoneItems(search: $search) }`, { search: name })).stoneItems;
    expect(page.items.find((row: any) => row.id === item.id)).toMatchObject({ vendorName: vendor.name, onHandSqft: 213.57, availableSqft: 213.57, stockValue: 18260.24, valueAtMrp: 32035.5 });
  });

  it('keeps the photos the form does not show', async () => {
    const photo = (name: string) => `/catalogue-images/manual/${name}.jpg`; const [one, two, three, four] = ['one', 'two', 'three', 'four'].map(photo);
    const item = await save({ imageUrl: one });
    const row = await h.prisma.product.findUniqueOrThrow({ where: { id: item.id } });
    await h.prisma.product.update({ where: { id: item.id }, data: { media: { ...(row.media as any), gallery: [{ url: one }, { url: two, alt: 'Edge' }, { url: three }] } } });
    const photos = async () => { const media: any = (await h.prisma.product.findUniqueOrThrow({ where: { id: item.id } })).media; return [media.primaryUrl, ...media.gallery.map((entry: any) => entry.url)]; };
    await save({ id: item.id, name: item.name, finish: 'Leather', imageUrl: one });
    expect(await photos()).toEqual([one, one, two, three]);
    // Left out means the photo was not touched.
    await save({ id: item.id, name: item.name, finish: 'Honed' });
    expect(await photos()).toEqual([one, one, two, three]);
    await save({ id: item.id, name: item.name, imageUrl: four });
    expect(await photos()).toEqual([four, four, two, three]);
    expect(((await h.prisma.product.findUniqueOrThrow({ where: { id: item.id } })).media as any).gallery[1].alt).toBe('Edge');
    // Removing the main photo brings the next one forward.
    await save({ id: item.id, name: item.name, imageUrl: null });
    expect(await photos()).toEqual([two, two, three]);
  });

  it('sales can look but not see the cost, and cannot save; the general form cannot make or break a stone item', async () => {
    const sales = await h.as('sales'); const item = await save();
    const page = (await sales.gql(`query($search: String) { stoneItems(search: $search) }`, { search: item.name })).stoneItems;
    expect(page.items).toHaveLength(1);
    expect(JSON.stringify(page)).not.toContain('stockValue');
    expect(await refuse(sales.gql(`mutation($input: StoneItemInput!) { saveStoneItem(input: $input) }`, { input: { name: 'No', stoneType: 'granite', mrp: 1 } }))).toMatch(/restricted|permission|access|allow/i);
    const plain = { sku: `HT-${stamp()}`, name: 'Plain', category: 'Granite', brand: 'Harness', finish: '', defaultMrpInclusive: 10, defaultNrpInclusive: 10, priceRateBasis: 'AREA', priceUom: 'SQFT', mrpSource: 'MANUAL' };
    expect(await refuse(admin.gql(PRODUCT, { input: { ...plain, unit: 'SQFT', baseUom: 'SQFT100' } }))).toMatch(/Stone page/);
    const masters = (await admin.gql(`{ productMasters }`)).productMasters;
    expect(masters.uoms.map((row: any) => row.code)).not.toContain('SQFT100');
  });
});

describe('every screen reads sq ft', () => {
  it('no reply, notice or download carries the hundredths', async () => {
    const before = new Map<string, Set<string>>();
    for (const [name, query] of TOTALS) before.set(name, new Set(leaves((await admin.gqlRaw(query)).data)));
    const p = await save();
    const other = await w.createLocation();
    const supplierPo = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness quarry', taxRate: 18, lines: JSON.stringify([{ productId: p.id, sqft: 1237.45, enteredUnitCost: 85.5, rateUom: 'SQFT' }]) } })).createPurchaseOrder;
    const poLine = await h.prisma.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: supplierPo.id } });
    await admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input: { purchaseOrderId: supplierPo.id, locationId: w.location.id, idempotencyKey: stamp(), lines: JSON.stringify([{ purchaseOrderLineId: poLine.id, slabs: [{ lengthFt: 9.13, widthFt: 5.21 }, { lengthFt: 8.27, widthFt: 6.43 }], damagedQuantity: 11.29, damageReason: 'Broken in transit' }]) } });
    const received = await receive(p, { sqft: 213.57 });
    expect(received.lines[0]).toMatchObject({ receivedQuantity: 213.57, unitCost: 85.5 });
    // One order that is held, sent and returned in part, billed too; one that waits and is part on a PO.
    const quote = await w.createQuote([line(p, 37.35)] as any);
    const order = await w.convertQuote(quote.id, { paymentMode: 'credit' });
    const waiting = await w.directOrder({ lines: [line(p, 911.73)] as any });
    const demand = await h.prisma.purchaseDemand.findFirstOrThrow({ where: { sourceOrderId: waiting.id } }).catch(async () => { await admin.gql(`{ purchaseDemandPage }`); return h.prisma.purchaseDemand.findFirstOrThrow({ where: { sourceOrderId: waiting.id } }); });
    await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness quarry', demandIds: [demand.id], lines: JSON.stringify([{ purchaseDemandId: demand.id, sqft: 123.47 }]) } });
    const orderLine = await h.prisma.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: order.id } });
    const slip = (await admin.gql(`mutation($input: MakeDispatchLoadInput!) { makeDispatchLoad(input: $input) }`, { input: { idempotencyKey: `HT-SS-${stamp()}`, transportMode: 'own_vehicle', vehicleNumber: 'GJ 05 XX 0101', orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: orderLine.id, quantity: 2611 }] }] } })).makeDispatchLoad.slips[0].id;
    await admin.gql(`mutation($ids: [ID!]!, $proof: ConfirmDeliveryInput!) { confirmDeliveries(ids: $ids, proof: $proof) }`, { ids: [slip], proof: { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true } });
    const invoiceable = (await admin.gql(`{ invoiceableOrders }`)).invoiceableOrders.find((row: any) => row.salesOrderId === order.id);
    expect(invoiceable.lines[0]).toMatchObject({ quantity: 26.11, unit: 'SQFT' });
    const kept = await h.prisma.dispatchLine.findFirstOrThrow({ where: { challanId: slip } });
    const bill = await w.invoice(order.id, slip);
    const billed = await h.prisma.salesInvoiceLine.findFirstOrThrow({ where: { salesInvoiceId: bill.id } });
    // At the usual rate: 26.11 x 120 = 3,133.20 + 18% 563.98 = 3,697.18; the cost beside it is per sq ft
    expect([billed.quantity, billed.unit, Number(billed.grossLineTotal), Number(billed.costSnapshot)]).toEqual([26.11, 'SQFT', 3697.18, 85.5]);
    await admin.gql(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: { salesOrderId: order.id, challanId: slip, locationId: w.location.id, reason: 'Extra quantity left over', refundMode: 'credit_note', refundAmount: 1000, receive: true, idempotencyKey: stamp(), lines: JSON.stringify([{ dispatchLineId: kept.id, productId: p.id, sku: p.sku, sqft: 13.31, disposition: 'inspect' }]) } });
    expect(await h.prisma.returnLine.findFirstOrThrow({ where: { dispatchLineId: kept.id } })).toMatchObject({ quantity: 1331 });

    const spare = await save(); await receive(spare, { sqft: 319.83 });
    const [spareLot] = await lotsAt(h, spare.id, w.location.id) as any[];
    const transfer = (await admin.gql(`mutation($input: StockTransferInput!) { createStockTransfer(input: $input) }`, { input: { sourceLocationId: w.location.id, destinationLocationId: other.id, submit: true, lines: JSON.stringify([{ lotId: spareLot.lotId, quantity: 41.17 }]) } })).createStockTransfer;
    expect(transfer.lines[0].requestedQuantity).toBe(41.17);
    for (const action of ['approve', 'dispatch', 'receive']) await admin.gql(`mutation($id: ID!, $action: String!) { transitionStockTransfer(id: $id, action: $action) }`, { id: transfer.id, action });
    const adjust = (await admin.gql(`mutation($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`, { input: { productId: spare.id, lotId: spareLot.lotId, locationId: w.location.id, quantity: 17.77, type: 'damage', reason: 'Broken in the godown' } })).requestStockAdjustment;
    expect(adjust.quantity).toBe(17.77);
    await admin.gql(`mutation($id: ID!, $action: String!) { decideStockAdjustment(id: $id, action: $action) }`, { id: adjust.id, action: 'approve' });
    const opening = (await admin.gql(`mutation($input: OpeningStockInput!) { createOpeningStockSession(input: $input) }`, { input: { locationId: w.location.id, submit: true, lines: JSON.stringify([{ productId: spare.id, quantity: 57.39, unitCost: 85.5, lotCode: stamp() }]) } })).createOpeningStockSession;
    expect(opening.lines[0]).toMatchObject({ quantity: 57.39, unitCost: 85.5 });
    await admin.gql(`mutation($id: ID!) { approveOpeningStockSession(id: $id) }`, { id: opening.id });
    const count = (await admin.gql(`mutation($input: StockCountInput!) { createStockCountSession(input: $input) }`, { input: { locationId: w.location.id, submit: true, lines: JSON.stringify([{ productId: spare.id, lotId: spareLot.lotId, countedQuantity: 270.53, reason: 'Broken in the godown' }]) } })).createStockCountSession;
    expect(count.lines[0]).toMatchObject({ expectedQuantity: 278.66, countedQuantity: 270.53, variance: -8.13, unitCost: 85.5 });
    await admin.gql(`mutation($id: ID!) { approveStockCountSession(id: $id) }`, { id: count.id });
    await admin.gql(`mutation($input: InternalLabelJobInput!) { createInternalLabelJob(input: $input) }`, { input: { lotId: spareLot.lotId, quantity: 2, template: 'stock_pack' } });
    // What is done to an order later: moved, released, made smaller, part sent back. Each leaves its own entry in the audit log.
    const first = await w.directOrder({ lines: [line(spare, 61.27)] as any }); const second = await w.directOrder({ lines: [line(spare, 463.91)] as any });
    const lineOf = async (id: string) => h.prisma.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: id } });
    const [firstLine, secondLine] = [await lineOf(first.id), await lineOf(second.id)];
    await admin.gql(`mutation($input: MoveOrderStockInput!) { moveOrderStock(input: $input) }`, { input: { fromSalesOrderLineId: firstLine.id, toSalesOrderLineId: secondLine.id, quantity: 21.33, reason: 'Urgent site' } });
    await admin.gql(`mutation($input: ReleaseOrderStockInput!) { releaseOrderStock(input: $input) }`, { input: { salesOrderLineId: firstLine.id, quantity: 12.16, reason: 'Customer asked to wait' } });
    await admin.gql(`mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`, { input: { salesOrderLineId: firstLine.id, newQuantity: 50.11, reason: 'Kitchen became smaller' } });
    const held = Math.floor(Number((await lineOf(second.id)).reservedQuantity) * 100) - 1007;
    const partSlip = (await admin.gql(`mutation($input: MakeDispatchLoadInput!) { makeDispatchLoad(input: $input) }`, { input: { idempotencyKey: stamp(), transportMode: 'own_vehicle', vehicleNumber: 'GJ 05 XX 0101', orders: [{ salesOrderId: second.id, lines: [{ salesOrderLineId: secondLine.id, quantity: held }] }] } })).makeDispatchLoad.slips[0].id;
    const sentLine = await h.prisma.dispatchLine.findFirstOrThrow({ where: { challanId: partSlip } });
    await admin.gql(`mutation($id: ID!, $lines: [PartDeliveryLineInput!]!, $proof: ConfirmDeliveryInput!) { confirmPartDelivery(id: $id, lines: $lines, reason: "Broken on the way", proof: $proof) }`, { id: partSlip, lines: [{ dispatchLineId: sentLine.id, cameBackGood: 1031, cameBackDamaged: 1127 }], proof: { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true } });
    const noted: any = (await h.prisma.auditEvent.findFirstOrThrow({ where: { entityId: partSlip, action: 'dispatch_challan.part_delivered' } })).metadata;
    expect(noted.lines).toEqual([expect.objectContaining({ good: 10.31, damaged: 11.27, unit: 'SQFT' })]);
    await expectStockBooksAgree(h, p.id); await expectStockBooksAgree(h, spare.id);

    const raw = Array.from(new Set([...await hundredths(p.id), ...await hundredths(spare.id)]));
    expect(raw.length).toBeGreaterThan(12);
    const balance = await h.prisma.inventoryBalance.findUniqueOrThrow({ where: { productId: spare.id } });
    const label = await h.prisma.internalLabelJob.findFirstOrThrow({ where: { sourceId: spareLot.lotId } });
    const asked: Array<[string, string]> = [
      ['inventoryBalances', `{ inventoryBalances(productId: "${spare.id}") { onHand available reserved damaged lowStockThreshold alertState product { id } } }`],
      ['inventoryBalance', `{ inventoryBalance(id: "${balance.id}") { onHand available } }`],
      ['inventoryControlTower', `{ inventoryControlTower(search: "Harness stone", take: 100) }`],
      ['all stock', `{ inventoryControlTower(take: 100) }`],
      ['lowStockBalances', '{ lowStockBalances(take: 500) { onHand available lowStockThreshold } }'],
      ['stockAlertPolicies', `{ stockAlertPolicies(search: "${spare.sku}") }`],
      ['inventoryLots', `{ inventoryLots(search: "${spare.sku}") }`], ['lots of the order item', `{ inventoryLots(productId: "${p.id}") }`],
      ['stockLocationBalances', '{ stockLocationBalances(take: 500) }'], ['stockLedgerEntries', `{ stockLedgerEntries(productId: "${spare.id}", take: 200) }`], ['ledger', `{ stockLedgerEntries(productId: "${p.id}", take: 200) }`],
      ['stockCountSessions', '{ stockCountSessions(take: 20) }'], ['stoneCountSheet', `{ stoneCountSheet(locationId: "${w.location.id}") }`], ['openingStockSessions', '{ openingStockSessions(take: 20) }'],
      ['stockTransfers', '{ stockTransfers(take: 20) }'], ['stockAdjustmentRequests', '{ stockAdjustmentRequests(take: 20) }'], ['stockReconciliation', `{ stockReconciliation(productId: "${p.id}") }`],
      ['pendingInwardItems', '{ pendingInwardItems(take: 300) }'], ['purchaseDemandPage', '{ purchaseDemandPage(take: 100) }'], ['purchaseDemandQueue', '{ purchaseDemandQueue(take: 100) }'],
      ['purchaseOrders', '{ purchaseOrders(take: 50) }'], ['purchaseOrderPage', '{ purchaseOrderPage(take: 50) }'], ['purchaseOrder', `{ purchaseOrder(id: "${supplierPo.id}") }`], ['purchaseOrderDetail', `{ purchaseOrderDetail(id: "${supplierPo.id}") }`],
      ['purchaseOrderCostReadinessPage', '{ purchaseOrderCostReadinessPage(take: 50) }'], ['goodsReceiptPage', '{ goodsReceiptPage(take: 50) }'], ['goodsReceiptNotes', '{ goodsReceiptNotes(take: 50) }'], ['procurementSummary', '{ procurementSummary }'],
      ['returnOrders', '{ returnOrders(take: 50) }'], ['returnableDispatchLines', '{ returnableDispatchLines(take: 50) }'], ['invoiceableOrders', '{ invoiceableOrders }'],
      ['managementReport', '{ managementReport }'], ['inventoryDashboard', '{ inventoryDashboard { stats summary } }'], ['ownerCommandCenter', '{ ownerCommandCenter }'],
      ['productPricingReadinessPage', `{ productPricingReadinessPage(search: "${spare.sku}") }`], ['stoneItems', '{ stoneItems(take: 100) }'], ['internalLabelJobs', '{ internalLabelJobs(take: 20) }'], ['internalLabelPrintData', `{ internalLabelPrintData(id: "${label.id}") }`],
      ['searchEverything', `{ searchEverything(query: "${spare.sku}") }`],
      ['auditEvents', '{ auditEvents(take: 200) { events { action summary metadata } } }'], ['notifications', '{ notifications }'],
      ['salesOrderDetail', `{ salesOrderDetail(id: "${order.id}") }`], ['waiting order', `{ salesOrderDetail(id: "${waiting.id}") }`], ['orderMoney', `{ orderMoney(salesOrderId: "${order.id}") }`],
      ...['stock-value', 'dead-stock', 'not-asked', 'demand-gap', 'movers', 'open-orders', 'data-health', 'reasons', 'orders-invoices', 'credit-orders'].map((kind) => [`report ${kind}`, `{ ownerReport(kind: "${kind}") }`] as [string, string]),
      ...['brand', 'matrix', 'age', 'top', 'hold', 'source', 'location'].map((tab) => [`stock value ${tab}`, `{ ownerReport(kind: "stock-value", filters: { tab: "${tab}" }) }`] as [string, string]),
      ...['out', 'fast', 'reorder'].map((tab) => [`movers ${tab}`, `{ ownerReport(kind: "movers", filters: { tab: "${tab}" }) }`] as [string, string]),
    ];
    const catalog = (await admin.gql('{ reportCatalog }')).reportCatalog;
    const reports = (Array.isArray(catalog) ? catalog : catalog.reports || catalog.items || []).filter((row: any) => /inventory|procurement|product|fulfilment|executive|orders/i.test(row.domain || ''));
    for (const report of reports) asked.push([`reporting ${report.id}`, `{ reportingReport(reportId: "${report.id}") }`]);
    const found: Record<string, string[]> = {}; const failed: Record<string, string> = {};
    for (const [name, query] of asked) {
      const reply = await admin.gqlRaw(query);
      if (reply.errors?.length) { failed[name] = reply.errors[0].message; continue; }
      const seen = leaks(before.has(name) ? onlyNew(reply.data, before.get(name)!) : reply.data, raw);
      if (seen.length) found[name] = seen;
    }
    expect(failed).toEqual({});
    expect(found).toEqual({});

    const files: Array<[string, any]> = [
      ['count sheet', (await admin.gql(`{ stockCountWorkbook(locationId: "${w.location.id}") }`)).stockCountWorkbook],
      ...await Promise.all(['stock-value', 'movers', 'open-orders'].map(async (kind) => [kind, (await admin.gql(`mutation { exportOwnerReport(kind: "${kind}") }`)).exportOwnerReport] as [string, any])),
    ];
    for (const [name, file] of files) expect([name, leaks(await sheetText(file), raw)]).toEqual([name, []]);
    const counted = await sheetText(files[0][1]);
    expect(counted).toContain('Sq ft'); expect(counted).toContain(Number((await h.prisma.inventoryLotBalance.findFirstOrThrow({ where: { lotId: spareLot.lotId, locationId: w.location.id } })).onHand) / 100);
  }, 240000);

  it('stone is never added to pieces: totals show sq ft on their own', async () => {
    const read = async () => {
      const [tower, dashboard, report, value] = [(await admin.gql('{ inventoryControlTower }')).inventoryControlTower.summary, (await admin.gql('{ inventoryDashboard { stats } }')).inventoryDashboard.stats, (await admin.gql('{ managementReport }')).managementReport, (await admin.gql('{ ownerReport(kind: "stock-value") }')).ownerReport];
      return { tower, dashboard, report, units: value.kpis.find((row: any) => row.key === 'units').value };
    };
    const before = await read();
    const p = await save(); await receive(p, { sqft: 87.31 });
    const after = await read(); const two = (value: number) => Math.round(value * 100) / 100;
    expect([after.tower.total, after.tower.available, after.dashboard.totalQuantity, after.report.inventory.quantity, after.units]).toEqual([before.tower.total, before.tower.available, before.dashboard.totalQuantity, before.report.inventory.quantity, before.units]);
    expect([two(after.tower.stone.onHand - before.tower.stone.onHand), two(after.dashboard.stoneSqft - before.dashboard.stoneSqft), two(after.report.inventory.stone.quantity - before.report.inventory.stone.quantity)]).toEqual([87.31, 87.31, 87.31]);
    // Value at MRP 87.31 x 140 = 12,223.40; at the usual rate 87.31 x 120 = 10,477.20
    expect([two(after.tower.mrpValue - before.tower.mrpValue), two(after.tower.retailValue - before.tower.retailValue)]).toEqual([12223.4, 10477.2]);
  });

  it('a stock level for stone is typed and shown in sq ft', async () => {
    const p = await save(); await receive(p, { sqft: 60.05 });
    const balance = await h.prisma.inventoryBalance.findUniqueOrThrow({ where: { productId: p.id } });
    expect(balance.lowStockThreshold).toBe(5000);
    const set = (await admin.gql(`mutation($input: [StockAlertPolicyRowInput!]!) { bulkUpdateStockAlertPolicies(input: $input) }`, { input: [{ balanceId: balance.id, lowStockThreshold: 75.5, criticalStockThreshold: 20 }] })).bulkUpdateStockAlertPolicies;
    expect(set.items[0]).toMatchObject({ lowStockThreshold: 75.5, criticalStockThreshold: 20, alertState: 'warning' });
    expect(await h.prisma.inventoryBalance.findUniqueOrThrow({ where: { productId: p.id } })).toMatchObject({ lowStockThreshold: 7550, criticalStockThreshold: 2000 });
    const notice = await h.prisma.notification.findFirstOrThrow({ where: { entityType: 'Product', entityId: p.id, type: 'stock_warning' } });
    expect(notice.message).toContain('60.05 sq ft');
  });

  it('a lead can ask for stone with two decimals', async () => {
    const p = await save();
    const { IntentsService } = require('../../src/modules/intents/intents.service');
    const rows = await (IntentsService.prototype as any).validateRows.call({ prisma: h.prisma, isTileRow: () => false }, [{ productId: p.id, qty: 37.35 }]);
    expect(rows[0]).toMatchObject({ qty: 37.35, quantity: 37.35, unit: 'SQFT' });
    expect(await refuse((IntentsService.prototype as any).validateRows.call({ prisma: h.prisma, isTileRow: () => false }, [{ productId: p.id, qty: 1.234 }]))).toMatch(/two decimals/);
  });
});
