import { BadRequestException, Injectable } from '@nestjs/common';
import { sellingText } from '../common/backorder-fill';
import { indiaDayKey, parseDayKey, startOfIndiaDay } from '../common/india-time';
import { heldBatchText } from '../common/stock-bookings';
import { stockFactor } from '../common/stock-units';
import { PrismaService } from '../prisma/prisma.service';
import { withRemarks } from '../common/line-remarks';

const DAY_MS = 86400000;
const PAGE = 50;
export type BookingFilters = { view?: string | null; day?: string | null; search?: string | null; ownerId?: string | null; page?: number | null };

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

/** The 7 PM list: goods in the godown that an order has just booked, and bookings that changed. Quantities only. */
@Injectable()
export class StockBookingsService {
  constructor(private readonly prisma: PrismaService) {}

  private get db() { return this.prisma as any; }

  private where(filters: BookingFilters) {
    const where: any = {};
    const dayKey = parseDayKey(filters.day) || indiaDayKey();
    const start = startOfIndiaDay(dayKey);
    if (filters.view === 'done') {
      where.status = 'acknowledged';
      where.acknowledgedAt = { gte: start, lt: new Date(start.getTime() + DAY_MS) };
    } else if (filters.view === 'day') {
      where.status = { in: ['pending', 'acknowledged'] };
      where.createdAt = { gte: start, lt: new Date(start.getTime() + DAY_MS) };
    } else where.status = 'pending';
    if (filters.ownerId) where.salespersonId = filters.ownerId;
    const words = clean(filters.search).split(' ').filter(Boolean).slice(0, 6);
    if (words.length) {
      where.AND = words.map((word) => ({ OR: ['orderNumber', 'customerName', 'salespersonName', 'itemName', 'itemDetail', 'batchText'].map((field) => ({ [field]: { contains: word, mode: 'insensitive' } })) }));
    }
    return where;
  }

  private row(row: any) {
    const today = indiaDayKey();
    return {
      id: row.id, change: row.change, status: row.status, orderId: row.salesOrderId, orderNumber: row.orderNumber, customerName: row.customerName, salespersonName: row.salespersonName,
      itemName: row.itemName, itemDetail: row.itemDetail, remark: row.remark || '', batchText: row.batchText, quantityText: row.quantityText, oldQuantityText: row.oldQuantityText, reason: row.reason,
      at: row.createdAt, waitingSince: row.pendingSince, late: row.status === 'pending' && indiaDayKey(new Date(row.pendingSince)) < today,
      acknowledgedAt: row.acknowledgedAt, acknowledgedName: row.acknowledgedName,
    };
  }

  async list(filters: BookingFilters) {
    const where = this.where(filters);
    const page = Math.max(1, Math.trunc(Number(filters.page || 1)));
    const own = filters.ownerId ? { salespersonId: filters.ownerId } : {};
    const [rows, count, waiting, late] = await Promise.all([
      // The ones left over from an earlier day first.
      this.db.stockBooking.findMany({ where, orderBy: filters.view === 'done' ? [{ acknowledgedAt: 'desc' }, { id: 'desc' }] : [{ pendingSince: 'asc' }, { id: 'asc' }], skip: (page - 1) * PAGE, take: PAGE }),
      this.db.stockBooking.count({ where }),
      this.db.stockBooking.count({ where: { ...own, status: 'pending' } }),
      this.db.stockBooking.count({ where: { ...own, status: 'pending', pendingSince: { lt: startOfIndiaDay() } } }),
    ]);
    return { rows: (await withRemarks(this.prisma, rows)).map((row: any) => this.row(row)), rowCount: count, page, pageSize: PAGE, waiting, late };
  }

  /** Everything still pending, for the printed 7 PM Reserve Sheet: salesperson by salesperson. */
  async sheet(filters: BookingFilters) {
    const rows: any[] = await this.db.stockBooking.findMany({ where: this.where({ ...filters, view: 'pending' }), orderBy: [{ salespersonName: 'asc' }, { orderNumber: 'asc' }, { createdAt: 'asc' }], take: 2000 });
    return { madeAt: new Date(), rows: (await withRemarks(this.prisma, rows)).map((row) => this.row(row)) };
  }

