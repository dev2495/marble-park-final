/** The units a supplier may quote a rate in for this item: how it is bought, how it is counted, and by area for a tile whose box coverage is known. */
export function rateUnitsFor(product: any, ...others: unknown[]): string[] {
  const units = [product?.purchaseUom, product?.baseUom, ...others].map((unit) => String(unit || '').toUpperCase()).filter((unit) => unit && unit !== 'SQFT100');
  const tile = String(product?.category || '').trim().toLowerCase() === 'tiles';
  if (tile && Number(product?.coveragePerPack || 0) > 0) units.push('SQFT', 'SQM');
  return Array.from(new Set(units));
}

export const rateUnitLabel = (unit: unknown) => {
  const text = String(unit || 'PC').toUpperCase();
  return text === 'SQFT' ? 'sq ft' : text === 'SQM' ? 'sq m' : String(unit || 'PC');
};
