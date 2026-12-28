/** Freight, loading and unloading the customer pays: inside every total of the order, never inside a product's sales. */
import { Harness, Session, World, stamp } from '../harness';
import { assertLedger, isRefused, paise } from '../money-support';
import { orderLines } from '../stock-helpers';

const SET = `mutation($id: ID!, $charges: String!, $reason: String) { setOrderCharges(salesOrderId: $id, charges: $charges, reason: $reason) }`;
const DIRECT = `mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`;
const FREIGHT = [{ kind: 'freight', amount: 1500 }, { kind: 'unloading', amount: 250.5 }];

describe('charges on quotes and orders', () => {
  let h: Harness; let admin: Session; let manager: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); manager = await h.as('sales_manager'); });
  afterAll(async () => { await h.close(); });

  const said = (r: { errors?: any[] }) => String(r.errors?.[0]?.message || '');
  const orderRow = (id: string) => h.prisma.salesOrder.findUniqueOrThrow({ where: { id } });
  const goods = async (id: string) => (await orderLines(h, id)).reduce((sum: number, l: any) => sum + paise(l.grossLineTotal), 0);
  const money = async (id: string) => (await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id })).orderMoney;
  const sentDue = async (w: World) => paise((await admin.gql(`query($id: ID!) { customerAccount(customerId: $id) }`, { id: w.customer.id })).customerAccount.summary.sentDue);
  const setCharges = (s: Session, id: string, charges: any[], reason?: string) => s.gqlRaw(SET, { id, charges: JSON.stringify(charges), reason });
  const direct = (w: World, qty: number, charges: any, extra: Record<string, any> = {}) => admin.gqlRaw(DIRECT, { input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', idempotencyKey: stamp(), lines: JSON.stringify([w.line({ qty })]), charges: JSON.stringify(charges), ...extra } });
  const order = async (w: World, qty: number, charges: any = FREIGHT, extra: Record<string, any> = {}) => (await direct(w, qty, charges, extra)).data.createDirectSalesOrder as { id: string; orderNumber: string };
  const quote = async (w: World, qty: number, extra: Record<string, any> = {}) => (await admin.gql(`mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id leadId charges chargesTotal commercialTotal } }`, { input: { customerId: w.customer.id, ownerId: w.ownerId, title: 'Charges', lines: JSON.stringify([w.line({ qty })]), charges: JSON.stringify(FREIGHT), ...extra } })).createQuote;
  const lineChange = async (op: 'reduceOrderLine' | 'increaseOrderLine', type: string, id: string, to: number) => admin.gql(`mutation($input: ${type}!) { ${op}(input: $input) }`, { input: { salesOrderLineId: (await orderLines(h, id))[0].id, newQuantity: to, reason: 'Customer changed it', idempotencyKey: stamp() } });

  it('a direct order: the total is goods plus charges, and part payment and advance count against all of it', async () => {
    const w = await h.world(admin, { stock: 10 });
    const o = await order(w, 2);
    const row = await orderRow(o.id);
    expect(paise(row.totalAmount)).toBe(await goods(o.id) + 175050);
    expect(Number(row.chargesTotal)).toBe(1750.5);
    expect(row.charges).toEqual([{ kind: 'freight', label: 'Freight', amount: 1500 }, { kind: 'unloading', label: 'Unloading', amount: 250.5 }]);
    const m = await money(o.id);
    expect([paise(m.balance), paise(m.chargesTotal)]).toEqual([paise(row.totalAmount), 175050]);
    const full = Number(row.totalAmount);
    const paid = await order(w, 2, FREIGHT, { advanceAmount: full });
    expect((await orderRow(paid.id)).paymentStatus).toBe('paid');
    expect(said(await direct(w, 2, FREIGHT, { advanceAmount: full + 1 }))).toMatch(/order total/);
    const detail = (await admin.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: o.id })).salesOrderDetail;
    expect([detail.order.chargesTotal, detail.order.charges.length]).toEqual([1750.5, 2]);
  });

  it('refuses charges that make no sense', async () => {
    const w = await h.world(admin, { stock: 5 });
    for (const [charges, message] of [
      [[{ kind: 'freight', amount: -5 }], /Freight/], [[{ kind: 'freight', amount: 1000001 }], /10,00,000/], [[{ kind: 'freight', amount: 5 }, { kind: 'freight', amount: 6 }], /only once/],
      [[{ kind: 'tip', amount: 5 }], /Choose/], [[{ kind: 'other', amount: 5 }], /what/i], [[{ kind: 'loading', amount: 'abc' }], /Loading/], ['x', /charges/i],
    ] as Array<[any, RegExp]>) expect(said(await direct(w, 1, charges))).toMatch(message);
    const o = await order(w, 1, [{ kind: 'loading', amount: 0 }, { kind: 'other', label: 'Crane', amount: 10 }, { kind: 'other', label: 'Toll', amount: 5 }]);
    expect((await orderRow(o.id)).charges).toEqual([{ kind: 'other', label: 'Crane', amount: 10 }, { kind: 'other', label: 'Toll', amount: 5 }]);
  });

  it('quote: charges are in the total, never discounted; the first order carries them, later ones do not', async () => {
    const w = await h.world(admin, { stock: 10 });
    const plain = await quote(w, 4, { charges: undefined, discountPercent: 10 });
    const q = await quote(w, 4, { discountPercent: 10 });
    expect(paise(q.commercialTotal) - paise(plain.commercialTotal)).toBe(175050);
    expect(Number(q.chargesTotal)).toBe(1750.5);
    const listed = (await admin.gql(`query($s: String) { quotePage(search: $s) }`, { s: w.customer.name })).quotePage;
    expect(paise(listed.rows.find((r: any) => r.id === q.id).commercial.grandTotal)).toBe(paise(q.commercialTotal));

    const f = await w.quoteFulfillment(q.id);
    expect([Number(f.chargesTotal), f.chargesOnOrder]).toEqual([1750.5, null]);
    const first = await w.convertQuote(q.id, { picks: { 0: 1 }, paymentMode: 'cash' });
    const second = await w.convertQuote(q.id, { picks: { 0: 1 }, paymentMode: 'cash' });
    expect(paise((await orderRow(first.id)).totalAmount)).toBe(await goods(first.id) + 175050);
    expect(paise((await orderRow(second.id)).totalAmount)).toBe(await goods(second.id));
    expect((await orderRow(second.id)).charges).toEqual([]);
    expect((await w.quoteFulfillment(q.id)).chargesOnOrder).toBe(first.orderNumber);
    // The order that carried them is cancelled: the next one carries them.
    await w.cancelOrder(first.id);
    expect((await money(first.id)).balance).toBe(0);
    const third = await w.convertQuote(q.id, { picks: { 0: 1 }, paymentMode: 'cash' });
    expect(Number((await orderRow(third.id)).chargesTotal)).toBe(1750.5);
    // Its only line is taken off: the freight goes back to the quote with the goods.
    await lineChange('reduceOrderLine', 'ReduceOrderLineInput', third.id, 0);
    const fourth = await w.convertQuote(q.id, { picks: { 0: 1 }, paymentMode: 'cash' });
    expect(Number((await orderRow(fourth.id)).chargesTotal)).toBe(1750.5);
  });

  it('two orders from one quote at the same moment: only one carries the charges', async () => {
    const w = await h.world(admin, { stock: 10 });
    const q = await quote(w, 4);
    const made = await Promise.allSettled([w.convertQuote(q.id, { picks: { 0: 1 } }), w.convertQuote(q.id, { picks: { 0: 1 } })]);
    expect(made.some((r) => r.status === 'fulfilled')).toBe(true);
    const rows = await h.prisma.salesOrder.findMany({ where: { quoteId: q.id } });
    expect(rows.filter((row) => Number(row.chargesTotal) > 0)).toHaveLength(1);
  });

  it('changing the charges of a sent quote is a new revision; a revision and a copy of the version keep them', async () => {
    const w = await h.world(admin, { stock: 10 });
    const q = await quote(w, 2);
    const UPDATE = `mutation($id: ID!, $input: UpdateQuoteInput!) { updateQuote(id: $id, input: $input) { id quoteNumber versionNumber commercialTotal chargesTotal } }`;
    const next = (await admin.gql(UPDATE, { id: q.id, input: { charges: JSON.stringify([{ kind: 'freight', amount: 2000 }]) } })).updateQuote;
    expect([next.versionNumber, Number(next.chargesTotal)]).toEqual([2, 2000]);
    expect(paise(next.commercialTotal) - paise(q.commercialTotal)).toBe(200000 - 175050);
    // Only the title changes: charges stay.
    expect(Number((await admin.gql(UPDATE, { id: q.id, input: { title: 'New title' } })).updateQuote.chargesTotal)).toBe(2000);
    // New prices without sending charges: still there.
    const again = (await admin.gql(UPDATE, { id: q.id, input: { lines: JSON.stringify([w.line({ qty: 3 })]) } })).updateQuote;
    expect(Number(again.chargesTotal)).toBe(2000);
    await w.convertQuote(q.id, { picks: { 0: 1 } });
    expect(said(await admin.gqlRaw(UPDATE, { id: q.id, input: { charges: '[]' } }))).toMatch(/order exists/);
    const revision = await w.createQuote([w.line({ qty: 5 })], { supersedes: q.id, leadId: q.leadId });
    expect(Number((await w.quoteRow(revision.id))!.chargesTotal)).toBe(2000);
    expect(Number((await orderRow((await w.convertQuote(revision.id, { picks: { 0: 1 } })).id)).chargesTotal)).toBe(0); // already on the first order
  });

  it('a shared quote shows the charges, but not a selection without prices', async () => {
    const w = await h.world(admin, { stock: 5 });
    const shared = async (displayMode: string) => {
      const q = await quote(w, 1, { displayMode });
      const share = (await admin.gql(`mutation($id: ID!) { createQuoteShare(quoteId: $id) }`, { id: q.id })).createQuoteShare;
      return (await h.publicGql(`query($t: String!) { publicQuoteShareDocument(token: $t) }`, { t: share.token })).data.publicQuoteShareDocument.quote;
    };
    expect(await shared('priced')).toMatchObject({ chargesTotal: 1750.5, charges: [{ label: 'Freight' }, { label: 'Unloading' }] });
    const selection = await shared('selection');
    expect([selection.chargesTotal, selection.charges]).toEqual([0, []]);
  });

  it('reducing and increasing a line keep the charges; with no goods left, nothing is owed', async () => {
    const w = await h.world(admin, { stock: 20 });
    const o = await order(w, 4);
    for (const [op, type, to] of [['reduceOrderLine', 'ReduceOrderLineInput', 3], ['increaseOrderLine', 'IncreaseOrderLineInput', 6]] as const) {
      await lineChange(op, type, o.id, to);
      expect(paise((await orderRow(o.id)).totalAmount)).toBe(await goods(o.id) + 175050);
    }
    await lineChange('reduceOrderLine', 'ReduceOrderLineInput', o.id, 0);
    expect([Number((await orderRow(o.id)).totalAmount), (await money(o.id)).balance]).toEqual([0, 0]);
  });

  it('charges are due as soon as anything on the order has gone, and after every piece came back', async () => {
    const w = await h.world(admin, { stock: 1 });
    const o = await order(w, 4);
    expect(await sentDue(w)).toBe(0);
    const { challan } = await w.ship(o.id); // one of four leaves
    expect(await sentDue(w)).toBe(Math.round(await goods(o.id) / 4) + 175050);
    await w.receiveGoods({ qty: 3 });
    const rest = await w.ship(o.id);
    expect(await sentDue(w)).toBe(paise((await orderRow(o.id)).totalAmount));
    for (const [c, qty] of [[challan, 1], [rest.challan, 3]] as const) { await w.deliver(c.id); await w.returnGoods({ challanId: c.id, salesOrderId: o.id, qty }); }
    expect(paise((await money(o.id)).balance)).toBe(175050);
  });

  it('setOrderCharges: right, reason kept, balance and status follow; an invoice waits until the charges are off', async () => {
    const w = await h.world(admin, { stock: 10 });
    const o = await order(w, 2, []);
    const before = Number((await orderRow(o.id)).totalAmount);
    await admin.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: o.id, amount: before, paymentMode: 'cash', idempotencyKey: stamp() } });
    expect((await orderRow(o.id)).paymentStatus).toBe('paid');
    for (const role of ['sales', 'office_staff']) expect(isRefused((await setCharges(await h.as(role), o.id, FREIGHT)).errors)).toBe(true);
    expect((await setCharges(manager, o.id, FREIGHT, 'Site is far')).errors).toBeUndefined();
    let m = await money(o.id);
    expect([m.balance, m.paymentStatus]).toEqual([1750.5, 'advance']);
    const audit = await h.prisma.auditEvent.findFirstOrThrow({ where: { entityId: o.id, action: 'order.charges_changed' } });
    expect(audit.metadata).toMatchObject({ reason: 'Site is far', oldChargesTotal: 0, newChargesTotal: 1750.5 });
    // An invoice cannot carry charges yet, so the two are kept apart (review of 23 Dec 2026).
    const { challan } = await w.ship(o.id); await w.deliver(challan.id);
    await expect(w.invoice(o.id, challan.id)).rejects.toThrow(/cannot carry them yet/);
    m = await money(o.id);
    expect([m.balance, m.paymentStatus]).toEqual([1750.5, 'advance']);
    const cleared = (await setCharges(admin, o.id, [])).data.setOrderCharges;
    expect(cleared.newOrderTotal).toBe(before);
    expect(await money(o.id)).toMatchObject({ balance: 0, extraPaid: 0, paymentStatus: 'paid' });
    await w.invoice(o.id, challan.id);
    expect(await money(o.id)).toMatchObject({ balance: 0, extraPaid: 0, paymentStatus: 'paid' });
    await assertLedger(h, admin, w.customer.id);
    const gone = await order(w, 1); await w.cancelOrder(gone.id);
    expect(said(await setCharges(admin, gone.id, []))).toMatch(/cancelled/);
  });

  it('credit limit counts charges on a new order and on a change', async () => {
    const w = await h.world(admin, { stock: 10 });
    const probe = await order(w, 1, [], { paymentMode: 'credit' });
    const goodsOnly = Number((await orderRow(probe.id)).totalAmount);
    await admin.gql(`mutation($id: ID!, $input: CustomerCreditProfileInput!) { updateCustomerCreditProfile(customerId: $id, input: $input) }`, { id: w.customer.id, input: { creditLimit: goodsOnly * 2 + 100 } });
    expect(said(await direct(w, 1, FREIGHT, { paymentMode: 'credit' }))).toMatch(/Credit limit/);
    await order(w, 1, [{ kind: 'freight', amount: 100 }], { paymentMode: 'credit' });
    expect(said(await setCharges(admin, probe.id, FREIGHT))).toMatch(/Credit limit/);
    expect(Number((await orderRow(probe.id)).chargesTotal)).toBe(0);
  });

  it('reports: order value has the charges, product sales do not, and the month adds up', async () => {
    const w = await h.world(admin, { stock: 1 });
    const o = await order(w, 2, FREIGHT, { paymentMode: 'credit' });
    await w.ship(o.id);
    const row = await orderRow(o.id);
    const report = async (id: string) => (await admin.gql(`query($id: String!, $f: String, $s: String) { reportingReport(reportId: $id, from: $f, to: $f, search: $s) }`, { id, f: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10), s: id.startsWith('product') ? w.product.sku : undefined })).reportingReport;
    const product = (await report('product.pricing.product.category.sales')).rows.items.find((r: any) => r.sku === w.product.sku);
    expect(paise(product.bookedValue)).toBe(await goods(o.id));
    const credit = (await admin.gql(`query($f: OwnerReportFilters) { ownerReport(kind: "credit-orders", filters: $f) }`, { f: { search: w.customer.name } })).ownerReport.table.rows.find((r: any) => r.id === o.id);
    expect(paise(credit.value)).toBe(paise(row.totalAmount));
    expect(paise(credit.sentValue)).toBe(Math.round(await goods(o.id) / 2) + 175050);
    const month = (await admin.gql(`query($s: String) { customerMonths(search: $s) }`, { s: w.customer.name })).customerMonths.rows[0];
    expect(paise(month.closing)).toBe(paise(row.totalAmount));
  });
});
