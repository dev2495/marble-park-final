/** What the customer and the architect read on paper: no finish on a quote, brands on every quote, only picture and code in the bundle. */
const SCRIPT = '../../../web/scripts/render-quote-pdf.cjs';
const load = (bundle: boolean) => {
  let mod: any;
  if (bundle) process.env.PDF_ARCHITECT_BUNDLE = '1'; else delete process.env.PDF_ARCHITECT_BUNDLE;
  jest.isolateModules(() => { mod = require(SCRIPT); });
  delete process.env.PDF_ARCHITECT_BUNDLE;
  return mod;
};
/** Every word and picture of the document, with its parts drawn. */
function read(node: any, out = { text: [] as string[], pictures: [] as string[] }) {
  if (node == null || typeof node === 'boolean') return out;
  if (Array.isArray(node)) { node.forEach((child) => read(child, out)); return out; }
  if (typeof node !== 'object') { out.text.push(String(node).replace(/\u200A/g, '')); return out; }
  if (typeof node.type === 'function') return read(node.type(node.props), out);
  if (node.props?.src) out.pictures.push(String(node.props.src));
  return read(node.props?.children, out);
}
const PHOTO = 'data:image/png;base64,AAAA';
const tile = { sku: 'T-0589-CARVING', internalCode: 'T-0589-CARVING', name: 'Onyx Sky · 1200 x 600 mm · CARVING', finish: 'CARVING', brand: 'Minaxi', category: 'Tiles', dimensions: '1200 x 600 mm', tileSize: '1200 x 600 mm', area: 'Kitchen', qty: 2, quantity: 2, unit: 'BOX', inventoryUom: 'BOX', pricingUom: 'SQFT', piecesPerPack: 2, coveragePerPack: 15.5, rateBasis: 'AREA', pricingVersion: 'unified_retail_v1', mrpInclusive: 72, nrpMode: 'FIXED_NRP', nrpInput: 70, taxRate: 18, _pdfImage: PHOTO };
const tap = { sku: 'ALD-BCH-287S', internalCode: 'ALD-BCH-287S', name: 'Angle valve', finish: 'BLACK CHROME', brand: 'JAQUAR', category: 'Faucets', area: 'Kitchen', qty: 1, quantity: 1, unit: 'PC', inventoryUom: 'PC', pricingUom: 'PC', rateBasis: 'PIECE', pricingVersion: 'unified_retail_v1', mrpInclusive: 900, nrpMode: 'FIXED_NRP', nrpInput: 900, taxRate: 18, _pdfImage: PHOTO };
const doc = (lines: any[], quote: any = {}) => ({ quote: { id: 'q', quoteNumber: 'QT/2026/0001', createdAt: '2026-12-26', customer: { name: 'A customer' }, owner: { name: 'Seller' }, lines, quoteMeta: {}, ...quote }, settings: { companyName: 'Marble Park' }, brands: [{ id: 'b', name: 'JAQUAR', code: 'JQR', status: 'active', metadata: { logoUrl: PHOTO } }] });
const words = (mod: any, payload: any) => { const got = read(mod.buildDocument(payload, 'http://localhost/')); return { all: got.text.join(' | '), ...got }; };

describe('what a quote PDF says', () => {
  const quote = load(false); const bundle = load(true);

  it('leaves the finish off the end of a name, and nothing else', () => {
    const said = (name: string, finish: string) => quote.customerName({ name, finish, sku: 'CODE' });
    expect(said('Onyx Sky · 1200 x 600 mm · CARVING', 'CARVING')).toBe('Onyx Sky · 1200 x 600 mm');
    expect(said('Vibe Taupe · 1200 x 600 mm (3 PC) · matt punch', 'MATT  PUNCH')).toBe('Vibe Taupe · 1200 x 600 mm (3 PC)');
    expect(said('Round Shape Hand Shower - Black Chrome', 'BLACK CHROME')).toBe('Round Shape Hand Shower');
    expect(said('Slim UF Seat Cover (White)', 'WHITE')).toBe('Slim UF Seat Cover');
    expect(said('AMAZON BASIN MATT BLACK', 'Black')).toBe('AMAZON BASIN MATT BLACK');
    expect(said('QUARTZ WALTS 780 31x20', 'quartz')).toBe('QUARTZ WALTS 780 31x20');
    expect(said('Matt', 'Matt')).toBe('Matt');
    // Older tile lines hold no finish of their own; the size tells where the name ends.
    expect(quote.customerName({ name: 'Onyx Sky · 1200 x 600 mm · CARVING', dimensions: '1200 x 600 mm' })).toBe('Onyx Sky · 1200 x 600 mm');
    expect(quote.customerName({ name: 'Onyx Sky · 1200X600 mm · GLOSSY', tileSize: '1200 x 600 mm' })).toBe('Onyx Sky · 1200X600 mm');
    expect(quote.customerName({ name: 'Vibe Taupe · 1200 x 600 mm (3 PC) · MATT PUNCH', dimensions: '1200 x 600 mm' })).toBe('Vibe Taupe · 1200 x 600 mm (3 PC)');
    expect(said('Cosmopolitan Flush Plate, Chrome', 'Chrome')).toBe('Cosmopolitan Flush Plate');
    expect(quote.customerName({ name: 'Granite · Black Pearl', dimensions: '' })).toBe('Granite · Black Pearl');
    expect(said('', 'Chrome')).toBe('CODE');
    expect(said('Shower (4+1)', '4+1')).toBe('Shower');
  });

  it('a priced quote prints name, size, code, price and brands, but no finish', () => {
    for (const [line, quoteType] of [[tile, 'tile'], [{ ...tile, finish: undefined }, 'tile'], [tap, 'cp_sanitary']] as [any, string][]) {
      const got = words(quote, doc([line], { quoteType }));
      expect(got.all).toContain(line.sku === tile.sku ? 'Onyx Sky · 1200 x 600 mm' : 'Angle valve');
      expect(got.all).toContain(line.sku);
      expect(got.all).toContain('Brands we serve');
      expect(got.all).not.toMatch(/finish/i);
      expect(got.all.replaceAll(line.sku, '')).not.toMatch(/carving|black chrome/i);
    }
  });

  it('a quote without prices, short or long, has the brands but no finish', () => {
    for (const count of [1, 6]) {
      const got = words(quote, doc(Array.from({ length: count }, () => tap), { displayMode: 'selection', quoteType: 'cp_sanitary' }));
      expect(got.all).toContain('ALD-BCH-287S');
      expect(got.all).toContain('Brands we serve');
      expect(got.all).toContain('JQR');
      expect(got.all).not.toMatch(/finish|black chrome/i);
    }
  });

  it('the architect bundle is each picture with its code, by room, and nothing about the item besides', () => {
    const got = words(bundle, doc([tile, tap, { ...tap, sku: 'S-1', internalCode: '', cuts: [{ length: 10, width: 5, pieces: 2 }] }], { architectName: 'An architect', projectName: 'House' }));
    expect(got.pictures.filter((src) => src === PHOTO)).toHaveLength(3);
    for (const code of ['T-0589-CARVING', 'ALD-BCH-287S', 'S-1', 'Kitchen', 'Selection for An architect']) expect(got.all).toContain(code);
    expect(got.all.replaceAll('T-0589-CARVING', '')).not.toMatch(/onyx|angle valve|1200|carving|chrome|jaquar|jqr|minaxi|brand|finish|sqft|box| pc|prepared by|₹/i);
  });
});
