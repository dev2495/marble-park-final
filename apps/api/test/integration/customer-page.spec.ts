/** The customer page: one place for a customer, each person seeing only what their lists already show them. */
import { ulid } from 'ulid';
import { Harness, Session, World, stamp, uniquePhone } from '../harness';
import { createUser, delivered, isRefused, loginAs, returnOk } from '../money-support';

const PAGE = `query($id: ID!) { customerPage(id: $id) }`;
const TIMELINE = `query($id: ID!, $kinds: [String!], $before: String, $take: Int) { customerTimeline(id: $id, kinds: $kinds, before: $before, take: $take) }`;

let h: Harness; let admin: Session; let sales: Session; let office: Session; let dispatch: Session; let manager: Session;
beforeAll(async () => {
  h = await Harness.boot();
  admin = await h.as('admin'); sales = await h.as('sales'); office = await h.as('office_staff'); dispatch = await h.as('dispatch_ops'); manager = await h.as('sales_manager');
});
afterAll(async () => { await h.close(); });

const page = async (s: Session, id: string) => (await s.gql(PAGE, { id })).customerPage;
const timeline = async (s: Session, id: string, extra: Record<string, any> = {}) => (await s.gql(TIMELINE, { id, ...extra })).customerTimeline;
const events = (list: any) => list.rows.map((row: any) => row.event);
const total = async (id: string) => Number((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id } })).totalAmount);

/** One customer: the salesperson's own order (part paid, delivered, one piece back) and quote, and a colleague's order and quote. */
async function shared() {
  const w: World = await h.world(admin, { stock: 40 });
  const other = await createUser(h, admin, 'sales');
  w.ownerId = sales.userId;
  const { order: mine, challan, dispatchLines } = await delivered(w, { qty: 3 });
  await w.receipt({ amount: 1000, salesOrderId: mine.id });
  await returnOk(w, { dispatchLine: dispatchLines[0], challanId: challan.id, salesOrderId: mine.id, qty: 1 });
  const myQuote = await w.createQuote([w.line({ qty: 1 })], { title: 'Mine' });
  w.ownerId = other.id;
  const theirs = await w.directOrder({ qty: 2 });
  const theirQuote = await w.createQuote([w.line({ qty: 4 })], { title: 'Theirs' });
  await w.receipt({ amount: 700 }); // on the account, no order
  return { w, other, mine, theirs, myQuote, theirQuote, challan };
}

