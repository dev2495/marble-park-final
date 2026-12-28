import { findProducts, productWords, productWordsWhere } from '../../src/modules/common/product-search';

describe('how a product search box is read', () => {
  it('keeps the words that say something, once each', () => {
    expect(productWords('  Onyx   sky CARVING onyx ')).toEqual(['Onyx', 'sky', 'CARVING']);
    expect(productWords('Onyx Sky · 1200 x 600 mm - Matt')).toEqual(['Onyx', 'Sky', '1200x600', 'Matt']);
    expect(productWords('(carving), onyx.')).toEqual(['carving', 'onyx']);
    expect(productWords(null)).toEqual([]);
  });
  it('reads a size as one word however it is spaced, but not inside a code', () => {
    for (const typed of ['600x600', '600 x 600', '600 X 600 mm', '600×600mm', '(600x600)']) expect(productWords(`onyx ${typed} matt`)).toEqual(['onyx', '600x600', 'matt']);
    expect(productWords('T-0589-1200X600-2PC')).toEqual(['T-0589-1200X600-2PC']);
    expect(productWords('Seat 370x525x350 mm')).toEqual(['Seat', '370x525x350', 'mm']);
  });
  it('never leaves a typed word out: up to twelve count, and more than that is only a phrase', () => {
    const long = 'one two three four five six seven eight nine ten eleven chrome';
    expect(productWordsWhere(long).AND).toHaveLength(12);
    expect(productWordsWhere(`${long} gold`)).toBeNull();
  });
  it('adds nothing for one plain word, which the phrase already covers', () => {
    expect(productWordsWhere('onyx')).toBeNull();
    expect(productWordsWhere(' · ')).toBeNull();
    expect(productWordsWhere('onyx sky').AND).toHaveLength(2);
    expect(productWordsWhere('600x1200').AND).toHaveLength(1);
  });

  // A small list standing in for the table: the phrase finds a, b, c; the words also find d, e.
  const rows = (where: any) => (where.AND.length === 2 ? ['a', 'b', 'c'] : ['d', 'e']);
  const page = (skip: number, take: number, query = 'two words') => findProducts(async (p) => rows(p.where).slice(p.skip, p.skip + p.take), async (where) => rows(where).length, { base: {}, phrase: [{ name: 'x' }], query, skip, take });
  it('puts the phrase first and never repeats or skips a row from page to page', async () => {
    for (const size of [1, 2, 3, 4, 5, 9]) {
      const seen: string[] = [];
      for (let skip = 0; skip < 5; skip += size) seen.push(...await page(skip, size));
      expect(seen).toEqual(['a', 'b', 'c', 'd', 'e']);
    }
    expect(await page(5, 5)).toEqual([]);
    expect(await page(0, 9, 'one')).toEqual(['a', 'b', 'c']);
  });
});
