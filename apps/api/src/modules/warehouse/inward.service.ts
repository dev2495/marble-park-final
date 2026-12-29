import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { sellingText, sellingUnitLabel } from '../common/backorder-fill';
import { indiaDayKey, startOfIndiaDay } from '../common/india-time';
import { shadeText } from '../common/shade';
import { isAreaStock, stockFactor } from '../common/stock-units';
import { PrismaService } from '../prisma/prisma.service';
import { ProcurementService } from '../procurement/procurement.service';

/** Purchase orders the supplier has. */
const COMING = ['ordered', 'sent', 'partial_received', 'partial'];
const DAY_MS = 86400000;
const CAME_IN_DAYS = 7;

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
/** A special item has no Product Master row: it is counted as the order line says. */
const unitOf = (line: any, product: any) => product || { sku: line.sku, unit: line.unit || 'PC', baseUom: line.unit || 'PC', purchaseUom: line.unit || 'PC', piecesPerPack: 1 };
const isTile = (line: any) => /^tiles?$/i.test(clean(line.category));

export type InwardEntry = {
  lineId: string;
  boxes?: number | null; pieces?: number | null; sqft?: number | null;
  damaged?: number | null; damageReason?: string | null;
  shade?: string | null; shadeNotMarked?: boolean | null; measured?: boolean | null;
  locationId?: string | null; challanNumber?: string | null; note?: string | null; idempotencyKey?: string | null;
};

/**
 * Goods coming in, by salesperson (client requirement 29 Dec 2026): "Cementa Bone, 15 boxes, order of Ravi".
 * The dispatch team works from this list, so it names no purchase order, supplier or rate.
 */
@Injectable()
export class InwardService {
  constructor(private readonly prisma: PrismaService, private readonly procurement: ProcurementService) {}

  private get db() { return this.prisma as any; }

  /** Which order each bought line is for; a line bought for the godown has none. */
  private async ordersOf(demandIds: Array<string | null>) {
    const ids = Array.from(new Set(demandIds.filter(Boolean))) as string[];
    const demands: any[] = ids.length ? await this.db.purchaseDemand.findMany({ where: { id: { in: ids } }, select: { id: true, sourceOrderId: true } }) : [];
    const orderIds = Array.from(new Set(demands.map((row) => row.sourceOrderId).filter(Boolean)));
    const orders: any[] = orderIds.length ? await this.db.salesOrder.findMany({
      where: { id: { in: orderIds }, status: { not: 'cancelled' } },
      select: { id: true, orderNumber: true, ownerId: true, promisedDate: true, customer: { select: { name: true } }, owner: { select: { name: true } } },
    }) : [];
    const byId = new Map(orders.map((row) => [row.id, row]));
    return new Map(demands.map((row) => [row.id, byId.get(row.sourceOrderId) || null]));
  }

  private async products(ids: Array<string | null>) {
    const list = Array.from(new Set(ids.filter(Boolean))) as string[];
    const rows: any[] = list.length ? await this.db.product.findMany({ where: { id: { in: list } } }) : [];
    return new Map(rows.map((row) => [row.id, row]));
  }

  private describe(line: any, product: any, order: any) {
    return {
      productId: line.productId || null, sku: line.sku, name: line.name,
      detail: Array.from(new Set([product?.dimensions, line.finish, line.brand].map(clean).filter(Boolean))).join(', '),
      order: order ? { id: order.id, orderNumber: order.orderNumber, customerName: order.customer?.name || 'Customer', promisedDate: order.promisedDate } : null,
      salespersonId: order?.ownerId || null, salespersonName: order?.owner?.name || null,
    };
  }

