import { Injectable } from '@nestjs/common';
import { formatBoxQuantity, isAreaStock } from '@marble-park/pricing-contract/box-quantity';
import { PrismaService } from '../prisma/prisma.service';
import { sellingText } from '../common/backorder-fill';
import { stockFactor, tidyQuantity, tileBoxReading } from '../common/stock-units';
import { cleanShade, shadeText } from '../common/shade';
import { indiaDayKey } from '../common/india-time';
import { capSupplyToWaiting, formatEta, loadWaitingSupply, unitLabel } from '../fulfilment/order-readings';
import { loadOrderMoney } from '../receivables/order-money';
import { waitingByOrder } from '../receivables/payment-requests.service';
import { SENT_LINE } from '../common/customer-has';
import { weightText } from '@marble-park/pricing-contract/item-weight';
import { ewayLimitPaise, ewayReading } from '../transport/eway';
import { loadMasters } from '../transport/transport-links';
import { goodsPaise } from '../transport/trip-costs';
import { cutLines } from '@marble-park/pricing-contract/stone-cuts';
import { remarksByOrderLine } from '../common/line-remarks';

/**
 * The dispatch desk: one page, five stages from left to right. Everything still to send is read once
 * with a fixed number of queries, then filtered, counted and paged here, so the counts, the list and
 * the download always agree. Quantities are base units (pieces for a boxed tile) with staff wording beside.
 */

export const DESK_STAGES = ['waiting', 'ready', 'loading', 'road', 'delivered'] as const;
export type DeskStage = (typeof DESK_STAGES)[number];

export interface DeskArgs {
  stage?: string;
  search?: string;
  ownerId?: string;
  area?: string;
  goods?: string;
  locationId?: string;
  waitingDays?: number;
  moneyDue?: boolean;
  completeOnly?: boolean;
  salesOrderId?: string;
  /** Only these orders: how the screen checks again what is already ticked. */
  orderIds?: string[];
  page?: number;
  pageSize?: number;
}

const SLIP_STATUS: Record<'loading' | 'road' | 'delivered', string[]> = {
  loading: ['pending'],
  // Out with the vehicle, or back from a delivery that failed: both need someone to act.
  road: ['dispatched', 'failed_delivery'],
  delivered: ['delivered'],
};
/** The slip's state in the words of the screen, for the download. */
const SLIP_WORDS: Record<string, string> = { pending: 'Loading', dispatched: 'On the road', failed_delivery: 'Delivery failed', delivered: 'Delivered' };
const DEAD_ORDER = ['cancelled', 'closed', 'void'];
const DAY = 86400000;
const num = (value: unknown) => Number(value || 0);
const day = (value: unknown) => (value ? indiaDayKey(new Date(value as any)) : '');
const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const by = <T>(rows: T[], key: (row: T) => string) => {
  const map = new Map<string, T[]>();
  for (const row of rows) { const k = key(row); const list = map.get(k); if (list) list.push(row); else map.set(k, [row]); }
  return map;
};
const has = (search: string) => ({ contains: search, mode: 'insensitive' as const });

type OpenLine = {
  id: string; salesOrderId: string; lineNo: number; lineKey: string; productId: string | null; name: string; sku: string; finish: string | null; brand: string | null; category: string; room: string | null;
  product: any; unit: string; ordered: number; sent: number; onSlips: number; ready: number; toCome: number; arrivedAt: number;
  batches: any[]; sentShades: string[]; matches: boolean; cuts: string[]; remark: string;
};
type OpenOrder = { order: any; lines: OpenLine[]; all: OpenLine[]; arrivedAt: number; placedAt: number };

@Injectable()
export class DispatchDeskService {
  constructor(private prisma: PrismaService) {}

