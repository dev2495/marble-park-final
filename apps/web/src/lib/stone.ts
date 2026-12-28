import { areaText, isAreaStock } from '@marble-park/pricing-contract/box-quantity';

/**
 * Granite, marble and other stone on screens. The server sends every stone quantity in sq ft and every
 * stone rate per sq ft, and takes them back the same way, so nothing here ever converts a stock number.
 */
export const isStone = (product: any): boolean => isAreaStock(product);
/** A category that is nearly always stone, so a form can point to the Stone page. */
export const looksLikeStone = (category: unknown) => /granite|marble|quartz|kota/i.test(String(category || ''));
export const sqftText = (value: unknown) => `${areaText(Number(value || 0))} sq ft`;

/** A stock quantity beside its unit: "210.50 sq ft" for stone, "12 PC" otherwise. */
export function stockQty(value: unknown, product: any): string {
  if (isStone(product)) return sqftText(value);
  return `${Number(value || 0).toLocaleString('en-IN')} ${product?.baseUom || product?.unit || 'PC'}`;
}

/** Only the number, for a column that has the unit elsewhere. */
export const stockNumber = (value: unknown, product: any) => (isStone(product) ? areaText(Number(value || 0)) : Number(value || 0).toLocaleString('en-IN'));

/** Pieces and boxes, with stone in sq ft beside them: the two are never added. */
export function splitText(units: unknown, sqft: unknown, word = 'units'): string {
  const count = Number(units || 0); const area = Number(sqft || 0);
  if (!area) return `${count.toLocaleString('en-IN')} ${word}`;
  return count ? `${count.toLocaleString('en-IN')} ${word} and ${sqftText(area)}` : sqftText(area);
}

/** What to put on a quantity box: two decimals for stone, whole numbers for everything else. */
export const stockInput = (product: any) => (isStone(product) ? { step: '0.01', inputMode: 'decimal' as const } : { step: '1', inputMode: 'numeric' as const });

/** Sq ft typed with more than two decimals. */
export const tooPrecise = (value: unknown) => { const number = Number(value || 0) * 100; return Math.abs(number - Math.round(number)) > 1e-6; };

export type SlabRow = { id: string; length: string; width: string };
export type StoneEntry = { mode: 'slabs' | 'total'; inches: boolean; slabs: SlabRow[]; total: string };

let counter = 0;
export const newSlab = (length = '', width = ''): SlabRow => { counter += 1; return { id: `slab-${counter}`, length, width }; };
export const newStoneEntry = (total?: number): StoneEntry => ({ mode: total === undefined ? 'slabs' : 'total', inches: false, slabs: [newSlab()], total: total === undefined ? '' : String(total) });

const feet = (value: string, inches: boolean) => Number(value || 0) / (inches ? 12 : 1);
const filled = (row: SlabRow) => Boolean(row.length.trim() || row.width.trim());

/** Sq ft of one slab, rounded to a hundredth on its own, the way the server and the supplier's list do. */
export const slabSqft = (row: SlabRow, inches: boolean) => Math.round(feet(row.length, inches) * feet(row.width, inches) * 100) / 100 || 0;

export function entrySqft(entry: StoneEntry | undefined): number {
  if (!entry) return 0;
  if (entry.mode === 'total') return Number(entry.total || 0) || 0;
  return Math.round(entry.slabs.reduce((sum, row) => sum + slabSqft(row, entry.inches), 0) * 100) / 100;
}

/** The first thing wrong, in words, or nothing. */
export function entryProblem(entry: StoneEntry | undefined): string {
  if (!entry || entrySqft(entry) <= 0) return 'enter the slab sizes, or the total sq ft.';
  if (entry.mode === 'total') return tooPrecise(entry.total) ? 'use at most two decimals in the sq ft.' : '';
  const bad = entry.slabs.findIndex((row) => filled(row) && !(feet(row.length, entry.inches) > 0 && feet(row.width, entry.inches) > 0 && feet(row.length, entry.inches) <= 100 && feet(row.width, entry.inches) <= 100));
  return bad >= 0 ? `slab ${bad + 1} needs a length and a width.` : '';
}

export function entryPayload(entry: StoneEntry): { sqft: number } | { slabs: Array<{ lengthFt: number; widthFt: number }> } {
  if (entry.mode === 'total') return { sqft: Number(entry.total || 0) };
  return { slabs: entry.slabs.filter(filled).map((row) => ({ lengthFt: feet(row.length, entry.inches), widthFt: feet(row.width, entry.inches) })) };
}

/** Rows copied from Excel or a message: "9.5 [tab] 3", "9.5 x 3", "9.5, 3". Other text on a line is ignored. */
export function pastedSlabs(text: string): SlabRow[] {
  return text.split(/\r?\n/).map((line) => (line.match(/\d+(?:\.\d+)?/g) || [])).filter((numbers) => numbers.length >= 2)
    .map((numbers) => newSlab(numbers[0], numbers[1])).slice(0, 500);
}
