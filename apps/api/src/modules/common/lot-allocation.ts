import { BadRequestException } from '@nestjs/common';
import { ulid } from 'ulid';
import { applyLotStockPostingTx } from './lot-stock-posting';
import { cleanShade } from './shade';

/**
 * A location whose stock may be promised to an order. Stock in transit between
 * locations, inactive locations and any location flagged
 * `excludeFromAvailableStock` hold goods that cannot be picked today.
 */
export function isReservableLocation(location: any) {
  if (!location) return false;
  if (location.status && location.status !== 'active') return false;
  if (String(location.type || '').toLowerCase() === 'transit') return false;
  if (String(location.code || '').toUpperCase() === 'IN-TRANSIT') return false;
  const metadata = location.metadata && typeof location.metadata === 'object' ? location.metadata : {};
  return metadata.excludeFromAvailableStock !== true;
}

/** Ids of locations whose stock must not be reserved or counted as available. */
export async function nonReservableLocationIdsTx(tx: any): Promise<string[]> {
  const locations = await tx.stockLocation.findMany({ select: { id: true, code: true, type: true, status: true, metadata: true } });
  return (locations as any[]).filter((location) => !isReservableLocation(location)).map((location) => location.id);
}

/** Lot stock of a product that can be reserved now (excludes in-transit and excluded locations). */
export async function reservableLotQuantityTx(tx: any, productId: string): Promise<number> {
  const excluded = await nonReservableLocationIdsTx(tx);
  const result = await tx.inventoryLotBalance.aggregate({
    where: {
      lot: { productId, status: 'active' },
      ...(excluded.length ? { locationId: { notIn: excluded } } : {}),
    },
    _sum: { available: true },
  });
  return Math.max(0, Number(result?._sum?.available || 0));
}

/**
 * The order batches are taken in, so one line gets one shade when that is possible. `balances` come
 * oldest first. A shade the line already holds (or was sent) goes first; then one shade that covers
 * everything still needed, the one with the oldest stock; else oldest first across shades. Batches
 * with no shade written count as one group, so an item without shades keeps its plain oldest-first order.
 */
async function oneShadeFirstTx(tx: any, balances: any[], quantity: number, salesOrderLineId: string, alsoHeld: any[] = []): Promise<any[]> {
  const groups = new Map<string, any[]>();
  for (const row of balances) {
    const shade = cleanShade(row.lot?.shade) || '';
    groups.set(shade, [...(groups.get(shade) || []), row]);
  }
  if (groups.size < 2) return balances;
  const free = (rows: any[]) => rows.reduce((sum, row) => sum + Number(row.available || 0), 0);
  // Groups keep the order of their oldest batch.
  const covering = (rows: any[][], need: number) => rows.find((group) => free(group) >= need);

  const held = await tx.lotReservation.findMany({
    where: { salesOrderLineId, status: { in: ['reserved', 'dispatched'] } }, select: { lot: { select: { shade: true } } },
  });
  const heldShades = new Set([...held, ...alsoHeld].map((row: any) => cleanShade(row.lot?.shade) || ''));
  const same = Array.from(groups.entries()).filter(([shade]) => heldShades.has(shade)).map(([, rows]) => rows);
  const sameEnough = covering(same, quantity);
  if (sameEnough) return sameEnough;
  const first = balances.filter((row) => same.some((group) => group.includes(row)));
  const others = Array.from(groups.values()).filter((group) => !same.includes(group));
  const rest = covering(others, quantity - free(first)) || balances.filter((row) => !first.includes(row));
  return [...first, ...rest];
}

