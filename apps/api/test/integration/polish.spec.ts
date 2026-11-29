import { Harness, Session } from '../harness';
import { createBoxedTile, tileLine } from '../stock-helpers';

/** Polish release: dispatch register readings and order filter, quote register search by billing names. */
describe('polish: dispatch queue by order, per-unit chips, quote search by billing names', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  it('dispatchQueue can be asked for one order only', async () => {
    const w = await h.world(admin, { stock: 10 });
    const first = await w.directOrder({ qty: 2 });
    const second = await w.directOrder({ qty: 1 });
    const all = (await admin.gql(`query { dispatchQueue }`)).dispatchQueue as any[];
    expect(all.some((job) => job.salesOrderId === first.id)).toBe(true);
    expect(all.some((job) => job.salesOrderId === second.id)).toBe(true);
    const only = (await admin.gql(`query($id: ID) { dispatchQueue(salesOrderId: $id) }`, { id: first.id })).dispatchQueue as any[];
    expect(only.length).toBeGreaterThan(0);
    expect(only.every((job) => job.salesOrderId === first.id)).toBe(true);
    const none = (await admin.gql(`query($id: ID) { dispatchQueue(salesOrderId: $id) }`, { id: 'NO-SUCH-ORDER' })).dispatchQueue as any[];
    expect(none).toEqual([]);
  });

  it('the register chips read boxes and pieces on their own, never added together', async () => {
    const w = await h.world(admin, { stock: 10 });
    const tile = await createBoxedTile(w, 9, 55);
    await w.receiveGoods({ qty: 400, productId: tile.id, unitCost: 30 });
    const order = await w.directOrder({ lines: [w.line({ qty: 2 }), tileLine(w, tile, 3, 55) as any] });
    const register = (await admin.gql(`query($s: String) { reservedDispatchLines(search: $s, take: 20) }`, { s: order.id })).reservedDispatchLines;
    expect(register.items.length).toBe(2);
    const text = register.summary.unitText;
    expect(text.leftToDispatch).toContain('3 Box');
    expect(text.leftToDispatch).toContain('2 pc');
    expect(text.readyToPick).toContain('3 Box');
    expect(text.readyToPick).toContain('2 pc');
    expect(text.pendingInward).toBe('0');
  });

  it('the quote register finds a quote by its customer\'s billing name, GSTIN, and its own bill-to name', async () => {
    const w = await h.world(admin, { stock: 5 });
    const tag = w.stamp.replace(/[^A-Za-z0-9]/g, '').slice(-6).toUpperCase();
    const gstin = '27ABCDE1234F1Z5';
    const saved = (await admin.gqlRaw(`mutation($input: CustomerBillingProfileInput!) { saveCustomerBillingProfile(input: $input) }`, {
      input: { customerId: w.customer.id, name: `Zephyr${tag} Traders`, gstin, address: 'Office 4', city: 'Mumbai' },
    })).data.saveCustomerBillingProfile;
    const plain = await w.createQuote([w.line({ qty: 1 })]);
    const own = (await admin.gql(`mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id } }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, title: `Own bill-to ${tag}`, lines: JSON.stringify([w.line({ qty: 1 })]), billTo: JSON.stringify({ name: `Quillon${tag} Interiors`, address: 'Somewhere', city: 'Surat' }) },
    })).createQuote;
    const search = async (term: string) => ((await admin.gql(`query($s: String) { quotePage(search: $s, take: 50) }`, { s: term })).quotePage.rows as any[]).map((row) => row.id);

    // The customer's billing name finds every quote of that customer; case does not matter.
    const byProfile = await search(`zephyr${tag.toLowerCase()}`);
    expect(byProfile).toEqual(expect.arrayContaining([plain.id, own.id]));
    expect(await search(gstin.toLowerCase())).toEqual(expect.arrayContaining([plain.id, own.id]));
    // The quote's own bill-to name finds only that quote.
    const byOwn = await search(`quillon${tag}`);
    expect(byOwn).toEqual([own.id]);
    // An archived billing name stops matching.
    await admin.gql(`mutation($id: ID!) { archiveCustomerBillingProfile(id: $id) }`, { id: saved.id });
    expect(await search(`zephyr${tag}`)).toEqual([]);
    expect(await search(`quillon${tag}`)).toEqual([own.id]);
  });
});