  /** The team has set the goods aside with the order's name on them (or taken the name off again). */
  async acknowledge(ids: string[], user: { id: string; name?: string | null }) {
    const list = Array.from(new Set(ids.map(String).filter(Boolean)));
    if (!list.length) throw new BadRequestException('Tick at least one booking');
    if (list.length > 500) throw new BadRequestException('Acknowledge up to 500 bookings at a time');
    const at = new Date();
    // Only rows still pending: a booking that changed a moment ago has a newer row to act on.
    const done = await this.db.stockBooking.updateMany({ where: { id: { in: list }, status: 'pending' }, data: { status: 'acknowledged', acknowledgedBy: user.id, acknowledgedName: user.name || '', acknowledgedAt: at } });
    const missed = list.length - done.count;
    if (!done.count) throw new BadRequestException(missed === 1 ? 'This booking has changed or was acknowledged already. The list now shows the latest.' : 'These bookings have changed or were acknowledged already. The list now shows the latest.');
    return { acknowledged: done.count, missed, message: `${done.count} acknowledged${missed ? `. ${missed} had changed or were already done: check the list again` : ''}.` };
  }

  /** What is in the godown = free + reserved, with damaged and on-hold stock as its own figure. */
  async freeAndReserved(input: { search?: string | null; onlyReserved?: boolean | null; page?: number | null }) {
    const words = clean(input.search).split(' ').filter(Boolean).slice(0, 6);
    const where: any = { OR: [{ onHand: { gt: 0 } }, { reserved: { gt: 0 } }], ...(input.onlyReserved ? { reserved: { gt: 0 } } : {}) };
    if (words.length) where.product = { AND: words.map((word) => ({ OR: ['name', 'sku', 'brand', 'finish', 'dimensions'].map((field) => ({ [field]: { contains: word, mode: 'insensitive' } })) })) };
    const page = Math.max(1, Math.trunc(Number(input.page || 1)));
    const [rows, count] = await Promise.all([
      this.db.inventoryBalance.findMany({ where, include: { product: true }, orderBy: [{ product: { name: 'asc' } }, { id: 'asc' }], skip: (page - 1) * PAGE, take: PAGE }),
      this.db.inventoryBalance.count({ where }),
    ]);
    return {
      rowCount: count, page, pageSize: PAGE,
      rows: rows.map(({ product, ...row }: any) => {
        const free = Math.max(0, Number(row.available || 0));
        const reserved = Math.max(0, Number(row.reserved || 0));
        const apart = Math.max(0, Number(row.damaged || 0)) + Math.max(0, Number(row.hold || 0));
        return {
          productId: product.id, name: product.name, detail: Array.from(new Set([product.dimensions, product.finish, product.brand].map(clean).filter(Boolean))).join(', '),
          inGodownText: sellingText(product, free + reserved), freeText: sellingText(product, free), reservedText: sellingText(product, reserved), apartText: apart > 0 ? sellingText(product, apart) : null,
          hasReserved: reserved > 0, hasFree: free > 0, perBox: stockFactor(product),
        };
      }),
    };
  }

  /** Which confirmed orders hold the reserved stock of one item. */
  async reservedFor(productId: string) {
    const product = await this.db.product.findUnique({ where: { id: productId } });
    if (!product) throw new BadRequestException('Item not found');
    const holds: any[] = await this.db.reservation.findMany({ where: { productId, status: 'reserved', quantity: { gt: 0 } }, select: { quantity: true, salesOrderId: true, salesOrderLineId: true, createdAt: true, quote: { select: { quoteNumber: true, customer: { select: { name: true } }, owner: { select: { name: true } } } } }, orderBy: { createdAt: 'asc' } });
    const orders: any[] = await this.db.salesOrder.findMany({ where: { id: { in: Array.from(new Set(holds.map((row) => row.salesOrderId).filter(Boolean))) } }, select: { id: true, orderNumber: true, createdAt: true, promisedDate: true, customer: { select: { name: true } }, owner: { select: { name: true } } } });
    const byId = new Map(orders.map((row) => [row.id, row]));
    const groups = new Map<string, any>();
    for (const hold of holds) {
      const order: any = byId.get(hold.salesOrderId);
      const key = hold.salesOrderLineId || hold.salesOrderId || `quote:${hold.quote?.quoteNumber}`;
      const group = groups.get(key) || {
        key, orderId: order?.id || null, orderNumber: order?.orderNumber || hold.quote?.quoteNumber || 'No order number', customerName: order?.customer?.name || hold.quote?.customer?.name || 'Customer',
        salespersonName: order?.owner?.name || hold.quote?.owner?.name || '', bookedAt: hold.createdAt, promisedDate: order?.promisedDate || null, held: 0, lineId: hold.salesOrderLineId,
      };
      group.held += Number(hold.quantity || 0);
      groups.set(key, group);
    }
    const rows: any[] = [];
    for (const { held, lineId, ...group } of groups.values()) {
      const batches = lineId ? await heldBatchText(this.db, lineId, product) : null;
      rows.push({ ...group, quantityText: sellingText(product, held), batchText: batches?.text || '' });
    }
    return { productId, name: product.name, reservedText: sellingText(product, Array.from(groups.values()).reduce((sum, row) => sum + row.held, 0)), rows };
  }
}
