import { refreshCommissionTx } from '../common/commission';
import { noteBookingTx } from '../common/stock-bookings';
import { readQty } from '../common/stone-view';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { documentParty } from '@marble-park/pricing-contract/document-party';
import { PrismaService } from '../prisma/prisma.service';
import { fillBackordersTx, refreshOrderLineStockTx, sellingText, sellingUnitLabel, type BackorderFill } from '../common/backorder-fill';
import { applyLotStockPostingTx } from '../common/lot-stock-posting';
import { refuseDueOnCounterSale } from '../common/counter-orders';
import { reservableLotQuantityTx, reserveAvailableLotsTx } from '../common/lot-allocation';
import { assertOneOffOrderStockTx } from '../common/one-off';
import { assertCustomerCreditAvailableTx } from '../receivables/credit-position';
import { normalizeJsonLines, quoteLineKey, syncSalesOrderLinesForQuoteTx } from '../common/stock-posting';
import { isAreaStock, stockFactor, toBaseQty, toSellingQtyCeil, toSellingQtyFloor } from '../common/stock-units';
import { sellingQuantityOf } from '../common/whole-quantity';
import { customerCounts } from '../common/customer-has';
import { ACTIVE_DEMAND_STATUSES, TERMINAL_DEMAND_STATUSES, activeDemandStatus, demandNotOnPoQuantity, demandOnPoQuantity, demandOnPurchaseOrder, notOnPoQuantity, quantityToBuy } from '../common/demand-status';
import { commercialTotalsFromLines, priceQuoteLines } from '../common/pricing';
import { withSerializableRetry } from '../common/serializable-retry';
import { refreshOrderFulfilmentStatusTx } from '../common/order-fulfilment-status';
import { OPEN_PICK_LISTS } from './order-state';
import { loadOrderMoney, storedPaymentStatusTx } from '../receivables/order-money';
import { addMoney, parseCharges } from '../common/charges';
import { cleanShade, compareShades, shadeText } from '../common/shade';
import { readOptionalReason, readReason, saveReasonUse } from '../reasons/reasons';

// Changes to an order after it is placed (plan section 5, decisions 1, 3 and 6):
//  - move held stock from one order line to another (the same lots move, the first order is owed),
//  - release held stock back to the shelf (it goes to other waiting orders by the standard rule),
//  - reduce or cancel one order line (waiting quantity first, then held stock; money scales),
//  - increase one order line (free stock first, the rest waits; same rate),
//  - deliver-complete-only flag, batch-mix warnings, and who holds stock of an item.
// Every change runs in one Serializable transaction, writes an AuditEvent on each order it
// touches and tells the order's salesperson and the owner. Stock counts base units
// (pieces for a boxed tile); order lines count selling units (boxes).

const n = (value: unknown) => Number(value || 0);
/** Orders that will never move stock again. */
const DEAD_ORDER_STATUSES = new Set(['cancelled', 'closed', 'void', 'delivered']);
const DEAD_PICK_LINE = ['dispatched', 'cancelled', 'returned'];
/** A backordered row set aside for one fill run, so a released line does not take its own stock straight back. */
/** Money fields of an order line (JSON and row) that scale with the quantity. */
const LINE_MONEY_FIELDS = [
  'quoteDiscountAllocatedInclusive', 'taxableValue', 'taxAmount', 'grossLineTotal', 'lineTotal', 'total',
  'mrpValueInclusive', 'nrpValueInclusive', 'specialValueInclusive', 'baseDiscountFromMrpInclusive',
  'specialDiscountFromNrpInclusive', 'totalSavingFromMrpInclusive', 'taxableValueInclusive', 'taxAmountInclusive', 'grossLineTotalInclusive',
];

/** "27/11" in Indian time. */
export function promiseText(value: unknown): string {
  if (!value) return '';
  const date = new Date(value as any);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Kolkata' });
}

