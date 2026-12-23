import { ulid } from 'ulid';
import { weighItems, itemWeight } from '@marble-park/pricing-contract/item-weight';
import { boxReading, isAreaStock, wholeBoxesUp } from '@marble-park/pricing-contract/box-quantity';
import { stockFactor, tidyQuantity } from '../common/stock-units';
import { paise, splitPaise, tripCostPaise } from './freight-rules';

/** What a trip weighs and what each slip of it costs us. Always read and written in the caller's transaction. */

const num = (value: unknown) => Number(value || 0);
export const WEIGHT_FIELDS = {
  id: true, name: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true, coveragePerPack: true, dimensions: true, weightKg: true, stoneType: true, thicknessMm: true,
  tileSizeMaster: { select: { name: true, widthMm: true, heightMm: true, thicknessMm: true, areaPerPieceSqM: true, areaPerPieceSqFt: true } },
};

/** Boxes of a load for a "per box" rate: tile boxes, and one for each piece of other goods. Stone has none. */
export function boxesOf(product: any, baseQuantity: number): number {
  if (isAreaStock(product)) return 0;
  const { piecesPerBox } = boxReading(product);
  return piecesPerBox > 1 ? wholeBoxesUp(baseQuantity, piecesPerBox) : Math.ceil(baseQuantity);
}

/**
 * What some goods weigh and how many boxes they are, each item taken together: a part box or a gram is counted
 * once, however many batches, slips or customers it is spread over. The screen, the save and the trip all use this.
 */
export function measureGoods(rows: Array<{ product: any; productId: string | null; salesOrderLineId: string | null; name: string; quantity: number }>) {
  const items = new Map<string, { product: any; name: string; quantity: number }>();
  for (const row of rows) {
    const key = row.productId || `line:${row.salesOrderLineId}`;
    const item = items.get(key) || { product: row.product, name: row.name, quantity: 0 };
    item.quantity += row.quantity;
    items.set(key, item);
  }
  const list = Array.from(items.values());
  return { ...weighItems(list), boxes: list.reduce((sum, item) => sum + boxesOf(item.product, item.quantity), 0) };
}

export type SlipGoods = { challanId: string; dispatchLineId: string; productId: string | null; name: string; quantity: number; product: any; value: number; salesOrderLineId: string | null };

/** The goods on some slips, as they went out, with their value (GST included) in paise. A fixed number of queries. */
export async function loadSlipGoods(db: any, challanIds: string[]): Promise<Map<string, SlipGoods[]>> {
  const out = new Map<string, SlipGoods[]>(challanIds.map((id) => [id, []]));
  if (!challanIds.length) return out;
  const lines: any[] = await db.dispatchLine.findMany({
    where: { challanId: { in: challanIds } }, orderBy: { createdAt: 'asc' },
    select: { id: true, challanId: true, productId: true, name: true, packedQuantity: true, salesOrderLineId: true },
  });
  const ids = (key: string) => Array.from(new Set(lines.map((line) => line[key]).filter(Boolean))) as string[];
  const [products, orderLines]: any[][] = await Promise.all([
    db.product.findMany({ where: { id: { in: ids('productId') } }, select: WEIGHT_FIELDS }),
    db.salesOrderLine.findMany({ where: { id: { in: ids('salesOrderLineId') } }, select: { id: true, orderedQuantity: true, grossLineTotal: true, productId: true } }),
  ]);
  const productById = new Map(products.map((row) => [row.id, row]));
  const orderLineById = new Map(orderLines.map((row) => [row.id, row]));
  for (const line of lines) {
    const product = productById.get(line.productId) || null;
    const quantity = num(line.packedQuantity);
    out.get(line.challanId)!.push({ challanId: line.challanId, dispatchLineId: line.id, productId: line.productId, name: line.name, quantity, product, value: goodsPaise(orderLineById.get(line.salesOrderLineId), product, quantity), salesOrderLineId: line.salesOrderLineId });
  }
  return out;
}

/** What the customer pays for a part of an order line, GST included. */
export function goodsPaise(orderLine: any, product: any, baseQuantity: number): number {
  const ordered = tidyQuantity(num(orderLine?.orderedQuantity) * stockFactor(product));
  return ordered > 0 ? Math.round((paise(orderLine.grossLineTotal) * Math.min(baseQuantity, ordered)) / ordered) : 0;
}

/**
 * Lays the load's cost over its slips: by weight when every item has one, else by the value of the goods.
 * Slips that were cancelled carry nothing, unless all were and money is still owed for the trip: then those that travelled do.
 * `weigh` reads the weights again: until the vehicle leaves, or when someone has just written one.
 */
