import { BadRequestException } from '@nestjs/common';
import { isAreaStock, tidyQuantity } from './stock-units';

// Quantities on quotes, orders and stock are stored as whole numbers (the
// database columns are whole-number columns). A typed 2.5 used to be cut to 2
// without a word; now it is refused with a message naming the unit (gaps lane).
// Stone is the one exception: sq ft with two decimals (sellingQuantityOf).

const UNIT_WORDS: Record<string, string> = {
  PC: 'pieces', PCS: 'pieces', PIECE: 'pieces', NOS: 'pieces', NO: 'pieces', EA: 'pieces', UNIT: 'units',
  BOX: 'boxes', PACK: 'boxes', BAG: 'bags', KG: 'kg', SET: 'sets', PAIR: 'pairs', LTR: 'litres', L: 'litres',
  ROLL: 'rolls', MTR: 'metres', M: 'metres', SQFT: 'sq ft', SQM: 'sq m', M2: 'sq m',
};

/** Plain words for a unit code: "pieces", "boxes", "kg". */
export function unitWords(unit: unknown) {
  const code = String(unit || '').trim().toUpperCase();
  return UNIT_WORDS[code] || (code ? code.toLowerCase() : 'pieces');
}

/** True for a number with a fractional part (allowing float noise such as 2.0000000001). */
export function isFraction(value: unknown) {
  const raw = Number(value);
  return Number.isFinite(raw) && Math.abs(raw - Math.round(raw)) > 1e-9;
}

/**
 * Returns the quantity as a whole number, or refuses a fraction:
 * "Basin BX-12: 2.5 is not a whole number. This item is counted in whole pieces."
 * Empty, zero and negative values are returned as they are (0 for empty) so the
 * caller's own "must be positive" check and message still apply.
 */
export function wholeQuantity(value: unknown, unit: unknown, label?: string) {
  const raw = Number(value ?? 0);
  if (!Number.isFinite(raw)) return 0;
  if (isFraction(raw)) {
    throw new BadRequestException(`${label ? `${label}: ` : ''}${raw} is not a whole number. This item is counted in whole ${unitWords(unit)}, so enter a whole quantity.`);
  }
  return Math.round(raw);
}

/**
 * A selling quantity for any product: sq ft with at most two decimals for stone, a whole number for
 * everything else. Saved lines carry their base unit, so a line can be given in place of the product.
 */
export function sellingQuantityOf(value: unknown, product: any, unit?: unknown, label?: string) {
  if (!isAreaStock(product)) return wholeQuantity(value, unit ?? product?.salesUom ?? product?.unit, label);
  const raw = Number(value ?? 0);
  if (!Number.isFinite(raw)) return 0;
  const tidy = tidyQuantity(raw);
  if (Math.abs(raw - tidy) > 1e-6) throw new BadRequestException(`${label ? `${label}: ` : ''}${raw} has more than two decimals. Enter sq ft with at most two, such as 37.35.`);
  return tidy;
}

/** The same for a line that is already saved: never refuses, only reads it the way it was stored. */
export function storedQuantity(line: any, product?: any): number {
  const raw = Number(line?.qty || line?.quantity || 0);
  return isAreaStock(product) || isAreaStock(line) ? tidyQuantity(raw) : Math.trunc(raw);
}
