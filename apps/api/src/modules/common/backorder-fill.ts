import { readQty } from './stone-view';
import { ulid } from 'ulid';
import { noteBookingTx } from './stock-bookings';
import { reservableLotQuantityTx, reserveAvailableLotsTx } from './lot-allocation';
import { syncSalesOrderLinesForQuoteTx } from './stock-posting';
import { isAreaStock, stockFactor, tidyQuantity, toSellingQtyCeil, toSellingQtyFloor } from './stock-units';
import { areaText } from '@marble-park/pricing-contract/box-quantity';
import { TERMINAL_DEMAND_STATUSES, activeDemandStatus, demandHasPartToOrder, demandOnPurchaseOrder, notOnPoQuantity } from './demand-status';

// One rule for "waiting orders get the stock that comes in". Every stock gain
// (goods receipt, customer return, count gain, opening stock, display piece
// back, failed delivery back) calls fillBackordersTx inside its own
// transaction, so a backorder never waits while the same item sits free.
//
// Order of filling (approved 29 Nov 2026, decision 2):
//   1. the order the receipt was bought for (PO line -> purchase demand -> reservation),
//   2. owed rows (stock was taken from them for another order),
//   3. earliest promise date (orders with none come after),
//   4. oldest.
// A waiting row takes what is free, not all-or-nothing. A tile sold by the box
// that may not be sold loose takes whole boxes only, unless that completes it.

/** Order statuses that will never take more stock (a delivered order has every line delivered). */
const DEAD_ORDER_STATUSES = new Set(['cancelled', 'closed', 'void', 'delivered']);
/** Quote statuses that will never take more stock (legacy rows with no order). */
const DEAD_QUOTE_STATUSES = new Set(['cancelled', 'closed', 'lost', 'expired', 'superseded', 'rejected']);

export type StockGainSource = 'goods_receipt' | 'customer_return' | 'stock_count' | 'opening_stock' | 'display_return' | 'stock_adjustment' | 'failed_delivery' | 'transfer_receipt' | 'order_cancelled' | 'allocation_rerun' | 'order_released';

const SOURCE_LABEL: Record<StockGainSource, string> = {
  goods_receipt: 'goods receipt',
  customer_return: 'customer return',
  stock_count: 'stock count',
  opening_stock: 'opening stock',
  display_return: 'display piece back in stock',
  stock_adjustment: 'stock adjustment',
  failed_delivery: 'goods back from a failed delivery',
  transfer_receipt: 'stock transfer received',
  order_cancelled: 'stock freed by a cancelled order',
  allocation_rerun: 'stock allocation re-run',
  order_released: 'stock released from another order',
};

export interface FillBackordersOptions {
  actorUserId?: string;
  source: StockGainSource;
  /** Waiting reservations to fill first, in this order: the order a purchase receipt was bought for. */
  preferReservationIds?: string[];
  /** The document that brought the stock in (GRN number, return number ...), for the order's history. */
  sourceDocumentNo?: string | null;
  /** Order lines that sit this run out: a line that just released its own stock must not take it straight back. */
  excludeSalesOrderLineIds?: string[];
  /**
   * A goods receipt against a purchase demand's own PO line: that demand and how many base units of
   * this stock came on its PO (not yet in its receivedQuantity while the fill runs). Those units fill
   * its PO part, never the part not on a PO yet.
   */
  incomingForDemand?: { demandId: string; quantity: number } | null;
}

/** One waiting row that received stock. Quantities in base units unless named selling. */
export interface BackorderFill {
  /** The waiting row (it keeps its id, so a purchase demand still points at what is still waiting). */
  reservationId: string;
  /** The row that now holds the stock: the same row on a full fill, a new row split off on a part fill. */
  heldReservationId: string;
  quantity: number;
  remainingQuantity: number;
  completed: boolean;
  /** The receipt was bought for this order. */
  preferred: boolean;
  salesOrderId: string | null;
  salesOrderLineId: string;
  orderNumber: string;
  productId: string;
  sku: string;
  /** Selling units (boxes for a boxed tile), whole boxes unless the fill completed a loose remainder. */
  sellingQuantity: number;
  unit: string;
  /** "100 of 200 Box" on a part fill, "200 Box" on a full one. */
  text: string;
  /** What still waits on the row ("" when completed). */
  remainingText: string;
}

