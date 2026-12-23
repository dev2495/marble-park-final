// One rule for purchase demand quantities and states, read by every screen and count.
//
// Quantities (all base units: pieces for a boxed tile). One demand per waiting reservation row
// (sourceLineKey `reservation:<id>`, unique).
//
//   quantity          what this demand must bring in for its order IN TOTAL, including what already
//                     came in against it on its purchase order(s). Still to buy (not on a PO) or still
//                     to come (on a PO) = quantity − receivedQuantity (`demandStillToCome`).
//   receivedQuantity  accepted on goods receipts of purchase orders raised from this demand.
//   orderedQuantity   put on purchase orders from this demand, in total (includes what came in).
//                     0 = never on a PO; a cancelled PO takes its own still-to-come part back off.
//                     On a PO = something ordered is still to come (`demandOnPurchaseOrder`).
//
// Part on a PO (added 1 Dec 2026): staff may put only part of a demand on a purchase order and the
// rest on later ones (any supplier). Then, of what is still to come (quantity − receivedQuantity):
//   on a PO        orderedQuantity − receivedQuantity                       (`demandOnPoQuantity`)
//   not on a PO    the rest, still on the pending list to order             (`demandNotOnPoQuantity`)
// A demand marked `ordered` before this (orderedQuantity = quantity) reads as wholly on its PO, as
// before. Status stays `open` / `partial_received` while some of it is not on a PO yet, and becomes
// `ordered` only when all of it is. Only the not-on-a-PO part ever shrinks (`notOnPoQuantity`).
//   metadata.allocatedQuantity
//                     INFORMATION ONLY: how much stock its waiting row has been given so far, from any
//                     source. Never subtracted from anything.
//
// Writers keep one rule: while a demand is NOT on a PO, quantity − receivedQuantity equals what its
// waiting row still waits for (part on a PO: the not-on-a-PO part equals what the row waits for
// beyond what its POs still bring). A part fill from stock that did not come on this demand's PO, a
// reduce or a move-in brings it down to that (`notOnPoQuantity`); a full fill or a row that no longer
// waits finishes it (allocated / cancelled). Once it IS on a PO, those changes leave quantity alone:
// the goods are coming, and what its own order no longer needs goes to the next waiting order.
// A PO cancel brings it back to the waiting row. Once a demand is finished (allocated, received,
// closed, cancelled) its quantity is history only.
//
// One exception: a box-only tile that came back broken from a delivery. Its order waits for the broken
// pieces, but suppliers sell and staff receive full boxes, so metadata.buyInPacksOf rounds what is to
// buy up to a full box. The rest of that box arrives as free stock.
//
//   open              raised from an order shortage, not on a purchase order yet ("Not on a PO yet")
//   ordered           on a purchase order, goods not in yet ("On PO, not in yet")
//   partial_received  goods came in, but the order still waits for more ("Goods in, order still waiting")
//   allocated         the goods are held (reserved) for the order, which is not delivered yet ("Held for the order")
//   received          all of it came in as free stock, no order is waiting on it ("Received as free stock")
//   closed            the goods came in and the order was delivered: nothing left to do
//   cancelled         the order was cancelled before it was bought

/** Still waiting on a supplier: what "Pending inward" and every "active demand" count means. */
export const ACTIVE_DEMAND_STATUSES = ['open', 'ordered', 'partial_received'];

/** Never moves again and is never bought, received or filled. */
export const TERMINAL_DEMAND_STATUSES = ['closed', 'cancelled'];

/** Goods are in (or the shortage was filled) and wait only for the order to be delivered. */
export const FINISHED_INWARD_DEMAND_STATUSES = ['received', 'allocated'];

const num = (value: unknown) => Number(value || 0);

/** Something on a purchase order is still to come for this demand. */
export function demandOnPurchaseOrder(demand: any): boolean {
  if (!demand) return false;
  return String(demand.status || '') === 'ordered' || num(demand.orderedQuantity) > num(demand.receivedQuantity);
}

/** Base units still to buy (not on a PO) or still to come (on a PO): quantity − receivedQuantity. */
export function demandStillToCome(demand: any): number {
  if (!demand) return 0;
  return Math.max(0, num(demand.quantity) - num(demand.receivedQuantity));
}

/**
 * Base units of this demand on open purchase orders, still to come. A demand marked `ordered`
 * before orderedQuantity was kept up reads as wholly on its PO.
 */
export function demandOnPoQuantity(demand: any): number {
  if (!demand) return 0;
  const still = demandStillToCome(demand);
  const onPo = Math.max(0, num(demand.orderedQuantity) - num(demand.receivedQuantity));
  if (String(demand.status || '') === 'ordered' && onPo <= 0) return still;
  return Math.min(still, onPo);
}

