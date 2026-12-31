import { Harness, Session, World } from '../harness';

const UPDATE = `mutation($id: ID!, $input: UpdateQuoteInput!) { updateQuote(id: $id, input: $input) { id quoteNumber status } }`;
const PRICE = `mutation($id: ID!, $input: UpdateProductInput!) { updateProduct(id: $id, input: $input) { id } }`;

/** A quote is a snapshot: an item with a price keeps it for good, an item without one takes it when it is set. */
describe('prices on a quote that is already made', () => {
  let h: Harness; let admin: Session; let w: World;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); w = await h.world(admin, { stock: 0 }); });
  afterAll(async () => { await h.close(); });

  const unpriced = async (extra: Record<string, unknown> = {}) => {
    const product = await w.createProduct();
    await h.prisma.product.update({ where: { id: product.id }, data: { defaultMrpInclusive: null, defaultNrpInclusive: null, floorPriceInclusive: null, mrp: null, ...extra } });
    return product;
  };
  const setPrice = (id: string, mrp: number, nrp?: number) => admin.gql(PRICE, { id, input: { defaultMrpInclusive: mrp, ...(nrp ? { defaultNrpInclusive: nrp } : {}), mrpChangeReason: 'New price list' } });
  const typed = (product: any, o: Record<string, unknown> = {}) => ({ ...w.line({ qty: 2, productId: product.id, sku: product.sku, name: product.name }), mrp: undefined, lineKey: `product:${product.id}:k1`, ...o });
  const make = (lines: any[], extra: Record<string, unknown> = {}) => w.createQuoteOnLead(undefined as any, lines, { saveAsDraft: true, ...extra });
  const linesOf = async (id: string) => (await w.quoteRow(id))!.lines as any[];
  const pricesOf = (line: any) => ({ mrp: line.mrpInclusive, nrp: line.nrpInclusive, rate: line.specialRateInclusive, taxable: line.taxableValue, total: line.grossLineTotal });
  const save = async (id: string, lines: any[], extra: Record<string, unknown> = {}) => admin.gql(UPDATE, { id, input: { lines: JSON.stringify(lines), ...extra } });

  it('fills only the line without a price, and later price changes reach neither line', async () => {
    const [had, none] = [await w.createProduct(), await unpriced()];
    const quote = await make([typed(had, { nrpMode: 'PERCENT_OFF_MRP', nrpInput: 10 }), typed(none)]);
    expect(quote.status).toBe('incomplete_pricing');
    const [before] = await linesOf(quote.id);

    await setPrice(had.id, 5000, 4000);
    expect(pricesOf((await linesOf(quote.id))[0])).toEqual(pricesOf(before));
    expect((await w.quoteRow(quote.id))!.status).toBe('incomplete_pricing');

    await setPrice(none.id, 200, 150);
    const row = (await w.quoteRow(quote.id))!; const [first, second] = row.lines as any[];
    expect(pricesOf(first)).toEqual(pricesOf(before));
    expect(second).toMatchObject({ mrpInclusive: 200, nrpInclusive: 150, taxableValue: 300, grossLineTotal: 354, mrpConfirmedAt: null });
    // Complete, but still a draft: a person confirms it before it can go to the customer.
    expect(row).toMatchObject({ status: 'draft', pricingStatus: 'complete', quoteNumber: quote.quoteNumber, versionNumber: 1 });
    expect(Number(row.commercialTotal)).toBeCloseTo(before.grossLineTotal + 354, 2);
    expect((await w.quoteLines(quote.id)).map((line) => Number(line.mrpInclusive))).toEqual([before.mrpInclusive, 200]);
    expect(await h.prisma.auditEvent.count({ where: { entityId: quote.id, action: 'quote.price_filled' } })).toBe(1);
    expect(await h.prisma.notification.count({ where: { entityId: quote.id, title: 'Price added to your quote' } })).toBe(1);
    expect((await admin.gqlRaw(`mutation($id: ID!) { sendQuote(id: $id) { id } }`, { id: quote.id })).errors?.length).toBeGreaterThan(0);

    await setPrice(none.id, 999, 900);
    expect(pricesOf((await linesOf(quote.id))[1])).toEqual(pricesOf(second));
  });

  it('keeps the quoted prices when the quote is edited, confirmed or revised after a price change', async () => {
    const product = await w.createProduct();
    const quote = await make([typed(product, { nrpMode: 'PERCENT_OFF_MRP', nrpInput: 10 })], { saveAsDraft: false });
    const [before] = await linesOf(quote.id);
    await setPrice(product.id, 5000, 4000);

    // The screen cannot talk the server into another MRP either.
    await save(quote.id, [{ ...before, qty: 5, quantity: 5, mrpInclusive: 1 }]);
    const [edited] = await linesOf(quote.id);
    expect(edited).toMatchObject({ qty: 5, mrpInclusive: before.mrpInclusive, nrpInclusive: before.nrpInclusive });

    // The same item copied to another room keeps the quoted price; added fresh, it takes the price of today.
    await save(quote.id, [edited, { ...edited, area: 'Kitchen', lineKey: 'copy' }, { ...typed(product), area: 'Bath', lineKey: 'fresh', mrpInclusive: 5000, nrpMode: 'FIXED_NRP', nrpInput: 4000 }]);
    expect((await linesOf(quote.id)).map((line) => line.mrpInclusive)).toEqual([before.mrpInclusive, before.mrpInclusive, 5000]);

    const { leadId } = (await w.quoteRow(quote.id))!;
    const revision = await w.createQuoteOnLead(leadId, await linesOf(quote.id), { supersedesQuoteId: quote.id });
    expect((await linesOf(revision.id)).map((line) => line.mrpInclusive)).toEqual([before.mrpInclusive, before.mrpInclusive, 5000]);
  });

  it('a line moved to today’s price takes it from Product Master, as a new revision of a confirmed quote', async () => {
    const [one, two] = [await w.createProduct(), await w.createProduct()];
    const quote = await make([one, two].map((product) => typed(product, { nrpMode: 'PERCENT_OFF_MRP', nrpInput: 10 })), { saveAsDraft: false });
    const before = await linesOf(quote.id);
    await setPrice(one.id, 5000, 4000); await setPrice(two.id, 6000, 5000);
    await save(quote.id, [{ ...before[0], takeCurrentPrice: true, mrpInclusive: 1 }, before[1]]);
    const row = (await w.quoteRow(quote.id))!; const after = row.lines as any[];
    expect(after[0]).toMatchObject({ mrpInclusive: 5000, nrpInclusive: 4500 });
    expect(after[0].takeCurrentPrice).toBeUndefined();
    expect(pricesOf(after[1])).toEqual(pricesOf(before[1]));
    expect(row).toMatchObject({ versionNumber: 2, quoteNumber: `${quote.quoteNumber}a` });
    await setPrice(one.id, 7000, 6500); await save(quote.id, after);
    expect((await linesOf(quote.id))[0].mrpInclusive).toBe(5000);
  });

  it('a save from a screen opened before the price came is accepted and keeps the filled price', async () => {
    const none = await unpriced();
    const quote = await make([typed(none)]);
    const screen = await linesOf(quote.id);
    await setPrice(none.id, 200, 150);
    await save(quote.id, [{ ...screen[0], qty: 3, quantity: 3 }], { expectedUpdatedAt: quote.updatedAt, saveAsDraft: true });
    expect((await linesOf(quote.id))[0]).toMatchObject({ qty: 3, mrpInclusive: 200, nrpInclusive: 150 });
    // A person's save in between is still refused.
    const clash = await admin.gqlRaw(UPDATE, { id: quote.id, input: { lines: JSON.stringify(screen), expectedUpdatedAt: quote.updatedAt, saveAsDraft: true } });
    expect(JSON.stringify(clash.errors)).toContain('Someone else saved this quote');
  });

  it('leaves alone every quote that is not an open draft, a line that was free, and an item priced in another unit', async () => {
    const none = await unpriced();
    const [open, lost, cancelled] = [await make([typed(none)]), await make([typed(none)]), await make([typed(none)])];
    await h.prisma.quote.update({ where: { id: lost.id }, data: { status: 'lost' } });
    await h.prisma.quote.update({ where: { id: cancelled.id }, data: { status: 'cancelled' } });
    const free = await w.createProduct();
    const gift = await make([typed(free, { specialMode: 'PERCENT_OFF_NRP', specialInput: 100 }), typed(none)]);
    const [given] = await linesOf(gift.id);
    await setPrice(free.id, 9000, 8000);
    await setPrice(none.id, 200, 150);
    expect((await linesOf(open.id))[0].mrpInclusive).toBe(200);
    for (const id of [lost.id, cancelled.id]) expect((await linesOf(id))[0].mrpInclusive).toBe(0);
    expect(pricesOf((await linesOf(gift.id))[0])).toEqual(pricesOf(given));
    expect((await linesOf(gift.id))[1].mrpInclusive).toBe(200);
  });

  it('a box price is never put on pieces: the save is refused with what to do', async () => {
    const product = await w.createProduct();
    await h.prisma.product.update({ where: { id: product.id }, data: { priceRateBasis: 'BOX', priceUom: 'BOX', unit: 'BOX', purchaseUom: 'BOX', salesUom: 'BOX' } });
    const quote = await make([typed(product)]);
    await h.prisma.product.update({ where: { id: product.id }, data: { unit: 'SET', purchaseUom: 'SET', salesUom: 'SET' } });
    const refused = await admin.gqlRaw(UPDATE, { id: quote.id, input: { lines: JSON.stringify(await linesOf(quote.id)), saveAsDraft: true } });
    expect(JSON.stringify(refused.errors)).toContain('Remove the line and add the item again');
  });

  it('fills a tile by the sq ft asked for, and the background pass catches a price set another way', async () => {
    const tile = await unpriced({ category: 'Tiles', dimensions: '600x600 mm', unit: 'BOX', purchaseUom: 'BOX', salesUom: 'BOX', piecesPerPack: 4, coveragePerPack: 16, priceRateBasis: 'AREA', priceUom: 'SQFT' });
    const quote = await make([typed(tile, { category: 'Tiles', tileSize: '600x600 mm', tileCode: tile.sku, unit: 'BOX', rateBasis: 'AREA', mrpRateBasis: 'AREA', pricingUom: 'SQFT', requestedArea: 30 })], { quoteType: 'tile' });
    await h.prisma.product.update({ where: { id: tile.id }, data: { defaultMrpInclusive: 50 } });
    const { QuotesService } = await import('../../src/modules/quotes/quotes.service');
    const quotes = h.app.get(QuotesService, { strict: false });
    await quotes.fillMissingPrices();
    expect((await linesOf(quote.id))[0]).toMatchObject({ qty: 2, mrpInclusive: 50, taxableValue: 1600 });
    expect(await quotes.fillMissingPrices([tile.id])).toBe(0); // nothing left to do
  });
});
