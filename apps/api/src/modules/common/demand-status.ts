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
//                     0 = never on a PO; a cancelled PO sets it back to receivedQuantity.
//                     On a PO = something ordered is still to come (`demandOnPurchaseOrder`).
//   metadata.allocatedQuantity
//                     INFORMATION ONLY: how much stock its waiting row has been given so far, from any
//                     source. Never subtracted from anything.
//
// Writers keep one rule: while a demand is NOT on a PO, quantity − receivedQuantity equals what its
// waiting row still waits for. A part fill from stock that did not come on this demand's PO, a
// reduce or a move-in brings it down to that (`notOnPoQuantity`); a full fill or a row that no longer
// waits finishes it (allocated / cancelled). Once it IS on a PO, those changes leave quantity alone:
// the goods are coming, and what its own order no longer needs goes to the next waiting order.
// A PO cancel brings it back to the waiting row. Once a demand is finished (allocated, received,
// closed, cancelled) its quantity is history only.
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

/** The quantity a demand that is not on a PO must have while its row waits for `waitingBase`. */
export function notOnPoQuantity(demand: any, waitingBase: number): number {
  return num(demand?.receivedQuantity) + Math.max(0, Math.trunc(num(waitingBase)));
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