export interface WaitingBackorder { reservation: any; salesOrder: any | null; quote: any | null; preferred: boolean }

/**
 * Base units a waiting row can take now: all of it when the free stock covers it,
 * else what is free. A boxed tile (more than one piece a box) that may not be sold
 * loose takes whole boxes only, unless that completes the row.
 */
export function fillableQuantity(product: any, waiting: number, free: number): number {
  const want = Math.max(0, Math.trunc(Number(waiting || 0)));
  const have = Math.max(0, Math.trunc(Number(free || 0)));
  if (want <= 0 || have <= 0) return 0;
  if (have >= want) return want;
  const factor = stockFactor(product);
  if (factor > 1 && !product?.allowLoose && !isAreaStock(product)) return Math.floor(have / factor) * factor;
  return have;
}

function unitLabel(unit: unknown): string {
  const value = String(unit || 'PC').trim().toUpperCase();
  if (value === 'SQFT') return 'sq ft';
  if (value === 'BOX') return 'Box';
  if (value === 'PC' || value === 'PCS' || value === 'PIECE') return 'pc';
  return value.charAt(0) + value.slice(1).toLowerCase();
}

/** The selling unit of a product, as order lines count it ("Box" for a boxed tile). */
export function sellingUnitLabel(product: any): string {
  return unitLabel(stockFactor(product) > 1 ? (product?.unit || 'BOX') : (product?.unit || product?.baseUom || 'PC'));
}

/** "100 Box", "9 Box + 7 pc" for a boxed tile; "5 pc" otherwise. Base units in. */
export function sellingText(product: any, baseQty: unknown): string {
  const base = Math.max(0, Math.trunc(Number(baseQty || 0)));
  const factor = stockFactor(product);
  if (isAreaStock(product)) return `${areaText(base / factor)} sq ft`;
  const unit = sellingUnitLabel(product);
  if (factor <= 1) return `${base} ${unit}`;
  const boxes = Math.floor(base / factor);
  const loose = base - boxes * factor;
  return loose ? `${boxes} ${unit} + ${loose} pc` : `${boxes} ${unit}`;
}

/** Selling units for a base quantity: exact when it is whole, else whole units rounded down. */
export function sellingQuantity(product: any, baseQty: unknown): number {
  const base = Math.max(0, Math.trunc(Number(baseQty || 0)));
  const factor = stockFactor(product);
  return base % factor === 0 ? base / factor : toSellingQtyFloor(product, base);
}

/** "100 of 200 Box" (falls back to "9 Box + 7 pc of 10 Box" when a side has loose pieces). */
function ofText(product: any, part: number, whole: number): string {
  const a = sellingText(product, part);
  const b = sellingText(product, whole);
  const unit = sellingUnitLabel(product);
  if (!a.includes('+') && !b.includes('+') && a.endsWith(` ${unit}`)) return `${a.slice(0, -unit.length - 1)} of ${b}`;
  return `${a} of ${b}`;
}

function time(value: unknown): number | null {
  if (!value) return null;
  const at = new Date(value as any).getTime();
  return Number.isFinite(at) ? at : null;
}

/**
 * Live waiting rows of one product, in fill order. Skips rows whose order or quote
 * will never take stock again and legacy rows with no order line (they cannot hold lots).
 */
export async function waitingBackordersTx(tx: any, productId: string, preferReservationIds: string[] = [], excludeSalesOrderLineIds: string[] = []): Promise<WaitingBackorder[]> {
  if (!productId) return [];
  return (await waitingBackordersByProductTx(tx, [productId], preferReservationIds, excludeSalesOrderLineIds)).get(productId) || [];
}

