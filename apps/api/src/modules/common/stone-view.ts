import { BadRequestException } from '@nestjs/common';
import { baseUnit, isAreaStock } from './stock-units';
import { AREA_PARTS, areaText } from '@marble-park/pricing-contract/box-quantity';
import { stoneArea, type Slab } from './stone';

// Stone is stocked in hundredths of a sq ft, and nobody outside the stock tables may ever see that number:
// 21050 leaves the API as 210.50 sq ft, and its cost as a rate per sq ft. Everything else passes unchanged.
// The dispatch desk is the one exception: it works in base units and carries the text beside them.

/** Stock quantities, wherever they appear in a reply. */
export const QUANTITY_KEYS = new Set([
  'onHand', 'available', 'reserved', 'damaged', 'hold', 'quantity', 'expectedQuantity', 'countedQuantity', 'variance', 'varianceQuantity',
  'requestedQuantity', 'dispatchedQuantity', 'receivedQuantity', 'acceptedQuantity', 'damagedQuantity', 'orderedQuantity', 'cancelledQuantity',
  'stillToCome', 'stillToComeQuantity', 'onPoQuantity', 'toOrderQuantity', 'returnedQuantity', 'deliveredQuantity', 'returnableQuantity',
  'resellQuantity', 'supplierReturnQuantity', 'replacedQuantity', 'backQuantity', 'writtenOffQuantity', 'leftQuantity', 'baseQuantity', 'availableQuantity', 'issuedQuantity', 'reservedQuantity', 'pickedQuantity', 'packedQuantity',
  'lowStockThreshold', 'criticalStockThreshold', 'reorderPoint', 'reorderQuantity', 'effectiveLowStockThreshold', 'shortage', 'missingCostQuantity', 'coveredQuantity',
  'expected', 'counted', 'onHandDelta', 'reservedDelta', 'damagedDelta', 'holdDelta', 'toOrderBefore', 'leftToOrder', 'toOwnOrder', 'alreadySent', 'backordered', 'allocatedQuantity',
]);
/** Cost of one stock unit, wherever it appears. The rate typed by the buyer (enteredUnitCost) is already per sq ft. */
export const COST_KEYS = new Set([
  'unitCost', 'netUnitCost', 'landedUnitCost', 'effectiveUnitCost', 'costSnapshot', 'freightUnitCost', 'weightedUnitCost', 'normalizedBaseUnitCost', 'netBaseUnitCost',
  'preDiscountBaseUnitCost', 'poUnitCost', 'poNetUnitCost', 'previousUnitCost', 'newUnitCost',
]);
/** Commercial records: quote, order and invoice lines already count sq ft. A label job counts stickers. */
const SELLING_KEYS = new Set(['labelJob', 'salesOrder', 'quote', 'order', 'orderHolds', 'givenTo', 'customer', 'owner', 'slabs']);

const numeric = (value: any) => value !== null && value !== undefined && value !== '' && typeof value !== 'boolean' && Number.isFinite(Number(value));

/** A stock quantity for reading: sq ft for stone, unchanged otherwise. Negative differences stay negative. */
export function readQty(product: any, base: unknown): number {
  const value = Number(base || 0);
  return isAreaStock(product) ? Math.round(value) / AREA_PARTS : value;
}

/** Cost of one unit as people know it: per sq ft for stone, per stock unit otherwise. */
export function readCost(product: any, unitCost: unknown): number {
  const value = Number(unitCost || 0);
  return isAreaStock(product) ? Math.round(value * AREA_PARTS * 10000) / 10000 : value;
}

/** The unit beside readQty: SQFT for stone, else the unit stock is counted in. */
export function readUnit(product: any): string {
  return isAreaStock(product) ? 'SQFT' : baseUnit(product);
}

/** "210.50 sq ft" for stone, "12 pc" otherwise. */
export function stockText(product: any, base: unknown): string {
  const value = Number(base || 0);
  if (isAreaStock(product)) return `${value < 0 ? '-' : ''}${areaText(Math.abs(readQty(product, value)))} sq ft`;
  return `${value} ${baseUnit(product).toLowerCase()}`;
}

