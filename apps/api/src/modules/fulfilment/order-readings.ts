import { ACTIVE_DEMAND_STATUSES, demandStillToCome } from '../common/demand-status';

// Small readings shared by the order page, the next-step button and the order book:
// quantities that keep their unit ("263 Box · 12 pc", never "275 units") and the
// "waiting on PO/2026/0012, ETA 2 Dec" text. Presentation only, nothing posts from here.

export type UnitQuantity = { unit: string; quantity: number };

const PACK_UNITS = new Set(['BOX', 'PACK', 'CARTON']);

/** "Box" for a pack unit, otherwise the unit in lower case ("pc", "set", "sqft"). */
export function unitLabel(unit: unknown): string {
  const value = String(unit || 'PC').trim().toUpperCase() || 'PC';
  if (value === 'SQFT') return 'sq ft';
  return PACK_UNITS.has(value) ? value.charAt(0) + value.slice(1).toLowerCase() : value.toLowerCase();
}

const tidy = (value: number) => Number(Number(value || 0).toFixed(3));

/** Adds a quantity to a per-unit list (zero and negative amounts are ignored). */
export function addToUnits(list: UnitQuantity[], unit: unknown, quantity: number): UnitQuantity[] {
  const amount = tidy(quantity);
  if (!(amount > 0)) return list;
  const key = unitLabel(unit);
  const found = list.find((row) => row.unit === key);
  if (found) found.quantity = tidy(found.quantity + amount);
  else list.push({ unit: key, quantity: amount });
  return list;
}

export function formatCount(value: number): string {
  return Number(Number(value || 0).toFixed(2)).toLocaleString('en-IN');
}

/** "263 Box · 12 pc"; the empty text when nothing is left. */
export function unitsText(list: UnitQuantity[], empty = '0'): string {
  const rows = (list || []).filter((row) => row.quantity > 0);
  return rows.length ? rows.map((row) => `${formatCount(row.quantity)} ${row.unit}`).join(' · ') : empty;
}

