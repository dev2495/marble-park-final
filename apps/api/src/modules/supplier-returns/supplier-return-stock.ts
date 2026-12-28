import { BadRequestException } from '@nestjs/common';
import { stockText } from '../common/stone-view';

/** Which stock bucket a set-aside line sits in until it is sent: goods that were available wait on hold. */
export const bucketOf = (takenFrom: string): 'damaged' | 'hold' => (takenFrom === 'damaged' ? 'damaged' : 'hold');

/**
 * A receipt or receipt line of new goods for ones sent back. The goods are real stock, but nothing was bought again,
 * so a figure of purchases leaves them out and shows them on their own.
 */
export const isReplacement = (row: any): boolean => Boolean(row?.metadata?.supplierReturnId);
export const bought = <T>(rows: T[]): T[] => rows.filter((row) => !isReplacement(row));

type Place = { lotId: string; locationId: string };

/** Base units of a batch at a godown that are set aside for a supplier and not sent yet, per bucket. */
export async function setAsideTx(db: any, places: Place[]): Promise<Map<string, { damaged: number; hold: number; returns: string[] }>> {
  const out = new Map<string, { damaged: number; hold: number; returns: string[] }>();
  if (!places.length) return out;
  const lines = await db.supplierReturnLine.findMany({
    where: { lotId: { in: Array.from(new Set(places.map((place) => place.lotId))) }, supplierReturn: { status: 'set_aside' } },
    select: { lotId: true, locationId: true, takenFrom: true, quantity: true, supplierReturn: { select: { returnNumber: true } } },
  });
  for (const line of lines) {
    const key = `${line.lotId}:${line.locationId}`;
    const row = out.get(key) || { damaged: 0, hold: 0, returns: [] };
    row[bucketOf(line.takenFrom)] += Number(line.quantity || 0);
    if (!row.returns.includes(line.supplierReturn.returnNumber)) row.returns.push(line.supplierReturn.returnNumber);
    out.set(key, row);
  }
  return out;
}

/**
 * Goods set aside for a supplier may not be used up by a stock correction: they are promised to that return.
 * `left` is what the bucket would hold after the correction.
 */
/** The same check from inside a stock posting, which knows only the product's id. */
export async function stillSetAsideTx(tx: any, place: Place, productId: string, left: Partial<Record<'damaged' | 'hold', number>>) {
  const kept = (await setAsideTx(tx, [place])).get(`${place.lotId}:${place.locationId}`);
  if (kept) await keepSetAsideTx(tx, place, await tx.product.findUnique({ where: { id: productId } }), left);
}

export async function keepSetAsideTx(tx: any, place: Place, product: any, left: Partial<Record<'damaged' | 'hold', number>>) {
  const kept = (await setAsideTx(tx, [place])).get(`${place.lotId}:${place.locationId}`);
  if (!kept) return;
  for (const bucket of ['damaged', 'hold'] as const) {
    if (!kept[bucket] || left[bucket] === undefined || Number(left[bucket]) >= kept[bucket]) continue;
    throw new BadRequestException(`${stockText(product, kept[bucket])} of ${product?.sku || 'this item'} is set aside for supplier return ${kept.returns.join(', ')}. Cancel that return first, or take off less.`);
  }
}

/**
 * New goods that came for a batch before its cost was known take that cost now, and so do goods that replaced them.
 * A replacement that has a cost of its own is left alone. Returns the batches that changed.
 */
export async function costReplacementsTx(tx: any, lotIds: string[], unitCost: number): Promise<string[]> {
  if (!lotIds.length || !(unitCost > 0)) return [];
  const lines = await tx.supplierReturnLine.findMany({ where: { lotId: { in: lotIds }, replacedQuantity: { gt: 0 } }, select: { id: true } });
  if (!lines.length) return [];
  const lots = await tx.inventoryLot.findMany({ where: { unitCost: { lte: 0 }, OR: lines.map((line: any) => ({ metadata: { path: ['supplierReturnLineId'], equals: line.id } })) }, select: { id: true } });
  const ids: string[] = lots.map((lot: any) => lot.id);
  if (!ids.length) return [];
  await tx.inventoryLot.updateMany({ where: { id: { in: ids } }, data: { unitCost, costStatus: 'complete', updatedAt: new Date() } });
  await tx.goodsReceiptLine.updateMany({ where: { lotId: { in: ids } }, data: { unitCost, costStatus: 'complete' } });
  return [...ids, ...await costReplacementsTx(tx, ids, unitCost)];
}
