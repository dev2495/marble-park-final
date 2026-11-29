import { closeFinishedDemandsTx } from './demand-status';

// One rule for an order's dispatch job and order status, read from the order lines (selling
// units). Delivery and challan events call it (dispatch.service), and so does any change to the
// ordered quantity (reducing or cancelling a line), so an order whose every line is done leaves
// the work queues whichever way it got there.

/**
 * Recomputes the dispatch job status and the order status from the order lines and challans.
 * Lines with nothing ordered (a cancelled line) do not count. When every line is delivered the
 * order is finished: see finishDeliveredOrderTx.
 */
export async function refreshDispatchJobStatusTx(tx: any, dispatchJobId: string) {
  const job = await tx.dispatchJob.findUnique({ where: { id: dispatchJobId } });
  if (!job) return;
  const order = job.salesOrderId
    ? await tx.salesOrder.findUnique({ where: { id: job.salesOrderId } }).catch(() => null)
    : job.quoteId ? await tx.salesOrder.findFirst({ where: { quoteId: job.quoteId } }) : null;
  const challans = await tx.dispatchChallan.findMany({ where: { dispatchJobId, status: { in: ['pending', 'dispatched', 'delivered', 'failed_delivery'] } } });
  const orderLines = order ? await tx.salesOrderLine.findMany({ where: { salesOrderId: order.id, orderedQuantity: { gt: 0 } } }) : [];
  const fullyDelivered = orderLines.length > 0 && orderLines.every((line: any) => Number(line.deliveredQuantity || 0) >= Number(line.orderedQuantity || 0));
  const fullyDispatched = orderLines.length > 0 && orderLines.every((line: any) => Number(line.dispatchedQuantity || 0) >= Number(line.orderedQuantity || 0));
  const hasPending = challans.some((challan: any) => challan.status === 'pending');
  const onRoad = challans.some((challan: any) => ['dispatched', 'failed_delivery'].includes(challan.status));
  const nextStatus = fullyDelivered
    ? 'delivered'
    : onRoad || (fullyDispatched && !hasPending)
      ? 'dispatched'
      : hasPending
        ? 'packed'
        : 'pending';
  await tx.dispatchJob.update({ where: { id: dispatchJobId }, data: { status: nextStatus, updatedAt: new Date() } }).catch(() => null);
  // The order itself moves too: delivered when every line is delivered, dispatched
  // when every line has left, and back to open if goods came back.
  if (order && !['cancelled', 'closed'].includes(String(order.status || ''))) {
    const orderStatus = fullyDelivered ? 'delivered' : fullyDispatched ? 'dispatched' : 'open';
    if (orderStatus !== order.status && (orderStatus !== 'open' || ['dispatched', 'delivered'].includes(String(order.status)))) {
      await tx.salesOrder.update({ where: { id: order.id }, data: { status: orderStatus, updatedAt: new Date() } });
    }
    if (fullyDelivered) await finishDeliveredOrderTx(tx, order.id, dispatchJobId);
  }
}

/**
 * Every line is delivered: the order leaves every work queue in the same save.
 * Its purchase demands whose goods came in close, a waiting (backordered) row left
 * behind holds no stock and is released so no later receipt fills it, and the
 * "order awaiting fulfilment" task is resolved. Payment is not touched.
 */
export async function finishDeliveredOrderTx(tx: any, salesOrderId: string, dispatchJobId: string) {
  const now = new Date();
  await closeFinishedDemandsTx(tx, salesOrderId);
  await tx.reservation.updateMany({ where: { salesOrderId, status: 'backordered' }, data: { status: 'released', updatedAt: now } });
  await tx.notification.updateMany({
    where: { type: 'work_dispatch', category: 'action', status: 'open', entityType: 'DispatchJob', entityId: dispatchJobId },
    data: { status: 'resolved', resolvedAt: now, assignedUserId: null },
  });
}

/** The same for an order (its dispatch job found by order, or by quote for older orders). No job: nothing to do. */
export async function refreshOrderFulfilmentStatusTx(tx: any, salesOrderId: string) {
  const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId }, select: { id: true, quoteId: true } });
  if (!order) return;
  const job = (await tx.dispatchJob.findUnique({ where: { salesOrderId: order.id } }).catch(() => null))
    || (order.quoteId ? await tx.dispatchJob.findFirst({ where: { quoteId: order.quoteId, salesOrderId: null } }) : null);
  if (job) await refreshDispatchJobStatusTx(tx, job.id);
}