function money(value: number) {
  return `₹${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function meta(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as any) } : {};
}

/** A whole, positive quantity in the line's selling unit, as base units. */
function sellingToBase(product: any, value: unknown, sku: string, allowZero = false): { selling: number; base: number } {
  const selling = Number(value);
  if (!Number.isFinite(selling) || selling < 0 || (!allowZero && selling <= 0)) throw new BadRequestException(`Enter a quantity for ${sku} greater than zero.`);
  if (isAreaStock(product)) {
    const sqft = sellingQuantityOf(selling, product, 'SQFT', sku);
    return { selling: sqft, base: toBaseQty(product, sqft) };
  }
  if (!Number.isInteger(selling)) throw new BadRequestException(`${sku}: whole numbers only (${selling} is not).`);
  return { selling, base: toBaseQty(product, selling) };
}

function isLive(order: any) {
  return order && !DEAD_ORDER_STATUSES.has(String(order.status || '').toLowerCase());
}

async function actorNameTx(tx: any, userId: string) {
  if (!userId || userId === 'system') return 'System';
  const user = await tx.user.findUnique({ where: { id: userId }, select: { name: true } });
  return user?.name || 'A user';
}

/** Repeated request: the result stored on the audit row that the first one wrote. */
async function repeatedResultTx(tx: any, action: string, idempotencyKey: string) {
  if (!idempotencyKey) return null;
  const existing = await tx.auditEvent.findFirst({ where: { action, metadata: { path: ['idempotencyKey'], equals: idempotencyKey } } });
  if (!existing) return null;
  const stored = meta(existing.metadata).result;
  return { ...(stored || {}), repeated: true };
}

// ---------------------------------------------------------------- holds

type LineHolds = {
  /** Live lot allocations of the line (oldest first), with their reservation, lot and location. */
  allocations: any[];
  held: number;
  onPick: number;
  movable: number;
  movableByKey: Map<string, number>;
  pickNumbers: string[];
};

/** Stock held for one order line, what of it is on an open pick list, and what may move (base units). */
async function lineHoldsTx(tx: any, salesOrderLineId: string): Promise<LineHolds> {
  const allocations = (await tx.lotReservation.findMany({
    where: { salesOrderLineId, status: 'reserved', quantity: { gt: 0 } },
    include: { reservation: true, lot: { select: { id: true, lotNumber: true, attributes: true } }, location: { select: { id: true, name: true, code: true } } },
    orderBy: [{ reservedAt: 'asc' }, { id: 'asc' }],
  }) as any[]).filter((row) => row.reservation?.status === 'reserved');
  const pickLines = await tx.pickLine.findMany({
    where: { salesOrderLineId, status: { notIn: DEAD_PICK_LINE }, pickList: { status: { in: OPEN_PICK_LISTS } } },
    include: { pickList: { select: { pickNumber: true } } },
  }) as any[];
  const sent = pickLines.length
    ? await tx.dispatchLine.findMany({ where: { pickLineId: { in: pickLines.map((row) => row.id) }, status: { in: ['dispatched', 'delivered'] } }, select: { pickLineId: true, dispatchedQuantity: true } }) as any[]
    : [];
  const sentByPick = new Map<string, number>();
  for (const row of sent) sentByPick.set(row.pickLineId, (sentByPick.get(row.pickLineId) || 0) + n(row.dispatchedQuantity));
  const heldByKey = new Map<string, number>();
  for (const row of allocations) {
    const key = `${row.lotId}:${row.locationId}`;
    heldByKey.set(key, (heldByKey.get(key) || 0) + n(row.quantity));
  }
  const onPickByKey = new Map<string, number>();
  const pickNumbers = new Set<string>();
  for (const pick of pickLines) {
    const remaining = Math.max(0, n(pick.requestedQuantity) - (sentByPick.get(pick.id) || 0));
    if (remaining <= 0) continue;
    const key = `${pick.lotId}:${pick.locationId}`;
    onPickByKey.set(key, (onPickByKey.get(key) || 0) + remaining);
    if (pick.pickList?.pickNumber) pickNumbers.add(pick.pickList.pickNumber);
  }
  let held = 0; let onPick = 0; let movable = 0;
  const movableByKey = new Map<string, number>();
  for (const [key, quantity] of heldByKey.entries()) {
    const picked = Math.min(quantity, onPickByKey.get(key) || 0);
    held += quantity;
    onPick += picked;
    movable += quantity - picked;
    movableByKey.set(key, quantity - picked);
  }
  return { allocations, held, onPick, movable, movableByKey, pickNumbers: Array.from(pickNumbers) };
}

/** "40 Box can move. 23 Box are being loaded (PK/2026/0031). Cancel that slip on the Dispatch page first." */
function assertMovable(holds: LineHolds, product: any, base: number, orderNumber: string) {
  if (holds.movable >= base) return;
  const sku = product?.sku || 'this item';
  if (holds.onPick > 0) {
    const picks = holds.pickNumbers.join(', ');
    throw new BadRequestException(`${sellingText(product, holds.movable)} can move. ${sellingText(product, holds.onPick)} ${holds.onPick === stockFactor(product) ? 'is' : 'are'} being loaded (${picks}). Cancel that slip on the Dispatch page first.`);
  }
  throw new BadRequestException(holds.movable > 0
    ? `Only ${sellingText(product, holds.movable)} of ${sku} is held for ${orderNumber}.`
    : `${orderNumber} holds no stock of ${sku} that can move.`);
}

type Chunk = { allocation: any; quantity: number };

/** The lot allocations that give up `base` units, oldest first, never touching what is on a pick list. */
function takeChunks(holds: LineHolds, base: number): Chunk[] {
  const left = new Map(holds.movableByKey);
  const chunks: Chunk[] = [];
  let need = base;
  for (const allocation of holds.allocations) {
    if (need <= 0) break;
    const key = `${allocation.lotId}:${allocation.locationId}`;
    const quantity = Math.min(n(allocation.quantity), left.get(key) || 0, need);
    if (quantity <= 0) continue;
    left.set(key, (left.get(key) || 0) - quantity);
    chunks.push({ allocation, quantity });
    need -= quantity;
  }
  if (need > 0) throw new BadRequestException('The held stock changed while this was being saved. Refresh and try again.');
  return chunks;
}

/** Takes the chunks off their lots and reservations (lot reserved down, on-hand unchanged). */
async function releaseChunksTx(tx: any, chunks: Chunk[], ctx: { opId: string; type: string; product: any; reason: string; actorUserId: string; orderNumber: string; reservationMeta: Record<string, any>; ledgerMeta?: Record<string, any> }) {
  const takenByReservation = new Map<string, { reservation: any; quantity: number }>();
  for (const { allocation, quantity } of chunks) {
    await applyLotStockPostingTx(tx, {
      productId: ctx.product.id, lotId: allocation.lotId, locationId: allocation.locationId,
      idempotencyKey: `order-change:${ctx.opId}:${allocation.id}:out`,
      type: ctx.type, direction: 'release', quantity, reservedDelta: -quantity,
      reason: ctx.reason, createdBy: ctx.actorUserId, relatedQuoteId: allocation.reservation.quoteId || null,
      referenceType: 'Reservation', referenceId: allocation.reservationId, sourceDocumentNo: ctx.orderNumber,
      requireReserved: true, metadata: { salesOrderLineId: allocation.salesOrderLineId, ...(ctx.ledgerMeta || {}) },
    });
    if (quantity >= n(allocation.quantity)) {
      await tx.lotReservation.update({ where: { id: allocation.id }, data: { status: 'released', releasedAt: new Date(), updatedAt: new Date() } });
    } else {
      await tx.lotReservation.update({ where: { id: allocation.id }, data: { quantity: n(allocation.quantity) - quantity, updatedAt: new Date() } });
    }
    const entry = takenByReservation.get(allocation.reservationId) || { reservation: allocation.reservation, quantity: 0 };
    entry.quantity += quantity;
    takenByReservation.set(allocation.reservationId, entry);
  }
  for (const { reservation, quantity } of takenByReservation.values()) {
    const left = n(reservation.quantity) - quantity;
    const history = Array.isArray(meta(reservation.metadata).changes) ? meta(reservation.metadata).changes : [];
    await tx.reservation.update({
      where: { id: reservation.id },
      data: {
        // A fully given-up row keeps its quantity (as a cancelled order's rows do) and stops holding.
        ...(left > 0 ? { quantity: left } : { status: 'released' }),
        metadata: { ...meta(reservation.metadata), changes: [...history, { ...ctx.reservationMeta, quantity, at: new Date().toISOString() }] },
        updatedAt: new Date(),
      },
    });
  }
}

/** Reserves the same lots and locations for a new reservation row (one posting per lot and location). */
async function reserveChunksTx(tx: any, chunks: Chunk[], ctx: { reservationId: string; salesOrderLineId: string; product: any; actorUserId: string; quoteId: string | null; orderNumber: string; type: string; reason: string; ledgerMeta?: Record<string, any> }) {
  const byKey = new Map<string, { lotId: string; locationId: string; quantity: number }>();
  for (const { allocation, quantity } of chunks) {
    const key = `${allocation.lotId}:${allocation.locationId}`;
    const entry = byKey.get(key) || { lotId: allocation.lotId, locationId: allocation.locationId, quantity: 0 };
    entry.quantity += quantity;
    byKey.set(key, entry);
  }
  for (const entry of byKey.values()) {
    // Same key shape as reserveAvailableLotsTx; the reservation id is new, so it never collides with an earlier hold.
    await applyLotStockPostingTx(tx, {
      productId: ctx.product.id, lotId: entry.lotId, locationId: entry.locationId,
      idempotencyKey: `reservation:${ctx.reservationId}:${entry.lotId}:${entry.locationId}:reserve`,
      type: ctx.type, direction: 'reserve', quantity: entry.quantity, reservedDelta: entry.quantity,
      reason: ctx.reason, createdBy: ctx.actorUserId, relatedQuoteId: ctx.quoteId,
      referenceType: 'Reservation', referenceId: ctx.reservationId, sourceDocumentNo: ctx.orderNumber,
      requireAvailable: true, metadata: { salesOrderLineId: ctx.salesOrderLineId, ...(ctx.ledgerMeta || {}) },
    });
    await tx.lotReservation.create({
      data: {
        id: ulid(), reservationId: ctx.reservationId, salesOrderLineId: ctx.salesOrderLineId, lotId: entry.lotId, locationId: entry.locationId,
        quantity: entry.quantity, status: 'reserved', metadata: { orderNumber: ctx.orderNumber, ...(ctx.ledgerMeta || {}) }, updatedAt: new Date(),
      },
    });
  }
  const locations = Array.from(new Set(Array.from(byKey.values()).map((row) => row.locationId)));
  await tx.reservation.update({ where: { id: ctx.reservationId }, data: { locationId: locations.length === 1 ? locations[0] : null, updatedAt: new Date() } });
}

function lotsText(product: any, chunks: Chunk[]) {
  const byLot = new Map<string, { lotNumber: string; locationName: string; quantity: number }>();
  for (const { allocation, quantity } of chunks) {
    const key = `${allocation.lotId}:${allocation.locationId}`;
    const entry = byLot.get(key) || { lotNumber: allocation.lot?.lotNumber || allocation.lotId, locationName: allocation.location?.name || '', quantity: 0 };
    entry.quantity += quantity;
    byLot.set(key, entry);
  }
  return Array.from(byLot.values()).map((row) => ({ ...row, quantity: readQty(product, row.quantity), text: sellingText(product, row.quantity) }));
}

// ---------------------------------------------------------------- waiting and purchase demand

/** On a purchase order (something ordered is still to come). The quantities are defined in common/demand-status.ts. */
function demandOnPo(demand: any) {
  return demandOnPurchaseOrder(demand);
}

/**
 * Takes `base` units off a line's waiting quantity. Its purchase demand shrinks or is cancelled when it
 * is not on a PO yet; a demand already on a PO is left and marked (those goods arrive as free stock).
 */
async function shrinkWaitingTx(tx: any, args: { salesOrderLineId: string; base: number; product: any; order: any; reason: string; actorUserId: string; note: string }) {
  const rows = await tx.reservation.findMany({ where: { salesOrderLineId: args.salesOrderLineId, status: 'backordered', quantity: { gt: 0 } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }) as any[];
  const demands = rows.length
    ? await tx.purchaseDemand.findMany({ where: { sourceReservationId: { in: rows.map((row) => row.id) }, status: { notIn: TERMINAL_DEMAND_STATUSES } } }) as any[]
    : [];
  const onPoRow = (row: any) => demands.some((demand) => demand.sourceReservationId === row.id && demandOnPo(demand));
  // Waiting not yet bought goes first, so a supplier order is disturbed only when nothing else is left.
  // Then ordinary waiting before owed waiting: what stays keeps its first-in-line claim on the next stock.
  rows.sort((left, right) => (Number(onPoRow(left)) - Number(onPoRow(right))) || (Number(Boolean(left.owed)) - Number(Boolean(right.owed))));
  let left = args.base;
  const onPurchaseOrder: Array<{ demandId: string; sku: string; quantity: number; text: string }> = [];
  let demandsCancelled = 0;
  let demandsReduced = 0;
  const now = new Date();
  for (const row of rows) {
    if (left <= 0) break;
    const take = Math.min(n(row.quantity), left);
    left -= take;
    const remaining = n(row.quantity) - take;
    await tx.reservation.update({
      where: { id: row.id },
      data: {
        ...(remaining > 0 ? { quantity: remaining } : { status: 'released' }),
        metadata: { ...meta(row.metadata), changes: [...(Array.isArray(meta(row.metadata).changes) ? meta(row.metadata).changes : []), { kind: args.note, quantity: take, reason: args.reason, by: args.actorUserId, at: now.toISOString() }] },
        updatedAt: now,
      },
    });
    let toReduce = take;
    for (const demand of demands.filter((item) => item.sourceReservationId === row.id)) {
      if (toReduce <= 0) break;
      const demandMeta = meta(demand.metadata);
      if (demandOnPo(demand) && demandNotOnPoQuantity(demand) > 0) {
        // Part on a PO, part still to order: the part still to order goes first; only what the
        // row no longer needs beyond that touches the PO part, which is left and marked.
        const nextQuantity = notOnPoQuantity(demand, remaining);
        const cut = Math.max(0, n(demand.quantity) - nextQuantity);
        const overPo = Math.max(0, toReduce - cut);
        toReduce = 0;
        if (cut <= 0 && overPo <= 0) continue;
        if (overPo > 0) onPurchaseOrder.push({ demandId: demand.id, sku: demand.sku, quantity: overPo, text: sellingText(args.product, overPo) });
        const status = activeDemandStatus({ ...demand, quantity: nextQuantity });
        await tx.purchaseDemand.update({
          where: { id: demand.id },
          data: {
            quantity: nextQuantity,
            ...(status && status !== demand.status ? { status } : {}),
            metadata: {
              ...demandMeta,
              ...(cut > 0 ? { reducedByOrderChange: [...(Array.isArray(demandMeta.reducedByOrderChange) ? demandMeta.reducedByOrderChange : []), { quantity: cut, reason: args.reason, kind: args.note, by: args.actorUserId, at: now.toISOString() }] } : {}),
              ...(overPo > 0 ? { notNeededByOrder: [...(Array.isArray(demandMeta.notNeededByOrder) ? demandMeta.notNeededByOrder : []), { quantity: overPo, reason: args.reason, kind: args.note, by: args.actorUserId, at: now.toISOString() }] } : {}),
            },
            ...(overPo > 0 ? { notes: `${demand.notes || ''}${demand.notes ? ' · ' : ''}${args.order.orderNumber} no longer needs ${sellingText(args.product, overPo)} (${args.note}); that part will arrive as free stock.`.slice(0, 1000) } : {}),
            updatedAt: now,
          },
        });
        if (cut > 0) demandsReduced += 1;
        continue;
      }
      if (demandOnPo(demand)) {
        onPurchaseOrder.push({ demandId: demand.id, sku: demand.sku, quantity: toReduce, text: sellingText(args.product, toReduce) });
        await tx.purchaseDemand.update({
          where: { id: demand.id },
          data: {
            metadata: { ...demandMeta, notNeededByOrder: [...(Array.isArray(demandMeta.notNeededByOrder) ? demandMeta.notNeededByOrder : []), { quantity: toReduce, reason: args.reason, kind: args.note, by: args.actorUserId, at: now.toISOString() }] },
            notes: `${demand.notes || ''}${demand.notes ? ' · ' : ''}${args.order.orderNumber} no longer needs ${sellingText(args.product, toReduce)} (${args.note}); that part will arrive as free stock.`.slice(0, 1000),
            updatedAt: now,
          },
        });
        toReduce = 0;
        continue;
      }
      // Not on a PO: quantity − received is what the row still waits for (common/demand-status.ts).
      // metadata.allocatedQuantity is history only and is never subtracted.
      const nextQuantity = notOnPoQuantity(demand, remaining);
      const cut = Math.max(0, n(demand.quantity) - nextQuantity);
      toReduce = 0;
      const finished = remaining <= 0;
      if (!finished && cut <= 0) continue;
      // Nothing left to buy: held for the order when it already got stock against this need, else cancelled.
      const finishedStatus = n(demandMeta.allocatedQuantity) > 0 || n(demand.receivedQuantity) > 0 ? 'allocated' : 'cancelled';
      await tx.purchaseDemand.update({
        where: { id: demand.id },
        data: {
          quantity: Math.max(0, nextQuantity),
          ...(finished ? { status: finishedStatus } : {}),
          metadata: { ...demandMeta, reducedByOrderChange: [...(Array.isArray(demandMeta.reducedByOrderChange) ? demandMeta.reducedByOrderChange : []), { quantity: cut, reason: args.reason, kind: args.note, by: args.actorUserId, at: now.toISOString() }] },
          updatedAt: now,
        },
      });
      if (finished && finishedStatus === 'cancelled') demandsCancelled += 1; else demandsReduced += 1;
    }
  }
  return { shrunk: args.base - left, onPurchaseOrder, demandsCancelled, demandsReduced };
}

/** Purchase demand for a new waiting row (same shape as the order-time shortage). */
async function createDemandForReservationTx(tx: any, args: { reservation: any; order: any; product: any; note: string; metadata: Record<string, any> }) {
  const { reservation, order, product } = args;
  await tx.purchaseDemand.create({
    data: {
      id: ulid(), sourceType: 'backorder_reservation', sourceLineKey: `reservation:${reservation.id}`,
      sourceOrderId: order.id, sourceQuoteId: order.quoteId || null, sourceReservationId: reservation.id,
      customerId: order.customerId, ownerId: order.ownerId, productId: product.id, sku: product.sku, name: product.name,
      category: product.category, brand: product.brand, finish: product.finish, unit: String(product.baseUom || 'PC').toUpperCase(),
      quantity: n(reservation.quantity), status: 'open', vendorName: product.brand || null,
      notes: `${order.orderNumber}: ${args.note}`.slice(0, 1000),
      metadata: { orderNumber: order.orderNumber, salesOrderLineId: reservation.salesOrderLineId, ...args.metadata },
      updatedAt: new Date(),
    },
  });
}

async function waitingBaseTx(tx: any, salesOrderLineId: string) {
  const rows = await tx.reservation.findMany({ where: { salesOrderLineId, status: 'backordered', quantity: { gt: 0 } }, select: { quantity: true } }) as any[];
  return rows.reduce((sum, row) => sum + n(row.quantity), 0);
}

/** Reserved and waiting counts on the order lines, from their reservations. */
async function refreshLinesTx(tx: any, order: any, lineIds: string[], product: any) {
  if (order.quoteId) {
    await syncSalesOrderLinesForQuoteTx(tx, order.quoteId);
    return;
  }
  for (const id of lineIds) await refreshOrderLineStockTx(tx, id, product);
}

/** Free stock goes to other waiting orders by the standard rule; `excludeLineId` sits this run out. */
async function fillOthersTx(tx: any, productId: string, excludeLineId: string, options: { actorUserId: string; sourceDocumentNo: string }): Promise<BackorderFill[]> {
  return fillBackordersTx(tx, productId, {
    actorUserId: options.actorUserId, source: 'order_released', sourceDocumentNo: options.sourceDocumentNo,
    excludeSalesOrderLineIds: [excludeLineId],
  });
}

async function notifyTx(tx: any, rows: Array<{ title: string; message: string; order: any; targetUserId?: string | null; targetRole?: string; metadata: Record<string, any> }>) {
  const seen = new Set<string>();
  const data: any[] = [];
  for (const row of rows) {
    const target = row.targetUserId ? `user:${row.targetUserId}` : `role:${row.targetRole}`;
    const key = `${target}:${row.order.id}:${row.title}`;
    if ((!row.targetUserId && !row.targetRole) || seen.has(key)) continue;
    seen.add(key);
    data.push({
      id: ulid(), title: row.title, message: row.message.slice(0, 1000), type: 'order_changed', entityType: 'SalesOrder', entityId: row.order.id,
      href: row.targetRole === 'dispatch_ops' ? `/dashboard/dispatch?order=${row.order.id}` : `/dashboard/orders/${row.order.id}`, ...(row.targetUserId ? { targetUserId: row.targetUserId } : { targetRole: row.targetRole }),
      metadata: row.metadata,
    });
  }
  if (data.length) await tx.notification.createMany({ data });
}

async function loadLineTx(tx: any, salesOrderLineId: string) {
  const line = await tx.salesOrderLine.findUnique({ where: { id: String(salesOrderLineId || '') } });
  if (!line) throw new NotFoundException('Order line not found.');
  const order = await tx.salesOrder.findUnique({ where: { id: line.salesOrderId } });
  if (!order) throw new NotFoundException('Sales order not found.');
  const product = line.productId ? await tx.product.findUnique({ where: { id: line.productId } }) : null;
  return { line, order, product };
}

// ---------------------------------------------------------------- move

export interface MoveOrderStockArgs {
  fromSalesOrderLineId: string;
  toSalesOrderLineId: string;
  /** Selling units (boxes for a boxed tile). */
  quantity: number;
  reason: string;
  actorUserId: string;
  idempotencyKey?: string | null;
}

/**
 * Moves held stock from one order line to another line of the same item, inside the caller's
 * transaction. Only stock not on an open pick list moves, and the same lots and locations move
 * (lot, shade and location stay). On-hand and total reserved do not change. The first line waits
 * for the moved quantity again, marked owed (it gets the next stock first) with its own purchase
 * demand; the second line's waiting shrinks.
 */
export async function moveOrderStockTx(tx: any, args: MoveOrderStockArgs) {
  const given = await readReason(tx, 'stock_move', args.reason, { missing: 'Enter why the stock is moved. The first order\'s salesperson sees it.' });
  const reason = given.text;
  const idempotencyKey = String(args.idempotencyKey || '').trim();
  const repeated = await repeatedResultTx(tx, 'order.stock_moved_in', idempotencyKey);
  if (repeated) return repeated;
  if (!args.fromSalesOrderLineId || !args.toSalesOrderLineId) throw new BadRequestException('Choose the order line to move stock from and the one to move it to.');
  if (args.fromSalesOrderLineId === args.toSalesOrderLineId) throw new BadRequestException('Choose a different order to move the stock to.');
  const from = await loadLineTx(tx, args.fromSalesOrderLineId);
  const to = await loadLineTx(tx, args.toSalesOrderLineId);
  if (!from.line.productId || !to.line.productId || from.line.productId !== to.line.productId) {
    throw new BadRequestException(`Stock can move only between lines of the same item. ${from.order.orderNumber} has ${from.line.sku}, ${to.order.orderNumber} has ${to.line.sku}.`);
  }
  if (!isLive(from.order)) throw new BadRequestException(`${from.order.orderNumber} is ${from.order.status}; its stock cannot move.`);
  if (!isLive(to.order)) throw new BadRequestException(`${to.order.orderNumber} is ${to.order.status}; it cannot take stock.`);
  const product = from.product;
  const sku = product?.sku || from.line.sku;
  const { base } = sellingToBase(product, args.quantity, sku);
  const holds = await lineHoldsTx(tx, from.line.id);
  assertMovable(holds, product, base, from.order.orderNumber);
  const targetWaiting = await waitingBaseTx(tx, to.line.id);
  if (targetWaiting < base) {
    throw new BadRequestException(targetWaiting > 0
      ? `${to.order.orderNumber} waits for only ${sellingText(product, targetWaiting)} of ${sku}.`
      : `${to.order.orderNumber} is not waiting for ${sku}.`);
  }

  const actorName = await actorNameTx(tx, args.actorUserId);
  const now = new Date();
  const opId = ulid();
  const targetReservationId = ulid();
  const owedReservationId = ulid();
  const text = sellingText(product, base);
  const unit = sellingUnitLabel(product);
  const selling = toSellingQtyFloor(product, base);
  const chunks = takeChunks(holds, base);
  const lots = lotsText(product, chunks);
  const movedTo = { salesOrderId: to.order.id, salesOrderLineId: to.line.id, orderNumber: to.order.orderNumber, reservationId: targetReservationId, quantity: base, reason, by: args.actorUserId, at: now.toISOString() };
  const movedFrom = { salesOrderId: from.order.id, salesOrderLineId: from.line.id, orderNumber: from.order.orderNumber, reservationIds: Array.from(new Set(chunks.map((chunk) => chunk.allocation.reservationId))), owedReservationId, quantity: base, reason, by: args.actorUserId, at: now.toISOString() };

  await releaseChunksTx(tx, chunks, {
    opId, type: 'reserve_move_out', product, reason: `Moved to ${to.order.orderNumber}: ${reason}`, actorUserId: args.actorUserId,
    orderNumber: from.order.orderNumber, reservationMeta: { kind: 'moved_to', ...movedTo }, ledgerMeta: { movedTo: to.order.orderNumber, moveId: opId },
  });
  await tx.reservation.create({
    data: {
      id: targetReservationId, quoteId: to.order.quoteId || null, salesOrderId: to.order.id, salesOrderLineId: to.line.id,
      productId: product.id, quantity: base, status: 'reserved', metadata: { movedFrom, moveId: opId }, updatedAt: now,
    },
  });
  await reserveChunksTx(tx, chunks, {
    reservationId: targetReservationId, salesOrderLineId: to.line.id, product, actorUserId: args.actorUserId, quoteId: to.order.quoteId || null,
    orderNumber: to.order.orderNumber, type: 'reserve_move_in', reason: `Moved from ${from.order.orderNumber}: ${reason}`, ledgerMeta: { movedFrom: from.order.orderNumber, moveId: opId },
  });
  await noteBookingTx(tx, { salesOrderLineId: from.line.id, delta: -base, actorUserId: args.actorUserId, reason: `Moved to ${to.order.orderNumber}: ${reason}` });
  await noteBookingTx(tx, { salesOrderLineId: to.line.id, delta: base, actorUserId: args.actorUserId, reason: `Moved from ${from.order.orderNumber}: ${reason}` });
  const waiting = await shrinkWaitingTx(tx, { salesOrderLineId: to.line.id, base, product, order: to.order, reason, actorUserId: args.actorUserId, note: `stock moved in from ${from.order.orderNumber}` });

  // The first order waits for the moved quantity again, owed: the next stock that comes in goes to it first.
  const owed = await tx.reservation.create({
    data: {
      id: owedReservationId, quoteId: from.order.quoteId || null, salesOrderId: from.order.id, salesOrderLineId: from.line.id,
      productId: product.id, quantity: base, status: 'backordered', owed: true, metadata: { movedTo, moveId: opId }, updatedAt: now,
    },
  });
  await createDemandForReservationTx(tx, { reservation: owed, order: from.order, product, note: `${text} owed back (moved to ${to.order.orderNumber})`, metadata: { owed: true, movedTo: to.order.orderNumber, moveId: opId } });

  await refreshLinesTx(tx, from.order, [from.line.id], product);
  // A quote sync covers every order of the quote; anything else refreshes its own line.
  if (!(from.order.quoteId && from.order.quoteId === to.order.quoteId)) await refreshLinesTx(tx, to.order, [to.line.id], product);

  const promise = promiseText(from.order.promisedDate);
  const atRisk = promise ? `${from.order.orderNumber} promise date ${promise} is now at risk.` : `${from.order.orderNumber} waits for this stock again.`;
  const lotList = lots.map((row) => `${row.lotNumber}${row.locationName ? ` · ${row.locationName}` : ''} (${row.text})`).join(', ');
  const onPoText = waiting.onPurchaseOrder.length ? ` ${waiting.onPurchaseOrder.map((row) => row.text).join(', ')} already on a purchase order for ${to.order.orderNumber} will arrive as free stock.` : '';
  const result = {
    fromSalesOrderId: from.order.id, fromOrderNumber: from.order.orderNumber, fromSalesOrderLineId: from.line.id,
    toSalesOrderId: to.order.id, toOrderNumber: to.order.orderNumber, toSalesOrderLineId: to.line.id,
    productId: product.id, sku, quantity: selling, unit, text, lots, reservationId: targetReservationId, owedReservationId,
    onPurchaseOrder: waiting.onPurchaseOrder, demandsCancelled: waiting.demandsCancelled,
    message: `${text} of ${sku} moved from ${from.order.orderNumber} to ${to.order.orderNumber}. ${from.order.orderNumber} now waits for it and gets the next stock first.${onPoText}`,
  };
  const common = { productId: product.id, sku, quantity: selling, unit, baseQuantity: readQty(product, base), reason, moveId: opId, lots };
  await tx.auditEvent.create({
    data: {
      id: ulid(), actorUserId: args.actorUserId, action: 'order.stock_moved_out', entityType: 'SalesOrder', entityId: from.order.id,
      summary: `${actorName} moved ${text} of ${sku} from ${from.order.orderNumber} to ${to.order.orderNumber}${lotList ? ` (${lotList})` : ''}. Reason: ${reason}. ${from.order.orderNumber} is owed ${text}.`,
      metadata: JSON.parse(JSON.stringify({ salesOrderId: from.order.id, salesOrderLineId: from.line.id, toOrderNumber: to.order.orderNumber, toSalesOrderLineId: to.line.id, owedReservationId, ...common })),
    },
  });
  await tx.auditEvent.create({
    data: {
      id: ulid(), actorUserId: args.actorUserId, action: 'order.stock_moved_in', entityType: 'SalesOrder', entityId: to.order.id,
      summary: `${actorName} moved ${text} of ${sku} to ${to.order.orderNumber} from ${from.order.orderNumber}${lotList ? ` (${lotList})` : ''}. Reason: ${reason}.${onPoText}`,
      metadata: JSON.parse(JSON.stringify({ salesOrderId: to.order.id, salesOrderLineId: to.line.id, fromOrderNumber: from.order.orderNumber, fromSalesOrderLineId: from.line.id, reservationId: targetReservationId, idempotencyKey: idempotencyKey || null, result, ...common })),
    },
  });
  await saveReasonUse(tx, given, { entityType: 'SalesOrder', entityId: from.order.id, actorUserId: args.actorUserId, quantity: selling, unit: unit.toUpperCase() });
  const message = `${text} of ${sku} moved from ${from.order.orderNumber} to ${to.order.orderNumber} by ${actorName}. Reason: ${reason}. ${atRisk}`;
  await notifyTx(tx, [
    { title: 'Held stock moved to another order', message, order: from.order, targetUserId: from.order.ownerId, metadata: { ...common, toOrderNumber: to.order.orderNumber, salesOrderId: from.order.id } },
    ...(to.order.ownerId !== from.order.ownerId ? [{ title: 'Stock moved to your order', message: `${text} of ${sku} moved to ${to.order.orderNumber} from ${from.order.orderNumber} by ${actorName}. Reason: ${reason}.`, order: to.order, targetUserId: to.order.ownerId, metadata: { ...common, fromOrderNumber: from.order.orderNumber, salesOrderId: to.order.id } }] : []),
    { title: 'Held stock moved to another order', message, order: from.order, targetRole: 'owner', metadata: { ...common, toOrderNumber: to.order.orderNumber, salesOrderId: from.order.id } },
    { title: 'Held stock moved to another order', message, order: from.order, targetRole: 'dispatch_ops', metadata: { ...common, toOrderNumber: to.order.orderNumber, salesOrderId: from.order.id } },
  ]);
  return result;
}

/**
 * "Take N from SO/…" while creating an order: after the new order's own reservations, move the
 * named stock to its matching line, in the same transaction. `takeFrom` is JSON
 * `[{ fromSalesOrderLineId, productId, quantity }]`. Any failure undoes the whole order.
 */
export async function takeStockForNewOrderTx(tx: any, args: { salesOrder: any; takeFrom: unknown; reason: unknown; actorUserId: string; idempotencyKey: string }) {
  let rows: any[] = [];
  if (Array.isArray(args.takeFrom)) rows = args.takeFrom;
  else if (typeof args.takeFrom === 'string' && args.takeFrom.trim()) {
    try { rows = JSON.parse(args.takeFrom); } catch { throw new BadRequestException('The stock to take from other orders could not be read. Refresh and try again.'); }
  }
  if (!Array.isArray(rows)) throw new BadRequestException('The stock to take from other orders could not be read. Refresh and try again.');
  rows = rows.filter((row) => row && row.fromSalesOrderLineId && Number(row.quantity) > 0);
  if (!rows.length) return [];
  const { text: reason } = await readReason(tx, 'stock_move', args.reason, { missing: 'Enter why stock is taken from the other order. Its salesperson sees it.' });
  const lines = await tx.salesOrderLine.findMany({ where: { salesOrderId: args.salesOrder.id, productId: { not: null } }, orderBy: { lineNo: 'asc' } }) as any[];
  const results: any[] = [];
  for (const [index, row] of rows.entries()) {
    const productId = String(row.productId || '').trim();
    const candidates = lines.filter((line) => line.productId === productId);
    if (!candidates.length) throw new BadRequestException('Stock can be taken only for an item on this order.');
    let target = candidates[0];
    let most = -1;
    for (const line of candidates) {
      const waiting = await waitingBaseTx(tx, line.id);
      if (waiting > most) { most = waiting; target = line; }
    }
    results.push(await moveOrderStockTx(tx, {
      fromSalesOrderLineId: String(row.fromSalesOrderLineId), toSalesOrderLineId: target.id, quantity: Number(row.quantity), reason,
      actorUserId: args.actorUserId, idempotencyKey: `${args.idempotencyKey}:take:${index}`,
    }));
  }
  return results;
}

// ---------------------------------------------------------------- batch warnings

export type BatchWarning = { salesOrderLineId: string; sku: string; lotCount: number; lots: Array<{ lotId: string; lotNumber: string; shade: string | null; caliber: string | null }>; text: string };

function attr(lot: any, ...keys: string[]): string | null {
  const attributes = meta(lot?.attributes);
  for (const key of keys) {
    const value = attributes[key];
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return null;
}

/**
 * One warning per order line whose batches may look different on one floor: two shades, a written shade
 * beside an unwritten one, tile batches nobody has checked, or two calibers. "2 batches:
 * GRN/2026/0012-001 (shade A), GRN/2026/0019-002 (shade B). Check shades match before sending."
 * Two batches of one shade are fine. Warn only; nothing is refused.
 */
export async function batchWarningsTx(db: any, rows: Array<{ salesOrderLineId?: string | null; lotId?: string | null }>): Promise<BatchWarning[]> {
  const lotsByLine = new Map<string, Set<string>>();
  for (const row of rows || []) {
    if (!row?.salesOrderLineId || !row?.lotId) continue;
    const set = lotsByLine.get(row.salesOrderLineId) || new Set<string>();
    set.add(row.lotId);
    lotsByLine.set(row.salesOrderLineId, set);
  }
  const lineIds = Array.from(lotsByLine.entries()).filter(([, set]) => set.size >= 2).map(([id]) => id);
  if (!lineIds.length) return [];
  const lotIds = Array.from(new Set(lineIds.flatMap((id) => Array.from(lotsByLine.get(id) || []))));
  const [lines, lots]: any[] = await Promise.all([
    db.salesOrderLine.findMany({ where: { id: { in: lineIds } }, select: { id: true, sku: true, category: true, productId: true, lineNo: true } }),
    db.inventoryLot.findMany({ where: { id: { in: lotIds } }, select: { id: true, lotNumber: true, shade: true, shadeNotMarked: true, attributes: true, receivedAt: true } }),
  ]);
  const lotById = new Map((lots as any[]).map((lot) => [lot.id, lot]));
  const warnings: BatchWarning[] = [];
  for (const line of (lines as any[]).sort((a, b) => n(a.lineNo) - n(b.lineNo))) {
    const lineLots = Array.from(lotsByLine.get(line.id) || []).map((id) => lotById.get(id)).filter(Boolean)
      .sort((a: any, b: any) => new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime() || String(a.lotNumber).localeCompare(String(b.lotNumber)));
    const described = lineLots.map((lot: any) => ({ lotId: lot.id, lotNumber: lot.lotNumber, shade: cleanShade(lot.shade), caliber: attr(lot, 'caliber', 'calibre', 'size'), shadeText: shadeText(lot) }));
    const tile = String(line.category || '').toLowerCase().includes('tile');
    const compared = compareShades(lineLots);
    const unchecked = tile && lineLots.some((lot: any) => !cleanShade(lot.shade) && !lot.shadeNotMarked);
    const calibers = new Set(described.map((lot) => lot.caliber).filter(Boolean));
    if (!compared.mixed && !compared.unsure && !unchecked && calibers.size < 2) continue;
    const label = (lot: { lotNumber: string; caliber: string | null; shadeText: string }) => {
      const parts = [tile || compared.shades.length ? lot.shadeText.charAt(0).toLowerCase() + lot.shadeText.slice(1) : '', lot.caliber ? `caliber ${lot.caliber}` : ''].filter(Boolean);
      return `${lot.lotNumber}${parts.length ? ` (${parts.join(', ')})` : ''}`;
    };
    warnings.push({
      salesOrderLineId: line.id, sku: line.sku, lotCount: described.length, lots: described.map(({ lotId, lotNumber, shade, caliber }) => ({ lotId, lotNumber, shade, caliber })),
      text: `${described.length} batches: ${described.map(label).join(', ')}. Check shades match before sending.`,
    });
  }
  return warnings;
}

// ---------------------------------------------------------------- service

@Injectable()
export class OrderChangesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * One Serializable transaction, retried when Postgres refuses it for a concurrent change (P2034, or
   * 40001 from a raw lot-row lock). A retried double click finds the first request's audit row and
   * returns its result; a real conflict that keeps failing gets a plain message, never a raw DB error.
   */
  private serializable<T>(run: (tx: any) => Promise<T>): Promise<T> {
    return withSerializableRetry(
      () => this.prisma.$transaction((tx: any) => run(tx), { isolationLevel: 'Serializable', timeout: 30000 }),
      4,
      'Someone else changed this stock at the same moment. Refresh the page and try again.',
    );
  }

  moveOrderStock(input: { fromSalesOrderLineId: string; toSalesOrderLineId: string; quantity: number; reason: string; idempotencyKey?: string }, actorUserId: string) {
    return this.serializable((tx) => moveOrderStockTx(tx, { ...input, actorUserId }));
  }

  /**
   * Puts held stock back on the shelf. The line waits for that quantity again (not owed). The freed
   * stock then goes to other waiting orders by the standard rule, this line sitting the run out;
   * what nobody waits for stays free.
   */
  releaseOrderStock(input: { salesOrderLineId: string; quantity: number; reason: string; idempotencyKey?: string }, actorUserId: string) {
    return this.serializable(async (tx) => {
      const why = await readReason(tx, 'stock_move', input.reason, { missing: 'Enter why the stock is released. The salesperson sees it.' });
      const reason = why.text;
      const idempotencyKey = String(input.idempotencyKey || '').trim();
      const repeated = await repeatedResultTx(tx, 'order.stock_released', idempotencyKey);
      if (repeated) return repeated;
      const { line, order, product } = await loadLineTx(tx, input.salesOrderLineId);
      if (!product) throw new BadRequestException(`${line.sku} is a special-order line; it holds no stock to release.`);
      if (!isLive(order)) throw new BadRequestException(`${order.orderNumber} is ${order.status}; its stock cannot be released here.`);
      const { base } = sellingToBase(product, input.quantity, product.sku);
      const holds = await lineHoldsTx(tx, line.id);
      assertMovable(holds, product, base, order.orderNumber);
      const actorName = await actorNameTx(tx, actorUserId);
      const opId = ulid();
      const now = new Date();
      const chunks = takeChunks(holds, base);
      const lots = lotsText(product, chunks);
      const text = sellingText(product, base);
      await releaseChunksTx(tx, chunks, {
        opId, type: 'release', product, reason: `Released from ${order.orderNumber} by ${actorName}: ${reason}`, actorUserId,
        orderNumber: order.orderNumber, reservationMeta: { kind: 'released', reason, by: actorUserId }, ledgerMeta: { releaseId: opId },
      });
      await noteBookingTx(tx, { salesOrderLineId: line.id, delta: -base, actorUserId, reason });
      const fills = await fillOthersTx(tx, product.id, line.id, { actorUserId, sourceDocumentNo: `(stock released from ${order.orderNumber})` });
      const waitingRow = await tx.reservation.create({
        data: {
          id: ulid(), quoteId: order.quoteId || null, salesOrderId: order.id, salesOrderLineId: line.id, productId: product.id,
          quantity: base, status: 'backordered', owed: false, metadata: { releasedFrom: { reason, by: actorUserId, at: now.toISOString(), releaseId: opId } }, updatedAt: now,
        },
      });
      await createDemandForReservationTx(tx, { reservation: waitingRow, order, product, note: `${text} released back to stock, waiting again`, metadata: { releaseId: opId } });
      await refreshLinesTx(tx, order, [line.id], product);

      const filled = fills.map((fill) => ({ salesOrderId: fill.salesOrderId, orderNumber: fill.orderNumber, quantity: fill.sellingQuantity, unit: fill.unit, text: fill.text }));
      const given = fills.reduce((sum, fill) => sum + fill.quantity, 0);
      const leftFree = Math.max(0, base - given);
      const goneText = filled.length ? `${filled.map((row) => `${row.text} to ${row.orderNumber}`).join(', ')}` : '';
      const result = {
        salesOrderId: order.id, orderNumber: order.orderNumber, salesOrderLineId: line.id, productId: product.id, sku: product.sku,
        quantity: toSellingQtyFloor(product, base), unit: sellingUnitLabel(product), text, lots, filled, leftFreeText: leftFree > 0 ? sellingText(product, leftFree) : '',
        message: `${text} of ${product.sku} released from ${order.orderNumber}; the line waits for it again.${goneText ? ` It went to ${goneText}.` : ''}${leftFree > 0 ? ` ${sellingText(product, leftFree)} is free on the shelf.` : ''}`,
      };
      await tx.auditEvent.create({
        data: {
          id: ulid(), actorUserId, action: 'order.stock_released', entityType: 'SalesOrder', entityId: order.id,
          summary: `${actorName} released ${text} of ${product.sku} from ${order.orderNumber} to free stock. Reason: ${reason}.${goneText ? ` It went to ${goneText}.` : ''}`,
          metadata: JSON.parse(JSON.stringify({ salesOrderId: order.id, salesOrderLineId: line.id, productId: product.id, sku: product.sku, quantity: result.quantity, unit: result.unit, baseQuantity: readQty(product, base), reason, lots, filled, idempotencyKey: idempotencyKey || null, result })),
        },
      });
      await saveReasonUse(tx, why, { entityType: 'SalesOrder', entityId: order.id, actorUserId, quantity: result.quantity, unit: result.unit.toUpperCase() });
      const message = `${text} of ${product.sku} released from ${order.orderNumber} by ${actorName}. Reason: ${reason}. ${order.orderNumber} waits for it again${promiseText(order.promisedDate) ? `; promise date ${promiseText(order.promisedDate)} is at risk` : ''}.`;
      await notifyTx(tx, [
        { title: 'Held stock released', message, order, targetUserId: order.ownerId, metadata: { salesOrderId: order.id, sku: product.sku, quantity: result.quantity, unit: result.unit, reason } },
        { title: 'Held stock released', message, order, targetRole: 'owner', metadata: { salesOrderId: order.id, sku: product.sku, quantity: result.quantity, unit: result.unit, reason } },
        { title: 'Held stock released', message, order, targetRole: 'dispatch_ops', metadata: { salesOrderId: order.id, sku: product.sku, quantity: result.quantity, unit: result.unit, reason } },
      ]);
      return result;
    });
  }

  /**
   * Reduces one order line (0 cancels it). Refused below what is already sent and once an invoice
   * covers the line. Waiting quantity goes first, then held stock (freed to other waiting orders).
   * Money scales with the quantity; the order total, the order's JSON lines, the quote's ordered
   * quantity and the payment status follow.
   */
  reduceOrderLine(input: { salesOrderLineId: string; newQuantity: number; reason: string; idempotencyKey?: string }, actorUserId: string) {
    return this.serializable(async (tx) => {
      const why = await readReason(tx, 'line_reduce', input.reason, { missing: 'Enter why the line is reduced. The salesperson sees it.' });
      const reason = why.text;
      const idempotencyKey = String(input.idempotencyKey || '').trim();
      const repeated = await repeatedResultTx(tx, 'order.line_reduced', idempotencyKey);
      if (repeated) return repeated;
      const { line, order, product } = await loadLineTx(tx, input.salesOrderLineId);
      if (order.status === 'cancelled') throw new BadRequestException(`${order.orderNumber} is cancelled.`);
      const unitWord = product ? sellingUnitLabel(product) : String(line.unit || 'PC').toLowerCase();
      const oldQty = n(line.orderedQuantity);
      const { selling: newQty } = sellingToBase(product, input.newQuantity, line.sku, true);
      if (String(line.status) === 'cancelled' || oldQty <= 0) throw new BadRequestException(`${line.sku} on ${order.orderNumber} is already cancelled.`);
      if (newQty >= oldQty) throw new BadRequestException(`Enter less than the ordered ${oldQty} ${unitWord}.`);
      const dispatched = n(line.dispatchedQuantity);
      // In pieces, from the slips: a part box the customer kept is sent too, and needs its full box on the order.
      const slipLines = await tx.dispatchLine.findMany({ where: { salesOrderLineId: line.id }, select: { status: true, dispatchedQuantity: true, returnedQuantity: true } });
      const { sent: sentBase, lowest } = customerCounts(line, slipLines, product);
      if (newQty < lowest) throw new BadRequestException(`${product ? sellingText(product, sentBase) : `${sentBase} ${unitWord}`} of ${line.sku} already left the warehouse. The line cannot go below ${lowest} ${unitWord}.`);
      const invoices = await tx.salesInvoice.findMany({ where: { salesOrderId: order.id, status: { not: 'void' } }, select: { id: true, invoiceNumber: true } }) as any[];
      if (invoices.length) {
        const covered = await tx.salesInvoiceLine.findFirst({ where: { salesInvoiceId: { in: invoices.map((row) => row.id) }, salesOrderLineId: line.id } });
        if (covered) {
          const invoice = invoices.find((row) => row.id === covered.salesInvoiceId);
          throw new BadRequestException(`${line.sku} is on invoice ${invoice?.invoiceNumber || ''}. Raise a credit note instead of reducing the line.`.replace('  ', ' '));
        }
      }
      if (!product && newQty < n(line.allocatedQuantity) + dispatched) {
        throw new BadRequestException(`${n(line.allocatedQuantity)} ${unitWord} of ${line.sku} already came in for this order. The line cannot go below ${n(line.allocatedQuantity) + dispatched} ${unitWord}.`);
      }
      const actorName = await actorNameTx(tx, actorUserId);
      const opId = ulid();

      // Stock: waiting first, then held stock that is not on a pick list.
      let removedWaiting = 0; let releasedHeld = 0;
      let onPurchaseOrder: any[] = []; let fills: BackorderFill[] = []; let lots: any[] = [];
      let demandsCancelled = 0;
      if (product) {
        const holds = await lineHoldsTx(tx, line.id);
        const waitingBase = await waitingBaseTx(tx, line.id);
        const keepBase = Math.max(0, toBaseQty(product, newQty) - sentBase);
        const excess = Math.max(0, holds.held + waitingBase - keepBase);
        removedWaiting = Math.min(waitingBase, excess);
        releasedHeld = excess - removedWaiting;
        if (releasedHeld > 0) assertMovable(holds, product, releasedHeld, order.orderNumber);
        if (removedWaiting > 0) {
          const shrink = await shrinkWaitingTx(tx, { salesOrderLineId: line.id, base: removedWaiting, product, order, reason, actorUserId, note: `line reduced to ${newQty} ${unitWord}` });
          onPurchaseOrder = shrink.onPurchaseOrder;
          demandsCancelled = shrink.demandsCancelled;
        }
        if (releasedHeld > 0) {
          const chunks = takeChunks(holds, releasedHeld);
          lots = lotsText(product, chunks);
          await releaseChunksTx(tx, chunks, {
            opId, type: 'release', product, reason: `${order.orderNumber} line reduced by ${actorName}: ${reason}`, actorUserId,
            orderNumber: order.orderNumber, reservationMeta: { kind: 'line_reduced', reason, by: actorUserId }, ledgerMeta: { lineReduceId: opId },
          });
          await noteBookingTx(tx, { salesOrderLineId: line.id, delta: -releasedHeld, actorUserId, reason });
          fills = await fillOthersTx(tx, product.id, line.id, { actorUserId, sourceDocumentNo: `(freed by a reduced line on ${order.orderNumber})` });
        }
      }

      const { oldLineTotal, lineMoney, oldOrderTotal, newOrderTotal } = await this.applyLineQuantityTx(tx, { order, line, oldQty, newQty, reason, actorUserId });

      // The quote offers the quantity again ("Order remaining").
      if (order.quoteId) await this.returnQuantityToQuoteTx(tx, order.quoteId, line.lineKey, oldQty - newQty);
      if (product) {
        await refreshLinesTx(tx, order, [line.id], product);
        if (newQty === 0) await tx.salesOrderLine.update({ where: { id: line.id }, data: { status: 'cancelled', reservedQuantity: 0, backorderedQuantity: 0, updatedAt: new Date() } });
      } else if (order.quoteId) {
        await syncSalesOrderLinesForQuoteTx(tx, order.quoteId);
        if (newQty === 0) await tx.salesOrderLine.update({ where: { id: line.id }, data: { status: 'cancelled', updatedAt: new Date() } });
      }
      await this.syncPaymentStatusTx(tx, order.id);
      // Reducing a line down to what was sent (or cancelling the last line still to send) can finish the
      // order: the job and order status follow, exactly as after a delivery.
      await refreshOrderFulfilmentStatusTx(tx, order.id);

      const remainingLines = await tx.salesOrderLine.findMany({ where: { salesOrderId: order.id }, select: { id: true, orderedQuantity: true, status: true } }) as any[];
      const lastOpenLine = !remainingLines.some((row) => row.id !== line.id && row.status !== 'cancelled' && n(row.orderedQuantity) > 0) && newQty === 0;
      const freshOrder = await tx.salesOrder.findUnique({ where: { id: order.id }, select: { advanceAmount: true, totalAmount: true, paymentStatus: true, status: true } });
      const finishedText = freshOrder?.status === 'delivered' && order.status !== 'delivered' ? ' Nothing is left to send: the order is now delivered.'
        : freshOrder?.status === 'dispatched' && order.status !== 'dispatched' ? ' Nothing is left to send: everything is on its way.' : '';
      const advance = n(freshOrder?.advanceAmount);
      // The one money reading: refunds already paid back and goods returned are taken into account.
      const paidOver = (await loadOrderMoney(tx, [order.id])).get(order.id)?.extraPaid || 0;
      const fromText = product ? sellingText(product, toBaseQty(product, oldQty)) : `${oldQty} ${unitWord}`;
      const toText = product ? sellingText(product, toBaseQty(product, newQty)) : `${newQty} ${unitWord}`;
      const filled = fills.map((fill) => ({ salesOrderId: fill.salesOrderId, orderNumber: fill.orderNumber, quantity: fill.sellingQuantity, unit: fill.unit, text: fill.text }));
      const stockParts = [
        removedWaiting > 0 ? `${sellingText(product, removedWaiting)} no longer waited for` : '',
        releasedHeld > 0 ? `${sellingText(product, releasedHeld)} of held stock freed${filled.length ? ` (went to ${filled.map((row) => `${row.orderNumber} ${row.text}`).join(', ')})` : ''}` : '',
      ].filter(Boolean);
      const onPoText = onPurchaseOrder.length ? ` ${onPurchaseOrder.map((row) => row.text).join(', ')} already on a purchase order will arrive as free stock.` : '';
      const result = {
        salesOrderId: order.id, orderNumber: order.orderNumber, salesOrderLineId: line.id, sku: line.sku, unit: unitWord,
        fromQuantity: oldQty, toQuantity: newQty, cancelled: newQty === 0, removedWaitingText: removedWaiting > 0 ? sellingText(product, removedWaiting) : '',
        releasedHeldText: releasedHeld > 0 ? sellingText(product, releasedHeld) : '', lots, filled, onPurchaseOrder, demandsCancelled,
        oldLineTotal: round2(oldLineTotal), newLineTotal: lineMoney.grossLineTotal, oldOrderTotal: round2(oldOrderTotal), newOrderTotal,
        advanceAmount: advance, paidOver, paymentStatus: freshOrder?.paymentStatus || order.paymentStatus, lastOpenLine, orderStatus: freshOrder?.status || order.status,
        message: `${line.sku} on ${order.orderNumber} ${newQty === 0 ? 'cancelled' : `reduced from ${fromText} to ${toText}`}. Order value ${money(round2(oldOrderTotal))} → ${money(newOrderTotal)}.${stockParts.length ? ` ${stockParts.join('; ')}.` : ''}${onPoText}${paidOver > 0 ? ` The customer has paid ${money(paidOver)} more than this order needs. Refund it or use it on another order, from Customer Accounts.` : ''}${lastOpenLine ? ' This was the last open line. Use Cancel order to close the order.' : ''}${finishedText}`,
      };
      await tx.auditEvent.create({
        data: {
          id: ulid(), actorUserId, action: 'order.line_reduced', entityType: 'SalesOrder', entityId: order.id,
          summary: `${actorName} ${newQty === 0 ? `cancelled the ${line.sku} line (${fromText})` : `reduced ${line.sku} from ${fromText} to ${toText}`} on ${order.orderNumber}. Reason: ${reason}. Order value ${money(round2(oldOrderTotal))} → ${money(newOrderTotal)}.${onPoText}`,
          metadata: JSON.parse(JSON.stringify({ salesOrderId: order.id, salesOrderLineId: line.id, productId: line.productId, sku: line.sku, quantity: oldQty - newQty, unit: unitWord, fromQuantity: oldQty, toQuantity: newQty, reason, oldOrderTotal, newOrderTotal, oldLineTotal, newLineTotal: lineMoney.grossLineTotal, idempotencyKey: idempotencyKey || null, result })),
        },
      });
      await saveReasonUse(tx, why, { entityType: 'SalesOrder', entityId: order.id, actorUserId, quantity: oldQty - newQty, unit: unitWord.toUpperCase(), amount: round2(oldOrderTotal - newOrderTotal) });
      const message = `${line.sku} on ${order.orderNumber} ${newQty === 0 ? 'cancelled' : `reduced from ${fromText} to ${toText}`} by ${actorName}. Reason: ${reason}. Order value is now ${money(newOrderTotal)}.`;
      const goodsMessage = `${line.name} on ${order.orderNumber} ${newQty === 0 ? 'cancelled' : `reduced from ${fromText} to ${toText}`} by ${actorName}. Reason: ${reason}.`;
      await notifyTx(tx, [
        { title: newQty === 0 ? 'Order line cancelled' : 'Order line reduced', message, order, targetUserId: order.ownerId, metadata: { salesOrderId: order.id, sku: line.sku, fromQuantity: oldQty, toQuantity: newQty, reason } },
        { title: newQty === 0 ? 'Order line cancelled' : 'Order line reduced', message, order, targetRole: 'owner', metadata: { salesOrderId: order.id, sku: line.sku, fromQuantity: oldQty, toQuantity: newQty, reason } },
        { title: newQty === 0 ? 'Order line cancelled: do not send it' : 'Order line reduced', message: goodsMessage, order, targetRole: 'dispatch_ops', metadata: { salesOrderId: order.id, sku: line.sku, fromQuantity: oldQty, toQuantity: newQty, reason } },
      ]);
      return result;
    });
  }

  /**
   * Orders more of one line, at the rate already on the order, instead of cancelling the order and making
   * it again. Free stock is held first; the rest waits. What this line's own purchase order already
   * brings beyond its need covers the waiting part before anything more is asked for.
   */
  increaseOrderLine(input: { salesOrderLineId: string; newQuantity: number; reason: string; idempotencyKey?: string }, actorUserId: string) {
    return this.serializable(async (tx) => {
      const why = await readReason(tx, 'line_increase', input.reason, { missing: 'Enter why the line is increased. The salesperson sees it.' });
      const reason = why.text;
      const idempotencyKey = String(input.idempotencyKey || '').trim();
      const repeated = await repeatedResultTx(tx, 'order.line_increased', idempotencyKey);
      if (repeated) return repeated;
      const { line, order, product } = await loadLineTx(tx, input.salesOrderLineId);
      if (!isLive(order) || order.status === 'dispatched') {
        throw new BadRequestException(order.status === 'dispatched' || order.status === 'delivered'
          ? `Everything on ${order.orderNumber} has already left. Make a new order for the extra quantity.`
          : `${order.orderNumber} is ${order.status}.`);
      }
      const oldQty = n(line.orderedQuantity);
      if (String(line.status) === 'cancelled' || oldQty <= 0) throw new BadRequestException(`${line.sku} on ${order.orderNumber} is cancelled. Make a new order for it.`);
      if (!product) throw new BadRequestException(`${line.sku} is a special-order item. Make a new order for the extra quantity.`);
      const unitWord = sellingUnitLabel(product);
      const { selling: newQty } = sellingToBase(product, input.newQuantity, line.sku);
      if (newQty <= oldQty) throw new BadRequestException(`Enter more than the ordered ${oldQty} ${unitWord}. To order less, use Reduce or cancel line.`);
      // One-off items are never bought again: the extra must be on the shelf.
      await assertOneOffOrderStockTx(tx, [{ productId: product.id, qty: newQty - oldQty }]);

      const actorName = await actorNameTx(tx, actorUserId);
      const { oldLineTotal, lineMoney, oldOrderTotal, newOrderTotal } = await this.applyLineQuantityTx(tx, { order, line, oldQty, newQty, reason, actorUserId });
      // The new total is already saved, so the credit position includes it: ask for no more than that.
      if (order.paymentMode === 'credit') await assertCustomerCreditAvailableTx(tx, order.customerId, 0);

      const extraBase = toBaseQty(product, newQty) - toBaseQty(product, oldQty);
      const heldBase = await this.holdFreeStockTx(tx, { order, line, product, base: extraBase, actorUserId });
      const waitingBase = extraBase - heldBase;
      const coming = waitingBase > 0 ? await this.addWaitingTx(tx, { order, line, product, base: waitingBase, reason, actorUserId }) : { onPo: 0, toOrder: 0 };

      if (order.quoteId) await this.returnQuantityToQuoteTx(tx, order.quoteId, line.lineKey, oldQty - newQty);
      await refreshLinesTx(tx, order, [line.id], product);
      await this.syncPaymentStatusTx(tx, order.id);
      await refreshOrderFulfilmentStatusTx(tx, order.id);

      const freshOrder = await tx.salesOrder.findUnique({ where: { id: order.id }, select: { paymentStatus: true, status: true } });
      const fromText = sellingText(product, toBaseQty(product, oldQty));
      const toText = sellingText(product, toBaseQty(product, newQty));
      const stockText = [
        heldBase > 0 ? `${sellingText(product, heldBase)} held from stock` : '',
        coming.onPo > 0 ? `${sellingText(product, coming.onPo)} covered by goods already on a purchase order` : '',
        coming.toOrder > 0 ? `${sellingText(product, coming.toOrder)} to order from the supplier` : '',
      ].filter(Boolean).join('; ');
      const result = {
        salesOrderId: order.id, orderNumber: order.orderNumber, salesOrderLineId: line.id, sku: line.sku, unit: unitWord, fromQuantity: oldQty, toQuantity: newQty,
        heldText: heldBase > 0 ? sellingText(product, heldBase) : '', onPurchaseOrderText: coming.onPo > 0 ? sellingText(product, coming.onPo) : '', toOrderText: coming.toOrder > 0 ? sellingText(product, coming.toOrder) : '',
        oldLineTotal: round2(oldLineTotal), newLineTotal: lineMoney.grossLineTotal, oldOrderTotal: round2(oldOrderTotal), newOrderTotal,
        paymentStatus: freshOrder?.paymentStatus || order.paymentStatus, orderStatus: freshOrder?.status || order.status,
        message: `${line.sku} on ${order.orderNumber} increased from ${fromText} to ${toText}. Order value ${money(round2(oldOrderTotal))} → ${money(newOrderTotal)}. ${stockText}.`,
      };
      await tx.auditEvent.create({
        data: {
          id: ulid(), actorUserId, action: 'order.line_increased', entityType: 'SalesOrder', entityId: order.id,
          summary: `${actorName} increased ${line.sku} from ${fromText} to ${toText} on ${order.orderNumber}. Reason: ${reason}. Order value ${money(round2(oldOrderTotal))} → ${money(newOrderTotal)}. ${stockText}.`,
          metadata: JSON.parse(JSON.stringify({ salesOrderId: order.id, salesOrderLineId: line.id, productId: line.productId, sku: line.sku, quantity: newQty - oldQty, unit: unitWord, fromQuantity: oldQty, toQuantity: newQty, reason, oldOrderTotal, newOrderTotal, idempotencyKey: idempotencyKey || null, result })),
        },
      });
      await saveReasonUse(tx, why, { entityType: 'SalesOrder', entityId: order.id, actorUserId, quantity: newQty - oldQty, unit: unitWord.toUpperCase(), amount: round2(newOrderTotal - oldOrderTotal) });
      const message = `${line.sku} on ${order.orderNumber} increased from ${fromText} to ${toText} by ${actorName}. Reason: ${reason}. ${stockText}. Order value is now ${money(newOrderTotal)}.`;
      const metadata = { salesOrderId: order.id, sku: line.sku, fromQuantity: oldQty, toQuantity: newQty, reason };
      await notifyTx(tx, [
        { title: 'Order line increased', message, order, targetUserId: order.ownerId, metadata },
        { title: 'Order line increased', message, order, targetRole: 'owner', metadata },
        { title: 'Order line increased', message: message.replace(/ Order value is now .*$/, ''), order, targetRole: 'dispatch_ops', metadata },
      ]);
      return result;
    });
  }

  /** Holds free stock for a line, as when an order is made: whole boxes only for a box-only tile. Returns base units held. */
  private async holdFreeStockTx(tx: any, args: { order: any; line: any; product: any; base: number; actorUserId: string }) {
    const { order, line, product, base, actorUserId } = args;
    const factor = stockFactor(product);
    let quantity = Math.min(base, await reservableLotQuantityTx(tx, product.id));
    if (quantity < base && factor > 1 && !product.allowLoose && !isAreaStock(product)) quantity = Math.floor(quantity / factor) * factor;
    if (quantity <= 0) return 0;
    const reservation = await tx.reservation.create({ data: {
      id: ulid(), quoteId: order.quoteId || null, salesOrderId: order.id, salesOrderLineId: line.id, productId: product.id, quantity, status: 'reserved', updatedAt: new Date(),
    } });
    const allocations = await reserveAvailableLotsTx(tx, { reservationId: reservation.id, salesOrderLineId: line.id, productId: product.id, quantity, actorUserId, quoteId: order.quoteId || null, orderNumber: order.orderNumber });
    const locations = Array.from(new Set(allocations.map((row: any) => row.locationId)));
    await tx.reservation.update({ where: { id: reservation.id }, data: { locationId: locations.length === 1 ? locations[0] : null, updatedAt: new Date() } });
    await noteBookingTx(tx, { salesOrderLineId: line.id, delta: quantity, actorUserId, reason: 'Order increased' });
    return quantity;
  }

  /**
   * More of the line waits for stock. It joins the line's own waiting row and purchase demand when there
   * is one, best the one whose POs bring more than the row waits for (after an earlier reduce, or goods
   * taken over from a cancelled order), so those goods are not bought twice. Returns, of `base`, what is
   * already on a PO and what is still to order.
   */
  private async addWaitingTx(tx: any, args: { order: any; line: any; product: any; base: number; reason: string; actorUserId: string }) {
    const { order, line, product, base, reason, actorUserId } = args;
    const now = new Date();
    const rows = await tx.reservation.findMany({ where: { salesOrderLineId: line.id, status: { in: ['backordered', 'released'] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) as any[];
    const demands = rows.length ? await tx.purchaseDemand.findMany({ where: { sourceReservationId: { in: rows.map((row) => row.id) }, status: { in: ACTIVE_DEMAND_STATUSES } } }) as any[] : [];
    const options = demands.map((demand) => {
      const row = rows.find((item) => item.id === demand.sourceReservationId);
      const waits = row.status === 'backordered' ? n(row.quantity) : 0;
      // What its POs still bring, in full: more than the demand itself needs when it was reduced or took goods over.
      const incoming = Math.max(demandOnPoQuantity(demand), n(demand.orderedQuantity) - n(demand.receivedQuantity));
      return { demand, row, waits, incoming, spare: Math.max(0, incoming - waits) };
    }).filter((item) => item.waits > 0 || item.spare > 0).sort((a, b) => b.spare - a.spare);
    const best = options[0];
    if (!best) {
      const row = await tx.reservation.create({ data: {
        id: ulid(), quoteId: order.quoteId || null, salesOrderId: order.id, salesOrderLineId: line.id, productId: product.id, quantity: base, status: 'backordered', owed: false,
        metadata: { increased: { reason, by: actorUserId, at: now.toISOString() } }, updatedAt: now,
      } });
      await createDemandForReservationTx(tx, { reservation: row, order, product, note: `line increased, ${sellingText(product, base)} more needed`, metadata: { increased: true } });
      return { onPo: 0, toOrder: base };
    }
    const waits = best.waits + base;
    await tx.reservation.update({ where: { id: best.row.id }, data: { quantity: waits, status: 'backordered', updatedAt: now } });
    const received = n(best.demand.receivedQuantity);
    // The on-a-PO part is written out in full: a row that read as wholly on its PO now has a part still to order.
    const next = { ...best.demand, status: 'open', orderedQuantity: received + best.incoming, quantity: received + Math.max(best.incoming, quantityToBuy(best.demand, waits)) };
    const demandMeta = meta(best.demand.metadata);
    await tx.purchaseDemand.update({ where: { id: best.demand.id }, data: {
      quantity: next.quantity, orderedQuantity: next.orderedQuantity, status: activeDemandStatus(next),
      metadata: { ...demandMeta, increasedByOrderChange: [...(Array.isArray(demandMeta.increasedByOrderChange) ? demandMeta.increasedByOrderChange : []), { quantity: base, reason, by: actorUserId, at: now.toISOString() }] },
      updatedAt: now,
    } });
    const onPo = Math.min(base, best.spare);
    return { onPo, toOrder: base - onPo };
  }

  /** Deliver complete only: part challans are refused (an owner can override on the challan). */
  setOrderDeliverComplete(salesOrderId: string, value: boolean, reasonInput: string | null | undefined, actorUserId: string) {
    return this.serializable(async (tx) => {
      const given = await readReason(tx, 'complete_only', reasonInput, { missing: 'Choose why the delivery rule changes.' });
      const reason = given.text;
      const order = await tx.salesOrder.findUnique({ where: { id: String(salesOrderId || '') } });
      if (!order) throw new NotFoundException('Sales order not found.');
      if (order.status === 'cancelled') throw new BadRequestException(`${order.orderNumber} is cancelled.`);
      if (Boolean(order.deliverComplete) === Boolean(value)) return { salesOrderId: order.id, orderNumber: order.orderNumber, deliverComplete: Boolean(value), changed: false };
      await tx.salesOrder.update({ where: { id: order.id }, data: { deliverComplete: Boolean(value), updatedAt: new Date() } });
      await saveReasonUse(tx, given, { entityType: 'SalesOrder', entityId: order.id, actorUserId });
      const actorName = await actorNameTx(tx, actorUserId);
      const summary = value
        ? `${actorName} set ${order.orderNumber} to deliver complete only. Part challans are refused unless an owner overrides. Reason: ${reason}.`
        : `${actorName} allowed part deliveries on ${order.orderNumber} again. Reason: ${reason}.`;
      await tx.auditEvent.create({
        data: { id: ulid(), actorUserId, action: 'order.deliver_complete_changed', entityType: 'SalesOrder', entityId: order.id, summary, metadata: { salesOrderId: order.id, from: Boolean(order.deliverComplete), to: Boolean(value), reason } },
      });
      await notifyTx(tx, [
        { title: value ? 'Order set to deliver complete only' : 'Part deliveries allowed again', message: summary, order, targetUserId: order.ownerId, metadata: { salesOrderId: order.id, deliverComplete: Boolean(value), reason } },
        { title: value ? 'Order set to deliver complete only' : 'Part deliveries allowed again', message: summary, order, targetRole: 'dispatch_ops', metadata: { salesOrderId: order.id, deliverComplete: Boolean(value), reason } },
      ]);
      return { salesOrderId: order.id, orderNumber: order.orderNumber, deliverComplete: Boolean(value), changed: true };
    });
  }

  /**
   * Orders holding stock of an item that is not on a pick list yet (what "Take from" and "Move" can use),
   * latest promise first. Quantities in the order line's selling unit.
   */
  async orderStockHolders(productId: string, options: { excludeSalesOrderId?: string | null; ownerId?: string | null } = {}) {
    const db: any = this.prisma;
    const product = await db.product.findUnique({ where: { id: String(productId || '') } });
    if (!product) throw new NotFoundException('Item not found.');
    const reservations = await db.reservation.findMany({ where: { productId: product.id, status: 'reserved', quantity: { gt: 0 }, salesOrderId: { not: null }, salesOrderLineId: { not: null } }, select: { salesOrderId: true, salesOrderLineId: true } }) as any[];
    const lineIds = Array.from(new Set(reservations.map((row) => row.salesOrderLineId))) as string[];
    const orderIds = Array.from(new Set(reservations.map((row) => row.salesOrderId).filter((id) => id !== options.excludeSalesOrderId))) as string[];
    if (!lineIds.length || !orderIds.length) return [];
    const [orders, lines]: any[] = await Promise.all([
      db.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, orderNumber: true, status: true, customerId: true, ownerId: true, promisedDate: true, billTo: true, createdAt: true } }),
      db.salesOrderLine.findMany({ where: { id: { in: lineIds } }, select: { id: true, salesOrderId: true, sku: true, area: true, unit: true, orderedQuantity: true } }),
    ]);
    const customers: any[] = await db.customer.findMany({ where: { id: { in: Array.from(new Set((orders as any[]).map((row) => row.customerId))) as string[] } } });
    const owners: any[] = await db.user.findMany({ where: { id: { in: Array.from(new Set((orders as any[]).map((row) => row.ownerId).filter(Boolean))) as string[] } }, select: { id: true, name: true } });
    const customerById = new Map(customers.map((row) => [row.id, row]));
    const ownerById = new Map(owners.map((row) => [row.id, row.name]));
    // A salesperson (ownerId set) sees only their own orders, as on salesOrder / salesOrderDetail.
    const orderById = new Map((orders as any[]).filter((row) => isLive(row) && (!options.ownerId || row.ownerId === options.ownerId)).map((row) => [row.id, row]));
    const rows: any[] = [];
    for (const line of lines as any[]) {
      const order = orderById.get(line.salesOrderId);
      if (!order) continue;
      const holds = await lineHoldsTx(db, line.id);
      if (holds.movable <= 0) continue;
      const party = documentParty({ billTo: order.billTo }, customerById.get(order.customerId) || {});
      rows.push({
        salesOrderId: order.id, orderNumber: order.orderNumber, salesOrderLineId: line.id, productId: product.id, sku: product.sku, area: line.area,
        customerId: order.customerId, customerName: customerById.get(order.customerId)?.name || '', label: party.label,
        ownerId: order.ownerId, ownerName: ownerById.get(order.ownerId) || null,
        promisedDate: order.promisedDate ? new Date(order.promisedDate).toISOString() : null, promiseText: promiseText(order.promisedDate),
        unit: sellingUnitLabel(product), quantity: toSellingQtyFloor(product, holds.movable), quantityText: sellingText(product, holds.movable),
        heldQuantity: toSellingQtyFloor(product, holds.held), onPickQuantity: toSellingQtyFloor(product, holds.onPick),
      });
    }
    rows.sort((a, b) => {
      if (a.promisedDate === b.promisedDate) return String(b.orderNumber).localeCompare(String(a.orderNumber));
      if (!a.promisedDate) return 1;
      if (!b.promisedDate) return -1;
      return new Date(b.promisedDate).getTime() - new Date(a.promisedDate).getTime();
    });
    return rows;
  }

  /** Order lines waiting for an item (where held stock could be moved to), earliest promise first. */
  async orderLinesWaitingFor(productId: string, options: { excludeSalesOrderId?: string | null; ownerId?: string | null } = {}) {
    const db: any = this.prisma;
    const product = await db.product.findUnique({ where: { id: String(productId || '') } });
    if (!product) throw new NotFoundException('Item not found.');
    const rows = await db.reservation.findMany({ where: { productId: product.id, status: 'backordered', quantity: { gt: 0 }, salesOrderId: { not: null }, salesOrderLineId: { not: null } }, select: { salesOrderId: true, salesOrderLineId: true, quantity: true, owed: true } }) as any[];
    const byLine = new Map<string, { salesOrderId: string; base: number; owed: boolean }>();
    for (const row of rows) {
      if (row.salesOrderId === options.excludeSalesOrderId) continue;
      const entry = byLine.get(row.salesOrderLineId) || { salesOrderId: row.salesOrderId, base: 0, owed: false };
      entry.base += n(row.quantity);
      entry.owed = entry.owed || Boolean(row.owed);
      byLine.set(row.salesOrderLineId, entry);
    }
    if (!byLine.size) return [];
    const orderIds = Array.from(new Set(Array.from(byLine.values()).map((row) => row.salesOrderId)));
    const [orders, lines]: any[] = await Promise.all([
      db.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, orderNumber: true, status: true, customerId: true, ownerId: true, promisedDate: true, billTo: true } }),
      db.salesOrderLine.findMany({ where: { id: { in: Array.from(byLine.keys()) } }, select: { id: true, area: true } }),
    ]);
    const customers: any[] = await db.customer.findMany({ where: { id: { in: Array.from(new Set((orders as any[]).map((row) => row.customerId))) as string[] } } });
    const customerById = new Map(customers.map((row) => [row.id, row]));
    const orderById = new Map((orders as any[]).filter((row) => isLive(row) && (!options.ownerId || row.ownerId === options.ownerId)).map((row) => [row.id, row]));
    const areaById = new Map((lines as any[]).map((row) => [row.id, row.area]));
    const result: any[] = [];
    for (const [lineId, entry] of byLine.entries()) {
      const order = orderById.get(entry.salesOrderId);
      if (!order) continue;
      result.push({
        salesOrderId: order.id, orderNumber: order.orderNumber, salesOrderLineId: lineId, area: areaById.get(lineId) || null,
        label: documentParty({ billTo: order.billTo }, customerById.get(order.customerId) || {}).label,
        promisedDate: order.promisedDate ? new Date(order.promisedDate).toISOString() : null, promiseText: promiseText(order.promisedDate),
        owed: entry.owed, unit: sellingUnitLabel(product), waitingQuantity: toSellingQtyCeil(product, entry.base), waitingText: sellingText(product, entry.base),
      });
    }
    result.sort((a, b) => (a.promisedDate ? new Date(a.promisedDate).getTime() : Infinity) - (b.promisedDate ? new Date(b.promisedDate).getTime() : Infinity) || String(a.orderNumber).localeCompare(String(b.orderNumber)));
    return result;
  }

  /** For order creation screens: free stock and who holds stock, per item, in one call. */
  async orderStockPositions(productIds: string[], options: { excludeSalesOrderId?: string | null; ownerId?: string | null } = {}) {
    const ids = Array.from(new Set((productIds || []).map((id) => String(id || '').trim()).filter(Boolean))).slice(0, 100);
    const products = ids.length ? await this.prisma.product.findMany({ where: { id: { in: ids } } }) : [];
    const result: any[] = [];
    for (const product of products as any[]) {
      const free = await reservableLotQuantityTx(this.prisma, product.id);
      result.push({
        productId: product.id, sku: product.sku, unit: sellingUnitLabel(product), piecesPerUnit: stockFactor(product),
        freeQuantity: toSellingQtyFloor(product, free), freeText: sellingText(product, free),
        holders: await this.orderStockHolders(product.id, options),
      });
    }
    return result;
  }

  /** Batch-mix warnings for an order's held lots, or for one pick list's lots. */
  async orderBatchWarnings(salesOrderId: string, pickListId?: string | null) {
    const db: any = this.prisma;
    if (pickListId) {
      // Only this order's own pick: the caller was checked against the order, not the pick.
      const pick = await db.pickList.findUnique({ where: { id: pickListId }, select: { id: true, salesOrderId: true } });
      if (!pick || pick.salesOrderId !== salesOrderId) throw new BadRequestException('That pick list is not for this order.');
      const rows = await db.pickLine.findMany({ where: { pickListId, status: { not: 'cancelled' } }, select: { salesOrderLineId: true, lotId: true } });
      return batchWarningsTx(db, rows);
    }
    const lines = await db.salesOrderLine.findMany({ where: { salesOrderId }, select: { id: true } });
    const rows = lines.length ? await db.lotReservation.findMany({ where: { salesOrderLineId: { in: lines.map((row: any) => row.id) }, status: 'reserved', quantity: { gt: 0 } }, select: { salesOrderLineId: true, lotId: true } }) : [];
    return batchWarningsTx(db, rows);
  }

  /**
   * Sets the freight, loading and unloading the customer pays on one order. They are part of the order
   * total, so the balance, credit room and payment status follow. The goods and their rates do not change.
   */
  setOrderCharges(salesOrderId: string, chargesInput: unknown, reasonInput: unknown, actorUserId: string) {
    const { charges, total } = parseCharges(chargesInput);
    return this.serializable(async (tx) => {
      const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId } });
      if (!order) throw new NotFoundException('Sales order not found');
      if (order.status === 'cancelled') throw new BadRequestException(`${order.orderNumber} is cancelled, so its charges cannot be changed.`);
      refuseDueOnCounterSale(order, 'its charges cannot be changed');
      const given = await readOptionalReason(tx, 'charges_change', reasonInput);
      const reason = given?.text || '';
      const oldChargesTotal = n(order.chargesTotal);
      const oldOrderTotal = n(order.totalAmount);
      const goods = addMoney(oldOrderTotal, -oldChargesTotal);
      if (total > oldChargesTotal && await tx.salesInvoice.count({ where: { salesOrderId: order.id, status: { not: 'void' } } })) throw new BadRequestException(`${order.orderNumber} already has an invoice, and an invoice cannot carry charges yet. Cancel the invoice first.`);
      if (total > 0 && goods <= 0) throw new BadRequestException(`No goods are left on ${order.orderNumber}, so charges cannot be added.`);
      const newOrderTotal = addMoney(goods, total);
      const text = charges.length ? charges.map((row) => `${row.label} ${money(row.amount)}`).join(', ') : 'none';
      const reply = async (changed: boolean) => {
        const fresh = await tx.salesOrder.findUnique({ where: { id: order.id }, select: { paymentStatus: true } });
        const paidOver = (await loadOrderMoney(tx, [order.id])).get(order.id)?.extraPaid || 0;
        return {
          salesOrderId: order.id, orderNumber: order.orderNumber, charges, chargesTotal: total, oldOrderTotal, newOrderTotal, paidOver, paymentStatus: fresh?.paymentStatus || order.paymentStatus,
          message: changed ? `Charges on ${order.orderNumber}: ${text}. Order value ${money(oldOrderTotal)} → ${money(newOrderTotal)}.${paidOver > 0 ? ` The customer has now paid ${money(paidOver)} more than this order needs.` : ''}` : 'Nothing was changed.',
        };
      };
      if (JSON.stringify(charges) === JSON.stringify(parseCharges(order.charges).charges)) return reply(false);
      await tx.salesOrder.update({ where: { id: order.id }, data: { charges, chargesTotal: total, totalAmount: newOrderTotal, updatedAt: new Date() } });
      await saveReasonUse(tx, given, { entityType: 'SalesOrder', entityId: order.id, actorUserId, amount: total });
      // The new total is already saved, so the credit position includes it: ask for no more than that.
      if (order.paymentMode === 'credit' && total > oldChargesTotal) await assertCustomerCreditAvailableTx(tx, order.customerId, 0);
      await this.syncPaymentStatusTx(tx, order.id);
      const result = await reply(true);
      const actorName = await actorNameTx(tx, actorUserId);
      await tx.auditEvent.create({
        data: {
          id: ulid(), actorUserId, action: 'order.charges_changed', entityType: 'SalesOrder', entityId: order.id,
          summary: `${actorName} set the charges on ${order.orderNumber}: ${text}.${reason ? ` ${reason}.` : ''} Order value ${money(oldOrderTotal)} → ${money(newOrderTotal)}.`,
          metadata: JSON.parse(JSON.stringify({ salesOrderId: order.id, oldCharges: order.charges, newCharges: charges, oldChargesTotal, newChargesTotal: total, oldOrderTotal, newOrderTotal, reason })),
        },
      });
      const message = `Charges on ${order.orderNumber} are now ${text}, set by ${actorName}.${reason ? ` ${reason}.` : ''} Order value is now ${money(newOrderTotal)}.`;
      const metadata = { salesOrderId: order.id, chargesTotal: total };
      await notifyTx(tx, [
        { title: 'Order charges changed', message, order, targetUserId: order.ownerId, metadata },
        { title: 'Order charges changed', message, order, targetRole: 'owner', metadata },
      ]);
      return result;
    });
  }

  // ---------------------------------------------------------------- helpers

  /**
   * The line at its new quantity, at the same rates: the order's JSON lines (what a quote sync rebuilds
   * the order lines from), the order line, and the order total. Reduce and increase both use it.
   */
  private async applyLineQuantityTx(tx: any, args: { order: any; line: any; oldQty: number; newQty: number; reason: string; actorUserId: string }) {
    const { order, line, oldQty, newQty, reason, actorUserId } = args;
    const ratio = newQty / oldQty;
    const jsonLines = normalizeJsonLines(order.lines);
    const index = jsonLines.findIndex((row: any, i: number) => String(row.lineKey || quoteLineKey(row, i)) === line.lineKey || (line.quoteLineId && row.quoteLineId === line.quoteLineId));
    // A quote order rebuilds its lines from this JSON: without the line there, the next sync would undo the change.
    if (index < 0 && order.quoteId) throw new BadRequestException(`${line.sku} could not be matched on ${order.orderNumber}'s saved lines. Nothing was changed.`);
    const oldJson = index >= 0 ? jsonLines[index] : null;
    const scaled = oldJson && newQty > 0 ? this.scaleLine(oldJson, oldQty, newQty) : null;
    const nextLines = index < 0 ? jsonLines : newQty > 0 ? jsonLines.map((row: any, i: number) => (i === index ? scaled : row)) : jsonLines.filter((_row: any, i: number) => i !== index);
    const oldLineTotal = n(line.grossLineTotal || line.lineTotal);
    const lineMoney = scaled
      ? { taxableValue: n(scaled.taxableValue), taxAmount: n(scaled.taxAmount), grossLineTotal: n(scaled.grossLineTotal ?? scaled.lineTotal), quoteDiscountAllocatedInclusive: n(scaled.quoteDiscountAllocatedInclusive) }
      : newQty === 0
        ? { taxableValue: 0, taxAmount: 0, grossLineTotal: 0, quoteDiscountAllocatedInclusive: 0 }
        : { taxableValue: round2(n(line.taxableValue) * ratio), taxAmount: round2(n(line.taxAmount) * ratio), grossLineTotal: round2(oldLineTotal * ratio), quoteDiscountAllocatedInclusive: round2(n(line.quoteDiscountAllocatedInclusive) * ratio) };
    const oldOrderTotal = n(order.totalAmount);
    const totals = index >= 0 ? commercialTotalsFromLines(nextLines) : null;
    // Freight, loading and unloading stay as they are, unless no goods are left on the order at all.
    const goodsLeft = newQty > 0 || await tx.salesOrderLine.count({ where: { salesOrderId: order.id, id: { not: line.id }, orderedQuantity: { gt: 0 }, status: { not: 'cancelled' } } }) > 0;
    const newOrderTotal: number = !goodsLeft ? 0 : totals ? addMoney(totals.grandTotal, order.chargesTotal) : round2(oldOrderTotal - oldLineTotal + lineMoney.grossLineTotal);
    const documents = meta(order.documents);
    await tx.salesOrder.update({
      where: { id: order.id },
      data: {
        lines: nextLines, totalAmount: newOrderTotal, ...(goodsLeft ? {} : { charges: [], chargesTotal: 0 }),
        // With no goods left here, the quote's next order carries its charges instead.
        documents: { ...documents, ...(goodsLeft ? {} : { quoteChargesTaken: false }), ...(totals ? { pricing: { ...meta(documents.pricing), ...totals, subtotal: totals.specialValueInclusive } } : {}) },
        updatedAt: new Date(),
      },
    });
    const history = newQty > oldQty ? 'increases' : 'reductions';
    const lineMeta = meta(line.metadata);
    await tx.salesOrderLine.update({
      where: { id: line.id },
      data: {
        orderedQuantity: newQty,
        taxableValue: lineMoney.taxableValue, taxAmount: lineMoney.taxAmount, grossLineTotal: lineMoney.grossLineTotal, lineTotal: lineMoney.grossLineTotal,
        taxableValueInclusive: lineMoney.taxableValue, taxAmountInclusive: lineMoney.taxAmount, grossLineTotalInclusive: lineMoney.grossLineTotal,
        quoteDiscountAllocatedInclusive: lineMoney.quoteDiscountAllocatedInclusive,
        ...(newQty === 0 ? { status: 'cancelled', reservedQuantity: 0, backorderedQuantity: 0 } : {}),
        metadata: { ...lineMeta, ...(scaled ? { snapshot: scaled } : {}), [history]: [...(Array.isArray(lineMeta[history]) ? lineMeta[history] : []), { from: oldQty, to: newQty, reason, by: actorUserId, at: new Date().toISOString() }] },
        updatedAt: new Date(),
      },
    });
    await refreshCommissionTx(tx, { salesOrderId: order.id, kind: 'order_changed', reason: `${line.name}: ${oldQty} to ${newQty} ${String(line.unit || '').toLowerCase()}. ${reason}`, actorUserId });
    return { oldLineTotal, lineMoney, oldOrderTotal, newOrderTotal };
  }

  /** The JSON line at the new quantity, priced the same way an order is priced from a quote. */
  private scaleLine(line: any, oldQty: number, newQty: number) {
    const ratio = newQty / oldQty;
    const scaledInputs: any = { ...line, qty: newQty, quantity: newQty };
    if (line.pricingQuantity != null && Number(line.pricingQuantity) > 0) scaledInputs.pricingQuantity = Number((Number(line.pricingQuantity) * ratio).toFixed(6));
    if (line.quoteDiscountAllocatedInclusive != null) scaledInputs.quoteDiscountAllocatedInclusive = Number((Number(line.quoteDiscountAllocatedInclusive || 0) * ratio).toFixed(2));
    for (const key of ['requestedArea', 'requestedPieces']) {
      if (line[key] !== undefined && line[key] !== null && line[key] !== '' && Number.isFinite(Number(line[key]))) scaledInputs[key] = key === 'requestedPieces' ? Math.round(Number(line[key]) * ratio) : Number((Number(line[key]) * ratio).toFixed(3));
    }
    try {
      const priced = priceQuoteLines([scaledInputs], { mode: 'FIXED_AMOUNT', value: 0 }, { requireMrp: true, preserveAllocatedDiscount: true }).lines[0];
      // Keep the line's own discount description; only the amounts change.
      return { ...priced, quoteDiscountMode: line.quoteDiscountMode ?? priced.quoteDiscountMode, quoteDiscountValue: line.quoteDiscountValue ?? priced.quoteDiscountValue };
    } catch {
      // A line the pricing rules can no longer read (older data): scale its amounts as they are.
      const fallback: any = { ...scaledInputs };
      for (const key of LINE_MONEY_FIELDS) if (line[key] != null && Number.isFinite(Number(line[key]))) fallback[key] = round2(Number(line[key]) * ratio);
      return fallback;
    }
  }

  /**
   * The current version of the quote gets the quantity back on the same line, so it can be ordered again.
   * A negative quantity (the line was increased) takes more of it: the ordered count may then pass what
   * was quoted, so a later reduce gives back only what the quote had.
   */
  private async returnQuantityToQuoteTx(tx: any, quoteId: string, lineKey: string, quantity: number) {
    if (quantity === 0) return;
    let headId = quoteId;
    for (let guard = 0; guard < 50; guard += 1) {
      const row = await tx.quote.findUnique({ where: { id: headId }, select: { supersededByQuoteId: true } });
      if (!row?.supersededByQuoteId) break;
      headId = row.supersededByQuoteId;
    }
    const head = await tx.quote.findUnique({ where: { id: headId } });
    if (!head || ['cancelled', 'closed'].includes(head.status)) return;
    const quoteLine = await tx.quoteLine.findFirst({ where: { quoteId: head.id, lineKey } });
    if (!quoteLine) return;
    const ordered = Math.max(0, n(quoteLine.orderedQuantity) - quantity);
    await tx.quoteLine.update({
      where: { id: quoteLine.id },
      data: { orderedQuantity: ordered, status: ordered >= n(quoteLine.quantity) ? 'fully_ordered' : ordered > 0 ? 'partially_ordered' : 'quoted', updatedAt: new Date() },
    });
    if (quantity < 0) {
      if (head.status !== 'partially_ordered') return;
      const rows = await tx.quoteLine.findMany({ where: { quoteId: head.id }, select: { quantity: true, orderedQuantity: true, closedQuantity: true } }) as any[];
      if (rows.every((row) => n(row.orderedQuantity) + n(row.closedQuantity) >= n(row.quantity))) await tx.quote.update({ where: { id: head.id }, data: { status: 'confirmed', updatedAt: new Date() } });
      return;
    }
    if (head.status === 'confirmed') await tx.quote.update({ where: { id: head.id }, data: { status: 'partially_ordered', updatedAt: new Date() } });
  }

  /** Same rule as the receivables ledger: what the order has received against its (new) total. */
  private async syncPaymentStatusTx(tx: any, salesOrderId: string) {
    const [order, invoices, payments] = await Promise.all([
      tx.salesOrder.findUnique({ where: { id: salesOrderId }, select: { totalAmount: true, chargesTotal: true, paymentMode: true, status: true } }),
      tx.salesInvoice.findMany({ where: { salesOrderId, status: { not: 'void' } }, select: { id: true, openAmount: true, totalAmount: true } }),
      tx.customerPayment.findMany({ where: { salesOrderId, status: 'posted' }, select: { amount: true, unappliedAmount: true } }),
    ]);
    if (!order) return;
    const appliedToOrder = invoices.length ? await tx.customerAllocation.findMany({
      where: { salesInvoiceId: { in: invoices.map((row: any) => row.id) }, sourceType: 'CustomerPayment', status: 'posted' },
      select: { amount: true },
    }) : [];
    const received = round2(appliedToOrder.reduce((sum: number, row: any) => sum + n(row.amount), 0) + payments.reduce((sum: number, row: any) => sum + n(row.unappliedAmount), 0));
    const orderTotal = round2(n(order.totalAmount));
    const advanceAmount = Math.max(0, Math.min(received, orderTotal));
    if (!invoices.length) {
      const fallback = order.paymentMode === 'credit' ? 'credit' : received >= orderTotal && orderTotal > 0 ? 'paid' : received > 0 ? 'advance' : 'pending_cash';
      const paymentStatus = await storedPaymentStatusTx(tx, salesOrderId, order, fallback);
      await tx.salesOrder.update({ where: { id: salesOrderId }, data: { paymentStatus, advanceAmount, updatedAt: new Date() } });
      return;
    }
    const total = invoices.reduce((sum: number, row: any) => sum + n(row.totalAmount), 0);
    const open = invoices.reduce((sum: number, row: any) => sum + n(row.openAmount), 0);
    const paymentStatus = await storedPaymentStatusTx(tx, salesOrderId, order, open <= 0 ? 'paid' : open < total ? 'partial' : 'awaiting_payment');
    await tx.salesOrder.update({ where: { id: salesOrderId }, data: { paymentStatus, advanceAmount, updatedAt: new Date() } });
  }
}

function round2(value: number) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}