/** "2 Dec" in Indian time. */
export function formatEta(value: unknown): string {
  if (!value) return '';
  const date = new Date(value as any);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

export type WaitingSupply = {
  demandId: string;
  demandStatus: string;
  /** Base units (pieces for a boxed tile) still to come for this slice. */
  baseQuantity: number;
  onPo: boolean;
  purchaseOrderId: string | null;
  poNumber: string | null;
  poStatus: string | null;
  expectedDate: Date | string | null;
};

/**
 * What each waiting order line is waiting for: its open purchase demands and the
 * purchase orders they are on. Three queries however many lines there are.
 * Returns salesOrderLineId -> slices (a demand split over two POs gives two slices;
 * the part not yet on any PO is its own slice).
 */
export async function loadWaitingSupply(
  prisma: any,
  orderIds: string[],
  lines: Array<{ id: string; salesOrderId: string; lineKey?: string | null; productId?: string | null }>,
): Promise<Map<string, WaitingSupply[]>> {
  const result = new Map<string, WaitingSupply[]>();
  if (!orderIds.length || !lines.length) return result;
  const demands: any[] = await prisma.purchaseDemand.findMany({
    where: { sourceOrderId: { in: orderIds }, status: { in: ACTIVE_DEMAND_STATUSES } },
    select: { id: true, sourceOrderId: true, sourceLineKey: true, sourceReservationId: true, productId: true, quantity: true, orderedQuantity: true, receivedQuantity: true, status: true, expectedDate: true, metadata: true },
    orderBy: { createdAt: 'asc' },
  });
  if (!demands.length) return result;
  const reservationIds = demands.map((row) => row.sourceReservationId).filter(Boolean) as string[];
  const demandIds = demands.map((row) => row.id) as string[];
  const [reservations, poLines]: [any[], any[]] = await Promise.all([
    reservationIds.length ? prisma.reservation.findMany({ where: { id: { in: reservationIds } }, select: { id: true, salesOrderLineId: true } }) : [],
    prisma.purchaseOrderLine.findMany({
      where: { purchaseDemandId: { in: demandIds }, status: { not: 'cancelled' } },
      select: { id: true, purchaseOrderId: true, purchaseDemandId: true, orderedQuantity: true, receivedQuantity: true, cancelledQuantity: true },
    }),
  ]);
  const poIds = Array.from(new Set(poLines.map((row) => row.purchaseOrderId))) as string[];
  const orders: any[] = poIds.length
    ? await prisma.purchaseOrder.findMany({ where: { id: { in: poIds }, status: { notIn: ['cancelled', 'closed'] } }, select: { id: true, poNumber: true, status: true, expectedDate: true } })
    : [];
  const poById = new Map(orders.map((row) => [row.id, row]));
  const lineByReservation = new Map(reservations.map((row) => [row.id, row.salesOrderLineId]));
  const poLinesByDemand = new Map<string, any[]>();
  for (const row of poLines) poLinesByDemand.set(row.purchaseDemandId, [...(poLinesByDemand.get(row.purchaseDemandId) || []), row]);
  const linesByOrder = new Map<string, any[]>();
  for (const line of lines) linesByOrder.set(line.salesOrderId, [...(linesByOrder.get(line.salesOrderId) || []), line]);

  for (const demand of demands) {
    const orderLines = linesByOrder.get(demand.sourceOrderId) || [];
    const lineId = (demand.sourceReservationId && lineByReservation.get(demand.sourceReservationId))
      || String((demand.metadata as any)?.salesOrderLineId || '')
      || orderLines.find((line) => line.lineKey && line.lineKey === demand.sourceLineKey)?.id
      || orderLines.find((line) => line.productId && line.productId === demand.productId)?.id
      || '';
    if (!lineId || !orderLines.some((line) => line.id === lineId)) continue;
    // quantity counts what already came in (common/demand-status.ts): the rest is still to come.
    const remaining = demandStillToCome(demand);
    let covered = 0;
    const slices: WaitingSupply[] = [];
    for (const poLine of poLinesByDemand.get(demand.id) || []) {
      const po = poById.get(poLine.purchaseOrderId);
      if (!po) continue;
      const left = Math.max(0, Number(poLine.orderedQuantity || 0) - Number(poLine.receivedQuantity || 0) - Number(poLine.cancelledQuantity || 0));
      if (left <= 0) continue;
      covered += left;
      slices.push({ demandId: demand.id, demandStatus: demand.status, baseQuantity: left, onPo: true, purchaseOrderId: po.id, poNumber: po.poNumber, poStatus: po.status, expectedDate: po.expectedDate || demand.expectedDate || null });
    }
    const uncovered = Math.max(0, remaining - covered);
    if (uncovered > 0 || !slices.length) {
      slices.push({ demandId: demand.id, demandStatus: demand.status, baseQuantity: uncovered || remaining, onPo: false, purchaseOrderId: null, poNumber: null, poStatus: null, expectedDate: demand.expectedDate || null });
    }
    result.set(lineId, [...(result.get(lineId) || []), ...slices]);
  }
  return result;
}

/**
 * A line's supply, never more than it still waits for (base units): what is on a PO first, then the
 * part not on a PO. A demand on a PO keeps its quantity when stock from elsewhere filled part of the
 * line (common/demand-status.ts), so its PO can bring more than this line still needs.
 */
export function capSupplyToWaiting(slices: WaitingSupply[], waitingBase: number): WaitingSupply[] {
  if (!(waitingBase > 0)) return [];
  let left = waitingBase;
  const out: WaitingSupply[] = [];
  for (const slice of [...slices.filter((row) => row.onPo), ...slices.filter((row) => !row.onPo)]) {
    if (left <= 0) break;
    const quantity = Math.min(slice.baseQuantity, left);
    if (quantity <= 0) continue;
    out.push({ ...slice, baseQuantity: quantity });
    left -= quantity;
  }
  return out;
}

/** "PO/2026/0012, ETA 2 Dec" or "no purchase order yet"; several POs are joined with " · ". */
export function waitingDetail(slices: WaitingSupply[]): string {
  if (!slices.length) return '';
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const slice of slices) {
    if (!slice.onPo) continue;
    const key = `${slice.poNumber}|${slice.expectedDate || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const eta = formatEta(slice.expectedDate);
    parts.push(`${slice.poNumber}${eta ? `, ETA ${eta}` : ''}`);
  }
  if (slices.some((slice) => !slice.onPo)) parts.push(parts.length ? 'rest not on a PO yet' : 'no purchase order yet');
  return parts.join(' · ');
}
