import { customerItemText } from '@marble-park/pricing-contract/customer-name';
import { appAddress } from '../../src/modules/common/app-address';
import { assertIntentQuantities } from '../../src/modules/common/intent-rows';
import { ImportsService } from '../../src/modules/imports/imports.service';
import { PublicCatalogueService } from '../../src/modules/products/public-catalogue.service';

const tile = {
  id: 'p1', sku: 'MP-OS-CARV', internalCode: 'MP-OS-CARV', publicToken: '0123456789ABCD', name: 'Onyx Sky · 1200 x 600 mm · CARVING', finish: 'CARVING',
  brand: 'Sample', category: 'Tiles', dimensions: '1200 x 600 mm', defaultMrpInclusive: 72, priceRateBasis: 'AREA', priceUom: 'SQFT', piecesPerPack: 2, coveragePerPack: 15.5,
  tileDesignMaster: { name: 'Onyx Sky', surface: 'CARVING', colour: 'Sky', usage: ['Floor'] },
};

describe('what a customer sees after scanning a sticker', () => {
  it('has the name, size and code, and never the finish', () => {
    const page = (new PublicCatalogueService({} as any) as any).customerProduct(tile, 'mrp', true);
    expect(page.name).toBe('Onyx Sky · 1200 x 600 mm');
    expect(page.size).toBe('1200 x 600 mm');
    expect(page.code).toBe('MP-OS-CARV');
    expect(page.design).toMatchObject({ name: 'Onyx Sky', colour: 'Sky' });
    expect(JSON.stringify(page)).not.toMatch(/carving|finish|surface/i);
  });

  it('leaves the part of a description that says the finish out, and keeps the rest', () => {
    expect(customerItemText('Stainless steel, Black Chrome, 600x8 mm, 2.5 kg', 'BLACK  CHROME')).toBe('Stainless steel, 600x8 mm, 2.5 kg');
    expect(customerItemText('Matt, vitrified, 1200x600', 'Matt')).toBe('vitrified, 1200x600');
    expect(customerItemText('Wall hung basin. Comes in White finish. Fixing set included.', 'white')).toBe('Wall hung basin. Fixing set included.');
    expect(customerItemText('Matter of taste, 4 mm', 'Matt')).toBe('Matter of taste, 4 mm');
    expect(customerItemText('Chrome', 'Chrome')).toBe('');
    expect(customerItemText('Brass body', '')).toBe('Brass body');
    expect(customerItemText('Shower, 4+1, brass', '4+1')).toBe('Shower, brass');
  });

  it('the app address is used only when it is a web address', () => {
    expect(appAddress('https://erp.example.in/')).toBe('https://erp.example.in');
    expect(appAddress(' erp.example.in ')).toBe('https://erp.example.in');
    expect(appAddress('http://localhost:3000')).toBe('http://localhost:3000');
    for (const wrong of ['', null, undefined, 'https://', 'our shop', 'shop', 'https://exa mple.in']) expect(appAddress(wrong)).toBe('');
  });
});

describe('rows of a new lead or intent', () => {
  it('a row without its sq ft or quantity is named and stops the save', () => {
    expect(() => assertIntentQuantities([])).not.toThrow();
    expect(() => assertIntentQuantities([{ name: 'Tap', qty: 1 }, { name: 'Stone', quantity: '12.5' }])).not.toThrow();
    expect(() => assertIntentQuantities([{ name: 'Tap', qty: 1 }, { name: 'Onyx Sky', area: 'Kitchen', qty: 0 }])).toThrow('Enter the sq ft or quantity for Onyx Sky (Kitchen), or remove the row. Nothing was saved.');
    expect(() => assertIntentQuantities(Array.from({ length: 5 }, (_, i) => ({ sku: `T${i}` })))).toThrow('T0, T1, T2 and 2 more');
  });
});

describe('prices in the Product Master workbook are before GST', () => {
  const service = new ImportsService({} as any, {} as any) as any;
  const review = (row: any, change: any) => service.applyReviewRows([{ __sheet: 'Product Master', __rowNumber: 2, SKU: 'A', ...row }], [{ sheet: 'Product Master', rowNumber: 2, ...change }])[0];

  it('a workbook downloaded earlier, with the old column names, is read the same', () => {
    const old = service.normalizeProductRow({ __sheet: 'Product Master', __rowNumber: 2, SKU: 'A', 'Default MRP Incl GST *': 100, 'Default NRP Incl GST (Optional)': 80, 'Floor Price Incl GST (Optional)': 70 });
    const now = service.normalizeProductRow({ __sheet: 'Product Master', __rowNumber: 2, SKU: 'A', 'Default MRP Before GST *': 100, 'Default NRP Before GST (Optional)': 80, 'Floor Price Before GST (Optional)': 70 });
    for (const row of [old, now]) expect(row).toMatchObject({ defaultMrpInclusive: 100, defaultNrpInclusive: 80, floorPriceInclusive: 70 });
  });

  it('a price corrected or cleared in the review replaces the one typed in an old workbook', () => {
    const row = service.normalizeProductRow(review({ 'Default MRP Incl GST *': 100, 'Default NRP Incl GST (Optional)': 80 }, { defaultMrpInclusive: 120, defaultNrpInclusive: '' }));
    expect(Number(row.defaultMrpInclusive)).toBe(120);
    expect(row.defaultNrpInclusive || 0).toBe(0);
  });
});
