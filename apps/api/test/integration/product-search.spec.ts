/** Staff find a product by typing its words in any order, on every screen where one is picked; the exact phrase still comes first. */
import { Harness, Session, stamp, World } from '../harness';

describe('product search in any order', () => {
  let h: Harness; let admin: Session; let w: World; const key = `ZQ${stamp()}`.replace(/[^A-Za-z0-9]/g, '');
  const code = (tail: string) => `${key}-${tail}`;
  const tile = (tail: string, extra: Record<string, any>) => h.prisma.product.create({ data: { id: code(tail), sku: code(tail), internalCode: code(tail), category: 'Tiles', brand: `Brand${key}`, unit: 'BOX', status: 'active', tags: [], media: {}, sourceRefs: {}, taxClass: '', description: '', updatedAt: new Date(), dimensions: '1200 x 600 mm', ...extra } as any });
  beforeAll(async () => {
    h = await Harness.boot(); admin = await h.as('admin'); w = await h.world(admin, { stock: 5 });
    for (const finish of ['CARVING', 'GLOSSY', 'MARBLE SURFACE']) await tile(finish.replace(' ', '-'), { name: `${key}onyx Sky · 1200 x 600 mm · ${finish}`, finish });
    await tile('PHRASE', { name: `${key}onyx carving border`, finish: 'Matt', dimensions: '600 x 600 mm' });
    await tile('NOCODE', { name: `${key}onyx plain`, internalCode: null, finish: 'CARVING', dimensions: '800 x 800 mm' });
    await tile('NONAME', { name: '', finish: 'BLACK CHROME', category: 'Faucets', dimensions: '' });
    await tile('OLD', { name: `${key}onyx Sky · 1200 x 600 mm · CARVING`, finish: 'CARVING', status: 'inactive' });
  });
  afterAll(async () => { await h.close(); });

  const picker = async (q: string) => ((await admin.gql(`query($q: String!) { globalSearch(query: $q) { products } }`, { q })).globalSearch.products as any[]).filter((row) => row.status === 'active').map((row) => row.sku.replace(`${key}-`, ''));
  const list = async (search: string, take = 50, skip = 0) => ((await admin.gql(`query($search: String, $take: Int, $skip: Int) { products(search: $search, take: $take, skip: $skip) { sku } }`, { search, take, skip })).products as any[]).map((row) => row.sku.replace(`${key}-`, ''));
  const counter = async (text: string) => (await admin.gql(`query($text: String!) { counterItems(text: $text) }`, { text })).counterItems;
  const sheet = async (search: string) => (await admin.gql(`query($filter: CountSheetFilterInput) { countSheetCandidates(filter: $filter, take: 50) }`, { filter: { search } })).countSheetCandidates;

  it('design and finish find one tile, whichever is typed first', async () => {
    for (const q of [`${key}onyx sky carving`, `carving sky ${key}onyx`, `  CARVING   ${key.toLowerCase()}onyx  sky `]) {
      expect(await picker(q)).toEqual(['CARVING']);
      expect(await list(q)).toEqual(['CARVING']);
      expect((await sheet(q))).toMatchObject({ total: 1, rows: [{ sku: code('CARVING') }] });
      expect((await counter(q)).items.map((row: any) => row.sku)).toEqual([code('CARVING')]);
    }
    expect(await picker(`${key}onyx marble surface`)).toEqual(['MARBLE-SURFACE']);
    expect(await picker(`${key}onyx sky satin`)).toEqual([]);
  });

  it('the size, the brand and part of the code count as words, and 600x1200 is the same tile as 1200 x 600', async () => {
    expect(await picker(`glossy 600x1200 brand${key}`)).toEqual(['GLOSSY']);
    expect(await picker(`glossy 1200 x 600 ${key}`)).toEqual(['GLOSSY']);
    expect(await picker(`chrome ${key}`)).toEqual(['NONAME']);
  });

  it('a size finds that size only: 600x600 is not a 1200 x 600 tile, and 60x60 is not 600 x 600', async () => {
    for (const size of ['600x600', '600 x 600', '600X600 mm']) {
      expect(await picker(`${key}onyx ${size}`)).toEqual(['PHRASE']);
      expect(await list(`${size} ${key}onyx`)).toEqual(['PHRASE']);
      expect((await sheet(`${size} ${key}onyx`)).total).toBe(1);
    }
    expect(await picker(`${key}onyx 60x60`)).toEqual([]);
    expect(await picker(`${key}onyx 120x60`)).toEqual([]);
    expect((await picker(`${key}onyx 1200x600`)).sort()).toEqual(['CARVING', 'GLOSSY', 'MARBLE-SURFACE']);
  });

  it('a space left at the end changes nothing', async () => {
    expect(await list(`brand${key} `)).toEqual(await list(`brand${key}`));
    expect(await list(`brand${key} `)).toHaveLength(6);
  });

  it('what was typed as one phrase comes first, then the rest, and an item without a showroom code is not lost', async () => {
    const q = `${key}onyx carving`;
    expect((await picker(q))[0]).toBe('PHRASE');
    expect((await picker(q)).sort()).toEqual(['CARVING', 'NOCODE', 'PHRASE']);
    const paged = [...await list(q, 1, 0), ...await list(q, 1, 1), ...await list(q, 1, 2), ...await list(q, 1, 3)];
    expect(paged[0]).toBe('PHRASE');
    expect([...paged].sort()).toEqual(['CARVING', 'NOCODE', 'PHRASE']);
  });

  it('at the counter, loose words only suggest an item; a code, or its name as written, still goes on the sale', async () => {
    expect(await counter(`carving sky ${key}onyx`)).toMatchObject({ exact: null, loose: true, items: [{ sku: code('CARVING') }] });
    expect(await counter(`${key}onyx carving border`)).toMatchObject({ exact: null, loose: false, items: [{ sku: code('PHRASE') }] });
    expect((await counter(code('GLOSSY'))).exact.sku).toBe(code('GLOSSY'));
  });

  it('received lots and display pieces are found the same way', async () => {
    const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: w.product.id } });
    await h.prisma.product.update({ where: { id: w.product.id }, data: { name: `${key}slate Rock`, finish: 'Lappato' } });
    const lots = (await admin.gql(`query($s: String) { inventoryLots(search: $s) }`, { s: `lappato ${key}slate` })).inventoryLots as any[];
    expect(lots.map((row) => row.id)).toContain(lot.id);
    expect(new Set(lots.map((row) => row.productId))).toEqual(new Set([w.product.id]));
    const at = await h.prisma.inventoryLotBalance.findFirstOrThrow({ where: { lotId: lot.id } });
    const file = (await admin.gql(`query($l: String!, $s: String) { stockCountWorkbook(locationId: $l, search: $s) }`, { l: at.locationId, s: `lappato ${key}slate` })).stockCountWorkbook;
    expect(file.productCount).toBe(lots.length);
    const piece = await h.prisma.displaySample.create({ data: { id: code('PIECE'), sampleNumber: code('PIECE'), internalCode: code('PIECE'), productId: w.product.id, updatedAt: new Date() } });
    const displays = (await admin.gql(`query($s: String) { displaySamplesPage(search: $s) }`, { s: `lappato ${key}slate` })).displaySamplesPage;
    expect(displays).toMatchObject({ total: 1, items: [{ id: piece.id }] });
  });
});
