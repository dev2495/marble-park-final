/** A photo added or changed in Product Master reaches quotes, their share links and sales orders already made, without an edit. */
import { Harness, Session, World } from '../harness';

describe('quote and order pictures follow the item', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const url = (name: string) => `/catalogue-images/manual/${name}.webp`;
  const photo = (w: World, name: string | null) => h.prisma.product.update({ where: { id: w.product.id }, data: { media: name ? { primaryUrl: url(name), gallery: [{ url: url(name) }] } : {} } });
  const onQuote = async (id: string) => (await admin.gql(`query($id: ID!) { quote(id: $id) { lines } }`, { id })).quote.lines[0];
  const onOrder = async (id: string) => (await admin.gql(`query($id: ID!) { salesOrder(id: $id) }`, { id })).salesOrder.lines[0];
  const saved = async (id: string) => JSON.stringify((await h.prisma.quote.findUniqueOrThrow({ where: { id } })).lines);

  it('added later, then replaced: the quote, the share link and the order show the photo of today, and nothing is rewritten', async () => {
    const w = await h.world(admin, { stock: 5 });
    await photo(w, null);
    const quote = await w.createQuote([w.line({ qty: 1 })]);
    const order = await w.directOrder({ qty: 1 });
    const { token } = (await admin.gql(`mutation($id: ID!) { createQuoteShare(quoteId: $id) }`, { id: quote.id })).createQuoteShare;
    const shared = async () => (await h.publicGql(`query($t: String!) { publicQuoteShareDocument(token: $t) }`, { t: token })).data.publicQuoteShareDocument.quote.lines[0];
    const before = await saved(quote.id); const first = await onQuote(quote.id);
    expect(first.quoteImage || '').toBe('');
    for (const name of ['first', 'second']) {
      await photo(w, name);
      for (const line of [await onQuote(quote.id), await shared(), await onOrder(order.id)]) expect(line).toMatchObject({ quoteImage: url(name), media: { primaryUrl: url(name) } });
    }
    const { media, quoteImage, customImageUrl, ...rest } = await onQuote(quote.id);
    const { media: _m, quoteImage: _q, customImageUrl: _c, ...was } = first;
    expect(rest).toEqual(was);
    expect(await saved(quote.id)).toBe(before);
    // The photo is taken off the item: what was saved with the quote is what it shows.
    await photo(w, null);
    expect((await onQuote(quote.id)).quoteImage || '').toBe('');
  });

  it('saved with a photo that is replaced later: the new one shows; a photo taken away leaves the old one', async () => {
    const w = await h.world(admin, { stock: 5 });
    const old = url('old');
    await photo(w, 'old');
    const quote = await w.createQuote([w.line({ qty: 1 })]);
    expect((await onQuote(quote.id)).quoteImage).toBe(old);
    await photo(w, 'new');
    expect((await onQuote(quote.id)).quoteImage).toBe(url('new'));
    await photo(w, null);
    expect((await onQuote(quote.id)).quoteImage).toBe(old);
  });

  it('a picture chosen for one line of a quote stays when the item gets another photo', async () => {
    const w = await h.world(admin, { stock: 5 });
    await photo(w, 'plain');
    const quote = await w.createQuote([{ ...w.line({ qty: 1 }), quoteImage: url('chosen') } as any]);
    await photo(w, 'other');
    expect((await onQuote(quote.id)).quoteImage).toBe(url('chosen'));
  });
});