describe('customer page', () => {
  let d: Awaited<ReturnType<typeof shared>>;
  beforeAll(async () => { d = await shared(); });

  it('an owner or admin sees the whole customer: money, orders ready, quotes, returns', async () => {
    const got = await page(admin, d.w.customer.id);
    // Mine: 3 x 1,180 less one returned, less 1,000. Theirs: 2 x 1,180, nothing paid.
    expect(got.money).toMatchObject({ toPay: 2360 - 1000 + 2360, orderCount: 2, onAccount: 700 });
    expect(got.money.since).toBe((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: d.mine.id } })).createdAt.toISOString());
    expect(got.openOrders).toMatchObject({ count: 1, readyCount: 1 });
    expect(got.openOrders.rows[0]).toMatchObject({ id: d.theirs.id, ready: true, waiting: false });
    expect(got.quotes.count).toBe(2);
    expect(got.returns.count).toBe(1);
    expect(got.can).toEqual({ quote: true, payOnOrder: true, payOnAccount: true, takeAdvance: true, refund: true, statement: true, edit: true });
    expect(got.customer).toMatchObject({ name: d.w.customer.name, walkIn: false });
    expect(got.sees).toEqual({ ownOnly: false, quotes: true, account: true });
  });

  it('sales see their own orders and quotes only, and the money of those', async () => {
    const got = await page(sales, d.w.customer.id);
    expect(got.sees).toMatchObject({ ownOnly: true, account: false });
    expect(got.money).toMatchObject({ toPay: 1360, orderCount: 1, onAccount: null });
    expect(got.openOrders.count).toBe(0);
    expect(got.quotes.rows.map((row: any) => row.id)).toEqual([d.myQuote.id]);
    expect(got.returns.count).toBe(1);
    expect(got.can).toMatchObject({ quote: true, payOnOrder: true, payOnAccount: false, statement: false });
    const all = await timeline(sales, d.w.customer.id, { take: 100 });
    const text = JSON.stringify([got, all]);
    for (const hidden of [d.theirs.id, d.theirs.orderNumber, d.theirQuote.id, d.other.id]) expect(text).not.toContain(hidden);
    // The 700 on the account belongs to no order of theirs.
    expect(all.rows.filter((row: any) => row.kind === 'payments').map((row: any) => row.amount)).toEqual([1000]);
  });

  it('a salesperson with no quote, order or lead here is refused; a lead alone opens it', async () => {
    const made = await createUser(h, admin, 'sales');
    const s = await loginAs(h, made.email, made.password);
    expect(isRefused((await s.gqlRaw(PAGE, { id: d.w.customer.id })).errors)).toBe(true);
    expect(isRefused((await s.gqlRaw(TIMELINE, { id: d.w.customer.id })).errors)).toBe(true);
    const now = new Date();
    await h.prisma.lead.create({ data: { id: ulid(), customerId: d.w.customer.id, ownerId: made.id, title: 'Harness lead', source: 'Walk-in', stage: 'new', expectedValue: 0, lastContactAt: now, nextActionAt: now, notes: '', updatedAt: now } });
    const got = await page(s, d.w.customer.id);
    expect(got).toMatchObject({ money: { toPay: 0, orderCount: 0 }, openOrders: { count: 0 }, quotes: { count: 0 }, returns: { count: 0 } });
    expect((await timeline(s, d.w.customer.id)).rows).toEqual([]);
  });

  it('office sees every order and quote but not money kept on the account; the sales manager sees the account', async () => {
    const o = await page(office, d.w.customer.id);
    expect(o).toMatchObject({ money: { toPay: 3720, onAccount: null }, sees: { ownOnly: false, account: false }, can: { payOnOrder: true, payOnAccount: false, statement: false } });
    expect(o.quotes.count).toBe(2);
    expect(await page(manager, d.w.customer.id)).toMatchObject({ money: { toPay: 3720, onAccount: 700 }, can: { payOnAccount: true, statement: true } });
  });

  it('dispatch sees orders and goods, no quotes and no money without an order; stock staff do not open it', async () => {
    const got = await page(dispatch, d.w.customer.id);
    expect(got).toMatchObject({ sees: { quotes: false }, quotes: { count: 0, rows: [] }, can: { quote: false, payOnOrder: false, payOnAccount: false, edit: false } });
    const list = await timeline(dispatch, d.w.customer.id, { take: 100 });
    expect(list.rows.some((row: any) => row.kind === 'quotes')).toBe(false);
    expect(list.rows.filter((row: any) => row.kind === 'payments').map((row: any) => row.amount)).toEqual([1000]);
    const stock = await h.as('inventory_manager');
    expect(isRefused((await stock.gqlRaw(PAGE, { id: d.w.customer.id })).errors)).toBe(true);
    expect(isRefused((await h.publicGql(PAGE, { id: d.w.customer.id })).errors)).toBe(true);
  });

  it('nobody is sent a cost', async () => {
    for (const s of [admin, manager, office, sales, dispatch]) {
      const text = JSON.stringify([await page(s, d.w.customer.id), await timeline(s, d.w.customer.id, { take: 100 })]);
      expect(text).not.toMatch(/cost|margin/i);
      expect(text).not.toMatch(/\b700\.0/);
    }
  });

  it('the timeline is newest first, in pages with no gaps or repeats, and each filter shows its own kind', async () => {
    const all = await timeline(admin, d.w.customer.id, { take: 100 });
    expect(all.next).toBeNull();
    expect(events(all).sort()).toEqual(['delivered', 'order', 'order', 'payment', 'payment', 'quote', 'quote', 'return', 'sent']);
    const times = all.rows.map((row: any) => row.at);
    expect([...times].sort().reverse()).toEqual(times);
    const paged: any[] = []; let before: string | null = null; let pages = 0;
    do { const next: any = await timeline(admin, d.w.customer.id, { take: 2, before }); paged.push(...next.rows); before = next.next; pages += 1; } while (before && pages < 20);
    expect(paged.map((row) => row.key)).toEqual(all.rows.map((row: any) => row.key));
    for (const kind of ['quotes', 'orders', 'goods', 'returns', 'payments']) {
      const some = await timeline(admin, d.w.customer.id, { kinds: [kind], take: 100 });
      expect(some.rows.map((row: any) => row.key)).toEqual(all.rows.filter((row: any) => row.kind === kind).map((row: any) => row.key));
      expect(some.rows.length).toBeGreaterThan(0);
    }
    const goods = all.rows.find((row: any) => row.event === 'delivered');
    expect(goods).toMatchObject({ orderId: d.mine.id, text: `${d.w.product.name} 3 pc` });
    expect(all.rows.find((row: any) => row.event === 'return').text).toBe(`${d.w.product.name} 1 pc`);
  });

  it('rows at the same moment are neither lost nor repeated between pages', async () => {
    const w = await h.world(admin, { stock: 10 });
    for (let i = 0; i < 5; i += 1) await w.directOrder({ qty: 1 });
    await h.prisma.salesOrder.updateMany({ where: { customerId: w.customer.id }, data: { createdAt: new Date('2026-12-01T06:30:00.123Z') } });
    const keys: string[] = []; let before: string | null = null;
    do { const next: any = await timeline(admin, w.customer.id, { take: 2, before }); keys.push(...next.rows.map((row: any) => row.key)); before = next.next; } while (before);
    expect(new Set(keys).size).toBe(5);
    expect(keys).toHaveLength(5);
  });

  it('cash waiting, a refusal, a reminder and a cancelled order are all told, with the right people', async () => {
    const w = await h.world(admin, { stock: 10 }); w.ownerId = sales.userId;
    const order = await w.directOrder({ qty: 2 });
    await sales.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: order.id, amount: 500, paymentMode: 'cash', idempotencyKey: stamp() } });
    await sales.gql(`mutation($input: PaymentReminderInput!) { recordPaymentReminder(input: $input) }`, { input: { salesOrderId: order.id, channel: 'call', idempotencyKey: stamp() } });
    const gone = await w.directOrder({ qty: 1 });
    await w.cancelOrder(gone.id, 'Customer changed their mind');
    for (const s of [admin, office, sales]) {
      const got = await page(s, w.customer.id);
      expect(got.cashWaiting).toEqual({ count: 1, amount: 500 });
      expect(got.money.toPay).toBe(await total(order.id)); // waiting cash does not count yet
      const list = await timeline(s, w.customer.id, { take: 100 });
      expect(events(list).sort()).toEqual(['order', 'order', 'order_cancelled', 'payment_waiting', 'reminder']);
      expect(list.rows.find((row: any) => row.event === 'order_cancelled').text).toBe('Customer changed their mind');
    }
  });

  it('stone reads in sq ft and a counter sale reads as one', async () => {
    const w = await h.world(admin, { stock: 1 });
    const p = (await admin.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name } }`, { input: { sku: `HT-STONE-${stamp()}`, name: 'Harness marble', category: 'Marble', brand: 'Harness', finish: 'Polished', stoneType: 'marble', thicknessMm: 18, defaultMrpInclusive: 100, defaultNrpInclusive: 100, mrpSource: 'MANUAL', taxClass: 'GST_18' } })).createProduct;
    await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: p.id, sqft: 40, enteredUnitCost: 60, rateUom: 'SQFT' }]) } });
    const mobile = uniquePhone();
    const sale = (await office.gql(`mutation($input: CounterSaleInput!) { makeCounterSale(input: $input) }`, { input: { idempotencyKey: `HT-CP-${stamp()}`, lines: JSON.stringify([{ productId: p.id, qty: 12.35 }]), total: 1457.3, payments: JSON.stringify([{ mode: 'cash', amount: 1457.3 }]), customerMobile: mobile, customerName: 'Harness stone buyer' } })).makeCounterSale;
    const list = await timeline(admin, sale.customer.id, { take: 100 });
    expect(events(list).sort()).toEqual(['collected', 'counter_sale', 'payment']);
    expect(list.rows.find((row: any) => row.event === 'collected').text).toBe('Harness marble 12.35 sq ft');
    expect(await page(admin, sale.customer.id)).toMatchObject({ money: { toPay: 0 }, openOrders: { count: 0 }, salesperson: expect.any(String) });
  });

  it('a customer with 500 orders opens fast for the desk and for sales', async () => {
    const w = await h.world(admin, { stock: 0 });
    const big = await w.createCustomer();
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 3600000);
    const orders = Array.from({ length: 500 }, (_, i) => ({ id: ulid(), orderNumber: `HT-SO-${stamp()}`, leadId: 'harness', customerId: big.id, ownerId: sales.userId, status: 'open', paymentMode: 'cash', paymentStatus: 'pending_cash', advanceAmount: 0, totalAmount: 1180, lines: [], notes: '', createdAt: at(i), updatedAt: at(i) }));
    await h.prisma.salesOrder.createMany({ data: orders });
    await h.prisma.salesOrderLine.createMany({ data: orders.map((order) => ({ id: ulid(), salesOrderId: order.id, lineKey: 'a', lineNo: 1, productId: w.product.id, sku: w.product.sku, name: w.product.name, category: 'Faucets', brand: 'Harness', unit: 'PC', orderedQuantity: 1, listPrice: 0, unitPrice: 1000, discountPercent: 0, taxRate: 18, lineTotal: 1180, status: 'open', updatedAt: order.createdAt })) as any });
    try {
      for (const s of [admin, sales]) {
        const started = Date.now();
        const [got, list] = [await page(s, big.id), await timeline(s, big.id)];
        const took = Date.now() - started;
        expect(got).toMatchObject({ money: { toPay: 590000, orderCount: 500 }, openOrders: { count: 500 } });
        expect(got.money.orders).toHaveLength(50);
        expect(list.rows).toHaveLength(30);
        expect(took).toBeLessThan(2500);
      }
    } finally {
      // Made here straight in the table, so taken away again: other specs read every order.
      await h.prisma.salesOrderLine.deleteMany({ where: { salesOrderId: { in: orders.map((row) => row.id) } } });
      await h.prisma.salesOrder.deleteMany({ where: { id: { in: orders.map((row) => row.id) } } });
    }
  });
});