  async board(input: { search?: string | null; ownerId?: string | null }) {
    const lines: any[] = await this.db.purchaseOrderLine.findMany({
      where: { status: { notIn: ['cancelled', 'received', 'closed'] }, purchaseOrder: { status: { in: COMING } } },
      include: { purchaseOrder: { select: { expectedDate: true, createdAt: true } } }, orderBy: { createdAt: 'asc' },
    });
    const open = lines.map((line) => ({ line, left: Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0) - Number(line.cancelledQuantity || 0) })).filter((row) => row.left > 0);
    const since = new Date(startOfIndiaDay().getTime() - (CAME_IN_DAYS - 1) * DAY_MS);
    const notes: any[] = await this.db.goodsReceiptNote.findMany({ where: { createdAt: { gte: since }, purchaseOrderId: { not: null }, status: { not: 'cancelled' } }, select: { id: true, createdAt: true, receivedBy: true } });
    const noteById = new Map(notes.map((row) => [row.id, row]));
    const receipts: any[] = notes.length ? await this.db.goodsReceiptLine.findMany({ where: { goodsReceiptNoteId: { in: notes.map((row) => row.id) } } }) : [];
    const boughtIds = Array.from(new Set(receipts.map((row) => row.purchaseOrderLineId).filter(Boolean)));
    const bought: any[] = boughtIds.length ? await this.db.purchaseOrderLine.findMany({ where: { id: { in: boughtIds } } }) : [];
    const boughtById = new Map(bought.map((row) => [row.id, row]));
    const lotIds = receipts.map((row) => row.lotId).filter(Boolean);
    const [orders, products, lots, users] = await Promise.all([
      this.ordersOf([...open.map((row) => row.line.purchaseDemandId), ...bought.map((row) => row.purchaseDemandId)]),
      this.products([...open.map((row) => row.line.productId), ...receipts.map((row) => row.productId)]),
      lotIds.length ? this.db.inventoryLot.findMany({ where: { id: { in: lotIds } }, select: { id: true, lotNumber: true, shade: true, shadeNotMarked: true } }) : [],
      this.db.user.findMany({ where: { id: { in: Array.from(new Set(notes.map((row) => row.receivedBy).filter(Boolean))) } }, select: { id: true, name: true } }),
    ]);
    const lotById = new Map((lots as any[]).map((row) => [row.id, row]));
    const nameOf = new Map((users as any[]).map((row) => [row.id, row.name]));
    const today = indiaDayKey();
    const words = clean(input.search).toLowerCase().split(' ').filter(Boolean);
    const wanted = (row: any) => {
      if (input.ownerId && row.salespersonId !== input.ownerId) return false;
      const text = [row.name, row.sku, row.detail, row.order?.orderNumber, row.order?.customerName, row.salespersonName].join(' ').toLowerCase();
      return words.every((word) => text.includes(word));
    };

    const coming = open.map(({ line, left }) => {
      const product = unitOf(line, products.get(line.productId));
      const expected = line.purchaseOrder.expectedDate;
      return {
        id: line.id, ...this.describe(line, products.get(line.productId), orders.get(line.purchaseDemandId)),
        quantity: left, quantityText: sellingText(product, left),
        cameInText: Number(line.receivedQuantity || 0) > 0 ? sellingText(product, line.receivedQuantity) : null,
        unit: sellingUnitLabel(product), perBox: stockFactor(product), isStone: isAreaStock(product), needsShade: Boolean(line.productId) && isTile({ category: products.get(line.productId)?.category || line.category }),
        expectedDate: expected, late: Boolean(expected && indiaDayKey(new Date(expected)) < today),
      };
    }).filter(wanted);
    const cameIn = receipts.map((row) => {
      const line = boughtById.get(row.purchaseOrderLineId) || row;
      const note: any = noteById.get(row.goodsReceiptNoteId);
      const product = unitOf(line, products.get(row.productId));
      const lot: any = lotById.get(row.lotId);
      return {
        id: row.id, ...this.describe({ ...line, productId: row.productId }, products.get(row.productId), orders.get(line.purchaseDemandId)),
        quantityText: sellingText(product, row.acceptedQuantity), damagedText: Number(row.damagedQuantity || 0) > 0 ? sellingText(product, row.damagedQuantity) : null,
        batchText: lot ? [lot.shade || lot.shadeNotMarked ? shadeText(lot) : '', lot.lotNumber].filter(Boolean).join(', ') : '',
        at: note?.createdAt, by: nameOf.get(note?.receivedBy) || '',
      };
    }).filter(wanted).sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

