import { ownDeliveryPhoto } from './delivery-photos';
import { readQty, readUnit } from '../common/stone-view';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { nextDocumentNumber } from '../common/sequence';
import { syncSalesOrderLinesForQuoteTx } from '../common/stock-posting';
import { consumeExactReservedLotTx, consumeReservedLotsTx, mergeBatches } from '../common/lot-allocation';
import { SENT_LINE, customerCounts } from '../common/customer-has';
import { applyLotStockPostingTx } from '../common/lot-stock-posting';
import { fillBackordersForProductsTx, refreshOrderLineStockTx } from '../common/backorder-fill';
import { refreshDispatchJobStatusTx } from '../common/order-fulfilment-status';
import { inventoryTruthByProduct, zeroInventoryTruth } from '../common/inventory-truth';
import { ulid } from 'ulid';
import { isAreaStock, stockFactor, tileBoxReading, toSellingQtyFloor } from '../common/stock-units';
import { refusesPartBox } from '@marble-park/pricing-contract/box-quantity';
import { batchWarningsTx } from '../fulfilment/order-changes.service';
import { sellingText } from '../common/backorder-fill';
import { addToUnits, unitsText, type UnitQuantity } from '../fulfilment/order-readings';
import { withSerializableRetry } from '../common/serializable-retry';
import { SAVE_TRIES } from './save-tries';
import { CUSTOMER_MOBILE_KEY_SQL, mobileKey } from '../common/phone';
import { cleanShade, compareShades, shadeText } from '../common/shade';
import { loadOrderMoney } from '../receivables/order-money';
import { readReason, saveReasonUse, type Reason } from '../reasons/reasons';
import { PaymentRequestsService, type DoorMoney } from '../receivables/payment-requests.service';
import { cancelSlipsTx } from './cancel-slips';
import { cutLines } from '@marble-park/pricing-contract/stone-cuts';

export interface CreateDispatchJobInput {
  quoteId?: string;
  salesOrderId?: string;
  customerId: string;
  scheduledAt?: Date;
  notes?: string;
}

export interface UpdateDispatchJobInput {
  scheduledAt?: Date;
  notes?: string;
}

export interface CreateChallanInput {
  jobId?: string;
  dispatchJobId?: string;
  quoteId?: string;
  salesOrderId?: string;
  customerId?: string;
  vehicleNumber?: string;
  vehicleNo?: string;
  driverName?: string;
  transporterName?: string;
  transporter?: string;
  contactPhone?: string;
  driverPhone?: string;
  siteAddress?: string;
  remarks?: string;
  notes?: string;
  packages?: number;
  lines?: any;
  pickListId?: string;
  /** 'vehicle' (our or a hired vehicle, details required) or 'self_pickup' (customer collects). */
  transportMode?: string;
  /** Send part of a deliver-complete-only order anyway: owner or admin only, reason required. */
  overrideDeliverComplete?: { reason?: string | null } | null;
  /** Why two shades of one item may go together (reason list "mixed_shades"). */
  mixedShadeReason?: string | null;
}

/** What the dispatch desk has already settled for a slip it makes as part of a load. */
export interface LoadContext {
  loadId: string;
  mixedShadeReason?: string | null;
  /** The whole load covers everything ordered, or an owner allowed part of it. */
  partSend?: { reason: Reason; notReady: string } | null;
}

export interface PartDeliveryLine {
  dispatchLineId: string;
  /** Fit to sell, base units. */
  cameBackGood?: number;
  /** Broken, base units. */
  cameBackDamaged?: number;
}

export interface ChallanTransportInput {
  transportMode?: string;
  vehicleNo?: string;
  vehicleNumber?: string;
  driverName?: string;
  driverPhone?: string;
  contactPhone?: string;
  transporter?: string;
  transporterName?: string;
  notes?: string;
  remarks?: string;
}

/** Money the driver collected, by slip. */
export type SlipMoney = DoorMoney & { slipId: string };

/** Values the old screen sent before there was a transport form. Shown as "not entered". */
export const PLACEHOLDER_TRANSPORT = { vehicleNumber: 'PENDING', driverName: 'Dispatch desk', transporterName: 'Store vehicle', contactPhone: '0000000000' };

/**
 * Adds up an order line's reserved holds that share a lot and location, so a pick list never
 * gets two lines for the same order line + lot + location (the pick line's unique key).
 * Keeps the earliest hold's fields and lists every hold id; quantity is the sum.
 */
export function groupHoldsByPickIdentity<T extends { id: string; salesOrderLineId: string; lotId: string; locationId: string; quantity: unknown }>(holds: T[]) {
  const grouped = new Map<string, T & { quantity: number; holdIds: string[] }>();
  for (const hold of holds) {
    const key = `${hold.salesOrderLineId}:${hold.lotId}:${hold.locationId}`;
    const found = grouped.get(key);
    if (found) {
      found.quantity += Number(hold.quantity || 0);
      found.holdIds.push(hold.id);
    } else {
      grouped.set(key, { ...hold, quantity: Number(hold.quantity || 0), holdIds: [hold.id] });
    }
  }
  return Array.from(grouped.values());
}

/** Pick lists still moving through the godown (not sent, not cancelled). */
export const OPEN_PICK = ['ready', 'picking', 'picked', 'partial_packed', 'packed', 'completed'];
const DEAD_PICK_LINE = ['dispatched', 'cancelled', 'returned'];
/** pickList.metadata.source of a pick the dispatch desk made itself. */
const LOAD_PICK = 'dispatch_load';
const CONFLICT = 'Someone else changed these goods or slips at the same moment. Check the list and try again.';

export interface CreatePickListInput {
  salesOrderId: string;
  locationId: string;
  assignedTo?: string;
  notes?: string;
  lines?: any;
}

/** Register filters with a count each ("all" = every line not cancelled). */
const REGISTER_STATUSES = ['all', 'open', 'ready_to_pick', 'partial_ready', 'pending_inward', 'needs_reservation', 'partial_dispatch', 'dispatched', 'delivered', 'cancelled'];

/**
 * The status a register row shows, from the line's quantities: cancelled (line or order cancelled,
 * or nothing ordered), delivered, dispatched, part dispatched, part ready, pending inward, ready to
 * pick, or needs reservation. registerStatusWhere is the same rule as a database filter.
 */
export function registerLineStatus(line: any, order?: any): string {
  const ordered = Math.max(0, Number(line.orderedQuantity || 0));
  const reserved = Math.max(0, Number(line.reservedQuantity || 0));
  const allocated = Math.max(0, Number(line.allocatedQuantity || 0));
  const backordered = Math.max(0, Number(line.backorderedQuantity || 0));
  const dispatched = Math.max(0, Number(line.dispatchedQuantity || 0));
  const delivered = Math.max(0, Number(line.deliveredQuantity || 0));
  if (line.status === 'cancelled' || order?.status === 'cancelled' || ordered <= 0) return 'cancelled';
  if (delivered >= ordered) return 'delivered';
  if (dispatched >= ordered) return 'dispatched';
  if (dispatched > 0) return 'partial_dispatch';
  const held = reserved + allocated > 0;
  if (held && backordered > 0) return 'partial_ready';
  if (backordered > 0) return 'pending_inward';
  if (held) return 'ready_to_pick';
  return 'needs_reservation';
}

