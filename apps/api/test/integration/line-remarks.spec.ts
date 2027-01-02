import { Harness, Session, World, stamp } from '../harness';
import { Transport, ok, withRight } from '../transport-helpers';

const UPDATE = `mutation($id: ID!, $input: UpdateQuoteInput!) { updateQuote(id: $id, input: $input) { id quoteNumber status } }`;
const ORDER = `mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`;
const REMARK = 'Polish one long edge.\nKeep 2 boxes for the kitchen';

/** The remark under a quote line, and salespeople ordering from their own quotes (Devarsh, 2 Jan 2027). */
describe('item remarks, and orders made by sales', () => {
  let h: Harness; let admin: Session; let sales: Session; let w: World;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); sales = await h.as('sales'); w = await h.world(admin, { stock: 4 }); });
  afterAll(async () => { await h.close(); });

  const own = async (lines: any[]) => { const quote = await w.createQuote(lines); await h.prisma.quote.update({ where: { id: quote.id }, data: { ownerId: sales.userId } }); return quote; };
  const order = (s: Session, quoteId: string) => s.gqlRaw(ORDER, { input: { quoteId, paymentMode: 'credit', idempotencyKey: stamp() } });
  const linesOf = async (id: string) => (await h.prisma.quote.findUniqueOrThrow({ where: { id } })).lines as any[];

  it('carries the remark from the quote to the order, desk, slip, trip, reserve sheet, invoice and purchase order', async () => {
    const short = await w.createProduct();
    const quote = await w.createQuote([{ ...w.line({ qty: 4 }), remark: REMARK } as any, { ...w.line({ qty: 3, productId: short.id, sku: short.sku, name: short.name }), remark: 'Left hand side' } as any]);
    expect((await w.quoteFulfillment(quote.id)).lines.map((line: any) => line.remark)).toEqual([REMARK, 'Left hand side']);
    const made = await w.convertQuote(quote.id);
    expect(made.lines.map((line: any) => line.remark)).toEqual([REMARK, 'Left hand side']);
    const detail = (await admin.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: made.id })).salesOrderDetail;
    expect(detail.lines.map((line: any) => line.remark)).toEqual([REMARK, 'Left hand side']);
    const sheet = (await admin.gql(`query($search: String) { reserveSheet(search: $search) }`, { search: made.orderNumber })).reserveSheet;
    expect(sheet.rows.map((row: any) => row.remark)).toEqual([REMARK]);

    // To the supplier: the remark of the order line that waits for the goods.
    const demand = await h.prisma.purchaseDemand.findFirstOrThrow({ where: { sourceOrderId: made.id } });
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', demandIds: [demand.id] } })).createPurchaseOrder;
    expect((await admin.gql(`query($id: ID!) { purchaseOrder(id: $id) }`, { id: po.id })).purchaseOrder.lines.map((line: any) => line.remark)).toEqual(['Left hand side']);

    const desk = (await admin.gql(`query($id: String) { dispatchDesk(stage: "ready", salesOrderId: $id) }`, { id: made.id })).dispatchDesk;
    expect(desk.rows[0].lines.find((line: any) => line.productId === w.product.id).remark).toBe(REMARK);
    const t = new Transport(h, admin);
    const line = await h.prisma.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: made.id, productId: w.product.id } });
    const load = await t.load({ orders: [{ salesOrderId: made.id, lines: [{ salesOrderLineId: line.id, quantity: 4 }] }] });
    const slip = (await t.row(load.id)).challans[0];
    expect((await admin.gql(`query($id: ID!) { dispatchChallan(id: $id) }`, { id: slip.id })).dispatchChallan.lines[0].remark).toBe(REMARK);
    expect((await admin.gql(`query($id: ID!) { tripSheet(id: $id) }`, { id: load.id })).tripSheet.stops[0].slips[0].items[0].remark).toBe(REMARK);
    ok(await t.left([slip.id]), 'markSlipsLeft');
    const invoice = await w.invoice(made.id, slip.id);
    expect((await admin.gql(`query($id: ID!) { salesInvoice(id: $id) }`, { id: invoice.id })).salesInvoice.lines[0].remark).toBe(REMARK);
  });

  it('tidies what was typed, refuses what cannot print, and makes a revision when a confirmed quote gets a new remark', async () => {
    const quote = await w.createQuote([{ ...w.line({ qty: 1 }), remark: '  Cost ₹500 – gift 🎁  \n\n\n wrap ' } as any]);
    const [line] = await linesOf(quote.id);
    expect(line.remark).toBe('Cost Rs 500 – gift\n\nwrap');
    const save = (remark: string) => admin.gqlRaw(UPDATE, { id: quote.id, input: { lines: JSON.stringify([{ ...line, remark }]) } });
    expect((await save('રસોડું')).errors?.[0].message).toMatch(/English letters/);
    expect((await save('x'.repeat(301))).errors?.[0].message).toMatch(/too long/);
    expect((await save(line.remark)).data.updateQuote.quoteNumber).toBe(quote.quoteNumber);
    expect((await save('Matt side up')).data.updateQuote.quoteNumber).toBe(`${quote.quoteNumber}a`);
    expect((await linesOf(quote.id))[0].remark).toBe('Matt side up');
  });

  it('a salesperson orders from their own quote only, and a held price still waits for the owner', async () => {
    const mine = await own([w.line({ qty: 1 })]);
    expect((await order(sales, mine.id)).data.createSalesOrderFromQuote.ownerId).toBe(sales.userId);

    const other = await w.createQuote([w.line({ qty: 1 })]);
    await h.prisma.quote.update({ where: { id: other.id }, data: { ownerId: admin.userId } });
    expect((await order(sales, other.id)).errors?.[0].message).toMatch(/restricted/);

    const cheap = await own([{ ...w.line({ qty: 1 }), nrpMode: 'FIXED_NRP', nrpInput: 500 } as any]);
    expect((await h.prisma.quote.findUniqueOrThrow({ where: { id: cheap.id } })).approvalStatus).toBe('pending');
    expect((await order(sales, cheap.id)).errors?.[0].message).toMatch(/owner approval/i);

    const off = await own([w.line({ qty: 1 })]);
    await withRight(h, sales, 'quotes.manage', false, async () => { expect((await order(sales, off.id)).errors?.[0].message).toMatch(/restricted/); });
  });
});
