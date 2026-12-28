import { stockFactor, tidyQuantity } from '../common/stock-units';
import { SENT_LINE } from '../common/customer-has';
import { paise, splitPaise } from './freight-rules';

const num = (value: unknown) => Number(value || 0);
const ids = (values: any[]) => Array.from(new Set(values.filter(Boolean))) as string[];

export type OrderMargin = {
  /** Goods the customer has kept, before GST. */
  goods: number; charges: number; buying: number; incomingFreight: number; outgoingFreight: number;
  /** Null when the buying cost of something sent is not entered yet: a margin without it would be wrong. */
  margin: number | null; percent: number | null; missingCost: string[]; partSent: boolean;
};

type Cost = { unit: number; freight: number };

/** What each batch behind a slip line cost, and its incoming freight, in stock units. */
function lineCost(line: any, quantity: number, lots: Map<string, any>): { cost: number; freight: number } | null {
  const allocations: any[] = Array.isArray(line.metadata?.lotAllocations) && line.metadata.lotAllocations.length ? line.metadata.lotAllocations : line.lotId ? [{ lotId: line.lotId, quantity }] : [];
  const total = allocations.reduce((sum, row) => sum + num(row.quantity), 0);
  if (!(total > 0)) return null;
  let cost = 0; let freight = 0;
  for (const row of allocations) {
    const lot = lots.get(row.lotId);
    if (!lot || !(num(lot.unitCost) > 0)) return { cost: -1, freight: 0 };
    const part = (quantity * num(row.quantity)) / total;
    cost += part * num(lot.unitCost); freight += part * num(lot.freightUnitCost);
  }
  return { cost, freight };
}

/** Goods bought only for one order have no batch: their rate and freight come from the receipts of that order's purchase. */
async function specialCosts(db: any, orderIds: string[]): Promise<Map<string, Cost>> {
  const demands: any[] = await db.purchaseDemand.findMany({ where: { sourceOrderId: { in: orderIds }, productId: null }, select: { id: true, sourceOrderId: true, sku: true } });
  if (!demands.length) return new Map();
  const poLines: any[] = await db.purchaseOrderLine.findMany({ where: { purchaseDemandId: { in: demands.map((row) => row.id) } }, select: { id: true, purchaseDemandId: true } });
  const receipts: any[] = await db.goodsReceiptLine.findMany({ where: { purchaseOrderLineId: { in: poLines.map((row) => row.id) } }, select: { purchaseOrderLineId: true, unitCost: true, receivedQuantity: true, metadata: true } });
  const demandOf = new Map(poLines.map((row) => [row.id, demands.find((demand) => demand.id === row.purchaseDemandId)]));
  const sums = new Map<string, { quantity: number; cost: number; freight: number; missing: boolean }>();
  for (const row of receipts) {
    const demand = demandOf.get(row.purchaseOrderLineId);
    if (!demand || !(num(row.receivedQuantity) > 0)) continue;
    const key = `${demand.sourceOrderId}:${demand.sku}`;
    const sum = sums.get(key) || { quantity: 0, cost: 0, freight: 0, missing: false };
    sum.quantity += num(row.receivedQuantity); sum.cost += num(row.receivedQuantity) * num(row.unitCost); sum.freight += num(row.metadata?.freightAmount); sum.missing = sum.missing || !(num(row.unitCost) > 0);
    sums.set(key, sum);
  }
  return new Map(Array.from(sums).filter(([, sum]) => !sum.missing).map(([key, sum]) => [key, { unit: sum.cost / sum.quantity, freight: sum.freight / sum.quantity }]));
}

/**
 * The margin of some orders on the goods the customer has kept: goods before GST, plus what the order charges
 * for freight and loading, less buying cost, incoming freight of the batches sent, and each slip's part of
 * what its trip cost us, once those goods have left (also when they came back: that trip was still paid for).
 * Orders with nothing sent are left out. Only for people who may see buying cost.
 */
