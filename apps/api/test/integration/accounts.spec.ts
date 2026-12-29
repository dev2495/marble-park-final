import { Harness, Session, stamp } from '../harness';
import { createBoxedTile, orderLines, tileLine as boxes } from '../stock-helpers';

/** Architect commission and the monthly sales audit (requirements of 29 Dec 2026). */
describe('architect commission and sales audit', () => {
  let h: Harness; let admin: Session; let dispatch: Session; let sales: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); dispatch = await h.as('dispatch_ops'); sales = await h.as('sales'); });
  afterAll(async () => { await h.close(); });

  const architect = async () => h.prisma.architect.create({ data: { id: `HT-ARCH-${stamp()}`, name: `Architect ${stamp()}`, updatedAt: new Date() } });
  /** ₹2,00,000 of tiles before GST and ₹60,000 of CP: the example in the client's document. */
  const example = async (extra: any = {}) => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await createBoxedTile(w, 4, 250); // ₹1,000 a box
    await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness', locationId: w.location.id, reason: 'Harness opening stock', idempotencyKey: `HT-GRN-${stamp()}`, lines: JSON.stringify([{ productId: tile.id, boxes: 200, enteredUnitCost: 500, rateUom: 'PC', shadeNotMarked: true }, { productId: w.product.id, receivedQuantity: 60, enteredUnitCost: 500, rateUom: 'PC' }]) } });
    const arch = await architect();
    const input = {
      customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', paymentTerms: 'Cash on order', idempotencyKey: `HT-DO-${stamp()}`, architectId: arch.id,
      lines: JSON.stringify([boxes(w, tile, 200, 250), w.line({ qty: 60 })]),
      charges: JSON.stringify([{ kind: 'freight', label: 'Freight', amount: 5000 }]), ...extra,
    };
    const make = (more: any = {}) => admin.gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, { input: { ...input, ...more } });
    return { w, tile, arch, make };
  };
  const ofOrder = async (id: string) => (await admin.gql(`query($id: ID!) { orderCommission(salesOrderId: $id) }`, { id })).orderCommission;
  const ledger = async (filters: any) => (await admin.gql(`query($filters: AccountFilterInput) { commissionLedger(filters: $filters) }`, { filters })).commissionLedger;
  const audit = async (filters: any = {}) => (await admin.gql(`query($filters: AccountFilterInput) { monthlySalesAudit(filters: $filters) }`, { filters })).monthlySalesAudit;
  const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const pay = (input: any) => admin.gqlRaw(`mutation($input: CommissionPayInput!) { payCommission(input: $input) }`, { input: { paidOn: today(), mode: 'cash', idempotencyKey: `HT-AC-${stamp()}`, ...input } });

  it('the order of an architect needs Yes or No; tiles only, before GST and freight; paid after the customer paid', async () => {
    const { w, tile, arch, make } = await example();
    expect((await make()).errors?.[0]?.message).toMatch(/Choose whether architect commission applies/);
    expect((await make({ commissionApplicable: true, commissionPercent: 0 })).errors?.[0]?.message).toMatch(/above 0/);
    const made = await make({ commissionApplicable: true, commissionPercent: 7 });
    expect(made.errors).toBeUndefined();
    const order = made.data.createDirectSalesOrder;
    const first = await ofOrder(order.id);
    expect(first).toMatchObject({ architectName: arch.name, commission: { eligible: 200000, excluded: 60000, percent: 7, earned: 14000, paid: 0, balance: 14000, payout: 'pending' } });

    const row = (await ledger({ architectId: arch.id })).rows[0];
    expect(row).toMatchObject({ orderNumber: order.orderNumber, eligible: 200000, excluded: 60000, earned: 14000, customerPaid: false });
    const line = { commissionId: row.id, amount: 6000 };
    expect((await pay({ architectId: arch.id, lines: [line] })).errors?.[0]?.message).toMatch(/customer still owes/);
    await w.receipt({ amount: Number(order.totalAmount), salesOrderId: order.id });
    expect((await pay({ architectId: arch.id, lines: [{ ...line, amount: 14001 }] })).errors?.[0]?.message).toMatch(/only ₹14,000.00/);
    const key = `HT-AC-${stamp()}`;
    const paid = await pay({ architectId: arch.id, lines: [line], idempotencyKey: key });
    expect(paid.errors).toBeUndefined();
    await pay({ architectId: arch.id, lines: [line], idempotencyKey: key }); // pressed twice
    expect((await ofOrder(order.id)).commission).toMatchObject({ paid: 6000, balance: 8000, payout: 'partial' });
    const sums = (await ledger({ architectId: arch.id })).summary[0];
    expect(sums).toMatchObject({ eligible: 200000, earned: 14000, paid: 6000, balance: 8000 });

    // Half of the tiles come off the order: worked out again, with a line in the log.
    const tileLine = (await orderLines(h, order.id)).find((item) => item.productId === tile.id)!;
    await admin.gql(`mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`, { input: { salesOrderLineId: tileLine.id, newQuantity: 50, reason: 'Smaller site', idempotencyKey: `HT-RED-${stamp()}` } });
    const cut = await ofOrder(order.id);
    expect(cut.commission).toMatchObject({ eligible: 50000, earned: 3500, paid: 6000, balance: -2500, payout: 'overpaid' });
    expect(cut.log[0]).toMatchObject({ kind: 'order_changed', before: { commissionAmount: 14000 }, after: { commissionAmount: 3500 } });
    expect(cut.log[0].reason).toContain('Smaller site');

    // Management changes the %, with a reason.
    const edit = (input: any, s = admin) => s.gqlRaw(`mutation($input: CommissionEditInput!) { editOrderCommission(input: $input) }`, { input: { salesOrderId: order.id, ...input } });
    expect((await edit({ applicable: true, percent: 12, reason: '' })).errors?.[0]?.message).toMatch(/why/);
    expect((await edit({ applicable: true, percent: 12, reason: 'Agreed' }, sales)).errors?.length).toBe(1);
    expect((await edit({ applicable: true, percent: 12, reason: 'Agreed with owner' })).data.editOrderCommission.commission).toMatchObject({ earned: 6000, payout: 'paid' });

    // Cancelling the payment puts it back; cancelling the order reverses the commission.
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelCommissionPayment(id: $id, reason: $reason) }`, { id: paid.data.payCommission.id, reason: 'Wrong person' });
    expect((await ofOrder(order.id)).commission).toMatchObject({ paid: 0, payout: 'pending' });
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelSalesOrder(id: $id, reason: $reason) }`, { id: order.id, reason: 'Customer cancelled' });
    const gone = await ofOrder(order.id);
    expect(gone.commission).toMatchObject({ earned: 0, payout: 'none' });
    expect(gone.log[0].kind).toBe('cancelled');
  });

  it('goods that come back take their commission with them, and come off the sales audit', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await createBoxedTile(w, 4, 250); w.product = tile;
    await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness', locationId: w.location.id, reason: 'Harness opening stock', idempotencyKey: `HT-GRN-${stamp()}`, lines: JSON.stringify([{ productId: tile.id, boxes: 10, enteredUnitCost: 500, rateUom: 'PC', shadeNotMarked: true }]) } });
    const arch = await architect();
    const before = (await audit({ ownerId: w.ownerId })).rows[0] || { orders: 0, tiles: 0, returned: 0, basic: 0 };
    const quote = await w.createQuote([boxes(w, tile, 10, 250)] as any);
    await h.prisma.quote.update({ where: { id: quote.id }, data: { architectId: arch.id, architectName: arch.name } });
    await expect(w.convertQuote(quote.id)).rejects.toThrow(/commission applies/);
    const lines = (await w.quoteFulfillment(quote.id)).lines.map((l: any) => ({ quoteLineId: l.id, quantity: l.quantity }));
    const order = (await admin.gql(`mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`, { input: { quoteId: quote.id, paymentMode: 'credit', lines: JSON.stringify(lines), idempotencyKey: `HT-SO-${stamp()}`, commissionApplicable: true } })).createSalesOrderFromQuote;
    expect((await ofOrder(order.id)).commission).toMatchObject({ percent: 5, eligible: 10000, earned: 500 });
    const { challan } = await w.ship(order.id);
    await w.deliver(challan.id);
    await w.returnGoods({ challanId: challan.id, salesOrderId: order.id, qty: 16 }); // 4 boxes
    const back = await ofOrder(order.id);
    expect(back.commission).toMatchObject({ eligible: 6000, earned: 300 });
    expect(back.log[0].kind).toBe('returned');

    const month = await audit({ ownerId: w.ownerId });
    const row = month.rows[0];
    expect(row.orders - before.orders).toBe(1);
    expect(row.tiles - before.tiles).toBeCloseTo(10000, 2);
    expect(row.returned - before.returned).toBeCloseTo(4000, 2);
    expect(row.basic - before.basic).toBeCloseTo(6000, 2);
    expect(row.basic).toBeCloseTo(row.tiles + row.sanitary + row.other - row.returned, 2);
    const mine = month.details.filter((item: any) => item.orderId === order.id);
    expect(mine.map((item: any) => [item.kind, item.gross, item.gst, item.basic])).toEqual([['order', 11800, 1800, 10000], ['return', -4720, -720, -4000]]);
    expect(mine[0].quoteNumber).toBe(quote.quoteNumber || (await h.prisma.quote.findUnique({ where: { id: quote.id } }))!.quoteNumber);
    expect(JSON.stringify(month)).not.toMatch(/commission/i);

    // Cancelled orders are not in it at all.
    const gone = await w.directOrder({ lines: [boxes(w, tile, 1, 250)] as any });
    expect((await audit({ ownerId: w.ownerId })).details.some((item: any) => item.orderId === gone.id)).toBe(true);
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelSalesOrder(id: $id, reason: $reason) }`, { id: gone.id, reason: 'Customer cancelled' });
    expect((await audit({ ownerId: w.ownerId })).details.some((item: any) => item.orderId === gone.id)).toBe(false);
  });

  it('Excel and PDF data open for management only; the right can be given to one person', async () => {
    for (const kind of ['sales-audit', 'commission']) {
      const file = (await admin.gql(`mutation($kind: String!) { exportAccountReport(kind: $kind) }`, { kind })).exportAccountReport;
      expect(file.filename).toMatch(/\.xlsx$/);
      const ExcelJS = require('exceljs'); const book = new ExcelJS.Workbook();
      await book.xlsx.load(Buffer.from(file.contentBase64, 'base64'));
      expect(book.worksheets.length).toBeGreaterThanOrEqual(2);
      expect((await admin.gql(`query($kind: String!) { accountReportPdf(kind: $kind) }`, { kind })).accountReportPdf.tables.length).toBeGreaterThanOrEqual(2);
    }
    const queries = ['{ monthlySalesAudit }', '{ commissionLedger }', '{ commissionPayments }', 'mutation { exportAccountReport(kind: "sales-audit") }', '{ accountReportPdf(kind: "commission") }'];
    for (const session of [sales, dispatch, await h.as('sales_manager'), await h.as('office_staff')]) {
      for (const query of queries) expect([session.role, query, (await session.gqlRaw(query)).errors?.length]).toEqual([session.role, query, 1]);
    }
    const office = await h.as('office_staff');
    const old = (await h.prisma.user.findUnique({ where: { id: office.userId } }))!.permissionOverrides as any;
    await h.prisma.user.update({ where: { id: office.userId }, data: { permissionOverrides: { ...(old || {}), 'sales_audit.view': true } } });
    expect((await office.gqlRaw('{ monthlySalesAudit }')).errors).toBeUndefined();
    expect((await office.gqlRaw('{ commissionLedger }')).errors?.length).toBe(1);
    // Never for Dispatch, even when someone ticks it.
    await h.prisma.user.update({ where: { id: dispatch.userId }, data: { permissionOverrides: { 'sales_audit.view': true, 'commission.manage': true, 'payments.manage': true } } });
    expect((await dispatch.gqlRaw('{ monthlySalesAudit }')).errors?.length).toBe(1);
    await h.prisma.user.update({ where: { id: dispatch.userId }, data: { permissionOverrides: {} } });
    await h.prisma.user.update({ where: { id: office.userId }, data: { permissionOverrides: old || {} } });
  });
});
