import { linesWithPhotosOfToday, withPhotoOfToday } from '../../src/modules/common/line-photos';

const at = (name: string) => `/catalogue-images/manual/${name}.webp`;
const item = (name: string) => ({ id: 'p', media: { primaryUrl: at(name), gallery: [at(name)] } });

describe('the picture on a quote or order line', () => {
  it('is the photo of today when the line only had a copy, however its address was written', () => {
    for (const saved of ['', at('old'), `https://shop.example${at('old')}`]) {
      expect(withPhotoOfToday({ qty: 3, media: { primaryUrl: at('old') }, quoteImage: saved }, item('new'))).toMatchObject({ qty: 3, quoteImage: at('new'), customImageUrl: at('new') });
    }
  });
  it('stays when it was chosen for the line, or when the item has no photo now', () => {
    const chosen = { media: { primaryUrl: at('old') }, quoteImage: at('chosen') };
    expect(withPhotoOfToday(chosen, item('new'))).toBe(chosen);
    const old = { media: { primaryUrl: at('old') }, quoteImage: at('old') };
    expect(withPhotoOfToday(old, { media: {} })).toBe(old);
    expect(withPhotoOfToday(old, undefined)).toBe(old);
  });
  it('asks for each item once and leaves lines without an item, and odd values, alone', async () => {
    const asked: any[] = [];
    const prisma = { product: { findMany: async (query: any) => { asked.push(query.where.id.in); return [item('new')]; } } };
    const lines = [{ productId: 'p' }, { name: 'Loose item' }, { productId: 'p' }, { productId: 'gone' }];
    const got = await linesWithPhotosOfToday(prisma, lines);
    expect(asked).toEqual([['p', 'gone']]);
    expect(got.map((line: any) => line.quoteImage)).toEqual([at('new'), undefined, at('new'), undefined]);
    expect((await linesWithPhotosOfToday(prisma, JSON.stringify([{ productId: 'p' }])))[0].quoteImage).toBe(at('new'));
    for (const odd of [null, undefined, 'not json', {}, []]) expect(await linesWithPhotosOfToday(prisma, odd)).toEqual(odd);
  });
});