/** The same for many products at once (three queries however many products): productId -> rows in fill order. */
export async function waitingBackordersByProductTx(tx: any, productIds: string[], preferReservationIds: string[] = [], excludeSalesOrderLineIds: string[] = []): Promise<Map<string, WaitingBackorder[]>> {
  const result = new Map<string, WaitingBackorder[]>();
  const ids = Array.from(new Set((productIds || []).filter(Boolean)));
  if (!ids.length) return result;
  const excluded = excludeSalesOrderLineIds.filter(Boolean);
  // No .catch on queries here: this runs inside the posting's transaction, and a failed
  // statement aborts it, so the real error must reach the caller.
  const reservations = await tx.reservation.findMany({
    where: { productId: ids.length === 1 ? ids[0] : { in: ids }, status: 'backordered', quantity: { gt: 0 }, ...(excluded.length ? { NOT: { salesOrderLineId: { in: excluded } } } : {}) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (!reservations.length) return result;
  const orderIds = Array.from(new Set(reservations.map((row: any) => row.salesOrderId).filter(Boolean))) as string[];
  const quoteIds = Array.from(new Set(reservations.map((row: any) => row.quoteId).filter(Boolean))) as string[];
  const orders = orderIds.length ? await tx.salesOrder.findMany({ where: { id: { in: orderIds } } }) : [];
  const quotes = quoteIds.length ? await tx.quote.findMany({ where: { id: { in: quoteIds } } }) : [];
  const orderById = new Map((orders as any[]).map((row) => [row.id, row]));
  const quoteById = new Map((quotes as any[]).map((row) => [row.id, row]));
  const preferIndex = new Map(preferReservationIds.filter(Boolean).map((id, index) => [id, index]));

  for (const reservation of reservations as any[]) {
    const salesOrder = reservation.salesOrderId ? orderById.get(reservation.salesOrderId) || null : null;
    if (reservation.salesOrderId && (!salesOrder || DEAD_ORDER_STATUSES.has(String(salesOrder.status || '').toLowerCase()))) continue;
    const quote = reservation.quoteId ? quoteById.get(reservation.quoteId) || null : null;
    if (!salesOrder && (!quote || DEAD_QUOTE_STATUSES.has(String(quote.status || '').toLowerCase()))) continue;
    // A legacy backorder with no order line cannot hold lots; leave it rather than fail the whole posting.
    if (!reservation.salesOrderLineId) continue;
    const rows = result.get(reservation.productId) || [];
    rows.push({ reservation, salesOrder, quote, preferred: preferIndex.has(reservation.id) });
    result.set(reservation.productId, rows);
  }
  const fillOrder = (left: WaitingBackorder, right: WaitingBackorder) => {
    const leftPrefer = preferIndex.has(left.reservation.id) ? preferIndex.get(left.reservation.id)! : Number.MAX_SAFE_INTEGER;
    const rightPrefer = preferIndex.has(right.reservation.id) ? preferIndex.get(right.reservation.id)! : Number.MAX_SAFE_INTEGER;
    if (leftPrefer !== rightPrefer) return leftPrefer - rightPrefer;
    const owed = Number(Boolean(right.reservation.owed)) - Number(Boolean(left.reservation.owed));
    if (owed) return owed;
    const leftPromise = time(left.salesOrder?.promisedDate);
    const rightPromise = time(right.salesOrder?.promisedDate);
    if (leftPromise !== rightPromise) {
      if (leftPromise === null) return 1;
      if (rightPromise === null) return -1;
      return leftPromise - rightPromise;
    }
    const created = (time(left.reservation.createdAt) || 0) - (time(right.reservation.createdAt) || 0);
    return created || String(left.reservation.id).localeCompare(String(right.reservation.id));
  };
  for (const rows of result.values()) rows.sort(fillOrder);
  return result;
}

/**
 * A purchase demand is `allocated` only when its order holds all of it. A part fill keeps the
 * status and adds to metadata.allocatedQuantity (base units, information only). The meaning of
 * the demand quantities is written once in demand-status.ts.
 */
async function recordDemandFillTx(tx: any, args: { reservationId: string; quantity: number; remaining: number; completed: boolean; source: StockGainSource; sourceDocumentNo?: string | null; heldReservationId: string; incomingForDemand?: { demandId: string; quantity: number } | null }) {
  const demands = await tx.purchaseDemand.findMany({
    // A closed or cancelled demand is finished and never moves again.
    where: { sourceReservationId: args.reservationId, status: { notIn: TERMINAL_DEMAND_STATUSES } },
  });
  for (const demand of demands as any[]) {
    const metadata = demand.metadata && typeof demand.metadata === 'object' && !Array.isArray(demand.metadata) ? demand.metadata : {};
    // Not on a purchase order: buy only what the row still waits for (a PO raised from it orders
    // quantity − received), or the shop buys twice. On a PO it stays: those goods are coming and
    // go to the next waiting order by the usual rule. Part on a PO: only the part not on a PO shrinks.
    // Stock arriving on this demand's own PO counts as already received while it is weighed here.
    const incoming = args.incomingForDemand?.demandId === demand.id ? Math.max(0, Number(args.incomingForDemand?.quantity || 0)) : 0;
    const weighed = incoming > 0 ? { ...demand, receivedQuantity: Number(demand.receivedQuantity || 0) + incoming } : demand;
    const nextQuantity = notOnPoQuantity(weighed, args.remaining);
    const shrunk = !args.completed && demandHasPartToOrder(weighed) && nextQuantity !== Number(demand.quantity || 0)
      ? { quantity: nextQuantity }
      : {};
    // A part-on-PO demand whose part to order is now nothing reads as wholly on its PO(s).
    const covered = shrunk.quantity !== undefined && String(demand.status) === 'open' && demandOnPurchaseOrder(demand)
      ? activeDemandStatus({ ...demand, quantity: shrunk.quantity })
      : null;
    await tx.purchaseDemand.update({
      where: { id: demand.id },
      data: {
        ...(args.completed ? { status: 'allocated' } : covered && covered !== demand.status ? { status: covered } : {}),
        ...shrunk,
        metadata: {
          ...metadata,
          ...(shrunk.quantity !== undefined && metadata.originalQuantity === undefined ? { originalQuantity: Number(demand.quantity || 0) } : {}),
          allocatedQuantity: Number(metadata.allocatedQuantity || 0) + args.quantity,
          lastAllocation: {
            quantity: args.quantity, completed: args.completed, source: args.source,
            documentNo: args.sourceDocumentNo || null, reservationId: args.heldReservationId, at: new Date().toISOString(),
          },
        },
        updatedAt: new Date(),
      },
    });
  }
}

/**
 * Reserves newly free stock of one product for its waiting backorders, in the
 * order above. Fills partly when the stock does not cover a row: the filled part
 * becomes a new `reserved` row (metadata.splitFrom = the waiting row) and the
 * waiting row keeps its id with the rest. Returns one entry per row that got stock.
 */
export async function fillBackordersTx(tx: any, productId: string, options: FillBackordersOptions): Promise<BackorderFill[]> {
  const filled: BackorderFill[] = [];
  if (!productId) return filled;
  const waiting = await waitingBackordersTx(tx, productId, options.preferReservationIds || [], options.excludeSalesOrderLineIds || []);
  if (!waiting.length) return filled;
  let free = await reservableLotQuantityTx(tx, productId);
  if (free <= 0) return filled;
  const product = await tx.product.findUnique({ where: { id: productId } });
  const actorUserId = options.actorUserId || 'system';
  const sourceLabel = SOURCE_LABEL[options.source] || 'stock gain';
  const sourceText = options.sourceDocumentNo ? `${sourceLabel} ${options.sourceDocumentNo}` : sourceLabel;
  const sku = product?.sku || 'Item';
  const unit = sellingUnitLabel(product);

  for (const { reservation, salesOrder, quote, preferred } of waiting) {
    if (free <= 0) break;
    const waitingQty = Math.trunc(Number(reservation.quantity || 0));
    const quantity = fillableQuantity(product, waitingQty, free);
    // Less than one whole box free for a box-only tile: a smaller loose remainder behind it may still fit.
    if (quantity <= 0) continue;
    const completed = quantity >= waitingQty;
    const remaining = Math.max(0, waitingQty - quantity);
    const orderNumber = salesOrder?.orderNumber || quote?.quoteNumber || reservation.quoteId || reservation.id;
    let heldReservationId = reservation.id;

    if (completed) {
      const allocations = await reserveAvailableLotsTx(tx, {
        reservationId: reservation.id, salesOrderLineId: reservation.salesOrderLineId,
        productId, quantity, actorUserId, quoteId: reservation.quoteId, orderNumber,
      });
      await tx.reservation.update({
        where: { id: reservation.id },
        data: {
          status: 'reserved',
          locationId: new Set(allocations.map((row: any) => row.locationId)).size === 1 ? allocations[0].locationId : null,
          updatedAt: new Date(),
        },
      });
    } else {
      heldReservationId = ulid();
      await tx.reservation.create({
        data: {
          id: heldReservationId, quoteId: reservation.quoteId || null, salesOrderId: reservation.salesOrderId || null,
          salesOrderLineId: reservation.salesOrderLineId, productId, quantity, status: 'reserved',
          metadata: { splitFrom: reservation.id, source: options.source, sourceDocumentNo: options.sourceDocumentNo || null },
          updatedAt: new Date(),
        },
      });
      const allocations = await reserveAvailableLotsTx(tx, {
        reservationId: heldReservationId, salesOrderLineId: reservation.salesOrderLineId,
        productId, quantity, actorUserId, quoteId: reservation.quoteId, orderNumber,
      });
      await tx.reservation.update({
        where: { id: heldReservationId },
        data: { locationId: new Set(allocations.map((row: any) => row.locationId)).size === 1 ? allocations[0].locationId : null, updatedAt: new Date() },
      });
      await tx.reservation.update({ where: { id: reservation.id }, data: { quantity: remaining, updatedAt: new Date() } });
    }
    free -= quantity;
    await recordDemandFillTx(tx, { reservationId: reservation.id, quantity, remaining, completed, source: options.source, sourceDocumentNo: options.sourceDocumentNo, heldReservationId, incomingForDemand: options.incomingForDemand });
    if (reservation.quoteId) {
      await syncSalesOrderLinesForQuoteTx(tx, reservation.quoteId);
    } else {
      await refreshOrderLineStockTx(tx, reservation.salesOrderLineId, product);
    }

    // Goods bought for this very order come through the inward list, not the daily bookings.
    if (!(options.source === 'goods_receipt' && preferred)) {
      await noteBookingTx(tx, { salesOrderLineId: reservation.salesOrderLineId, delta: quantity, actorUserId, reason: `Held from ${sourceLabel}` });
    }

    const text = completed ? sellingText(product, quantity) : ofText(product, quantity, waitingQty);
    const remainingText = sellingText(product, remaining);
    const fill: BackorderFill = {
      reservationId: reservation.id, heldReservationId, quantity, remainingQuantity: remaining, completed, preferred,
      salesOrderId: salesOrder?.id || null, salesOrderLineId: reservation.salesOrderLineId, orderNumber, productId, sku,
      sellingQuantity: sellingQuantity(product, quantity), unit, text, remainingText: completed ? '' : remainingText,
    };
    filled.push(fill);

    const leadId = quote?.leadId || salesOrder?.leadId || null;
    if (leadId) {
      await tx.activity.create({
        data: {
          id: ulid(), leadId, quoteId: quote?.id || null, userId: quote?.ownerId || salesOrder?.ownerId, type: 'stock_ready',
          message: completed
            ? `${sku} came in (${sourceText}): ${text} reserved for ${orderNumber}, ready for dispatch.`
            : `${sku} came in (${sourceText}): ${text} reserved for ${orderNumber}; ${remainingText} still waiting.`,
        },
      });
    }
    const ownerId = quote?.ownerId || salesOrder?.ownerId || null;
    const entity = salesOrder ? { entityType: 'SalesOrder', entityId: salesOrder.id } : { entityType: 'Quote', entityId: quote?.id };
    const notificationMetadata = {
      productId, quoteId: quote?.id || null, salesOrderId: salesOrder?.id || null, salesOrderLineId: reservation.salesOrderLineId,
      source: options.source, quantity: fill.sellingQuantity, unit, completed, sourceDocumentNo: options.sourceDocumentNo || null,
    };
    await tx.notification.createMany({
      data: [
        ...(ownerId ? [{
          id: ulid(), title: completed ? 'Backorder item reserved' : 'Part of a backorder reserved',
          message: completed
            ? `${sku} has come in for ${orderNumber}: ${text} reserved.`
            : `${sku} has come in for ${orderNumber}: ${text} reserved, ${remainingText} still waiting.`,
          type: 'stock_ready', ...entity,
          href: salesOrder ? `/dashboard/orders/${salesOrder.id}` : quote?.leadId ? `/dashboard/leads/${quote.leadId}` : '/dashboard/orders',
          targetUserId: ownerId,
          metadata: notificationMetadata,
        }] : []),
        {
          id: ulid(), title: 'Pending dispatch item ready',
          message: `${sku}: ${text} is in stock and reserved for ${orderNumber}. ${completed ? 'The rest of the order' : 'This part'} can go: see Dispatch, Ready to send.`,
          type: 'stock_ready', ...entity,
          href: '/dashboard/dispatch', targetRole: 'dispatch_ops',
          metadata: notificationMetadata,
        },
      ],
    });
    await tx.auditEvent.create({
      data: {
        id: ulid(), actorUserId, action: 'order.stock_filled', ...entity,
        summary: completed
          ? `${text} of ${sku} reserved for ${orderNumber} from ${sourceText}${preferred ? ' (bought for this order)' : ''}.`
          : `${text} of ${sku} reserved for ${orderNumber} from ${sourceText}${preferred ? ' (bought for this order)' : ''}; ${remainingText} still waiting.`,
        metadata: {
          salesOrderId: salesOrder?.id || null, salesOrderLineId: reservation.salesOrderLineId, quoteId: quote?.id || null,
          productId, sku, quantity: fill.sellingQuantity, unit, baseQuantity: readQty(product, quantity), remainingBaseQuantity: readQty(product, remaining),
          remainingQuantity: toSellingQtyCeil(product, remaining), completed, preferred,
          source: options.source, ...(options.source === 'goods_receipt' && options.sourceDocumentNo ? { grnNumber: options.sourceDocumentNo } : {}),
          sourceDocumentNo: options.sourceDocumentNo || null, reservationId: reservation.id, heldReservationId,
        },
      },
    });
  }
  return filled;
}

/** Fills backorders for every product that just gained stock, once each. */
export async function fillBackordersForProductsTx(tx: any, productIds: Array<string | null | undefined>, options: FillBackordersOptions): Promise<BackorderFill[]> {
  const unique = Array.from(new Set(productIds.map((id) => String(id || '').trim()).filter(Boolean)));
  const filled: BackorderFill[] = [];
  for (const productId of unique) filled.push(...await fillBackordersTx(tx, productId, options));
  return filled;
}

/**
 * Recomputes reserved and backordered selling units on one order line from its
 * reservations (base units). Used for direct orders, which have no quote to sync.
 */
export async function refreshOrderLineStockTx(tx: any, salesOrderLineId: string, product?: any) {
  if (!salesOrderLineId) return;
  const orderLine = await tx.salesOrderLine.findUnique({ where: { id: salesOrderLineId } });
  if (!orderLine) return;
  const stockProduct = product || (orderLine.productId ? await tx.product.findUnique({ where: { id: orderLine.productId } }) : null);
  const siblings = await tx.reservation.findMany({ where: { salesOrderLineId }, select: { quantity: true, status: true } });
  const reservedBase = siblings.filter((row: any) => row.status === 'reserved').reduce((sum: number, row: any) => sum + Number(row.quantity || 0), 0);
  const backorderedBase = siblings.filter((row: any) => row.status === 'backordered').reduce((sum: number, row: any) => sum + Number(row.quantity || 0), 0);
  const ordered = Number(orderLine.orderedQuantity || 0);
  const outstanding = tidyQuantity(Math.max(0, ordered - Number(orderLine.dispatchedQuantity || 0)));
  const reservedQuantity = Math.min(outstanding, toSellingQtyFloor(stockProduct, reservedBase));
  const backorderedQuantity = Math.min(tidyQuantity(Math.max(0, outstanding - reservedQuantity)), toSellingQtyCeil(stockProduct, backorderedBase));
  const dispatched = Number(orderLine.dispatchedQuantity || 0);
  const delivered = Number(orderLine.deliveredQuantity || 0);
  const status = ordered > 0 && delivered >= ordered ? 'delivered'
    : ordered > 0 && dispatched >= ordered ? 'dispatched'
      : dispatched > 0 ? 'partial_dispatched'
        : backorderedQuantity > 0 ? (reservedQuantity > 0 ? 'partial_ready' : 'backordered')
          : reservedQuantity > 0 ? 'reserved' : orderLine.status;
  await tx.salesOrderLine.update({
    where: { id: salesOrderLineId },
    data: { reservedQuantity, backorderedQuantity, status, updatedAt: new Date() },
  });
}