export async function reserveAvailableLotsTx(tx: any, args: {
  reservationId: string;
  salesOrderLineId: string;
  productId: string;
  quantity: number;
  actorUserId: string;
  quoteId?: string | null;
  orderNumber: string;
  /** Batches in the seller's hand (a counter sale): exactly these are held first; only what is left over follows the usual choice. */
  batches?: Array<{ lotId: string; quantity: number }>;
}) {
  const quantity = Math.trunc(Number(args.quantity || 0));
  if (quantity <= 0) return [];
  if (!args.salesOrderLineId) throw new BadRequestException('A sales-order line is required for lot reservation');
  const allBalances = await tx.inventoryLotBalance.findMany({
    where: { available: { gt: 0 }, lot: { productId: args.productId, status: 'active' } },
    include: { lot: true, location: true },
  });
  // In-transit and excluded locations hold goods that cannot be picked: never promise them.
  const balances = allBalances.filter((row: any) => isReservableLocation(row.location));
  balances.sort((left: any, right: any) => {
    const received = new Date(left.lot.receivedAt).getTime() - new Date(right.lot.receivedAt).getTime();
    // One batch in two godowns: the place with more of it first, so an order is not split between them without need.
    return received || String(left.lot.lotNumber).localeCompare(String(right.lot.lotNumber))
      || Number(right.available || 0) - Number(left.available || 0) || String(left.locationId).localeCompare(String(right.locationId));
  });
  const available = balances.reduce((sum: number, row: any) => sum + Number(row.available || 0), 0);
  if (available < quantity) throw new BadRequestException(`Only ${available} units remain available for lot allocation`);

  // What to take from each batch and place, worked out before anything is posted: one posting for each.
  const plan = new Map<any, number>();
  const take = (rows: any[], wanted: number) => {
    let left = wanted;
    for (const row of rows) {
      const quantityHere = Math.min(left, Number(row.available || 0) - (plan.get(row) || 0));
      if (quantityHere <= 0) continue;
      plan.set(row, (plan.get(row) || 0) + quantityHere);
      left -= quantityHere;
    }
    return left;
  };
  let remaining = quantity;
  for (const batch of args.batches || []) {
    if (take(balances.filter((row: any) => row.lotId === batch.lotId), batch.quantity) > 0) throw new BadRequestException('A chosen batch does not have that much free any more. Nothing was saved. Check the batch and try again.');
    remaining -= batch.quantity;
  }
  if (remaining < 0) throw new BadRequestException('The batches add up to more than the quantity. Nothing was saved.');
  if (remaining > 0) {
    const chosen = Array.from(plan.keys());
    // The batches in hand are counted as held, so the rest keeps to their shade when it can.
    const rest = balances.map((row: any) => ({ ...row, available: Number(row.available || 0) - (plan.get(row) || 0) })).filter((row: any) => row.available > 0);
    const order = await oneShadeFirstTx(tx, rest, remaining, args.salesOrderLineId, chosen);
    take(order.map((row: any) => balances.find((own: any) => own.lotId === row.lotId && own.locationId === row.locationId)), remaining);
  }
  const allocations: any[] = [];
  for (const [balance, allocated] of plan) {
    await applyLotStockPostingTx(tx, {
      productId: args.productId, lotId: balance.lotId, locationId: balance.locationId,
      idempotencyKey: `reservation:${args.reservationId}:${balance.lotId}:${balance.locationId}:reserve`,
      type: 'reserve', direction: 'reserve', quantity: allocated, reservedDelta: allocated,
      reason: `Reserved for ${args.orderNumber}`, createdBy: args.actorUserId,
      relatedQuoteId: args.quoteId, referenceType: 'Reservation', referenceId: args.reservationId,
      sourceDocumentNo: args.orderNumber, requireAvailable: true,
      metadata: { salesOrderLineId: args.salesOrderLineId },
    });
    const allocation = await tx.lotReservation.create({
      data: {
        id: ulid(), reservationId: args.reservationId, salesOrderLineId: args.salesOrderLineId,
        lotId: balance.lotId, locationId: balance.locationId, quantity: allocated,
        status: 'reserved', metadata: { orderNumber: args.orderNumber }, updatedAt: new Date(),
      },
    });
    allocations.push(allocation);
  }
  return allocations;
}

/**
 * One entry per batch and godown. An order line can hold one batch in several pieces, so what was sent
 * may list it more than once; stock postings are keyed by batch, and a second one would be skipped as a repeat.
 */
export function mergeBatches<T extends { lotId?: any; locationId?: any; quantity?: any }>(rows: T[]): T[] {
  const merged = new Map<string, T>();
  for (const row of rows || []) {
    const key = `${row.lotId}:${row.locationId}`;
    const same = merged.get(key);
    merged.set(key, { ...(same || row), quantity: Number(same?.quantity || 0) + Number(row.quantity || 0) });
  }
  return Array.from(merged.values());
}

export async function releaseReservedLotsTx(tx: any, args: {
  reservation: any;
  quantity?: number;
  reason: string;
  actorUserId: string;
}) {
  const allocations = await tx.lotReservation.findMany({
    where: { reservationId: args.reservation.id, status: 'reserved' },
    orderBy: { reservedAt: 'asc' },
  });
  let remaining = args.quantity === undefined
    ? allocations.reduce((sum: number, row: any) => sum + Number(row.quantity || 0), 0)
    : Math.trunc(Number(args.quantity || 0));
  for (const allocation of allocations) {
    if (remaining <= 0) break;
    const released = Math.min(remaining, Number(allocation.quantity || 0));
    // Taking the hold first is what stops two people freeing it at the same moment.
    const claimed = await tx.lotReservation.updateMany({
      where: { id: allocation.id, status: 'reserved', quantity: allocation.quantity },
      data: released === Number(allocation.quantity)
        ? { status: 'released', releasedAt: new Date(), updatedAt: new Date() }
        : { quantity: Number(allocation.quantity) - released, updatedAt: new Date() },
    });
    if (claimed.count !== 1) throw new BadRequestException('This held stock was just changed by someone else. Refresh and try again.');
    await applyLotStockPostingTx(tx, {
      productId: args.reservation.productId, lotId: allocation.lotId, locationId: allocation.locationId,
      // A hold can be freed, held again and freed once more, so each time has its own key.
      idempotencyKey: `reservation:${args.reservation.id}:${allocation.id}:release:${ulid()}`,
      type: 'release', direction: 'release', quantity: released, reservedDelta: -released,
      reason: args.reason, createdBy: args.actorUserId, relatedQuoteId: args.reservation.quoteId,
      referenceType: 'Reservation', referenceId: args.reservation.id, requireReserved: true,
    });
    remaining -= released;
  }
  if (remaining > 0) throw new BadRequestException('Reserved lot allocation is lower than the requested release quantity');
}

