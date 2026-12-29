import { ulid } from 'ulid';
import { sellingText } from './backorder-fill';
import { shadeText } from './shade';

/**
 * Daily stock bookings (the 7 PM list, client requirement 29 Dec 2026). Every time stock that is already
 * in the godown is held for an order line, or that hold changes, the code that does it calls
 * noteBookingTx in the same transaction. A row says the whole quantity the line holds from then on:
 * that is what must stand set aside with the order's name on it. Goods bought for the order that have
 * just come in are not listed here: they come through the inward list.
 */
export type BookingNote = {
  salesOrderLineId: string | null | undefined;
  /** Base units the line now holds more (+) or less (-). 0 when only the batch changed. */
  delta: number;
  actorUserId: string;
  reason?: string;
};

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

/** "Shade 12, GRN/2026/0012-001, Main godown: 10 Box" per batch the line holds. */
async function heldBatchesTx(tx: any, salesOrderLineId: string, product: any) {
  const rows: any[] = await tx.lotReservation.findMany({
    where: { salesOrderLineId, status: 'reserved', quantity: { gt: 0 } },
    select: { lotId: true, locationId: true, quantity: true, lot: { select: { lotNumber: true, shade: true, shadeNotMarked: true } }, location: { select: { name: true, code: true } } },
    orderBy: { reservedAt: 'asc' },
  });
  const batches = new Map<string, { quantity: number; name: string }>();
  for (const row of rows) {
    const key = `${row.lotId}:${row.locationId}`;
    const marked = row.lot?.shade || row.lot?.shadeNotMarked ? shadeText(row.lot) : '';
    const batch = batches.get(key) || { quantity: 0, name: [marked, row.lot?.lotNumber, clean(row.location?.name || row.location?.code)].filter(Boolean).join(', ') };
    batch.quantity += Number(row.quantity || 0);
    batches.set(key, batch);
  }
  const list = Array.from(batches.values());
  return {
    held: list.reduce((sum, row) => sum + row.quantity, 0),
    text: list.map((row) => (list.length > 1 ? `${row.name}: ${sellingText(product, row.quantity)}` : row.name)).join('; '),
  };
}

/** What a line holds in the godown now, as batches in words. */
export const heldBatchText = heldBatchesTx;

export async function noteBookingTx(tx: any, note: BookingNote) {
  if (!note.salesOrderLineId) return;
  const line = await tx.salesOrderLine.findUnique({ where: { id: note.salesOrderLineId }, include: { order: { select: { id: true, orderNumber: true, channel: true, ownerId: true, customer: { select: { name: true } }, owner: { select: { name: true } } } } } });
  // Goods sold at the counter leave with the customer: nothing to set aside.
  if (!line?.productId || !line.order || line.order.channel === 'counter') return;
  const product = await tx.product.findUnique({ where: { id: line.productId } });
  const { held, text: batchText } = await heldBatchesTx(tx, line.id, product);
  if (note.delta === 0 && held <= 0) return;
  const now = new Date();
  const waiting: any[] = await tx.stockBooking.findMany({ where: { salesOrderLineId: line.id, status: 'pending' }, orderBy: { createdAt: 'asc' } });
  // Two changes nobody acknowledged read as one, from what the team last knew: 10 to 6 to 0 says 10 to 0.
  const last = waiting[waiting.length - 1];
  const before = last ? (last.change === 'booked' ? last.quantity : last.oldQuantity ?? last.quantity) : Math.max(0, held - note.delta);
  // Nobody has set the first lot aside yet and more is held: still one booking, of the new total.
  const stillNew = note.delta > 0 && waiting.length > 0 && waiting.every((row) => row.change === 'booked');
  const change = held <= 0 ? 'released' : before <= 0 || stillNew || last?.change === 'released' ? 'booked' : 'changed';
  if (waiting.length) await tx.stockBooking.updateMany({ where: { id: { in: waiting.map((row) => row.id) } }, data: { status: 'superseded' } });
  await tx.stockBooking.create({
    data: {
      id: ulid(), change, status: 'pending', salesOrderId: line.order.id, salesOrderLineId: line.id, productId: line.productId,
      orderNumber: line.order.orderNumber, customerName: line.order.customer?.name || 'Customer', salespersonId: line.order.ownerId, salespersonName: line.order.owner?.name || '',
      itemName: line.name, itemDetail: Array.from(new Set([product?.dimensions, line.finish, line.brand].map(clean).filter(Boolean))).join(', '),
      batchText, quantity: held, quantityText: sellingText(product, held),
      ...(change === 'booked' ? {} : { oldQuantity: before, oldQuantityText: sellingText(product, before) }),
      reason: clean(note.reason).slice(0, 500), createdBy: note.actorUserId, createdAt: now, pendingSince: waiting[0]?.pendingSince || now,
    },
  });
}

/** Goods of these lines have left: a booking nobody ticked shows what is still here, or closes when nothing is. */
export async function closeSentBookingsTx(tx: any, salesOrderLineIds: Array<string | null | undefined>) {
  const ids = Array.from(new Set(salesOrderLineIds.filter(Boolean))) as string[];
  if (!ids.length) return;
  const waiting: any[] = await tx.stockBooking.findMany({ where: { salesOrderLineId: { in: ids }, status: 'pending' } });
  for (const row of waiting) {
    const product = await tx.product.findUnique({ where: { id: row.productId } });
    const { held, text } = await heldBatchesTx(tx, row.salesOrderLineId, product);
    if (held <= 0) await tx.stockBooking.update({ where: { id: row.id }, data: { status: 'closed' } });
    else if (held !== row.quantity) await tx.stockBooking.update({ where: { id: row.id }, data: { quantity: held, quantityText: sellingText(product, held), batchText: text } });
  }
}