function isStoneRow(value: any, inherited: boolean): boolean {
  if (value.product && typeof value.product === 'object' && value.product.baseUom !== undefined) return isAreaStock(value.product);
  if (value.baseUom !== undefined && value.baseUom !== null) return isAreaStock(value);
  if (value.lot?.product?.baseUom !== undefined) return isAreaStock(value.lot.product);
  if (typeof value.unit === 'string' && value.unit) return isAreaStock({ unit: value.unit }) || inherited;
  return inherited;
}

function walk(value: any, inherited: boolean): any {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => { const read = walk(item, inherited); if (read !== item) changed = true; return read; });
    return changed ? next : value;
  }
  if (!value || typeof value !== 'object' || value instanceof Date || typeof value.toJSON === 'function') return value;
  const stone = isStoneRow(value, inherited);
  let next = value;
  for (const [key, item] of Object.entries<any>(value)) {
    if (SELLING_KEYS.has(key)) {
      // Who got the goods of a receipt: already in sq ft, with the stock number beside it.
      if (stone && key === 'givenTo' && Array.isArray(item)) { if (next === value) next = { ...value }; next[key] = item.map(({ baseQuantity: _base, ...row }: any) => row); }
      continue;
    }
    let read = item;
    if (stone && QUANTITY_KEYS.has(key) && numeric(item)) read = Math.round(Number(item)) / AREA_PARTS;
    else if (stone && COST_KEYS.has(key) && numeric(item)) read = Math.round(Number(item) * AREA_PARTS * 10000) / 10000;
    else if (stone && (key === 'unit' || key === 'rateUom') && String(item || '').toUpperCase() === 'SQFT100') read = 'SQFT';
    else if (item && typeof item === 'object') read = walk(item, stone);
    if (read !== item) { if (next === value) next = { ...value }; next[key] = read; }
  }
  return next;
}

/**
 * A reply with every stone quantity in sq ft and every stone cost per sq ft. A row is stone when its product,
 * its own base unit or its unit says so; rows inside it follow. Use once, at the edge, never on data that is posted.
 */
export function stoneView<T>(value: T): T {
  return walk(value, false);
}

/** Rows read from the database for a report, with these stone quantities in sq ft and costs per sq ft. */
export function stoneRows<T extends Record<string, any>>(rows: T[], productOf: (row: T) => any, quantities: string[], costs: string[] = []): T[] {
  return rows.map((row) => {
    const product = productOf(row);
    if (!isAreaStock(product)) return row;
    const read: any = { ...row };
    for (const key of quantities) if (numeric(read[key])) read[key] = readQty(product, read[key]);
    for (const key of costs) if (numeric(read[key])) read[key] = readCost(product, read[key]);
    return read;
  });
}

/**
 * A stock quantity typed on a screen, in base units. Stone is typed the way it is shown: sq ft with at most
 * two decimals, or slabs. Anything else is a whole number.
 */
export function typedStock(product: any, value: unknown, label: string, options: { zero?: boolean; slabs?: any } = {}): number {
  return typedStone(product, value, label, options).base;
}

export function typedStone(product: any, value: unknown, label: string, options: { zero?: boolean; slabs?: any } = {}): { base: number; slabs: Slab[] | null } {
  if (isAreaStock(product)) {
    if (Array.isArray(options.slabs) && options.slabs.length) return stoneArea({ slabs: options.slabs }, label);
    const amount = Number(value || 0);
    if (options.zero && amount === 0) return { base: 0, slabs: null };
    return stoneArea({ sqft: value }, label);
  }
  const amount = Number(value || 0);
  if (!Number.isFinite(amount) || (options.zero ? amount < 0 : amount <= 0)) throw new BadRequestException(options.zero ? `${label} cannot be negative` : `${label} must be a positive whole number`);
  // Stock is kept in whole units: say so instead of cutting 2.5 down to 2.
  if (!Number.isInteger(amount)) throw new BadRequestException(`${label} must be a whole number (${amount} is not). Stock is counted in whole units.`);
  return { base: amount, slabs: null };
}

/** "12 units" and "210.50 sq ft" stay apart: their sum means nothing. */
export function splitUnits(rows: Array<{ quantity: number; stone: boolean }>): { units: number; sqft: number } {
  let units = 0; let sqft = 0;
  for (const row of rows) if (row.stone) sqft += row.quantity; else units += row.quantity;
  return { units, sqft: Math.round(sqft * AREA_PARTS) / AREA_PARTS };
}