export async function settleLoadTx(tx: any, loadId: string, options: { weigh?: boolean } = {}) {
  const load = await tx.dispatchLoad.findUnique({ where: { id: loadId }, include: { challans: { orderBy: { challanNumber: 'asc' } } } });
  if (!load) return null;
  const live = load.challans.filter((slip: any) => slip.status !== 'cancelled');
  // With none left, a slip that never travelled still carries nothing.
  const travelled = load.challans.filter((slip: any) => slip.dispatchedAt);
  const slips: any[] = live.length ? live : travelled.length ? travelled : load.challans;
  const goods = await loadSlipGoods(tx, slips.map((slip) => slip.id));
  const metadata = { ...((load.metadata as any) || {}) };
  if (options.weigh || !load.leftAt) {
    const notWeighed: any[] = [];
    for (const slip of slips) {
      const rows = goods.get(slip.id)!;
      const weight = measureGoods(rows);
      for (const row of rows) if (itemWeight(row.product, row.quantity).kg === null) notWeighed.push({ challanId: slip.id, productId: row.productId, name: row.name });
      if (weight.kg !== (slip.weightKg == null ? null : num(slip.weightKg)) || weight.about !== slip.weightEstimated) {
        await tx.dispatchChallan.update({ where: { id: slip.id }, data: { weightKg: weight.kg, weightEstimated: weight.about } });
        Object.assign(slip, { weightKg: weight.kg, weightEstimated: weight.about });
      }
    }
    metadata.notWeighed = notWeighed;
    // The whole load, rounded once. Kept with the number of slips it is for, so it stays true after the vehicle left.
    metadata.weighed = { kg: measureGoods(slips.flatMap((slip) => goods.get(slip.id)!)).kg, slips: slips.length };
  }
  const missing = new Set((metadata.notWeighed || []).map((row: any) => row.challanId));
  const byWeight = slips.length > 0 && slips.every((slip) => num(slip.weightKg) > 0 && !missing.has(slip.id));
  const shares = splitPaise(tripCostPaise(load), slips.map((slip) => (byWeight ? num(slip.weightKg) : goods.get(slip.id)!.reduce((sum, row) => sum + row.value, 0))));
  const shareOf = new Map(slips.map((slip, index) => [slip.id, shares[index]]));
  for (const slip of load.challans) {
    const share = shareOf.get(slip.id) || 0;
    if (paise(slip.freightShare) !== share) await tx.dispatchChallan.update({ where: { id: slip.id }, data: { freightShare: share / 100 } });
  }
  const weighed = slips.filter((slip) => slip.weightKg != null);
  metadata.sharedBy = byWeight ? 'weight' : 'value';
  return tx.dispatchLoad.update({ where: { id: loadId }, data: {
    weightKg: metadata.weighed?.slips === slips.length ? metadata.weighed.kg : weighed.length ? Math.round(weighed.reduce((sum, slip) => sum + num(slip.weightKg) * 100, 0)) / 100 : null,
    weightEstimated: weighed.some((slip) => slip.weightEstimated), metadata, updatedAt: new Date(),
  } });
}

/** Paise already paid for some trips or receipts, by id. */
export async function paidFor(db: any, forType: 'load' | 'receipt', ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!ids.length) return out;
  const rows: any[] = await db.freightPaymentLine.findMany({ where: { forType, forId: { in: ids }, payment: { status: 'paid' } }, select: { forId: true, amount: true } });
  for (const row of rows) out.set(row.forId, (out.get(row.forId) || 0) + paise(row.amount));
  return out;
}

/**
 * Slips of the load were cancelled (only cancelSlipsTx calls this). When none is left, the cost comes down to what
 * is already paid. If the vehicle had left, `askCost` keeps the trip under "Needs action" until someone has said
 * what must still be paid, whether an advance was given or not.
 */
export async function slipCancelledTx(tx: any, loadId: string, actorUserId: string) {
  const load = await tx.dispatchLoad.findUnique({ where: { id: loadId }, include: { challans: { select: { status: true } } } });
  if (!load) return;
  const cost = tripCostPaise(load);
  if (cost > 0 && load.challans.every((slip: any) => slip.status === 'cancelled')) {
    const paid = (await paidFor(tx, 'load', [loadId])).get(loadId) || 0;
    if (cost > paid) {
      const before = { freightCost: num(load.freightCost), loadingCost: num(load.loadingCost), otherCost: num(load.otherCost) };
      let left = paid;
      const kept = (value: number) => { const part = Math.min(paise(value), left); left -= part; return part / 100; };
      const after = { freightCost: kept(before.freightCost), loadingCost: kept(before.loadingCost), otherCost: kept(before.otherCost) };
      await tx.dispatchLoad.update({ where: { id: loadId }, data: {
        ...after, otherCostReason: after.otherCost > 0 ? load.otherCostReason : null, updatedAt: new Date(),
        metadata: { ...((load.metadata as any) || {}), freightEntered: false, askCost: Boolean(load.leftAt), costBeforeCancel: before },
      } });
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: 'dispatch_load.cancelled', entityType: 'DispatchLoad', entityId: loadId,
        summary: `Every slip of ${load.loadNumber} is cancelled, so its freight of ₹${(cost / 100).toLocaleString('en-IN')} is taken off${paid ? ` except ₹${(paid / 100).toLocaleString('en-IN')} already paid` : ''}. Enter it again on the trip if the transporter must still be paid.`,
        metadata: { before, paid: paid / 100 },
      } });
    }
  }
  await settleLoadTx(tx, loadId);
}
