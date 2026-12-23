import { join } from 'path';

// Loaded by path at run time, like dispatch-load-state.spec.ts: the web app stays out of the API's own build.
const web = (file: string) => join(__dirname, '../../../web/src', file);
jest.mock('@/lib/stone', () => require(require('path').join(__dirname, '../../../web/src/lib/stone')), { virtual: true });
jest.mock('@/lib/quote-pricing', () => require(require('path').join(__dirname, '../../../web/src/lib/quote-pricing')), { virtual: true });
jest.mock('@/lib/tile-rate', () => require(require('path').join(__dirname, '../../../web/src/lib/tile-rate')), { virtual: true });
const stone = require(web('lib/stone'));
const model = require(web('app/dashboard/quotes/_workspace/model'));

const granite = { id: 'P1', sku: 'BLACK-GALAXY', name: 'Black galaxy', category: 'Granite', baseUom: 'SQFT100', unit: 'SQFT', purchaseUom: 'SQFT', salesUom: 'SQFT', piecesPerPack: 100, coveragePerPack: 1, priceRateBasis: 'AREA', priceUom: 'SQFT', defaultMrpInclusive: 200, defaultNrpInclusive: 180 };
const price = (line: any) => model.priceLines([line], 'gst', 'PERCENT', 0).rows[0];

describe('stone on a quote line', () => {
  const line = model.patchLine(model.lineFromProduct(granite, 'Kitchen'), { qty: 42.75 });

  it('goes on the tile quote and keeps the sq ft that was typed, with no rounding up to boxes', () => {
    expect(model.quoteTypeForProduct(granite)).toBe('tile');
    expect(line).toMatchObject({ qty: 42.75, quantity: 42.75, baseUom: 'SQFT100', piecesPerPack: 1 });
  });

  it('is priced per sq ft', () => {
    const row = price(line);
    expect(row.pricingQuantity).toBe(42.75);
    expect(row.taxableValue).toBe(7695);
    expect(model.lineIssues(line, row, 'tile')).toEqual([]);
  });

  it('takes two decimals and refuses a third', () => {
    const three = model.patchLine(line, { qty: 42.755 });
    expect(model.lineIssues(three, price(three), 'tile').map((issue: any) => issue.key)).toEqual(['qty']);
  });

  it('still wants whole numbers for an item sold by the piece', () => {
    const tap = model.patchLine(model.lineFromProduct({ ...granite, category: 'Faucets', baseUom: 'PC', unit: 'PC', purchaseUom: 'PC', salesUom: 'PC', piecesPerPack: 1, coveragePerPack: 0, priceRateBasis: 'PIECE', priceUom: 'PC' }, 'Kitchen'), { qty: 1.5 });
    expect(model.lineIssues(tap, price(tap), 'cp_sanitary').map((issue: any) => issue.key)).toContain('qty');
  });
});

describe('typing slabs', () => {
  it('adds each slab on its own to two decimals', () => {
    const entry = { ...stone.newStoneEntry(), slabs: [stone.newSlab('9.5', '3.25'), stone.newSlab('8.33', '2.75')] };
    expect(stone.entrySqft(entry)).toBe(53.79);
    expect(stone.entryPayload(entry)).toEqual({ slabs: [{ lengthFt: 9.5, widthFt: 3.25 }, { lengthFt: 8.33, widthFt: 2.75 }] });
  });

  it('reads two columns pasted from Excel, and sizes in inches', () => {
    const slabs = stone.pastedSlabs('108\t36\n96 x 30\nTotal\n');
    expect(stone.entrySqft({ ...stone.newStoneEntry(), inches: true, slabs })).toBe(47);
  });

  it('says which slab is not complete, and never adds sq ft to pieces', () => {
    expect(stone.entryProblem({ ...stone.newStoneEntry(), slabs: [stone.newSlab('9', '3'), stone.newSlab('8', '')] })).toContain('slab 2');
    expect(stone.splitText(12, 210.5)).toBe('12 units and 210.50 sq ft');
  });
});