  /** `seesCost`: may see what we pay for a vehicle (the Transport right). */
  async desk(input: DeskArgs = {}, seesCost = false) {
    const args = this.readArgs(input);
    const [open, slips, choices, settings] = await Promise.all([
      this.openOrders(args),
      this.slipIds(args),
      this.choices(),
      this.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' }, select: { mixedShadeOwnerOnly: true } } as any) as Promise<any>,
    ]);
    let money = new Map<string, any>();
    if (args.moneyDue) {
      money = await loadOrderMoney(this.prisma, [...open.map((row) => row.order.id), ...slips.map((row) => row.salesOrderId)].filter(Boolean) as string[]);
    }
    const owes = (id: string | null) => !args.moneyDue || num(money.get(String(id))?.balance) > 0;
    const ready = this.readyOrders(open, args).filter((row) => owes(row.order.id));
    const waiting = this.waitingLines(open, args).filter((row) => owes(row.order.id));
    const inStage = (stage: 'loading' | 'road' | 'delivered') => slips.filter((row) => SLIP_STATUS[stage].includes(row.status) && owes(row.salesOrderId));
    const stageSlips = { loading: inStage('loading'), road: inStage('road'), delivered: inStage('delivered') };
    const counts = { waiting: waiting.length, ready: ready.length, loading: stageSlips.loading.length, road: stageSlips.road.length, delivered: stageSlips.delivered.length };

    const page = <T>(rows: T[]) => {
      const pageCount = Math.max(1, Math.ceil(rows.length / args.pageSize));
      const current = Math.min(args.page, pageCount);
      return { total: rows.length, pageCount, page: current, slice: rows.slice((current - 1) * args.pageSize, current * args.pageSize) };
    };
    let paged: { total: number; pageCount: number; page: number };
    let rows: any[];
    if (args.stage === 'ready') {
      const { slice, ...rest } = page(ready);
      paged = rest;
      money = await this.withMoney(money, slice.map((row) => row.order.id));
      rows = slice.map((row) => this.readyRow(row, money));
    } else if (args.stage === 'waiting') {
      const { slice, ...rest } = page(waiting);
      paged = rest;
      money = await this.withMoney(money, slice.map((row) => row.order.id));
      rows = await this.waitingRows(slice, money);
    } else if (args.stage === 'delivered') {
      const { slice, ...rest } = page(stageSlips.delivered);
      paged = rest;
      rows = await this.slipRows(slice.map((row) => row.id), money);
    } else {
      // Loading and on the road read as vehicles: a page holds whole trips.
      const trips = Array.from(by(stageSlips[args.stage], (row) => this.tripKey(row)).values());
      const { slice: found, ...rest } = page(trips);
      paged = rest;
      const slice = await this.wholeTrips(found, SLIP_STATUS[args.stage]);
      const detailed = new Map((await this.slipRows(slice.flat().map((row) => row.id), money)).map((row) => [row.id, row]));
      rows = await this.tripRows(slice.map((trip) => trip.map((row) => detailed.get(row.id)).filter(Boolean)), seesCost);
    }
    return {
      stage: args.stage, counts, ...paged, pageSize: args.pageSize, rows, choices,
      rules: { mixedShadeOwnerOnly: Boolean(settings?.mixedShadeOwnerOnly) },
      checkedAt: new Date().toISOString(),
    };
  }

  /** Every row of a stage that matches the filters, as plain columns for a file. */
  async list(input: DeskArgs = {}, withMoney = true) {
    const file = await this.fullList(input);
    // Money is the last column of every stage.
    return withMoney ? file : { columns: file.columns.slice(0, -1), rows: file.rows.map((row) => row.slice(0, -1)) };
  }

  private async fullList(input: DeskArgs): Promise<{ columns: string[]; rows: any[][] }> {
    const args = this.readArgs(input);
    if (args.stage === 'waiting' || args.stage === 'ready') {
      const open = await this.openOrders(args);
      const money = await loadOrderMoney(this.prisma, open.map((row) => row.order.id));
      const owes = (id: string) => !args.moneyDue || num(money.get(id)?.balance) > 0;
      const orders = args.stage === 'ready' ? this.readyOrders(open, args) : null;
      const lines = orders
        ? orders.flatMap((row) => row.lines.map((line) => ({ order: row.order, line })))
        : this.waitingLines(open, args);
      const units = (line: OpenLine, quantity: number) => Number((quantity / (line.product ? stockFactor(line.product) : 1)).toFixed(3));
      return {
        columns: ['Order', 'Placed on', 'Customer', 'Area', 'Salesperson', 'Item', 'Code', 'Unit', 'Ordered', 'Sent', 'On slips', 'Ready to send', 'Still to come', 'Left to send', 'Shade', 'Place', 'Money still to pay'],
        rows: lines.filter((row) => owes(row.order.id)).map(({ order, line }) => [
          order.orderNumber, day(order.createdAt), order.customer?.name || '', clean(order.customer?.city), order.owner?.name || '', line.name, line.sku, line.unit,
          units(line, line.ordered), units(line, line.sent), units(line, line.onSlips), units(line, line.ready), units(line, line.toCome), units(line, line.ordered - line.sent),
          Array.from(new Set(line.batches.map((batch) => batch.shade).filter(Boolean))).join(', '), Array.from(new Set(line.batches.map((batch) => batch.place))).join(', '),
          num(money.get(order.id)?.balance),
        ]),
      };
    }
    const stage = args.stage as 'loading' | 'road' | 'delivered';
    const found = (await this.slipIds(args, [stage]));
    const money = await loadOrderMoney(this.prisma, found.map((row) => row.salesOrderId).filter(Boolean) as string[]);
    const slips = await this.slipRows(found.filter((row) => !args.moneyDue || num(money.get(String(row.salesOrderId))?.balance) > 0).map((row) => row.id), money);
    return {
      columns: ['Slip', 'Made on', 'Status', 'Order', 'Customer', 'Area', 'Salesperson', 'Vehicle', 'Driver or collected by', 'Transporter', 'Item', 'Quantity', 'Shade', 'Came back', 'Left on', 'Delivered on', 'Money still to pay'],
      rows: slips.flatMap((slip) => (slip.items.length ? slip.items : [{ name: '', text: '' }]).map((item: any) => [
        slip.challanNumber, day(slip.createdAt), SLIP_WORDS[slip.status] || slip.status.replace(/_/g, ' '), slip.orderNumber, slip.customer?.name || '', clean(slip.customer?.city), slip.salesperson?.name || '',
        slip.pickup ? 'Customer pickup' : slip.vehicleNumber || '', slip.driverName || '', slip.transporterName || '', item.name, item.text, item.shadeText || '', item.cameBackText || '', day(slip.dispatchedAt), day(slip.deliveredAt), slip.due,
      ])),
    };
  }

