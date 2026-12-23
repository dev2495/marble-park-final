import { BadRequestException } from '@nestjs/common';
import { ulid } from 'ulid';
import { readQty, readUnit, stockText } from './stone-view';
import { ACTIVE_DEMAND_STATUSES, activeDemandStatus, demandNotOnPoQuantity, demandStillToCome } from './demand-status';

// Goods still coming on purchase orders whose customer order was cancelled (22 Dec 2026).
// Before this, a cancelled and re-made order asked for the same goods again while the first PO was
// still open, so they were bought twice.
//
//  - The same customer's next order for the same item takes the PO line over (`coverFromCancelledOrdersTx`):
//    the line now buys for that order, so nothing is left "to order" for that part.
//  - For anyone else it is only shown as already coming (`spareIncoming`), never taken.

const num = (value: unknown) => Number(value || 0);
const object = (value: unknown): Record<string, any> => (value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as any) } : {});

export const OPEN_PO_STATUSES = ['draft', 'ordered', 'partial_received'];
const DEAD_PO_LINE_STATUSES = ['cancelled', 'partial_received_cancelled', 'received'];
const OPEN_LINE = { status: { notIn: DEAD_PO_LINE_STATUSES }, purchaseOrder: { status: { in: OPEN_PO_STATUSES } } };

export function poLineLeft(line: any): number {
  return Math.max(0, num(line.orderedQuantity) - num(line.receivedQuantity) - num(line.cancelledQuantity));
}

/** The item a demand or PO line is for: its product, or the code and unit of a special-order tile. */
function itemKey(row: any): string {
  return row.productId ? `product:${row.productId}` : `code:${String(row.sku || '').trim().toLowerCase()}:${String(row.unit || '').toUpperCase()}`;
}