export async function consumeReservedLotsTx(tx: any, args: {
  reservation: any;
  quantity: number;
  challanId: string;
  challanNumber: string;
  actorUserId: string;
}) {
  const allocations = await tx.lotReservation.findMany({
    where: { reservationId: args.reservation.id, status: 'reserved' },
    include: { lot: true, location: true }, orderBy: { reservedAt: 'asc' },
  });
  let remaining = Math.trunc(Number(args.quantity || 0));
  const consumed: any[] = [];
  for (const allocation of allocations) {
    if (remaining <= 0) break;
    const quantity = Math.min(remaining, Number(allocation.quantity || 0));
    await applyLotStockPostingTx(tx, {
      productId: args.reservation.productId, lotId: allocation.lotId, locationId: allocation.locationId,
      idempotencyKey: `dispatch:${args.challanId}:${args.reservation.id}:${allocation.id}:${quantity}`,
      type: 'dispatch', direction: 'out', quantity, onHandDelta: -quantity, reservedDelta: -quantity,
      reason: `Dispatched on ${args.challanNumber}`, createdBy: args.actorUserId,
      relatedQuoteId: args.reservation.quoteId, relatedChallanId: args.challanId,
      referenceType: 'DispatchChallan', referenceId: args.challanId, sourceDocumentNo: args.challanNumber,
      requireReserved: true, requireOnHand: true,
    });
    consumed.push({ lotId: allocation.lotId, locationId: allocation.locationId, quantity });
    if (quantity === Number(allocation.quantity)) {
      await tx.lotReservation.update({
        where: { id: allocation.id }, data: { status: 'dispatched', releasedAt: new Date(), updatedAt: new Date() },
      });
    } else {
      await tx.lotReservation.update({
        where: { id: allocation.id }, data: { quantity: Number(allocation.quantity) - quantity, updatedAt: new Date() },
      });
    }
    remaining -= quantity;
  }
  if (remaining > 0) throw new BadRequestException('The order does not have enough reserved lot stock to dispatch');
  return consumed;
}

export async function consumeExactReservedLotTx(tx: any, args: {
  salesOrderLineId: string;
  productId: string;
  lotId: string;
  locationId: string;
  quantity: number;
  challanId: string;
  challanNumber: string;
  actorUserId: string;
}) {
  let remaining = Math.trunc(Number(args.quantity || 0));
  if (remaining <= 0) return [];
  const allocations = await tx.lotReservation.findMany({
    where: {
      salesOrderLineId: args.salesOrderLineId,
      lotId: args.lotId,
      locationId: args.locationId,
      status: 'reserved',
    },
    include: { reservation: true },
    orderBy: { reservedAt: 'asc' },
  });
  const consumed: any[] = [];
  for (const allocation of allocations) {
    if (remaining <= 0) break;
    const quantity = Math.min(remaining, Number(allocation.quantity || 0));
    await applyLotStockPostingTx(tx, {
      productId: args.productId, lotId: args.lotId, locationId: args.locationId,
      idempotencyKey: `dispatch:${args.challanId}:pick:${allocation.id}:${quantity}`,
      type: 'dispatch', direction: 'out', quantity, onHandDelta: -quantity, reservedDelta: -quantity,
      reason: `Picked lot dispatched on ${args.challanNumber}`, createdBy: args.actorUserId,
      relatedQuoteId: allocation.reservation.quoteId, relatedChallanId: args.challanId,
      referenceType: 'DispatchChallan', referenceId: args.challanId, sourceDocumentNo: args.challanNumber,
      requireReserved: true, requireOnHand: true,
      metadata: { salesOrderLineId: args.salesOrderLineId, pickControlled: true },
    });
    consumed.push({ lotId: args.lotId, locationId: args.locationId, quantity });
    if (quantity === Number(allocation.quantity)) {
      await tx.lotReservation.update({
        where: { id: allocation.id }, data: { status: 'dispatched', releasedAt: new Date(), updatedAt: new Date() },
      });
    } else {
      await tx.lotReservation.update({
        where: { id: allocation.id }, data: { quantity: Number(allocation.quantity) - quantity, updatedAt: new Date() },
      });
    }
    const reservationRemaining = Math.max(0, Number(allocation.reservation.quantity || 0) - quantity);
    await tx.reservation.update({
      where: { id: allocation.reservationId },
      data: { quantity: reservationRemaining, status: reservationRemaining > 0 ? 'reserved' : 'dispatched', updatedAt: new Date() },
    });
    remaining -= quantity;
  }
  if (remaining > 0) throw new BadRequestException('The scanned pick lot does not have enough reserved quantity to dispatch');
  return consumed;
}