  private readArgs(input: DeskArgs) {
    const days = Math.trunc(num(input.waitingDays));
    return {
      stage: (DESK_STAGES.includes(input.stage as DeskStage) ? input.stage : 'ready') as DeskStage,
      search: clean(input.search).slice(0, 80),
      ownerId: clean(input.ownerId), area: clean(input.area), goods: clean(input.goods), locationId: clean(input.locationId), salesOrderId: clean(input.salesOrderId),
      orderIds: (input.orderIds || []).map(clean).filter(Boolean).slice(0, 50),
      waitingDays: days > 0 ? Math.min(days, 365) : 0,
      moneyDue: input.moneyDue === true, completeOnly: input.completeOnly === true,
      page: Math.max(1, Math.trunc(num(input.page) || 1)),
      pageSize: Math.max(5, Math.min(50, Math.trunc(num(input.pageSize) || 15))),
    };
  }

  private async withMoney(known: Map<string, any>, orderIds: string[]) {
    return known.size ? known : loadOrderMoney(this.prisma, orderIds);
  }

  // ---------------------------------------------------------------- goods not on a slip yet

  /** Live orders with something still to send, with each line's story: sent, on slips, ready, still to come. */
  private async openOrders(args: ReturnType<DispatchDeskService['readArgs']>): Promise<OpenOrder[]> {
    const and: any[] = [{ status: { notIn: DEAD_ORDER } }];
    if (args.ownerId) and.push({ ownerId: args.ownerId });
    if (args.salesOrderId) and.push({ id: args.salesOrderId });
    if (args.orderIds.length) and.push({ id: { in: args.orderIds } });
    if (args.area) and.push({ customer: { is: { city: { equals: args.area, mode: 'insensitive' } } } });
    if (args.search) and.push({ OR: [
      { orderNumber: has(args.search) },
      { customer: { is: { OR: [{ name: has(args.search) }, { mobile: { contains: args.search } }, { city: has(args.search) }] } } },
      { lineItems: { some: { OR: [{ name: has(args.search) }, { sku: has(args.search) }, { brand: has(args.search) }] } } },
    ] });
    const f = (this.prisma as any).salesOrderLine.fields;
    const lines = await this.prisma.salesOrderLine.findMany({
      where: { status: { not: 'cancelled' }, orderedQuantity: { gt: 0 }, dispatchedQuantity: { lt: f.orderedQuantity }, order: { is: { AND: and } } } as any,
      select: {
        id: true, salesOrderId: true, lineNo: true, lineKey: true, productId: true, name: true, sku: true, finish: true, brand: true, category: true, area: true, unit: true,
        orderedQuantity: true, dispatchedQuantity: true, allocatedQuantity: true, updatedAt: true,
      },
      orderBy: { lineNo: 'asc' },
    } as any) as any[];
    if (!lines.length) return [];
    const lineIds = lines.map((line) => line.id);
    const orderIds = Array.from(new Set(lines.map((line) => line.salesOrderId)));
    const [orders, holds, slipLines, products] = await Promise.all([
      this.prisma.salesOrder.findMany({
        where: { id: { in: orderIds } },
        select: { id: true, orderNumber: true, createdAt: true, promisedDate: true, deliverComplete: true, customer: { select: { id: true, name: true, mobile: true, city: true, siteAddress: true } }, owner: { select: { id: true, name: true } } },
      } as any) as Promise<any[]>,
      this.prisma.lotReservation.findMany({
        where: { salesOrderLineId: { in: lineIds }, status: 'reserved', quantity: { gt: 0 } },
        select: { salesOrderLineId: true, lotId: true, locationId: true, quantity: true, reservedAt: true, lot: { select: { lotNumber: true, shade: true, shadeNotMarked: true, receivedAt: true } }, location: { select: { name: true, code: true } } },
        orderBy: { reservedAt: 'asc' },
      }) as Promise<any[]>,
      this.prisma.dispatchLine.findMany({
        where: { salesOrderId: { in: orderIds }, status: { notIn: ['cancelled', 'returned'] } },
        select: { salesOrderId: true, salesOrderLineId: true, productId: true, lotId: true, locationId: true, packedQuantity: true, dispatchedQuantity: true, status: true, lot: { select: { shade: true } } },
      }) as Promise<any[]>,
      this.prisma.product.findMany({
        where: { id: { in: Array.from(new Set(lines.map((line) => line.productId).filter(Boolean))) as string[] } },
        select: { id: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true },
      }) as Promise<any[]>,
    ]);
    const orderById = new Map(orders.map((row) => [row.id, row]));
    const productById = new Map(products.map((row) => [row.id, row]));
    const stoneLineIds = lines.filter((line) => line.productId && isAreaStock(productById.get(line.productId))).map((line) => line.id);
    const cutsByLine = new Map((stoneLineIds.length ? await this.prisma.salesOrderLine.findMany({ where: { id: { in: stoneLineIds } }, select: { id: true, metadata: true } }) : []).map((row) => [row.id, cutLines((row.metadata as any)?.snapshot?.cuts)]));
    const remarks = await remarksByOrderLine(this.prisma, lines.map((line) => line.id));
    const holdsByLine = by(holds, (row) => row.salesOrderLineId);
    const slipsByLine = by(slipLines, (row) => String(row.salesOrderLineId));
    // Shades already on this order's slips for an item, whichever room's line it went on.
    const slipsByItem = by(slipLines.filter((row) => row.productId), (row) => `${row.salesOrderId}:${row.productId}`);
    const search = args.search.toLowerCase();

    const read = lines.map((line): OpenLine => {
      const product = line.productId ? productById.get(line.productId) || null : null;
      const factor = product ? stockFactor(product) : 1;
      const own = slipsByLine.get(line.id) || [];
      const packed = own.filter((row) => row.status === 'packed');
      const onSlips = packed.reduce((sum, row) => sum + num(row.packedQuantity), 0);
      const sent = Math.max(own.filter((row) => SENT_LINE.includes(row.status)).reduce((sum, row) => sum + num(row.dispatchedQuantity), 0), tidyQuantity(num(line.dispatchedQuantity) * factor));
      const ordered = Math.round(num(line.orderedQuantity) * factor);
      const batches = new Map<string, any>();
      let arrivedAt = line.productId ? 0 : new Date(line.updatedAt || 0).getTime();
      for (const hold of holdsByLine.get(line.id) || []) {
        const key = `${hold.lotId}:${hold.locationId}`;
        const batch = batches.get(key) || {
          lotId: hold.lotId, lotNumber: hold.lot?.lotNumber || '', locationId: hold.locationId, place: clean(hold.location?.name || hold.location?.code),
          shade: cleanShade(hold.lot?.shade), shadeNotMarked: Boolean(hold.lot?.shadeNotMarked), shadeText: shadeText(hold.lot), receivedAt: hold.lot?.receivedAt || null, quantity: 0,
        };
        batch.quantity += num(hold.quantity);
        batches.set(key, batch);
        arrivedAt = Math.max(arrivedAt, new Date(hold.reservedAt || 0).getTime(), new Date(hold.lot?.receivedAt || 0).getTime());
      }
      for (const row of packed) { const batch = batches.get(`${row.lotId}:${row.locationId}`); if (batch) batch.quantity -= num(row.packedQuantity); }
      const free = Array.from(batches.values()).filter((batch) => batch.quantity > 0);
      const inGodown = line.productId ? free.reduce((sum, batch) => sum + batch.quantity, 0) : num(line.allocatedQuantity) - onSlips;
      const left = Math.max(0, ordered - sent - onSlips);
      const ready = Math.max(0, Math.min(inGodown, left));
      return {
        cuts: cutsByLine.get(line.id) || [], remark: remarks.get(line.id) || '',
        id: line.id, salesOrderId: line.salesOrderId, lineNo: line.lineNo, lineKey: line.lineKey, productId: line.productId, name: line.name, sku: line.sku, finish: line.finish || null, brand: line.brand || null,
        category: clean(line.category) || 'Other', room: line.area || null, product, unit: product ? sellingText(product, 0).replace(/^[0.]+ /, '') : unitLabel(line.unit),
        ordered, sent, onSlips, ready, toCome: left - ready, arrivedAt,
        batches: free, sentShades: Array.from(new Set((slipsByItem.get(`${line.salesOrderId}:${line.productId}`) || []).map((row) => cleanShade(row.lot?.shade)).filter(Boolean))) as string[],
        matches: !search || [line.name, line.sku, line.brand].some((value) => String(value || '').toLowerCase().includes(search)),
      };
    });
    const now = Date.now();
    return Array.from(by(read, (line) => line.salesOrderId)).map(([id, rows]) => {
      const order = orderById.get(id);
      return { order, lines: rows, all: rows, arrivedAt: Math.max(0, ...rows.filter((line) => line.ready > 0).map((line) => line.arrivedAt)) || now, placedAt: new Date(order?.createdAt || now).getTime() };
    }).filter((row) => row.order);
  }

