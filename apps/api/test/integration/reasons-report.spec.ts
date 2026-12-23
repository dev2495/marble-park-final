import { Harness, Session, World, stamp } from '../harness';

const REPORT = `query($f: OwnerReportFilters) { ownerReport(kind: "reasons", filters: $f) }`;
const EXPORT = `mutation($f: OwnerReportFilters) { exportOwnerReport(kind: "reasons", filters: $f) }`;

/** Owner report "Reasons": times, quantity by unit, money, last use and the records behind each reason. */
describe('reports: reasons', () => {
  let h: Harness; let admin: Session; let w: World;
  let label: string; let made: any; let orders: any[];
  const report = async (f: Record<string, any>) => (await admin.gql(REPORT, { f })).ownerReport;

  beforeAll(async () => {
    h = await Harness.boot(); admin = await h.as('admin'); w = await h.world(admin, { stock: 10 });
    label = `Reason ${stamp()}`;
    made = (await admin.gql(`mutation($input: SaveReasonCodeInput!) { saveReasonCode(input: $input) }`, { input: { use: 'order_cancel', label } })).saveReasonCode;
    orders = [await w.directOrder({ qty: 2 }), await w.directOrder({ qty: 1 })];
    await w.cancelOrder(orders[0].id, label);
    await w.cancelOrder(orders[1].id, `${label}: asked on the phone`);
  });
  afterAll(async () => { await h.close(); });

  it('adds up times and money for a reason, and keeps it one reason after a rename', async () => {
    await admin.gql(`mutation($input: SaveReasonCodeInput!) { saveReasonCode(input: $input) }`, { input: { id: made.id, label: `${label} new` } });
    const values = await h.prisma.salesOrder.findMany({ where: { id: { in: orders.map((row) => row.id) } }, select: { totalAmount: true } });
    const r = await report({ use: 'order_cancel' });
    const row = r.table.rows.find((item: any) => item.reason === `${label} new`);
    expect(row).toMatchObject({ times: 2, list: 'Order cancelled', code: made.code });
    expect(Math.round(row.amount * 100)).toBe(Math.round(values.reduce((sum, item) => sum + Number(item.totalAmount), 0) * 100));
    expect(r.choices.reasons.map((item: any) => item.label)).toEqual(expect.arrayContaining([`${label} new`, 'Other (typed)']));
  });

  it('lists the records behind one reason with links, and nothing outside the period', async () => {
    const r = await report({ use: 'order_cancel', reason: made.id, tab: 'records' });
    expect(r.table.rows.map((row: any) => [row.record, row.note, row.href]).sort()).toEqual([
      [orders[0].orderNumber, '', `/dashboard/orders/${orders[0].id}`], [orders[1].orderNumber, 'asked on the phone', `/dashboard/orders/${orders[1].id}`],
    ].sort());
    const past = await report({ use: 'order_cancel', reason: made.id, preset: 'custom', from: '2026-01-01', to: '2026-01-31' });
    expect(past.empty.title).toMatch(/no reasons/i);
  });

  it('adds quantities only within one unit', async () => {
    const reason = `Moved ${stamp()}`;
    const { saveReasonCode: code } = await admin.gql(`mutation($input: SaveReasonCodeInput!) { saveReasonCode(input: $input) }`, { input: { use: 'sample_move', label: reason } });
    const use = (quantity: number, unit: string) => ({ id: stamp(), use: 'sample_move', reasonCodeId: code.id, label: reason, entityType: 'Product', entityId: w.product.id, quantity, unit, actorUserId: admin.userId });
    await h.prisma.reasonUse.createMany({ data: [use(3, 'PC'), use(2, 'BOX'), use(4, 'PC')] });
    const row = (await report({ use: 'sample_move' })).table.rows.find((item: any) => item.reason === reason);
    expect(row.times).toBe(3);
    expect(row.quantity.split(', ').sort()).toEqual(['2 box', '7 pc']);
  });

  it('reads stone in sq ft on screen and in Excel, and never adds it to pieces', async () => {
    const reason = `Stone lost ${stamp()}`;
    const { saveReasonCode: code } = await admin.gql(`mutation($input: SaveReasonCodeInput!) { saveReasonCode(input: $input) }`, { input: { use: 'stock_adjust', label: reason } });
    const item = (await admin.gql(`mutation($input: StoneItemInput!) { saveStoneItem(input: $input) }`, { input: { name: `Harness reason stone ${stamp()}`, stoneType: 'granite', mrp: 140 } })).saveStoneItem;
    await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: item.id, enteredUnitCost: 80, rateUom: 'SQFT', sqft: 100 }]) } });
    const correct = async (productId: string, quantity: number) => {
      const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId, balances: { some: { locationId: w.location.id, available: { gt: 0 } } } } });
      const request = (await admin.gql(`mutation($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`, { input: { productId, lotId: lot.id, locationId: w.location.id, quantity, type: 'decrease', reason } })).requestStockAdjustment;
      await admin.gql(`mutation($id: ID!) { decideStockAdjustment(id: $id, action: "approve") }`, { id: request.id });
    };
    // Saved in hundredths by a stock correction, and in sq ft by an order: one unit in the report.
    await correct(item.id, 12.35); await correct(w.product.id, 2);
    await h.prisma.reasonUse.create({ data: { id: stamp(), use: 'stock_adjust', reasonCodeId: code.id, label: reason, entityType: 'Product', entityId: item.id, quantity: 3.5, unit: 'SQ FT', actorUserId: admin.userId } });
    expect((await h.prisma.reasonUse.findMany({ where: { reasonCodeId: code.id }, orderBy: { quantity: 'asc' } })).map((row) => [Number(row.quantity), row.unit])).toEqual([[2, 'PC'], [3.5, 'SQ FT'], [1235, 'SQFT100']]);
    const row = (await report({ use: 'stock_adjust' })).table.rows.find((entry: any) => entry.reason === reason);
    expect(row.quantity.split(', ').sort()).toEqual(['15.85 sq ft', '2 pc']);
    const records = (await report({ use: 'stock_adjust', reason: code.id, tab: 'records' })).table.rows.map((entry: any) => [entry.quantity, entry.unit]).sort((a: any, b: any) => a[0] - b[0]);
    expect(records).toEqual([[2, 'pc'], [3.5, 'sq ft'], [12.35, 'sq ft']]);
    for (const [filters, wanted] of [[{ use: 'stock_adjust' }, ['sq ft', '2 pc']], [{ use: 'stock_adjust', reason: code.id, tab: 'records' }, ['12.35', 'sq ft']]] as const) {
      const file = (await admin.gql(EXPORT, { f: filters })).exportOwnerReport;
      const book = new (require('exceljs').Workbook)(); await book.xlsx.load(Buffer.from(file.contentBase64, 'base64'));
      const cells: string[] = []; book.eachSheet((sheet: any) => sheet.eachRow((line: any) => line.eachCell((cell: any) => cells.push(String(cell.value)))));
      for (const text of wanted) expect(cells.some((cell) => cell.includes(text))).toBe(true);
      expect(cells.filter((cell) => /SQFT100|\b1,?235\b/.test(cell))).toEqual([]);
    }
  });

  it('shows amounts at buying cost only to people who may see cost', async () => {
    const reason = `Cost ${stamp()}`; const manager = await h.as('sales_manager');
    const make = async (use: string) => (await admin.gql(`mutation($input: SaveReasonCodeInput!) { saveReasonCode(input: $input) }`, { input: { use, label: reason } })).saveReasonCode;
    const [back, freight, cancel] = [await make('supplier_return'), await make('freight_change'), await make('order_cancel')];
    const p: any = await w.createProduct();
    await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: p.id, enteredUnitCost: 7123.45, rateUom: 'PC', receivedQuantity: 3 }]) } });
    const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: p.id } });
    const made = (await admin.gql(`mutation($input: SetAsideInput!) { setAsideForSupplier(input: $input) }`, { input: { vendorName: 'Harness', wants: 'money', reason, idempotencyKey: stamp(), lines: JSON.stringify([{ lotId: lot.id, locationId: w.location.id, takenFrom: 'available', quantity: 3 }]) } })).setAsideForSupplier;
    const use = (code: any, entityType: string, amount: number) => h.prisma.reasonUse.create({ data: { id: stamp(), use: code.use, reasonCodeId: code.id, label: reason, entityType, entityId: stamp(), amount, actorUserId: admin.userId } });
    await use({ ...freight, use: 'freight_change' }, 'DispatchLoad', 8123.45); await use({ ...cancel, use: 'order_cancel' }, 'SalesOrder', 9123.45);
    const amounts = async (who: Session, f: Record<string, any> = {}) => Object.fromEntries((await who.gql(REPORT, { f })).ownerReport.table.rows.filter((row: any) => row.reason === reason).map((row: any) => [row.list, row.amount]));
    expect(await amounts(admin)).toEqual({ 'Sent back to supplier': 21370.35, 'Freight differs from the rate': 8123.45, 'Order cancelled': 9123.45 });
    expect(await amounts(manager)).toEqual({ 'Sent back to supplier': null, 'Freight differs from the rate': null, 'Order cancelled': 9123.45 });
    expect(await amounts(manager, { tab: 'records' })).toEqual({ 'Sent back to supplier': null, 'Freight differs from the rate': null, 'Order cancelled': 9123.45 });
    for (const f of [{}, { tab: 'records' }]) {
      const file = (await manager.gql(EXPORT, { f })).exportOwnerReport;
      const book = new (require('exceljs').Workbook)(); await book.xlsx.load(Buffer.from(file.contentBase64, 'base64'));
      const cells: string[] = []; book.eachSheet((sheet: any) => sheet.eachRow((line: any) => line.eachCell((cell: any) => cells.push(String(cell.value)))));
      expect(cells.filter((cell) => /21370|8123/.test(cell))).toEqual([]);
      expect(cells.some((cell) => /9123/.test(cell))).toBe(true);
    }
    const record = (await admin.gql(REPORT, { f: { use: 'supplier_return', reason: back.id, tab: 'records' } })).ownerReport.table.rows[0];
    expect(record).toMatchObject({ record: made.returnNumber, href: `/dashboard/supplier-returns?id=${made.id}` });
  });

  it('groups what staff typed under Other, so a common one can be added to the list', async () => {
    const note = `Loader was absent ${stamp()}`;
    for (let i = 0; i < 2; i += 1) await w.cancelOrder((await w.directOrder({ qty: 1 })).id, `Other: ${i ? note.toUpperCase() : note}`);
    const r = await report({ use: 'order_cancel', tab: 'typed' });
    expect(r.table.rows.find((row: any) => row.note.toLowerCase() === note.toLowerCase())).toMatchObject({ times: 2 });
  });

  it('opens and downloads only for people with the report right', async () => {
    expect((await (await h.as('sales')).gqlRaw(REPORT, { f: {} })).errors?.[0].message).toMatch(/do not have access/i);
    const file = (await admin.gql(EXPORT, { f: { use: 'order_cancel' } })).exportOwnerReport;
    expect(file.filename).toMatch(/reasons.*\.xlsx$/);
    expect(file.rows).toBeGreaterThan(0);
  });
});