/** Active demands whose customer order was cancelled: their PO goods have no order. */
async function orphanDemands(client: any): Promise<any[]> {
  const rows: Array<{ id: string }> = await client.$queryRawUnsafe(
    `SELECT d."id" FROM "PurchaseDemand" d JOIN "SalesOrder" o ON o."id" = d."sourceOrderId"
     WHERE o."status" = 'cancelled' AND d."status" IN ('open', 'ordered', 'partial_received') ORDER BY d."createdAt" ASC, d."id" ASC LIMIT 500`,
  );
  if (!rows.length) return [];
  return client.purchaseDemand.findMany({ where: { id: { in: rows.map((row) => row.id) } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
}

/** Cheap check, outside any transaction, for whether the move below has anything to do. */
export async function hasCoverToMove(client: any): Promise<boolean> {
  const orphans = (await orphanDemands(client)).filter((row) => row.customerId);
  if (!orphans.length) return false;
  const needs = await client.purchaseDemand.findMany({
    where: { id: { notIn: orphans.map((row) => row.id) }, customerId: { in: orphans.map((row) => row.customerId) }, status: { in: ACTIVE_DEMAND_STATUSES } },
  });
  const wanted = new Set(needs.filter((row: any) => demandNotOnPoQuantity(row) > 0).map((row: any) => `${row.customerId}|${itemKey(row)}`));
  return orphans.some((row) => wanted.has(`${row.customerId}|${itemKey(row)}`));
}

/**
 * Hands PO lines of cancelled orders to the same customer's waiting orders for the same item, oldest
 * first. A line moves whole (the supplier's PO is not rewritten); what the new order does not need
 * arrives as free stock. Lines already partly received stay where they are, because their goods
 * receipts point at the first order: those only show as already coming.
 */
export async function coverFromCancelledOrdersTx(tx: any, actorUserId: string) {
  const moved: Array<{ poNumber: string; sku: string; quantity: number; fromOrder: string | null; toOrder: string | null }> = [];
  const orphans = (await orphanDemands(tx)).filter((row) => row.customerId);
  for (const orphan of orphans) {
    const lines = (await tx.purchaseOrderLine.findMany({
      where: { purchaseDemandId: orphan.id, ...OPEN_LINE },
      include: { purchaseOrder: { select: { id: true, poNumber: true, expectedDate: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })).filter((line: any) => num(line.receivedQuantity) === 0 && poLineLeft(line) > 0);
    if (!lines.length) continue;
    let source = orphan;
    for (const line of lines) {
      const candidates = await tx.purchaseDemand.findMany({
        where: {
          customerId: orphan.customerId, status: { in: ACTIVE_DEMAND_STATUSES }, id: { not: orphan.id }, sourceOrderId: { not: null },
          ...(orphan.productId ? { productId: orphan.productId } : { productId: null, sku: orphan.sku, unit: orphan.unit }),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const orders = await tx.salesOrder.findMany({ where: { id: { in: [orphan.sourceOrderId, ...candidates.map((row: any) => row.sourceOrderId)] } }, select: { id: true, orderNumber: true, status: true } });
      const orderById = new Map<string, any>(orders.map((row: any) => [row.id, row]));
      const target = candidates.find((row: any) => demandNotOnPoQuantity(row) > 0 && !['cancelled', 'closed', 'delivered', 'void'].includes(String(orderById.get(row.sourceOrderId)?.status || 'cancelled')));
      if (!target) break;
      const now = new Date();
      const left = poLineLeft(line);
      const from = orderById.get(orphan.sourceOrderId)?.orderNumber || null;
      const to = orderById.get(target.sourceOrderId)?.orderNumber || null;
      await tx.purchaseOrderLine.update({
        where: { id: line.id },
        data: { purchaseDemandId: target.id, metadata: { ...object(line.metadata), movedFromCancelledOrder: { fromOrder: from, toOrder: to, fromDemandId: orphan.id, at: now.toISOString() } }, updatedAt: now },
      });
      const targetMeta = object(target.metadata);
      const next = { ...target, orderedQuantity: num(target.orderedQuantity) + left };
      await tx.purchaseDemand.update({
        where: { id: target.id },
        data: {
          orderedQuantity: next.orderedQuantity,
          // `ordered` is a status the old row may still carry; read it again from the quantities.
          status: activeDemandStatus({ ...next, status: 'open' }),
          expectedDate: target.expectedDate || line.purchaseOrder.expectedDate || null,
          metadata: { ...targetMeta, coveredByIncoming: [...(Array.isArray(targetMeta.coveredByIncoming) ? targetMeta.coveredByIncoming : []), { poNumber: line.purchaseOrder.poNumber, quantity: left, fromOrder: from, at: now.toISOString() }] },
          updatedAt: now,
        },
      });
      // The cancelled order's demand keeps only what else it has on a PO, or what already came in.
      const received = num(source.receivedQuantity);
      const ordered = Math.max(received, num(source.orderedQuantity) - left);
      const quantity = Math.max(received, num(source.quantity) - left);
      const finished = ordered <= received;
      source = await tx.purchaseDemand.update({
        where: { id: orphan.id },
        data: {
          orderedQuantity: ordered,
          ...(finished ? { status: received > 0 ? 'received' : 'cancelled' } : { quantity: Math.max(quantity, ordered) }),
          metadata: { ...object(source.metadata), goodsMovedTo: [...(Array.isArray((source.metadata as any)?.goodsMovedTo) ? (source.metadata as any).goodsMovedTo : []), { poNumber: line.purchaseOrder.poNumber, quantity: left, toOrder: to, at: now.toISOString() }] },
          updatedAt: now,
        },
      });
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: 'purchase_order.goods_moved', entityType: 'PurchaseOrder', entityId: line.purchaseOrder.id,
        summary: `${line.purchaseOrder.poNumber}: ${stockText(line, left)} of ${line.sku} now for ${to || 'another order'} (${from || 'first order'} was cancelled)`,
        metadata: { purchaseOrderLineId: line.id, fromDemandId: orphan.id, toDemandId: target.id, quantity: readQty(line, left), unit: readUnit(line), fromOrder: from, toOrder: to },
      } });
      moved.push({ poNumber: line.purchaseOrder.poNumber, sku: line.sku, quantity: left, fromOrder: from, toOrder: to });
      if (finished) break;
    }
  }
  return moved;
}

export type SpareIncoming = { purchaseOrderId: string; poNumber: string; vendorName: string; quantity: number; kind: 'cancelled_order' | 'restock'; orderNumber: string | null; customerName: string | null };

/** Goods already coming that no live order needs, per item: cancelled orders' POs and restock POs. */
export async function spareIncoming(client: any, demands: any[]): Promise<(row: any) => SpareIncoming[]> {
  const productIds = Array.from(new Set(demands.map((row) => row.productId).filter(Boolean)));
  const skus = Array.from(new Set(demands.filter((row) => !row.productId).map((row) => row.sku).filter(Boolean)));
  if (!productIds.length && !skus.length) return () => [];
  const lines: any[] = await client.purchaseOrderLine.findMany({
    where: { ...OPEN_LINE, OR: [{ productId: { in: productIds } }, { productId: null, sku: { in: skus } }] },
    include: { purchaseOrder: { select: { id: true, poNumber: true, vendorName: true } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const demandIds = Array.from(new Set(lines.map((line) => line.purchaseDemandId).filter(Boolean)));
  const owners: any[] = demandIds.length ? await client.purchaseDemand.findMany({ where: { id: { in: demandIds } } }) : [];
  const orders: any[] = owners.length ? await client.salesOrder.findMany({ where: { id: { in: owners.map((row) => row.sourceOrderId).filter(Boolean) } }, select: { id: true, orderNumber: true, status: true } }) : [];
  const customers: any[] = owners.length ? await client.customer.findMany({ where: { id: { in: owners.map((row) => row.customerId).filter(Boolean) } }, select: { id: true, name: true } }) : [];
  const ownerById = new Map(owners.map((row) => [row.id, row]));
  const orderById = new Map(orders.map((row) => [row.id, row]));
  const customerById = new Map(customers.map((row) => [row.id, row]));
  const byItem = new Map<string, SpareIncoming[]>();
  for (const line of lines) {
    const left = poLineLeft(line);
    const demand: any = line.purchaseDemandId ? ownerById.get(line.purchaseDemandId) : null;
    const order: any = demand?.sourceOrderId ? orderById.get(demand.sourceOrderId) : null;
    const cancelled = order?.status === 'cancelled';
    if (left <= 0 || (demand && !cancelled)) continue;
    const key = itemKey(line);
    byItem.set(key, [...(byItem.get(key) || []), {
      purchaseOrderId: line.purchaseOrder.id, poNumber: line.purchaseOrder.poNumber, vendorName: line.purchaseOrder.vendorName, quantity: left,
      kind: cancelled ? 'cancelled_order' : 'restock', orderNumber: order?.orderNumber || null, customerName: customerById.get(demand?.customerId)?.name || null,
    }]);
  }
  return (row: any) => byItem.get(itemKey(row)) || [];
}

/** Open purchase orders bringing goods for one sales order: what the cancel dialog asks about. */
export async function openPurchaseOrdersOfOrder(client: any, salesOrderId: string) {
  const demands: any[] = await client.purchaseDemand.findMany({ where: { sourceOrderId: salesOrderId }, select: { id: true } });
  if (!demands.length) return [];
  const ids = new Set(demands.map((row) => row.id));
  const lines: any[] = await client.purchaseOrderLine.findMany({ where: { purchaseDemandId: { in: [...ids] }, ...OPEN_LINE }, select: { purchaseOrderId: true, orderedQuantity: true, receivedQuantity: true, cancelledQuantity: true } });
  const poIds = Array.from(new Set(lines.filter((line) => poLineLeft(line) > 0).map((line) => line.purchaseOrderId)));
  if (!poIds.length) return [];
  const pos: any[] = await client.purchaseOrder.findMany({ where: { id: { in: poIds } }, include: { lines: { orderBy: { createdAt: 'asc' } } }, orderBy: { createdAt: 'asc' } });
  return pos.map((po) => {
    const open = po.lines.filter((line: any) => !DEAD_PO_LINE_STATUSES.includes(line.status) && poLineLeft(line) > 0);
    const own = open.filter((line: any) => ids.has(line.purchaseDemandId));
    return {
      id: po.id, poNumber: po.poNumber, vendorName: po.vendorName, expectedDate: po.expectedDate,
      lines: own.map((line: any) => ({ id: line.id, sku: line.sku, name: line.name, unit: line.unit, quantity: poLineLeft(line) })),
      /** Items on this PO for other orders or for stock: they stay on it. */
      otherLines: open.length - own.length,
    };
  });
}

/**
 * Takes a cancelled order's items off one purchase order. Other items on the PO stay. The PO itself
 * is cancelled when nothing else is on it. Run before the order's demands are settled.
 */
export async function cancelOrderItemsOnPoTx(tx: any, args: { purchaseOrderId: string; salesOrderId: string; orderNumber: string; reason: string; actorUserId: string }) {
  const [po] = (await openPurchaseOrdersOfOrder(tx, args.salesOrderId)).filter((row) => row.id === args.purchaseOrderId);
  if (!po) throw new BadRequestException('A purchase order you chose to cancel changed or was received meanwhile. Close this box, open it again and check.');
  const now = new Date();
  for (const { id } of po.lines) {
    const line = await tx.purchaseOrderLine.findUnique({ where: { id } });
    const left = poLineLeft(line);
    await tx.purchaseOrderLine.update({ where: { id }, data: { cancelledQuantity: num(line.cancelledQuantity) + left, status: num(line.receivedQuantity) > 0 ? 'partial_received_cancelled' : 'cancelled', updatedAt: now } });
    const demand = await tx.purchaseDemand.findUnique({ where: { id: line.purchaseDemandId } });
    const received = num(demand.receivedQuantity);
    const next = { ...demand, orderedQuantity: Math.max(received, num(demand.orderedQuantity) - left) };
    await tx.purchaseDemand.update({ where: { id: demand.id }, data: { orderedQuantity: next.orderedQuantity, status: demandStillToCome(next) > 0 ? activeDemandStatus({ ...next, status: 'open' }) : demand.status, updatedAt: now } });
  }
  const live = await tx.purchaseOrder.findUnique({ where: { id: po.id }, include: { lines: true } });
  const done = live.lines.every((line: any) => poLineLeft(line) <= 0);
  const anyReceived = live.lines.some((line: any) => num(line.receivedQuantity) > 0);
  const text = `Order ${args.orderNumber} cancelled: ${args.reason}`;
  await tx.purchaseOrder.update({ where: { id: po.id }, data: {
    ...(done ? { status: anyReceived ? 'received' : 'cancelled', closedAt: now } : {}),
    notes: [String(live.notes || '').trim(), text].filter(Boolean).join('\n'),
    ...(done && !anyReceived ? { metadata: { ...object(live.metadata), cancellation: { reason: text, cancelledAt: now.toISOString(), cancelledBy: args.actorUserId } } } : {}),
    updatedAt: now,
  } });
  await tx.auditEvent.create({ data: {
    id: ulid(), actorUserId: args.actorUserId, action: done && !anyReceived ? 'purchase_order.cancel' : 'purchase_order.items_cancel', entityType: 'PurchaseOrder', entityId: po.id,
    summary: done && !anyReceived ? `Cancelled ${po.poNumber}` : `Took ${po.lines.length} item${po.lines.length === 1 ? '' : 's'} of ${args.orderNumber} off ${po.poNumber}`,
    metadata: { poNumber: po.poNumber, vendorName: po.vendorName, reason: text, salesOrderId: args.salesOrderId, lines: po.lines },
  } });
  return { id: po.id, poNumber: po.poNumber, vendorName: po.vendorName, wholePo: done && !anyReceived };
}
