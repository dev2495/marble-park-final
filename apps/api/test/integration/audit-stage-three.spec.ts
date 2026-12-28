import { Harness, Session, stamp } from '../harness';

const SEARCH = `query($q: String!, $t: String) { globalSearch(query: $q, quoteType: $t) { products } }`;
const MAKE_PO = `mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`;

/** Findings of the December 2026 audit, stage 3: easier daily screens. */
describe('audit stage three', () => {
  let h: Harness; let admin: Session;
  const key = `S3${stamp()}`.replace(/[^A-Za-z0-9]/g, '');
  const product = (tail: string, extra: Record<string, any>) => h.prisma.product.create({ data: { id: `${key}-${tail}`, sku: `${key}-${tail}`, internalCode: `${key}-${tail}`, name: `${key} ${tail}`, category: 'Faucets', brand: 'Harness', finish: '', dimensions: '', unit: 'PC', status: 'active', description: '', tags: [], media: {}, taxClass: 'GST_18', sourceRefs: {}, updatedAt: new Date(), ...extra } as any });
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  it('searches only items of the quote type, so 20 of the other kind cannot hide them', async () => {
    for (let i = 0; i < 25; i += 1) await product(`A${String(i).padStart(2, '0')}`, {});
    await product('Z-TILE', { category: 'Tiles', unit: 'BOX', purchaseUom: 'BOX', piecesPerPack: 4, coveragePerPack: 16 });
    await product('Z-GLUE', { category: 'Chemicals', unit: 'BAG', baseUom: 'BAG' });
    await product('Z-STONE', { category: 'Granite', unit: 'SQFT', baseUom: 'SQFT100' });
    const find = async (t?: string) => ((await admin.gql(SEARCH, { q: key, t })).globalSearch.products as any[]).map((row) => row.sku.replace(`${key}-`, ''));
    expect((await find()).some((sku) => sku.startsWith('Z'))).toBe(false); // the first 20 are all fittings
    expect((await find('tile')).sort()).toEqual(['Z-GLUE', 'Z-STONE', 'Z-TILE']);
    const fittings = await find('cp_sanitary');
    expect(fittings).toHaveLength(20);
    expect(fittings.every((sku) => sku.startsWith('A'))).toBe(true);
  });

  it('reads named batches only, for a scanned label or a saved count', async () => {
    const one = await h.world(admin, { stock: 5 }); const two = await h.world(admin, { stock: 7 });
    const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: one.product.id } });
    await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: two.product.id } });
    const read = async (lotIds: string[]) => (await admin.gql(`query($ids: [String!]) { inventoryLots(lotIds: $ids) }`, { ids: lotIds })).inventoryLots.map((row: any) => row.id);
    expect(await read([lot.id])).toEqual([lot.id]);
    expect(await read([])).toEqual([]);
  });

  describe('a supplier rate by carton, sq ft or sq m', () => {
    const order = async (productId: string, rateUom: string, enteredUnitCost: number) => {
      const made = await admin.gqlRaw(MAKE_PO, { input: { vendorName: 'Harness supplier', lines: JSON.stringify([{ productId, boxes: 10, enteredUnitCost, rateUom }]) } });
      if (made.errors) throw new Error(made.errors[0].message);
      return h.prisma.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: (made.data as any).createPurchaseOrder.id } });
    };

    it('works out the cost of one piece from what a box covers', async () => {
      // 4 pieces cover 16 sq ft, so one piece is 4 sq ft.
      const tile = await product('RATE', { category: 'Tiles', unit: 'BOX', baseUom: 'PC', purchaseUom: 'BOX', piecesPerPack: 4, coveragePerPack: 16 });
      const byFoot: any = await order(tile.id, 'SQFT', 50);
      expect(byFoot.orderedQuantity).toBe(40);
      expect(Number(byFoot.unitCost)).toBeCloseTo(200, 4); // 40 pieces, 160 sq ft, Rs 8,000
      expect(byFoot).toMatchObject({ rateUom: 'SQFT' });
      expect(Number(byFoot.enteredUnitCost)).toBe(50);
      expect(Number((await order(tile.id, 'SQM', 538.19552)).unitCost)).toBeCloseTo(200, 3); // the same price per sq m
      expect(Number((await order(tile.id, 'CARTON', 800)).unitCost)).toBeCloseTo(200, 4);
      expect(Number((await order(tile.id, 'BOX', 800)).unitCost)).toBeCloseTo(200, 4);
    });

    it('refuses a rate by area when the box coverage is not known', async () => {
      const bare = await product('BARE', { category: 'Tiles', unit: 'BOX', baseUom: 'PC', purchaseUom: 'BOX', piecesPerPack: 4, coveragePerPack: 0 });
      await expect(order(bare.id, 'SQFT', 50)).rejects.toThrow(/one box covers in Tile Master/);
    });
  });
});
