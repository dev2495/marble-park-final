import { itemWeight, weighItems, weightText } from '@marble-park/pricing-contract/item-weight';

/** One rule for the weight of goods, read by the API, the screens and the trip sheet. */
describe('weight of goods', () => {
  const tile = { category: 'Tiles', unit: 'BOX', baseUom: 'PC', piecesPerPack: 4, tileSizeMaster: { areaPerPieceSqM: 0.36, thicknessMm: 10 } };
  const stone = { category: 'Granite', unit: 'SQFT', baseUom: 'SQFT100', piecesPerPack: 100, stoneType: 'granite', thicknessMm: 20 };

  it('uses the written weight of one selling unit, whatever the stock unit', () => {
    expect(itemWeight({ ...tile, weightKg: 28.5 }, 6)).toEqual({ kg: 42.75, about: false }); // 6 pieces are 1.5 boxes
    expect(itemWeight({ unit: 'PC', baseUom: 'PC', category: 'Faucets', weightKg: '1.250' }, 3)).toEqual({ kg: 3.75, about: false });
    expect(itemWeight({ ...stone, weightKg: 5 }, 21050)).toEqual({ kg: 1052.5, about: false }); // 210.50 sq ft
  });

  it('estimates tiles from size and thickness, 9 mm when no thickness is written', () => {
    expect(itemWeight(tile, 10)).toEqual({ kg: 82.8, about: true }); // 10 x 0.36 x 10 x 2.3
    expect(itemWeight({ ...tile, tileSizeMaster: { widthMm: 600, heightMm: 600 } }, 10)).toEqual({ kg: 74.52, about: true });
    expect(itemWeight({ ...tile, tileSizeMaster: null, dimensions: '600x1200 mm' }, 1)).toEqual({ kg: 14.904, about: true });
    expect(itemWeight({ ...tile, tileSizeMaster: null, dimensions: '', coveragePerPack: 15.5 }, 4)).toEqual({ kg: 29.808, about: true });
    expect(itemWeight({ ...tile, baseUom: 'BOX' }, 2)).toEqual({ kg: 66.24, about: true }); // stocked by the box
  });

  it('estimates stone from its area and thickness, 18 mm when none is written', () => {
    expect(itemWeight(stone, 10000)).toEqual({ kg: 501.676, about: true }); // 100 sq ft x 0.09290304 x 20 x 2.7
    expect(itemWeight({ ...stone, thicknessMm: null }, 10000)).toEqual({ kg: 451.509, about: true });
  });

  it('never guesses anything else: it is listed as not counted, not weighed as zero', () => {
    expect(itemWeight({ category: 'Faucets', unit: 'PC', baseUom: 'PC' }, 5)).toEqual({ kg: null, about: false });
    expect(itemWeight({ ...tile, tileSizeMaster: null, dimensions: '60x60' }, 5)).toEqual({ kg: null, about: false }); // cm or inches: not known
    expect(itemWeight(null, 5)).toEqual({ kg: null, about: false });
    expect(itemWeight({ ...tile, weightKg: 0 }, 10).about).toBe(true); // zero is not a weight
    expect(weighItems([{ product: tile, quantity: 10, name: 'Tile' }, { product: null, quantity: 1, name: 'Basin' }, { product: null, quantity: 2, name: 'Basin' }]))
      .toEqual({ kg: 82.8, about: true, missing: ['Basin'] });
    expect(weighItems([{ product: null, quantity: 1, name: 'Basin' }])).toEqual({ kg: null, about: false, missing: ['Basin'] });
    expect(weighItems([])).toEqual({ kg: null, about: false, missing: [] });
  });

  it('reads plainly', () => {
    expect([weightText(1240.4, true), weightText(37.45, false), weightText(null, false)]).toEqual(['about 1,240 kg', '37.5 kg', '']);
  });
});