export async function loadOrderMargins(db: any, orderIds: string[]): Promise<Map<string, OrderMargin>> {
  const out = new Map<string, OrderMargin>();
  if (!orderIds.length) return out;
  const [orders, orderLines, slipLines, slips]: any[][] = await Promise.all([
    db.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, chargesTotal: true } }),
    db.salesOrderLine.findMany({ where: { salesOrderId: { in: orderIds } }, select: { id: true, salesOrderId: true, orderedQuantity: true, taxableValue: true, status: true, productId: true, sku: true } }),
    db.dispatchLine.findMany({ where: { salesOrderId: { in: orderIds }, status: { in: SENT_LINE } }, select: { salesOrderId: true, salesOrderLineId: true, productId: true, sku: true, name: true, lotId: true, dispatchedQuantity: true, returnedQuantity: true, metadata: true } }),
    db.dispatchChallan.findMany({ where: { salesOrderId: { in: orderIds }, freightShare: { gt: 0 }, dispatchedAt: { not: null } }, select: { salesOrderId: true, freightShare: true } }),
  ]);
  const lotIds = ids(slipLines.flatMap((line) => [line.lotId, ...(Array.isArray(line.metadata?.lotAllocations) ? line.metadata.lotAllocations.map((row: any) => row.lotId) : [])]));
  const [lots, products, special]: any[] = await Promise.all([
    db.inventoryLot.findMany({ where: { id: { in: lotIds } }, select: { id: true, unitCost: true, freightUnitCost: true } }),
    db.product.findMany({ where: { id: { in: ids(slipLines.map((line) => line.productId)) } }, select: { id: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true, category: true } }),
    slipLines.some((line) => !line.productId) ? specialCosts(db, orderIds) : new Map(),
  ]);
  const lotById = new Map<string, any>(lots.map((row: any) => [row.id, row]));
  const productById = new Map<string, any>(products.map((row: any) => [row.id, row]));
  const orderLineById = new Map(orderLines.map((row) => [row.id, row]));
  for (const order of orders) {
    const rows = slipLines.filter((line) => line.salesOrderId === order.id);
    const outgoing = slips.filter((slip) => slip.salesOrderId === order.id).reduce((sum, slip) => sum + paise(slip.freightShare), 0);
    if (!rows.length) continue;
    let goods = 0; let buying = 0; let incoming = 0;
    const missing = new Set<string>();
    const keptBy = new Map<string, number>();
    for (const line of rows) {
      const kept = Math.max(0, num(line.dispatchedQuantity) - num(line.returnedQuantity));
      if (!kept) continue;
      const orderLine = orderLineById.get(line.salesOrderLineId);
      const ordered = tidyQuantity(num(orderLine?.orderedQuantity) * stockFactor(line.productId ? productById.get(line.productId) : null));
      if (ordered > 0) goods += (paise(orderLine.taxableValue) * Math.min(kept, ordered)) / ordered;
      keptBy.set(line.salesOrderLineId, (keptBy.get(line.salesOrderLineId) || 0) + kept);
      const bought = special.get(`${order.id}:${line.sku}`);
      const cost = line.productId ? lineCost(line, kept, lotById) : bought ? { cost: kept * bought.unit, freight: kept * bought.freight } : null;
      if (!cost || cost.cost < 0) { missing.add(line.name); continue; }
      buying += cost.cost * 100; incoming += cost.freight * 100;
    }
    const totals = { goods: Math.round(goods), charges: paise(order.chargesTotal), buying: Math.round(buying), incoming: Math.round(incoming) };
    const margin = totals.goods + totals.charges - totals.buying - totals.incoming - outgoing;
    const income = totals.goods + totals.charges;
    out.set(order.id, {
      goods: totals.goods / 100, charges: totals.charges / 100, buying: totals.buying / 100, incomingFreight: totals.incoming / 100, outgoingFreight: outgoing / 100,
      margin: missing.size ? null : margin / 100, percent: missing.size || !(income > 0) ? null : Math.round((margin / income) * 1000) / 10, missingCost: Array.from(missing),
      partSent: orderLines.some((line) => line.salesOrderId === order.id && line.status !== 'cancelled' && tidyQuantity(num(line.orderedQuantity) * stockFactor(line.productId ? productById.get(line.productId) : null)) > (keptBy.get(line.id) || 0)),
    });
  }
  return out;
}

/** Freight behind some slip lines, in rupees: their batches' incoming freight, and their part of the slip's share of the trip. */
export async function loadLineFreight(db: any, dispatchLineIds: string[]): Promise<Map<string, { incoming: number; outgoing: number }>> {
  const out = new Map<string, { incoming: number; outgoing: number }>();
  if (!dispatchLineIds.length) return out;
  const wanted: any[] = await db.dispatchLine.findMany({ where: { id: { in: dispatchLineIds } }, select: { id: true, challanId: true } });
  const slips: any[] = await db.dispatchChallan.findMany({ where: { id: { in: ids(wanted.map((row) => row.challanId)) } }, select: { id: true, freightShare: true } });
  const shared = slips.filter((slip) => num(slip.freightShare) > 0);
  const lines: any[] = await db.dispatchLine.findMany({
    where: { OR: [{ id: { in: dispatchLineIds } }, { challanId: { in: shared.map((slip) => slip.id) }, status: { in: SENT_LINE } }] },
    select: { id: true, challanId: true, salesOrderLineId: true, productId: true, dispatchedQuantity: true, returnedQuantity: true, lot: { select: { freightUnitCost: true } } },
  });
  const orderLines: any[] = shared.length ? await db.salesOrderLine.findMany({ where: { id: { in: ids(lines.map((line) => line.salesOrderLineId)) } }, select: { id: true, taxableValue: true, orderedQuantity: true } }) : [];
  const products: any[] = shared.length ? await db.product.findMany({ where: { id: { in: ids(lines.map((line) => line.productId)) } }, select: { id: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true, category: true } }) : [];
  const orderLineById = new Map(orderLines.map((row) => [row.id, row])); const productById = new Map(products.map((row) => [row.id, row]));
  for (const line of lines) out.set(line.id, { incoming: Math.round(num(line.lot?.freightUnitCost) * Math.max(0, num(line.dispatchedQuantity) - num(line.returnedQuantity)) * 100) / 100, outgoing: 0 });
  for (const slip of shared) {
    const own = lines.filter((line) => line.challanId === slip.id);
    const parts = splitPaise(paise(slip.freightShare), own.map((line) => {
      const orderLine = orderLineById.get(line.salesOrderLineId);
      const ordered = tidyQuantity(num(orderLine?.orderedQuantity) * stockFactor(line.productId ? productById.get(line.productId) : null));
      return ordered > 0 ? (num(orderLine.taxableValue) * num(line.dispatchedQuantity)) / ordered : 0;
    }));
    own.forEach((line, index) => { out.get(line.id)!.outgoing = parts[index] / 100; });
  }
  return out;
}
