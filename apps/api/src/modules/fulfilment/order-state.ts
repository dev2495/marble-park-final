import { isAreaStock, stockFactor, tileBoxReading } from '../common/stock-units';
import { sellingText } from '../common/backorder-fill';
import { customerCounts } from '../common/customer-has';
import { UnitQuantity, addToUnits, capSupplyToWaiting, loadWaitingSupply, unitLabel, type WaitingSupply } from './order-readings';
import { loadOrderMoney, type OrderMoney } from '../receivables/order-money';

// One reading of "where is this order's stock": what is held and ready, what is on a pick,
// on a challan, on the road, delivered, returned and still waiting. Worked out for many
// orders at once (a fixed number of queries), in each line's own selling unit.
// The order page, the next-step button and the order book all read from here.

const n = (value: unknown) => Number(value || 0);
const round = (value: number) => Number(value.toFixed(3));

/** Pick lists that still hold their lines. */
export const OPEN_PICK_LISTS = ['ready', 'picking', 'picked', 'partial_packed', 'packed', 'completed', 'challan_created'];
/** Not yet packed: the floor still has to pick or pack. */
const PICK_STAGE = ['ready', 'picking', 'picked', 'partial_packed'];
/** Packed and waiting for a challan. */
const CHALLAN_STAGE = ['packed', 'completed'];
const DEAD_PICK_LINE = ['dispatched', 'cancelled', 'returned'];

export type LineState = {
  line: any;
  product: any | null;
  factor: number;
  unit: string;
  /** Selling units. */
  ordered: number;
  /** Held for this line and not yet on a pick list. */
  ready: number;
  /** On an open pick list (picked, packed or waiting to be picked), not yet sent. */
  picked: number;
  /** Still to pick: held stock not on a list plus what is on a list but not packed. */
  toPick: number;
  /** Packed (or special-order goods received) and not yet on a challan. */
  toChallan: number;
  /** On a challan that has not left. */
  awaitingSend: number;
  /** Out for delivery. */
  inTransit: number;
  /** Delivery failed, goods still counted as sent. */
  failedOut: number;
  sent: number;
  delivered: number;
  returned: number;
  /** Pieces sent, as staff say it, and the smallest quantity the line may be reduced to (common/customer-has.ts). */
  sentText: string;
  lowestQuantity: number;
  /** Base units the customer has now: an order with any of these cannot be cancelled. */
  withCustomer: number;
  waiting: number;
  /** What each lot holds for this line, not yet picked (selling units). */
  holds: Array<{ lotId: string; lotNumber: string | null; locationId: string; locationName: string | null; locationCode: string | null; quantity: number; pieces: number; reservationId: string | null }>;
  /** Open pick rows for this line. */
  picks: Array<{ pickLineId: string; pickListId: string; pickNumber: string; pickStatus: string; lotNumber: string | null; locationName: string | null; quantity: number; picked: number; packed: number }>;
  supply: WaitingSupply[];
};

export type OrderState = {
  order: any;
  lines: LineState[];
  challans: any[];
  dispatchLines: any[];
  creditNoteTotal: number;
  /** Balance due, from the one money reading (receivables/order-money.ts). */
  due: number;
  money: OrderMoney | null;
};

function sumUnits(lines: LineState[], pick: (line: LineState) => number): UnitQuantity[] {
  const list: UnitQuantity[] = [];
  for (const line of lines) addToUnits(list, line.line.unit, pick(line));
  return list;
}

export function orderTotals(state: OrderState) {
  const lines = state.lines;
  return {
    ordered: sumUnits(lines, (l) => l.ordered),
    ready: sumUnits(lines, (l) => l.ready),
    picked: sumUnits(lines, (l) => l.picked),
    toPick: sumUnits(lines, (l) => l.toPick),
    toChallan: sumUnits(lines, (l) => l.toChallan),
    awaitingSend: sumUnits(lines, (l) => l.awaitingSend),
    inTransit: sumUnits(lines, (l) => l.inTransit),
    sent: sumUnits(lines, (l) => l.sent),
    delivered: sumUnits(lines, (l) => l.delivered),
    returned: sumUnits(lines, (l) => l.returned),
    waiting: sumUnits(lines, (l) => l.waiting),
    leftToSend: sumUnits(lines, (l) => Math.max(0, l.ordered + l.returned - l.sent)),
  };
}

/** Same words as the order book and the dispatch register. */
export function fulfilmentStatusOf(state: OrderState): string {
  const status = String(state.order.status || 'open');
  if (status === 'cancelled') return 'cancelled';
  const sum = (pick: (l: LineState) => number) => state.lines.reduce((total, l) => total + pick(l), 0);
  const ordered = sum((l) => l.ordered);
  const delivered = sum((l) => l.delivered);
  const sent = sum((l) => l.sent);
  if (ordered <= 0) return status;
  if (delivered >= ordered) return 'delivered';
  if (sent >= ordered) return 'dispatched';
  if (sent > 0) return 'partial_dispatch';
  const ready = sum((l) => l.ready + l.picked);
  const waiting = sum((l) => l.waiting);
  if (ready > 0 && waiting > 0) return 'partial_ready';
  if (waiting > 0) return 'pending_inward';
  if (ready > 0) return 'ready_to_pick';
  return status;
}