  private wants(line: OpenLine, args: ReturnType<DispatchDeskService['readArgs']>, atPlace: boolean) {
    return (!args.goods || line.category === args.goods) && (!atPlace || !args.locationId || line.batches.some((batch) => batch.locationId === args.locationId));
  }

  /** Orders with goods here, longest in the godown first: those are blocking space and customers. */
  private readyOrders(open: OpenOrder[], args: ReturnType<DispatchDeskService['readArgs']>): OpenOrder[] {
    const before = Date.now() - args.waitingDays * DAY;
    return open
      .filter((row) => !args.waitingDays || row.arrivedAt <= before)
      .filter((row) => !args.completeOnly || row.lines.every((line) => line.toCome <= 0))
      .map((row) => ({ ...row, lines: row.lines.filter((line) => line.ready > 0 && this.wants(line, args, true)) }))
      .filter((row) => row.lines.length)
      .sort((a, b) => a.arrivedAt - b.arrivedAt || String(a.order.orderNumber).localeCompare(String(b.order.orderNumber)));
  }

  /** Godown and "complete orders" speak of goods that are here, so they do not touch this list. */
  private waitingLines(open: OpenOrder[], args: ReturnType<DispatchDeskService['readArgs']>) {
    const before = Date.now() - args.waitingDays * DAY;
    return open
      .filter((row) => !args.waitingDays || row.placedAt <= before)
      .sort((a, b) => a.placedAt - b.placedAt)
      .flatMap((row) => {
        const lines = row.lines.filter((line) => line.toCome > 0 && this.wants(line, args, false));
        // A search that names an item shows that item; one that names a customer or order shows all of it.
        const named = args.search && lines.some((line) => line.matches) && ![row.order.orderNumber, row.order.customer?.name, row.order.customer?.mobile, row.order.customer?.city].some((value) => String(value || '').toLowerCase().includes(args.search.toLowerCase()));
        return (named ? lines.filter((line) => line.matches) : lines).map((line) => ({ order: row.order, line }));
      });
  }

