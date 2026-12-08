import { Harness, Session } from '../harness';
import { indiaDayKey } from '../../src/modules/common/india-time';

const TOWER = `query($search: String, $fulfillmentStatus: String, $dateFrom: String, $dateTo: String, $range: String, $paymentStatus: String, $salesOwnerId: String, $take: Float) {
  salesOrderControlTower(search: $search, fulfillmentStatus: $fulfillmentStatus, dateFrom: $dateFrom, dateTo: $dateTo, range: $range, paymentStatus: $paymentStatus, salesOwnerId: $salesOwnerId, take: $take)
}`;

/**
 * Order book filters (Dec 2026): a status tab holds exactly the orders whose pill says that status,
 * so no order shows under two status tabs; tab counts agree with the tabs; search finds an order by
 * quote number, mobile (typed any way) and several words; date filters use India days.
 */
describe('order book: status tabs match the pill, search and dates', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  it('each order sits in exactly one status tab, the one its pill shows, and the counts agree', async () => {
    const w = await h.world(admin, { stock: 10 });
    const waitingProduct = await w.createProduct({ name: `Waiting item ${w.stamp}` });
    const ready = await w.directOrder({ qty: 2 });
    const pending = await w.directOrder({ lines: [w.line({ qty: 3, productId: waitingProduct.id, sku: waitingProduct.sku, name: waitingProduct.name })] });
    const partReady = await w.directOrder({ lines: [w.line({ qty: 1 }), w.line({ qty: 1, productId: waitingProduct.id, sku: waitingProduct.sku, name: waitingProduct.name })] });
    const partSent = await w.directOrder({ lines: [w.line({ qty: 1 }), w.line({ qty: 2, productId: waitingProduct.id, sku: waitingProduct.sku, name: waitingProduct.name })] });
    await w.ship(partSent.id);
    const delivered = await w.directOrder({ qty: 1 });
    const { challan } = await w.ship(delivered.id);
    await w.deliver(challan.id);
    const cancelled = await w.directOrder({ qty: 1 });
    await w.cancelOrder(cancelled.id);

    const expected: Record<string, string> = {
      [ready.id]: 'ready_to_pick', [pending.id]: 'pending_inward', [partReady.id]: 'partial_ready',
      [partSent.id]: 'partial_dispatch', [delivered.id]: 'delivered', [cancelled.id]: 'cancelled',
    };
    const search = w.customer.name;
    const all = (await admin.gql(TOWER, { search, take: 50 })).salesOrderControlTower;
    expect(all.items.length).toBe(6);
    for (const row of all.items) expect(row.fulfillmentStatus).toBe(expected[row.id]);

    const tabs: Record<string, string[]> = {
      ready_to_pick: [ready.id], partial_ready: [partReady.id], pending_inward: [pending.id], partial_dispatch: [partSent.id],
      left_to_dispatch: [ready.id, partReady.id, pending.id, partSent.id], dispatched: [], delivered: [delivered.id], cancelled: [cancelled.id],
    };
    for (const [tab, ids] of Object.entries(tabs)) {
      const page = (await admin.gql(TOWER, { search, fulfillmentStatus: tab, take: 50 })).salesOrderControlTower;
      expect([tab, page.items.map((row: any) => row.id).sort()]).toEqual([tab, [...ids].sort()]);
      // Counts on the tabs: the same numbers, whichever tab is open.
      expect([tab, all.summary.statusCounts[tab]]).toEqual([tab, ids.length]);
    }
    expect(all.summary.statusCounts.all).toBe(6);
  });

  it('search finds an order by its quote number, by mobile typed with +91 and spaces, and by several words', async () => {
    const w = await h.world(admin, { stock: 10 });
    const quote = await w.createQuote([w.line({ qty: 1 })]);
    const fromQuote = await w.convertQuote(quote.id);
    const direct = await w.directOrder({ qty: 1 });
    const byQuote = (await admin.gql(TOWER, { search: quote.quoteNumber })).salesOrderControlTower;
    expect(byQuote.items.map((row: any) => row.id)).toContain(fromQuote.id);
    expect(byQuote.items.map((row: any) => row.id)).not.toContain(direct.id);

    const customer = await h.prisma.customer.findUnique({ where: { id: w.customer.id } });
    const digits = String(customer!.mobile).replace(/\D/g, '').slice(-10);
    const typed = `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
    const byMobile = (await admin.gql(TOWER, { search: typed })).salesOrderControlTower;
    expect(byMobile.items.map((row: any) => row.id).sort()).toEqual([fromQuote.id, direct.id].sort());

    // Two words: the customer's name and the product SKU, matched in different places.
    const words = `${w.customer.name.split(' ').slice(-1)[0]} ${w.product.sku}`;
    const byWords = (await admin.gql(TOWER, { search: words })).salesOrderControlTower;
    expect(byWords.items.map((row: any) => row.id).sort()).toEqual([fromQuote.id, direct.id].sort());
    expect((await admin.gql(TOWER, { search: `${w.product.sku} no-such-word-xyz` })).salesOrderControlTower.items).toEqual([]);
  });

  it('dates are India days: today, and a from-to range, include an order placed after midnight India time', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1 });
    // Placed at 00:30 India time today (19:00 UTC the day before).
    const today = indiaDayKey();
    const earlyIndia = new Date(Date.parse(`${today}T00:30:00.000Z`) - 330 * 60000);
    await h.prisma.salesOrder.update({ where: { id: order.id }, data: { createdAt: earlyIndia } });
    const search = w.customer.name;
    expect((await admin.gql(TOWER, { search, range: 'today' })).salesOrderControlTower.items.map((row: any) => row.id)).toEqual([order.id]);
    expect((await admin.gql(TOWER, { search, dateFrom: today, dateTo: today })).salesOrderControlTower.items.map((row: any) => row.id)).toEqual([order.id]);
    const yesterday = indiaDayKey(new Date(Date.now() - 86400000));
    expect((await admin.gql(TOWER, { search, dateFrom: yesterday, dateTo: yesterday })).salesOrderControlTower.items).toEqual([]);
  });

  it('payment and salesperson filters; saved views keep a user\'s filters and only owners share them', async () => {
    const w = await h.world(admin, { stock: 5 });
    const unpaid = await w.directOrder({ qty: 1, paymentMode: 'cash' });
    const search = w.customer.name;
    const order = await h.prisma.salesOrder.findUnique({ where: { id: unpaid.id } });
    expect(['pending_cash', 'awaiting_payment']).toContain(order!.paymentStatus);
    expect((await admin.gql(TOWER, { search, paymentStatus: 'unpaid' })).salesOrderControlTower.items.map((row: any) => row.id)).toEqual([unpaid.id]);
    expect((await admin.gql(TOWER, { search, paymentStatus: 'paid' })).salesOrderControlTower.items).toEqual([]);
    expect((await admin.gql(TOWER, { search, salesOwnerId: order!.ownerId })).salesOrderControlTower.items.map((row: any) => row.id)).toEqual([unpaid.id]);
    expect((await admin.gql(TOWER, { search, salesOwnerId: 'nobody' })).salesOrderControlTower.items).toEqual([]);

    const owners = (await admin.gql(`query { orderBookOwners }`)).orderBookOwners as any[];
    expect(owners.some((row) => row.id === order!.ownerId)).toBe(true);

    const save = (s: Session, input: any) => s.gqlRaw(`mutation($input: JSON!) { saveListView(input: $input) }`, { input });
    const name = `Cash due ${w.stamp}`;
    const saved = await save(admin, { page: 'orders', name, filters: { payment: 'cash', paid: 'unpaid', evil: { nested: true } }, isDefault: true });
    expect(saved.errors).toBeUndefined();
    expect(saved.data.saveListView).toMatchObject({ name, isDefault: true, mine: true, filters: { payment: 'cash', paid: 'unpaid' } });
    expect(saved.data.saveListView.filters.evil).toBeUndefined();
    // Same name again updates it, not a second copy; a second default takes over.
    await save(admin, { page: 'orders', name, filters: { payment: 'cash' }, isDefault: true });
    const second = await save(admin, { page: 'orders', name: `${name} b`, filters: { status: 'ready_to_pick' }, isDefault: true });
    const views = (await admin.gql(`query { listViews(page: "orders") }`)).listViews as any[];
    const mine = views.filter((view) => view.name.startsWith(name));
    expect(mine.length).toBe(2);
    expect(mine.filter((view) => view.isDefault).map((view) => view.id)).toEqual([second.data.saveListView.id]);
    expect(mine.find((view) => view.name === name).filters).toEqual({ payment: 'cash' });
    expect((await save(admin, { page: 'nowhere', name: 'x', filters: {} })).errors?.[0]?.message).toBe('Unknown list for a saved view');

    const sales = await h.as('sales');
    const refused = await save(sales, { page: 'orders', name: `Shared ${w.stamp}`, filters: {}, shared: true });
    expect(refused.errors?.[0]?.message).toBe('Only an owner or admin can share a view with everyone');
    // Another user cannot change or delete admin's view, and does not see it unless it is shared.
    expect((await sales.gql(`query { listViews(page: "orders") }`)).listViews.some((view: any) => view.name === name)).toBe(false);
    expect((await sales.gqlRaw(`mutation($id: ID!) { deleteListView(id: $id) }`, { id: second.data.saveListView.id })).errors?.[0]?.message).toBe('Only the person who saved this view can delete it');
    await save(admin, { id: second.data.saveListView.id, page: 'orders', name: `${name} b`, filters: { status: 'ready_to_pick' }, shared: true });
    expect((await sales.gql(`query { listViews(page: "orders") }`)).listViews.find((view: any) => view.id === second.data.saveListView.id)).toMatchObject({ shared: true, mine: false, isDefault: false });
    // Saved list views never show up as reporting presets.
    const presets = (await admin.gql(`query { reportPresets }`)).reportPresets as any[];
    expect(presets.some((row) => String(row.reportId).startsWith('list:'))).toBe(false);
    expect((await admin.gql(`mutation($id: ID!) { deleteListView(id: $id) }`, { id: second.data.saveListView.id })).deleteListView).toBe(true);
  });

  it('dispatch register: each line sits under exactly one state, cancelled lines only under Cancelled, and counts match', async () => {
    const w = await h.world(admin, { stock: 10 });
    const waitingProduct = await w.createProduct({ name: `Register waiting ${w.stamp}` });
    const waitingLine = (qty: number) => w.line({ qty, productId: waitingProduct.id, sku: waitingProduct.sku, name: waitingProduct.name });
    const ready = await w.directOrder({ qty: 2 });
    const mixed = await w.directOrder({ lines: [w.line({ qty: 1 }), waitingLine(2)] });
    const sentPart = await w.directOrder({ lines: [w.line({ qty: 1 }), waitingLine(1)] });
    await w.ship(sentPart.id);
    const delivered = await w.directOrder({ qty: 1 });
    const { challan } = await w.ship(delivered.id);
    await w.deliver(challan.id);
    const cancelled = await w.directOrder({ qty: 1 });
    await w.cancelOrder(cancelled.id);
    const REG = `query($search: String, $status: String) { reservedDispatchLines(search: $search, status: $status, take: 100) }`;
    const search = w.customer.name;
    const lines = await h.prisma.salesOrderLine.findMany({ where: { salesOrderId: { in: [ready.id, mixed.id, sentPart.id, delivered.id, cancelled.id] } } });
    const lineOf = (orderId: string, productId: string) => lines.find((line) => line.salesOrderId === orderId && line.productId === productId)!.id;
    const expected: Record<string, string> = {
      [lineOf(ready.id, w.product.id)]: 'ready_to_pick',
      [lineOf(mixed.id, w.product.id)]: 'ready_to_pick',
      [lineOf(mixed.id, waitingProduct.id)]: 'pending_inward',
      [lineOf(sentPart.id, w.product.id)]: 'dispatched',
      [lineOf(sentPart.id, waitingProduct.id)]: 'pending_inward',
      [lineOf(delivered.id, w.product.id)]: 'delivered',
      [lineOf(cancelled.id, w.product.id)]: 'cancelled',
    };
    const all = (await admin.gql(REG, { search, status: 'all' })).reservedDispatchLines;
    // Cancelled lines are not under All (they used to show "Reserve stock" and swell the Left chip).
    expect(all.items.map((row: any) => row.id).sort()).toEqual(Object.keys(expected).filter((id) => expected[id] !== 'cancelled').sort());
    for (const row of all.items) expect([row.id, row.status]).toEqual([row.id, expected[row.id]]);
    const states = ['ready_to_pick', 'partial_ready', 'pending_inward', 'needs_reservation', 'partial_dispatch', 'dispatched', 'delivered', 'cancelled'];
    for (const state of states) {
      const page = (await admin.gql(REG, { search, status: state })).reservedDispatchLines;
      const want = Object.keys(expected).filter((id) => expected[id] === state).sort();
      expect([state, page.items.map((row: any) => row.id).sort()]).toEqual([state, want]);
      for (const row of page.items) expect(row.status).toBe(state);
      expect([state, all.summary.statusCounts[state]]).toEqual([state, want.length]);
    }
    const open = (await admin.gql(REG, { search, status: 'open' })).reservedDispatchLines;
    expect(open.items.map((row: any) => row.id).sort()).toEqual(Object.keys(expected).filter((id) => ['ready_to_pick', 'pending_inward', 'partial_ready', 'partial_dispatch', 'needs_reservation'].includes(expected[id])).sort());
    // The register finds lines by quote number too.
    const quote = await w.createQuote([w.line({ qty: 1 })]);
    const fromQuote = await w.convertQuote(quote.id);
    const byQuote = (await admin.gql(REG, { search: quote.quoteNumber, status: 'all' })).reservedDispatchLines;
    expect(byQuote.items.map((row: any) => row.salesOrderId)).toEqual([fromQuote.id]);
  });

  it('dispatch register pages walk every line once', async () => {
    const w = await h.world(admin, { stock: 20 });
    for (let index = 0; index < 5; index += 1) await w.directOrder({ qty: 1 });
    const REG = `query($search: String, $cursor: String) { reservedDispatchLines(search: $search, status: "all", take: 2, cursor: $cursor) }`;
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: any = (await admin.gql(REG, { search: w.customer.name, cursor })).reservedDispatchLines;
      seen.push(...page.items.map((row: any) => row.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(5);
  });
});
