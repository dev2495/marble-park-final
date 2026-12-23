/** Release 1 (23 Dec 2026): what the fresh reviewers found, kept as rules. */
import { Harness, Session, World, stamp } from '../harness';
import { createUser, loginAs } from '../money-support';
import { expectStockBooksAgree } from '../stock-helpers';

let h: Harness; let admin: Session; let w: World;
beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); w = await h.world(admin, { stock: 60 }); });
afterAll(async () => { await h.close(); });

const FREIGHT = JSON.stringify([{ kind: 'freight', amount: 1500 }]);
const DIRECT = `mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`;
const direct = (s: Session, extra: Record<string, any> = {}) => s.gqlRaw(DIRECT, { input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', idempotencyKey: stamp(), lines: JSON.stringify([w.line({ qty: 1 })]), ...extra } });
const said = (reply: { errors?: any[] }) => String(reply.errors?.[0]?.message || '');
const person = async (role: string, permissionOverrides: Record<string, boolean>) => {
  const user = await createUser(h, admin, role);
  await admin.gql(`mutation($id: ID!, $input: UpdateUserInput!) { updateUser(id: $id, input: $input) { id } }`, { id: user.id, input: { permissionOverrides } });
  return loginAs(h, user.email, user.password);
};

it('"Record a payment" switched off closes every way of entering money, and the order itself still works', async () => {
  const office = await person('office_staff', { 'payments.record': false });
  expect(said(await direct(office, { advanceAmount: 100, advancePaymentMode: 'upi', advanceReference: 'R1' }))).toMatch(/may not record payments/i);
  expect(said(await direct(office, { advanceAmount: 100, advancePaymentMode: 'cash' }))).toMatch(/may not record payments/i);
  expect((await direct(office)).errors).toBeUndefined();
  const manager = await person('sales_manager', { 'payments.record': false });
  expect(said(await manager.gqlRaw(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, paymentMode: 'upi', reference: 'R2', amount: 100, idempotencyKey: stamp() } }))).toMatch(/may not record payments/i);
});

it('freight and an invoice do not mix until billing carries freight: refused both ways, in plain words', async () => {
  const withFreight = (await direct(admin, { charges: FREIGHT })).data.createDirectSalesOrder;
  const first = await w.ship(withFreight.id); await w.deliver(first.challan.id);
  await expect(w.invoice(withFreight.id, first.challan.id)).rejects.toThrow(/freight/i);
  const plain = await w.directOrder({ qty: 1 });
  const second = await w.ship(plain.id); await w.deliver(second.challan.id);
  await w.invoice(plain.id, second.challan.id);
  expect(said(await admin.gqlRaw(`mutation($id: ID!, $c: String!) { setOrderCharges(salesOrderId: $id, charges: $c) }`, { id: plain.id, c: FREIGHT }))).toMatch(/invoice/i);
});

it('a reason is counted once per change, also when the button is pressed twice', async () => {
  const uses = (id: string, use: string) => h.prisma.reasonUse.count({ where: { entityId: id, use } });
  const rest = await w.createQuote([w.line({ qty: 3 })]);
  await w.convertQuote(rest.id, { picks: { 0: 1 } });
  const close = () => admin.gqlRaw(`mutation($id: ID!) { closeQuoteRemainder(quoteId: $id, reason: "Items not available") { id } }`, { id: rest.id });
  await Promise.all([close(), close()]); await close();
  expect(await uses(rest.id, 'quote_close_rest')).toBe(1);
  const [line] = await h.prisma.quoteLine.findMany({ where: { quoteId: rest.id } });
  expect([line.quantity, line.orderedQuantity, line.closedQuantity]).toEqual([3, 1, 2]);
  const lost = await w.createQuote([w.line({ qty: 1 })]);
  const lose = () => admin.gqlRaw(`mutation($id: ID!) { markQuoteLost(id: $id, reason: "Price too high") { id } }`, { id: lost.id });
  await Promise.all([lose(), lose()]);
  expect(await uses(lost.id, 'quote_lost')).toBe(1);
  const quote = await w.createQuote([w.line({ qty: 1, rate: 100 })]);
  await h.prisma.quote.update({ where: { id: quote.id }, data: { approvalStatus: 'pending', status: 'pending_approval' } });
  const approve = () => admin.gqlRaw(`mutation($id: ID!) { approveQuote(id: $id, note: "Repeat customer") { id } }`, { id: quote.id });
  await approve(); await approve();
  expect(await uses(quote.id, 'price_approved')).toBe(1);
});

it('the Reasons report shows sales money only to people who may see sales or finance figures', async () => {
  const order = await w.directOrder({ qty: 1 }); await w.cancelOrder(order.id);
  const report = async (s: Session, filters: Record<string, any>) => (await s.gql(`query($f: OwnerReportFilters) { ownerReport(kind: "reasons", filters: $f) }`, { f: filters })).ownerReport;
  const columns = (r: any) => r.table.columns.map((c: any) => c.key);
  const stock = await h.as('inventory_manager');
  expect(columns(await report(admin, { tab: 'records' }))).toContain('amount');
  for (const tab of ['reasons', 'records']) {
    const seen = await report(stock, { tab });
    expect(columns(seen)).not.toContain('amount');
    expect(seen.table.rows.every((row: any) => row.amount === undefined || row.amount === null)).toBe(true);
    expect(seen.choices.uses.map((group: any) => group.group)).not.toContain('Money');
  }
});

it('a payment that waited keeps its value date and photos', async () => {
  const manager = await h.as('sales_manager'); const office = await h.as('office_staff');
  const { request } = (await manager.gql(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, paymentMode: 'cash', amount: 60, valueDate: '2026-12-20', attachmentUrls: ['/uploads/slip.jpg'], idempotencyKey: stamp() } })).recordCustomerPayment;
  const { payment } = (await office.gql(`mutation($id: ID!) { confirmCash(id: $id) }`, { id: request.id })).confirmCash;
  const row = await h.prisma.customerPayment.findUniqueOrThrow({ where: { id: payment.id } });
  expect([row.valueDate?.toISOString().slice(0, 10), row.attachmentUrls]).toEqual(['2026-12-20', ['/uploads/slip.jpg']]);
  expect(said(await manager.gqlRaw(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, paymentMode: 'cash', amount: 60, valueDate: 'soon', idempotencyKey: stamp() } }))).toMatch(/valid date/i);
});

it('receiving and sending the same item at the same moment: every receipt is saved, and the books agree', async () => {
  const world = await h.world(admin, { stock: 30 });
  const receive = () => admin.gqlRaw(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness supplier', locationId: world.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: world.product.id, quantity: 2, enteredUnitCost: 10, rateUom: 'PC' }]) } });
  const orders = await Promise.all([1, 2, 3].map(() => world.directOrder({ qty: 1 })));
  const send = (id: string) => admin.gqlRaw(`mutation($i: MakeDispatchSlipInput!) { makeDispatchSlip(input: $i) }`, { i: { salesOrderId: id, vehicleNo: 'GJ 05 XX 0101' } });
  const replies = await Promise.all([receive(), send(orders[0].id), receive(), send(orders[1].id), send(orders[2].id)]);
  expect(replies.map((reply) => said(reply))).toEqual(['', '', '', '', '']);
  expect(await expectStockBooksAgree(h, world.product.id)).toMatchObject({ onHand: 31 });
});