/** Base units still to buy that are on no purchase order yet: what may go on the next PO. */
export function demandNotOnPoQuantity(demand: any): number {
  if (!demand) return 0;
  return Math.max(0, demandStillToCome(demand) - demandOnPoQuantity(demand));
}

/** Some of it is on no purchase order yet (wholly off a PO, or only part on one). That part may shrink. */
export function demandHasPartToOrder(demand: any): boolean {
  return !demandOnPurchaseOrder(demand) || demandNotOnPoQuantity(demand) > 0;
}

/**
 * The quantity a demand must have while its row waits for `waitingBase`: what came in, plus what its
 * POs still bring, plus what the row waits for beyond that (the part to order). Not on a PO this is
 * received + waiting, as always; a PO part is never taken off.
 */
export function notOnPoQuantity(demand: any, waitingBase: number): number {
  return num(demand?.receivedQuantity) + Math.max(demandOnPoQuantity(demand), quantityToBuy(demand, waitingBase));
}

/** What must be bought for a waiting quantity: the same, or rounded up to full boxes (metadata.buyInPacksOf). */
export function quantityToBuy(demand: any, waitingBase: number): number {
  const pack = Math.max(1, Math.trunc(num(demand?.metadata?.buyInPacksOf)));
  return Math.ceil(Math.max(0, Math.trunc(num(waitingBase))) / pack) * pack;
}

/**
 * Status of an active demand from its quantities: `ordered` only when all still to come is on a PO
 * and nothing came in yet; goods in → `partial_received`; else `open`.
 */
export function activeDemandStatus(demand: any): string {
  const received = num(demand?.receivedQuantity) > 0;
  if (demandNotOnPoQuantity(demand) > 0 || !demandOnPurchaseOrder(demand)) return received ? 'partial_received' : 'open';
  return received ? 'partial_received' : 'ordered';
}

/**
 * Closes the purchase demands of one order once their work is finished: the goods
 * came in (received / allocated) and the order is fully delivered. Runs inside the
 * caller's transaction (delivery or goods receipt). Partly delivered orders and
 * demands still waiting on a supplier are left as they are. Returns how many closed.
 */
export async function closeFinishedDemandsTx(tx: any, salesOrderId: string | null | undefined): Promise<number> {
  if (!salesOrderId) return 0;
  const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId }, select: { id: true, status: true } });
  if (!order || order.status !== 'delivered') return 0;
  const result = await tx.purchaseDemand.updateMany({
    where: { sourceOrderId: salesOrderId, status: { in: FINISHED_INWARD_DEMAND_STATUSES } },
    data: { status: 'closed', updatedAt: new Date() },
  });
  return Number(result?.count || 0);
}

/**
 * One rule for a purchase demand whose customer order was cancelled (the order cancel itself, and the
 * quote clean-up that catches orders cancelled before it ran). Not on a PO: cancelled. On a PO: the
 * part still to order is dropped, the PO part stays on its PO (the goods arrive as free stock) and the
 * demand is marked. Returns what happened, for the caller's counts.
 */
export async function settleDemandOfCancelledOrderTx(
  tx: any,
  demand: any,
  args: { at: Date; actorUserId: string; reason: string; orderNumber?: string | null },
): Promise<{ cancelled: boolean; quantity: number; dropped: number }> {
  if (!demandOnPurchaseOrder(demand)) {
    await tx.purchaseDemand.update({ where: { id: demand.id }, data: { status: 'cancelled', updatedAt: args.at } });
    return { cancelled: true, quantity: num(demand.quantity), dropped: demandStillToCome(demand) };
  }
  const dropped = demandNotOnPoQuantity(demand);
  const trimmed = dropped > 0 ? { ...demand, quantity: num(demand.receivedQuantity) + demandOnPoQuantity(demand) } : null;
  const metadata = demand.metadata && typeof demand.metadata === 'object' && !Array.isArray(demand.metadata) ? demand.metadata : {};
  const orderText = args.orderNumber ? `Customer order ${args.orderNumber}` : 'Customer order';
  await tx.purchaseDemand.update({
    where: { id: demand.id },
    data: {
      ...(trimmed ? { quantity: trimmed.quantity, status: activeDemandStatus(trimmed) } : {}),
      metadata: { ...metadata, sourceOrderCancelled: { at: args.at.toISOString(), by: args.actorUserId, reason: args.reason, ...(dropped > 0 ? { notOnPoDropped: dropped } : {}) } },
      notes: `${demand.notes || ''}${demand.notes ? ' · ' : ''}${orderText} cancelled; this stock will arrive unreserved.`.slice(0, 1000),
      updatedAt: args.at,
    },
  });
  return { cancelled: false, quantity: trimmed ? trimmed.quantity : num(demand.quantity), dropped };
}