    const groups = new Map<string, any>();
    for (const row of coming) {
      const key = row.salespersonId || 'stock';
      const group = groups.get(key) || { key, salespersonName: row.salespersonName || null, rows: [] };
      group.rows.push(row);
      groups.set(key, group);
    }
    const day = (row: any) => (row.expectedDate ? new Date(row.expectedDate).getTime() : Number.MAX_SAFE_INTEGER);
    const list = Array.from(groups.values());
    for (const group of list) group.rows.sort((a: any, b: any) => day(a) - day(b));
    // Goods for the godown come last: the orders are what people wait for.
    list.sort((a, b) => Number(a.key === 'stock') - Number(b.key === 'stock') || String(a.salespersonName).localeCompare(String(b.salespersonName)));
    return { groups: list, waiting: coming.length, late: coming.filter((row) => row.late).length, cameIn, cameInDays: CAME_IN_DAYS };
  }

  /** The dispatch team says what the lorry brought. It is an ordinary goods receipt; the rate stays for the office. */
  async record(input: InwardEntry, userId: string) {
    const line = await this.db.purchaseOrderLine.findUnique({ where: { id: String(input.lineId || '') }, include: { purchaseOrder: { select: { id: true, status: true } } } });
    if (!line) throw new NotFoundException('These goods are not on the list any more');
    if (!COMING.includes(line.purchaseOrder.status) || line.status === 'cancelled') {
      throw new BadRequestException('The order to the supplier for these goods is finished or cancelled. Refresh the list, or ask the office.');
    }
    const product = line.productId ? await this.db.product.findUnique({ where: { id: line.productId } }) : null;
    const counted = unitOf(line, product);
    const stone = isAreaStock(product);
    const factor = stockFactor(counted);
    const whole = (value: unknown, label: string) => {
      const number = Number(value ?? 0);
      if (!Number.isInteger(number) || number < 0) throw new BadRequestException(`Enter ${label} as a whole number`);
      return number;
    };
    const boxes = stone ? 0 : whole(input.boxes, factor > 1 ? 'the boxes' : 'the quantity');
    const pieces = stone || factor <= 1 ? 0 : whole(input.pieces, 'the loose pieces');
    if (stone ? !(Number(input.sqft) > 0) : boxes * factor + pieces <= 0) throw new BadRequestException('Enter how much came in');
    const left = Number(line.orderedQuantity || 0) - Number(line.receivedQuantity || 0) - Number(line.cancelledQuantity || 0);
    if (left <= 0) throw new BadRequestException('All of these goods have come in already. Refresh the list.');
    const base = stone ? Math.round(Number(input.sqft) * factor) : boxes * factor + pieces;
    if (base > left && !(stone && input.measured)) {
      throw new BadRequestException(`${line.name}: only ${sellingText(counted, left)} is still to come, you entered ${sellingText(counted, base)}.${stone ? ' If the slabs really measure this, tick "This is all of it, as measured".' : ' If more came, tell the office before you record the rest.'}`);
    }
    const damaged = Number(input.damaged || 0);
    const before = line.receivedQuantity;
    const receipt = await this.procurement.receivePurchaseOrder({
      purchaseOrderId: line.purchaseOrder.id, locationId: input.locationId || undefined, supplierChallan: clean(input.challanNumber) || undefined,
      notes: clean(input.note), idempotencyKey: input.idempotencyKey || undefined,
      lines: JSON.stringify([{
        purchaseOrderLineId: line.id,
        ...(stone ? { sqft: Number(input.sqft), ...(input.measured ? { measured: true } : {}) } : factor > 1 ? { boxes, loosePieces: pieces } : { receivedQuantity: boxes }),
        damagedQuantity: damaged, damageReason: clean(input.damageReason) || undefined,
        ...(line.productId ? { shade: clean(input.shade) || undefined, shadeNotMarked: input.shadeNotMarked === true } : {}),
      }]),
    } as any, userId);
    const now = await this.db.purchaseOrderLine.findUnique({ where: { id: line.id } });
    const order = (await this.ordersOf([line.purchaseDemandId])).get(line.purchaseDemandId) || null;
    const accepted = Math.max(0, Number(now.receivedQuantity || 0) - Number(before || 0));
    const stillToCome = Math.max(0, Number(now.orderedQuantity || 0) - Number(now.receivedQuantity || 0) - Number(now.cancelledQuantity || 0));
    return {
      id: receipt.id, receiptNumber: receipt.grnNumber,
      message: `${line.name}: ${sellingText(counted, accepted)} came in${order ? ` for ${order.orderNumber}, ${order.customer?.name || 'Customer'} (order of ${order.owner?.name || 'sales'})` : ' for the godown'}.${stillToCome > 0 ? ` ${sellingText(counted, stillToCome)} still to come.` : ''}`,
    };
  }
}
