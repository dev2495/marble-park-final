/** Basic amounts of an order line: before GST, without freight or other charges, split the way the owner reads sales. */
export type Family = 'tiles' | 'sanitary' | 'other';

const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);

/** Tiles; CP and sanitary; and everything else (chemicals, granite and other stone). */
export function familyOf(line: any): Family {
  const category = String(line?.category || '').trim().toLowerCase();
  if (line?.isTileSpecial || category === 'tiles' || category === 'tile') return 'tiles';
  if (/chemical|adhesive|grout|granite|marble|stone|quartz|kota/.test(category) || String(line?.unit || '').toUpperCase() === 'SQFT') return 'other';
  return 'sanitary';
}

/** Value before GST, in paise. An old line that kept only its total has its GST taken out. */
export function basicPaise(line: any): number {
  const saved = paise(line.taxableValue);
  const gross = paise(line.grossLineTotal || line.lineTotal);
  if (saved > 0 || gross <= 0) return saved;
  return Math.round(gross / (1 + Number(line.taxRate || 0) / 100));
}

export const liveLine = (line: any) => line.status !== 'cancelled' && Number(line.orderedQuantity || 0) > 0;
export const toPaise = paise;
export const fromPaise = (value: number) => value / 100;