  private orderHead(order: any, money: Map<string, any>) {
    const reading = money.get(order.id);
    return {
      salesOrderId: order.id, orderNumber: order.orderNumber, customer: order.customer, area: clean(order.customer?.city), placedAt: order.createdAt, promisedDate: order.promisedDate,
      salesperson: order.owner ? { id: order.owner.id, name: order.owner.name } : null, deliverComplete: Boolean(order.deliverComplete),
      due: num(reading?.balance), nothingToPay: Boolean(reading) && num(reading.balance) <= 0,
      /** A credit order: no money is asked for or taken on it. */
      creditOnly: reading?.tracked === false,
    };
  }

  private lineView(line: OpenLine) {
    const text = (quantity: number) => (line.product ? sellingText(line.product, quantity) : `${quantity} ${line.unit}`);
    const factor = line.product ? stockFactor(line.product) : 1;
    const boxes = tileBoxReading(line.product);
    return {
      id: line.id, name: line.name, sku: line.sku, finish: line.finish, brand: line.brand, category: line.category, room: line.room, specialOrder: !line.productId, productId: line.productId,
      unit: line.unit, step: factor, piecesPerBox: boxes.piecesPerBox, soldBy: boxes.soldBy, isTile: line.category.toLowerCase() === 'tiles', isStone: isAreaStock(line.product), cuts: line.cuts, remark: line.remark,
      ordered: { quantity: line.ordered, text: text(line.ordered) }, sent: { quantity: line.sent, text: text(line.sent) }, onSlips: { quantity: line.onSlips, text: text(line.onSlips) },
      ready: { quantity: line.ready, text: text(line.ready) }, toCome: { quantity: line.toCome, text: text(line.toCome) },
      batches: line.batches.map((batch) => ({ ...batch, text: text(batch.quantity) })), sentShades: line.sentShades,
    };
  }

  private readyRow(row: OpenOrder, money: Map<string, any>) {
    return {
      ...this.orderHead(row.order, money), arrivedAt: new Date(row.arrivedAt).toISOString(), daysHere: Math.floor((Date.now() - row.arrivedAt) / DAY),
      lines: row.lines.map((line) => this.lineView(line)),
      hiddenLines: row.all.filter((line) => line.ready > 0).length - row.lines.length,
      waitingLines: row.all.filter((line) => line.toCome > 0).length,
      // Everything not sent and not on a slip: what a "deliver complete only" order must carry.
      left: row.all.filter((line) => line.ready + line.toCome > 0).map((line) => ({ id: line.id, name: line.name, quantity: line.ready + line.toCome })),
    };
  }

  private async waitingRows(rows: Array<{ order: any; line: OpenLine }>, money: Map<string, any>) {
    const supply = await loadWaitingSupply(this.prisma, Array.from(new Set(rows.map((row) => row.order.id))), rows.map((row) => ({ id: row.line.id, salesOrderId: row.order.id, lineKey: row.line.lineKey, productId: row.line.productId })));
    return rows.map(({ order, line }) => {
      const slices = capSupplyToWaiting(supply.get(line.id) || [], line.toCome);
      const onOrder = slices.filter((slice) => slice.onPo);
      const due = onOrder.map((slice) => slice.expectedDate).filter(Boolean).map((value) => new Date(value as any)).sort((a, b) => a.getTime() - b.getTime())[0] || null;
      const all = onOrder.reduce((sum, slice) => sum + slice.baseQuantity, 0) >= line.toCome;
      const eta = due ? formatEta(due) : '';
      return {
        ...this.orderHead(order, money), line: this.lineView(line),
        supply: {
          ordered: onOrder.length > 0, late: Boolean(due && due.getTime() < Date.now() - DAY),
          text: !onOrder.length ? 'Not ordered from a supplier yet'
            : `${all ? 'Ordered from the supplier' : 'Part ordered from the supplier'}${eta ? `, expected ${eta}` : ', no date given'}`,
          purchaseOrders: Array.from(new Set(onOrder.map((slice) => slice.poNumber).filter(Boolean))),
        },
      };
    });
  }

  // ---------------------------------------------------------------- slips