@Injectable()
export class DispatchService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService, private requests: PaymentRequestsService) {}

  /** Jobs of the orders this person is the salesperson on (an old job without an order follows its quote). */
  private ownJobs(ownerId: string) {
    return { OR: [{ salesOrder: { ownerId } }, { salesOrderId: null, quote: { ownerId } }] };
  }

  async findAllJobs(args?: { status?: string; customerId?: string; ownerId?: string }): Promise<any[]> {
    const where: any = {};
    if (args?.ownerId) Object.assign(where, this.ownJobs(args.ownerId));
    if (args?.status) where.status = args.status;
    if (args?.customerId) where.customerId = args.customerId;
    
    return this.prisma.dispatchJob.findMany({
      where,
      include: { customer: true, quote: true, salesOrder: true },
      orderBy: { createdAt: 'desc' },
      take: 500,
    } as any) as any;
  }

  async dispatchQueue(args?: { status?: string; customerId?: string; salesOrderId?: string; ownerId?: string }): Promise<any[]> {
    const where: any = {};
    if (args?.ownerId) Object.assign(where, this.ownJobs(args.ownerId));
    if (args?.status) where.status = args.status;
    // The work queue: delivered and cancelled jobs are finished (ask for status 'delivered' to see them).
    else where.status = { in: ['pending', 'packed', 'dispatched'] };
    if (args?.customerId) where.customerId = args.customerId;
    // One order's jobs (the order page deep link): always shown, however old the order is.
    if (args?.salesOrderId) where.salesOrderId = args.salesOrderId;

    const jobs = await this.prisma.dispatchJob.findMany({
      where,
      include: { customer: true, quote: true, salesOrder: true },
      orderBy: { updatedAt: 'desc' },
      // Every live job (pending, packed or on the road); one order's jobs when asked for one.
      take: args?.salesOrderId ? 200 : 500,
    } as any) as any[];
    if (!jobs.length) return [];

    const jobIds = jobs.map((job: any) => job.id);
    const quoteIds = Array.from(new Set(jobs.map((job: any) => job.quoteId).filter(Boolean)));
    const directOrderIds = Array.from(new Set(jobs.map((job: any) => job.salesOrderId).filter(Boolean)));
    const quoteLines = jobs.flatMap((job: any) => this.normalizeLines(job.quote?.lines) || []);
    const productIds = Array.from(new Set(quoteLines.map((line: any) => String(line.productId || '').trim()).filter(Boolean)));

    const [challans, reservations, balances, orders] = await Promise.all([
      this.prisma.dispatchChallan.findMany({
        where: { dispatchJobId: { in: jobIds }, status: { in: ['pending', 'dispatched', 'delivered'] } },
      } as any),
      this.prisma.reservation.findMany({ where: { OR: [{ salesOrderId: { in: directOrderIds } }, { salesOrderId: null, quoteId: { in: quoteIds } }] } } as any),
      this.prisma.inventoryBalance.findMany({ where: { productId: { in: productIds } }, include: { product: true } as any } as any),
      this.prisma.salesOrder.findMany({ where: { OR: [{ id: { in: directOrderIds } }, { quoteId: { in: quoteIds } }] } }),
    ]);

    const inventoryTruth = await inventoryTruthByProduct(this.prisma, productIds);
    // Stock, reservations and challans count base units (pieces); order lines count selling units (boxes).
    const unitFactor = await this.unitFactors([
      ...productIds,
      ...(reservations as any[]).map((row) => row.productId),
      ...(orders as any[]).flatMap((order) => (this.normalizeLines(order.lines) || []).map((line: any) => line.productId)),
    ]);
    const toSelling = (productId: string, base: number) => Number((Number(base || 0) / (unitFactor.get(productId) || 1)).toFixed(2));
    const balanceMap = new Map((balances as any[]).map((balance) => [
      balance.productId,
      { ...balance, ...(inventoryTruth.get(balance.productId) || zeroInventoryTruth(balance.productId)) },
    ]));
    const orderById = new Map((orders as any[]).map((order) => [order.id, order]));
    const ordersByQuote = new Map<string, any[]>();
    for (const order of orders as any[]) {
      const matching = ordersByQuote.get(order.quoteId) || [];
      matching.push(order);
      ordersByQuote.set(order.quoteId, matching);
    }
    const orderIds = (orders as any[]).map((order) => order.id);
    const pickableByOrder = await this.unpickedReservedByLocation(this.prisma, orderIds);
    const purchaseDemands = orderIds.length
      ? await (this.prisma as any).purchaseDemand.findMany({ where: { sourceOrderId: { in: orderIds } } }).catch(() => [])
      : [];
    const demandByOrderKey = new Map((purchaseDemands as any[]).map((demand) => [`${demand.sourceOrderId}:${demand.sourceLineKey}`, demand]));
    const demandByOrderSku = new Map((purchaseDemands as any[]).map((demand) => [`${demand.sourceOrderId}:${demand.sku}`, demand]));
    const reservationsByOrderProduct = this.groupByOrderProduct(reservations as any[]);
    const challanQtyByJobProduct = this.groupChallanQty(challans as any[]);
    const challansByJob = new Map<string, any[]>();
    // Products of order and challan lines, so each line can read in boxes (pieces per box, sold by box or piece).
    const readingIds = Array.from(new Set([
      ...Array.from(unitFactor.keys()),
      ...(challans as any[]).flatMap((challan) => (Array.isArray(challan.lines) ? challan.lines : []).map((line: any) => line?.productId)),
    ].filter(Boolean))) as string[];
    const readingProducts = readingIds.length ? await this.prisma.product.findMany({ where: { id: { in: readingIds } } }) : [];
    const productById = new Map((readingProducts as any[]).map((product) => [product.id, product]));
    for (const challan of challans as any[]) {
      const lines = Array.isArray(challan.lines) ? this.withBoxReading(challan.lines, productById) : challan.lines;
      challansByJob.set(challan.dispatchJobId, [...(challansByJob.get(challan.dispatchJobId) || []), { ...challan, lines }]);
    }

    return jobs.map((job: any) => {
      const legacyOrders = ordersByQuote.get(job.quoteId) || [];
      const salesOrder = (job.salesOrderId
        ? orderById.get(job.salesOrderId)
        : legacyOrders.length === 1 ? legacyOrders[0] : null) as any;
      const lines = this.normalizeLines(salesOrder?.lines || job.quote?.lines) || [];
      const lineStatus = lines.map((line: any, index: number) => {
        const productId = String(line.productId || '').trim();
        const orderedQty = Number(line.qty || line.quantity || 0);
        const tileSpecialOrder = this.isTileLine(line) && orderedQty > 0 && !productId;
        if (!productId || orderedQty <= 0) {
          const dispatchKey = salesOrder ? this.tileDemandKey(salesOrder.id, line, index) : this.lineDispatchKey(line, index);
          const committedQty = Number(challanQtyByJobProduct.get(`${job.id}:${dispatchKey}`) || 0);
          const remainingQty = Math.max(0, orderedQty - committedQty);
          const demand = salesOrder
            ? ((demandByOrderKey.get(`${salesOrder.id}:${dispatchKey}`) || demandByOrderSku.get(`${salesOrder.id}:${line.tileCode || line.sku}`)) as any)
            : null;
          const receivedQty = Number(demand?.receivedQuantity || 0);
          const dispatchableQty = tileSpecialOrder ? Math.max(0, Math.min(remainingQty, receivedQty - committedQty)) : 0;
          return {
            ...line,
            productId,
            dispatchKey,
            // Lets the screen put a received special-order line on a challan without a pick list.
            salesOrderLineId: demand?.metadata?.salesOrderLineId || null,
            specialOrder: tileSpecialOrder,
            purchaseDemand: demand || null,
            orderedQty,
            committedQty,
            remainingQty,
            reservedQty: 0,
            backorderedQty: 0,
            receivedQty,
            dispatchableQty,
            blockedQty: Math.max(0, remainingQty - dispatchableQty),
            onHand: 0,
            available: 0,
            status: remainingQty <= 0
              ? 'fully_dispatched'
              : tileSpecialOrder && dispatchableQty > 0
                ? 'ready'
                : tileSpecialOrder
                  ? 'tile_special_order'
                  : 'invalid_product',
          };
        }
        const committedQty = toSelling(productId, Number(challanQtyByJobProduct.get(`${job.id}:${productId}`) || 0));
        const remainingQty = Math.max(0, orderedQty - committedQty);
        const reservationScope = salesOrder?.id || `legacy:${job.quoteId}`;
        const reservationRows = reservationsByOrderProduct.get(`${reservationScope}:${productId}`) || [];
        const reservedQty = toSelling(productId, reservationRows
          .filter((reservation: any) => reservation.status === 'reserved')
          .reduce((sum: number, reservation: any) => sum + Number(reservation.quantity || 0), 0));
        const backorderedQty = toSelling(productId, reservationRows
          .filter((reservation: any) => reservation.status === 'backordered')
          .reduce((sum: number, reservation: any) => sum + Number(reservation.quantity || 0), 0));
        const balance = balanceMap.get(productId) as any;
        const dispatchableQty = Math.max(0, Math.min(remainingQty, reservedQty));
        const blockedQty = Math.max(0, remainingQty - dispatchableQty);
        const status = remainingQty <= 0
          ? 'fully_dispatched'
          : dispatchableQty > 0
            ? 'ready'
            : backorderedQty > 0
              ? 'pending_inward'
              : 'not_reserved';
        return {
          ...line,
          productId,
          orderedQty,
          committedQty,
          remainingQty,
          reservedQty,
          backorderedQty,
          dispatchableQty,
          blockedQty,
          onHand: toSelling(productId, Number(balance?.onHand || 0)),
          available: toSelling(productId, Number(balance?.available || 0)),
          piecesPerUnit: unitFactor.get(productId) || 1,
          ...tileBoxReading(productById.get(productId)),
          status,
        };
      });

      return {
        id: job.id,
        quoteId: job.quoteId,
        salesOrderId: salesOrder?.id || job.salesOrderId || null,
        customerId: job.customerId,
        siteAddress: job.siteAddress,
        status: job.status,
        dueDate: job.dueDate,
        ownerId: job.ownerId,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        customer: job.customer
          ? {
              id: job.customer.id,
              name: job.customer.name,
              mobile: job.customer.mobile,
              city: job.customer.city,
              siteAddress: job.customer.siteAddress,
            }
          : null,
        quote: job.quote
          ? {
              id: job.quote.id,
              quoteNumber: job.quote.quoteNumber,
              status: job.quote.status,
              leadId: job.quote.leadId,
              title: job.quote.title,
            }
          : null,
        salesOrder: salesOrder
          ? {
              id: salesOrder.id,
              orderNumber: salesOrder.orderNumber,
              status: salesOrder.status,
              paymentMode: salesOrder.paymentMode,
              paymentStatus: salesOrder.paymentStatus,
              totalAmount: salesOrder.totalAmount,
              advanceAmount: salesOrder.advanceAmount,
              documents: salesOrder.documents,
            }
          : null,
        lines: lineStatus,
        readyLines: lineStatus.filter((line: any) => line.status === 'ready'),
        pendingInwardLines: lineStatus.filter((line: any) => line.status === 'pending_inward' || line.status === 'tile_special_order'),
        invalidLines: lineStatus.filter((line: any) => line.status === 'invalid_product'),
        specialOrderLines: lineStatus.filter((line: any) => line.status === 'tile_special_order'),
        completedLines: lineStatus.filter((line: any) => line.status === 'fully_dispatched'),
        // Locations holding this order's reserved stock not yet on a pick list, most first (base units).
        pickableLocations: salesOrder ? pickableByOrder.get(salesOrder.id) || [] : [],
      challans: challansByJob.get(job.id) || [],
      };
    });
  }

  async reservedDispatchLines(args?: {
    search?: string;
    status?: string;
    brand?: string;
    category?: string;
    locationId?: string;
    sort?: string;
    cursor?: string;
    take?: number;
  }) {
    const limit = Math.max(1, Math.min(100, Math.trunc(Number(args?.take || 30))));
    const search = String(args?.search || '').trim();
    const lineWhere: any = {};

    if (search) {
      // Quote number (orders keep only the quote id) and mobile however it was typed (+91, spaces).
      const phone = mobileKey(search);
      const digits = search.replace(/[\s+()-]/g, '');
      const [quotes, phoneCustomers] = await Promise.all([
        this.prisma.quote.findMany({ where: { quoteNumber: { contains: search, mode: 'insensitive' } }, select: { id: true }, take: 200 } as any),
        phone && /^\d{10,13}$/.test(digits)
          ? this.prisma.$queryRawUnsafe(`SELECT "id" FROM "Customer" WHERE ${CUSTOMER_MOBILE_KEY_SQL} = $1 LIMIT 50`, phone) as Promise<Array<{ id: string }>>
          : Promise.resolve([] as Array<{ id: string }>),
      ]);
      lineWhere.OR = [
        { sku: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
        // An order id (the order page links here with it): that order's lines only.
        { salesOrderId: search },
        { order: { is: { OR: [
          { orderNumber: { contains: search, mode: 'insensitive' } },
          ...((quotes as any[]).length ? [{ quoteId: { in: (quotes as any[]).map((row) => row.id) } }] : []),
          ...(phoneCustomers.length ? [{ customerId: { in: phoneCustomers.map((row) => row.id) } }] : []),
          { customer: { is: { OR: [
            { name: { contains: search, mode: 'insensitive' } },
            ...(/^\d{4,9}$/.test(digits) ? [{ mobile: { contains: digits } }] : []),
            { email: { contains: search, mode: 'insensitive' } },
            { billingProfiles: { some: { archivedAt: null, name: { contains: search, mode: 'insensitive' } } } },
          ] } } },
        ] } } },
      ];
    }
    if (args?.brand) lineWhere.brand = args.brand;
    if (args?.category) lineWhere.category = args.category;
    if (args?.locationId) {
      lineWhere.AND = [
        ...(lineWhere.AND || []),
        { OR: [
          { lotReservations: { some: { locationId: args.locationId, status: 'reserved' } } },
          { pickLines: { some: { locationId: args.locationId, status: { notIn: ['cancelled', 'dispatched'] } } } },
        ] },
      ];
    }

    // Each filter is the status the row shows (registerLineStatus), read from the line's quantities,
    // so a line sits under exactly one filter. They used to read the stored line status, so "Ready to
    // pick" also showed lines needing reservation and part-ready lines, part-delivered lines sat under
    // no filter, and lines of cancelled orders showed as "Reserve stock" under All (Dec 2026).
    const status = String(args?.status || '').trim().toLowerCase();
    const baseWhere = { ...lineWhere, ...(lineWhere.AND ? { AND: [...lineWhere.AND] } : {}) };
    lineWhere.AND = [...(lineWhere.AND || []), this.registerStatusWhere(status || 'all')];

    const sortMap: Record<string, any[]> = {
      oldest: [{ createdAt: 'asc' }, { id: 'asc' }],
      quantity_desc: [{ orderedQuantity: 'desc' }, { id: 'desc' }],
      inward_first: [{ backorderedQuantity: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
      newest: [{ createdAt: 'desc' }, { id: 'desc' }],
    };
    const query: any = {
      where: lineWhere,
      orderBy: sortMap[String(args?.sort || 'newest')] || sortMap.newest,
      take: limit + 1,
    };
    const cursor = String(args?.cursor || '').trim();
    if (cursor) {
      query.cursor = { id: cursor };
      query.skip = 1;
    }
    const countsFor = (keys: string[]) => Promise.all(keys.map((key) => this.prisma.salesOrderLine.count({ where: { AND: [baseWhere, this.registerStatusWhere(key)] } } as any)));
    const sumFields = { orderedQuantity: true, reservedQuantity: true, allocatedQuantity: true, backorderedQuantity: true, dispatchedQuantity: true, deliveredQuantity: true, returnedQuantity: true };
    const [rawLines, aggregate, total, byUnit, tabCountList] = await Promise.all([
      this.prisma.salesOrderLine.findMany(query) as any,
      this.prisma.salesOrderLine.aggregate({
        where: lineWhere,
        _sum: { orderedQuantity: true, reservedQuantity: true, allocatedQuantity: true, backorderedQuantity: true, dispatchedQuantity: true, deliveredQuantity: true, returnedQuantity: true },
      }) as any,
      this.prisma.salesOrderLine.count({ where: lineWhere }),
      // The header chips read per selling unit (boxes and pieces are never added together).
      (this.prisma.salesOrderLine as any).groupBy({ by: ['unit'], where: lineWhere, _sum: sumFields }) as Promise<any[]>,
      // Counts on the filter, over the same search and filters minus the status itself.
      args?.cursor ? Promise.resolve([] as number[]) : countsFor(REGISTER_STATUSES),
    ]);
    const statusCounts = args?.cursor ? null : Object.fromEntries(REGISTER_STATUSES.map((key, index) => [key, tabCountList[index]]));
    const unitSummary = this.dispatchUnitText(byUnit);
    const hasNextPage = rawLines.length > limit;
    const page = hasNextPage ? rawLines.slice(0, limit) : rawLines;
    if (!page.length) {
      return { items: [], nextCursor: null, total, summary: { ...this.dispatchLineSummary(aggregate?._sum || {}), unitText: unitSummary, statusCounts } };
    }

    const orderIds = Array.from(new Set(page.map((line: any) => line.salesOrderId).filter(Boolean))) as string[];
    const productIds = Array.from(new Set(page.map((line: any) => line.productId).filter(Boolean))) as string[];
    const lineIds = page.map((line: any) => line.id) as string[];
    const [orders, products, reservations, allocations, picks, dispatchLines, demands] = await Promise.all([
      this.prisma.salesOrder.findMany({ where: { id: { in: orderIds } } }) as any,
      productIds.length ? this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, sku: true, name: true, brand: true, media: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true } }) as any : [],
      this.prisma.reservation.findMany({ where: { salesOrderLineId: { in: lineIds }, status: { in: ['reserved', 'backordered'] } } }) as any,
      this.prisma.lotReservation.findMany({ where: { salesOrderLineId: { in: lineIds }, status: 'reserved' }, include: { lot: true, location: true } }) as any,
      this.prisma.pickLine.findMany({ where: { salesOrderLineId: { in: lineIds }, status: { notIn: ['cancelled', 'dispatched'] } }, include: { pickList: true, lot: true, location: true } }) as any,
      this.prisma.dispatchLine.findMany({ where: { salesOrderLineId: { in: lineIds }, status: { not: 'cancelled' } } }) as any,
      orderIds.length ? (this.prisma as any).purchaseDemand.findMany({ where: { sourceOrderId: { in: orderIds }, status: { notIn: ['closed', 'cancelled'] } } }) : [],
    ]);
    const orderMap = new Map((orders as any[]).map((row) => [row.id, row]));
    const productMap = new Map((products as any[]).map((row) => [row.id, row]));
    const reservationsByLine = this.groupByKey(reservations as any[], 'salesOrderLineId');
    const allocationsByLine = this.groupByKey(allocations as any[], 'salesOrderLineId');
    const picksByLine = this.groupByKey(picks as any[], 'salesOrderLineId');
    const dispatchesByLine = this.groupByKey(dispatchLines as any[], 'salesOrderLineId');
    const demandByKey = new Map((demands as any[]).map((row) => [`${row.sourceOrderId}:${row.sourceLineKey}`, row]));
    const demandBySku = new Map((demands as any[]).map((row) => [`${row.sourceOrderId}:${row.sku}`, row]));
    const customerIds = Array.from(new Set((orders as any[]).map((row) => row.customerId).filter(Boolean)));
    const customers = customerIds.length ? await this.prisma.customer.findMany({ where: { id: { in: customerIds } }, select: { id: true, name: true, mobile: true, city: true, siteAddress: true } }) : [];
    const customerMap = new Map((customers as any[]).map((row) => [row.id, row]));

    const items = page.map((line: any) => {
      const order = orderMap.get(line.salesOrderId) as any;
      const ordered = Math.max(0, Number(line.orderedQuantity || 0));
      const reserved = Math.max(0, Number(line.reservedQuantity || 0));
      const allocated = Math.max(0, Number(line.allocatedQuantity || 0));
      const backordered = Math.max(0, Number(line.backorderedQuantity || 0));
      const dispatched = Math.max(0, Number(line.dispatchedQuantity || 0));
      const delivered = Math.max(0, Number(line.deliveredQuantity || 0));
      const returned = Math.max(0, Number(line.returnedQuantity || 0));
      const leftToDispatch = Math.max(0, ordered + returned - dispatched);
      const readyToPick = Math.max(0, Math.min(leftToDispatch, reserved + allocated));
      const status = registerLineStatus(line, order);
      const lineReservations = reservationsByLine.get(line.id) || [];
      const lineAllocations = allocationsByLine.get(line.id) || [];
      const linePicks = picksByLine.get(line.id) || [];
      const lineDispatches = dispatchesByLine.get(line.id) || [];
      const demand = demandByKey.get(`${line.salesOrderId}:${line.lineKey}`) || demandBySku.get(`${line.salesOrderId}:${line.sku}`) || null;
      return {
        id: line.id,
        salesOrderId: line.salesOrderId,
        quoteId: line.quoteId,
        lineKey: line.lineKey,
        lineNo: line.lineNo,
        productId: line.productId,
        sku: line.sku,
        name: line.name,
        category: line.category,
        brand: line.brand,
        finish: line.finish,
        unit: line.unit,
        orderedQuantity: ordered,
        reservedQuantity: reserved,
        allocatedQuantity: allocated,
        backorderedQuantity: backordered,
        dispatchedQuantity: dispatched,
        deliveredQuantity: delivered,
        returnedQuantity: returned,
        leftToDispatch,
        readyToPick,
        status,
        nextAction: status === 'pending_inward' ? 'Receive or convert PO' : status === 'partial_ready' ? 'Pick what is ready' : status === 'ready_to_pick' ? 'Create or continue pick' : status === 'partial_dispatch' ? 'Dispatch remaining balance' : status === 'needs_reservation' ? 'Reserve stock' : status === 'dispatched' ? 'Confirm delivery' : status,
        nextActionHref: status === 'pending_inward' ? '/dashboard/pending-inward' : status === 'dispatched' ? '/dashboard/dispatch' : '/dashboard/dispatch',
        order: order ? { id: order.id, orderNumber: order.orderNumber, status: order.status, paymentMode: order.paymentMode, paymentStatus: order.paymentStatus, totalAmount: order.totalAmount } : null,
        customer: order ? customerMap.get(order.customerId) || null : null,
        product: productMap.get(line.productId) || null,
        // Reservations, lot allocations and pick lines below count base units (pieces per box for boxed tiles).
        piecesPerUnit: stockFactor(productMap.get(line.productId)),
        ...tileBoxReading(productMap.get(line.productId)),
        purchaseDemand: demand,
        reservations: lineReservations,
        lotAllocations: lineAllocations,
        openPickLines: linePicks,
        dispatchLines: lineDispatches,
      };
    });
    return {
      items,
      nextCursor: hasNextPage ? page[page.length - 1].id : null,
      total,
      summary: { ...this.dispatchLineSummary(aggregate?._sum || {}), unitText: unitSummary, statusCounts },
    };
  }

  /**
   * Prisma filter for one register status, the same rule as registerLineStatus. "all" is every line
   * that is not cancelled. Column-to-column comparisons use field references.
   */
  private registerStatusWhere(status: string): any {
    const f = (this.prisma as any).salesOrderLine.fields;
    const cancelled = { OR: [{ status: 'cancelled' }, { orderedQuantity: { lte: 0 } }, { order: { is: { status: 'cancelled' } } }] };
    if (status === 'cancelled') return cancelled;
    const live = { NOT: cancelled };
    const notSent = { dispatchedQuantity: 0 };
    const nothingHeld = { reservedQuantity: 0, allocatedQuantity: 0 };
    const somethingHeld = { OR: [{ reservedQuantity: { gt: 0 } }, { allocatedQuantity: { gt: 0 } }] };
    switch (status) {
      case 'delivered': return { AND: [live, { deliveredQuantity: { gte: f.orderedQuantity } }] };
      case 'dispatched': return { AND: [live, { dispatchedQuantity: { gte: f.orderedQuantity } }, { deliveredQuantity: { lt: f.orderedQuantity } }] };
      case 'partial_dispatch': return { AND: [live, { dispatchedQuantity: { gt: 0 } }, { dispatchedQuantity: { lt: f.orderedQuantity } }, { deliveredQuantity: { lt: f.orderedQuantity } }] };
      case 'partial_ready': return { AND: [live, notSent, { backorderedQuantity: { gt: 0 } }, somethingHeld] };
      case 'pending_inward': return { AND: [live, notSent, { backorderedQuantity: { gt: 0 } }, nothingHeld] };
      case 'ready_to_pick': return { AND: [live, notSent, { backorderedQuantity: 0 }, somethingHeld] };
      case 'needs_reservation': return { AND: [live, notSent, { backorderedQuantity: 0 }, nothingHeld] };
      // Everything still to send: not cancelled and not all sent.
      case 'open': return { AND: [live, { dispatchedQuantity: { lt: f.orderedQuantity } }] };
      default: return live;
    }
  }

  private groupByKey(rows: any[], key: string) {
    const groups = new Map<string, any[]>();
    for (const row of rows || []) {
      const value = String(row?.[key] || '');
      if (!value) continue;
      groups.set(value, [...(groups.get(value) || []), row]);
    }
    return groups;
  }

  /** Ready / inward / left as "263 Box · 12 pc": each selling unit read on its own. */
  private dispatchUnitText(groups: any[]) {
    const ready: UnitQuantity[] = [];
    const inward: UnitQuantity[] = [];
    const left: UnitQuantity[] = [];
    for (const group of groups || []) {
      const sum = group?._sum || {};
      const summary = this.dispatchLineSummary(sum);
      addToUnits(ready, group.unit, summary.readyToPick);
      addToUnits(inward, group.unit, summary.pendingInward);
      addToUnits(left, group.unit, summary.leftToDispatch);
    }
    return { readyToPick: unitsText(ready), pendingInward: unitsText(inward), leftToDispatch: unitsText(left) };
  }

  private dispatchLineSummary(sum: any) {
    const ordered = Number(sum.orderedQuantity || 0);
    const reserved = Number(sum.reservedQuantity || 0);
    const allocated = Number(sum.allocatedQuantity || 0);
    const backordered = Number(sum.backorderedQuantity || 0);
    const dispatched = Number(sum.dispatchedQuantity || 0);
    const delivered = Number(sum.deliveredQuantity || 0);
    const returned = Number(sum.returnedQuantity || 0);
    const leftToDispatch = Math.max(0, ordered + returned - dispatched);
    return {
      ordered,
      reserved,
      allocated,
      backordered,
      dispatched,
      delivered,
      returned,
      leftToDispatch,
      readyToPick: Math.max(0, Math.min(leftToDispatch, reserved + allocated)),
      pendingInward: backordered,
    };
  }

  async findJobById(id: string, ownerId?: string): Promise<any> {
    const job = await this.prisma.dispatchJob.findUnique({
      where: { id },
      include: { customer: true, dispatchChallans: true },
    } as any) as any;
    if (!job) throw new NotFoundException('Dispatch job not found');
    if (ownerId && !(await this.prisma.dispatchJob.count({ where: { id, ...this.ownJobs(ownerId) } as any }))) throw new ForbiddenException('This dispatch job is restricted');
    return job;
  }

  async createJob(data: CreateDispatchJobInput, db: any = this.prisma): Promise<any> {
    let salesOrder: any = null;
    if (data.salesOrderId) salesOrder = await db.salesOrder.findUnique({ where: { id: data.salesOrderId } });
    if (!salesOrder && data.quoteId) {
      const orders = await db.salesOrder.findMany({ where: { quoteId: data.quoteId, status: { in: ['open', 'partial'] } }, orderBy: { createdAt: 'desc' } });
      if (orders.length === 1) salesOrder = orders[0];
      if (orders.length > 1) throw new BadRequestException('Choose the sales order to create a dispatch job. This quote has multiple partial orders.');
    }
    if (!salesOrder) throw new BadRequestException('A sales order is required to create a dispatch job');
    const existingJob = await db.dispatchJob.findUnique({
      where: { salesOrderId: salesOrder.id }, include: { customer: true },
    } as any);
    if (existingJob) return existingJob;
    const quote = await db.quote.findUnique({
      where: { id: salesOrder.quoteId },
      include: { customer: true },
    } as any) as any;
    if (!quote) throw new NotFoundException('Quote not found');

    const dueDate = data.scheduledAt ? new Date(data.scheduledAt) : new Date(Date.now() + 86400000);

    return db.dispatchJob.create({
      data: {
        id: ulid(),
        quoteId: quote.id,
        salesOrderId: salesOrder.id,
        customerId: data.customerId || quote.customerId,
        siteAddress: quote.customer?.siteAddress || '',
        status: 'pending',
        dueDate,
        ownerId: quote.ownerId,
        updatedAt: new Date(),
      },
      include: { customer: true },
    } as any) as any;
  }

  async updateJob(id: string, data: UpdateDispatchJobInput): Promise<any> {
    await this.findJobById(id);
    return this.prisma.dispatchJob.update({
      where: { id },
      data,
      include: { customer: true },
    } as any) as any;
  }

  async updateJobStatus(id: string, status: string): Promise<any> {
    await this.findJobById(id);
    return this.prisma.dispatchJob.update({
      where: { id },
      data: { status },
      include: { customer: true },
    } as any) as any;
  }

  async pickLists(args?: { salesOrderId?: string; status?: string; take?: number; salesOrderIds?: string[] }) {
    const where: any = {};
    if (args?.salesOrderId) where.salesOrderId = args.salesOrderId;
    // The picks of the orders on screen, however old (the newest-N list could miss an older order's pick).
    else if (args?.salesOrderIds?.length) where.salesOrderId = { in: args.salesOrderIds.slice(0, 500) };
    if (args?.status && args.status !== 'all') where.status = args.status;
    return this.prisma.pickList.findMany({
      where,
      include: {
        salesOrder: true,
        location: true,
        lines: { include: { salesOrderLine: true, product: true, lot: true, location: true }, orderBy: { createdAt: 'asc' } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: Math.max(1, Math.min(args?.salesOrderIds?.length ? 1000 : 200, Number(args?.take) || 80)),
    });
  }

  async createPickList(input: CreatePickListInput, actorUserId: string) {
    return this.prisma.$transaction((tx: any) => this.createPickListTx(tx, input, actorUserId), { isolationLevel: 'Serializable', timeout: 30000 });
  }

  /**
   * `forLoad`: the dispatch desk's own pick. It is made already packed, because staff load straight
   * from the screen, and the whole load has checked full boxes across godowns before this.
   */
  async createPickListTx(tx: any, input: CreatePickListInput, actorUserId: string, options: { forLoad?: boolean } = {}) {
    const requestedRows = this.normalizeLines(input.lines) || [];
    const [salesOrder, location] = await Promise.all([
      tx.salesOrder.findUnique({ where: { id: input.salesOrderId } }),
      tx.stockLocation.findUnique({ where: { id: input.locationId } }),
    ]);
    if (!salesOrder) throw new NotFoundException('Sales order not found');
    if (!location || location.status !== 'active') throw new BadRequestException('Select an active pick location');
    const existing = await tx.pickList.findFirst({
      where: { salesOrderId: salesOrder.id, locationId: location.id, status: { in: ['ready', 'picking', 'picked', 'partial_packed', 'packed', 'completed', 'challan_created'] } },
      include: { salesOrder: true, location: true, lines: { include: { salesOrderLine: true, product: true, lot: true, location: true } } },
    });
    // Two or more batches on one order line: warn on the pick (decision 6), never refuse.
    if (existing && !requestedRows.length) return { ...existing, batchWarnings: await batchWarningsTx(tx, existing.lines) };
    const orderLines = await tx.salesOrderLine.findMany({ where: { salesOrderId: salesOrder.id, productId: { not: null } } });
    const orderLineIds = orderLines.map((line: any) => line.id);
    const holds = await tx.lotReservation.findMany({
      where: { salesOrderLineId: { in: orderLineIds }, locationId: location.id, status: 'reserved', quantity: { gt: 0 } },
      include: { salesOrderLine: true, lot: true, location: true },
      orderBy: { reservedAt: 'asc' },
    });
    // One order line can hold the same lot in several pieces (held 4 at order time, 2 more when another
    // order let go). A pick line is one per order line + lot + location, so add the pieces up first.
    const allocations = groupHoldsByPickIdentity(holds);
    const openPicks = await tx.pickLine.findMany({
      where: {
        salesOrderLineId: { in: orderLineIds }, locationId: location.id,
        // Sent, cancelled or returned pick lines no longer hold any reserved stock.
        status: { notIn: ['dispatched', 'cancelled', 'returned'] },
        pickList: { status: { in: ['ready', 'picking', 'picked', 'partial_packed', 'packed', 'completed', 'challan_created'] } },
      },
    });
    // What part of an open pick has already left is no longer held, so it claims nothing.
    const sentOfPick = new Map<string, number>();
    for (const row of openPicks.length ? await tx.dispatchLine.findMany({ where: { pickLineId: { in: openPicks.map((line: any) => line.id) }, status: { in: SENT_LINE } }, select: { pickLineId: true, dispatchedQuantity: true } }) : []) {
      sentOfPick.set(row.pickLineId, (sentOfPick.get(row.pickLineId) || 0) + Number(row.dispatchedQuantity || 0));
    }
    const openByIdentity = new Map<string, number>();
    for (const line of openPicks) {
      const key = `${line.salesOrderLineId}:${line.lotId}:${line.locationId}`;
      openByIdentity.set(key, (openByIdentity.get(key) || 0) + Math.max(0, Number(line.requestedQuantity || 0) - (sentOfPick.get(line.id) || 0)));
    }
    const requestedByIdentity = new Map<string, number>();
    for (const row of requestedRows) {
      const key = `${row.salesOrderLineId || ''}:${row.lotId || ''}:${row.locationId || location.id}`;
      const quantity = this.wholeQty(row.quantity ?? row.requestedQuantity, 'Pick quantity');
      if (quantity > 0) requestedByIdentity.set(key, quantity);
    }
    const pickProducts = requestedRows.length
      ? new Map(((await tx.product.findMany({ where: { id: { in: Array.from(new Set(allocations.map((row: any) => row.salesOrderLine?.productId).filter(Boolean))) as string[] } } })) as any[]).map((row) => [row.id, row]))
      : new Map<string, any>();
    let selected = allocations.map((allocation: any) => {
      const key = `${allocation.salesOrderLineId}:${allocation.lotId}:${allocation.locationId}`;
      const available = Math.max(0, Number(allocation.quantity || 0) - Number(openByIdentity.get(key) || 0));
      const requested = requestedRows.length ? Number(requestedByIdentity.get(key) || 0) : available;
      if (requested > available) throw new BadRequestException(`${allocation.lot.lotNumber} has only ${available} unpicked reserved units`);
      return { allocation, requested, available };
    });
    if (requestedRows.length && !options.forLoad) {
      this.assertFullBoxesPerOrderLine(selected.map((row: any) => ({
        salesOrderLineId: row.allocation.salesOrderLineId, product: pickProducts.get(row.allocation.salesOrderLine?.productId),
        quantity: row.requested, systemQuantity: row.available,
      })));
    }
    selected = selected.filter((row: any) => row.requested > 0);
    if (!selected.length) {
      const elsewhere = ((await this.unpickedReservedByLocation(tx, [salesOrder.id])).get(salesOrder.id) || [])
        .filter((row) => row.locationId !== location.id)
        .map((row) => row.name || row.code);
      throw new BadRequestException(elsewhere.length
        ? `No unpicked reserved stock is available at ${location.name || 'this location'}. This order's reserved stock is at: ${elsewhere.join(', ')}.`
        : 'No unpicked reserved stock is available at this location. This order has no reserved stock left to pick.');
    }
    const pickNumber = await nextDocumentNumber(tx, 'pick_list', 'PK', new Date(), {
      existingNumbers: async (prefixForYear) => (await tx.pickList.findMany({
        where: { pickNumber: { startsWith: prefixForYear } }, select: { pickNumber: true },
      })).map((row: any) => row.pickNumber),
    });
    const pick = await tx.pickList.create({
      data: {
        id: ulid(), pickNumber, salesOrderId: salesOrder.id, locationId: location.id,
        ...(options.forLoad ? { status: 'completed', startedAt: new Date(), completedAt: new Date() } : { status: 'ready' }),
        assignedTo: input.assignedTo || null, createdBy: actorUserId,
        notes: input.notes || '', metadata: options.forLoad ? { source: LOAD_PICK } : {}, updatedAt: new Date(),
      },
    });
    for (const { allocation, requested } of selected) {
      await tx.pickLine.create({
        data: {
          id: ulid(), pickListId: pick.id, salesOrderLineId: allocation.salesOrderLineId,
          productId: allocation.salesOrderLine.productId, lotId: allocation.lotId, locationId: allocation.locationId,
          requestedQuantity: requested,
          ...(options.forLoad ? { pickedQuantity: requested, packedQuantity: requested, pickedBy: actorUserId, pickedAt: new Date(), status: 'packed' } : { status: 'pending' }),
          metadata: { lotReservationId: allocation.id, lotReservationIds: allocation.holdIds }, updatedAt: new Date(),
        },
      });
    }
    await tx.auditEvent.create({
      data: {
        id: ulid(), actorUserId, action: 'pick_list.create', entityType: 'PickList', entityId: pick.id,
        summary: `Created ${pickNumber}`, metadata: { salesOrderId: salesOrder.id, locationId: location.id, lineCount: selected.length },
      },
    });
    const createdPick = await tx.pickList.findUnique({
      where: { id: pick.id },
      include: { salesOrder: true, location: true, lines: { include: { salesOrderLine: true, product: true, lot: true, location: true } } },
    });
    return { ...createdPick, batchWarnings: await batchWarningsTx(tx, createdPick?.lines || []) };
  }

  /**
   * Lets go of pick lists still open for an order, so the desk can load exactly what staff chose. The
   * stock stays held for the order. A pick partly on a slip keeps only what is on the slip.
   */
  async freeOpenPicksTx(tx: any, salesOrderId: string, actorUserId: string, reason: string, keepIds: string[] = []) {
    const picks = await tx.pickList.findMany({ where: { salesOrderId, status: { in: OPEN_PICK }, id: { notIn: keepIds } }, include: { lines: true } }) as any[];
    for (const pick of picks) {
      const live = pick.lines.filter((line: any) => !DEAD_PICK_LINE.includes(line.status));
      const slips = live.length ? await tx.dispatchLine.findMany({
        where: { pickLineId: { in: live.map((line: any) => line.id) }, status: { notIn: ['cancelled', 'returned'] } },
        select: { pickLineId: true, packedQuantity: true, status: true },
      }) as any[] : [];
      const now = new Date();
      let left = 0;
      for (const line of live) {
        const own = slips.filter((row) => row.pickLineId === line.id);
        const onSlips = own.reduce((sum, row) => sum + Number(row.packedQuantity || 0), 0);
        if (!onSlips) {
          await tx.pickLine.update({ where: { id: line.id }, data: { status: 'cancelled', updatedAt: now } });
          continue;
        }
        const allSent = own.every((row) => row.status !== 'packed');
        if (!allSent) left += 1;
        await tx.pickLine.update({ where: { id: line.id }, data: { requestedQuantity: onSlips, pickedQuantity: onSlips, packedQuantity: onSlips, status: allSent ? 'dispatched' : 'packed', updatedAt: now } });
      }
      const sentBefore = pick.lines.some((line: any) => line.status === 'dispatched');
      const status = left ? 'challan_created' : slips.length || sentBefore ? 'dispatched' : 'cancelled';
      await tx.pickList.update({ where: { id: pick.id }, data: { status, updatedAt: now, ...(status === 'cancelled' ? { cancelledAt: now, metadata: { ...(pick.metadata as any), cancelReason: reason } } : {}) } });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'pick_list.freed', entityType: 'PickList', entityId: pick.id, summary: `${pick.pickNumber} closed: ${reason}`, metadata: { statusWas: pick.status, status } } });
    }
    return picks.length;
  }

  async transitionPickList(id: string, action: string, input: any, actorUserId: string) {
    const normalizedAction = String(action || '').trim().toLowerCase();
    if (!['start', 'pick', 'pack', 'complete', 'cancel'].includes(normalizedAction)) throw new BadRequestException('Unsupported pick-list action');
    const inputLines = new Map((this.normalizeLines(input?.lines) || []).map((row: any) => [String(row.pickLineId || row.id || ''), row]));
    // Retried when Postgres refuses it for a concurrent change (a challan or another save on the same
    // pick at that moment); each attempt re-reads the pick, so a retry never applies a stale step.
    return withSerializableRetry(() => this.prisma.$transaction(async (tx: any) => {
      const pick = await tx.pickList.findUnique({ where: { id }, include: { lines: { include: { product: true } } } });
      if (!pick) throw new NotFoundException('Pick list not found');
      if (normalizedAction === 'cancel') {
        if (!['ready', 'picking', 'picked', 'partial_packed', 'packed', 'completed'].includes(pick.status)) throw new BadRequestException(`${pick.pickNumber} cannot be cancelled from ${pick.status}`);
        // A packed pick can be undone only while none of it is on a live challan; its stock stays reserved for the order.
        const onChallan = await tx.dispatchLine.count({ where: { pickLineId: { in: pick.lines.map((line: any) => line.id) }, status: { notIn: ['cancelled', 'returned'] } } });
        if (onChallan) throw new BadRequestException(`${pick.pickNumber} is on a slip. Cancel the slip first.`);
        await tx.pickLine.updateMany({ where: { pickListId: id }, data: { status: 'cancelled', updatedAt: new Date() } });
        await tx.pickList.update({ where: { id }, data: { status: 'cancelled', cancelledAt: new Date(), updatedAt: new Date(), metadata: { ...(pick.metadata as any), cancelReason: input?.reason || 'Cancelled' } } });
      } else if (normalizedAction === 'start') {
        if (pick.status !== 'ready') throw new BadRequestException(`${pick.pickNumber} cannot start from ${pick.status}`);
        await tx.pickList.update({ where: { id }, data: { status: 'picking', startedAt: new Date(), assignedTo: input?.assignedTo || pick.assignedTo || actorUserId, updatedAt: new Date() } });
      } else if (normalizedAction === 'pick') {
        if (!['ready', 'picking'].includes(pick.status)) throw new BadRequestException(`${pick.pickNumber} cannot be picked from ${pick.status}`);
        const picked = new Map<string, number>();
        for (const line of pick.lines) {
          const row: any = inputLines.get(line.id);
          if (!row) continue;
          const quantity = this.wholeQty(row.pickedQuantity ?? row.quantity, 'Picked quantity');
          if (quantity < 0 || quantity > line.requestedQuantity) throw new BadRequestException('Picked quantity must be between zero and requested quantity');
          picked.set(line.id, quantity);
        }
        // Per order line, as it stands after this save (rows not sent keep what they had).
        this.assertFullBoxesPerOrderLine(pick.lines.filter((line: any) => line.status !== 'cancelled').map((line: any) => ({
          salesOrderLineId: line.salesOrderLineId, product: line.product,
          quantity: picked.has(line.id) ? picked.get(line.id) : Number(line.pickedQuantity || 0),
          systemQuantity: line.requestedQuantity, touched: picked.has(line.id),
        })));
        for (const line of pick.lines) {
          if (!picked.has(line.id)) continue;
          const quantity = picked.get(line.id) as number;
          await tx.pickLine.update({ where: { id: line.id }, data: { pickedQuantity: quantity, status: quantity === line.requestedQuantity ? 'picked' : 'partial', pickedBy: actorUserId, pickedAt: new Date(), updatedAt: new Date() } });
        }
        const refreshed = await tx.pickLine.findMany({ where: { pickListId: id } });
        const fullyPicked = refreshed.every((line: any) => line.pickedQuantity === line.requestedQuantity);
        await tx.pickList.update({ where: { id }, data: { status: fullyPicked ? 'picked' : 'picking', startedAt: pick.startedAt || new Date(), updatedAt: new Date() } });
      } else if (normalizedAction === 'pack') {
        if (!['picking', 'picked', 'partial_packed'].includes(pick.status)) throw new BadRequestException(`${pick.pickNumber} cannot be packed from ${pick.status}`);
        const packed = new Map<string, number>();
        for (const line of pick.lines) {
          const row: any = inputLines.get(line.id);
          if (!row) continue;
          const quantity = this.wholeQty(row.packedQuantity ?? row.quantity, 'Packed quantity');
          if (quantity < 0 || quantity > line.pickedQuantity) throw new BadRequestException('Packed quantity cannot exceed picked quantity');
          packed.set(line.id, quantity);
        }
        // Per order line, as it stands after this save (rows not sent keep what they had).
        this.assertFullBoxesPerOrderLine(pick.lines.filter((line: any) => line.status !== 'cancelled').map((line: any) => ({
          salesOrderLineId: line.salesOrderLineId, product: line.product,
          quantity: packed.has(line.id) ? packed.get(line.id) : Number(line.packedQuantity || 0),
          systemQuantity: line.pickedQuantity, touched: packed.has(line.id),
        })));
        for (const line of pick.lines) {
          if (!packed.has(line.id)) continue;
          const quantity = packed.get(line.id) as number;
          await tx.pickLine.update({ where: { id: line.id }, data: { packedQuantity: quantity, status: quantity === line.requestedQuantity ? 'packed' : 'partial_packed', updatedAt: new Date() } });
        }
        const refreshed = await tx.pickLine.findMany({ where: { pickListId: id } });
        const fullyPacked = refreshed.every((line: any) => line.packedQuantity === line.requestedQuantity);
        await tx.pickList.update({ where: { id }, data: { status: fullyPacked ? 'packed' : 'partial_packed', updatedAt: new Date() } });
      } else {
        if (!['packed', 'partial_packed'].includes(pick.status)) throw new BadRequestException(`${pick.pickNumber} must have packed quantities before completion`);
        const packedTotal = pick.lines.reduce((sum: number, line: any) => sum + Number(line.packedQuantity || 0), 0);
        if (packedTotal <= 0) throw new BadRequestException('Pack at least one unit before completing the pick list');
        for (const line of pick.lines) {
          if (line.packedQuantity > 0) {
            await tx.pickLine.update({ where: { id: line.id }, data: { requestedQuantity: line.packedQuantity, pickedQuantity: line.packedQuantity, status: 'packed', updatedAt: new Date() } });
          } else {
            // Nothing packed: the line drops off this pick. It keeps its requested quantity, because
            // PickLine_quantities_chk needs requestedQuantity > 0 (writing 0 here failed every Complete
            // with a zero line, Dec 2026); every reader already skips cancelled pick lines.
            await tx.pickLine.update({ where: { id: line.id }, data: { pickedQuantity: 0, packedQuantity: 0, status: 'cancelled', updatedAt: new Date() } });
          }
        }
        await tx.pickList.update({ where: { id }, data: { status: 'completed', completedAt: new Date(), updatedAt: new Date() } });
      }
      await tx.auditEvent.create({
        data: { id: ulid(), actorUserId, action: `pick_list.${normalizedAction}`, entityType: 'PickList', entityId: id, summary: `${normalizedAction} ${pick.pickNumber}`, metadata: {} },
      });
      return tx.pickList.findUnique({
        where: { id }, include: { salesOrder: true, location: true, lines: { include: { salesOrderLine: true, product: true, lot: true, location: true } } },
      });
    }, { isolationLevel: 'Serializable', timeout: 30000 }), 3, 'Someone else saved this pick list at the same moment. Refresh and check it before trying again.');
  }

  async createChallan(data: CreateChallanInput, actorUserId = 'system', actorRole = '') {
    const { challan, notice } = await withSerializableRetry(
      () => this.prisma.$transaction((tx: any) => this.createChallanTx(tx, data, actorUserId, actorRole), { isolationLevel: 'Serializable', timeout: 30000 }), 3, CONFLICT,
    );
    await this.notifications.create(notice);
    return challan;
  }

  /**
   * One slip from a finished pick and/or received special-order lines, with every check, inside the
   * caller's transaction. The caller sends `notice` once the transaction is saved.
   */
  async createChallanTx(tx: any, data: CreateChallanInput, actorUserId: string, actorRole: string, load?: LoadContext) {
    const dispatchJobId = data.dispatchJobId || data.jobId;
    if (!dispatchJobId) throw new BadRequestException('A dispatch job is required to create a challan');

    const job = await tx.dispatchJob.findUnique({
      where: { id: dispatchJobId },
      include: { quote: true, customer: true },
    } as any) as any;
    if (!job) throw new NotFoundException('Dispatch job not found');
    const salesOrder = job.salesOrderId
      ? await tx.salesOrder.findUnique({ where: { id: job.salesOrderId } })
      : await tx.salesOrder.findFirst({ where: { quoteId: job.quoteId } });
    if (!salesOrder) throw new BadRequestException('Dispatch requires a linked Sales Order. Convert the quote to a sales order first.');
    if (['cancelled', 'closed', 'void'].includes(String(salesOrder.status || ''))) throw new BadRequestException(`${salesOrder.orderNumber} is ${salesOrder.status}. Nothing can be sent for it.`);

    const transport = this.normalizeTransport(data, job);
    const requestedLines = this.normalizeLines(data.lines) || [];
    // Special-order tile lines have no Product Master item, no lot and no pick list.
    // They go on a challan once their goods have been received against the order.
    const specialLines = await this.specialOrderChallanLines(tx, salesOrder, requestedLines);
    if (!data.pickListId && !specialLines.length) throw new BadRequestException('Complete a pick list before creating a challan');
    const pickList: any = data.pickListId ? await tx.pickList.findUnique({
      where: { id: data.pickListId },
      include: { lines: { include: { salesOrderLine: true, product: true, lot: true, location: true } } },
    }) : null;
    if (data.pickListId && (!pickList || pickList.salesOrderId !== salesOrder.id)) throw new BadRequestException('Selected pick list does not belong to this sales order');
    if (pickList && !['packed', 'completed'].includes(pickList.status)) throw new BadRequestException('Pick list must be completed before challan creation');

    const contactPhone = transport.contactPhone;

    const priorDispatchLines = pickList ? await tx.dispatchLine.findMany({
      where: { pickLineId: { in: pickList.lines.map((line: any) => line.id) }, status: { notIn: ['cancelled', 'returned'] } },
    }) : [];
    const priorByPickLine = new Map<string, number>();
    for (const line of priorDispatchLines) {
      if (!line.pickLineId) continue;
      priorByPickLine.set(line.pickLineId, (priorByPickLine.get(line.pickLineId) || 0) + Number(line.packedQuantity || 0));
    }
    const pickRequests = requestedLines.filter((line: any) => line.pickLineId);
    const requestedByPickLine = new Map(pickRequests.map((line: any) => [String(line.pickLineId || ''), this.wholeQty(line.dispatchQty ?? line.quantity, 'Challan quantity')]));
    const pickChallanRows = (pickList?.lines || []).map((line: any) => {
      const availablePacked = Math.max(0, Number(line.packedQuantity || 0) - Number(priorByPickLine.get(line.id) || 0));
      const dispatchQty = pickRequests.length ? Number(requestedByPickLine.get(line.id) || 0) : availablePacked;
      if (dispatchQty > availablePacked) throw new BadRequestException(`${line.product.sku} has only ${availablePacked} packed units left on ${pickList.pickNumber}`);
      return {
        availablePacked,
        product: line.product,
        pickLineId: line.id,
        salesOrderLineId: line.salesOrderLineId,
        lineKey: line.salesOrderLine.lineKey,
        quoteLineId: line.salesOrderLine.quoteLineId,
        productId: line.productId,
        lotId: line.lotId,
        locationId: line.locationId,
        sku: line.product.sku,
        name: line.product.name,
        category: line.product.category,
        brand: line.product.brand,
        finish: line.product.finish,
        // Pick lines count base units (pieces for a boxed tile); keep the order's unit for reading.
        unit: String(line.product.baseUom || line.salesOrderLine.unit || 'PC').toUpperCase(),
        orderUnit: line.salesOrderLine.unit,
        piecesPerUnit: stockFactor(line.product),
        dispatchQty,
      };
    });
    if (pickRequests.length) {
      this.assertFullBoxesPerOrderLine(pickChallanRows.map((row: any) => ({
        salesOrderLineId: row.salesOrderLineId, product: row.product, quantity: row.dispatchQty, systemQuantity: row.availablePacked,
      })));
    }
    const pickChallanLines = pickChallanRows
      .filter((row: any) => row.dispatchQty > 0)
      .map(({ availablePacked: _availablePacked, product: _product, ...line }: any) => line);
    const challanLines = [...pickChallanLines, ...specialLines];
    if (!challanLines.length) throw new BadRequestException('Select at least one ready item to create a challan');
    await this.assertDispatchableLines(tx, challanLines, job);
    // Deliver complete only (decision 3): everything goes together. A challan is refused, unless an
    // owner (or admin) overrides it with a reason, when it would leave part of the order behind:
    //  - stock still waiting (not held for the order anywhere), or
    //  - stock held for the order at THIS pick's godown that this challan does not carry.
    // Stock held for the order at ANOTHER godown counts as covered: two godowns are two picks and two
    // challans, so each godown's challan only has to carry everything held at that godown.
    let deliverCompleteOverride: { reason: Reason; notReady: string } | null = load?.partSend || null;
    if (salesOrder.deliverComplete && !load) {
      const orderLines = await tx.salesOrderLine.findMany({ where: { salesOrderId: salesOrder.id }, orderBy: { lineNo: 'asc' } });
      const lineIds = (orderLines as any[]).map((line) => line.id);
      const thisLocationId: string | null = pickList?.locationId || null;
      const [sentRows, heldRows, products] = await Promise.all([
        lineIds.length ? tx.dispatchLine.findMany({ where: { salesOrderLineId: { in: lineIds }, status: { in: SENT_LINE } }, select: { salesOrderLineId: true, dispatchedQuantity: true } }) : [],
        lineIds.length ? tx.lotReservation.findMany({ where: { salesOrderLineId: { in: lineIds }, status: 'reserved', quantity: { gt: 0 } }, select: { salesOrderLineId: true, quantity: true, locationId: true } }) : [],
        tx.product.findMany({ where: { id: { in: Array.from(new Set((orderLines as any[]).map((line) => line.productId).filter(Boolean))) as string[] } } }),
      ]);
      const productById = new Map((products as any[]).map((row) => [row.id, row]));
      const add = (map: Map<string, number>, id: string | null, qty: number) => { if (id) map.set(id, (map.get(id) || 0) + qty); };
      const sentBase = new Map<string, number>();
      for (const row of sentRows as any[]) add(sentBase, row.salesOrderLineId, Number(row.dispatchedQuantity || 0));
      // Held at another godown (covered by that godown's own challan) vs held here (must be on this challan).
      const heldElsewhere = new Map<string, number>();
      const heldHere = new Map<string, number>();
      for (const row of heldRows as any[]) {
        const elsewhere = thisLocationId ? row.locationId !== thisLocationId : false;
        add(elsewhere ? heldElsewhere : heldHere, row.salesOrderLineId, Number(row.quantity || 0));
      }
      // What this challan carries, per order line (pick lines in base units, special lines in selling units).
      const onThisChallan = new Map<string, number>();
      for (const line of challanLines as any[]) add(onThisChallan, String(line.salesOrderLineId || ''), Number(line.dispatchQty || 0));
      const notReady: string[] = [];
      const leftBehind: string[] = [];
      for (const line of orderLines as any[]) {
        const ordered = Number(line.orderedQuantity || 0);
        if (line.status === 'cancelled' || ordered <= 0) continue;
        const product = line.productId ? productById.get(line.productId) : null;
        const unitWord = String(line.unit || 'pc').toLowerCase();
        if (!product) {
          // Special-order goods have no godown: everything received for the line must be on this challan.
          const left = ordered - Number(line.dispatchedQuantity || 0) - (onThisChallan.get(line.id) || 0);
          if (left <= 0) continue;
          const setAside = Math.max(0, Math.min(left, Number(line.allocatedQuantity || 0) - (onThisChallan.get(line.id) || 0)));
          if (setAside > 0) leftBehind.push(`${line.sku} ${setAside} ${unitWord}`);
          if (left - setAside > 0) notReady.push(`${line.sku} ${left - setAside} ${unitWord}`);
          continue;
        }
        const orderedBase = Math.round(ordered * stockFactor(product));
        const leftBase = orderedBase - (sentBase.get(line.id) || 0) - (onThisChallan.get(line.id) || 0) - (heldElsewhere.get(line.id) || 0);
        if (leftBase <= 0) continue;
        // Of what is left, the part held here (picked or not) is being left behind; the rest still waits for stock.
        const heldHereNotSent = Math.max(0, (heldHere.get(line.id) || 0) - (onThisChallan.get(line.id) || 0));
        const behind = Math.min(leftBase, heldHereNotSent);
        if (behind > 0) leftBehind.push(`${line.sku} ${sellingText(product, behind)}`);
        if (leftBase - behind > 0) notReady.push(`${line.sku} ${sellingText(product, leftBase - behind)}`);
      }
      if (notReady.length || leftBehind.length) {
        const parts = [
          notReady.length ? `Not ready: ${notReady.join(', ')}` : '',
          leftBehind.length ? `Held here but not on this challan: ${leftBehind.join(', ')}` : '',
        ].filter(Boolean).join('. ');
        if (!data.overrideDeliverComplete) throw new BadRequestException(`${salesOrder.orderNumber} is set to deliver complete only. ${parts}. An owner can override.`);
        if (!['owner', 'admin'].includes(String(actorRole))) throw new BadRequestException(`${salesOrder.orderNumber} is set to deliver complete only. Only an owner can send part of it.`);
        const reason = await readReason(tx, 'part_send', data.overrideDeliverComplete?.reason, { missing: 'Enter why part of this deliver-complete order is sent now.' });
        deliverCompleteOverride = { reason, notReady: parts };
      }
    }
    const shades = await this.checkShadesTx(tx, salesOrder, challanLines, load?.mixedShadeReason ?? data.mixedShadeReason, actorRole);
    const created = await tx.dispatchChallan.create({
      data: {
        id: ulid(), challanNumber: await this.generateChallanNumber(tx),
        quoteId: data.quoteId || job.quoteId, salesOrderId: data.salesOrderId || salesOrder.id,
        dispatchJobId, loadId: load?.loadId || null, customerId: data.customerId || job.customerId, status: 'pending',
        vehicleNumber: transport.vehicleNumber, driverName: transport.driverName,
        transporterName: transport.transporterName, contactPhone,
        transportMode: transport.transportMode,
        siteAddress: data.siteAddress || job.siteAddress, remarks: transport.notes,
        lines: challanLines, updatedAt: new Date(),
      },
      include: { customer: true, quote: true },
    });
    await this.createDispatchRecordsForChallanTx(tx, created, job, salesOrder, challanLines, { ...data, transporterName: transport.transporterName || undefined, transporter: transport.transporterName || undefined, vehicleNumber: transport.vehicleNumber || undefined, vehicleNo: transport.vehicleNumber || undefined, driverName: transport.driverName || undefined, contactPhone: transport.contactPhone || undefined, driverPhone: transport.contactPhone || undefined, remarks: transport.notes, notes: transport.notes });
    await tx.dispatchJob.update({
      where: { id: dispatchJobId }, data: { status: 'packed', updatedAt: new Date() },
    });
    if (pickList) {
      // Only a pick whose every packed unit is now on a challan is finished; a part
      // challan leaves the rest of the pick ready for the next challan.
      const onChallans = await tx.dispatchLine.groupBy({
        by: ['pickLineId'],
        where: { pickLineId: { in: pickList.lines.map((line: any) => line.id) }, status: { notIn: ['cancelled', 'returned'] } },
        _sum: { packedQuantity: true },
      });
      const coveredByLine = new Map((onChallans as any[]).map((row) => [row.pickLineId, Number(row._sum?.packedQuantity || 0)]));
      const fullyCovered = pickList.lines.every((line: any) => Number(line.packedQuantity || 0) <= 0 || Number(coveredByLine.get(line.id) || 0) >= Number(line.packedQuantity || 0));
      if (fullyCovered) await tx.pickList.update({ where: { id: pickList.id }, data: { status: 'challan_created', updatedAt: new Date() } });
    }
    await tx.auditEvent.create({
      data: {
        id: ulid(), actorUserId, action: 'dispatch_challan.create', entityType: 'DispatchChallan', entityId: created.id,
        summary: `Created ${created.challanNumber}`,
        metadata: { pickListId: pickList?.id || null, lineCount: challanLines.length, transportMode: transport.transportMode, specialOrderLines: specialLines.length },
      },
    });
    if (deliverCompleteOverride) {
      await tx.auditEvent.create({
        data: {
          id: ulid(), actorUserId, action: 'order.deliver_complete_override', entityType: 'SalesOrder', entityId: salesOrder.id,
          summary: `Part challan ${created.challanNumber} sent on deliver-complete order ${salesOrder.orderNumber} by owner override. Not sent yet: ${deliverCompleteOverride.notReady}. Reason: ${deliverCompleteOverride.reason.text}.`,
          metadata: { salesOrderId: salesOrder.id, challanId: created.id, challanNumber: created.challanNumber, reason: deliverCompleteOverride.reason.text, notReady: deliverCompleteOverride.notReady },
        },
      });
      await saveReasonUse(tx, deliverCompleteOverride.reason, { entityType: 'DispatchChallan', entityId: created.id, actorUserId });
    }
    if (shades.mixed.length && shades.reason) {
      const text = shades.mixed.map((row) => `${row.name}: ${row.shades.map((shade) => `Shade ${shade}`).join(' and ')}`).join('; ');
      await tx.auditEvent.create({
        data: {
          id: ulid(), actorUserId, action: 'order.mixed_shades_sent', entityType: 'SalesOrder', entityId: salesOrder.id,
          summary: `Two shades on slip ${created.challanNumber}. ${text}. Reason: ${shades.reason.text}.`,
          metadata: { salesOrderId: salesOrder.id, challanId: created.id, challanNumber: created.challanNumber, reason: shades.reason.text, items: shades.mixed },
        },
      });
      await saveReasonUse(tx, shades.reason, { entityType: 'DispatchChallan', entityId: created.id, actorUserId });
    }
    const notice = {
      title: 'Dispatch slip made',
      message: `${created.challanNumber} made for ${job.customer?.name || 'customer'} (${salesOrder.orderNumber}).`,
      type: 'challan_created',
      entityType: 'DispatchChallan',
      entityId: created.id,
      href: `/dashboard/dispatch?search=${encodeURIComponent(created.challanNumber)}`,
      targetUserId: job.quote?.ownerId || job.ownerId || salesOrder.ownerId,
      metadata: { dispatchJobId, quoteId: created.quoteId },
    };
    // Two or more batches on one order line: warn on the slip (decision 6), never refuse.
    return { challan: Object.assign(created, { batchWarnings: await batchWarningsTx(tx, challanLines) }), notice, unsureShades: shades.unsure };
  }

  /** The proof saved with a delivery. A pickup has no driver, so the customer's signature is enough. */
  private readProof(input: any, pickup: boolean) {
    const proofType = String(input?.proofType || 'manual').trim().toLowerCase();
    if (!['manual', 'otp', 'photo', 'signature', 'signed_challan'].includes(proofType)) throw new BadRequestException('Delivery proof type must be manual, OTP, photo, signature or signed challan');
    // The dispatch team closes a delivery with the signed challan copies from the party and from the
    // driver or transporter (client brief, 4 Dec 2026). A photo of the signed challan is optional.
    const partyChallanSigned = input?.partyChallanSigned === true;
    const driverChallanSigned = !pickup && input?.driverChallanSigned === true;
    if (proofType === 'signed_challan' && (!partyChallanSigned || (!pickup && !driverChallanSigned))) {
      throw new BadRequestException(pickup
        ? 'Collect the slip signed by the customer before marking it handed over'
        : 'Collect the signed challan from the party and from the driver or transporter before marking it delivered');
    }
    const receivedByName = String(input?.receivedByName || '').trim().slice(0, 120) || (proofType === 'signed_challan' ? (pickup ? 'Customer' : 'Party') : '');
    if (!receivedByName) throw new BadRequestException('Recipient name is required to confirm delivery');
    const proofUrl = ownDeliveryPhoto(input?.proofUrl);
    if (['photo', 'signature'].includes(proofType) && !proofUrl) throw new BadRequestException(`${proofType} delivery proof requires an uploaded proof file`);
    return {
      partyChallanSigned,
      driverChallanSigned,
      receivedByName,
      receivedByPhone: String(input?.receivedByPhone || '').trim() || null,
      proofType,
      proofUrl,
      latitude: input?.latitude == null ? null : Number(input.latitude),
      longitude: input?.longitude == null ? null : Number(input.longitude),
      notes: String(input?.notes || '').trim(),
      capturedAt: new Date().toISOString(),
    };
  }

  private saved<T>(work: (tx: any) => Promise<T>): Promise<T> {
    return withSerializableRetry(() => this.prisma.$transaction(work, { isolationLevel: 'Serializable', timeout: 60000, maxWait: 10000 }), SAVE_TRIES, CONFLICT);
  }

  confirmDelivery(id: string, input: any, actorUserId: string, money: SlipMoney[] = []) {
    return this.saved(async (tx) => {
      const together = await this.loadedSlipsTx(tx, [id]);
      const slip = await this.deliverTx(tx, id, input, actorUserId, this.moneyFor(money, [id]).get(id));
      await this.assertLeftCompleteTx(tx, together);
      return slip;
    });
  }

  /** Slips of a load still in the godown, read before they are marked left. */
  private loadedSlipsTx(tx: any, ids: string[]): Promise<any[]> {
    return tx.dispatchChallan.findMany({ where: { id: { in: ids }, status: 'pending', loadId: { not: null } }, select: { salesOrderId: true, loadId: true } });
  }

  /**
   * "Deliver complete only", checked again as goods leave: a load over two godowns has a slip for each,
   * and one could go alone or after the other was cancelled. Everything ordered must have left with these
   * slips, unless an owner gave a reason for that load.
   */
  private async assertLeftCompleteTx(tx: any, slips: any[]) {
    for (const { salesOrderId, loadId } of slips) {
      const order = salesOrderId ? await tx.salesOrder.findUnique({ where: { id: salesOrderId }, select: { id: true, orderNumber: true, deliverComplete: true } }) : null;
      if (!order?.deliverComplete) continue;
      const load = await tx.dispatchLoad.findUnique({ where: { id: loadId }, select: { metadata: true } });
      if (((load?.metadata as any)?.partSendOrders || []).includes(order.id)) continue;
      const [lines, slipLines] = await Promise.all([
        tx.salesOrderLine.findMany({ where: { salesOrderId: order.id, status: { not: 'cancelled' }, orderedQuantity: { gt: 0 } }, orderBy: { lineNo: 'asc' } }),
        tx.dispatchLine.findMany({ where: { salesOrderId: order.id }, select: { salesOrderLineId: true, status: true, dispatchedQuantity: true, returnedQuantity: true } }),
      ]) as [any[], any[]];
      const products = new Map(((await tx.product.findMany({ where: { id: { in: lines.map((line) => line.productId).filter(Boolean) } } })) as any[]).map((row) => [row.id, row]));
      const missing = lines.flatMap((line) => {
        const product = line.productId ? products.get(line.productId) : null;
        const left = Math.round(Number(line.orderedQuantity) * stockFactor(product) - customerCounts(line, slipLines.filter((row) => row.salesOrderLineId === line.id), product).sent);
        return left > 0 ? [`${line.name} ${product ? sellingText(product, left) : left}`] : [];
      });
      if (missing.length) throw new BadRequestException(`${order.orderNumber} is set to deliver complete only. Still in the godown or to come: ${missing.join(', ')}. Mark all its slips together. If a slip was cancelled, cancel the others and make the load again.`);
    }
  }

  /** Several slips delivered with one set of signatures: all of them, or none. */
  confirmDeliveries(ids: string[], input: any, actorUserId: string, money: SlipMoney[] = []) {
    const wanted = this.slipIds(ids);
    const bySlip = this.moneyFor(money, wanted);
    return this.saved(async (tx) => {
      const rows: any[] = [];
      const together = await this.loadedSlipsTx(tx, wanted);
      for (const id of wanted) rows.push(await this.deliverTx(tx, id, input, actorUserId, bySlip.get(id)));
      await this.assertLeftCompleteTx(tx, together);
      return rows.map((row) => ({ id: row.id, challanNumber: row.challanNumber, status: row.status, money: row.money || null }));
    });
  }

  /** Money given with some slips, one entry a slip. Rows with nothing typed are left out. */
  private moneyFor(money: SlipMoney[] | undefined, slipIds: string[]): Map<string, SlipMoney> {
    const out = new Map<string, SlipMoney>();
    for (const row of money || []) {
      if (!row || !(Number(row.amount) > 0)) continue;
      if (!slipIds.includes(row.slipId)) throw new BadRequestException('Money was entered for a slip that is not being closed. Refresh and try again.');
      if (out.has(row.slipId)) throw new BadRequestException('Enter the money for a slip once.');
      out.set(row.slipId, row);
    }
    return out;
  }

  /** Money in the same save as the delivery. A slip closed before takes no more here: only the same press again is let through. */
  private async takeMoneyTx(tx: any, slip: any, money: SlipMoney | undefined, closedBefore: boolean, actorUserId: string) {
    if (!money) return slip;
    if (closedBefore) {
      const taken = await this.requests.takenAtDoorTx(tx, slip.id);
      if (taken !== Math.round(Number(money.amount) * 100)) throw new BadRequestException(`${slip.challanNumber} is already closed${taken ? ` with ₹${(taken / 100).toLocaleString('en-IN')} entered` : ''}. Enter other money on the order.`);
      return slip;
    }
    return Object.assign(slip, { money: await this.requests.takeAtDoorTx(tx, slip, money, actorUserId) });
  }

  /** The vehicle has left (or goes again after a failed delivery) for every slip given: all, or none. */
  markSlipsLeft(ids: string[], actorUserId: string) {
    const wanted = this.slipIds(ids);
    return this.saved(async (tx) => {
      const rows: any[] = [];
      const together = await this.loadedSlipsTx(tx, wanted);
      for (const id of wanted) rows.push(await this.markLeftTx(tx, id, actorUserId));
      await this.assertLeftCompleteTx(tx, together);
      return rows.map((row) => ({ id: row.id, challanNumber: row.challanNumber, status: row.status }));
    });
  }

  private slipIds(ids: string[]) {
    const wanted = Array.from(new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean)));
    if (!wanted.length) throw new BadRequestException('Tick at least one slip.');
    if (wanted.length > 60) throw new BadRequestException('Tick up to 60 slips at a time.');
    return wanted;
  }

  /**
   * Cancels a slip. Before it leaves: stock was never taken out, so its lines go back to the pick and a
   * new slip can be made. After a failed delivery: the goods are back, so stock is posted back in
   * (held again for the same order line) with a movement record, and the order line is no longer
   * counted as sent. `releasePick` (the dispatch desk): the pick is closed too, because nobody works
   * with pick lists there; the goods stay held and show under Ready to send.
   */
  cancelChallan(id: string, reasonInput: string, actorUserId: string, options: { releasePick?: boolean } = {}) {
    return this.saved(async (tx: any) => {
      const challan = await tx.dispatchChallan.findUnique({ where: { id } });
      if (!challan) throw new NotFoundException('Slip not found');
      if (challan.status === 'cancelled') return challan;
      const picked = await readReason(tx, 'slip_cancel', reasonInput, { min: 5, missing: 'Say why this slip is being cancelled' });
      const reason = picked.text;
      if (challan.status === 'dispatched') throw new BadRequestException(`${challan.challanNumber} is out for delivery. Mark the delivery as failed first, then cancel it when the goods are back.`);
      if (!['pending', 'failed_delivery'].includes(challan.status)) throw new BadRequestException(`${challan.challanNumber} is ${challan.status} and cannot be cancelled`);
      const lines = await tx.dispatchLine.findMany({ where: { challanId: id } });
      // Goods already billed: cancelling would let them be sent and billed again.
      await this.refuseIfBilledTx(tx, challan, lines, 'cancel the slip');
      const wasOut = challan.status === 'failed_delivery';
      if (wasOut) {
        await this.returnFailedDeliveryStockTx(tx, challan, lines, actorUserId, reason);
      } else {
        await tx.dispatchLine.updateMany({ where: { challanId: id }, data: { status: 'cancelled', updatedAt: new Date() } });
      }
      // The pick is open again: a finished pick goes back to "completed" so a new slip can be made.
      const pickLineIds = lines.map((line: any) => line.pickLineId).filter(Boolean);
      if (pickLineIds.length && !wasOut) {
        const pickLines = await tx.pickLine.findMany({ where: { id: { in: pickLineIds } }, select: { pickListId: true } });
        const pickIds = Array.from(new Set(pickLines.map((row: any) => row.pickListId)));
        await tx.pickList.updateMany({ where: { id: { in: pickIds }, status: 'challan_created' }, data: { status: 'completed', updatedAt: new Date() } });
        if (options.releasePick && challan.salesOrderId) await this.freeOpenPicksTx(tx, challan.salesOrderId, actorUserId, `slip ${challan.challanNumber} cancelled`);
      }
      await tx.shipment.updateMany({ where: { challanId: id }, data: { status: 'cancelled', updatedAt: new Date() } });
      const [updated] = await cancelSlipsTx(tx, [challan], actorUserId, `Cancelled: ${reason}`);
      await this.refreshJobStatusTx(tx, challan.dispatchJobId);
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: 'dispatch_challan.cancel', entityType: 'DispatchChallan', entityId: id,
        summary: `Cancelled ${challan.challanNumber}${wasOut ? ' after a failed delivery; stock taken back' : ''}`,
        metadata: { reason, statusWas: challan.status, stockReturned: wasOut, lineCount: lines.length },
      } });
      await saveReasonUse(tx, picked, { entityType: 'DispatchChallan', entityId: id, actorUserId });
      return updated;
    });
  }

  private async refuseIfBilledTx(tx: any, challan: any, lines: any[], action: string) {
    const billed = lines.length ? await tx.salesInvoiceLine.findFirst({
      where: { dispatchLineId: { in: lines.map((line: any) => line.id) }, salesInvoice: { status: { not: 'void' } } },
      select: { salesInvoice: { select: { invoiceNumber: true } } },
    }) : null;
    if (billed) throw new BadRequestException(`${challan.challanNumber} is already billed on invoice ${billed.salesInvoice?.invoiceNumber || ''}. Cancel that invoice first, then ${action}.`);
  }

  /** The delivery did not happen. Goods are still on the books as sent until the slip is cancelled or sent again. */
  reportFailedDelivery(id: string, reasonInput: string, actorUserId: string) {
    return this.saved(async (tx: any) => {
      const challan = await tx.dispatchChallan.findUnique({ where: { id } });
      if (!challan) throw new NotFoundException('Slip not found');
      if (challan.status === 'failed_delivery') return challan;
      const picked = await readReason(tx, 'delivery_failed', reasonInput, { min: 5, missing: 'Say why the delivery failed' });
      const reason = picked.text;
      if (challan.status !== 'dispatched') throw new BadRequestException(`${challan.challanNumber} is ${challan.status}; only a slip out for delivery can fail`);
      await tx.dispatchLine.updateMany({ where: { challanId: id, status: 'dispatched' }, data: { status: 'failed_delivery', updatedAt: new Date() } });
      await tx.shipment.updateMany({ where: { challanId: id }, data: { status: 'failed_delivery', updatedAt: new Date() } });
      const updated = await tx.dispatchChallan.update({
        where: { id },
        data: { status: 'failed_delivery', remarks: [String(challan.remarks || '').trim(), `Delivery failed: ${reason}`].filter(Boolean).join('\n'), updatedAt: new Date() },
      });
      await this.refreshJobStatusTx(tx, challan.dispatchJobId);
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: 'dispatch_challan.failed_delivery', entityType: 'DispatchChallan', entityId: id,
        summary: `Delivery failed for ${challan.challanNumber}`, metadata: { reason },
      } });
      await saveReasonUse(tx, picked, { entityType: 'DispatchChallan', entityId: id, actorUserId });
      return updated;
    });
  }

  /**
   * "Not all delivered": the customer kept part of a slip and the rest came back. Good pieces go into
   * stock, held for the same order line. Broken pieces are set aside as damaged and the order waits for
   * new ones (first in line). The slip line is split: one row for what the customer kept, delivered, and
   * one `returned` row for what came back. Invoices, dues, returns and counts already leave returned
   * rows out, so they all read what the customer really has. The order's total does not change: they
   * still owe for what they ordered.
   */
  confirmPartDelivery(id: string, rows: PartDeliveryLine[], reasonInput: string, proofInput: any, actorUserId: string, money: SlipMoney[] = []) {
    const collected = this.moneyFor(money, [id]).get(id);
    return this.saved(async (tx: any) => {
      const challan = await tx.dispatchChallan.findUnique({ where: { id }, include: { customer: true } });
      if (!challan) throw new NotFoundException('Slip not found');
      const lines = await tx.dispatchLine.findMany({ where: { challanId: id }, orderBy: { createdAt: 'asc' } }) as any[];
      // Pressed twice: the first save stands.
      if (challan.status === 'delivered' && lines.some((line) => line.cameBackGood || line.cameBackDamaged)) return this.takeMoneyTx(tx, challan, collected, true, actorUserId);
      if (challan.status !== 'dispatched') throw new BadRequestException(`${challan.challanNumber} is not out for delivery any more. Refresh the list.`);
      const proof = this.readProof(proofInput, challan.transportMode === 'self_pickup');
      const back = new Map<string, { good: number; damaged: number }>();
      for (const row of rows || []) {
        const line = lines.find((item) => item.id === String(row.dispatchLineId || ''));
        if (!line) throw new BadRequestException(`An item given is not on ${challan.challanNumber}.`);
        const good = this.wholeQty(row.cameBackGood, `${line.name}, came back`);
        const damaged = this.wholeQty(row.cameBackDamaged, `${line.name}, broken`);
        if (good + damaged > Number(line.dispatchedQuantity || 0)) {
          const product = line.productId ? await tx.product.findUnique({ where: { id: line.productId } }) : null;
          throw new BadRequestException(`${line.name}: only ${isAreaStock(product) ? sellingText(product, line.dispatchedQuantity) : line.dispatchedQuantity} went out on this slip.`);
        }
        if (good + damaged > 0) back.set(line.id, { good, damaged });
      }
      if (!back.size) throw new BadRequestException('Enter what came back, or mark the slip delivered.');
      if (lines.every((line) => { const row = back.get(line.id); return row && row.good + row.damaged === Number(line.dispatchedQuantity || 0); })) {
        throw new BadRequestException('Everything came back. Use "Delivery failed" for this slip.');
      }
      const picked = await readReason(tx, 'delivery_short', reasonInput, { min: 5, missing: 'Choose why it was not all delivered' });
      await this.refuseIfBilledTx(tx, challan, lines.filter((line) => back.has(line.id)), 'record what came back');

      const order = challan.salesOrderId ? await tx.salesOrder.findUnique({ where: { id: challan.salesOrderId } }) : null;
      const orderLive = Boolean(order) && !['cancelled', 'closed'].includes(String(order.status || ''));
      const freed: string[] = [];
      const waiting: string[] = [];
      const summary: string[] = [];
      const units = new Set<string>();
      const noted: any[] = [];
      let total = 0;
      for (const line of lines) {
        const row = back.get(line.id);
        if (!row) continue;
        const count = row.good + row.damaged;
        const kept = Number(line.dispatchedQuantity || 0) - count;
        const product = line.productId ? await tx.product.findUnique({ where: { id: line.productId } }) : null;
        const words = (quantity: number) => (product ? sellingText(product, quantity) : `${quantity}`);
        summary.push(`${line.name}: ${[row.good ? `${words(row.good)} back in stock` : '', row.damaged ? `${words(row.damaged)} broken` : ''].filter(Boolean).join(', ')}`);
        units.add(product ? String(product.baseUom || 'PC').toUpperCase() : 'special');
        noted.push({ dispatchLineId: line.id, sku: line.sku, good: readQty(product, row.good), damaged: readQty(product, row.damaged), ...(product ? { unit: readUnit(product) } : {}) });
        total += count;
        let metadata = line.metadata && typeof line.metadata === 'object' ? { ...(line.metadata as any) } : {};
        let cameBackMetadata: any = { ...metadata, splitFrom: line.id };
        if (line.productId) {
          const result = await this.takeBackStockTx(tx, { challan, line, good: row.good, damaged: row.damaged, holdForOrder: orderLive, actorUserId, reason: picked.text });
          metadata = { ...metadata, lotAllocations: result.kept };
          cameBackMetadata = { ...cameBackMetadata, lotAllocations: result.back };
          freed.push(...result.freed);
          if (row.damaged && orderLive && line.salesOrderLineId) {
            await this.waitForReplacementTx(tx, { order, product, challan, salesOrderLineId: line.salesOrderLineId, dispatchLineId: line.id, quantity: row.damaged });
            waiting.push(line.productId);
          }
        } else if (line.salesOrderLineId) {
          await this.takeBackSpecialTx(tx, { order: orderLive ? order : null, challan, line, good: row.good, damaged: row.damaged, actorUserId, reason: picked.text });
        }
        const cameBack = { orderedQuantity: count, packedQuantity: count, dispatchedQuantity: count, cameBackGood: row.good, cameBackDamaged: row.damaged, status: 'returned', metadata: cameBackMetadata, updatedAt: new Date() };
        if (kept) {
          await tx.dispatchLine.update({ where: { id: line.id }, data: { orderedQuantity: kept, packedQuantity: kept, dispatchedQuantity: kept, metadata, updatedAt: new Date() } });
          const { id: _id, createdAt, updatedAt: _updatedAt, ...same } = line;
          await tx.dispatchLine.create({ data: { ...same, ...cameBack, id: ulid(), createdAt } });
        } else {
          await tx.dispatchLine.update({ where: { id: line.id }, data: cameBack });
        }
        // A pick line still open for a later slip no longer covers what came back.
        if (line.pickLineId) {
          const pickLine = await tx.pickLine.findUnique({ where: { id: line.pickLineId } });
          if (pickLine && !DEAD_PICK_LINE.includes(pickLine.status) && Number(pickLine.requestedQuantity) > count) {
            const less = (value: unknown) => Math.max(0, Number(value || 0) - count);
            await tx.pickLine.update({ where: { id: pickLine.id }, data: { requestedQuantity: less(pickLine.requestedQuantity), pickedQuantity: less(pickLine.pickedQuantity), packedQuantity: less(pickLine.packedQuantity), updatedAt: new Date() } });
          }
        }
      }

      const slipLines = (Array.isArray(challan.lines) ? challan.lines : []).map((entry: any) => {
        const line = lines.find((item) => (entry.pickLineId ? item.pickLineId === entry.pickLineId : !item.pickLineId && item.salesOrderLineId === entry.salesOrderLineId));
        const row = line ? back.get(line.id) : null;
        return row ? { ...entry, cameBackGood: row.good, cameBackDamaged: row.damaged } : entry;
      });
      await tx.dispatchChallan.update({
        where: { id },
        data: { lines: slipLines, remarks: [String(challan.remarks || '').trim(), `Not all delivered: ${picked.text}`].filter(Boolean).join('\n'), updatedAt: new Date() },
      });
      // The sent counts come down first: closing the slip reads them for the order's status.
      await this.recountOrderLinesTx(tx, challan, lines.filter((line) => back.has(line.id)));
      const updated = await this.closeDeliveryTx(tx, id, { ...proof, notes: [proof.notes, `Not all delivered: ${picked.text}`].filter(Boolean).join('. ') }, actorUserId);
      await fillBackordersForProductsTx(tx, [...freed, ...waiting], { actorUserId, source: 'failed_delivery', sourceDocumentNo: challan.challanNumber });
      await this.refreshJobStatusTx(tx, challan.dispatchJobId);
      const text = `${challan.challanNumber} was not all delivered. ${summary.join('; ')}. Reason: ${picked.text}.`;
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: 'dispatch_challan.part_delivered', entityType: 'DispatchChallan', entityId: id, summary: text.slice(0, 1000),
        metadata: { reason: picked.text, salesOrderId: challan.salesOrderId, lines: noted },
      } });
      await saveReasonUse(tx, picked, { entityType: 'DispatchChallan', entityId: id, actorUserId, ...(units.size === 1 && !units.has('special') ? { quantity: total, unit: Array.from(units)[0] } : {}) });
      const about = { title: 'Not all delivered', message: `${text} The rest is still owed on ${order?.orderNumber || 'the order'}.`.slice(0, 1000), type: 'dispatch_part_delivered', entityType: 'DispatchChallan', entityId: id, href: challan.salesOrderId ? `/dashboard/orders/${challan.salesOrderId}` : '/dashboard/dispatch', metadata: { salesOrderId: challan.salesOrderId } };
      await tx.notification.createMany({ data: [
        ...(order?.ownerId ? [{ id: ulid(), ...about, targetUserId: order.ownerId }] : []),
        { id: ulid(), ...about, targetRole: 'owner' },
      ] });
      await this.takeMoneyTx(tx, updated, collected, false, actorUserId);
      return updated;
    });
  }

  /** Puts goods of one sent line back: good pieces held again for the order when it is live, broken ones as damaged. */
  private async takeBackStockTx(tx: any, args: { challan: any; line: any; good: number; damaged: number; holdForOrder: boolean; actorUserId: string; reason: string }) {
    const { challan, line, actorUserId } = args;
    const sent: any[] = Array.isArray(line.metadata?.lotAllocations) && line.metadata.lotAllocations.length
      ? line.metadata.lotAllocations
      : line.lotId && line.locationId ? [{ lotId: line.lotId, locationId: line.locationId, quantity: Number(line.dispatchedQuantity || 0) }] : [];
    const kept: any[] = [];
    const back: any[] = [];
    const freed: string[] = [];
    let good = args.good;
    let damaged = args.damaged;
    for (const allocation of mergeBatches(sent)) {
      let left = Number(allocation.quantity || 0);
      for (const kind of ['good', 'damaged'] as const) {
        const quantity = Math.min(left, kind === 'good' ? good : damaged);
        if (quantity <= 0 || !allocation.lotId || !allocation.locationId) continue;
        left -= quantity;
        if (kind === 'good') good -= quantity; else damaged -= quantity;
        back.push({ lotId: allocation.lotId, locationId: allocation.locationId, quantity });
        const hold = kind === 'good' && args.holdForOrder && line.salesOrderLineId ? await this.lastHoldTx(tx, line.salesOrderLineId, allocation) : null;
        await applyLotStockPostingTx(tx, {
          productId: line.productId, lotId: String(allocation.lotId), locationId: String(allocation.locationId),
          idempotencyKey: `part-delivery:${challan.id}:${line.id}:${allocation.lotId}:${allocation.locationId}:${kind}`,
          type: kind === 'good' ? 'part_delivery_return' : 'part_delivery_damaged', direction: 'in', quantity,
          onHandDelta: quantity, reservedDelta: hold ? quantity : 0, damagedDelta: kind === 'damaged' ? quantity : 0,
          reason: `${kind === 'good' ? 'Came back' : 'Came back broken'} from ${challan.challanNumber}: ${args.reason}`, createdBy: actorUserId,
          relatedQuoteId: challan.quoteId, relatedChallanId: challan.id,
          referenceType: 'DispatchChallan', referenceId: challan.id, sourceDocumentNo: challan.challanNumber,
          metadata: { dispatchLineId: line.id, salesOrderLineId: line.salesOrderLineId, reReserved: Boolean(hold) },
        });
        if (hold) await this.holdAgainTx(tx, hold, quantity);
        else if (kind === 'good') freed.push(line.productId);
      }
      if (left > 0) kept.push({ ...allocation, quantity: left });
    }
    if (good > 0 || damaged > 0) throw new BadRequestException(`${line.sku}: could not find the batches it was sent from, so its stock cannot be taken back automatically`);
    return { kept, back, freed };
  }

  /** The order line's latest hold on a batch it was sent from: what comes back is held there again. */
  private lastHoldTx(tx: any, salesOrderLineId: string, allocation: any) {
    return tx.lotReservation.findFirst({
      where: { salesOrderLineId, lotId: String(allocation.lotId), locationId: String(allocation.locationId) },
      orderBy: { updatedAt: 'desc' },
    });
  }

  private async holdAgainTx(tx: any, lotReservation: any, quantity: number) {
    const heldNow = lotReservation.status === 'reserved' ? Number(lotReservation.quantity || 0) : 0;
    await tx.lotReservation.update({ where: { id: lotReservation.id }, data: { quantity: heldNow + quantity, status: 'reserved', releasedAt: null, updatedAt: new Date() } });
    const reservation = await tx.reservation.findUnique({ where: { id: lotReservation.reservationId } });
    const reservationNow = reservation && reservation.status === 'reserved' ? Number(reservation.quantity || 0) : 0;
    await tx.reservation.update({ where: { id: lotReservation.reservationId }, data: { quantity: reservationNow + quantity, status: 'reserved', updatedAt: new Date() } });
  }

  /**
   * Broken pieces: the order waits for the same quantity again, before newer orders, and it shows as to be
   * bought. A box-only tile is bought and received in full boxes, so its need is a full box; the order
   * takes only what it waits for and the rest of the box comes in as free stock.
   */
  private async waitForReplacementTx(tx: any, args: { order: any; product: any; challan: any; salesOrderLineId: string; dispatchLineId: string; quantity: number }) {
    const { order, product, challan } = args;
    const pack = product.allowLoose ? 1 : stockFactor(product);
    const reservation = await tx.reservation.create({
      data: {
        id: ulid(), quoteId: order.quoteId || null, salesOrderId: order.id, salesOrderLineId: args.salesOrderLineId, productId: product.id,
        quantity: args.quantity, status: 'backordered', owed: true, metadata: { brokenOnDelivery: { challanId: challan.id, challanNumber: challan.challanNumber } }, updatedAt: new Date(),
      },
    });
    await tx.purchaseDemand.create({
      data: {
        id: ulid(), sourceType: 'backorder_reservation', sourceLineKey: `reservation:${reservation.id}`,
        sourceOrderId: order.id, sourceQuoteId: order.quoteId || null, sourceReservationId: reservation.id,
        customerId: order.customerId, ownerId: order.ownerId, productId: product.id, sku: product.sku, name: product.name,
        category: product.category, brand: product.brand, finish: product.finish, unit: String(product.baseUom || 'PC').toUpperCase(),
        quantity: Math.ceil(args.quantity / pack) * pack, status: 'open', vendorName: product.brand || null,
        notes: `${order.orderNumber}: replaces pieces that came back broken from ${challan.challanNumber}`,
        metadata: { orderNumber: order.orderNumber, salesOrderLineId: args.salesOrderLineId, challanId: challan.id, ...(pack > 1 ? { buyInPacksOf: pack } : {}) }, updatedAt: new Date(),
      },
    });
  }

  /** The same for goods bought only for this order, which have no stock record. */
  private async takeBackSpecialTx(tx: any, args: { order: any; challan: any; line: any; good: number; damaged: number; actorUserId: string; reason: string }) {
    const { challan, line, order } = args;
    const orderLine = await tx.salesOrderLine.findUnique({ where: { id: line.salesOrderLineId } });
    if (!orderLine) return;
    await tx.salesOrderLine.update({ where: { id: orderLine.id }, data: {
      dispatchedQuantity: Math.max(0, Number(orderLine.dispatchedQuantity || 0) - args.good - args.damaged),
      allocatedQuantity: Number(orderLine.allocatedQuantity || 0) + args.good,
      backorderedQuantity: Number(orderLine.backorderedQuantity || 0) + args.damaged,
      status: 'partial_dispatched', updatedAt: new Date(),
    } });
    await tx.stockLedgerEntry.create({ data: {
      id: ulid(), productId: null, locationId: null, type: 'special_order_return', quantity: args.good + args.damaged, direction: 'in',
      referenceType: 'DispatchChallan', referenceId: challan.id, sourceDocumentNo: challan.challanNumber,
      reason: `Special-order goods back from ${challan.challanNumber}: ${args.reason}`, createdBy: args.actorUserId,
      metadata: { dispatchLineId: line.id, salesOrderLineId: orderLine.id, sku: line.sku, good: args.good, damaged: args.damaged },
    } });
    if (!args.damaged || !order) return;
    const first = await tx.purchaseDemand.findFirst({ where: { sourceOrderId: order.id, sourceType: 'tile_special_order', sku: orderLine.sku }, orderBy: { createdAt: 'asc' } });
    if (!first) return;
    await tx.purchaseDemand.create({ data: {
      id: ulid(), sourceType: 'tile_special_order', sourceLineKey: `replace:${line.id}`, sourceOrderId: order.id, sourceQuoteId: order.quoteId || null,
      customerId: order.customerId, ownerId: order.ownerId, sku: first.sku, name: first.name, category: first.category, brand: first.brand, finish: first.finish, unit: first.unit,
      quantity: args.damaged, status: 'open', vendorName: first.vendorName, preferredVendorId: first.preferredVendorId,
      notes: `${order.orderNumber}: replaces pieces that came back broken from ${challan.challanNumber}`,
      metadata: { orderNumber: order.orderNumber, salesOrderLineId: orderLine.id, challanId: challan.id }, updatedAt: new Date(),
    } });
  }

  /** Sent, held and waiting counts of the order lines, from their slips and holds (stock items only). */
  private async recountOrderLinesTx(tx: any, challan: any, lines: any[]) {
    for (const orderLineId of new Set(lines.filter((line) => line.productId && line.salesOrderLineId).map((line) => String(line.salesOrderLineId)))) {
      const orderLine = await tx.salesOrderLine.findUnique({ where: { id: orderLineId } });
      if (!orderLine) continue;
      const product = orderLine.productId ? await tx.product.findUnique({ where: { id: orderLine.productId } }) : null;
      const sent = await tx.dispatchLine.aggregate({ where: { salesOrderLineId: orderLineId, status: { in: SENT_LINE } }, _sum: { dispatchedQuantity: true } });
      const dispatchedQuantity = Math.min(Number(orderLine.orderedQuantity || 0), toSellingQtyFloor(product, sent._sum?.dispatchedQuantity));
      await tx.salesOrderLine.update({ where: { id: orderLineId }, data: { dispatchedQuantity, updatedAt: new Date() } });
      if (!challan.quoteId) await refreshOrderLineStockTx(tx, orderLineId, product);
    }
    if (challan.quoteId) await syncSalesOrderLinesForQuoteTx(tx, challan.quoteId);
  }

  /** Posts the goods of a failed delivery back into stock, held again for the same order line. */
  private async returnFailedDeliveryStockTx(tx: any, challan: any, lines: any[], actorUserId: string, reason: string) {
    const order = challan.salesOrderId ? await tx.salesOrder.findUnique({ where: { id: challan.salesOrderId } }) : null;
    // A cancelled order gets nothing held back: its goods come back as free stock.
    const orderLive = !order || !['cancelled', 'closed'].includes(String(order.status || ''));
    const freedProducts: string[] = [];
    for (const line of lines) {
      if (!['dispatched', 'failed_delivery'].includes(String(line.status))) continue;
      const quantity = Number(line.dispatchedQuantity || line.packedQuantity || 0);
      if (quantity <= 0) continue;
      if (line.productId) {
        const allocations: any[] = Array.isArray(line.metadata?.lotAllocations) && line.metadata.lotAllocations.length
          ? line.metadata.lotAllocations
          : line.lotId && line.locationId ? [{ lotId: line.lotId, locationId: line.locationId, quantity }] : [];
        let left = quantity;
        for (const allocation of mergeBatches(allocations)) {
          const back = Math.min(left, Number(allocation.quantity || 0));
          if (back <= 0 || !allocation.lotId || !allocation.locationId) continue;
          left -= back;
          const lotReservation = line.salesOrderLineId && orderLive ? await this.lastHoldTx(tx, line.salesOrderLineId, allocation) : null;
          await applyLotStockPostingTx(tx, {
            productId: line.productId, lotId: String(allocation.lotId), locationId: String(allocation.locationId),
            idempotencyKey: `failed-delivery-return:${challan.id}:${line.id}:${allocation.lotId}:${allocation.locationId}`,
            type: 'failed_delivery_return', direction: 'in', quantity: back,
            onHandDelta: back, reservedDelta: lotReservation ? back : 0,
            reason: `Back from failed delivery ${challan.challanNumber}: ${reason}`, createdBy: actorUserId,
            relatedQuoteId: challan.quoteId, relatedChallanId: challan.id,
            referenceType: 'DispatchChallan', referenceId: challan.id, sourceDocumentNo: challan.challanNumber,
            metadata: { dispatchLineId: line.id, salesOrderLineId: line.salesOrderLineId, reReserved: Boolean(lotReservation) },
          });
          if (lotReservation) {
            await this.holdAgainTx(tx, lotReservation, back);
          } else {
            freedProducts.push(line.productId);
          }
        }
        if (left > 0) throw new BadRequestException(`${line.sku}: could not find the lots it was sent from, so its stock cannot be taken back automatically`);
        if (line.pickLineId) await tx.pickLine.updateMany({ where: { id: line.pickLineId }, data: { status: 'returned', updatedAt: new Date() } });
      } else if (line.salesOrderLineId) {
        // Special-order tile: no stock record, only the order line's sent and ready counts move back.
        const orderLine = await tx.salesOrderLine.findUnique({ where: { id: line.salesOrderLineId } });
        if (orderLine) {
          await tx.salesOrderLine.update({
            where: { id: orderLine.id },
            data: {
              dispatchedQuantity: Math.max(0, Number(orderLine.dispatchedQuantity || 0) - quantity),
              allocatedQuantity: Math.min(Number(orderLine.orderedQuantity || 0), Number(orderLine.allocatedQuantity || 0) + quantity),
              updatedAt: new Date(),
            },
          });
        }
        await tx.stockLedgerEntry.create({
          data: {
            id: ulid(), productId: null, locationId: null, type: 'special_order_return', quantity, direction: 'in',
            referenceType: 'DispatchChallan', referenceId: challan.id, sourceDocumentNo: challan.challanNumber,
            reason: `Special-order goods back from failed delivery ${challan.challanNumber}`, createdBy: actorUserId,
            metadata: { dispatchLineId: line.id, salesOrderLineId: line.salesOrderLineId, sku: line.sku },
          },
        });
      }
      await tx.dispatchLine.update({ where: { id: line.id }, data: { status: 'returned', returnedQuantity: quantity, updatedAt: new Date() } });
    }
    // Sent counts on the order lines no longer include the goods that came back.
    await this.recountOrderLinesTx(tx, challan, lines);
    // Goods that came back free (no live hold to return to) go to waiting orders first.
    await fillBackordersForProductsTx(tx, freedProducts, { actorUserId, source: 'failed_delivery' });
  }

  async updateChallanStatus(id: string, status: string, actorUserId = 'system'): Promise<any> {
    // Cancelling and failed delivery move stock and pick lists, and need a reason.
    if (status === 'cancelled') return this.cancelChallan(id, 'Cancelled from the challan status', actorUserId);
    if (status === 'failed_delivery') return this.reportFailedDelivery(id, 'Delivery reported as failed', actorUserId);
    if (status === 'dispatched') {
      return this.saved(async (tx) => {
        const together = await this.loadedSlipsTx(tx, [id]);
        const slip = await this.markLeftTx(tx, id, actorUserId);
        await this.assertLeftCompleteTx(tx, together);
        return slip;
      });
    }
    const challan = await this.prisma.dispatchChallan.findUnique({ where: { id } });
    if (!challan) throw new NotFoundException('Slip not found');
    if (challan.status === status) return challan;
    if (status === 'delivered') throw new BadRequestException('Use delivery confirmation with recipient proof to mark a challan delivered');
    throw new BadRequestException(`Challan cannot move from ${challan.status} to ${status}`);
  }

  /** The slip's vehicle has left. First time: stock goes out. After a failed delivery: the goods go again, no stock moves. */
  async markLeftTx(tx: any, id: string, actorUserId: string) {
    const challan = await tx.dispatchChallan.findUnique({ where: { id } });
    if (!challan) throw new NotFoundException('Slip not found');
    if (challan.status === 'dispatched') return challan;
    if (!['pending', 'failed_delivery'].includes(challan.status)) throw new BadRequestException(`${challan.challanNumber} is ${challan.status}. Refresh the list.`);
    const now = new Date();
    const updated = await tx.dispatchChallan.update({ where: { id }, data: { status: 'dispatched', dispatchedAt: now, updatedAt: now } });
    if (challan.status === 'failed_delivery') {
      // Sent again after a failed attempt: the lines are on the road again.
      await tx.dispatchLine.updateMany({ where: { challanId: id, status: 'failed_delivery' }, data: { status: 'dispatched', updatedAt: now } });
      await tx.shipment.updateMany({ where: { challanId: id }, data: { status: 'dispatched', updatedAt: now } });
      await this.refreshJobStatusTx(tx, challan.dispatchJobId);
    } else {
      const job = await tx.dispatchJob.findUnique({ where: { id: challan.dispatchJobId }, include: { quote: true, customer: true, salesOrder: true } });
      if (job) await this.assertDispatchableLines(tx, this.normalizeLines(challan.lines) || [], job, { excludeChallanId: id });
      await this.consumeInventoryForChallan(tx, updated);
      await tx.shipment.updateMany({ where: { challanId: id }, data: { status: 'dispatched', dispatchedAt: now, updatedAt: now } });
      await tx.dispatchLine.updateMany({ where: { challanId: id, status: 'packed' }, data: { status: 'dispatched', updatedAt: now } });
      await this.refreshJobStatusTx(tx, challan.dispatchJobId);
      await this.tellSalespersonTx(tx, job, updated, 'dispatch_dispatched', 'Items dispatched', `${updated.challanNumber} has left for ${job?.customer?.name || 'the customer'}.`);
    }
    if (challan.loadId) await tx.dispatchLoad.updateMany({ where: { id: challan.loadId, leftAt: null }, data: { leftAt: now, updatedAt: now } });
    await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'dispatch_challan.dispatched', entityType: 'DispatchChallan', entityId: id, summary: `${updated.challanNumber} marked dispatched`, metadata: {} } });
    return updated;
  }

  /** Everything on the slip was delivered. A pickup still at the godown is handed over in the same step. */
  async deliverTx(tx: any, id: string, proofInput: any, actorUserId: string, money?: SlipMoney) {
    const challan = await tx.dispatchChallan.findUnique({ where: { id } });
    if (!challan) throw new NotFoundException('Slip not found');
    const pickup = challan.transportMode === 'self_pickup';
    const proof = this.readProof(proofInput, pickup);
    if (challan.status === 'delivered') return this.takeMoneyTx(tx, challan, money, true, actorUserId);
    if (pickup && challan.status === 'pending') await this.markLeftTx(tx, id, actorUserId);
    else if (challan.status !== 'dispatched') throw new BadRequestException(challan.status === 'pending' ? `${challan.challanNumber} has not left the godown yet.` : `${challan.challanNumber} is ${String(challan.status).replace(/_/g, ' ')}. Refresh the list.`);
    return this.takeMoneyTx(tx, await this.closeDeliveryTx(tx, id, proof, actorUserId), money, false, actorUserId);
  }

  private async closeDeliveryTx(tx: any, id: string, proof: any, actorUserId: string) {
    const updated = await tx.dispatchChallan.update({ where: { id }, data: { status: 'delivered', deliveredAt: new Date(), proof, updatedAt: new Date() } });
    await this.markChallanDeliveredTx(tx, updated, actorUserId);
    await this.refreshJobStatusTx(tx, updated.dispatchJobId);
    const job = await tx.dispatchJob.findUnique({ where: { id: updated.dispatchJobId }, include: { quote: true, customer: true, salesOrder: true } });
    await this.tellSalespersonTx(tx, job, updated, 'dispatch_delivered', 'Delivery completed', `${updated.challanNumber} has been marked delivered for ${job?.customer?.name || 'customer'}.`);
    await tx.auditEvent.create({ data: {
      id: ulid(), actorUserId, action: 'dispatch_challan.delivered', entityType: 'DispatchChallan', entityId: id,
      summary: `${updated.challanNumber} marked delivered`, metadata: { proofType: proof?.proofType, receivedByName: proof?.receivedByName },
    } });
    return updated;
  }

  private async tellSalespersonTx(tx: any, job: any, challan: any, type: string, title: string, message: string) {
    const targetUserId = job?.quote?.ownerId || job?.ownerId;
    if (!targetUserId) return;
    await tx.notification.create({ data: {
      id: ulid(), title, message, type, entityType: 'DispatchChallan', entityId: challan.id,
      href: `/dashboard/dispatch?search=${encodeURIComponent(challan.challanNumber)}`, targetUserId, metadata: { quoteId: challan.quoteId },
    } });
  }

  async findAllChallans(args?: { status?: string; dispatchJobId?: string }) {
    const where: any = {};
    if (args?.status) where.status = args.status;
    if (args?.dispatchJobId) where.dispatchJobId = args.dispatchJobId;
    return this.prisma.dispatchChallan.findMany({
      where,
      include: { customer: true, quote: true },
      orderBy: { createdAt: 'desc' },
      take: 500,
    } as any) as any;
  }

  async findChallanById(id: string) {
    const challan = await this.prisma.dispatchChallan.findUnique({
      where: { id },
      include: { customer: true, quote: true },
    } as any) as any;
    if (!challan) throw new NotFoundException('Challan not found');
    const salesOrder = challan.salesOrderId
      ? await this.prisma.salesOrder.findUnique({ where: { id: challan.salesOrderId } }).catch(() => null)
      : null;
    return { ...challan, lines: await this.withShades(await this.withPiecesPerUnit(challan.lines)), salesOrder, stillToPay: await this.stillToPay(challan.salesOrderId) };
  }

  /** What the slip prints as "still to pay", read now: null when the owner switched it off in Settings. */
  private async stillToPay(salesOrderId: string | null): Promise<number | null> {
    if (!salesOrderId) return null;
    const settings = await this.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' }, select: { showBalanceOnSlip: true } });
    if (settings && !settings.showBalanceOnSlip) return null;
    const money = (await loadOrderMoney(this.prisma, [salesOrderId])).get(salesOrderId);
    // A credit order carries no money here, so the slip says nothing about it.
    return money && !money.tracked ? null : Number(money?.balance || 0);
  }

  /** The shade of each line's batch as it is written now (it may be filled in after the slip was made). */
  private async withShades(rawLines: any) {
    const lines = Array.isArray(rawLines) ? rawLines : [];
    const lotIds = Array.from(new Set(lines.map((line: any) => line?.lotId).filter(Boolean))) as string[];
    if (!lotIds.length) return rawLines;
    const stoneLineIds = Array.from(new Set(lines.filter((line: any) => isAreaStock({ baseUom: line?.unit })).map((line: any) => line.salesOrderLineId).filter(Boolean))) as string[];
    const cuts = new Map((stoneLineIds.length ? await this.prisma.salesOrderLine.findMany({ where: { id: { in: stoneLineIds } }, select: { id: true, metadata: true } }) : []).map((row) => [row.id, cutLines((row.metadata as any)?.snapshot?.cuts)]));
    const lots = new Map((await this.prisma.inventoryLot.findMany({ where: { id: { in: lotIds } }, select: { id: true, shade: true, shadeNotMarked: true } })).map((lot) => [lot.id, lot]));
    return lines.map((given: any) => {
      const line = cuts.get(given?.salesOrderLineId)?.length ? { ...given, cutLines: cuts.get(given.salesOrderLineId) } : given;
      const lot = lots.get(line?.lotId);
      const tile = String(line?.category || '').trim().toLowerCase() === 'tiles';
      return lot && (tile || lot.shade) ? { ...line, shade: cleanShade(lot.shade), shadeText: shadeText(lot) } : line;
    });
  }

  /**
   * Challan lines made before pieces per box was stored on them: a line counted
   * in pieces of a boxed tile gets the product's factor so it reads in boxes.
   * Lines counted in boxes (older tile challans) are left exactly as stored.
   */
  private async withPiecesPerUnit(rawLines: any) {
    const lines = Array.isArray(rawLines) ? rawLines : [];
    const productIds = Array.from(new Set(lines.map((line: any) => line?.productId).filter(Boolean))) as string[];
    if (!productIds.length) return rawLines;
    const products = await this.prisma.product.findMany({ where: { id: { in: productIds } } });
    return this.withBoxReading(lines, new Map((products as any[]).map((product) => [product.id, product])));
  }

  /** Adds piecesPerBox / soldBy (and a missing piecesPerUnit on pieces-counted lines) so a line reads in boxes. Read-only. */
  private withBoxReading(lines: any[], productById: Map<string, any>) {
    return lines.map((line: any) => {
      const product = line?.productId ? productById.get(line.productId) : null;
      if (!product) return line;
      const countedInPieces = String(line.unit || '').toUpperCase() === 'PC';
      return {
        ...line,
        ...(line.piecesPerUnit == null && countedInPieces ? { piecesPerUnit: stockFactor(product) } : {}),
        // Older lines stored in boxes keep reading as stored.
        ...(countedInPieces ? tileBoxReading(product) : {}),
      };
    });
  }

  async getDashboardStats() {
    const [pending, packed, dispatched, delivered] = await Promise.all([
      this.prisma.dispatchJob.count({ where: { status: 'pending' } }),
      this.prisma.dispatchJob.count({ where: { status: 'packed' } }),
      this.prisma.dispatchJob.count({ where: { status: 'dispatched' } }),
      this.prisma.dispatchJob.count({ where: { status: 'delivered' } }),
    ]);

    return { pending, packed, dispatched, delivered };
  }

  private async generateChallanNumber(client: any = this.prisma as any): Promise<string> {
    return nextDocumentNumber(client, 'challan', 'CH', new Date(), {
      existingNumbers: async (prefixForYear) => (await client.dispatchChallan.findMany({
        where: { challanNumber: { startsWith: prefixForYear } },
        select: { challanNumber: true },
      })).map((row) => row.challanNumber),
    });
  }

  private async generateShipmentNumber(client: any = this.prisma as any): Promise<string> {
    return nextDocumentNumber(client, 'shipment', 'SHP', new Date(), {
      existingNumbers: async (prefixForYear) => (await client.shipment.findMany({
        where: { shipmentNumber: { startsWith: prefixForYear } },
        select: { shipmentNumber: true },
      })).map((row: any) => row.shipmentNumber),
    });
  }

  private async createDispatchRecordsForChallanTx(tx: any, challan: any, job: any, salesOrder: any, lines: any[], input: CreateChallanInput) {
    const packageCount = Math.max(1, Math.trunc(Number(input.packages || 1)));
    const shipmentNumber = await this.generateShipmentNumber(tx);
      for (let index = 0; index < packageCount; index += 1) {
        await tx.dispatchPackage.create({
          data: {
            id: ulid(),
            dispatchJobId: job.id,
            challanId: challan.id,
            packageNumber: `${challan.challanNumber}-PKG-${String(index + 1).padStart(2, '0')}`,
            boxCount: 1,
            status: 'packed',
            packedBy: salesOrder.ownerId || job.ownerId,
            packedAt: new Date(),
            remarks: input.remarks || input.notes || '',
            updatedAt: new Date(),
            metadata: { source: 'challan_create' },
          },
        });
      }
      await tx.shipment.create({
        data: {
          id: ulid(),
          shipmentNumber,
          dispatchJobId: job.id,
          challanId: challan.id,
          transporterName: input.transporterName || input.transporter || null,
          vehicleNumber: input.vehicleNumber || input.vehicleNo || null,
          driverName: input.driverName || null,
          contactPhone: input.contactPhone || input.driverPhone || challan.contactPhone || null,
          status: 'ready',
          updatedAt: new Date(),
          metadata: { siteAddress: challan.siteAddress },
        },
      });
      for (const [index, line] of (lines || []).entries()) {
        const productId = String(line.productId || '').trim();
        const dispatchKey = productId || String(line.dispatchKey || line.sourceLineKey || line.tileCode || line.sku || index);
        const quantity = Math.trunc(Number(line.dispatchQty || line.qty || line.quantity || 0));
        const orderLine = await this.resolveOrderLineTx(tx, salesOrder.id, line);
        await tx.dispatchLine.create({
          data: {
            id: ulid(),
            dispatchJobId: job.id,
            challanId: challan.id,
            salesOrderId: salesOrder.id,
            salesOrderLineId: orderLine?.id || null,
            pickLineId: line.pickLineId || null,
            lotId: line.lotId || null,
            locationId: line.locationId || null,
            dispatchKey,
            productId: productId || null,
            sku: String(line.sku || line.tileCode || productId || `LINE-${index + 1}`),
            name: String(line.name || line.description || line.sku || `Line ${index + 1}`),
            orderedQuantity: quantity,
            packedQuantity: quantity,
            status: 'packed',
            updatedAt: new Date(),
            metadata: { snapshot: line, challanNumber: challan.challanNumber },
          },
        });
      }
  }

  private wholeQty(value: any, label: string) {
    const number = Number(value || 0);
    if (!Number.isFinite(number) || number < 0) throw new BadRequestException(`${label} cannot be negative`);
    if (!Number.isInteger(number)) throw new BadRequestException(`${label} must be a whole number (${number} is not). Stock is counted in whole units.`);
    return number;
  }

  /**
   * Real transport details for a challan. A vehicle delivery needs the vehicle
   * number, driver name and driver phone; a customer pickup needs none of them.
   */
  private normalizeTransport(data: ChallanTransportInput, job?: any) {
    const clean = (value: any, max: number) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    const transportMode = String(data.transportMode || 'vehicle').trim().toLowerCase() === 'self_pickup' ? 'self_pickup' : 'vehicle';
    const notes = clean(data.notes ?? data.remarks, 500);
    if (transportMode === 'self_pickup') {
      const phone = clean(data.driverPhone || data.contactPhone || job?.customer?.mobile || '', 24);
      return { transportMode, vehicleNumber: null, driverName: clean(data.driverName, 80) || null, transporterName: null, contactPhone: phone, notes };
    }
    const vehicleNumber = clean(data.vehicleNumber || data.vehicleNo, 20).toUpperCase();
    const driverName = clean(data.driverName, 80);
    const contactPhone = clean(data.driverPhone || data.contactPhone, 24);
    const transporterName = clean(data.transporterName || data.transporter, 80) || null;
    if (!vehicleNumber || vehicleNumber === PLACEHOLDER_TRANSPORT.vehicleNumber) throw new BadRequestException('Enter the vehicle number, or choose customer pickup');
    if (!/^[A-Z0-9][A-Z0-9 -]{3,19}$/.test(vehicleNumber)) throw new BadRequestException('Vehicle number can use letters, numbers, spaces and dashes only (for example GJ 01 AB 1234)');
    // Driver name and phone are optional (client brief, 4 Dec 2026); when given they must be real.
    if (driverName && (driverName.length < 2 || driverName === PLACEHOLDER_TRANSPORT.driverName)) throw new BadRequestException("Enter the driver's full name, or leave it empty");
    const digits = contactPhone.replace(/\D/g, '');
    if (contactPhone && (digits.length < 10 || digits.length > 13 || /^0+$/.test(digits))) throw new BadRequestException("Enter the driver's phone number (10 digits), or leave it empty");
    return { transportMode, vehicleNumber, driverName: driverName || null, transporterName, contactPhone, notes };
  }

  /**
   * Two shades of one item in one order: what goes now beside what already went. Written shades that
   * differ need a reason (or an owner, by the setting); a shade nobody wrote is only noted. A shade
   * the customer already has beside the other one is not asked about again.
   */
  private async checkShadesTx(tx: any, order: any, lines: any[], reasonText: unknown, actorRole: string) {
    const going = (lines || []).filter((line) => line.productId && line.lotId);
    const mixed: Array<{ productId: string; name: string; shades: string[] }> = [];
    const unsure: string[] = [];
    if (!going.length) return { mixed, unsure, reason: null as Reason | null };
    const productIds = Array.from(new Set(going.map((line) => String(line.productId))));
    const [lots, sent] = await Promise.all([
      tx.inventoryLot.findMany({ where: { id: { in: Array.from(new Set(going.map((line) => String(line.lotId)))) } }, select: { id: true, shade: true, shadeNotMarked: true } }),
      tx.dispatchLine.findMany({
        where: { salesOrderId: order.id, productId: { in: productIds }, lotId: { not: null }, status: { notIn: ['cancelled', 'returned'] } },
        select: { productId: true, lot: { select: { shade: true, shadeNotMarked: true } } },
      }),
    ]) as [any[], any[]];
    const lotById = new Map(lots.map((lot) => [lot.id, lot]));
    for (const productId of productIds) {
      const own = going.filter((line) => line.productId === productId);
      const now = own.map((line) => lotById.get(line.lotId) || {});
      const before = sent.filter((row) => row.productId === productId).map((row) => row.lot || {});
      const all = compareShades([...now, ...before]);
      const has = new Set(before.map((lot) => cleanShade(lot.shade)));
      if (all.mixed && now.some((lot) => cleanShade(lot.shade) && !has.has(cleanShade(lot.shade)))) mixed.push({ productId, name: own[0].name, shades: all.shades });
      else if (all.unsure) unsure.push(own[0].name);
    }
    if (!mixed.length) return { mixed, unsure, reason: null };
    const said = mixed.map((row) => `${row.name} (${row.shades.map((shade) => `Shade ${shade}`).join(' and ')})`).join(', ');
    const settings = await tx.appSetting.findFirst({ orderBy: { updatedAt: 'desc' }, select: { mixedShadeOwnerOnly: true } });
    if (settings?.mixedShadeOwnerOnly && !['owner', 'admin'].includes(actorRole)) {
      throw new BadRequestException(`${order.orderNumber}: two shades would go for ${said}. Only an owner can allow it. Send one shade, or ask the owner.`);
    }
    const reason = await readReason(tx, 'mixed_shades', reasonText, { missing: `${order.orderNumber}: two shades would go for ${said}. Send one shade, or choose why both may go.` });
    return { mixed, unsure, reason };
  }

  /** Checks transport details without saving anything (the one-step dispatch slip checks before it picks). */
  validateTransport(data: ChallanTransportInput) {
    return this.normalizeTransport(data);
  }

  /** Transport details can be corrected until the challan leaves. */
  updateChallanTransport(id: string, input: ChallanTransportInput, actorUserId: string) {
    return this.saved((tx) => this.updateTransportTx(tx, id, input, actorUserId));
  }

  async updateTransportTx(tx: any, id: string, input: ChallanTransportInput, actorUserId: string) {
    const challan = await tx.dispatchChallan.findUnique({ where: { id }, include: { customer: true } });
    if (!challan) throw new NotFoundException('Challan not found');
    if (challan.status !== 'pending') throw new BadRequestException(`${challan.challanNumber} has already left; its transport details are final`);
    const transport = this.normalizeTransport(input, { customer: challan.customer });
    const before = { transportMode: challan.transportMode, vehicleNumber: challan.vehicleNumber, driverName: challan.driverName, transporterName: challan.transporterName, contactPhone: challan.contactPhone, remarks: challan.remarks };
    const updated = await tx.dispatchChallan.update({
      where: { id },
      data: {
        transportMode: transport.transportMode, vehicleNumber: transport.vehicleNumber, driverName: transport.driverName,
        transporterName: transport.transporterName, contactPhone: transport.contactPhone, remarks: transport.notes, updatedAt: new Date(),
      },
    });
    await tx.shipment.updateMany({
      where: { challanId: id },
      data: { transporterName: transport.transporterName, vehicleNumber: transport.vehicleNumber, driverName: transport.driverName, contactPhone: transport.contactPhone || null, updatedAt: new Date() },
    });
    await tx.auditEvent.create({ data: {
      id: ulid(), actorUserId, action: 'dispatch_challan.transport', entityType: 'DispatchChallan', entityId: id,
      summary: `Updated transport for ${challan.challanNumber}`, metadata: { before, after: transport },
    } });
    return updated;
  }

  /** Challan lines for special-order tile lines (no Product Master item) that have been received. */
  private async specialOrderChallanLines(db: any, salesOrder: any, requested: any[]) {
    const rows = (requested || []).filter((line: any) => !line.pickLineId && line.salesOrderLineId && Number(line.dispatchQty ?? line.quantity ?? 0) > 0);
    if (!rows.length) return [];
    const orderLines = await db.salesOrderLine.findMany({ where: { id: { in: rows.map((row: any) => String(row.salesOrderLineId)) }, salesOrderId: salesOrder.id } });
    const demands = await db.purchaseDemand.findMany({ where: { sourceOrderId: salesOrder.id, sourceType: 'tile_special_order' }, orderBy: { createdAt: 'asc' } });
    return rows.map((row: any) => {
      const orderLine: any = orderLines.find((line: any) => line.id === String(row.salesOrderLineId));
      if (!orderLine) throw new BadRequestException('A special-order line does not belong to this sales order');
      if (orderLine.productId) throw new BadRequestException(`${orderLine.sku} is a stock item; dispatch it through a pick list`);
      const demand = (demands as any[]).find((item) => String(item.metadata?.salesOrderLineId || '') === orderLine.id)
        || (demands as any[]).find((item) => item.sku === orderLine.sku);
      if (!demand) throw new BadRequestException(`${orderLine.sku} has no special-order purchase yet; it cannot be dispatched`);
      return {
        salesOrderLineId: orderLine.id,
        lineKey: orderLine.lineKey,
        dispatchKey: demand.sourceLineKey,
        productId: null,
        type: 'tile',
        nonStock: true,
        tileCode: demand.sku,
        sku: orderLine.sku,
        name: orderLine.name,
        category: orderLine.category,
        brand: orderLine.brand,
        finish: orderLine.finish,
        unit: String(orderLine.unit || demand.unit || 'BOX').toUpperCase(),
        orderUnit: orderLine.unit,
        piecesPerUnit: 1,
        dispatchQty: this.wholeQty(row.dispatchQty ?? row.quantity, `${orderLine.sku} challan quantity`),
      };
    });
  }

  /**
   * Finds the order line a challan line belongs to. A challan line built from a
   * pick line carries its order-line id; that is the only safe match when the
   * same item sits in two rooms. Older lines without it fall back to quote line,
   * line key, and last to the product only when exactly one line has it.
   */
  private async resolveOrderLineTx(tx: any, salesOrderId: string, line: any) {
    const orderLineId = String(line?.salesOrderLineId || '').trim();
    if (orderLineId) {
      const exact = await tx.salesOrderLine.findUnique({ where: { id: orderLineId } });
      if (exact && exact.salesOrderId === salesOrderId) return exact;
    }
    if (line?.quoteLineId) {
      const byQuoteLine = await tx.salesOrderLine.findMany({ where: { salesOrderId, quoteLineId: String(line.quoteLineId) } });
      if (byQuoteLine.length === 1) return byQuoteLine[0];
    }
    const lineKey = String(line?.lineKey || '').trim();
    if (lineKey) {
      const byKey = await tx.salesOrderLine.findUnique({ where: { salesOrderId_lineKey: { salesOrderId, lineKey } } });
      if (byKey) return byKey;
    }
    const productId = String(line?.productId || '').trim();
    if (productId) {
      const byProduct = await tx.salesOrderLine.findMany({ where: { salesOrderId, productId } });
      if (byProduct.length === 1) return byProduct[0];
      if (byProduct.length > 1) {
        throw new BadRequestException(`${line?.sku || 'An item'} is on more than one line of this order and this challan line does not say which. Cancel the challan and create it again from the pick list.`);
      }
    }
    return null;
  }

  private normalizeLines(lines: any) {
    if (!lines) return null;
    if (typeof lines === 'string') {
      try {
        return JSON.parse(lines);
      } catch {
        return null;
      }
    }
    return Array.isArray(lines) ? lines : null;
  }

  private isTileLine(line: any) {
    return line?.type === 'tile' || line?.nonStock === true || String(line?.category || '').toLowerCase() === 'tiles';
  }

  private async consumeInventoryForChallan(tx: any, challan: any) {
    const lines = Array.isArray(challan.lines) ? challan.lines : [];
    const sentOrderLines = new Set<string>();
    for (const line of lines) {
      const productId = String(line.productId || '').trim();
      const quantity = Number(line.dispatchQty || line.qty || line.quantity || 0);
      if (quantity <= 0) continue;
      if (!productId) {
        await this.consumeSpecialOrderLineTx(tx, challan, line, quantity);
        continue;
      }

      const salesOrder = challan.salesOrderId
        ? await tx.salesOrder.findUnique({ where: { id: challan.salesOrderId } })
        : await tx.salesOrder.findFirst({ where: { quoteId: challan.quoteId } });
      let orderLine: any = null;
      if (salesOrder) {
        // The same item in two rooms is two order lines: match the exact line the pick carried.
        orderLine = await this.resolveOrderLineTx(tx, salesOrder.id, line);
        // One challan line per pick line (one lot): update only its own dispatch line, or a second
        // lot of the same item would overwrite the first lot's quantity.
        await tx.dispatchLine.updateMany({
          where: line.pickLineId
            ? { challanId: challan.id, pickLineId: String(line.pickLineId) }
            : orderLine ? { challanId: challan.id, salesOrderLineId: orderLine.id } : { challanId: challan.id, productId },
          data: { dispatchedQuantity: quantity, status: 'dispatched', updatedAt: new Date() },
        });
        if (orderLine) {
          // The challan counts base units; the order line counts selling units (whole boxes sent).
          const product = await tx.product.findUnique({ where: { id: productId } });
          const factor = stockFactor(product);
          let nextDispatched = Number(orderLine.dispatchedQuantity || 0) + quantity;
          if (factor > 1) {
            // A failed delivery still counts: its goods have left and are either on the way back or go out again.
            const sent = await tx.dispatchLine.aggregate({ where: { salesOrderLineId: orderLine.id, status: { in: ['dispatched', 'delivered', 'failed_delivery'] } }, _sum: { dispatchedQuantity: true } });
            nextDispatched = toSellingQtyFloor(product, sent._sum?.dispatchedQuantity);
          }
          nextDispatched = Math.min(Number(orderLine.orderedQuantity || 0), nextDispatched);
          sentOrderLines.add(orderLine.id);
          await tx.salesOrderLine.update({
            where: { id: orderLine.id },
            data: {
              dispatchedQuantity: nextDispatched,
              status: nextDispatched >= Number(orderLine.orderedQuantity || 0) ? 'dispatched' : 'partial_dispatched',
              updatedAt: new Date(),
            },
          });
        }
      }

      if (line.pickLineId && line.lotId && line.locationId && orderLine) {
        const consumedLots = await consumeExactReservedLotTx(tx, {
          salesOrderLineId: orderLine.id, productId, lotId: String(line.lotId), locationId: String(line.locationId),
          quantity, challanId: challan.id, challanNumber: challan.challanNumber, actorUserId: 'dispatch',
        });
        await tx.dispatchLine.updateMany({
          where: { challanId: challan.id, pickLineId: String(line.pickLineId) },
          data: { metadata: { quoteId: challan.quoteId, lotAllocations: mergeBatches(consumedLots), pickControlled: true }, updatedAt: new Date() },
        });
        // A pick line sent in parts stays open until every packed unit has gone.
        const pickLineRow = await tx.pickLine.findUnique({ where: { id: String(line.pickLineId) } });
        const sentForPickLine = await tx.dispatchLine.aggregate({
          where: { pickLineId: String(line.pickLineId), status: { in: ['dispatched', 'delivered', 'failed_delivery'] } },
          _sum: { dispatchedQuantity: true },
        });
        const fullySent = Number(sentForPickLine._sum?.dispatchedQuantity || 0) >= Number(pickLineRow?.packedQuantity || 0);
        const pickedLine = fullySent
          ? await tx.pickLine.update({ where: { id: String(line.pickLineId) }, data: { status: 'dispatched', updatedAt: new Date() } })
          : pickLineRow;
        const remainingPickLines = await tx.pickLine.count({
          where: { pickListId: pickedLine.pickListId, status: { notIn: ['dispatched', 'cancelled'] } },
        });
        if (!remainingPickLines) {
          await tx.pickList.update({ where: { id: pickedLine.pickListId }, data: { status: 'dispatched', updatedAt: new Date() } });
        }
        continue;
      }

      let remainingToDispatch = quantity;
      const consumedLots: any[] = [];
      while (remainingToDispatch > 0) {
        const reservation = await tx.reservation.findFirst({
          where: { ...(salesOrder ? { salesOrderId: salesOrder.id } : { quoteId: challan.quoteId, salesOrderId: null }), productId, status: 'reserved' },
          orderBy: { createdAt: 'asc' },
        });
        if (!reservation) break;
        const consume = Math.min(remainingToDispatch, Number(reservation.quantity || 0));
        consumedLots.push(...await consumeReservedLotsTx(tx, {
          reservation, quantity: consume, challanId: challan.id, challanNumber: challan.challanNumber,
          actorUserId: 'dispatch',
        }));
        if (consume >= Number(reservation.quantity || 0)) {
          await tx.reservation.update({
            where: { id: reservation.id },
            data: { status: 'dispatched', updatedAt: new Date() },
          });
        } else {
          await tx.reservation.update({
            where: { id: reservation.id },
            data: { quantity: Number(reservation.quantity || 0) - consume, updatedAt: new Date() },
          });
        }
        remainingToDispatch -= consume;
      }
      if (remainingToDispatch > 0) {
        throw new BadRequestException(`${line.name || line.sku || productId} has ${quantity - remainingToDispatch} lot-reserved units, below dispatch quantity ${quantity}`);
      }
      const dispatchLines = await tx.dispatchLine.findMany({ where: { challanId: challan.id, productId } });
      for (const dispatchLine of dispatchLines) {
        await tx.dispatchLine.update({
          where: { id: dispatchLine.id },
          data: { metadata: { ...(dispatchLine.metadata || {}), quoteId: challan.quoteId, lotAllocations: mergeBatches(consumedLots) }, updatedAt: new Date() },
        });
      }
    }
    if (challan.quoteId) await syncSalesOrderLinesForQuoteTx(tx, challan.quoteId);
    // A direct order has no quote to sync: its lines' reserved / waiting counts are read again
    // from the reservations, so goods sent no longer show as held for it.
    else for (const orderLineId of sentOrderLines) await refreshOrderLineStockTx(tx, orderLineId);
  }

  private async consumeSpecialOrderLineTx(tx: any, challan: any, line: any, quantity: number) {
    const salesOrder = challan.salesOrderId
      ? await tx.salesOrder.findUnique({ where: { id: challan.salesOrderId } })
      : await tx.salesOrder.findFirst({ where: { quoteId: challan.quoteId } });
    if (!salesOrder) return;
    const dispatchKey = String(line.dispatchKey || line.sourceLineKey || line.tileCode || line.sku || '').trim();
    const exactLine = line.salesOrderLineId
      ? await tx.salesOrderLine.findUnique({ where: { id: String(line.salesOrderLineId) } })
      : null;
    const orderLine = (exactLine && exactLine.salesOrderId === salesOrder.id ? exactLine : null) || await tx.salesOrderLine.findFirst({
      where: {
        salesOrderId: salesOrder.id,
        OR: [
          dispatchKey ? { lineKey: dispatchKey } : undefined,
          line.sku || line.tileCode ? { sku: String(line.sku || line.tileCode) } : undefined,
        ].filter(Boolean),
      },
      orderBy: { lineNo: 'asc' },
    });
    if (!orderLine) return;

    const nextDispatched = Math.min(Number(orderLine.orderedQuantity || 0), Number(orderLine.dispatchedQuantity || 0) + quantity);
    const nextAllocated = Math.max(0, Number(orderLine.allocatedQuantity || 0) - quantity);
    await tx.salesOrderLine.update({
      where: { id: orderLine.id },
      data: {
        dispatchedQuantity: nextDispatched,
        allocatedQuantity: nextAllocated,
        status: nextDispatched >= Number(orderLine.orderedQuantity || 0) ? 'dispatched' : 'partial_dispatched',
        updatedAt: new Date(),
      },
    });
    await tx.dispatchLine.updateMany({
      where: { challanId: challan.id, OR: [{ salesOrderLineId: orderLine.id }, { dispatchKey: dispatchKey || orderLine.lineKey }] },
      data: { dispatchedQuantity: quantity, status: 'dispatched', updatedAt: new Date() },
    });
    await tx.stockLedgerEntry.create({
      data: {
        id: ulid(),
        productId: null,
        locationId: null,
        type: 'special_order_dispatch',
        quantity,
        direction: 'out',
        referenceType: 'DispatchChallan',
        referenceId: challan.id,
        sourceDocumentNo: challan.challanNumber,
        reason: `Special-order dispatch on ${challan.challanNumber}`,
        createdBy: 'dispatch',
        metadata: { quoteId: challan.quoteId, salesOrderId: salesOrder.id, lineKey: orderLine.lineKey, sku: orderLine.sku },
      },
    });
  }

  private async markChallanDeliveredTx(tx: any, challan: any, actorUserId: string) {
    const shipment = await tx.shipment.findFirst({ where: { challanId: challan.id } });
    await tx.shipment.updateMany({
      where: { challanId: challan.id },
      data: { status: 'delivered', deliveredAt: new Date(), updatedAt: new Date() },
    });
    const existingProof = await tx.deliveryProof.findFirst({ where: { challanId: challan.id } });
    if (!existingProof) {
      await tx.deliveryProof.create({
        data: {
          id: ulid(),
          shipmentId: shipment?.id || null,
          challanId: challan.id,
          receivedByName: (challan.proof as any)?.receivedByName,
          receivedByPhone: (challan.proof as any)?.receivedByPhone || null,
          proofType: (challan.proof as any)?.proofType || 'manual',
          proofUrl: (challan.proof as any)?.proofUrl || null,
          latitude: (challan.proof as any)?.latitude ?? null,
          longitude: (challan.proof as any)?.longitude ?? null,
          createdBy: actorUserId,
          metadata: challan.proof || {},
        },
      });
    }
    const lines = await tx.dispatchLine.findMany({ where: { challanId: challan.id } });
    for (const line of lines) {
      // Not taken at the door (confirmPartDelivery): back in the godown, never delivered.
      if (['cancelled', 'returned'].includes(line.status)) continue;
      const delivered = Number(line.packedQuantity || line.dispatchedQuantity || line.orderedQuantity || 0);
      await tx.dispatchLine.update({
        where: { id: line.id },
        data: { deliveredQuantity: delivered, status: 'delivered', updatedAt: new Date() },
      });
      if (line.salesOrderLineId) {
        const orderLine = await tx.salesOrderLine.findUnique({ where: { id: line.salesOrderLineId } });
        if (orderLine) {
          // Dispatch lines count base units; the order line counts whole selling units delivered.
          const product = line.productId ? await tx.product.findUnique({ where: { id: line.productId } }) : null;
          const factor = stockFactor(product);
          let deliveredSelling = Number(orderLine.deliveredQuantity || 0) + delivered;
          if (factor > 1) {
            const done = await tx.dispatchLine.aggregate({ where: { salesOrderLineId: line.salesOrderLineId, status: 'delivered' }, _sum: { deliveredQuantity: true } });
            deliveredSelling = toSellingQtyFloor(product, done._sum?.deliveredQuantity);
          }
          const nextDelivered = Math.min(Number(orderLine.orderedQuantity || 0), deliveredSelling);
          await tx.salesOrderLine.update({
            where: { id: line.salesOrderLineId },
            data: {
              deliveredQuantity: nextDelivered,
              // Part delivered with some still to send stays in "left to dispatch" (partial_dispatched);
              // everything sent and part of it delivered is partial_delivered.
              status: nextDelivered >= Number(orderLine.orderedQuantity || 0)
                ? 'delivered'
                : Number(orderLine.dispatchedQuantity || 0) < Number(orderLine.orderedQuantity || 0) ? 'partial_dispatched' : 'partial_delivered',
              updatedAt: new Date(),
            },
          });
        }
      }
    }
  }

  private async assertDispatchableLines(db: any, lines: any[], job: any, options?: { excludeChallanId?: string }) {
    const quoteId = job.quoteId;
    const quote = quoteId ? await db.quote.findUnique({ where: { id: quoteId } }) : null;
    const salesOrder = job.salesOrderId
      ? await db.salesOrder.findUnique({ where: { id: job.salesOrderId } })
      : await db.salesOrder.findFirst({ where: { quoteId } });
    if (!salesOrder) throw new BadRequestException('Dispatch requires a linked Sales Order. Convert the quote first.');
    if (quoteId && !quote) throw new BadRequestException('Dispatch quote not found');
    const quoteLines = this.normalizeLines(salesOrder.lines) || [];
    const quoteQtyByProduct = new Map<string, number>();
    const tileQtyByKey = new Map<string, number>();
    // Challans, reservations and stock count base units, so the ordered boxes are counted as pieces here.
    const orderFactors = await this.unitFactors(quoteLines.map((line: any) => line.productId), db);
    for (const line of quoteLines) {
      const productId = String(line.productId || '').trim();
      if (productId) {
        // Whole base units: 64.1 sq ft x 100 is 6409.999... to a computer.
        quoteQtyByProduct.set(productId, (quoteQtyByProduct.get(productId) || 0) + Math.round(Number(line.qty || line.quantity || 0) * (orderFactors.get(productId) || 1)));
      }
    }
    quoteLines.forEach((line: any, index: number) => {
      if (String(line.productId || '').trim() || !this.isTileLine(line)) return;
      const key = this.tileDemandKey(salesOrder.id, line, index);
      tileQtyByKey.set(key, Number(line.qty || line.quantity || 0));
    });
    const demands = await db.purchaseDemand.findMany({
      where: { sourceOrderId: salesOrder.id, sourceType: 'tile_special_order' },
      orderBy: { createdAt: 'desc' },
    });
    const demandByKey = new Map((demands as any[]).map((demand) => [demand.sourceLineKey, demand]));
    const demandBySku = new Map((demands as any[]).map((demand) => [demand.sku, demand]));

    const normalizedRequested = (Array.isArray(lines) ? lines : []).map((line, index) => {
      if (String(line.productId || '').trim() || !this.isTileLine(line)) return line;
      const dispatchKey = line.dispatchKey || this.tileDemandKey(salesOrder.id, line, index);
      return { ...line, dispatchKey };
    });
    const requestedTileKeys = normalizedRequested
      .filter((line) => !String(line.productId || '').trim() && this.isTileLine(line))
      .map((line) => String(line.dispatchKey || ''));
    for (const key of requestedTileKeys) {
      if (!tileQtyByKey.has(key)) {
        const demand = demandByKey.get(key) as any;
        if (demand) tileQtyByKey.set(key, Number(demand.quantity || 0));
      }
    }

    const [challans, reservations] = await Promise.all([
      db.dispatchChallan.findMany({
        where: {
          ...(salesOrder ? { salesOrderId: salesOrder.id } : { quoteId }),
          status: { in: ['pending', 'dispatched', 'delivered'] },
          ...(options?.excludeChallanId ? { id: { not: options.excludeChallanId } } : {}),
        },
      } as any),
      db.reservation.findMany({ where: salesOrder ? { salesOrderId: salesOrder.id, status: 'reserved' } : { quoteId, salesOrderId: null, status: 'reserved' } }),
    ]);
    const committedByProduct = this.groupChallanQty(challans as any[], 'quote');
    const reservedByProduct = new Map<string, number>();
    for (const reservation of reservations as any[]) {
      reservedByProduct.set(reservation.productId, (reservedByProduct.get(reservation.productId) || 0) + Number(reservation.quantity || 0));
    }

    for (const line of normalizedRequested) {
      const quantity = Number(line.dispatchQty || line.qty || line.quantity || 0);
      if (quantity <= 0) continue;
      const productId = String(line.productId || '').trim();
      if (!productId) {
        // Received and not sent yet, as the order line itself counts it (what came back broken is out of it).
        const own = line.salesOrderLineId ? await db.salesOrderLine.findUnique({ where: { id: String(line.salesOrderLineId) } }) : null;
        if (own && own.salesOrderId === salesOrder.id && !own.productId) {
          const waiting = await db.dispatchLine.aggregate({ where: { salesOrderLineId: own.id, status: 'packed', ...(options?.excludeChallanId ? { challanId: { not: options.excludeChallanId } } : {}) }, _sum: { packedQuantity: true } });
          const ready = Math.max(0, Number(own.allocatedQuantity || 0) - Number(waiting._sum?.packedQuantity || 0));
          if (quantity > ready) throw new BadRequestException(`${own.name}: only ${ready} of ${quantity} is ready to send.`);
          continue;
        }
        const dispatchKey = String(line.dispatchKey || '');
        const demand = (dispatchKey ? demandByKey.get(dispatchKey) : null) as any || (demandBySku.get(line.tileCode || line.sku) as any);
        const ordered = Number(tileQtyByKey.get(dispatchKey) || demand?.quantity || 0);
        const alreadyCommitted = Number(committedByProduct.get(dispatchKey) || 0);
        const remainingOrderQty = Math.max(0, ordered - alreadyCommitted);
        const receivedQty = Number(demand?.receivedQuantity || 0);
        const dispatchable = Math.min(remainingOrderQty, Math.max(0, receivedQty - alreadyCommitted));
        if (!demand || dispatchable <= 0 || quantity > dispatchable) {
          throw new BadRequestException(`${line.name || line.sku || 'Tile line'} is not ready to dispatch. Requested ${quantity}, ready ${dispatchable}, pending inward ${Math.max(0, remainingOrderQty - dispatchable)}`);
        }
        continue;
      }
      const ordered = Number(quoteQtyByProduct.get(productId) || 0);
      const alreadyCommitted = Number(committedByProduct.get(productId) || 0);
      const remainingOrderQty = Math.max(0, ordered - alreadyCommitted);
      const reservedQty = Number(reservedByProduct.get(productId) || 0);
      const dispatchable = Math.min(remainingOrderQty, reservedQty);
      if (quantity > dispatchable) {
        throw new BadRequestException(`${line.name || line.sku || 'Line item'} is not ready to dispatch. Requested ${quantity}, ready ${dispatchable}, pending inward ${Math.max(0, remainingOrderQty - dispatchable)}`);
      }
    }
  }

  /**
   * A tile sold by the box leaves in full boxes only, counted per ORDER LINE:
   * one order line's reservation can sit on several lots that do not split on
   * box boundaries (58 pc + 284 pc at 9 a box), so a single lot row may hold any
   * piece count. Each order line touched by the save must add up, across its
   * rows, to whole boxes, or to everything the system holds or offers for that
   * line on those rows (reserved, picked or packed), so a part box the
   * reservation itself holds can still leave as the final remainder.
   * Same rule as the pick/pack screens (refusesPartBox in packages/pricing-contract).
   */
  private assertFullBoxesPerOrderLine(rows: Array<{ salesOrderLineId: string; product: any; quantity: number; systemQuantity: number; touched?: boolean }>) {
    const lines = new Map<string, { product: any; quantity: number; systemQuantity: number; touched: boolean }>();
    for (const row of rows) {
      const key = String(row.salesOrderLineId || '');
      const line = lines.get(key) || { product: row.product, quantity: 0, systemQuantity: 0, touched: false };
      line.quantity += Math.max(0, Number(row.quantity || 0));
      line.systemQuantity += Math.max(0, Number(row.systemQuantity || 0));
      line.touched = line.touched || row.touched !== false;
      if (!line.product && row.product) line.product = row.product;
      lines.set(key, line);
    }
    for (const line of lines.values()) {
      if (!line.touched || !refusesPartBox(line.quantity, line.systemQuantity, line.product)) continue;
      throw new BadRequestException(`This tile is sold in full boxes of ${stockFactor(line.product)} pieces`);
    }
  }

  /** Base units per selling unit for each product (pieces per box for boxed tiles, else 1). */
  private async unitFactors(ids: any[], db: any = this.prisma) {
    const productIds = Array.from(new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean)));
    if (!productIds.length) return new Map<string, number>();
    const products = await db.product.findMany({ where: { id: { in: productIds } } });
    return new Map<string, number>(products.map((product: any) => [product.id, stockFactor(product)]));
  }

  // Reserved stock not yet on an open pick list, per order and location (base units), most first.
  // Same counting as createPickList, so the screen can default to a location that will work.
  private async unpickedReservedByLocation(db: any, salesOrderIds: string[]) {
    const result = new Map<string, Array<{ locationId: string; code: string; name: string; quantity: number }>>();
    const ids = Array.from(new Set(salesOrderIds.filter(Boolean)));
    if (!ids.length) return result;
    const allocations = await db.lotReservation.findMany({
      where: { salesOrderLine: { salesOrderId: { in: ids } }, status: 'reserved', quantity: { gt: 0 } },
      select: { salesOrderLineId: true, lotId: true, locationId: true, quantity: true, salesOrderLine: { select: { salesOrderId: true } }, location: { select: { code: true, name: true } } },
    });
    if (!allocations.length) return result;
    const openPicks = await db.pickLine.findMany({
      where: {
        salesOrderLine: { salesOrderId: { in: ids } },
        status: { notIn: ['dispatched', 'cancelled', 'returned'] },
        pickList: { status: { in: ['ready', 'picking', 'picked', 'partial_packed', 'packed', 'completed', 'challan_created'] } },
      },
      select: { salesOrderLineId: true, lotId: true, locationId: true, requestedQuantity: true },
    });
    const openByIdentity = new Map<string, number>();
    for (const line of openPicks) {
      const key = `${line.salesOrderLineId}:${line.lotId}:${line.locationId}`;
      openByIdentity.set(key, (openByIdentity.get(key) || 0) + Number(line.requestedQuantity || 0));
    }
    const byOrderLocation = new Map<string, { orderId: string; locationId: string; code: string; name: string; quantity: number }>();
    for (const allocation of allocations) {
      const key = `${allocation.salesOrderLineId}:${allocation.lotId}:${allocation.locationId}`;
      const used = Math.min(Number(allocation.quantity || 0), Number(openByIdentity.get(key) || 0));
      openByIdentity.set(key, Math.max(0, Number(openByIdentity.get(key) || 0) - used));
      const free = Math.max(0, Number(allocation.quantity || 0) - used);
      if (free <= 0) continue;
      const orderId = allocation.salesOrderLine.salesOrderId;
      const groupKey = `${orderId}:${allocation.locationId}`;
      const row = byOrderLocation.get(groupKey) || { orderId, locationId: allocation.locationId, code: allocation.location?.code || '', name: allocation.location?.name || '', quantity: 0 };
      row.quantity += free;
      byOrderLocation.set(groupKey, row);
    }
    for (const { orderId, ...row } of byOrderLocation.values()) {
      result.set(orderId, [...(result.get(orderId) || []), row]);
    }
    for (const rows of result.values()) rows.sort((a, b) => b.quantity - a.quantity);
    return result;
  }

  private groupByOrderProduct(reservations: any[]) {
    const grouped = new Map<string, any[]>();
    for (const reservation of reservations) {
      const key = `${reservation.salesOrderId || `legacy:${reservation.quoteId}`}:${reservation.productId}`;
      grouped.set(key, [...(grouped.get(key) || []), reservation]);
    }
    return grouped;
  }

  private groupChallanQty(challans: any[], scope: 'job' | 'quote' = 'job') {
    const grouped = new Map<string, number>();
    for (const challan of challans || []) {
      const lines = this.normalizeLines(challan.lines) || [];
      lines.forEach((line: any, index: number) => {
        const productId = String(line.productId || '').trim();
        const keyBase = productId || this.lineDispatchKey(line, index);
        if (!keyBase) return;
        const prefix = scope === 'quote' ? '' : `${challan.dispatchJobId}:`;
        const key = `${prefix}${keyBase}`;
        // What came back at the door is owed again, so it is not committed any more.
        const cameBack = Number(line.cameBackGood || 0) + Number(line.cameBackDamaged || 0);
        grouped.set(key, (grouped.get(key) || 0) + Number(line.dispatchQty || line.qty || line.quantity || 0) - cameBack);
      });
    }
    return grouped;
  }

  /** Job and order status from the order lines; the one rule lives in common/order-fulfilment-status.ts. */
  private async refreshJobStatusTx(tx: any, dispatchJobId: string) {
    await refreshDispatchJobStatusTx(tx, dispatchJobId);
  }

  private lineDispatchKey(line: any, fallback?: string | number) {
    const productId = String(line?.productId || '').trim();
    if (productId) return productId;
    return String(line?.dispatchKey || line?.sourceLineKey || line?.tileCode || line?.sku || line?.name || fallback || '').trim();
  }

  private tileDemandKey(orderId: string, line: any, index: number) {
    return `tile:${orderId}:${String(line.tileCode || line.sku || index).trim()}:${index}`;
  }

}