export async function loadOrderStates(db: any, orderIds: string[]): Promise<Map<string, OrderState>> {
  const states = new Map<string, OrderState>();
  const ids = Array.from(new Set(orderIds.filter(Boolean)));
  if (!ids.length) return states;

  const [orders, lines, challans, dispatchLines, creditNotes]: any[] = await Promise.all([
    db.salesOrder.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, orderNumber: true, quoteId: true, leadId: true, customerId: true, ownerId: true, status: true, paymentMode: true, paymentStatus: true,
        paymentTerms: true, promisedDate: true, advanceAmount: true, totalAmount: true, charges: true, chargesTotal: true, channel: true, billTo: true, deliverComplete: true, notes: true, documents: true, architectName: true,
        createdAt: true, updatedAt: true,
      },
    }),
    db.salesOrderLine.findMany({ where: { salesOrderId: { in: ids } }, orderBy: [{ salesOrderId: 'asc' }, { lineNo: 'asc' }] }),
    db.dispatchChallan.findMany({ where: { salesOrderId: { in: ids } }, orderBy: { createdAt: 'asc' } }),
    db.dispatchLine.findMany({ where: { salesOrderId: { in: ids } }, orderBy: { createdAt: 'asc' } }),
    db.creditNote.groupBy({ by: ['salesOrderId'], where: { salesOrderId: { in: ids }, status: 'issued' }, _sum: { amount: true } }),
  ]);
  const lineIds = (lines as any[]).map((row) => row.id) as string[];
  const productIds = Array.from(new Set((lines as any[]).map((row) => row.productId).filter(Boolean))) as string[];
  const [products, lotReservations, pickLines, supply]: any[] = await Promise.all([
    productIds.length ? db.product.findMany({ where: { id: { in: productIds } }, select: { id: true, sku: true, name: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true } }) : [],
    lineIds.length
      ? db.lotReservation.findMany({
        where: { salesOrderLineId: { in: lineIds }, status: 'reserved', quantity: { gt: 0 } },
        include: { lot: { select: { id: true, lotNumber: true } }, location: { select: { id: true, name: true, code: true } } },
        orderBy: { reservedAt: 'asc' },
      })
      : [],
    lineIds.length
      ? db.pickLine.findMany({
        where: { salesOrderLineId: { in: lineIds }, status: { notIn: DEAD_PICK_LINE }, pickList: { status: { in: OPEN_PICK_LISTS } } },
        include: { pickList: { select: { id: true, pickNumber: true, status: true } }, lot: { select: { id: true, lotNumber: true } }, location: { select: { id: true, name: true, code: true } } },
        orderBy: { createdAt: 'asc' },
      })
      : [],
    loadWaitingSupply(db, ids, lines),
  ]);
  const moneyByOrder = await loadOrderMoney(db, ids);

  const productById = new Map((products as any[]).map((row) => [row.id, row]));
  const challanById = new Map((challans as any[]).map((row) => [row.id, row]));
  const group = (rows: any[], key: string) => {
    const map = new Map<string, any[]>();
    for (const row of rows) { const k = String(row[key] || ''); if (k) map.set(k, [...(map.get(k) || []), row]); }
    return map;
  };
  const holdsByLine = group(lotReservations, 'salesOrderLineId');
  const picksByLine = group(pickLines, 'salesOrderLineId');
  const dispatchByLine = group(dispatchLines, 'salesOrderLineId');
  const dispatchByPickLine = group(dispatchLines, 'pickLineId');
  const creditByOrder = new Map((creditNotes as any[]).map((row) => [row.salesOrderId, n(row._sum?.amount)]));
  const linesByOrder = group(lines, 'salesOrderId');
  const challansByOrder = group(challans, 'salesOrderId');
  const dispatchByOrder = group(dispatchLines, 'salesOrderId');

  for (const order of orders as any[]) {
    const lineStates: LineState[] = (linesByOrder.get(order.id) || []).map((line: any) => {
      const product = line.productId ? productById.get(line.productId) || null : null;
      const factor = product ? stockFactor(product) : 1;
      const toSell = (base: number) => round(base / factor);

      // Held stock per lot and location, less what is already on an open pick list.
      const held = new Map<string, any>();
      for (const row of holdsByLine.get(line.id) || []) {
        const key = `${row.lotId}:${row.locationId}`;
        const current = held.get(key);
        if (current) current.base += n(row.quantity);
        else held.set(key, { key, base: n(row.quantity), lotId: row.lotId, locationId: row.locationId, lotNumber: row.lot?.lotNumber || null, locationName: row.location?.name || null, locationCode: row.location?.code || null, reservationId: row.reservationId || null });
      }
      const onPickByKey = new Map<string, number>();
      let onPickBase = 0; let pickStageBase = 0; let toChallanBase = 0;
      const picks: LineState['picks'] = [];
      for (const pick of picksByLine.get(line.id) || []) {
        const sentRows = (dispatchByPickLine.get(pick.id) || []).filter((row) => ['dispatched', 'delivered'].includes(row.status));
        const sentBase = sentRows.reduce((sum, row) => sum + n(row.dispatchedQuantity), 0);
        const remaining = Math.max(0, n(pick.requestedQuantity) - sentBase);
        if (remaining <= 0) continue;
        const key = `${pick.lotId}:${pick.locationId}`;
        onPickByKey.set(key, (onPickByKey.get(key) || 0) + remaining);
        onPickBase += remaining;
        if (PICK_STAGE.includes(pick.pickList.status)) pickStageBase += remaining;
        if (CHALLAN_STAGE.includes(pick.pickList.status)) {
          const onChallans = (dispatchByPickLine.get(pick.id) || []).filter((row) => !['cancelled', 'returned'].includes(row.status)).reduce((sum, row) => sum + n(row.packedQuantity), 0);
          toChallanBase += Math.max(0, n(pick.packedQuantity) - onChallans);
        }
        picks.push({
          pickLineId: pick.id, pickListId: pick.pickListId, pickNumber: pick.pickList.pickNumber, pickStatus: pick.pickList.status,
          lotNumber: pick.lot?.lotNumber || null, locationName: pick.location?.name || null,
          quantity: toSell(remaining), picked: toSell(n(pick.pickedQuantity)), packed: toSell(n(pick.packedQuantity)),
        });
      }
      const holds: LineState['holds'] = [];
      let readyBase = 0;
      for (const row of held.values()) {
        const free = Math.max(0, row.base - (onPickByKey.get(row.key) || 0));
        if (free <= 0) continue;
        readyBase += free;
        holds.push({ lotId: row.lotId, lotNumber: row.lotNumber, locationId: row.locationId, locationName: row.locationName, locationCode: row.locationCode, quantity: toSell(free), pieces: isAreaStock(product) ? toSell(free) : free, reservationId: row.reservationId });
      }

      const lineDispatch = dispatchByLine.get(line.id) || [];
      const awaitingBase = lineDispatch.filter((row) => row.status === 'packed' && challanById.get(row.challanId)?.status === 'pending').reduce((sum, row) => sum + n(row.packedQuantity), 0);
      const inTransitBase = lineDispatch.filter((row) => row.status === 'dispatched').reduce((sum, row) => sum + n(row.dispatchedQuantity), 0);
      const failedBase = lineDispatch.filter((row) => row.status === 'failed_delivery').reduce((sum, row) => sum + n(row.dispatchedQuantity), 0);

      let ready = toSell(readyBase);
      let toPick = ready + toSell(pickStageBase);
      let toChallan = toSell(toChallanBase);
      if (!line.productId) {
        // Special-order goods have no lot and no pick list: received goods go straight on a challan.
        ready = Math.max(0, n(line.allocatedQuantity) - toSell(awaitingBase));
        toPick = 0;
        toChallan = ready;
      } else if (!held.size && n(line.reservedQuantity) > 0) {
        // Older order with no lot rows: fall back to the line's own held count.
        ready = Math.max(0, n(line.reservedQuantity) - toSell(onPickBase));
        toPick = ready + toSell(pickStageBase);
      }
      const counts = customerCounts(line, lineDispatch, product);
      return {
        line, product, factor, unit: unitLabel(line.unit),
        sentText: product ? sellingText(product, counts.sent) : `${counts.sent} ${unitLabel(line.unit)}`, lowestQuantity: counts.lowest, withCustomer: counts.withCustomer,
        ordered: n(line.orderedQuantity), ready, picked: toSell(onPickBase), toPick, toChallan,
        awaitingSend: toSell(awaitingBase), inTransit: toSell(inTransitBase), failedOut: toSell(failedBase),
        sent: n(line.dispatchedQuantity), delivered: n(line.deliveredQuantity), returned: n(line.returnedQuantity), waiting: n(line.backorderedQuantity),
        holds, picks, supply: capSupplyToWaiting(supply.get(line.id) || [], Math.round(n(line.backorderedQuantity) * factor)),
      } as LineState;
    });
    const creditNoteTotal = creditByOrder.get(order.id) || 0;
    const money = moneyByOrder.get(order.id) || null;
    const due = money ? money.balance : 0;
    states.set(order.id, {
      order, lines: lineStates, challans: challansByOrder.get(order.id) || [], dispatchLines: dispatchByOrder.get(order.id) || [], creditNoteTotal, due, money,
    });
  }
  return states;
}

/** Piece counts and unit words a line needs on screen ("Box", pieces per box, sold by). */
export function lineReading(state: LineState) {
  return {
    unit: state.line.unit,
    unitLabel: state.unit,
    piecesPerUnit: state.factor,
    ...tileBoxReading(state.product),
  };
}