  /** Ids of the slips that match, newest first, with what the counts and the trips need. */
  private async slipIds(args: ReturnType<DispatchDeskService['readArgs']>, stages: Array<'loading' | 'road' | 'delivered'> = ['loading', 'road', 'delivered']) {
    const and: any[] = [{ status: { in: stages.flatMap((stage) => SLIP_STATUS[stage]) } }];
    if (args.ownerId) and.push({ salesOrder: { is: { ownerId: args.ownerId } } });
    if (args.salesOrderId) and.push({ salesOrderId: args.salesOrderId });
    if (args.area) and.push({ customer: { is: { city: { equals: args.area, mode: 'insensitive' } } } });
    if (args.waitingDays) and.push({ OR: [{ status: 'delivered' }, { createdAt: { lte: new Date(Date.now() - args.waitingDays * DAY) } }] });
    if (args.search) {
      const digits = args.search.replace(/\D/g, '');
      const onLines = await this.prisma.dispatchLine.findMany({ where: { challanId: { not: null }, OR: [{ sku: has(args.search) }, { name: has(args.search) }] }, select: { challanId: true }, distinct: ['challanId'], take: 5000 } as any) as any[];
      and.push({ OR: [
        { challanNumber: has(args.search) }, { vehicleNumber: has(args.search) }, { driverName: has(args.search) }, { transporterName: has(args.search) },
        { load: { is: { loadNumber: has(args.search) } } }, { lrNumber: has(args.search) }, { ewayBillNumber: has(args.search) },
        { customer: { is: { OR: [{ name: has(args.search) }, { city: has(args.search) }, ...(digits.length >= 4 ? [{ mobile: { contains: digits.slice(-10) } }] : [])] } } },
        { salesOrder: { is: { orderNumber: has(args.search) } } },
        { id: { in: onLines.map((row) => row.challanId) } },
      ] });
    }
    if (args.locationId) {
      const rows = await this.prisma.dispatchLine.findMany({ where: { challanId: { not: null }, locationId: args.locationId }, select: { challanId: true }, distinct: ['challanId'] } as any) as any[];
      and.push({ id: { in: rows.map((row) => row.challanId) } });
    }
    if (args.goods) {
      const rows = await this.prisma.$queryRaw`SELECT DISTINCT dl."challanId" AS id FROM "DispatchLine" dl JOIN "SalesOrderLine" ol ON ol."id" = dl."salesOrderLineId" WHERE dl."challanId" IS NOT NULL AND ol."category" = ${args.goods}` as any[];
      and.push({ id: { in: rows.map((row) => row.id) } });
    }
    const rows = await this.prisma.dispatchChallan.findMany({
      where: { AND: and } as any, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, status: true, salesOrderId: true, loadId: true, vehicleNumber: true, transportMode: true, createdAt: true, deliveredAt: true },
    } as any) as any[];
    return stages.length === 1 && stages[0] !== 'delivered' ? rows : [
      ...rows.filter((row) => row.status !== 'delivered'),
      ...rows.filter((row) => row.status === 'delivered').sort((a, b) => new Date(b.deliveredAt || b.createdAt).getTime() - new Date(a.deliveredAt || a.createdAt).getTime()),
    ];
  }

  /** Slips on one vehicle together: by load, or for slips from before loads by vehicle and day. */
  private tripKey(row: any) {
    if (row.loadId) return `load:${row.loadId}`;
    return row.transportMode === 'self_pickup' || !row.vehicleNumber ? `slip:${row.id}` : `vehicle:${row.vehicleNumber}:${day(row.createdAt)}`;
  }

  /** A vehicle is shown whole: slips of its load at this stage that a filter left out come back in. */
  private async wholeTrips(trips: any[][], statuses: string[]) {
    const loadIds = Array.from(new Set(trips.flat().map((row) => row.loadId).filter(Boolean)));
    if (!loadIds.length) return trips;
    const all = by(await this.prisma.dispatchChallan.findMany({ where: { loadId: { in: loadIds }, status: { in: statuses } }, select: { id: true, loadId: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }), (row) => String(row.loadId));
    return trips.map((trip) => (trip[0].loadId ? all.get(trip[0].loadId) || trip : trip));
  }

  private async slipRows(ids: string[], known: Map<string, any>) {
    if (!ids.length) return [];
    const [challans, lines] = await Promise.all([
      this.prisma.dispatchChallan.findMany({
        where: { id: { in: ids } },
        include: { customer: { select: { id: true, name: true, mobile: true, city: true, siteAddress: true } }, salesOrder: { select: { id: true, orderNumber: true, owner: { select: { id: true, name: true } } } } },
      } as any) as Promise<any[]>,
      this.prisma.dispatchLine.findMany({ where: { challanId: { in: ids } }, include: { lot: { select: { lotNumber: true, shade: true, shadeNotMarked: true } } }, orderBy: { createdAt: 'asc' } }) as Promise<any[]>,
    ]);
    const orderIds = challans.map((row) => row.salesOrderId).filter(Boolean);
    const [money, waiting] = await Promise.all([this.withMoney(known, orderIds), waitingByOrder(this.prisma, orderIds)]);
    // Slips from before slip lines had their own table keep their goods on the slip itself.
    const withLines = new Set(lines.map((line) => line.challanId));
    for (const row of challans) {
      if (withLines.has(row.id)) continue;
      for (const [index, line] of (Array.isArray(row.lines) ? row.lines : []).entries()) {
        lines.push({ id: `${row.id}:${index}`, challanId: row.id, old: true, status: row.status, name: clean(line?.name || line?.sku), sku: line?.sku, productId: line?.productId || null, salesOrderLineId: line?.salesOrderLineId || null, packedQuantity: num(line?.dispatchQty || line?.qty || line?.quantity) });
      }
    }
    const products = await this.prisma.product.findMany({
      where: { id: { in: Array.from(new Set(lines.map((line) => line.productId).filter(Boolean))) as string[] } },
      select: { id: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true },
    }) as any[];
    const [orderLines, ewayLimit] = await Promise.all([
      this.prisma.salesOrderLine.findMany({ where: { id: { in: Array.from(new Set(lines.map((line) => line.salesOrderLineId).filter(Boolean))) as string[] } }, select: { id: true, unit: true, orderedQuantity: true, grossLineTotal: true } }) as Promise<any[]>,
      ewayLimitPaise(this.prisma),
    ]);
    const orderLineById = new Map(orderLines.map((row) => [row.id, row]));
    const productById = new Map(products.map((row) => [row.id, row]));
    const unitById = new Map(orderLines.map((row) => [row.id, unitLabel(row.unit)]));
    const linesBySlip = by(this.wholeLines(lines), (line) => String(line.challanId));
    const byId = new Map(challans.map((row) => [row.id, row]));
    return ids.map((id) => byId.get(id)).filter(Boolean).map((row: any) => {
      const proof: any = row.proof || {};
      const remarks = String(row.remarks || '').split('\n').map(clean).filter(Boolean);
      const failed = [...remarks].reverse().find((line) => line.startsWith('Delivery failed: '));
      const short = remarks.find((line) => line.startsWith('Not all delivered: '));
      const value = (linesBySlip.get(row.id) || []).filter((line) => line.status !== 'cancelled').reduce((sum, line) => sum + goodsPaise(orderLineById.get(String(line.salesOrderLineId)), productById.get(line.productId), num(line.packedQuantity)), 0);
      const eway = ewayReading(row, value, ewayLimit);
      return {
        stopOrder: row.stopOrder, lrNumber: row.lrNumber || null, ewayBillNumber: row.ewayBillNumber || null, ewayValidTill: row.ewayValidTill ? day(row.ewayValidTill) : null, ewayText: eway.text, ewayUrgent: eway.state === 'expired' && row.status === 'dispatched',
        weightText: weightText(row.weightKg == null ? null : num(row.weightKg), row.weightEstimated),
        id: row.id, challanNumber: row.challanNumber, status: row.status, loadId: row.loadId, tripKey: this.tripKey(row), createdAt: row.createdAt, dispatchedAt: row.dispatchedAt, deliveredAt: row.deliveredAt,
        pickup: row.transportMode === 'self_pickup', vehicleNumber: row.vehicleNumber === 'PENDING' ? null : row.vehicleNumber, driverName: row.driverName === 'Dispatch desk' ? null : row.driverName,
        driverPhone: /^0*$/.test(String(row.contactPhone || '')) ? null : row.contactPhone, transporterName: row.transporterName === 'Store vehicle' ? null : row.transporterName,
        customer: row.customer, salesOrderId: row.salesOrder?.id || row.salesOrderId, orderNumber: row.salesOrder?.orderNumber || null,
        salesperson: row.salesOrder?.owner ? { id: row.salesOrder.owner.id, name: row.salesOrder.owner.name } : null,
        due: num(money.get(String(row.salesOrderId))?.balance), creditOnly: money.get(String(row.salesOrderId))?.tracked === false,
        /** What to ask the customer for: money already waiting for the office is not asked for twice. */
        collect: Math.max(0, Math.round((num(money.get(String(row.salesOrderId))?.balance) - (waiting.get(String(row.salesOrderId)) || 0)) * 100) / 100),
        failedReason: row.status === 'failed_delivery' && failed ? failed.slice('Delivery failed: '.length) : null,
        shortReason: short ? short.slice('Not all delivered: '.length) : null,
        items: (linesBySlip.get(row.id) || []).filter((line) => line.status !== 'cancelled').map((line) => {
          const product = line.productId ? productById.get(line.productId) : null;
          const unit = unitById.get(String(line.salesOrderLineId)) || 'pc';
          const text = (quantity: number) => (product ? sellingText(product, quantity) : `${quantity} ${unit}`);
          const reading = tileBoxReading(product);
          return {
            dispatchLineId: line.old ? null : line.id, name: line.name, sku: line.sku, quantity: num(line.packedQuantity), text: text(num(line.packedQuantity)), pieces: reading.piecesPerBox > 1 ? formatBoxQuantity(num(line.packedQuantity), product).piecesLabel : '',
            unit: reading.piecesPerBox > 1 ? 'pc' : text(0).replace(/^[0.]+ /, ''), step: product ? stockFactor(product) : 1, isStone: isAreaStock(product), ...reading, shadeText: line.lot && (line.lot.shade || line.lot.shadeNotMarked) ? shadeText(line.lot) : '', lotNumber: line.lot?.lotNumber || '',
            cameBackGood: num(line.cameBackGood), cameBackDamaged: num(line.cameBackDamaged),
            cameBackText: [num(line.cameBackGood) ? `${text(num(line.cameBackGood))} came back` : '', num(line.cameBackDamaged) ? `${text(num(line.cameBackDamaged))} broken` : ''].filter(Boolean).join(', '),
          };
        }),
        proof: row.status === 'delivered' ? {
          partyChallanSigned: Boolean(proof.partyChallanSigned), driverChallanSigned: Boolean(proof.driverChallanSigned), proofType: proof.proofType || null, proofUrl: proof.proofUrl || null, receivedByName: proof.receivedByName || null,
        } : null,
      };
    });
  }

  /** A line split by "not all delivered" (kept, came back) reads as the one line the slip had. */
  private wholeLines(lines: any[]) {
    const out = new Map<string, any>();
    for (const line of lines) {
      const id = (line.metadata as any)?.splitFrom && line.metadata.splitFrom !== line.id ? line.metadata.splitFrom : line.id;
      const same = out.get(id);
      if (!same) { out.set(id, { ...line, id }); continue; }
      for (const field of ['packedQuantity', 'cameBackGood', 'cameBackDamaged']) same[field] = num(same[field]) + num(line[field]);
    }
    return Array.from(out.values());
  }

  private async tripRows(trips: any[][], seesCost: boolean) {
    const loadIds = Array.from(new Set(trips.flat().map((slip) => slip.loadId).filter(Boolean)));
    const loads = loadIds.length ? await this.prisma.dispatchLoad.findMany({ where: { id: { in: loadIds } }, include: { challans: { select: { id: true, status: true } } } }) : [];
    const loadById = new Map(loads.map((row) => [row.id, row]));
    const masters = await loadMasters(this.prisma);
    return trips.filter((slips) => slips.length).map((slips) => {
      const first = slips[0];
      const load: any = first.loadId ? loadById.get(first.loadId) : null;
      const shown = new Set(slips.map((slip) => slip.id));
      const capacityKg = first.pickup ? null : masters.vehicleOf(load || first)?.capacityKg || null;
      const kg = load?.weightKg == null ? null : num(load.weightKg);
      slips.sort((a, b) => num(a.stopOrder) - num(b.stopOrder));
      return {
        weightText: weightText(kg, load?.weightEstimated), notWeighed: Array.from(new Set(((load?.metadata as any)?.notWeighed || []).map((row: any) => row.name))), capacityKg, overKg: capacityKg && kg && kg > capacityKg ? Math.round((kg - capacityKg) * 100) / 100 : 0,
        key: first.tripKey, loadId: first.loadId, loadNumber: load?.loadNumber || null, mode: load?.transportMode || (first.pickup ? 'self_pickup' : first.transporterName ? 'transporter' : 'own_vehicle'),
        pickup: first.pickup, vehicleNumber: first.vehicleNumber, driverName: first.driverName, driverPhone: first.driverPhone, transporterName: first.transporterName,
        ...(seesCost ? { freightTerms: load?.freightTerms || 'we_pay', freightCost: num(load?.freightCost), loadingCost: num(load?.loadingCost), otherCost: num(load?.otherCost), otherCostReason: load?.otherCostReason || '', freightEntered: Boolean((load?.metadata as any)?.freightEntered) } : {}), notes: load?.notes || '', madeAt: load?.createdAt || first.createdAt, leftAt: first.dispatchedAt,
        // Slips of the same load at another stage.
        otherSlips: (load?.challans || []).filter((row: any) => row.status !== 'cancelled' && !shown.has(row.id)).length,
        slips,
      };
    });
  }

  /** What the filters offer. Areas, goods and godowns of live orders only, so no choice is always empty. */
  private async choices() {
    const live = { status: { notIn: [...DEAD_ORDER, 'delivered'] } };
    const [owners, customers, goods, locations] = await Promise.all([
      this.prisma.user.findMany({ where: { salesOrders: { some: {} } }, select: { id: true, name: true } }),
      this.prisma.customer.findMany({ where: { salesOrders: { some: live } } as any, select: { city: true }, distinct: ['city'] }),
      this.prisma.salesOrderLine.findMany({ where: { order: { is: live } } as any, select: { category: true }, distinct: ['category'] }),
      this.prisma.stockLocation.findMany({ where: { status: 'active', NOT: { code: 'IN-TRANSIT' } }, select: { id: true, name: true, code: true }, orderBy: { name: 'asc' } }),
    ]);
    const names = (rows: any[], key: string) => Array.from(new Map(rows.map((row) => clean(row[key])).filter(Boolean).map((value) => [value.toLowerCase(), value])).values()).sort((a, b) => a.localeCompare(b));
    return {
      salespeople: owners.map((row) => ({ id: row.id, name: clean(row.name) || 'Unnamed' })).sort((a, b) => a.name.localeCompare(b.name)),
      areas: names(customers, 'city'), goods: names(goods, 'category'),
      godowns: locations.map((row) => ({ id: row.id, name: clean(row.name) || row.code })),
    };
  }
}
