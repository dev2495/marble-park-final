import { readCommissionChoice, refreshCommissionTx, saveCommissionTx } from '../common/commission';
import { noteBookingTx } from '../common/stock-bookings';
import { readQty } from '../common/stone-view';
import { chemicalUnit } from '../common/chemical-unit';
import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { linesWithPhotosOfToday } from '../common/line-photos';
import { PrismaService } from '../prisma/prisma.service';
import { inventoryTruthByProduct, zeroInventoryTruth } from '../common/inventory-truth';
import { NotificationsService } from '../notifications/notifications.service';
import { highestNumber, nextDocumentNumber } from '../common/sequence';
import { applyStockPostingTx, syncSalesOrderLinesForQuoteTx } from '../common/stock-posting';
import { fillBackordersForProductsTx, sellingText } from '../common/backorder-fill';
import { customerCounts } from '../common/customer-has';
import { cancelSlipsTx } from '../dispatch/cancel-slips';
import { refuseWalkIn } from '../common/counter-orders';
import { isFraction, sellingQuantityOf, storedQuantity, wholeQuantity } from '../common/whole-quantity';
import { releaseReservedLotsTx, reservableLotQuantityTx, reserveAvailableLotsTx } from '../common/lot-allocation';
import { isRetryableTransactionError } from '../common/serializable-retry';
import { isAreaStock, sameUnitTotal, stockFactor, tidyQuantity, tileBoxReading, toBaseQty, toSellingQtyFloor } from '../common/stock-units';
import { commercialTotalsFromLines, priceQuoteLines, RETAIL_LADDER_VERSION } from '../common/pricing';
import { ProductsService } from '../products/products.service';
import { ulid } from 'ulid';
import { randomBytes } from 'crypto';
import { StoredImageService } from '../assets/stored-image.service';
import { refundedFrom } from '../receivables/receivables.service';
import { tileCoveragePerPack, tilePricingChoice } from '../common/tile-pricing-unit';
import { quoteLineKey as sharedQuoteLineKey } from '@marble-park/pricing-contract/quote-line-key';
import { Prisma } from '@prisma/client';
import { billToName, resolveBillToTx, sameBillTo } from '../billing-parties/bill-to';
import { assertOneOffOrderStockTx } from '../common/one-off';
import { readOptionalReason, readReason, saveReasonUse } from '../reasons/reasons';
import { cancelOrderItemsOnPoTx, openPurchaseOrdersOfOrder } from '../common/incoming-cover';
import { ACTIVE_DEMAND_STATUSES, demandNotOnPoQuantity, demandOnPurchaseOrder, settleDemandOfCancelledOrderTx } from '../common/demand-status';
import { addToUnits, loadWaitingSupply, unitLabel, unitsText, waitingDetail, type UnitQuantity } from '../fulfilment/order-readings';
import { takeStockForNewOrderTx } from '../fulfilment/order-changes.service';
import { loadOrderMoney, openBalanceOf } from '../receivables/order-money';
import { CustomerAdvancesService } from '../receivables/customer-advances.service';
import { PaymentRequestsService } from '../receivables/payment-requests.service';
import { paymentDate, paymentReference } from '../receivables/payment-date';
import { addMoney, parseCharges } from '../common/charges';
import { assertCustomerCreditAvailableTx, customerCreditPositionTx } from '../receivables/credit-position';
import { indiaDateWhere } from '../common/india-time';
import { CUSTOMER_MOBILE_KEY_SQL, mobileKey } from '../common/phone';
import { readCuts } from '@marble-park/pricing-contract/stone-cuts';
import { cleanRemark, remarkOf, remarkProblem } from '@marble-park/pricing-contract/line-remark';

export interface CreateQuoteInput {
  quoteType?: string;
  leadId: string;
  customerId: string;
  ownerId: string;
  title: string;
  projectName?: string;
  validUntil?: Date;
  notes?: string;
  lines?: any[];
  discountPercent?: number;
  displayMode?: string;
  quoteMeta?: any;
  intentId?: string | null;
  supersedesQuoteId?: string | null;
  architectId?: string | null;
  saveAsDraft?: boolean;
  /** Bill-to as JSON (or object); null/empty = the customer. Left out on a revision: copied from the quote it revises. */
  billTo?: unknown;
  /** Freight, loading and unloading as JSON [{ kind, label, amount }]. Left out on a revision: copied from the quote it revises. */
  charges?: unknown;
  /** Internal only (not in GraphQL): runs inside the quote's own transaction. */
  afterCreateTx?: (tx: any, quote: any) => Promise<void>;
}

export interface UpdateQuoteInput {
  quoteType?: string;
  title?: string;
  projectName?: string;
  validUntil?: Date;
  notes?: string;
  lines?: any[];
  discountPercent?: number;
  displayMode?: string;
  quoteMeta?: any;
  coverImage?: string;
  architectId?: string | null;
  saveAsDraft?: boolean;
  /** Bill-to as JSON (or object); null/empty = the customer. Left out = unchanged. */
  billTo?: unknown;
  /** Freight, loading and unloading as JSON [{ kind, label, amount }]. Left out = unchanged. */
  charges?: unknown;
}

export interface UpdateQuotePresentationInput {
  displayMode?: string;
  quoteMeta?: any;
  coverImage?: string;
  linePresentation?: any[] | string;
}

export interface CreateDirectSalesOrderInput {
  customerId: string;
  ownerId: string;
  paymentMode: string;
  advanceAmount?: number;
  paymentTerms?: string;
  promisedDate?: Date;
  notes?: string;
  lines: any[] | string;
  idempotencyKey?: string;
  /** How the advance was paid (cash when left out), its reference and the day it came. */
  advancePaymentMode?: string;
  advanceReference?: string;
  advanceReceivedAt?: string;
  /** How much of the money the customer already left with the shop to count for this order. */
  useAdvance?: number;
  /** Freight, loading and unloading as JSON [{ kind, label, amount }]. */
  charges?: unknown;
  /** Bill-to as JSON (or object); null/empty = the customer. */
  billTo?: unknown;
  /** Part challans are refused unless an owner overrides. */
  deliverComplete?: boolean;
  /** JSON [{ fromSalesOrderLineId, productId, quantity }]: held stock to move from other orders to this one (permission reservations.move). */
  takeFrom?: string;
  takeFromReason?: string;
  /** The architect who brought the order, and whether they earn commission on it (needed with an architect). */
  architectId?: string | null;
  commissionApplicable?: boolean | null;
  commissionPercent?: number | null;
}

export interface CreateSalesOrderInput {
  /** Needed when the quote has an architect. */
  commissionApplicable?: boolean | null;
  commissionPercent?: number | null;
  quoteId: string;
  paymentMode: string;
  advanceAmount?: number;
  notes?: string;
  lines?: any[] | string;
  idempotencyKey?: string;
  promisedDate?: Date;
  paymentTerms?: string;
  /** How the advance was paid (cash when left out), its reference and the day it came. */
  advancePaymentMode?: string;
  advanceReference?: string;
  advanceReceivedAt?: string;
  /** How much of the money the customer already left with the shop to count for this order. */
  useAdvance?: number;
  /** Bill-to as JSON; left out = the quote's bill-to. */
  billTo?: unknown;
  /** Part challans are refused unless an owner overrides. */
  deliverComplete?: boolean;
  /** JSON [{ fromSalesOrderLineId, productId, quantity }]: held stock to move from other orders to this one (permission reservations.move). */
  takeFrom?: string;
  takeFromReason?: string;
}

// Quote names read "<Customer first name>-<serial>" and each saved revision of
// the same quote appends a letter: Rakesh-0412, Rakesh-0412a, Rakesh-0412b ...
// The serial restarts every year, so from 2027 the two-digit year sits in the
// name (Rakesh-27-0001) and a name can never repeat. 2026 names keep their form.
const FIRST_YEAR_WITH_YEAR_IN_NAME = 2027;
export function quoteNameFor(customerName: unknown, year: number, serial: string) {
  const first = customerFirstName(customerName);
  return year >= FIRST_YEAR_WITH_YEAR_IN_NAME ? `${first}-${String(year % 100).padStart(2, '0')}-${serial}` : `${first}-${serial}`;
}
/** The serial a quote name used in `year`, in any format it was ever written, or null. */
export function quoteSerialForYear(quoteNumber: unknown, year: number): number | null {
  const value = String(quoteNumber || '').trim();
  const legacy = value.match(/^QT\/(\d{4})\/(\d+)[a-z]*$/);
  if (legacy) return Number(legacy[1]) === year ? Number(legacy[2]) : null;
  const named = value.match(/^[A-Za-z0-9]+-(?:(\d{2})-)?(\d{4,})[a-z]*$/);
  if (!named) return null;
  const nameYear = named[1] === undefined ? (FIRST_YEAR_WITH_YEAR_IN_NAME - 1) : 2000 + Number(named[1]);
  return nameYear === year ? Number(named[2]) : null;
}

/** The highest serial of a year, by the same rules as quoteSerialForYear, worked out by the database. */
export async function highestQuoteSerial(db: any, year: number): Promise<number> {
  const forms = [`^QT/${year}/([0-9]+)[a-z]*$`];
  if (year >= 2000 && year < 2100) forms.push(`^[A-Za-z0-9]+-${String(year % 100).padStart(2, '0')}-([0-9]{4,})[a-z]*$`);
  if (year === FIRST_YEAR_WITH_YEAR_IN_NAME - 1) forms.push('^[A-Za-z0-9]+-([0-9]{4,})[a-z]*$');
  const found = forms.map((_, index) => `SUBSTRING(BTRIM("quoteNumber") COLLATE "C" FROM $${index + 1}::text)`).join(', ');
  const rows = await db.$queryRawUnsafe(`SELECT MAX(COALESCE(${found})::numeric)::text AS serial FROM "Quote"`, ...forms);
  return Number(rows[0]?.serial || 0);
}
const NAME_HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'shri', 'smt', 'sri', 'ms/', 'm/s', 'prof', 'er', 'ar']);
export function customerFirstName(name: unknown) {
  const words = String(name || '').split(/[\s,]+/).map((word) => word.replace(/[^A-Za-z0-9]/g, '')).filter(Boolean);
  const first = words.find((word) => !NAME_HONORIFICS.has(word.toLowerCase())) || words[0] || 'Quote';
  return (first.charAt(0).toUpperCase() + first.slice(1).toLowerCase()).slice(0, 20);
}
export function revisionLetter(versionNumber: number) {
  let n = Math.max(0, Math.trunc(Number(versionNumber || 1)) - 1);
  let letters = '';
  while (n > 0) {
    n -= 1;
    letters = String.fromCharCode(97 + (n % 26)) + letters;
    n = Math.floor(n / 26);
  }
  return letters;
}
// Values the server owns inside quoteMeta. Client saves never overwrite them.
const SERVER_META_KEYS = ['preparedById', 'preparedByName', 'preparedAt', 'confirmedById', 'confirmedByName', 'confirmedAt', 'confirmedTerms', 'baseQuoteNumber', 'revisedById', 'revisedByName', 'revisedAt', 'ownerHistory', 'priceFill'];
// Fields that decide price or quantity. A change to any of them on a confirmed
// quote is a new revision; presentation edits (images, room labels) are not.
const COMMERCIAL_LINE_KEYS = ['productId', 'mrpInclusive', 'area', 'qty', 'quantity', 'requestedArea', 'requestedPieces', 'nrpMode', 'nrpInput', 'specialMode', 'specialInput', 'taxRate', 'cuts', 'remark'];

const QUOTE_STATUSES = ['incomplete_pricing', 'draft', 'pending_approval', 'approved', 'sent', 'customer_followup', 'partially_ordered', 'confirmed', 'won', 'closed', 'lost', 'expired', 'superseded', 'cancelled'];
/** GST % of a line. An empty box means the standard 18%, never 0%; a typed 0 stays 0. */
function lineGstRate(line: any): number {
  const raw = line?.taxRate;
  if (raw === undefined || raw === null || String(raw).trim() === '') return 18;
  const rate = Number(raw);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new BadRequestException(`${line?.sku || line?.name || 'A line'} has a GST rate that is not a number from 0 to 100.`);
  return rate;
}
/** How the advance was paid, as the screen sent it; cash when not given. Same list the receipt desk accepts. */
const ADVANCE_RECEIPT_MODES = ['cash', 'upi', 'neft', 'rtgs', 'card', 'cheque', 'bank_transfer', 'other'];
function advanceReceiptMode(value: unknown): string {
  const mode = String(value || '').trim().toLowerCase();
  return ADVANCE_RECEIPT_MODES.includes(mode) ? mode : 'cash';
}
/** The advance as typed on a new order, checked with the same date and reference rules as every other payment. */
function readAdvance(input: { advancePaymentMode?: string; advanceReference?: string; advanceReceivedAt?: string }, amount: number) {
  const mode = advanceReceiptMode(input.advancePaymentMode);
  if (!(amount > 0)) return { paymentMode: mode, reference: '', receivedAt: null, backdated: null };
  return { paymentMode: mode, reference: paymentReference(mode, input.advanceReference), ...paymentDate(input.advanceReceivedAt, mode) };
}
/** The customer's own advance to count for a new order. Together with money taken now it never exceeds the order. */
function readUseAdvance(input: { useAdvance?: number }, advanceNow: number, orderTotal: number) {
  const amount = Math.round(Number(input.useAdvance || 0) * 100) / 100;
  if (!Number.isFinite(amount) || amount < 0) throw new BadRequestException('Enter how much of the advance to use.');
  if (Math.round((amount + advanceNow) * 100) > Math.round(orderTotal * 100)) throw new BadRequestException(`The advance used and the money taken now come to more than the order (₹${orderTotal.toLocaleString('en-IN')}). Lower one of them.`);
  return amount;
}
/** Statuses after which a quote is no longer an open offer. */
const CLOSED_QUOTE_STATUSES = ['cancelled', 'superseded', 'closed', 'lost', 'expired', 'won'];
/** Open offers that pass their valid-until date become expired (quotes with an order never expire). */
const EXPIRABLE_QUOTE_STATUSES = ['incomplete_pricing', 'draft', 'pending_approval', 'approved', 'sent', 'customer_followup'];

// Eager-include retained ONLY for endpoints that legitimately need the embedded
// objects in a single round-trip (e.g. internal services that don't go through
// the GraphQL resolver layer where DataLoaders kick in). Resolver-driven reads
// should rely on per-field DataLoader resolution and pass `quoteInclude: false`
// (or use `findRaw`) so we don't double-fetch.
/**
 * Order book tabs by the order's own status (the pill on each row). One tab per status, plus
 * "left to dispatch" for everything still to go out. An order sits in exactly one status tab.
 */
const ORDER_TAB_STATUSES: Record<string, string[]> = {
  ready_to_pick: ['ready_to_pick'],
  partial_ready: ['partial_ready'],
  pending_inward: ['pending_inward'],
  partial_dispatch: ['partial_dispatch'],
  left_to_dispatch: ['ready_to_pick', 'partial_ready', 'pending_inward', 'partial_dispatch', 'open', 'confirmed'],
  dispatched: ['dispatched'],
  delivered: ['delivered', 'closed'],
  cancelled: ['cancelled'],
};

/**
 * SQL for deriveControlTowerStatus: the same rule, over the summed quantities of the order's lines.
 * Keep the two identical (an integration test checks every tab against the pill).
 */
const ORDER_STATUS_SQL = `
  SELECT so."id",
    CASE
      WHEN so."status" = 'cancelled' THEN 'cancelled'
      WHEN COALESCE(m."ordered", 0) <= 0 THEN COALESCE(NULLIF(so."status", ''), 'open')
      WHEN m."delivered" >= m."ordered" THEN 'delivered'
      WHEN m."dispatched" >= m."ordered" THEN 'dispatched'
      WHEN m."dispatched" > 0 THEN 'partial_dispatch'
      WHEN m."ready" > 0 AND m."backordered" > 0 THEN 'partial_ready'
      WHEN m."backordered" > 0 THEN 'pending_inward'
      WHEN m."ready" > 0 THEN 'ready_to_pick'
      ELSE COALESCE(NULLIF(so."status", ''), 'open')
    END AS "status"
  FROM "SalesOrder" so
  LEFT JOIN (
    SELECT "salesOrderId",
      SUM(COALESCE("orderedQuantity", 0)) AS "ordered",
      SUM(COALESCE("reservedQuantity", 0)) + SUM(COALESCE("allocatedQuantity", 0)) AS "ready",
      SUM(COALESCE("backorderedQuantity", 0)) AS "backordered",
      SUM(COALESCE("dispatchedQuantity", 0)) AS "dispatched",
      SUM(COALESCE("deliveredQuantity", 0)) AS "delivered"
    FROM "SalesOrderLine" GROUP BY "salesOrderId"
  ) m ON m."salesOrderId" = so."id"`;

/** Quotes that are no longer live: they are not part of the pipeline value. */
const DEAD_QUOTE_STATUSES = ['superseded', 'lost', 'expired', 'cancelled'];

const quoteInclude = {
  customer: true,
  lead: true,
  architect: true,
  owner: { select: { id: true, name: true, email: true, role: true, phone: true, active: true } },
} as any;

// Text the system once wrote into every saved quote. It was never typed by a
// person, so it is dropped and the document falls back to Settings.
const LEGACY_QUOTE_TEXT = new Set([
  'Prices are valid until the quote validity date. Installation, civil work and unloading are excluded unless mentioned.',
  'Prices are valid until the quote validity date. Delivery depends on stock availability. Installation, civil work and unloading are excluded unless mentioned.',
  'Bank details will be shared by Marble Park accounts team at order confirmation.',
]);
export function quoteOwnText(value: unknown): string {
  const text = String(value ?? '').trim();
  return text && !LEGACY_QUOTE_TEXT.has(text) ? text : '';
}

/** Tiles, chemicals and stone go together on a tile quote. */
const inTileFamily = (line: any) => isAreaStock(line) || ['tiles', 'chemicals'].includes(String(line?.category || '').trim().toLowerCase());

/** A line that has its price: from then on Product Master never changes it. */
const hasOwnPrice = (line: any) => Number(line?.mrpInclusive || 0) > 0;
/** What the price of a line is made of, on the Product Master side. The discounts belong to the salesperson. */
const KEPT_PRICE_KEYS = ['mrpInclusive', 'floorPriceInclusive', 'mrpSource', 'rateBasis', 'priceRateBasis', 'mrpRateBasis', 'pricingUom'];
const RATE_KEYS = ['nrpMode', 'nrpInput', 'specialMode', 'specialInput'];
const sameInstant = (a: unknown, b: unknown) => Boolean(a && b) && Math.abs(new Date(a as any).getTime() - new Date(b as any).getTime()) <= 1;

@Injectable()
export class QuotesService {
  private readonly logger = new Logger(QuotesService.name);
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private storedImages: StoredImageService,
    private paymentRequests: PaymentRequestsService,
    private customerAdvances: CustomerAdvancesService,
  ) {}

  /**
   * GraphQL-facing list. Returns BARE rows (no relations eagerly joined) so
   * the resolver can fan relations through DataLoader and avoid the classic
   * 1 + 2N (`customer`, `owner` per row) hit pattern when listing 100s of quotes.
   */
  async findAll(args?: { leadId?: string; customerId?: string; ownerId?: string; status?: string; quoteType?: string; architectId?: string; take?: number; skip?: number }): Promise<any[]> {
    const where: any = {};
    if (args?.leadId) where.leadId = args.leadId;
    if (args?.customerId) where.customerId = args.customerId;
    if (args?.ownerId) where.ownerId = args.ownerId;
    if (args?.status) where.status = args.status;
    if (args?.quoteType) where.quoteType = this.normalizeQuoteType(args.quoteType);
    if (args?.architectId) where.architectId = args.architectId;

    return this.prisma.quote.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(Number(args?.take) || 50, 1), 101),
      skip: Math.max(Number(args?.skip) || 0, 0),
    } as any) as any;
  }

  /**
   * The register's extra search terms for a typed word: the customer's saved billing
   * names / GSTIN (not archived), and the quote's own "bill to" name (stored as JSON,
   * so it is matched with one small raw query over the quotes that carry one).
   */
  private async quoteBillingSearchTerms(search: string): Promise<any[]> {
    const gst = search.replace(/\s+/g, '');
    const terms: any[] = [
      { customer: { billingProfiles: { some: { archivedAt: null, OR: [
        { name: { contains: search, mode: 'insensitive' } },
        ...(gst ? [{ gstin: { contains: gst, mode: 'insensitive' } }] : []),
      ] } } } },
    ];
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "Quote"
      WHERE "billTo" IS NOT NULL AND position(lower(${search}) in lower("billTo"->>'name')) > 0
      LIMIT 200`);
    if (rows.length) terms.push({ id: { in: rows.map((row) => row.id) } });
    return terms;
  }

  async quotePage(args?: {
    ownerId?: string; status?: string; quoteType?: string; architectId?: string; search?: string; customerSearch?: string;
    ownerSearch?: string; dateFrom?: Date; dateTo?: Date; sort?: string; take?: number; skip?: number;
  }) {
    const where: any = {};
    if (args?.ownerId) where.ownerId = args.ownerId;
    if (args?.status) where.status = args.status;
    if (args?.quoteType) where.quoteType = this.normalizeQuoteType(args.quoteType);
    if (args?.architectId) where.architectId = args.architectId;
    if (args?.dateFrom || args?.dateTo) where.createdAt = {
      ...(args.dateFrom ? { gte: args.dateFrom } : {}),
      ...(args.dateTo ? { lte: args.dateTo } : {}),
    };
    const search = String(args?.search || '').trim();
    const customerSearch = String(args?.customerSearch || '').trim();
    const ownerSearch = String(args?.ownerSearch || '').trim();
    const and: any[] = [];
    if (search) and.push({ OR: [
      ...(await this.quoteBillingSearchTerms(search)),
      { quoteNumber: { contains: search, mode: 'insensitive' } },
      { title: { contains: search, mode: 'insensitive' } },
      { projectName: { contains: search, mode: 'insensitive' } },
      { architectName: { contains: search, mode: 'insensitive' } },
      { customer: { name: { contains: search, mode: 'insensitive' } } },
      { owner: { name: { contains: search, mode: 'insensitive' } } },
      // Two customers can share a name; their phone tells them apart.
      ...(search.replace(/\D/g, '').length >= 4 ? [{ customer: { mobile: { contains: search.replace(/\D/g, '').slice(-10) } } }] : []),
    ] });
    if (customerSearch) and.push({ OR: [
      { customer: { name: { contains: customerSearch, mode: 'insensitive' } } },
      ...(customerSearch.replace(/\D/g, '').length >= 4 ? [{ customer: { mobile: { contains: customerSearch.replace(/\D/g, '').slice(-10) } } }] : []),
    ] });
    if (ownerSearch) and.push({ owner: { name: { contains: ownerSearch, mode: 'insensitive' } } });
    if (and.length) where.AND = and;
    const sort = String(args?.sort || 'newest');
    // Every sort ends on the id, so quotes that tie (same customer, value or day) never repeat or
    // go missing between pages.
    const orderBy: any = sort === 'oldest' ? [{ createdAt: 'asc' }, { id: 'asc' }]
      : sort === 'validity' ? [{ validUntil: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }]
        : sort === 'value_desc' ? [{ commercialTotal: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }]
          : sort === 'value_asc' ? [{ commercialTotal: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }]
            : sort === 'customer' ? [{ customer: { name: 'asc' } }, { createdAt: 'desc' }, { id: 'desc' }]
              : sort === 'owner' ? [{ owner: { name: 'asc' } }, { createdAt: 'desc' }, { id: 'desc' }]
                : sort === 'architect' ? [{ architectName: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }]
                  : sort === 'status' ? [{ status: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }]
        : sort === 'quote_asc' ? [{ quoteNumber: 'asc' }, { id: 'asc' }]
          : sort === 'quote_desc' ? [{ quoteNumber: 'desc' }, { id: 'desc' }] : [{ createdAt: 'desc' }, { id: 'desc' }];
    const take = Math.min(Math.max(Number(args?.take) || 30, 1), 100);
    const skip = Math.max(Number(args?.skip) || 0, 0);
    // Status counts for the tabs come from the same filters without the status itself, so every tab
    // shows how many it holds. Pipeline value leaves out quotes that are no longer live (revised,
    // lost, expired, cancelled): a revised quote used to count once per revision (Dec 2026).
    const { status: _status, ...tabWhere } = where;
    const liveWhere = { AND: [where, { status: { notIn: DEAD_QUOTE_STATUSES } }] };
    const [rows, total, valueAggregate, statusGroups] = await this.prisma.$transaction([
      this.prisma.quote.findMany({ where, orderBy, take, skip, include: quoteInclude } as any),
      this.prisma.quote.count({ where }),
      this.prisma.quote.aggregate({ where: liveWhere, _sum: { commercialTotal: true } } as any),
      this.prisma.quote.groupBy({ by: ['status'], where: tabWhere, orderBy: { status: 'asc' }, _count: { _all: true }, _sum: { commercialTotal: true } }),
    ]);
    return {
      rows: (rows as any[]).map((quote) => {
        const lines = this.normalizeLines(quote.lines);
        const stored = quote?.approval && typeof quote.approval === 'object' ? (quote.approval as any).pricing : null;
        const commercial = stored && Number.isFinite(Number(stored.grandTotal)) ? stored : commercialTotalsFromLines(lines);
        return {
          ...quote,
          commercial: {
            ...commercial,
            // The stored pricing is the goods; what the customer pays has the charges on top.
            grandTotal: addMoney(commercial.grandTotal, quote.chargesTotal),
            itemCount: lines.length,
            quantity: lines.reduce((sum: number, line: any) => sum + Number(line.qty || line.quantity || 0), 0),
            pricingReady: this.isQuoteCommercialReady(quote, lines),
          },
        };
      }),
      total,
      filteredValue: Number((valueAggregate as any)?._sum?.commercialTotal || 0),
      statusSummary: Object.fromEntries((statusGroups as any[]).map((row) => [row.status, { count: row._count._all, value: Number(row._sum.commercialTotal || 0) }])),
      hasNext: skip + take < total,
      page: Math.floor(skip / take) + 1,
      pageSize: take,
    };
  }

  private isQuoteCommercialReady(quote: any, linesInput?: any[]) {
    const lines = linesInput || this.normalizeLines(quote?.lines);
    const quoteVersion = String(quote?.pricingVersion || this.parseQuoteMeta(quote?.quoteMeta)?.pricingVersion || '');
    if (!lines.length
      || quote?.status === 'incomplete_pricing'
      || quote?.pricingStatus === 'incomplete'
      || quoteVersion !== RETAIL_LADDER_VERSION
      || lines.some((line: any) => String(line?.pricingVersion || '') !== RETAIL_LADDER_VERSION
        || !Number.isFinite(Number(line?.mrpInclusive))
        || Number(line?.mrpInclusive) <= 0
        || !line?.mrpConfirmedAt
        || !line?.mrpConfirmedById)) {
      return false;
    }
    try {
      this.assertQuoteTypeEligibility(this.normalizeQuoteType(quote?.quoteType || this.parseQuoteMeta(quote?.quoteMeta)?.quoteType, lines), lines, 'using this quote');
      return priceQuoteLines(lines, this.quoteDiscountForQuote(quote), { requireMrp: true }).pricingErrors.length === 0;
    } catch {
      return false;
    }
  }

  /**
   * GraphQL-facing single read — bare row, relations fetched via DataLoader.
   */
  async findById(id: string): Promise<any> {
    const quote = await this.prisma.quote.findUnique({ where: { id } } as any) as any;
    if (!quote) throw new NotFoundException('Quote not found');
    return quote;
  }

  /**
   * Internal-only loader that DOES eager-include relations. Use sparingly
   * (notification builders, sales-order conversion) where the relation is
   * accessed once and DataLoader infrastructure is unavailable.
   */
  async findByIdWithRelations(id: string): Promise<any> {
    const quote = await this.prisma.quote.findUnique({
      where: { id },
      include: quoteInclude,
    } as any) as any;
    if (!quote) throw new NotFoundException('Quote not found');
    return quote;
  }

  async create(data: CreateQuoteInput, actorUserId?: string): Promise<any> {
    const ownerId = data.ownerId || (await this.prisma.user.findFirst({
      where: { active: true, role: { in: ['sales', 'owner', 'admin'] } as any },
      orderBy: { createdAt: 'asc' },
    }))?.id;
    if (!ownerId) throw new BadRequestException('A quote owner is required');

    const customerId = data.customerId;
    if (!customerId) throw new BadRequestException('A customer is required');

    const saveAsDraft = Boolean((data as any).saveAsDraft);
    const rawQuoteMeta = this.parseQuoteMeta(data.quoteMeta);
    // A revision keeps the prices of the quote it replaces. An old GST-inclusive price cannot be kept: a revision adds GST on top.
    const revised = data.supersedesQuoteId ? await this.prisma.quote.findUnique({ where: { id: data.supersedesQuoteId }, select: { lines: true, quoteMeta: true } }) : null;
    const kept = revised && this.quoteTaxTreatment(revised) === 'EXCLUSIVE' ? this.keepQuotedPrices(data.lines, revised.lines, false) : this.keepQuotedPrices(data.lines, []);
    // New quotes add GST on top of MRP -> NRP -> special -> quote discount.
    const assertedLines = this.withTaxTreatment(
      await this.persistQuoteLineImages(await this.assertQuoteLines(kept.lines, 'creating a quote', true, saveAsDraft, kept.prices)),
      'EXCLUSIVE',
    );
    const quoteType = this.normalizeQuoteType(data.quoteType || rawQuoteMeta.quoteType, assertedLines);
    this.assertQuoteTypeEligibility(quoteType, assertedLines, 'creating a quote');
    const brandSnapshot = await this.governedQuoteBrandMetadata(quoteType);
    this.assertUniqueProductPerArea(assertedLines);
    const pricing = priceQuoteLines(assertedLines, this.quoteDiscountInput(rawQuoteMeta, data.discountPercent || 0), { requireMrp: !saveAsDraft });
    const approvalReason = await this.applyDiscountLimit(pricing);
    const normalizedLines = this.withMrpConfirmation(pricing.lines, saveAsDraft ? null : (actorUserId || ownerId));
    const incompletePricing = pricing.pricingErrors.length > 0;
    const displayMode = this.normalizeDisplayMode(data.displayMode);
    const consultingArchitect = await this.resolveConsultingArchitect(data.architectId);
    const preparedById = actorUserId || ownerId;
    const preparedByName = await this.actorName(preparedById);
    const nowIso = new Date().toISOString();
    const confirmedNow = !saveAsDraft && !incompletePricing;
    const [customerRow, parentRow] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: customerId }, select: { name: true } }),
      data.supersedesQuoteId ? this.prisma.quote.findUnique({ where: { id: data.supersedesQuoteId } }) : Promise.resolve(null),
    ]);
    const baseNumberForRevision = parentRow ? this.baseQuoteNumber(parentRow) : '';
    const { charges, total: chargesTotal } = parseCharges(data.charges !== undefined ? data.charges : parentRow?.charges);
    const quoteTotal = addMoney(pricing.totals.grandTotal, chargesTotal);
    // Who the quote is made out to (null = the customer). A revision keeps its parent's unless the screen sent one.
    const requestedBillTo = await resolveBillToTx(this.prisma, customerId, data.billTo);
    const billTo = requestedBillTo !== undefined
      ? requestedBillTo
      : parentRow && (parentRow as any).customerId === customerId ? ((parentRow as any).billTo || null) : null;
    const quoteMeta = this.normalizeQuoteMeta(
      {
        ...rawQuoteMeta,
        preparedById,
        preparedByName,
        preparedBy: preparedByName || rawQuoteMeta.preparedBy || '',
        preparedAt: nowIso,
        // The terms the customer agreed to stay on this quote, and on its revisions, when Settings change later.
        confirmedTerms: this.parseQuoteMeta(parentRow?.quoteMeta).confirmedTerms || (confirmedNow ? await this.shopTerms() : undefined),
        ...(confirmedNow ? { confirmedById: preparedById, confirmedByName: preparedByName, confirmedAt: nowIso } : {}),
        pricingVersion: rawQuoteMeta.pricingVersion || RETAIL_LADDER_VERSION,
        taxTreatment: 'EXCLUSIVE',
        quoteDiscount: { mode: pricing.quoteDiscountMode, value: pricing.quoteDiscountValue, allocatedInclusive: pricing.totals.quoteDiscountInclusive },
        architectName: consultingArchitect?.name || undefined,
        quoteType,
        ...brandSnapshot,
      },
      normalizedLines,
    );
    const availabilityIssues = await this.getAvailabilityIssues(normalizedLines);

    // Atomic boundary: lead-autocreate + quote insert + (reservation pre-allocation
    // for fully-available lines) all succeed or roll back together. Quote-number
    // collisions retry inside the loop with a fresh transaction so partial state
    // can never leak between attempts.
    let created: any = null;
    let lastError: any = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      // A revision of an ordered quote keeps the family name with the next letter.
      const quoteNumber = parentRow && attempt < 2
        ? `${baseNumberForRevision}${revisionLetter(Number((parentRow as any).versionNumber || 1) + 1)}`
        : await this.generateQuoteNumber(customerRow?.name);
      try {
        created = await this.prisma.$transaction(async (tx) => {
          let leadId = data.leadId;
          if (!leadId) {
            const lead = await tx.lead.create({
              data: {
                id: ulid(),
                customerId,
                ownerId,
                title: data.projectName || data.title || 'Retail quote opportunity',
                source: 'Quote desk',
                stage: 'quoted',
                expectedValue: quoteTotal,
                lastContactAt: new Date(),
                nextActionAt: new Date(Date.now() + 86400000 * 2),
                notes: 'Auto-created from quote builder.',
                updatedAt: new Date(),
              },
            });
            leadId = lead.id;
          }

          const supersedesId = data.supersedesQuoteId || null;
          let versionNumber = 1;
          if (supersedesId) {
            const parent = await tx.quote.findUnique({ where: { id: supersedesId } });
            if (!parent) throw new BadRequestException('Parent quote to revise was not found');
            if (parent.leadId !== leadId) throw new BadRequestException('Revision target belongs to a different lead');
            if ((parent as any).supersededByQuoteId) {
              throw new BadRequestException('This quote is already superseded. Revise the current quote version.');
            }
            versionNumber = Number((parent as any).versionNumber || 1) + 1;
            await this.releaseReservationsTx(tx, supersedesId, 'Quote superseded by revision');
          }

          const { intentId, supersedesQuoteId: _supersedesQuoteId, saveAsDraft: _saveAsDraft, architectId: _architectId, quoteType: _quoteType, afterCreateTx: _afterCreateTx, billTo: _billTo, ...quoteData } = data as any;
          const quote = await tx.quote.create({
            data: {
              id: ulid(),
              ...quoteData,
              billTo: billTo || Prisma.DbNull,
              customerId,
              ownerId,
              leadId,
              architectId: consultingArchitect?.id || null,
              architectName: consultingArchitect?.name || null,
              lines: normalizedLines,
              quoteNumber,
              status: incompletePricing ? 'incomplete_pricing' : pricing.requiresApproval ? 'pending_approval' : 'draft',
              approvalStatus: incompletePricing ? 'incomplete' : pricing.requiresApproval ? 'pending' : 'approved',
              discountPercent: pricing.quoteDiscountPercent,
              charges,
              chargesTotal,
              commercialTotal: quoteTotal,
              quoteDiscountMode: pricing.quoteDiscountMode,
              quoteDiscountValue: pricing.quoteDiscountValue,
              pricingVersion: RETAIL_LADDER_VERSION,
              pricingStatus: incompletePricing ? 'incomplete' : 'complete',
              displayMode,
              quoteType,
              projectName: data.projectName || '',
              title: data.title || 'Retail quotation',
              validUntil: data.validUntil || this.defaultValidUntil(),
              coverImage: '',
              notes: data.notes || '',
              versions: [],
              quoteMeta: { ...quoteMeta, baseQuoteNumber: parentRow ? baseNumberForRevision : quoteNumber },
              intentId: intentId || null,
              supersedesQuoteId: supersedesId,
              versionNumber,
              approval: {
                requestedAt: new Date().toISOString(),
                reason: pricing.requiresApproval ? approvalReason : 'quote_ready_no_owner_approval_required',
                availabilityIssues,
                pricing: pricing.totals,
                discountPercent: pricing.quoteDiscountPercent,
                total: quoteTotal,
                requiresPriceApproval: pricing.requiresApproval,
                totalDiscountPercent: pricing.totalDiscountPercent,
                discountLimitPercent: pricing.discountLimitPercent,
                pricingReadiness: pricing.pricingErrors,
                displayMode,
                ...(pricing.requiresApproval ? {} : { autoApprovedAt: new Date().toISOString() }),
              },
              updatedAt: new Date(),
            },
            include: quoteInclude,
          } as any) as any;
          if (supersedesId) {
            await tx.quote.update({
              where: { id: supersedesId },
              data: { supersededByQuoteId: quote.id, status: 'superseded', updatedAt: new Date() } as any,
            });
          }
          await this.syncQuoteLinesTx(tx, quote, normalizedLines);
          if (supersedesId) {
            const carried = await this.carryOrderedQuantitiesTx(tx, supersedesId, quote);
            if (carried) quote.status = carried;
          }
          // Callers that must change their own records with the quote (build quote from an intent)
          // do it here, so the quote and those changes are saved together or not at all.
          if (typeof (data as any).afterCreateTx === 'function') await (data as any).afterCreateTx(tx, quote);
          // A quote started from a walk-in remembers that visit (same customer only).
          const walkInVisitId = String(rawQuoteMeta.walkInVisitId || '').trim();
          if (walkInVisitId) {
            await (tx as any).showroomVisit.updateMany({ where: { id: walkInVisitId, customerId, quoteId: null }, data: { quoteId: quote.id, status: 'quoting', updatedAt: new Date() } });
          }
          await this.upsertDocumentJobTx(tx, {
            entityType: 'Quote',
            entityId: quote.id,
            documentType: 'quote_pdf',
            url: `/api/pdf/quote/${quote.id}`,
            actorUserId: ownerId,
            metadata: { quoteNumber: quote.quoteNumber, statusSource: 'route_verified_on_request' },
          });
          return quote;
        }, { timeout: 15000 });
        break;
      } catch (error: any) {
        lastError = error;
        if (error?.code === 'P2002' && attempt < 4) continue;
        throw error;
      }
    }
    if (!created) throw new BadRequestException(lastError?.message || 'Could not allocate quote number');
    await this.audit(actorUserId || created.ownerId, 'quote.create', created.id, `Created ${created.quoteNumber}${billTo ? ` in the name of ${billTo.name}` : ''}`, { customerId: created.customerId, incompletePricing, quoteType, billTo: billTo || null });
    await this.notifications.createMany([
      {
        title: incompletePricing ? 'Quote pricing incomplete' : created.approvalStatus === 'pending' ? 'Quote price approval required' : 'Quote ready',
        message: incompletePricing ? `${created.quoteNumber} is saved as a draft. Add MRP to every line before sharing or confirming.` : created.approvalStatus === 'pending' ? `${created.quoteNumber} requires price approval before confirmation.` : `${created.quoteNumber} is ready to share or confirm for ${created.customer?.name || 'customer'}.`,
        type: 'quote_ready',
        entityType: 'Quote',
        entityId: created.id,
        href: `/dashboard/quotes/${created.id}`,
        targetUserId: created.ownerId,
        metadata: { quoteNumber: created.quoteNumber, displayMode, incompletePricing, pdfUrl: `/api/pdf/quote/${created.id}` },
      },
      {
        title: incompletePricing ? 'Quote pricing incomplete' : created.approvalStatus === 'pending' ? 'Quote price approval required' : 'Quote ready',
        message: incompletePricing ? `${created.quoteNumber} needs MRP completion before commercial actions.` : created.approvalStatus === 'pending' ? `${created.quoteNumber} requires price approval.` : `${created.quoteNumber} has complete commercial pricing.`,
        type: 'quote_ready',
        entityType: 'Quote',
        entityId: created.id,
        href: `/dashboard/quotes/${created.id}`,
        targetRole: 'admin',
        metadata: { quoteNumber: created.quoteNumber, displayMode, incompletePricing, pdfUrl: `/api/pdf/quote/${created.id}` },
      },
    ].filter((row: any) => row.targetUserId || incompletePricing || created.approvalStatus === 'pending')); // Admins hear only of quotes that need something.
    return created;
  }

  async update(id: string, data: UpdateQuoteInput, actorUserId?: string): Promise<any> {
    const current = await this.findById(id);
    // A finished quote is history: it is not saved back into a working state.
    if (['cancelled', 'lost', 'closed', 'superseded', 'won'].includes(current.status) || current.supersededByQuoteId) {
      throw new BadRequestException(current.supersededByQuoteId || current.status === 'superseded'
        ? 'A newer version replaced this quote. Open the current version to make changes.'
        : `This quote is ${current.status}, so it cannot be changed. Start a new quote for the customer.`);
    }
    // Clash check: the screen sends the save time it loaded; someone else saving in between is refused, not overwritten.
    const expectedUpdatedAt = (data as any).expectedUpdatedAt ? new Date((data as any).expectedUpdatedAt) : null;
    // A price filled in by the app meanwhile is not a clash: this save keeps that price.
    const priceFill = this.parseQuoteMeta(current.quoteMeta).priceFill;
    const onlyPricesFilled = sameInstant(priceFill?.at, current.updatedAt) && (priceFill.since || []).some((at: string) => sameInstant(at, expectedUpdatedAt));
    if (expectedUpdatedAt && !Number.isNaN(expectedUpdatedAt.getTime()) && !sameInstant(current.updatedAt, expectedUpdatedAt) && !onlyPricesFilled) {
      throw new BadRequestException({ message: 'Someone else saved this quote after you opened it. Reload to see their changes, then make yours again.', code: 'QUOTE_EDIT_CLASH' });
    }
    const nextCharges = parseCharges(data.charges !== undefined ? data.charges : current.charges);
    const chargesChanged = JSON.stringify(nextCharges.charges) !== JSON.stringify(parseCharges(current.charges).charges);
    if (data.discountPercent !== undefined || data.lines !== undefined || data.quoteType !== undefined || chargesChanged) {
      const [existingOrders, carriedLines] = await Promise.all([
        this.prisma.salesOrder.count({ where: { quoteId: id, status: { not: 'cancelled' } } }),
        this.prisma.quoteLine.count({ where: { quoteId: id, orderedQuantity: { gt: 0 } } }),
      ]);
      if (existingOrders > 0 || carriedLines > 0) {
        throw new BadRequestException('Commercial lines are frozen once an order exists. Create a quote revision for a new commercial agreement.');
      }
    }
    // Re-validating an expired offer: a new valid-until date from today on brings it back.
    const nextValidUntil = data.validUntil !== undefined && data.validUntil !== null ? new Date(data.validUntil as any) : null;
    const wasExpired = current.status === 'expired' && await this.quoteExpiryEnabled();
    if (wasExpired && !(nextValidUntil && nextValidUntil.getTime() > Date.now())) {
      throw new BadRequestException({ message: 'This quote has expired. Check the prices and set a new valid-until date from today on, then save.', code: 'QUOTE_EXPIRED' });
    }
    const saveAsDraft = Boolean((data as any).saveAsDraft);
    const updateData: any = { ...data };
    delete updateData.saveAsDraft;
    delete updateData.charges;
    // Bill-to: changed while the quote can be edited; once it has an order, the order holds it.
    delete updateData.billTo;
    let billToChange: { from: any; to: any } | null = null;
    const nextBillTo = await resolveBillToTx(this.prisma, current.customerId, (data as any).billTo);
    if (nextBillTo !== undefined && !sameBillTo(current.billTo, nextBillTo)) {
      const orders = await this.prisma.salesOrder.count({ where: { quoteId: id, status: { not: 'cancelled' } } });
      if (orders > 0) throw new BadRequestException('This quote already has an order. Change the bill-to on the order.');
      updateData.billTo = nextBillTo || Prisma.DbNull;
      billToChange = { from: current.billTo || null, to: nextBillTo || null };
    }
    const currentServerMeta = this.serverMeta(current.quoteMeta);
    const actorId = actorUserId || current.ownerId;
    let revisionBump: { versionNumber: number; quoteNumber: string; previousNumber: string; previousTotal: number } | null = null;
    if (data.discountPercent !== undefined || data.lines !== undefined || data.quoteType !== undefined || chargesChanged) {
      delete currentServerMeta.priceFill;
      const kept = this.keepQuotedPrices(data.lines, current.lines);
      const assertedLines = await this.persistQuoteLineImages(data.lines !== undefined
        ? this.withTaxTreatment(await this.assertQuoteLines(kept.lines, 'updating a quote', true, saveAsDraft, kept.prices), this.quoteTaxTreatment(current))
        : await this.assertQuoteLines(current.lines, 'updating a quote'));
      const nextMeta = this.parseQuoteMeta(data.quoteMeta ?? current.quoteMeta);
      const quoteType = this.normalizeQuoteType(data.quoteType || current.quoteType || nextMeta.quoteType, assertedLines);
      this.assertQuoteTypeEligibility(quoteType, assertedLines, 'updating a quote');
      const currentType = this.normalizeQuoteType(current.quoteType || this.parseQuoteMeta(current.quoteMeta).quoteType, assertedLines);
      const brandSnapshot = await this.governedQuoteBrandMetadata(
        quoteType,
        quoteType === currentType ? this.parseQuoteMeta(current.quoteMeta) : undefined,
      );
      this.assertUniqueProductPerArea(assertedLines);
      const nextDiscount = this.quoteDiscountInput(nextMeta, data.discountPercent ?? current.discountPercent ?? 0);
      const pricing = priceQuoteLines(assertedLines, nextDiscount, { requireMrp: !saveAsDraft });
      const approvalReason = await this.applyDiscountLimit(pricing);
      const incompletePricing = pricing.pricingErrors.length > 0;
      updateData.lines = this.withMrpConfirmation(pricing.lines, saveAsDraft ? null : actorId);
      const actorName = await this.actorName(actorId);
      const nowIso = new Date().toISOString();
      const commercialChanged = chargesChanged || this.commercialSignature(current.lines, this.quoteDiscountForQuote(current), currentType)
        !== this.commercialSignature(assertedLines, nextDiscount, quoteType);
      // Editing a confirmed quote saves a lettered revision of the same quote:
      // one number family, one live PDF, no second quote.
      if (!saveAsDraft && !incompletePricing && commercialChanged && this.isIssuedQuote(current) && current.status !== 'superseded') {
        const versionNumber = Number(current.versionNumber || 1) + 1;
        const base = this.baseQuoteNumber(current);
        revisionBump = { versionNumber, quoteNumber: `${base}${revisionLetter(versionNumber)}`, previousNumber: current.quoteNumber, previousTotal: Number(current.commercialTotal || 0) };
        updateData.versionNumber = versionNumber;
        updateData.quoteNumber = revisionBump.quoteNumber;
        updateData.versions = [
          { version: Number(current.versionNumber || 1), quoteNumber: current.quoteNumber, total: Number(current.commercialTotal || 0), lineCount: this.normalizeLines(current.lines).length, replacedAt: nowIso, replacedById: actorId, replacedByName: actorName },
          ...(Array.isArray(current.versions) ? current.versions : []),
        ].slice(0, 100);
        currentServerMeta.baseQuoteNumber = base;
        currentServerMeta.revisedById = actorId;
        currentServerMeta.revisedByName = actorName;
        currentServerMeta.revisedAt = nowIso;
      }
      if (!saveAsDraft && !incompletePricing) {
        currentServerMeta.confirmedById = actorId;
        currentServerMeta.confirmedByName = actorName;
        currentServerMeta.confirmedAt = nowIso;
        currentServerMeta.confirmedTerms = currentServerMeta.confirmedTerms || await this.shopTerms();
      }
      updateData.discountPercent = pricing.quoteDiscountPercent;
      updateData.charges = nextCharges.charges;
      updateData.chargesTotal = nextCharges.total;
      updateData.commercialTotal = addMoney(pricing.totals.grandTotal, nextCharges.total);
      updateData.quoteDiscountMode = pricing.quoteDiscountMode;
      updateData.quoteDiscountValue = pricing.quoteDiscountValue;
      updateData.pricingVersion = RETAIL_LADDER_VERSION;
      updateData.pricingStatus = incompletePricing ? 'incomplete' : 'complete';
      updateData.quoteMeta = this.normalizeQuoteMeta({
        ...nextMeta,
        pricingVersion: nextMeta.pricingVersion || RETAIL_LADDER_VERSION,
        taxTreatment: this.quoteTaxTreatment(current),
        quoteDiscount: { mode: pricing.quoteDiscountMode, value: pricing.quoteDiscountValue, allocatedInclusive: pricing.totals.quoteDiscountInclusive },
        quoteType,
        ...brandSnapshot,
        ...currentServerMeta,
      }, pricing.lines);
      updateData.quoteType = quoteType;
      updateData.approvalStatus = incompletePricing ? 'incomplete' : pricing.requiresApproval ? 'pending' : 'approved';
      updateData.status = incompletePricing ? 'incomplete_pricing' : pricing.requiresApproval ? 'pending_approval' : 'draft';
      updateData.approval = {
        requestedAt: new Date().toISOString(),
        reason: pricing.requiresApproval ? approvalReason : 'quote_changed_no_owner_reapproval_required',
        availabilityIssues: await this.getAvailabilityIssues(pricing.lines),
        pricing: pricing.totals,
        discountPercent: pricing.quoteDiscountPercent,
        total: updateData.commercialTotal,
        requiresPriceApproval: pricing.requiresApproval,
                totalDiscountPercent: pricing.totalDiscountPercent,
                discountLimitPercent: pricing.discountLimitPercent,
        pricingReadiness: pricing.pricingErrors,
        ...(pricing.requiresApproval ? {} : { autoApprovedAt: new Date().toISOString() }),
      };
    }
    if (data.displayMode !== undefined) updateData.displayMode = this.normalizeDisplayMode(data.displayMode);
    const commercialChange = data.discountPercent !== undefined || data.lines !== undefined || data.quoteType !== undefined || chargesChanged;
    if (data.quoteMeta !== undefined && !commercialChange) {
      const metadataLines = await this.assertQuoteLines((await this.findById(id)).lines, 'updating quote metadata');
      const metadataType = this.normalizeQuoteType(current.quoteType || this.parseQuoteMeta(data.quoteMeta).quoteType, metadataLines);
      this.assertQuoteTypeEligibility(metadataType, metadataLines, 'updating quote metadata');
      const currentMeta = this.parseQuoteMeta(current.quoteMeta);
      const brandSnapshot = await this.governedQuoteBrandMetadata(metadataType, currentMeta);
      // Tax mode and quote discount belong to the priced lines, so a
      // settings-only save keeps the saved values.
      const pricedMeta = Object.fromEntries(['taxMode', 'taxTreatment', 'quoteDiscount', 'pricingVersion'].filter((key) => currentMeta[key] !== undefined).map((key) => [key, currentMeta[key]]));
      updateData.quoteMeta = this.normalizeQuoteMeta({ ...this.parseQuoteMeta(data.quoteMeta), quoteType: metadataType, ...brandSnapshot, ...pricedMeta, ...currentServerMeta }, metadataLines);
    }
    if (data.architectId !== undefined) {
      const consultingArchitect = await this.resolveConsultingArchitect(data.architectId);
      updateData.architectId = consultingArchitect?.id || null;
      updateData.architectName = consultingArchitect?.name || null;
      const baseMeta = updateData.quoteMeta !== undefined
        ? updateData.quoteMeta
        : this.normalizeQuoteMeta(current.quoteMeta, await this.assertQuoteLines(current.lines, 'updating quote architect'));
      updateData.quoteMeta = {
        ...baseMeta,
        ...currentServerMeta,
        architectName: consultingArchitect?.name || '',
      };
    }
    
    if (wasExpired && updateData.status === undefined) {
      updateData.status = current.sentAt ? 'sent' : current.approvalStatus === 'pending' ? 'pending_approval' : current.pricingStatus === 'incomplete' ? 'incomplete_pricing' : 'draft';
    }
    delete updateData.expectedUpdatedAt;
    const updated = await this.prisma.$transaction(async (tx) => {
      // Claim the row as it was read: if another save landed in between, this one stops
      // (no silent overwrite, no second revision with the same letter).
      const claimed = await tx.quote.updateMany({ where: { id, updatedAt: current.updatedAt }, data: { updatedAt: new Date() } });
      if (claimed.count !== 1) throw new BadRequestException({ message: 'Someone else saved this quote at the same moment. Reload to see their changes, then make yours again.', code: 'QUOTE_EDIT_CLASH' });
      const saved = await tx.quote.update({ where: { id }, data: updateData, include: quoteInclude } as any) as any;
      if (updateData.lines) {
        await tx.quoteLine.deleteMany({ where: { quoteId: id } });
        await this.syncQuoteLinesTx(tx, saved, this.normalizeLines(updateData.lines));
      }
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId: actorUserId || saved.ownerId,
        action: 'quote.update', entityType: 'Quote', entityId: id,
        summary: revisionBump ? `Saved revision ${saved.quoteNumber} (was ${revisionBump.previousNumber})` : `Saved ${saved.quoteNumber} and its normalized lines atomically`, metadata: JSON.parse(JSON.stringify({ ...updateData, billTo: billToChange ? billToChange.to : undefined, revisionBump })) } });
      if (billToChange) {
        const customer = saved.customer || await tx.customer.findUnique({ where: { id: saved.customerId } });
        await tx.auditEvent.create({ data: { id: ulid(), actorUserId: actorUserId || saved.ownerId, action: 'quote.bill_to_changed', entityType: 'Quote', entityId: id,
          summary: `${saved.quoteNumber}: bill-to changed from ${billToName(billToChange.from, customer)} to ${billToName(billToChange.to, customer)}`,
          metadata: JSON.parse(JSON.stringify({ quoteId: id, quoteNumber: saved.quoteNumber, from: billToChange.from, to: billToChange.to })) } });
      }
      return saved;
    }, { timeout: 15000 });
    await this.notifications.createMany([
      {
        title: 'Quote updated',
        message: `${updated.quoteNumber} updated. ${updated.pricingStatus === 'incomplete' ? 'Complete missing pricing before sharing.' : updated.approvalStatus === 'pending' ? 'Price approval is required before confirmation.' : 'Ready to share or confirm.'}`,
        type: 'quote_ready',
        entityType: 'Quote',
        entityId: updated.id,
        href: `/dashboard/quotes/${updated.id}`,
        targetUserId: updated.ownerId,
        metadata: { pdfUrl: `/api/pdf/quote/${updated.id}` },
      },
      {
        title: 'Quote updated',
        message: `${updated.quoteNumber} updated. ${updated.pricingStatus === 'incomplete' ? 'Pricing completion required.' : updated.approvalStatus === 'pending' ? 'Price approval required.' : 'Commercial pricing is complete.'}`,
        type: 'quote_ready',
        entityType: 'Quote',
        entityId: updated.id,
        href: `/dashboard/quotes/${updated.id}`,
        targetRole: 'admin',
        metadata: { pdfUrl: `/api/pdf/quote/${updated.id}` },
      },
    ].filter((row: any) => row.targetUserId || updated.pricingStatus === 'incomplete' || updated.approvalStatus === 'pending'));
    return updated;
  }

  async updatePresentation(id: string, data: UpdateQuotePresentationInput, actorUserId: string): Promise<any> {
    const current = await this.findById(id);
    const updateData: any = {};
    if (data.displayMode !== undefined) updateData.displayMode = this.normalizeDisplayMode(data.displayMode);
    if (data.coverImage !== undefined) updateData.coverImage = await this.storedImages.persistRemoteImage(data.coverImage);
    if (data.quoteMeta !== undefined) {
      const presentationLines = await this.assertQuoteLines(current.lines, 'updating quote presentation');
      const quoteType = this.normalizeQuoteType(current.quoteType || this.parseQuoteMeta(current.quoteMeta).quoteType, presentationLines);
      const brandSnapshot = await this.governedQuoteBrandMetadata(quoteType, this.parseQuoteMeta(current.quoteMeta));
      updateData.quoteMeta = this.normalizeQuoteMeta({ ...this.parseQuoteMeta(data.quoteMeta), quoteType, ...brandSnapshot, ...this.serverMeta(current.quoteMeta) }, presentationLines);
    }

    if (data.linePresentation !== undefined) {
      let patches: any;
      try {
        patches = typeof data.linePresentation === 'string' ? JSON.parse(data.linePresentation || '[]') : data.linePresentation;
      } catch {
        throw new BadRequestException('Quote presentation rows must be valid JSON. Reload the quote and try again.');
      }
      if (!Array.isArray(patches) || patches.length > 500) throw new BadRequestException('Quote presentation rows are invalid or exceed 500 items.');
      const byKey = new Map(patches.map((patch: any, index: number) => [String(patch?.lineKey || patch?.id || `index:${index}`), patch]));
      const currentLines = await this.assertQuoteLines(current.lines, 'updating quote presentation');
      updateData.lines = await this.persistQuoteLineImages(currentLines.map((line: any, index: number) => {
        const key = String(line.lineKey || line.id || `index:${index}`);
        const patch: any = byKey.get(key);
        if (!patch) return line;
        return {
          ...line,
          area: String(patch.area ?? line.area ?? '').slice(0, 160),
          quoteImage: String(patch.quoteImage ?? line.quoteImage ?? '').slice(0, 2048),
          customImageUrl: String(patch.customImageUrl ?? patch.quoteImage ?? line.customImageUrl ?? '').slice(0, 2048),
          designCode: String(patch.designCode ?? line.designCode ?? '').slice(0, 120),
        };
      }));
    }

    if (!Object.keys(updateData).length) return current;
    const updated = await this.prisma.quote.update({ where: { id }, data: updateData, include: quoteInclude } as any) as any;
    await this.audit(actorUserId, 'quote.presentation.update', id, `Updated document presentation for ${updated.quoteNumber}`, {
      displayMode: updateData.displayMode,
      coverImageChanged: data.coverImage !== undefined,
      quoteMetaChanged: data.quoteMeta !== undefined,
      linePresentationCount: Array.isArray(data.linePresentation) ? data.linePresentation.length : undefined,
    });
    return updated;
  }

  async createShare(quoteId: string, actorUserId: string, expiresInDays = 30, allowDownload = true) {
    const quote = await this.findById(quoteId);
    this.ensureCommercialReady(quote, 'sharing this quote');
    await this.assertWithinValidity(quote, 'share this quote');
    const days = Math.min(Math.max(Math.trunc(Number(expiresInDays || 30)), 1), 365);
    const now = new Date();
    const reusable = await (this.prisma as any).quoteShare.findFirst({
      where: { quoteId, createdBy: actorUserId, allowDownload: Boolean(allowDownload), revokedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    if (reusable) return reusable;
    const share = await (this.prisma as any).quoteShare.create({
      data: {
        id: ulid(),
        token: randomBytes(32).toString('base64url'),
        quoteId,
        createdBy: actorUserId,
        allowDownload: Boolean(allowDownload),
        expiresAt: new Date(now.getTime() + days * 24 * 60 * 60 * 1000),
      },
    });
    await this.audit(actorUserId, 'quote.share.create', quoteId, `Made a customer link for ${quote.quoteNumber}`, { shareId: share.id, expiresInDays: days, allowDownload: Boolean(allowDownload) });
    return share;
  }

  async quoteShares(quoteId: string) {
    await this.findById(quoteId);
    return (this.prisma as any).quoteShare.findMany({ where: { quoteId }, orderBy: { createdAt: 'desc' }, take: 25 });
  }

  async revokeShare(quoteId: string, shareId: string, actorUserId: string) {
    const share = await (this.prisma as any).quoteShare.findFirst({ where: { id: shareId, quoteId } });
    if (!share) throw new NotFoundException('Quote share link not found');
    if (!share.revokedAt) {
      await (this.prisma as any).quoteShare.update({ where: { id: share.id }, data: { revokedAt: new Date() } });
      await this.audit(actorUserId, 'quote.share.revoke', quoteId, 'Revoked quote share link', { shareId });
    }
    return { ...share, revokedAt: share.revokedAt || new Date() };
  }

  /** Cheap check for the public PDF address, before any renderer starts. Does not count a view. */
  async publicQuoteShareStatus(tokenInput: string) {
    const token = String(tokenInput || '').trim();
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) return { ok: false };
    const share = await (this.prisma as any).quoteShare.findUnique({ where: { token }, select: { quoteId: true, revokedAt: true, expiresAt: true, allowDownload: true } });
    if (!share || share.revokedAt || share.expiresAt <= new Date()) return { ok: false };
    const quote = await this.prisma.quote.findUnique({ where: { id: share.quoteId }, select: { updatedAt: true, status: true } } as any) as any;
    if (!quote) return { ok: false };
    return { ok: true, allowDownload: Boolean(share.allowDownload), version: new Date(quote.updatedAt).getTime(), expiresAt: share.expiresAt };
  }

  /** The fields of a quote the public PDF renderer reads, and nothing else. */
  private publicQuoteShape(quote: any) {
    const INTERNAL_LINE_KEY = /floor|cost|margin|vendor|supplier|purchase(price|rate|cost)|landed|confirmedbyid|approval|internalnote/i;
    const lines = this.normalizeLines(quote.lines).map((line: any) => Object.fromEntries(Object.entries(line || {}).filter(([key]) => !INTERNAL_LINE_KEY.test(key))));
    const meta = this.parseQuoteMeta(quote.quoteMeta);
    // confirmedByName / confirmedAt / preparedByName stay: the PDF prints them.
    const INTERNAL_META_KEY = /^(ownerHistory|priceFill|preparedById|confirmedById|revisedById|revisedByName|revisedAt|approval.*|internal.*)$/;
    const quoteMeta = Object.fromEntries(Object.entries(meta).filter(([key]) => !INTERNAL_META_KEY.test(key)));
    const customer = quote.customer || {};
    const architect = quote.architect || null;
    const owner = quote.owner || {};
    return {
      id: quote.id,
      quoteNumber: quote.quoteNumber,
      quoteType: quote.quoteType,
      title: quote.title,
      projectName: quote.projectName,
      validUntil: quote.validUntil,
      createdAt: quote.createdAt,
      versionNumber: quote.versionNumber,
      displayMode: quote.displayMode,
      discountPercent: quote.discountPercent,
      notes: quote.notes,
      coverImage: quote.coverImage,
      pricingVersion: quote.pricingVersion,
      architectName: quote.architectName,
      lines,
      quoteMeta,
      // A selection shows no prices, so its charges stay out too.
      charges: quote.displayMode === 'selection' ? [] : quote.charges || [],
      chargesTotal: quote.displayMode === 'selection' ? 0 : Number(quote.chargesTotal || 0),
      // Who the quote is made out to (null = the customer), so the shared PDF prints the same name as the staff PDF.
      billTo: quote.billTo || null,
      customer: { name: customer.name, mobile: customer.mobile, phone: customer.phone, siteAddress: customer.siteAddress, city: customer.city, coverImage: customer.coverImage, architectName: customer.architectName, designerName: customer.designerName },
      architect: architect ? { name: architect.name, firmName: architect.firmName } : null,
      owner: { name: owner.name, phone: owner.phone },
    };
  }

  async publicQuoteShareDocument(tokenInput: string) {
    const token = String(tokenInput || '').trim();
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(token)) throw new NotFoundException('Quote share link not found');
    const now = new Date();
    const share = await (this.prisma as any).quoteShare.findUnique({ where: { token } });
    if (!share || share.revokedAt || share.expiresAt <= now) throw new NotFoundException('Quote share link is unavailable or has expired');
    const quote = await this.prisma.quote.findUnique({ where: { id: share.quoteId }, include: quoteInclude } as any) as any;
    if (!quote) throw new NotFoundException('Quote share link not found');
    this.ensureCommercialReady(quote, 'opening this quote share');
    const [settings, brands] = await Promise.all([
      this.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' } }),
      this.prisma.productBrand.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    ]);
    await (this.prisma as any).quoteShare.update({
      where: { id: share.id },
      data: { viewCount: { increment: 1 }, lastViewedAt: now },
    }).catch(() => null);
    return {
      // Only what the customer's PDF prints. No floor rates, costs, approval notes, old revisions or lead record.
      quote: this.publicQuoteShape({ ...quote, lines: await linesWithPhotosOfToday(this.prisma, quote.lines) }),
      settings: settings ? {
        companyName: settings.companyName,
        logoUrl: settings.logoUrl,
        companyAddress: settings.companyAddress,
        gstNumber: settings.gstNumber,
        website: settings.website,
        quotationTitle: settings.quotationTitle,
        documentTagline: settings.documentTagline,
        defaultTerms: settings.defaultTerms,
        bankDetails: settings.bankDetails,
        documentFooter: settings.documentFooter,
        supportPhone: settings.supportPhone,
        supportEmail: settings.supportEmail,
        selectionCoverImage: (settings as any).selectionCoverImage || '/brand/showroom-front.jpg',
        quoteBrandSelectionMode: (settings as any).quoteBrandSelectionMode || 'all',
        quoteBrandIds: Array.isArray((settings as any).quoteBrandIds) ? (settings as any).quoteBrandIds : [],
        tileQuoteBrandSelectionMode: (settings as any).tileQuoteBrandSelectionMode || (settings as any).quoteBrandSelectionMode || 'all',
        tileQuoteBrandIds: Array.isArray((settings as any).tileQuoteBrandIds) ? (settings as any).tileQuoteBrandIds : (Array.isArray((settings as any).quoteBrandIds) ? (settings as any).quoteBrandIds : []),
        cpSanitaryQuoteBrandSelectionMode: (settings as any).cpSanitaryQuoteBrandSelectionMode || (settings as any).quoteBrandSelectionMode || 'all',
        cpSanitaryQuoteBrandIds: Array.isArray((settings as any).cpSanitaryQuoteBrandIds) ? (settings as any).cpSanitaryQuoteBrandIds : (Array.isArray((settings as any).quoteBrandIds) ? (settings as any).quoteBrandIds : []),
      } : {},
      brands,
      share: { id: share.id, expiresAt: share.expiresAt, allowDownload: share.allowDownload },
    };
  }

  /**
   * Generic status call kept for older callers. It moves a quote only where a
   * person may move it by hand; every other status is reached by its own action
   * (approve, order, revise, close remaining, cancel) so the rules behind it run.
   */
  async updateStatus(id: string, status: string, actorUserId?: string, reason?: string): Promise<any> {
    if (!QUOTE_STATUSES.includes(status)) {
      throw new BadRequestException(`Invalid status: ${status}`);
    }
    const current = await this.findById(id);
    if (current.status === status) return current;
    if (status === 'sent') return this.sendQuote(id, actorUserId);
    if (status === 'lost') return this.markQuoteLost(id, reason || '', actorUserId || current.ownerId);
    if (status === 'expired') return this.expireQuote(id, actorUserId || current.ownerId);
    if (status === 'customer_followup') {
      if (!['draft', 'approved', 'sent'].includes(current.status)) throw new BadRequestException(`A ${current.status.replace(/_/g, ' ')} quote cannot be moved to customer follow-up.`);
      this.ensureCommercialReady(current, 'marking the quote for customer follow-up');
      await this.assertWithinValidity(current, 'follow up this quote');
      const next = await this.prisma.quote.update({ where: { id }, data: { status, updatedAt: new Date() }, include: quoteInclude } as any) as any;
      await this.audit(actorUserId || next.ownerId, 'quote.status', id, `Quote moved to customer follow-up`, { from: current.status, status });
      return next;
    }
    const howTo: Record<string, string> = {
      approved: 'The owner approves it from Approvals.',
      pending_approval: 'Saving a price below the floor rate, or a discount above the limit in Settings, asks for approval.',
      draft: 'Save the quote.',
      incomplete_pricing: 'Save the quote as a draft.',
      confirmed: 'Create a sales order from it.',
      partially_ordered: 'Create a sales order for part of it.',
      won: 'Create a sales order from it.',
      superseded: 'Save a revision.',
      closed: 'Use Close remaining.',
      cancelled: 'Use Cancel quote.',
    };
    throw new BadRequestException(`A quote cannot be set to ${status.replace(/_/g, ' ')} directly. ${howTo[status] || ''}`.trim());
  }

  /** The valid-until date has passed: true from the day after it. */
  private isPastValidity(quote: any, now = new Date()) {
    const until = quote?.validUntil ? new Date(quote.validUntil) : null;
    return Boolean(until && !Number.isNaN(until.getTime()) && until.getTime() < now.getTime());
  }

  /** Settings switch "Expire quotes after their valid-until date". Off (default): no expiry rule runs anywhere. */
  async quoteExpiryEnabled(tx?: any): Promise<boolean> {
    const settings = await (tx || this.prisma).appSetting.findFirst({ orderBy: { updatedAt: 'desc' }, select: { quoteExpiryEnabled: true } });
    return settings?.quoteExpiryEnabled === true;
  }

  private async assertWithinValidity(quote: any, action: string) {
    if (!(await this.quoteExpiryEnabled())) return;
    if (quote?.status === 'expired' || this.isPastValidity(quote)) {
      const until = quote?.validUntil ? new Date(quote.validUntil).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
      throw new BadRequestException({
        message: `Cannot ${action}: this quote was valid until ${until || 'an earlier date'}.`,
        code: 'QUOTE_EXPIRED',
        remediation: 'Open the quote, check the prices, set a new valid-until date and save it. Then try again.',
      });
    }
  }

  /** Marks an open quote expired once its valid-until date has passed. Quotes with an order are left alone. */
  private async expireQuoteTx(tx: any, quote: any, actorUserId: string) {
    if (!EXPIRABLE_QUOTE_STATUSES.includes(quote.status) || quote.supersededByQuoteId) return null;
    const [orders, orderedLines] = await Promise.all([
      tx.salesOrder.count({ where: { quoteId: quote.id, status: { not: 'cancelled' } } }),
      tx.quoteLine.count({ where: { quoteId: quote.id, orderedQuantity: { gt: 0 } } }),
    ]);
    if (orders || orderedLines) return null;
    const claimed = await tx.quote.updateMany({ where: { id: quote.id, status: quote.status }, data: { status: 'expired', updatedAt: new Date() } });
    if (claimed.count !== 1) return null;
    await this.releaseReservationsTx(tx, quote.id, 'Quote passed its valid-until date', actorUserId);
    await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'quote.expire', entityType: 'Quote', entityId: quote.id, summary: `${quote.quoteNumber} passed its valid-until date`, metadata: { previousStatus: quote.status, validUntil: quote.validUntil } } });
    return true;
  }

  /** Expires one quote by hand (the old status call). */
  async expireQuote(id: string, actorUserId: string) {
    const quote = await this.findById(id);
    if (!EXPIRABLE_QUOTE_STATUSES.includes(quote.status)) throw new BadRequestException(`A ${quote.status.replace(/_/g, ' ')} quote cannot be marked expired.`);
    const done = await this.prisma.$transaction((tx) => this.expireQuoteTx(tx, quote, actorUserId), { timeout: 15000 });
    if (!done) throw new BadRequestException('This quote has an order, so it cannot expire. Close the remaining quantity instead.');
    return this.findById(id);
  }

  /**
   * Read-time expiry: an open quote whose valid-until date has passed is marked
   * expired when it is opened, so no screen offers to send or order it.
   */
  async expireIfPastValidity(quote: any) {
    if (!quote || !EXPIRABLE_QUOTE_STATUSES.includes(quote.status) || !this.isPastValidity(quote)) return quote;
    if (!(await this.quoteExpiryEnabled())) return quote;
    const done = await this.prisma.$transaction((tx) => this.expireQuoteTx(tx, quote, 'system'), { timeout: 15000 }).catch(() => null);
    return done ? this.findById(quote.id) : quote;
  }

  /**
   * Sweep for the background worker: expires every open quote whose valid-until
   * date has passed. Safe to run often; each quote is claimed once.
   */
  async expireOverdueQuotes(limit = 200) {
    if (!(await this.quoteExpiryEnabled())) return { checked: 0, expired: 0, disabled: true };
    const due = await this.prisma.quote.findMany({
      where: { status: { in: EXPIRABLE_QUOTE_STATUSES }, supersededByQuoteId: null, validUntil: { lt: new Date() } },
      orderBy: { validUntil: 'asc' },
      take: Math.min(Math.max(Math.trunc(Number(limit) || 200), 1), 1000),
    });
    let expired = 0;
    for (const quote of due) {
      const done = await this.prisma.$transaction((tx) => this.expireQuoteTx(tx, quote, 'system'), { timeout: 15000 }).catch(() => null);
      if (done) expired += 1;
    }
    return { checked: due.length, expired };
  }

  /** The customer said no. Needs a reason; a quote with a live order cannot be lost (cancel the order first). */
  async markQuoteLost(id: string, reasonInput: string, actorUserId: string) {
    const given = await readReason(this.prisma, 'quote_lost', reasonInput, { missing: 'Enter why the customer did not go ahead.' });
    const reason = given.text;
    const quote = await this.findById(id);
    if (CLOSED_QUOTE_STATUSES.includes(quote.status) || quote.supersededByQuoteId) throw new BadRequestException(`This quote is already ${quote.supersededByQuoteId ? 'replaced by a newer version' : quote.status.replace(/_/g, ' ')}.`);
    const updated = await this.prisma.$transaction(async (tx) => {
      // Locks the quote and reads it again: pressed twice, the second press finds it lost already.
      const claimed = await tx.quote.updateMany({ where: { id, status: { notIn: CLOSED_QUOTE_STATUSES } }, data: { updatedAt: new Date() } });
      if (!claimed.count) throw new BadRequestException('This quote was already closed. Refresh the page.');
      const family = await this.quoteFamilyTx(tx, id);
      const liveOrders = await tx.salesOrder.count({ where: { quoteId: { in: family.ids }, status: { not: 'cancelled' } } });
      if (liveOrders) throw new BadRequestException('This quote has an order. Cancel the order first, or use Close remaining for what was not ordered.');
      const next = await tx.quote.update({
        where: { id },
        data: { status: 'lost', approval: { ...((quote.approval as any) || {}), lost: { reason, at: new Date().toISOString(), by: actorUserId } }, updatedAt: new Date() },
        include: quoteInclude,
      } as any) as any;
      await this.releaseReservationsTx(tx, id, `Quote lost: ${reason}`, actorUserId);
      const [otherLiveOrders, otherOpenQuotes] = await Promise.all([
        tx.salesOrder.count({ where: { leadId: quote.leadId, status: { not: 'cancelled' } } }),
        tx.quote.count({ where: { leadId: quote.leadId, id: { notIn: family.ids }, supersededByQuoteId: null, status: { notIn: CLOSED_QUOTE_STATUSES } } }),
      ]);
      if (!otherLiveOrders && !otherOpenQuotes) await tx.lead.update({ where: { id: quote.leadId }, data: { stage: 'lost', updatedAt: new Date(), lastContactAt: new Date() } });
      await tx.activity.create({ data: { id: ulid(), leadId: quote.leadId, quoteId: id, userId: actorUserId, type: 'quote_lost', message: `${quote.quoteNumber} marked lost: ${reason}` } });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'quote.lost', entityType: 'Quote', entityId: id, summary: `Marked ${quote.quoteNumber} lost`, metadata: { reason, previousStatus: quote.status } } });
      await saveReasonUse(tx, given, { entityType: 'Quote', entityId: id, actorUserId, amount: Number(quote.commercialTotal || 0) });
      return next;
    }, { timeout: 15000 });
    return updated;
  }

  /** Send is for an open offer only. It used to turn lost, cancelled, replaced and ordered quotes back into sent ones (Dec 2026). */
  private assertCanBeSent(quote: any) {
    if (quote.supersededByQuoteId || quote.status === 'superseded') throw new BadRequestException('A newer version replaced this quote. Open the current version and send that one.');
    if (['lost', 'cancelled', 'closed', 'won'].includes(quote.status)) throw new BadRequestException(`This quote is ${quote.status}, so it cannot be sent. Start a new quote if the customer comes back.`);
    if (['confirmed', 'partially_ordered'].includes(quote.status)) throw new BadRequestException('This quote already has an order, so it cannot be marked as sent.');
  }

  async sendQuote(id: string, actorUserId?: string): Promise<any> {
    const quote = await this.findById(id);
    this.assertCanBeSent(quote);
    this.ensureCommercialReady(quote, 'sending this quote');
    await this.assertWithinValidity(quote, 'send this quote');
    // Claims the quote as it was read: marked lost, cancelled or ordered in between, it stays that way.
    const claimed = await this.prisma.quote.updateMany({ where: { id, status: quote.status, supersededByQuoteId: null }, data: { updatedAt: new Date() } });
    if (claimed.count !== 1) throw new BadRequestException('This quote was changed at the same moment. Reload the page to see its status.');
    const sent = await this.prisma.quote.update({
      where: { id },
      data: { status: 'sent', approvalStatus: quote.approvalStatus === 'pending' ? 'approved' : quote.approvalStatus, sentAt: new Date() },
      include: quoteInclude,
    } as any) as any;
    await this.audit(actorUserId || sent.ownerId, 'quote.send', id, `Sent ${sent.quoteNumber}`, {});
    await this.notifications.create({
      title: 'Quote PDF ready for follow-up',
      message: `${sent.quoteNumber} has been marked sent. Continue customer follow-up from CRM.`,
      type: 'quote_sent',
      entityType: 'Quote',
      entityId: sent.id,
      href: `/dashboard/leads/${sent.leadId}`,
      targetUserId: sent.ownerId,
      metadata: { pdfUrl: `/api/pdf/quote/${sent.id}` },
    });
    return sent;
  }

  async confirmQuote(id: string, actorUserId: string) {
    const quote = await this.findByIdWithRelations(id);
    this.ensureCommercialReady(quote, 'confirming this quote');
    const existingOrder = await this.prisma.salesOrder.findFirst({ where: { quoteId: id } }).catch(() => null);
    if (!existingOrder) {
      throw new BadRequestException('Final confirmation must create a Sales Order with payment details. Use createSalesOrderFromQuote instead.');
    }
    const confirmed = await this.prisma.quote.update({
      where: { id },
      data: {
        status: 'confirmed',
        approvalStatus: quote.approvalStatus === 'pending' ? 'approved' : quote.approvalStatus,
        confirmedAt: quote.confirmedAt || new Date(),
        updatedAt: new Date(),
      },
      include: quoteInclude,
    } as any) as any;
    await this.audit(actorUserId, 'quote.confirm', id, `Confirmed ${quote.quoteNumber}`, { salesOrderId: existingOrder.id });
    return confirmed;
  }

  /** Credit room shown on the direct order desk before choosing Credit. */
  async customerCreditPosition(customerId: string) {
    const id = String(customerId || '').trim();
    if (!id) throw new BadRequestException('Select a customer.');
    return customerCreditPositionTx(this.prisma, id);
  }

  async createSalesOrderFromQuote(input: CreateSalesOrderInput, actorUserId: string) {
    const quote = await this.findByIdWithRelations(input.quoteId);
    this.ensureCommercialReady(quote, 'converting this quote to a sales order');
    if (quote.approvalStatus === 'pending') {
      throw new BadRequestException('Owner approval is required for the price on this quote before it can become an order.');
    }
    if (['closed', 'lost', 'superseded', 'cancelled'].includes(quote.status)) {
      throw new BadRequestException(`This quote is ${quote.status} and cannot create another sales order.`);
    }
    // An offer past its valid-until date is re-validated (new date saved) before it is ordered.
    await this.assertWithinValidity(quote, 'convert this quote to a sales order');

    const paymentMode = String(input.paymentMode || '').toLowerCase() === 'credit' ? 'credit' : 'cash';
    const idempotencyKey = String(input.idempotencyKey || ulid()).trim();
    const requestedSelections = this.normalizeOrderSelections(input.lines);

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const existing = await tx.salesOrder.findUnique({ where: { idempotencyKey } });
          if (existing) return { ...existing, advanceWaiting: await this.paymentRequests.waitingOnOrderTx(tx, existing.id) };

          const latestQuote = await tx.quote.findUnique({ where: { id: quote.id }, include: quoteInclude } as any) as any;
          if (!latestQuote) throw new NotFoundException('Quote not found');
          if (latestQuote.approvalStatus === 'pending') throw new BadRequestException('Owner approval is required before creating an order.');
          // The order is made out to the quote's bill-to unless the person creating it changed it.
          const requestedBillTo = await resolveBillToTx(tx, latestQuote.customerId, (input as any).billTo);
          const orderBillTo: any = requestedBillTo !== undefined ? requestedBillTo : (latestQuote.billTo || null);
          const architect = latestQuote.architectId ? { id: latestQuote.architectId, name: latestQuote.architectName || latestQuote.architect?.name || 'Architect' } : null;
          const commission = architect ? readCommissionChoice(input, architect.name) : null;

          let quoteLines = await tx.quoteLine.findMany({ where: { quoteId: quote.id }, orderBy: { lineNo: 'asc' } });
          if (!quoteLines.length) {
            const historicalLines = await this.assertQuoteLines(latestQuote.lines, 'creating a sales order');
            const priced = priceQuoteLines(historicalLines, this.quoteDiscountForQuote(latestQuote), { requireMrp: true });
            await this.syncQuoteLinesTx(tx, latestQuote, priced.lines);
            quoteLines = await tx.quoteLine.findMany({ where: { quoteId: quote.id }, orderBy: { lineNo: 'asc' } });
          }

          const selected = this.selectOrderLines(latestQuote, quoteLines as any[], requestedSelections);
          await this.assertOneOffStockTx(tx, selected.items.map((item: any) => ({ productId: item.quoteLine.productId, qty: item.quantity })));
          await this.assertTileUnitsTx(tx, selected.items.map((item: any) => ({ productId: item.quoteLine.productId, unit: item.quoteLine.unit })));
          const commercial = priceQuoteLines(selected.lines, { mode: 'FIXED_AMOUNT', value: 0 }, { requireMrp: true, preserveAllocatedDiscount: true });
          // The first order from a quote carries its freight, loading and unloading; later ones do not repeat them.
          const carriedBy = await this.chargesCarriedBy(tx, latestQuote.id);
          const { charges, total: chargesTotal } = parseCharges(carriedBy ? [] : latestQuote.charges);
          const totalAmount = addMoney(commercial.totals.grandTotal, chargesTotal);
          const advanceAmount = paymentMode === 'cash' ? Number(input.advanceAmount || 0) : 0;
          if (!Number.isFinite(advanceAmount) || advanceAmount < 0 || advanceAmount > totalAmount) {
            throw new BadRequestException('Advance amount must be between zero and the selected order total.');
          }
          const useAdvance = readUseAdvance(input, advanceAmount, totalAmount);
          if (paymentMode === 'credit') {
            await assertCustomerCreditAvailableTx(tx, latestQuote.customerId, totalAmount, useAdvance);
          }
          const advance = readAdvance(input, advanceAmount);
          // An advance that must be confirmed first is not counted on the order until it is.
          const countedAdvance = advanceAmount > 0 && await this.paymentRequests.waitsTx(tx, advance.paymentMode, actorUserId) ? 0 : advanceAmount;
          const paymentStatus = paymentMode === 'credit' ? 'credit' : countedAdvance >= totalAmount ? 'paid' : countedAdvance > 0 ? 'advance' : 'pending_cash';
          const salesOrderId = ulid();
          const orderNumber = await nextDocumentNumber(tx as any, 'sales_order', 'SO', new Date(), {
            existingNumbers: highestNumber(tx, 'SalesOrder', 'orderNumber'),
          });

          for (const item of selected.items) {
            const updated = await tx.quoteLine.updateMany({
              where: { id: item.quoteLine.id, orderedQuantity: Number(item.quoteLine.orderedQuantity || 0) },
              data: {
                orderedQuantity: tidyQuantity(Number(item.quoteLine.orderedQuantity || 0) + item.quantity),
                status: tidyQuantity(Number(item.quoteLine.orderedQuantity || 0) + item.quantity) >= Number(item.quoteLine.quantity || 0)
                  ? 'fully_ordered'
                  : 'partially_ordered',
                updatedAt: new Date(),
              },
            });
            if (updated.count !== 1) throw new BadRequestException('Quote quantities changed while this order was being created. Review the remaining balance and try again.');
          }

          const salesOrder = await tx.salesOrder.create({
            data: {
              id: salesOrderId,
              orderNumber,
              quoteId: latestQuote.id,
              idempotencyKey,
              leadId: latestQuote.leadId,
              customerId: latestQuote.customerId,
              ownerId: latestQuote.ownerId,
              billTo: orderBillTo || Prisma.DbNull,
              architectId: architect?.id || null, architectName: architect?.name || null,
              deliverComplete: Boolean(input.deliverComplete),
              status: 'open',
              paymentMode,
              paymentStatus,
              paymentTerms: String(input.paymentTerms || (paymentMode === 'credit' ? 'Net 30' : 'Cash on order')).trim(),
              promisedDate: input.promisedDate ? new Date(input.promisedDate) : new Date(Date.now() + 86400000),
              advanceAmount: countedAdvance,
              charges,
              chargesTotal,
              totalAmount,
              quoteDiscountMode: commercial.quoteDiscountMode,
              quoteDiscountValue: commercial.quoteDiscountValue,
              pricingVersion: RETAIL_LADDER_VERSION,
              lines: commercial.lines,
              notes: input.notes || '',
              documents: {
                quotePdfUrl: `/api/pdf/quote/${latestQuote.id}`,
                salesOrderPdfUrl: `/api/pdf/order/${salesOrderId}`,
                quotePdf: { url: `/api/pdf/quote/${latestQuote.id}`, status: 'generated_on_request', checkedAt: new Date().toISOString() },
                salesOrderPdf: { url: `/api/pdf/order/${salesOrderId}`, status: 'generated_on_request', checkedAt: new Date().toISOString() },
                pricing: commercial.totals,
                ...(chargesTotal > 0 ? { quoteChargesTaken: true } : {}),
                generatedAt: new Date().toISOString(),
              },
              updatedAt: new Date(),
            },
          });

          await this.syncSalesOrderLinesTx(tx, { quote: latestQuote, salesOrder, lines: commercial.lines });
          const salesOrderLines = await tx.salesOrderLine.findMany({ where: { salesOrderId } });
          await this.createReservationsForSalesOrder(tx, { quote: latestQuote, salesOrder, lines: commercial.lines, salesOrderLines, actorUserId });
          // "Take N from SO/…": held stock moves from other orders to this one, in this same transaction.
          await takeStockForNewOrderTx(tx, { salesOrder, takeFrom: input.takeFrom, reason: input.takeFromReason, actorUserId, idempotencyKey });
          await this.syncSalesOrderLinesTx(tx, { quote: latestQuote, salesOrder, lines: commercial.lines });
          if (architect && commission) await saveCommissionTx(tx, { salesOrderId, architect, choice: commission, kind: 'set', reason: 'Set when the order was confirmed', actorUserId });
          await tx.dispatchJob.create({
            data: {
              id: ulid(),
              quoteId: latestQuote.id,
              salesOrderId: salesOrder.id,
              customerId: latestQuote.customerId,
              siteAddress: latestQuote.customer?.siteAddress || '',
              status: 'pending',
              dueDate: salesOrder.promisedDate || new Date(Date.now() + 86400000),
              ownerId: latestQuote.ownerId,
              updatedAt: new Date(),
            },
          });
          await this.ensureSalesOrderDocumentsTx(tx, latestQuote, salesOrder, actorUserId);

          // An advance is real money, so it enters the customer ledger as an
          // unapplied receipt. A credit order creates no zero-value receipt;
          // it becomes receivable only when dispatched value is invoiced.
          if (advanceAmount > 0) {
            await this.paymentRequests.takeTx(tx, {
              customerId: salesOrder.customerId,
              salesOrderId: salesOrder.id,
              ...advance,
              amount: advanceAmount,
              notes: `Advance received during ${orderNumber} conversion.`,
              autoAllocate: false,
              idempotencyKey: `sales-order-advance:${salesOrder.id}`,
            }, actorUserId);
          }
          const paid = await this.useAdvanceTx(tx, salesOrder, useAdvance, actorUserId);

          const refreshedLines = await tx.quoteLine.findMany({ where: { quoteId: latestQuote.id } });
          const isFullyOrdered = refreshedLines.every((line: any) => Number(line.orderedQuantity || 0) + Number(line.closedQuantity || 0) >= Number(line.quantity || 0));
          await tx.quote.update({
            where: { id: latestQuote.id },
            data: {
              status: isFullyOrdered ? 'confirmed' : 'partially_ordered',
              confirmedAt: latestQuote.confirmedAt || new Date(),
              updatedAt: new Date(),
            },
          });
          await tx.lead.updateMany({ where: { id: latestQuote.leadId }, data: { stage: 'won', updatedAt: new Date(), lastContactAt: new Date() } });
          await tx.leadIntent.updateMany({
            where: { quoteId: latestQuote.id, salesOrderId: null },
            data: { status: 'converted', salesOrderId: salesOrder.id, updatedAt: new Date() },
          });
          await this.createPurchaseDemandForSalesOrderTx(tx, { quote: latestQuote, salesOrder, lines: commercial.lines });
          await tx.activity.create({
            data: {
              id: ulid(), leadId: latestQuote.leadId, quoteId: latestQuote.id, userId: actorUserId,
              type: 'sales_order_created', message: `${salesOrder.orderNumber} created for selected quote quantities as ${paymentMode.toUpperCase()} (${paymentStatus}).`,
            },
          });
          await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'sales_order.create', entityType: 'SalesOrder', entityId: salesOrder.id,
            summary: `Created ${salesOrder.orderNumber} from ${latestQuote.quoteNumber}${orderBillTo ? ` in the name of ${billToName(orderBillTo, latestQuote.customer)}` : ''}`,
            metadata: JSON.parse(JSON.stringify({ salesOrderId: salesOrder.id, quoteId: latestQuote.id, quoteNumber: latestQuote.quoteNumber, customerId: latestQuote.customerId, paymentMode, totalAmount, billTo: orderBillTo, billToChangedFromQuote: requestedBillTo !== undefined && !sameBillTo(latestQuote.billTo, requestedBillTo) })) } });
          await tx.notification.createMany({
            data: [
              { id: ulid(), title: 'Sales order created', message: `${salesOrder.orderNumber} created from ${latestQuote.quoteNumber}.`, type: 'sales_order_created', entityType: 'SalesOrder', entityId: salesOrder.id, href: '/dashboard/orders', targetRole: 'owner', metadata: { quoteId: latestQuote.id, salesOrderId: salesOrder.id, paymentMode, paymentStatus, totalAmount, salesOrderPdfUrl: `/api/pdf/order/${salesOrder.id}` } },
              { id: ulid(), title: 'Sales order ready for dispatch', message: `${salesOrder.orderNumber} has its own dispatch job and reservations.`, type: 'dispatch_ready', entityType: 'SalesOrder', entityId: salesOrder.id, href: '/dashboard/dispatch', targetRole: 'dispatch_ops', metadata: { quoteId: latestQuote.id, salesOrderId: salesOrder.id, salesOrderPdfUrl: `/api/pdf/order/${salesOrder.id}` } },
            ],
          });
          return { ...salesOrder, ...paid, advanceWaiting: advanceAmount - countedAdvance, advanceUsed: useAdvance };
        }, { timeout: 20000, isolationLevel: 'Serializable' as any });
      } catch (error: any) {
        if ((error?.code === 'P2034' || error?.code === 'P2002') && attempt < 2) continue;
        throw error;
      }
    }
    throw new BadRequestException('Could not safely create this sales order. Review remaining quote quantities and try again.');
  }

  /** Counts the customer's held advance for an order being made, in its own transaction. Replies with what changed on the order. */
  private async useAdvanceTx(tx: any, order: { id: string; orderNumber: string; customerId: string }, amount: number, actorUserId: string) {
    if (!(amount > 0)) return {};
    const parts = await this.customerAdvances.useTx(tx, { customerId: order.customerId, order, amount }, actorUserId);
    await this.customerAdvances.usedAuditTx(tx, order, amount, parts, actorUserId);
    return tx.salesOrder.findUnique({ where: { id: order.id }, select: { paymentStatus: true, advanceAmount: true } });
  }

  /** The live order of this quote (any version) that already carries its charges: { id, orderNumber } or null. */
  private async chargesCarriedBy(tx: any, quoteId: string): Promise<{ id: string; orderNumber: string } | null> {
    const family = await this.quoteFamilyTx(tx, quoteId);
    return tx.salesOrder.findFirst({
      where: { quoteId: { in: family.ids }, status: { not: 'cancelled' }, documents: { path: ['quoteChargesTaken'], equals: true } },
      select: { id: true, orderNumber: true }, orderBy: { createdAt: 'asc' },
    });
  }

  /** `counter`: a sale over the counter, inside the transaction that also takes the money and hands the goods over. `batches`: by line key, the batches scanned (base units). */
  async createDirectSalesOrder(input: CreateDirectSalesOrderInput, actorUserId: string, actorRole = '', counter?: { tx: any; leadId?: string | null; batches?: Map<string, Array<{ lotId: string; quantity: number }>> }) {
    const db: any = counter?.tx || this.prisma;
    const customerId = String(input.customerId || '').trim();
    if (!counter) refuseWalkIn(customerId);
    const ownerId = String(input.ownerId || '').trim();
    if (!customerId) throw new BadRequestException('Select a customer.');
    if (!ownerId) throw new BadRequestException('Select the responsible sales user.');
    const [customer, owner] = await Promise.all([
      db.customer.findUnique({ where: { id: customerId } }),
      db.user.findUnique({ where: { id: ownerId } }),
    ]);
    if (!customer) throw new NotFoundException('Customer not found.');
    // At the counter the person selling is on the sale, whatever their role.
    if (!owner || !owner.active || (!counter && !['sales', 'sales_manager', 'owner', 'admin'].includes(owner.role))) {
      throw new BadRequestException('Select an active sales user.');
    }
    // Same rules as a quote: Product Master MRP and unit, GST added on top,
    // or a bill without GST (every line at 0%), chosen for the whole order.
    const taxMode = String((input as any).taxMode || '').toLowerCase() === 'non_gst' ? 'non_gst' : 'gst';
    const asserted = this.withTaxTreatment(
      await this.persistQuoteLineImages(await this.assertQuoteLines(input.lines, 'creating a direct sales order', true)),
      'EXCLUSIVE',
    ).map((line: any) => ({
      ...line,
      taxMode,
      // A typed 0% stays 0%; only an empty GST box falls back to 18%, the same as a quote.
      taxRate: taxMode === 'non_gst' ? 0 : lineGstRate(line),
    }));
    const commercial = priceQuoteLines(asserted, 0, { requireMrp: true });
    // A below-floor rate needs the owner's approval on a quote. A direct order
    // has no approval step, so only the owner or an admin may place one.
    await this.applyDiscountLimit(commercial);
    const floorOverride = Boolean(commercial.requiresApproval);
    if (floorOverride && !['owner', 'admin'].includes(String(actorRole))) {
      const breach = commercial.floorBreaches?.[0];
      if (!breach) throw new BadRequestException(`The discount is ${commercial.totalDiscountPercent}% off MRP, above the ${commercial.discountLimitPercent}% limit in Settings. Reduce it, or make a quote so the owner can approve it.`);
      throw new BadRequestException(`${breach?.sku || 'A line'} is below the owner floor rate${breach ? ` (₹${Number(breach.floorPriceInclusive).toFixed(2)})` : ''}. Raise the rate, or make a quote so the owner can approve it.`);
    }
    // One key per line, unique within the order, written into the line itself so
    // the order line, its stock reservation and any purchase shortfall all match.
    const usedKeys = new Set<string>();
    const lines = this.withMrpConfirmation(commercial.lines, actorUserId).map((line: any, index: number) => {
      const base = String(line.lineKey || this.quoteLineKey(line, index)).trim() || `line:${index + 1}`;
      let lineKey = base;
      for (let n = 2; usedKeys.has(lineKey); n += 1) lineKey = `${base}#${n}`;
      usedKeys.add(lineKey);
      return { ...line, lineKey };
    });
    if (commercial.totals.grandTotal <= 0) throw new BadRequestException('A direct sales order must have a positive value.');
    const paymentMode = String(input.paymentMode || '').toLowerCase() === 'credit' ? 'credit' : 'cash';
    const advanceAmount = paymentMode === 'cash' ? Number(input.advanceAmount || 0) : 0;
    const { charges, total: chargesTotal } = parseCharges(input.charges);
    const totalAmount = addMoney(commercial.totals.grandTotal, chargesTotal);
    if (!Number.isFinite(advanceAmount) || advanceAmount < 0 || advanceAmount > totalAmount) {
      throw new BadRequestException('Advance amount must be between zero and the order total.');
    }
    const useAdvance = readUseAdvance(input, advanceAmount, totalAmount);
    const advance = readAdvance(input, advanceAmount);
    const idempotencyKey = String(input.idempotencyKey || ulid()).trim();
    const consulting = counter ? null : await this.resolveConsultingArchitect(input.architectId);
    const architect = consulting ? { id: consulting.id, name: consulting.name } : null;
    const commission = architect ? readCommissionChoice(input, architect.name) : null;
    // Who the order is made out to (null = the customer).
    const directBillTo: any = (await resolveBillToTx(db, customerId, (input as any).billTo)) || null;
    const saved = <T>(work: (tx: any) => Promise<T>): Promise<T> => (counter ? work(counter.tx) : this.prisma.$transaction(work, { isolationLevel: 'Serializable', timeout: 30000 }));

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await saved(async (tx) => {
          const existing = await tx.salesOrder.findUnique({ where: { idempotencyKey } });
          if (existing) return { ...existing, advanceWaiting: await this.paymentRequests.waitingOnOrderTx(tx, existing.id) };
          await this.assertOneOffStockTx(tx, lines);
          await this.assertTileUnitsTx(tx, lines);
          if (paymentMode === 'credit') {
            await assertCustomerCreditAvailableTx(tx, customerId, totalAmount, useAdvance);
          }
          const lead = counter?.leadId ? { id: counter.leadId } : await tx.lead.create({
            data: {
              id: ulid(), customerId, ownerId, title: `${counter ? 'Counter sale' : 'Direct sales order'} for ${customer.name}`,
              source: counter ? 'Counter sale' : 'Direct sales order', stage: 'won', expectedValue: totalAmount,
              lastContactAt: new Date(), nextActionAt: new Date(Date.now() + 86400000), notes: 'Auto-created for a direct sales order without a quotation.', updatedAt: new Date(),
            },
          });
          const salesOrderId = ulid();
          const orderNumber = await nextDocumentNumber(tx as any, 'sales_order', 'SO', new Date(), {
            existingNumbers: highestNumber(tx, 'SalesOrder', 'orderNumber'),
          });
          // An advance that must be confirmed first is not counted on the order until it is.
          const countedAdvance = advanceAmount > 0 && await this.paymentRequests.waitsTx(tx, advance.paymentMode, actorUserId) ? 0 : advanceAmount;
          const paymentStatus = paymentMode === 'credit' ? 'credit' : countedAdvance >= totalAmount ? 'paid' : countedAdvance > 0 ? 'advance' : 'pending_cash';
          const salesOrder = await tx.salesOrder.create({
            data: {
              id: salesOrderId, orderNumber, quoteId: null, idempotencyKey, leadId: lead.id, customerId, ownerId, channel: counter ? 'counter' : 'order',
              billTo: directBillTo || Prisma.DbNull,
              architectId: architect?.id || null, architectName: architect?.name || null,
              deliverComplete: Boolean(input.deliverComplete),
              status: 'open', paymentMode, paymentStatus,
              paymentTerms: String(input.paymentTerms || (paymentMode === 'credit' ? 'Net 30' : 'Cash on order')).trim(),
              promisedDate: input.promisedDate ? new Date(input.promisedDate) : new Date(Date.now() + 86400000),
              advanceAmount: countedAdvance, charges, chargesTotal, totalAmount, lines, notes: String(input.notes || ''),
              quoteDiscountMode: commercial.quoteDiscountMode,
              quoteDiscountValue: commercial.quoteDiscountValue,
              pricingVersion: RETAIL_LADDER_VERSION,
              documents: { salesOrderPdfUrl: `/api/pdf/order/${salesOrderId}`, salesOrderPdf: { url: `/api/pdf/order/${salesOrderId}`, status: 'generated_on_request' }, pricing: commercial.totals, source: 'direct_order', taxMode },
              updatedAt: new Date(),
            },
          });
          const orderLines: any[] = [];
          for (const [index, line] of lines.entries()) {
            const lineKey = line.lineKey;
            orderLines.push(await tx.salesOrderLine.create({
              data: {
                id: ulid(), salesOrderId, quoteId: null, quoteLineId: null, lineKey, lineNo: index + 1,
                productId: line.productId || null, sku: String(line.sku || line.tileCode || `LINE-${index + 1}`),
                name: String(line.name || line.description || line.sku || `Line ${index + 1}`), category: String(line.category || 'Product'),
                brand: String(line.brand || ''), finish: line.finish || null, area: line.area || 'General Selection',
                unit: String(line.unit || line.inventoryUom || 'PC').toUpperCase(), orderedQuantity: Number(line.qty || line.quantity || 0),
                listPrice: 0, mrp: Number(line.mrpInclusive), mrpRateBasis: line.priceRateBasis || line.mrpRateBasis || line.rateBasis || null,
                mrpSource: line.mrpSource || 'direct_order', mrpConfirmedAt: new Date(), mrpConfirmedById: actorUserId,
                unitPrice: Number(line.specialRateExclusive || line.specialRateInclusive || 0), discountPercent: 0, taxRate: Number(line.taxRate || 0),
                taxableValue: Number(line.taxableValue || 0), taxAmount: Number(line.taxAmount || 0), grossLineTotal: Number(line.grossLineTotal || line.total || 0),
                pricingVersion: RETAIL_LADDER_VERSION,
                priceRateBasis: line.priceRateBasis || line.mrpRateBasis || line.rateBasis || null,
                mrpInclusive: Number(line.mrpInclusive),
                nrpMode: line.nrpMode,
                nrpInput: Number(line.nrpInput || 0),
                nrpInclusive: Number(line.nrpInclusive),
                nrpExclusive: Number(line.nrpExclusive),
                specialMode: line.specialMode || 'NONE',
                specialInput: Number(line.specialInput || 0),
                specialRateInclusive: Number(line.specialRateInclusive),
                specialRateExclusive: Number(line.specialRateExclusive),
                quoteDiscountMode: line.quoteDiscountMode || 'PERCENT',
                quoteDiscountValue: Number(line.quoteDiscountValue || 0),
                quoteDiscountAllocatedInclusive: Number(line.quoteDiscountAllocatedInclusive || 0),
                taxableValueInclusive: Number(line.taxableValue || 0),
                taxAmountInclusive: Number(line.taxAmount || 0),
                grossLineTotalInclusive: Number(line.grossLineTotal || line.total || 0),
                costSnapshot: null,
                costSnapshotSource: null,
                costSnapshotAt: null,
                lineTotal: Number(line.grossLineTotal || line.total || 0), status: 'open', isTileSpecial: this.isTileLine(line) && !line.productId,
                metadata: { snapshot: line, source: 'direct_order' }, updatedAt: new Date(),
              },
            }));
          }
          if (architect && commission) await saveCommissionTx(tx, { salesOrderId, architect, choice: commission, kind: 'set', reason: 'Set when the order was confirmed', actorUserId });
          const source = { id: null, ownerId, customerId, quoteNumber: 'Direct order' };
          await this.createReservationsForSalesOrder(tx, { quote: source, salesOrder, lines, salesOrderLines: orderLines, actorUserId, batches: counter?.batches });
          // "Take N from SO/…": held stock moves from other orders to this one, in this same transaction.
          await takeStockForNewOrderTx(tx, { salesOrder, takeFrom: input.takeFrom, reason: input.takeFromReason, actorUserId, idempotencyKey });
          await tx.dispatchJob.create({
            data: { id: ulid(), quoteId: null, salesOrderId, customerId, siteAddress: customer.siteAddress || '', status: 'pending', dueDate: salesOrder.promisedDate || new Date(Date.now() + 86400000), ownerId, updatedAt: new Date() },
          });
          await this.upsertDocumentJobTx(tx, { entityType: 'SalesOrder', entityId: salesOrderId, documentType: 'sales_order_pdf', url: `/api/pdf/order/${salesOrderId}`, actorUserId, metadata: { orderNumber, source: 'direct_order' } });
          if (advanceAmount > 0) {
            await this.paymentRequests.takeTx(tx, { customerId, salesOrderId, ...advance, amount: advanceAmount, notes: `Advance received for ${orderNumber}.`, autoAllocate: false, idempotencyKey: `sales-order-advance:${salesOrderId}` }, actorUserId);
          }
          const paid = await this.useAdvanceTx(tx, salesOrder, useAdvance, actorUserId);
          await this.createPurchaseDemandForSalesOrderTx(tx, { quote: source, salesOrder, lines });
          await tx.activity.create({ data: { id: ulid(), leadId: lead.id, quoteId: null, userId: actorUserId, type: 'sales_order_created', message: `${orderNumber} created directly and assigned to ${owner.name}.` } });
          if (!counter) await tx.notification.createMany({ data: [
            { id: ulid(), title: 'Direct sales order created', message: `${orderNumber} is assigned to you. Track fulfilment from the order register.`, type: 'sales_order_created', entityType: 'SalesOrder', entityId: salesOrderId, targetUserId: ownerId, href: `/dashboard/orders?search=${encodeURIComponent(orderNumber)}` },
            { id: ulid(), title: 'New direct order for fulfilment', message: `${orderNumber}. Review reserved and pending-inward quantities before dispatch.`, type: 'dispatch_ready', entityType: 'SalesOrder', entityId: salesOrderId, targetRole: 'dispatch_ops', href: `/dashboard/dispatch?search=${encodeURIComponent(orderNumber)}` },
          ] });
          await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'sales_order.direct_create', entityType: 'SalesOrder', entityId: salesOrderId, summary: `Created direct order ${orderNumber}${directBillTo ? ` in the name of ${directBillTo.name}` : ''}`, metadata: { salesOrderId, customerId, ownerId, totalAmount, taxTreatment: 'EXCLUSIVE', taxMode, billTo: directBillTo, ...(floorOverride ? { belowFloorApprovedBy: actorUserId, floorBreaches: commercial.floorBreaches } : {}) } } });
          return { ...salesOrder, ...paid, advanceWaiting: advanceAmount - countedAdvance, advanceUsed: useAdvance };
        });
      } catch (error: any) {
        if (!counter && (error?.code === 'P2034' || error?.code === 'P2002') && attempt < 2) continue;
        throw error;
      }
    }
    throw new BadRequestException('Could not safely create this direct sales order. Review the customer credit and submit again.');
  }

  private async syncQuoteLinesTx(tx: any, quote: any, lines: any[]) {
    for (const [index, line] of this.normalizeLines(lines).entries()) {
      const key = this.quoteLineKey(line, index);
      const quantity = storedQuantity(line);
      const mrpInclusive = line.mrpInclusive == null ? null : Number(line.mrpInclusive);
      const nrpInclusive = line.nrpInclusive == null ? null : Number(line.nrpInclusive);
      const specialRateInclusive = line.specialRateInclusive == null ? null : Number(line.specialRateInclusive);
      const unitPrice = Number(line.specialRateExclusive ?? line.specialRateInclusive ?? 0);
      const taxRate = Number(line.taxRate ?? 18);
      const taxableValue = Number(line.taxableValue ?? quantity * unitPrice);
      const taxAmount = Number(line.taxAmount ?? 0);
      const grossLineTotal = Number(line.grossLineTotal ?? line.total ?? taxableValue + taxAmount);
      const pricing = { pricingVersion: RETAIL_LADDER_VERSION, mrpInclusive, nrpInclusive, specialRateInclusive, unitPrice, taxRate, taxableValue, taxAmount, grossLineTotal };
      await tx.quoteLine.upsert({
        where: { quoteId_lineKey: { quoteId: quote.id, lineKey: key } },
        update: {
          lineNo: index + 1,
          productId: line.productId || null,
          sku: String(line.sku || line.tileCode || line.productId || `LINE-${index + 1}`),
          name: String(line.name || line.description || line.sku || `Line ${index + 1}`),
          category: String(line.category || (this.isTileLine(line) ? 'Tiles' : 'Product')),
          brand: String(line.brand || ''),
          finish: line.finish || line.tileSize || line.dimensions || null,
          area: line.area || line.room || line.section || null,
          unit: String(line.unit || line.uom || 'PC').toUpperCase(),
          quantity,
          listPrice: 0,
          mrp: mrpInclusive,
          mrpRateBasis: line.priceRateBasis || line.mrpRateBasis || line.rateBasis || null,
          mrpSource: line.mrpSource || 'quote_entry',
          mrpConfirmedAt: line.mrpConfirmedAt ? new Date(line.mrpConfirmedAt) : null,
          mrpConfirmedById: line.mrpConfirmedById || null,
          unitPrice,
          discountPercent: 0,
          taxRate,
          taxableValue,
          taxAmount,
          grossLineTotal,
          lineTotal: grossLineTotal,
          pricingVersion: RETAIL_LADDER_VERSION,
          priceRateBasis: line.priceRateBasis || line.mrpRateBasis || line.rateBasis || null,
          mrpInclusive,
          nrpMode: line.nrpMode || null,
          nrpInput: line.nrpInput == null ? null : Number(line.nrpInput),
          nrpInclusive,
          nrpExclusive: line.nrpExclusive == null ? null : Number(line.nrpExclusive),
          specialMode: line.specialMode || 'NONE',
          specialInput: line.specialInput == null ? null : Number(line.specialInput),
          specialRateInclusive,
          specialRateExclusive: line.specialRateExclusive == null ? null : Number(line.specialRateExclusive),
          quoteDiscountMode: line.quoteDiscountMode || 'PERCENT',
          quoteDiscountValue: Number(line.quoteDiscountValue || 0),
          quoteDiscountAllocatedInclusive: Number(line.quoteDiscountAllocatedInclusive || 0),
          taxableValueInclusive: taxableValue,
          taxAmountInclusive: taxAmount,
          grossLineTotalInclusive: grossLineTotal,
          status: 'quoted',
          isTileSpecial: this.isTileLine(line) && !String(line.productId || '').trim(),
          metadata: { snapshot: line, pricing },
          updatedAt: new Date(),
        },
        create: {
          id: ulid(),
          quoteId: quote.id,
          lineKey: key,
          lineNo: index + 1,
          productId: line.productId || null,
          sku: String(line.sku || line.tileCode || line.productId || `LINE-${index + 1}`),
          name: String(line.name || line.description || line.sku || `Line ${index + 1}`),
          category: String(line.category || (this.isTileLine(line) ? 'Tiles' : 'Product')),
          brand: String(line.brand || ''),
          finish: line.finish || line.tileSize || line.dimensions || null,
          area: line.area || line.room || line.section || null,
          unit: String(line.unit || line.uom || 'PC').toUpperCase(),
          quantity,
          listPrice: 0,
          mrp: mrpInclusive,
          mrpRateBasis: line.priceRateBasis || line.mrpRateBasis || line.rateBasis || null,
          mrpSource: line.mrpSource || 'quote_entry',
          mrpConfirmedAt: line.mrpConfirmedAt ? new Date(line.mrpConfirmedAt) : null,
          mrpConfirmedById: line.mrpConfirmedById || null,
          unitPrice,
          discountPercent: 0,
          taxRate,
          taxableValue,
          taxAmount,
          grossLineTotal,
          lineTotal: grossLineTotal,
          pricingVersion: RETAIL_LADDER_VERSION,
          priceRateBasis: line.priceRateBasis || line.mrpRateBasis || line.rateBasis || null,
          mrpInclusive,
          nrpMode: line.nrpMode || null,
          nrpInput: line.nrpInput == null ? null : Number(line.nrpInput),
          nrpInclusive,
          nrpExclusive: line.nrpExclusive == null ? null : Number(line.nrpExclusive),
          specialMode: line.specialMode || 'NONE',
          specialInput: line.specialInput == null ? null : Number(line.specialInput),
          specialRateInclusive,
          specialRateExclusive: line.specialRateExclusive == null ? null : Number(line.specialRateExclusive),
          quoteDiscountMode: line.quoteDiscountMode || 'PERCENT',
          quoteDiscountValue: Number(line.quoteDiscountValue || 0),
          quoteDiscountAllocatedInclusive: Number(line.quoteDiscountAllocatedInclusive || 0),
          taxableValueInclusive: taxableValue,
          taxAmountInclusive: taxAmount,
          grossLineTotalInclusive: grossLineTotal,
          costSnapshot: null,
          costSnapshotSource: null,
          costSnapshotAt: null,
          status: 'quoted',
          isTileSpecial: this.isTileLine(line) && !String(line.productId || '').trim(),
          metadata: { snapshot: line },
          updatedAt: new Date(),
        },
      });
    }
  }

  private withMrpConfirmation(lines: any[], actorUserId: string | null) {
    const confirmedAt = actorUserId ? new Date().toISOString() : null;
    return this.normalizeLines(lines).map((line: any) => {
      if (!actorUserId || Number(line.mrpInclusive || 0) <= 0 || Number(line.nrpInclusive || 0) <= 0) {
        return { ...line, mrpConfirmedAt: null, mrpConfirmedById: null };
      }
      return {
        ...line,
        mrpConfirmedAt: confirmedAt,
        mrpConfirmedById: actorUserId,
      };
    });
  }

  private async syncSalesOrderLinesTx(tx: any, args: { quote: any; salesOrder: any; lines: any[] }) {
    await syncSalesOrderLinesForQuoteTx(tx, args.quote.id);
  }

  private async ensureSalesOrderDocumentsTx(tx: any, quote: any, salesOrder: any, actorUserId: string) {
    await this.upsertDocumentJobTx(tx, {
      entityType: 'Quote',
      entityId: quote.id,
      documentType: 'quote_pdf',
      url: `/api/pdf/quote/${quote.id}`,
      actorUserId,
      metadata: { quoteNumber: quote.quoteNumber },
    });
    await this.upsertDocumentJobTx(tx, {
      entityType: 'SalesOrder',
      entityId: salesOrder.id,
      documentType: 'sales_order_pdf',
      url: `/api/pdf/order/${salesOrder.id}`,
      actorUserId,
      metadata: { orderNumber: salesOrder.orderNumber, quoteNumber: quote.quoteNumber },
    });
  }

  async recordCommercialPdfResult(entityType: string, entityId: string, success: boolean, actorUserId: string) {
    if (!['Quote', 'SalesOrder'].includes(entityType)) throw new BadRequestException('Unsupported commercial document');
    const documentType = entityType === 'Quote' ? 'quote_pdf' : 'sales_order_pdf';
    const data = {
      status: success ? 'generated' : 'failed',
      error: success ? null : 'PDF generation failed. Retry from the source record; contact the owner if the problem continues.',
      generatedBy: actorUserId, generatedAt: success ? new Date() : null, updatedAt: new Date(),
      url: `/api/pdf/${entityType === 'Quote' ? 'quote' : 'order'}/${encodeURIComponent(entityId)}`,
    };
    await this.prisma.documentJob.upsert({
      where: { entityType_entityId_documentType: { entityType, entityId, documentType } },
      create: { id: ulid(), entityType, entityId, documentType, ...data },
      update: { ...data, retryCount: { increment: success ? 0 : 1 } },
    });
  }

  private async upsertDocumentJobTx(tx: any, args: { entityType: string; entityId: string; documentType: string; url: string; actorUserId: string; metadata?: any }) {
    await tx.documentJob.upsert({
      where: { entityType_entityId_documentType: { entityType: args.entityType, entityId: args.entityId, documentType: args.documentType } },
      update: {
        status: 'generated_on_request',
        url: args.url,
        error: null,
        generatedBy: args.actorUserId,
        generatedAt: new Date(),
        updatedAt: new Date(),
        metadata: args.metadata || {},
      },
      create: {
        id: ulid(),
        entityType: args.entityType,
        entityId: args.entityId,
        documentType: args.documentType,
        status: 'generated_on_request',
        url: args.url,
        generatedBy: args.actorUserId,
        generatedAt: new Date(),
        updatedAt: new Date(),
        metadata: args.metadata || {},
      },
    });
  }

  private quoteLineKey(line: any, index: number) {
    // Shared with the quote screen, so "N ordered" finds the same line.
    return sharedQuoteLineKey(line, index);
  }

  private normalizeOrderSelections(value: any) {
    const parsed = typeof value === 'string'
      ? (() => { try { return JSON.parse(value); } catch { throw new BadRequestException('Selected order lines must be valid JSON'); } })()
      : value;
    if (parsed === undefined || parsed === null || parsed === '') return new Map<string, number>();
    if (!Array.isArray(parsed)) throw new BadRequestException('Selected order lines must be an array');
    const selections = new Map<string, number>();
    for (const item of parsed) {
      const key = String(item?.quoteLineId || item?.lineKey || '').trim();
      // A fraction is kept here and refused in selectOrderLines, where the line's unit is known (gaps lane).
      const typed = Number(item?.quantity ?? item?.qty ?? 0);
      const quantity = isFraction(typed) ? typed : Math.trunc(typed);
      if (!key) throw new BadRequestException('Every selected order line needs a quote line reference');
      if (!Number.isFinite(quantity) || quantity <= 0) throw new BadRequestException('Selected order quantities must be positive whole numbers');
      selections.set(key, (selections.get(key) || 0) + quantity);
    }
    return selections;
  }

  private selectOrderLines(quote: any, quoteLines: any[], selections: Map<string, number>) {
    const quoteLinesById = new Map(quoteLines.map((line: any) => [line.id, line]));
    const quoteLinesByKey = new Map(quoteLines.map((line: any) => [line.lineKey, line]));
    const rawByKey = new Map(this.normalizeLines(quote.lines).map((line: any, index: number) => [this.quoteLineKey(line, index), line]));
    const selectedRows: Array<{ quoteLine: any; quantity: number }> = [];
    const requested = selections.size
      ? Array.from(selections.entries()).map(([key, quantity]) => ({ key, quantity }))
      : quoteLines.map((line: any) => ({ key: line.id, quantity: tidyQuantity(Math.max(0, Number(line.quantity || 0) - Number(line.orderedQuantity || 0) - Number(line.cancelledQuantity || 0) - Number(line.closedQuantity || 0))) })).filter((item) => item.quantity > 0);

    for (const request of requested) {
      const quoteLine = quoteLinesById.get(request.key) || quoteLinesByKey.get(request.key);
      if (!quoteLine) throw new BadRequestException('A selected line no longer belongs to this quote. Refresh the quote and try again.');
      sellingQuantityOf(request.quantity, rawByKey.get(quoteLine.lineKey) || (quoteLine.metadata as any)?.snapshot, quoteLine.unit, quoteLine.sku);
      const remaining = tidyQuantity(Math.max(0, Number(quoteLine.quantity || 0) - Number(quoteLine.orderedQuantity || 0) - Number(quoteLine.cancelledQuantity || 0) - Number(quoteLine.closedQuantity || 0)));
      if (request.quantity > remaining) {
        throw new BadRequestException(`${quoteLine.sku} has only ${remaining} remaining on this quote.`);
      }
      selectedRows.push({ quoteLine, quantity: request.quantity });
    }
    if (!selectedRows.length) throw new BadRequestException('This quote has no remaining quantity to order.');

    const lines = selectedRows.map(({ quoteLine, quantity }) => {
      const snapshot = (quoteLine.metadata as any)?.snapshot || rawByKey.get(quoteLine.lineKey) || {};
      const originalQuantity = Number(quoteLine.quantity) > 0 ? Number(quoteLine.quantity) : 1; // stone can be under 1 sq ft
      const originalPricingQuantity = Math.max(0.000001, Number(snapshot.pricingQuantity || originalQuantity));
      const pricingQuantity = Number((originalPricingQuantity * quantity / originalQuantity).toFixed(6));
      const allocatedQuoteDiscount = Number((Number(quoteLine.quoteDiscountAllocatedInclusive || snapshot.quoteDiscountAllocatedInclusive || 0) * quantity / originalQuantity).toFixed(2));
      return {
        ...snapshot,
        quoteLineId: quoteLine.id,
        lineKey: quoteLine.lineKey,
        productId: quoteLine.productId || undefined,
        sku: quoteLine.sku,
        name: quoteLine.name,
        category: quoteLine.category,
        brand: quoteLine.brand,
        finish: quoteLine.finish || undefined,
        area: quoteLine.area || 'General Selection',
        unit: quoteLine.unit,
        qty: quantity,
        quantity,
        pricingQuantity,
        mrpInclusive: quoteLine.mrpInclusive == null ? snapshot.mrpInclusive : Number(quoteLine.mrpInclusive),
        priceRateBasis: quoteLine.priceRateBasis || snapshot.priceRateBasis || snapshot.mrpRateBasis || snapshot.rateBasis,
        mrpRateBasis: quoteLine.priceRateBasis || snapshot.priceRateBasis || snapshot.mrpRateBasis || snapshot.rateBasis,
        mrpSource: quoteLine.mrpSource || snapshot.mrpSource || 'quote_entry',
        mrpConfirmedAt: quoteLine.mrpConfirmedAt || snapshot.mrpConfirmedAt || null,
        mrpConfirmedById: quoteLine.mrpConfirmedById || snapshot.mrpConfirmedById || null,
        pricingVersion: RETAIL_LADDER_VERSION,
        nrpMode: quoteLine.nrpMode || snapshot.nrpMode,
        nrpInput: Number(quoteLine.nrpInput ?? snapshot.nrpInput ?? 0),
        specialMode: quoteLine.specialMode || snapshot.specialMode || 'NONE',
        specialInput: Number(quoteLine.specialInput ?? snapshot.specialInput ?? 0),
        quoteDiscountMode: quoteLine.quoteDiscountMode || snapshot.quoteDiscountMode || 'PERCENT',
        quoteDiscountValue: Number(quoteLine.quoteDiscountValue ?? snapshot.quoteDiscountValue ?? 0),
        quoteDiscountAllocatedInclusive: allocatedQuoteDiscount,
        taxRate: Number(quoteLine.taxRate ?? 18),
        isTileSpecial: Boolean(quoteLine.isTileSpecial),
      };
    });
    return { items: selectedRows, lines };
  }

  async salesOrders(args?: { paymentMode?: string; range?: string; ownerId?: string }) {
    const where: any = {};
    if (args?.paymentMode) where.paymentMode = args.paymentMode.toLowerCase();
    if (args?.ownerId) where.ownerId = args.ownerId;
    const createdAt = this.rangeWhere(args?.range);
    if (createdAt) where.createdAt = createdAt;
    const orders = await this.prisma.salesOrder.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 });
    const customerIds = Array.from(new Set(orders.map((order) => order.customerId)));
    const ownerIds = Array.from(new Set(orders.map((order) => order.ownerId)));
    const [customers, owners] = await Promise.all([
      this.prisma.customer.findMany({ where: { id: { in: customerIds } } }),
      this.prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true, email: true, role: true, phone: true, active: true } }),
    ]);
    const customerMap = new Map(customers.map((customer) => [customer.id, customer]));
    const ownerMap = new Map(owners.map((owner) => [owner.id, owner]));
    return orders.map((order) => ({ ...order, customer: customerMap.get(order.customerId), owner: ownerMap.get(order.ownerId) }));
  }

  /**
   * Operational order read model. The old `salesOrders` query intentionally
   * remains for dashboard compatibility, while this endpoint is the scalable
   * source for the order/dispatch control tower: bounded pages, server-side
   * search, derived fulfilment quantities, and KPI totals from persisted
   * SalesOrderLine quantities.
   */
  async salesOrderControlTower(args?: {
    search?: string;
    fulfillmentStatus?: string;
    paymentMode?: string;
    range?: string;
    cursor?: string;
    take?: number;
    ownerId?: string;
    brand?: string;
    category?: string;
    locationId?: string;
    promisedRisk?: string;
    completeness?: string;
    sort?: string;
    /** Next pages of the order book: rows only. The totals over the whole filtered book come with page one. */
    pageOnly?: boolean;
    /** India days, "YYYY-MM-DD", both included. */
    dateFrom?: string;
    dateTo?: string;
    /** Salesperson filter for users who see every order (others are already limited by ownerId). */
    salesOwnerId?: string;
    /** Cash orders by money in: paid | part_paid | unpaid (stored paymentStatus follows the money reading). */
    paymentStatus?: string;
  }) {
    const limit = Math.max(1, Math.min(100, Math.trunc(Number(args?.take || 25))));
    const search = String(args?.search || '').trim().slice(0, 120);
    const where: any = {};
    if (args?.paymentMode) where.paymentMode = String(args.paymentMode).toLowerCase();
    if (args?.ownerId) where.ownerId = args.ownerId;
    else if (args?.salesOwnerId) where.ownerId = args.salesOwnerId;
    const paymentStatus = String(args?.paymentStatus || '').trim().toLowerCase();
    if (paymentStatus === 'paid') where.paymentStatus = 'paid';
    else if (paymentStatus === 'part_paid') where.paymentStatus = { in: ['advance', 'partial'] };
    else if (paymentStatus === 'unpaid') where.paymentStatus = { in: ['pending_cash', 'awaiting_payment'] };
    const createdAt = indiaDateWhere(args?.range, args?.dateFrom, args?.dateTo);
    if (createdAt) where.createdAt = createdAt;

    // An order or quote id matches exactly (notification links and other pages open the book with
    // ?search=<order id>); everything else goes through the text search.
    if (search) where.OR = [{ id: search }, { quoteId: search }, ...(await this.orderSearchTerms(search))];

    const lineFilters: any[] = [];
    if (args?.brand) lineFilters.push({ brand: args.brand });
    if (args?.category) lineFilters.push({ category: args.category });
    if (args?.locationId) lineFilters.push({ lotReservations: { some: { locationId: args.locationId } } });
    if (args?.completeness === 'missing_mrp') lineFilters.push({ OR: [{ mrpInclusive: null }, { mrpConfirmedAt: null }] });
    if (['missing_nrp', 'missing_list'].includes(String(args?.completeness || ''))) lineFilters.push({ nrpInclusive: null });
    if (args?.completeness === 'unpriced') lineFilters.push({ OR: [{ mrpInclusive: null }, { mrpConfirmedAt: null }, { nrpInclusive: null }] });
    if (lineFilters.length) where.AND = [...(where.AND || []), { lineItems: { some: { AND: lineFilters } } }];

    const now = new Date();
    const weekFromNow = new Date(now.getTime() + 7 * 86400000);
    if (args?.promisedRisk === 'overdue') {
      where.promisedDate = { lt: now };
      where.status = { notIn: ['delivered', 'cancelled'] };
    } else if (args?.promisedRisk === 'due_7') {
      where.promisedDate = { gte: now, lte: weekFromNow };
      where.status = { notIn: ['delivered', 'cancelled'] };
    } else if (args?.promisedRisk === 'missing') {
      where.promisedDate = null;
    }

    // Status tabs read the order's own status: the same rule as the pill on each row
    // (deriveControlTowerStatus), so an order sits in exactly one tab. They used to match an order
    // when ANY line had the status, so a part-ready order showed under Ready to pick, Part ready and
    // Pending inward at once (Dec 2026).
    const baseWhere = { ...where, ...(where.AND ? { AND: [...where.AND] } : {}) };
    const requestedStatus = String(args?.fulfillmentStatus || '').trim().toLowerCase();
    const statusById = await this.orderStatusById();
    if (requestedStatus && requestedStatus !== 'all') {
      const wanted = ORDER_TAB_STATUSES[requestedStatus] || [requestedStatus];
      const ids = Array.from(statusById.entries()).filter(([, status]) => wanted.includes(status)).map(([id]) => id);
      where.AND = [...(where.AND || []), { id: { in: ids } }];
    }

    const cursor = String(args?.cursor || '').trim();
    const sortMap: Record<string, any[]> = {
      oldest: [{ createdAt: 'asc' }, { id: 'asc' }],
      promise: [{ promisedDate: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      value_desc: [{ totalAmount: 'desc' }, { id: 'desc' }],
      value_asc: [{ totalAmount: 'asc' }, { id: 'asc' }],
      newest: [{ createdAt: 'desc' }, { id: 'desc' }],
    };
    const query: any = {
      where,
      orderBy: sortMap[String(args?.sort || 'newest')] || sortMap.newest,
      take: limit + 1,
      select: {
        id: true,
        orderNumber: true,
        quoteId: true,
        leadId: true,
        customerId: true,
        ownerId: true,
        status: true,
        paymentMode: true,
        paymentStatus: true,
        paymentTerms: true,
        promisedDate: true,
        advanceAmount: true,
        charges: true,
        chargesTotal: true,
        totalAmount: true,
        billTo: true,
        lines: true,
        documents: true,
        createdAt: true,
        updatedAt: true,
      },
    };
    if (cursor) {
      query.cursor = { id: cursor };
      query.skip = 1;
    }
    const orders = await this.prisma.salesOrder.findMany(query) as any[];
    const hasNextPage = orders.length > limit;
    const page = hasNextPage ? orders.slice(0, limit) : orders;
    if (!page.length) {
      return this.emptySalesOrderControlTower();
    }

    const orderIds = page.map((order) => order.id);
    const quoteIds = Array.from(new Set(page.map((order) => order.quoteId).filter(Boolean)));
    const customerIds = Array.from(new Set(page.map((order) => order.customerId).filter(Boolean)));
    const ownerIds = Array.from(new Set(page.map((order) => order.ownerId).filter(Boolean)));
    const [lines, quotes, customers, owners, jobs, challans] = await Promise.all([
      this.prisma.salesOrderLine.findMany({ where: { salesOrderId: { in: orderIds } }, orderBy: [{ salesOrderId: 'asc' }, { lineNo: 'asc' }] } as any),
      quoteIds.length ? this.prisma.quote.findMany({ where: { id: { in: quoteIds } }, select: { id: true, quoteNumber: true } } as any) : [],
      customerIds.length ? this.prisma.customer.findMany({ where: { id: { in: customerIds } } } as any) : [],
      ownerIds.length ? this.prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true, email: true, role: true, phone: true, active: true } } as any) : [],
      this.prisma.dispatchJob.findMany({ where: { salesOrderId: { in: orderIds } }, select: { id: true, salesOrderId: true, status: true, dueDate: true, updatedAt: true } } as any),
      this.prisma.dispatchChallan.findMany({ where: { salesOrderId: { in: orderIds } }, select: { id: true, salesOrderId: true, challanNumber: true, status: true, dispatchedAt: true, deliveredAt: true, updatedAt: true } } as any),
    ]);
    const lineMap = new Map<string, any[]>();
    for (const line of lines as any[]) lineMap.set(line.salesOrderId, [...(lineMap.get(line.salesOrderId) || []), line]);
    // Pieces per box per product, so a boxed tile's order line reads in boxes on the order book.
    const towerProductIds = Array.from(new Set((lines as any[]).map((line) => line.productId).filter(Boolean))) as string[];
    const towerProducts = towerProductIds.length ? await this.prisma.product.findMany({ where: { id: { in: towerProductIds } }, select: { id: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true } }) : [];
    const towerFactor = new Map((towerProducts as any[]).map((product) => [product.id, stockFactor(product)]));
    const towerProductById = new Map((towerProducts as any[]).map((product) => [product.id, product]));
    // What each waiting line is waiting for (purchase order and ETA), read for the whole page at once.
    const towerSupply = await loadWaitingSupply(this.prisma, orderIds, lines as any[]);
    // Balance due per order from the one money reading (receipts, invoices, credit notes).
    const towerMoney = await loadOrderMoney(this.prisma, orderIds);
    const quoteMap = new Map((quotes as any[]).map((quote) => [quote.id, quote]));
    const customerMap = new Map((customers as any[]).map((customer) => [customer.id, customer]));
    const ownerMap = new Map((owners as any[]).map((owner) => [owner.id, owner]));
    const jobMap = new Map((jobs as any[]).map((job) => [job.salesOrderId, job]));
    const challanMap = new Map<string, any[]>();
    for (const challan of challans as any[]) challanMap.set(challan.salesOrderId, [...(challanMap.get(challan.salesOrderId) || []), challan]);

    const items = page.map((order) => {
      const orderLines = lineMap.get(order.id) || [];
      const metrics = orderLines.reduce((sum, line: any) => ({
        ordered: sum.ordered + Number(line.orderedQuantity || 0),
        reserved: sum.reserved + Number(line.reservedQuantity || 0),
        allocated: sum.allocated + Number(line.allocatedQuantity || 0),
        backordered: sum.backordered + Number(line.backorderedQuantity || 0),
        dispatched: sum.dispatched + Number(line.dispatchedQuantity || 0),
        delivered: sum.delivered + Number(line.deliveredQuantity || 0),
        returned: sum.returned + Number(line.returnedQuantity || 0),
      }), { ordered: 0, reserved: 0, allocated: 0, backordered: 0, dispatched: 0, delivered: 0, returned: 0 });
      const leftToDispatch = Math.max(0, metrics.ordered - metrics.dispatched);
      const readyToPick = Math.max(0, Math.min(leftToDispatch, metrics.reserved + metrics.allocated));
      const status = this.deriveControlTowerStatus(order.status, metrics);
      // Quantities that keep their unit: boxes, pieces and sets are never added together.
      const unitTotals: Record<'ordered' | 'ready' | 'waiting' | 'leftToDispatch' | 'dispatched' | 'delivered', UnitQuantity[]> = { ordered: [], ready: [], waiting: [], leftToDispatch: [], dispatched: [], delivered: [] };
      const lineReadings = new Map<string, { ready: number; waitingText: string | null }>();
      for (const line of orderLines as any[]) {
        const left = tidyQuantity(Math.max(0, Number(line.orderedQuantity || 0) - Number(line.dispatchedQuantity || 0)));
        const ready = order.status === 'cancelled' ? 0 : Math.max(0, Math.min(left, Number(line.reservedQuantity || 0) + Number(line.allocatedQuantity || 0)));
        const waiting = order.status === 'cancelled' ? 0 : Math.max(0, Number(line.backorderedQuantity || 0));
        addToUnits(unitTotals.ordered, line.unit, Number(line.orderedQuantity || 0));
        addToUnits(unitTotals.ready, line.unit, ready);
        addToUnits(unitTotals.waiting, line.unit, waiting);
        addToUnits(unitTotals.leftToDispatch, line.unit, order.status === 'cancelled' ? 0 : left);
        addToUnits(unitTotals.dispatched, line.unit, Number(line.dispatchedQuantity || 0));
        addToUnits(unitTotals.delivered, line.unit, Number(line.deliveredQuantity || 0));
        const slices = towerSupply.get(line.id) || [];
        lineReadings.set(line.id, { ready, waitingText: waiting > 0 ? (slices.length ? waitingDetail(slices) : 'no purchase order yet') : null });
      }
      const dispatchRows = challanMap.get(order.id) || [];
      const job = jobMap.get(order.id) || null;
      return {
        ...order,
        quoteNumber: quoteMap.get(order.quoteId)?.quoteNumber || null,
        customer: customerMap.get(order.customerId) || null,
        owner: ownerMap.get(order.ownerId) || null,
        fulfillmentStatus: status,
        // False for a credit order: it is tracked for dispatch, not for money.
        moneyTracked: towerMoney.get(order.id)?.tracked ?? true,
        balanceDue: towerMoney.get(order.id)?.balance ?? 0,
        receivedAmount: towerMoney.get(order.id)?.received ?? 0,
        quantities: { ...metrics, leftToDispatch, readyToPick },
        // The same quantities per unit ("263 Box · 12 pc"), as lists and as text.
        quantitiesByUnit: unitTotals,
        quantityText: Object.fromEntries(Object.entries(unitTotals).map(([key, list]) => [key, unitsText(list)])),
        lines: orderLines.map((line: any) => ({
          id: line.id,
          lineKey: line.lineKey,
          unitLabel: unitLabel(line.unit),
          readyQuantity: lineReadings.get(line.id)?.ready || 0,
          waitingText: lineReadings.get(line.id)?.waitingText || null,
          returnedQuantity: line.returnedQuantity,
          sku: line.sku,
          name: line.name,
          brand: line.brand,
          category: line.category,
          unit: line.unit,
          orderedQuantity: line.orderedQuantity,
          reservedQuantity: line.reservedQuantity,
          allocatedQuantity: line.allocatedQuantity,
          backorderedQuantity: line.backorderedQuantity,
          dispatchedQuantity: line.dispatchedQuantity,
          deliveredQuantity: line.deliveredQuantity,
          remainingQuantity: tidyQuantity(Math.max(0, Number(line.orderedQuantity || 0) - Number(line.dispatchedQuantity || 0))),
          piecesPerUnit: towerFactor.get(line.productId) || 1,
          ...tileBoxReading(towerProductById.get(line.productId)),
          mrpInclusive: Number(line.mrpInclusive) > 0 ? Number(line.mrpInclusive) : null,
          nrpInclusive: line.nrpInclusive === null || line.nrpInclusive === undefined ? null : Number(line.nrpInclusive),
          specialRateInclusive: line.specialRateInclusive === null || line.specialRateInclusive === undefined ? null : Number(line.specialRateInclusive),
          mrpRateBasis: line.mrpRateBasis || null,
          mrpSource: line.mrpSource || null,
          mrpConfirmedAt: line.mrpConfirmedAt || null,
          mrpConfirmedById: line.mrpConfirmedById || null,
          unitPrice: Number(line.unitPrice || 0),
          grossLineTotal: Number(line.grossLineTotal || line.lineTotal || 0),
          status: line.status,
        })),
        dispatch: {
          job: job ? { id: job.id, status: job.status, dueDate: job.dueDate, updatedAt: job.updatedAt } : null,
          challans: dispatchRows,
        },
      };
    });

    const nextCursor = hasNextPage ? page[page.length - 1].id : null;
    // Load more asks for rows only: the 13 totals below cover the whole filtered book and do not change
    // between pages, so recounting them on every page made each "load more" slower as the book grew.
    if (args?.pageOnly) return { items, nextCursor, total: null, summary: null };

    // KPI totals are database aggregates over the exact filtered population;
    // only the visible page is hydrated with customer, line and document data.
    const lineScope: any = { order: { is: where } };
    // A cancelled order is no sale, so its value is left out, except on the Cancelled tab, which shows only those.
    const valued = requestedStatus === 'cancelled' ? where : { AND: [where, { status: { not: 'cancelled' } }] };
    const [totalOrders, orderAggregate, openMoney, lineAggregate, overdueOrders, dueSoonOrders, missingPromiseOrders, unpricedOrders] = await Promise.all([
      this.prisma.salesOrder.count({ where } as any),
      this.prisma.salesOrder.aggregate({ where: valued, _count: true, _sum: { totalAmount: true, advanceAmount: true } } as any),
      openBalanceOf(this.prisma, where),
      this.prisma.salesOrderLine.aggregate({ where: lineScope, _sum: { orderedQuantity: true, reservedQuantity: true, allocatedQuantity: true, backorderedQuantity: true, dispatchedQuantity: true, deliveredQuantity: true } } as any),
      this.prisma.salesOrder.count({ where: { AND: [where, { promisedDate: { lt: now } }, { status: { notIn: ['delivered', 'cancelled'] } }] } } as any),
      this.prisma.salesOrder.count({ where: { AND: [where, { promisedDate: { gte: now, lte: weekFromNow } }, { status: { notIn: ['delivered', 'cancelled'] } }] } } as any),
      this.prisma.salesOrder.count({ where: { AND: [where, { promisedDate: null }] } } as any),
      this.prisma.salesOrder.count({
        where: {
          AND: [where, { lineItems: { some: { OR: [{ mrpInclusive: null }, { mrpConfirmedAt: null }, { nrpInclusive: null }] } } }],
        },
      } as any),
    ]);
    const summaryMetrics = (lineAggregate as any)?._sum || {};
    // The same totals per unit, so the cards never add boxes, pieces and sets together.
    const unitGroups: any[] = await (this.prisma.salesOrderLine as any).groupBy({
      by: ['unit'],
      where: { AND: [lineScope, { status: { not: 'cancelled' } }] },
      _sum: { orderedQuantity: true, reservedQuantity: true, allocatedQuantity: true, backorderedQuantity: true, dispatchedQuantity: true, deliveredQuantity: true },
    });
    const byUnit: Record<'readyToPick' | 'leftToDispatch' | 'pendingInward' | 'delivered', UnitQuantity[]> = { readyToPick: [], leftToDispatch: [], pendingInward: [], delivered: [] };
    for (const group of unitGroups) {
      const sum = group._sum || {};
      const left = tidyQuantity(Math.max(0, Number(sum.orderedQuantity || 0) - Number(sum.dispatchedQuantity || 0)));
      addToUnits(byUnit.readyToPick, group.unit, Math.min(left, Number(sum.reservedQuantity || 0) + Number(sum.allocatedQuantity || 0)));
      addToUnits(byUnit.leftToDispatch, group.unit, left);
      addToUnits(byUnit.pendingInward, group.unit, Number(sum.backorderedQuantity || 0));
      addToUnits(byUnit.delivered, group.unit, Number(sum.deliveredQuantity || 0));
    }
    // Tab counts over the same filters minus the tab itself, by the same rule as the tabs.
    const tabIds: Array<{ id: string }> = await this.prisma.salesOrder.findMany({ where: baseWhere, select: { id: true } } as any);
    const tabCounts: Record<string, number> = Object.fromEntries(Object.keys(ORDER_TAB_STATUSES).map((key) => [key, 0]));
    tabCounts.all = tabIds.length;
    for (const row of tabIds) {
      const status = statusById.get(row.id) || 'open';
      for (const [key, statuses] of Object.entries(ORDER_TAB_STATUSES)) if (statuses.includes(status)) tabCounts[key] += 1;
    }
    const totalAmount = Number((orderAggregate as any)?._sum?.totalAmount || 0);
    const advanceAmount = Number((orderAggregate as any)?._sum?.advanceAmount || 0);
    return {
      items,
      nextCursor,
      total: totalOrders,
      summary: {
        orders: totalOrders,
        totalValue: totalAmount,
        advanceValue: advanceAmount,
        // Orders whose value is left out of the total because they were cancelled.
        cancelledOrders: totalOrders - Number((orderAggregate as any)?._count || 0),
        // The sum of what each order still owes. Credit orders that carry no money are in the value, not in this.
        balanceValue: openMoney.balance, creditOnlyValue: openMoney.creditOnly,
        reservedQty: Number(summaryMetrics.reservedQuantity || 0),
        readyToPickQty: tidyQuantity(Math.max(0, Math.min(Number(summaryMetrics.orderedQuantity || 0) - Number(summaryMetrics.dispatchedQuantity || 0), Number(summaryMetrics.reservedQuantity || 0) + Number(summaryMetrics.allocatedQuantity || 0)))),
        leftToDispatchQty: tidyQuantity(Math.max(0, Number(summaryMetrics.orderedQuantity || 0) - Number(summaryMetrics.dispatchedQuantity || 0))),
        pendingInwardQty: Number(summaryMetrics.backorderedQuantity || 0),
        deliveredQty: Number(summaryMetrics.deliveredQuantity || 0),
        overdueOrders,
        dueSoonOrders,
        missingPromiseOrders,
        unpricedOrders,
        statusCounts: tabCounts,
        byUnit,
        unitText: Object.fromEntries(Object.entries(byUnit).map(([key, list]) => [key, unitsText(list)])),
      },
    };
  }

  private emptySalesOrderControlTower() {
    return {
      items: [],
      nextCursor: null,
      total: 0,
      summary: {
        orders: 0, totalValue: 0, advanceValue: 0, cancelledOrders: 0, balanceValue: 0, creditOnlyValue: 0,
        reservedQty: 0, readyToPickQty: 0, leftToDispatchQty: 0, pendingInwardQty: 0, deliveredQty: 0,
        overdueOrders: 0, dueSoonOrders: 0, missingPromiseOrders: 0, unpricedOrders: 0,
        statusCounts: {},
        byUnit: { readyToPick: [], leftToDispatch: [], pendingInward: [], delivered: [] },
        unitText: { readyToPick: '0', leftToDispatch: '0', pendingInward: '0', delivered: '0' },
      },
    };
  }

  /** Every order's tab status (ORDER_STATUS_SQL), read in one query. */
  private async orderStatusById(): Promise<Map<string, string>> {
    const rows: Array<{ id: string; status: string }> = await this.prisma.$queryRawUnsafe(ORDER_STATUS_SQL);
    return new Map(rows.map((row) => [row.id, String(row.status)]));
  }

  /**
   * What the order book search box matches: order number, quote number, customer (name, email,
   * GSTIN, billing names, mobile however typed), the order's own bill-to name, and line SKU, name,
   * brand. Each word must match somewhere ("patel 60x60" = Patel's orders with a 60x60 line).
   */
  private async orderSearchTerms(search: string): Promise<any[]> {
    const phone = mobileKey(search);
    const digits = search.replace(/[\s+()-]/g, '');
    const words = search.split(/\s+/).filter((word) => word.length >= 2).slice(0, 6);
    const termsFor = async (text: string) => {
      const gst = text.replace(/\s+/g, '');
      const [quotes, billTo] = await Promise.all([
        this.prisma.quote.findMany({ where: { quoteNumber: { contains: text, mode: 'insensitive' } }, select: { id: true }, take: 200 } as any),
        this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT "id" FROM "SalesOrder"
          WHERE "billTo" IS NOT NULL AND position(lower(${text}) in lower(COALESCE("billTo"->>'name', ''))) > 0
          LIMIT 500`),
      ]);
      return [
        { orderNumber: { contains: text, mode: 'insensitive' } },
        ...((quotes as any[]).length ? [{ quoteId: { in: (quotes as any[]).map((row) => row.id) } }] : []),
        ...(billTo.length ? [{ id: { in: billTo.map((row) => row.id) } }] : []),
        { customer: { is: { OR: [
          { name: { contains: text, mode: 'insensitive' } },
          { email: { contains: text, mode: 'insensitive' } },
          { gstNo: { contains: gst, mode: 'insensitive' } },
          { billingProfiles: { some: { archivedAt: null, OR: [{ name: { contains: text, mode: 'insensitive' } }, { gstin: { contains: gst, mode: 'insensitive' } }] } } },
        ] } } },
        { lineItems: { some: { OR: [
          { sku: { contains: text, mode: 'insensitive' } },
          { name: { contains: text, mode: 'insensitive' } },
          { brand: { contains: text, mode: 'insensitive' } },
        ] } } },
      ];
    };
    // A full mobile number, typed any way (+91, spaces, dashes): the customer phone key.
    if (phone && /^\d{10,13}$/.test(digits)) {
      const ids: Array<{ id: string }> = await this.prisma.$queryRawUnsafe(
        `SELECT "id" FROM "Customer" WHERE ${CUSTOMER_MOBILE_KEY_SQL} = $1 LIMIT 50`, phone);
      return [{ customerId: { in: ids.map((row) => row.id) } }, { orderNumber: { contains: search, mode: 'insensitive' } }];
    }
    // Part of a mobile number (4-9 digits): customer mobile contains those digits, or the order matches as text.
    if (/^\d{4,9}$/.test(digits)) {
      return [{ customer: { is: { mobile: { contains: digits } } } }, ...(await termsFor(search))];
    }
    if (words.length <= 1) return termsFor(search);
    // Several words: the whole text, or every word matching somewhere.
    const perWord = await Promise.all(words.map(async (word) => ({ OR: await termsFor(word) })));
    return [...(await termsFor(search)), { AND: perWord }];
  }

  private deriveControlTowerStatus(orderStatus: string, metrics: { ordered: number; reserved: number; allocated: number; backordered: number; dispatched: number; delivered: number }) {
    if (orderStatus === 'cancelled') return 'cancelled';
    if (metrics.ordered <= 0) return String(orderStatus || 'open');
    if (metrics.delivered >= metrics.ordered) return 'delivered';
    if (metrics.dispatched >= metrics.ordered) return 'dispatched';
    if (metrics.dispatched > 0) return 'partial_dispatch';
    const ready = metrics.reserved + metrics.allocated;
    if (ready > 0 && metrics.backordered > 0) return 'partial_ready';
    if (metrics.backordered > 0) return 'pending_inward';
    if (ready > 0) return 'ready_to_pick';
    return String(orderStatus || 'open');
  }

  async salesOrder(id: string) {
    const order = await this.prisma.salesOrder.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Sales order not found');
    const [customer, owner] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: order.customerId } }),
      this.prisma.user.findUnique({
        where: { id: order.ownerId },
        select: { id: true, name: true, email: true, role: true, phone: true, active: true },
      }),
    ]);
    // Real stock position per line, so documents never claim stock is reserved when it is on backorder.
    const rawReservations = await this.prisma.reservation.findMany({
      where: { salesOrderId: id, status: { not: 'released' } },
      select: { productId: true, salesOrderLineId: true, quantity: true, status: true },
    });
    const reservedProducts = await this.prisma.product.findMany({
      where: { id: { in: Array.from(new Set(rawReservations.map((row: any) => row.productId))) } },
      select: { id: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true },
    });
    const factorById = new Map(reservedProducts.map((product: any) => [product.id, stockFactor(product)]));
    const reservedProductById = new Map(reservedProducts.map((product: any) => [product.id, product]));
    // quantity stays in base units (pieces); sellingQuantity is the same in the order's unit (boxes).
    const reservations = rawReservations.map((row: any) => {
      const factor = factorById.get(row.productId) || 1;
      return { ...row, factor, sellingQuantity: Number(row.quantity || 0) / factor, ...tileBoxReading(reservedProductById.get(row.productId)) };
    });
    return { ...order, lines: await linesWithPhotosOfToday(this.prisma, order.lines), customer, owner, reservations, moneyTracked: (await loadOrderMoney(this.prisma, [order.id])).get(order.id)?.tracked ?? true };
  }

  /** Orders booked in a period. A cancelled order is not a booking. */
  async salesOrderStats(args?: { range?: string; ownerId?: string }) {
    const createdAt = this.rangeWhere(args?.range);
    const orders = await this.prisma.salesOrder.findMany({
      where: { status: { not: 'cancelled' }, ...(createdAt ? { createdAt } : {}), ...(args?.ownerId ? { ownerId: args.ownerId } : {}) },
      select: { paymentMode: true, totalAmount: true, advanceAmount: true },
    });
    const cashOrders = orders.filter((order) => order.paymentMode === 'cash');
    const creditOrders = orders.filter((order) => order.paymentMode === 'credit');
    return {
      totalOrders: orders.length,
      totalValue: orders.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0),
      cashOrders: cashOrders.length,
      cashValue: cashOrders.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0),
      cashAdvance: cashOrders.reduce((sum, order) => sum + Number(order.advanceAmount || 0), 0),
      creditOrders: creditOrders.length,
      creditValue: creditOrders.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0),
    };
  }

  async quoteFulfillment(quoteId: string) {
    // Orders made from earlier versions count here too: a revision carries them forward.
    const family = await this.quoteFamilyTx(this.prisma, quoteId);
    const [quote, lines, orders] = await Promise.all([
      this.findByIdWithRelations(quoteId),
      this.prisma.quoteLine.findMany({ where: { quoteId }, orderBy: { lineNo: 'asc' } }),
      this.prisma.salesOrder.findMany({ where: { quoteId: { in: family.ids } }, orderBy: { createdAt: 'asc' } }),
    ]);
    // Pieces per box per product, so the order drawer can show a boxed tile's pieces beside its boxes.
    const fulfilmentProductIds = Array.from(new Set((lines as any[]).map((line) => line.productId).filter(Boolean))) as string[];
    const fulfilmentProducts = fulfilmentProductIds.length ? await this.prisma.product.findMany({ where: { id: { in: fulfilmentProductIds } }, select: { id: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true } }) : [];
    const fulfilmentFactor = new Map((fulfilmentProducts as any[]).map((product) => [product.id, stockFactor(product)]));
    const fulfilmentProductById = new Map((fulfilmentProducts as any[]).map((product) => [product.id, product]));
    return {
      quoteId: quote.id,
      quoteNumber: quote.quoteNumber,
      status: quote.status,
      charges: quote.charges || [], chargesTotal: Number(quote.chargesTotal || 0),
      /** Order number that already carries the charges; null while the next order will. */
      chargesOnOrder: (await this.chargesCarriedBy(this.prisma, quoteId))?.orderNumber || null,
      lines: lines.map((line: any) => {
        const quantity = Number(line.quantity || 0);
        const ordered = Number(line.orderedQuantity || 0);
        const cancelled = Number(line.cancelledQuantity || 0);
        const closed = Number(line.closedQuantity || 0);
        return {
          id: line.id,
          lineKey: line.lineKey,
          sku: line.sku,
          name: line.name,
          area: line.area,
          remark: remarkOf(line),
          quantity,
          ordered,
          cancelled,
          closed,
          remaining: tidyQuantity(Math.max(0, quantity - ordered - cancelled - closed)),
          status: line.status,
          unit: line.unit,
          piecesPerUnit: fulfilmentFactor.get(line.productId) || 1,
          ...tileBoxReading(fulfilmentProductById.get(line.productId)),
          mrpInclusive: Number(line.mrpInclusive) > 0 ? Number(line.mrpInclusive) : null,
          nrpInclusive: line.nrpInclusive === null || line.nrpInclusive === undefined ? null : Number(line.nrpInclusive),
          specialRateInclusive: line.specialRateInclusive === null || line.specialRateInclusive === undefined ? null : Number(line.specialRateInclusive),
          mrpRateBasis: line.mrpRateBasis || null,
          mrpSource: line.mrpSource || null,
          mrpConfirmedAt: line.mrpConfirmedAt || null,
          mrpConfirmedById: line.mrpConfirmedById || null,
          unitRate: Number(line.unitPrice || 0),
          grossLineTotal: Number(line.grossLineTotal || line.lineTotal || 0),
        };
      }),
      orders: orders.map((order: any) => ({
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentMode: order.paymentMode,
        paymentStatus: order.paymentStatus,
        promisedDate: order.promisedDate,
        totalAmount: Number(order.totalAmount || 0),
        lines: order.lines,
      })),
    };
  }

  async closeQuoteRemainder(quoteId: string, actorUserId: string, reason: string) {
    return this.prisma.$transaction(async (tx) => {
      const given = await readReason(tx, 'quote_close_rest', reason, { missing: 'A reason is required when closing remaining quote quantity.' });
      const note = given.text;
      // Locks the quote: pressed twice, the second press waits, then finds nothing left to close.
      await tx.quote.updateMany({ where: { id: quoteId }, data: { updatedAt: new Date() } });
      const quote = await tx.quote.findUnique({ where: { id: quoteId } });
      if (!quote) throw new NotFoundException('Quote not found');
      const lines = await tx.quoteLine.findMany({ where: { quoteId } });
      const closed: Array<{ quantity: number; unit: string }> = [];
      for (const line of lines as any[]) {
        const remaining = tidyQuantity(Math.max(0, Number(line.quantity || 0) - Number(line.orderedQuantity || 0) - Number(line.cancelledQuantity || 0) - Number(line.closedQuantity || 0)));
        if (!remaining) continue;
        closed.push({ quantity: remaining, unit: String(line.unit || 'PC').toUpperCase() });
        await tx.quoteLine.update({
          where: { id: line.id },
          data: { closedQuantity: { increment: remaining }, status: 'closed', updatedAt: new Date() },
        });
      }
      const updated = await tx.quote.update({
        where: { id: quoteId },
        data: { status: 'closed', updatedAt: new Date(), approval: { ...(quote.approval as any || {}), remainderClosedAt: new Date().toISOString(), remainderClosedBy: actorUserId, remainderCloseReason: note } },
        include: quoteInclude,
      } as any) as any;
      await tx.auditEvent.create({
        data: { id: ulid(), actorUserId, action: 'quote.remainder.close', entityType: 'Quote', entityId: quoteId, summary: `Closed remaining quantity on ${quote.quoteNumber}`, metadata: { reason: note } },
      });
      if (closed.length) await saveReasonUse(tx, given, { entityType: 'Quote', entityId: quoteId, actorUserId, ...sameUnitTotal(closed) });
      return updated;
    });
  }

  async approveQuote(id: string, approvedByUserId: string, note?: string) {
    const quote = await this.findById(id);
    this.ensureCommercialReady(quote, 'approving this quote');
    const given = await readOptionalReason(this.prisma, 'price_approved', note);
    const approved = await this.prisma.$transaction(async (tx) => {
      // Pressed twice, the reason counts once.
      const firstTime = (await tx.quote.updateMany({ where: { id, approvalStatus: { not: 'approved' } }, data: { approvalStatus: 'approved' } })).count > 0;
      const saved = await tx.quote.update({
        where: { id },
        data: {
          approvalStatus: 'approved',
          status: quote.status === 'pending_approval' ? 'approved' : quote.status,
          // Keeps the stored pricing snapshot and request reason; adds who approved.
          approval: {
            ...((quote.approval as any) || {}),
            approvedByUserId,
            approvedAt: new Date().toISOString(),
            note: given?.text || '',
            previousStatus: quote.status,
            displayMode: quote.displayMode,
            rejection: undefined,
          },
          updatedAt: new Date(),
        },
        include: quoteInclude,
      } as any) as any;
      if (firstTime) await saveReasonUse(tx, given, { entityType: 'Quote', entityId: id, actorUserId: approvedByUserId, amount: Number(quote.commercialTotal || 0) });
      return saved;
    });
    await this.audit(approvedByUserId, 'quote.approve', id, `Approved ${approved.quoteNumber}`, { note: given?.text });
    await this.notifications.create({
      title: 'Quote approved',
      message: `${approved.quoteNumber} is approved. Sales can send PDF and office can convert to sales order after confirmation.`,
      type: 'quote_approved',
      entityType: 'Quote',
      entityId: approved.id,
      href: `/dashboard/quotes/${approved.id}`,
      targetUserId: approved.ownerId,
      metadata: { pdfUrl: `/api/pdf/quote/${approved.id}` },
    });
    return approved;
  }

  /**
   * The owner turns down a below-floor price. The quote goes back to the sales
   * person as a draft with the owner's note; saving a new price asks again.
   */
  async rejectQuote(id: string, rejectedByUserId: string, noteInput: string) {
    const given = await readReason(this.prisma, 'price_refused', noteInput, { missing: 'Write a note for the sales person: what price would you accept?' });
    const note = given.text;
    const quote = await this.findById(id);
    if (quote.approvalStatus !== 'pending') throw new BadRequestException('Only a quote waiting for price approval can be turned down.');
    const rejectedAt = new Date().toISOString();
    const rejected = await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.quote.updateMany({ where: { id, approvalStatus: 'pending' }, data: { updatedAt: new Date() } });
      if (claimed.count !== 1) throw new BadRequestException('This quote was already approved or changed. Reload Approvals.');
      const next = await tx.quote.update({
        where: { id },
        data: {
          approvalStatus: 'rejected',
          status: quote.status === 'pending_approval' ? 'draft' : quote.status,
          approval: { ...((quote.approval as any) || {}), rejection: { rejectedByUserId, rejectedAt, note, previousStatus: quote.status } },
          updatedAt: new Date(),
        },
        include: quoteInclude,
      } as any) as any;
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId: rejectedByUserId, action: 'quote.reject', entityType: 'Quote', entityId: id, summary: `Turned down the price on ${quote.quoteNumber}`, metadata: { note, previousStatus: quote.status } } });
      await saveReasonUse(tx, given, { entityType: 'Quote', entityId: id, actorUserId: rejectedByUserId, amount: Number(quote.commercialTotal || 0) });
      return next;
    });
    await this.notifications.create({
      title: 'Quote price not approved',
      message: `${rejected.quoteNumber}: the owner did not approve the price. ${note}`,
      type: 'quote_rejected',
      entityType: 'Quote',
      entityId: rejected.id,
      href: `/dashboard/quotes/${rejected.id}`,
      targetUserId: rejected.ownerId,
      metadata: { note },
    }).catch(() => null);
    return rejected;
  }

  async createVersion(id: string): Promise<any> {
    const quote = await this.findById(id);
    const versions = (quote.versions || []) as any[];
    
    const newVersion = {
      version: versions.length + 1,
      lines: quote.lines,
      discountPercent: quote.discountPercent,
      charges: quote.charges,
      displayMode: quote.displayMode,
      quoteMeta: quote.quoteMeta,
      createdAt: new Date().toISOString(),
    };
    
    return this.prisma.quote.update({
      where: { id },
      data: { versions: [...versions, newVersion] },
      include: quoteInclude,
    } as any) as any;
  }

  async cancelQuote(id: string, reason: string, actorUserId: string) {
    const quote = await this.findById(id);
    if (quote.status === 'cancelled') return quote;
    const given = await readReason(this.prisma, 'quote_cancel', reason, { missing: 'Enter a cancellation reason.' });
    const cancellationReason = given.text;
    if (quote.supersededByQuoteId) throw new BadRequestException('A newer version replaced this quote. Cancel the current version instead.');

    const cancelled: any = await this.withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      // Orders made from earlier versions of this quote belong to it too (a revision carries them forward).
      const family = await this.quoteFamilyTx(tx, id);
      // As before: a posted receipt on any order of this quote blocks the cancel. A receipt
      // whose advance was refunded, or moved to the customer's account (it then has no order),
      // no longer does.
      const familyOrderIds = (await tx.salesOrder.findMany({ where: { quoteId: { in: family.ids } }, select: { id: true } })).map((row: any) => row.id);
      const receipts = familyOrderIds.length ? await tx.customerPayment.findMany({
        where: { status: 'posted', salesOrderId: { in: familyOrderIds } },
        select: { id: true, metadata: true, unappliedAmount: true },
      }) : [];
      // A receipt only partly paid back (extra money returned after a reduction) still holds this order's money.
      const blockingReceipts = receipts.filter((row: any) => !((row.metadata as any)?.advanceRefund && Number(row.unappliedAmount || 0) <= 0));
      if (blockingReceipts.length) {
        throw new BadRequestException('This quote has a receipt (advance) on its order. Cancel the order first, then refund the advance or move it to the customer\'s account, then cancel the quote.');
      }
      const liveOrders = await tx.salesOrder.findMany({ where: { quoteId: { in: family.ids }, status: { not: 'cancelled' } }, select: { id: true } });
      const orderResults: any[] = [];
      for (const order of liveOrders) {
        // Each order goes through the same cancel as a single order; it refuses goods that left or a live invoice.
        orderResults.push(await this.cancelSalesOrderTx(tx, order.id, `Quote cancelled: ${cancellationReason}`, actorUserId, { viaQuoteCancel: true }));
      }
      const orderIds = orderResults.map((row) => row.id);
      const activePickListIds = orderResults.flatMap((row) => row.pickListIds || []);
      const pendingChallanIds = orderResults.flatMap((row) => row.challanIds || []);
      const advanceHeld = Number(orderResults.reduce((sum, row) => sum + Number(row.advance?.amount || 0), 0).toFixed(2));
      // Holds made before reservations carried an order.
      await this.releaseReservationsTx(tx, id, `Quote cancelled: ${cancellationReason}`, actorUserId);
      const lines = await tx.quoteLine.findMany({ where: { quoteId: id } });
      for (const line of lines) {
        const remaining = Math.max(
          0,
          Number(line.quantity || 0)
            - Number(line.orderedQuantity || 0)
            - Number(line.cancelledQuantity || 0)
            - Number(line.closedQuantity || 0),
        );
        await tx.quoteLine.update({
          where: { id: line.id },
          data: { cancelledQuantity: { increment: remaining }, status: 'cancelled', updatedAt: new Date() },
        });
      }
      await tx.quoteShare.updateMany({ where: { quoteId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      // The lead is lost only when nothing else is alive on it: another order or another open quote keeps it.
      const [otherLiveOrders, otherOpenQuotes] = await Promise.all([
        tx.salesOrder.count({ where: { leadId: quote.leadId, status: { not: 'cancelled' } } }),
        tx.quote.count({ where: { leadId: quote.leadId, id: { notIn: family.ids }, supersededByQuoteId: null, status: { notIn: CLOSED_QUOTE_STATUSES } } }),
      ]);
      const leadStage = otherLiveOrders > 0 ? 'won' : otherOpenQuotes > 0 ? null : 'lost';
      if (leadStage) await tx.lead.update({ where: { id: quote.leadId }, data: { stage: leadStage, updatedAt: new Date(), lastContactAt: new Date() } });
      const updated = await tx.quote.update({
        where: { id },
        data: {
          status: 'cancelled',
          approvalStatus: 'cancelled',
          approval: { ...((quote.approval as any) || {}), cancellation: { reason: cancellationReason, cancelledAt: new Date().toISOString(), cancelledBy: actorUserId, orderIds, advanceHeld } },
          updatedAt: new Date(),
        },
        include: quoteInclude,
      } as any) as any;
      await tx.auditEvent.create({
        data: {
          id: ulid(), actorUserId, action: 'quote.cancel', entityType: 'Quote', entityId: id,
          summary: `Cancelled ${quote.quoteNumber}`,
          metadata: { reason: cancellationReason, orderIds, pickListIds: activePickListIds, challanIds: pendingChallanIds, advanceHeld, leadStage },
        },
      });
      // Counted once, for the quote; its orders were cancelled because of it.
      await saveReasonUse(tx, given, { entityType: 'Quote', entityId: id, actorUserId, amount: Number(quote.commercialTotal || 0) });
      return { ...updated, cancelledOrders: orderResults, advanceHeld };
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    for (const order of cancelled.cancelledOrders || []) if (!order.alreadyCancelled) await this.notifyOrderCancelled(order, `quote cancelled, ${cancellationReason}`);
    return cancelled;
  }

  /**
   * Cancels one sales order, from a quote or made directly. Refused while any goods
   * are out of the warehouse and not returned, or while a live invoice exists.
   * Releases held stock, closes waiting (backordered) quantities and the purchase
   * shortfall not yet on a purchase order, cancels the pick list, pending challans
   * and the dispatch job. Receipts are left as they are; the advance is reported
   * so it can be refunded or used on another order.
   */
  async cancelSalesOrder(id: string, reason: string, actorUserId: string, options: { cancelPurchaseOrderIds?: string[] } = {}) {
    const given = await readReason(this.prisma, 'order_cancel', reason, { missing: 'Enter why the order is cancelled.' });
    const cancellationReason = given.text;
    const cancelPurchaseOrderIds = Array.from(new Set((options.cancelPurchaseOrderIds || []).filter(Boolean)));
    const result = await this.withSerializableRetry(() => this.prisma.$transaction(
      async (tx) => {
        const done = await this.cancelSalesOrderTx(tx, id, cancellationReason, actorUserId, { viaQuoteCancel: false, cancelPurchaseOrderIds });
        if (!done.alreadyCancelled) await saveReasonUse(tx, given, { entityType: 'SalesOrder', entityId: id, actorUserId, amount: done.totalAmount });
        return done;
      },
      { isolationLevel: 'Serializable', timeout: 30000 },
    ));
    if (!result.alreadyCancelled) await this.notifyOrderCancelled(result, cancellationReason);
    return result;
  }

  /** Open purchase orders bringing goods for an order, asked about when it is cancelled. */
  async salesOrderOpenPurchaseOrders(id: string) {
    return openPurchaseOrdersOfOrder(this.prisma, id);
  }

  /** The salesperson, the owners and dispatch hear of every cancelled order; purchase only when a PO is involved. */
  private async notifyOrderCancelled(result: any, reason: string) {
    const base = { type: 'sales_order_cancelled', entityType: 'SalesOrder', entityId: result.id, href: `/dashboard/orders/${result.id}` };
    const advance = result.advance?.amount > 0 ? ` Advance of ₹${result.advance.amount.toFixed(2)} stays on the customer's account to refund or use on another order.` : '';
    const told = { ...base, title: 'Sales order cancelled', message: `${result.orderNumber}${result.customerName ? ` (${result.customerName})` : ''} was cancelled${result.cancelledByName ? ` by ${result.cancelledByName}` : ''}: ${reason}.${advance}`, metadata: { reason, advance: result.advance } };
    const owner = result.ownerId ? await this.prisma.user.findUnique({ where: { id: result.ownerId }, select: { role: true } }) : null;
    const stillComing = result.purchaseOrdersKept || [];
    const takenOff = result.purchaseOrdersCancelled || [];
    const purchaseText = [
      takenOff.length ? `Tell the supplier it is cancelled: ${takenOff.map((po: any) => `${po.poNumber} (${po.vendorName}${po.wholePo ? '' : ', only this order\'s items'})`).join(', ')}.` : '',
      stillComing.length ? `Still coming on ${stillComing.map((po: any) => po.poNumber).join(', ')}. A new order for the same customer will use these goods; do not buy them again.` : '',
    ].filter(Boolean).join(' ');
    await this.notifications.createMany([
      // An owner who is also the salesperson is told once, with the other owners.
      ...(result.ownerId && owner?.role !== 'owner' ? [{ ...told, targetUserId: result.ownerId }] : []),
      { ...told, targetRole: 'owner' },
      { ...base, title: 'Order cancelled: do not send it', message: `${result.orderNumber} was cancelled. Its slips that had not left are cancelled and the goods are free again.`, href: '/dashboard/dispatch', targetRole: 'dispatch_ops', metadata: { pickListIds: result.pickListIds, challanIds: result.challanIds } },
      ...(purchaseText ? ['inventory_manager', 'office_staff'].map((targetRole) => ({ ...base, type: 'order_cancelled_purchase', title: 'Order cancelled: check its purchase order', message: `${result.orderNumber} was cancelled. ${purchaseText}`.slice(0, 1000), href: '/dashboard/procurement?view=orders', targetRole, metadata: { stillComing, takenOff } })) : []),
      ...(result.specialOrderReleased?.length ? [{ ...base, title: 'Special-order goods no longer needed', message: `${result.orderNumber} was cancelled. Special-order goods already received for it are no longer set aside: ${result.specialOrderReleased.map((row: any) => `${row.quantity} of ${row.sku}`).join(', ')}. Sell them on another order or return them to the supplier.`, href: '/dashboard/inventory', targetRole: 'inventory_manager', metadata: { specialOrderReleased: result.specialOrderReleased } }] : []),
    ]).catch(() => null);
  }

  private async withSerializableRetry<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await run();
      } catch (error: any) {
        // Also a deadlock: two orders of one load cancelled at once both write that load.
        if (error?.code !== 'P2002' && isRetryableTransactionError(error) && attempt < 4) {
          await new Promise((resolve) => setTimeout(resolve, 20 + Math.floor(Math.random() * 60) * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
  }

  /**
   * A revision of an ordered quote starts with what is already ordered, so
   * converting the revision orders only the difference. Ordered lines must stay,
   * in the same room, with at least the ordered quantity. Returns the new status
   * when anything was carried.
   */
  private async carryOrderedQuantitiesTx(tx: any, parentId: string, revision: any): Promise<string | null> {
    const parentLines = await tx.quoteLine.findMany({ where: { quoteId: parentId, orderedQuantity: { gt: 0 } } });
    if (!parentLines.length) return null;
    const revisionLines = await tx.quoteLine.findMany({ where: { quoteId: revision.id } });
    const byKey = new Map(revisionLines.map((line: any) => [line.lineKey, line]));
    const now = new Date();
    for (const parentLine of parentLines) {
      const ordered = Number(parentLine.orderedQuantity || 0);
      const target: any = byKey.get(parentLine.lineKey);
      const unit = String(parentLine.unit || '').toLowerCase();
      if (!target) throw new BadRequestException(`${parentLine.sku} in ${parentLine.area || 'General Selection'} has ${ordered} ${unit} on a sales order. Keep it in that room in the revision, or cancel the order first.`);
      if (Number(target.quantity || 0) < ordered) throw new BadRequestException(`${parentLine.sku} in ${parentLine.area || 'General Selection'} has ${ordered} ${unit} already ordered. The revision cannot have less than that.`);
      await tx.quoteLine.update({
        where: { id: target.id },
        data: { orderedQuantity: ordered, status: ordered >= Number(target.quantity || 0) ? 'fully_ordered' : 'partially_ordered', updatedAt: now },
      });
    }
    // Approval still decides first: a below-floor revision waits for the owner.
    if (['pending_approval', 'incomplete_pricing'].includes(revision.status)) return null;
    const lines = await tx.quoteLine.findMany({ where: { quoteId: revision.id } });
    const fullyOrdered = lines.every((line: any) => Number(line.orderedQuantity || 0) + Number(line.closedQuantity || 0) >= Number(line.quantity || 0));
    const status = fullyOrdered ? 'confirmed' : 'partially_ordered';
    await tx.quote.update({ where: { id: revision.id }, data: { status, confirmedAt: now, updatedAt: now } });
    return status;
  }

  /** Every version of a quote: the earlier ones it replaced, itself, and the current one. */
  private async quoteFamilyTx(tx: any, quoteId: string) {
    const ids: string[] = [quoteId];
    let cursor = await tx.quote.findUnique({ where: { id: quoteId }, select: { id: true, supersedesQuoteId: true, supersededByQuoteId: true } });
    let headId = quoteId;
    let back = cursor?.supersedesQuoteId || null;
    for (let guard = 0; back && guard < 50; guard += 1) {
      if (ids.includes(back)) break;
      ids.push(back);
      const row = await tx.quote.findUnique({ where: { id: back }, select: { supersedesQuoteId: true } });
      back = row?.supersedesQuoteId || null;
    }
    for (let guard = 0; cursor?.supersededByQuoteId && guard < 50; guard += 1) {
      if (ids.includes(cursor.supersededByQuoteId)) break;
      ids.push(cursor.supersededByQuoteId);
      headId = cursor.supersededByQuoteId;
      cursor = await tx.quote.findUnique({ where: { id: headId }, select: { id: true, supersedesQuoteId: true, supersededByQuoteId: true } });
    }
    return { ids, headId };
  }

  private async releaseReservationRowTx(tx: any, reservation: any, reason: string, actorUserId: string) {
    let released = 0;
    if (reservation.status === 'reserved') {
      const allocated = await tx.lotReservation.aggregate({ where: { reservationId: reservation.id, status: 'reserved' }, _sum: { quantity: true } });
      released = Number(allocated._sum?.quantity || 0);
      if (released > 0) {
        await releaseReservedLotsTx(tx, { reservation, reason, actorUserId });
      } else {
        await applyStockPostingTx(tx, {
          productId: reservation.productId, type: 'release', movementType: 'release', ledgerType: 'release',
          quantity: Number(reservation.quantity || 0), reservedDelta: -Number(reservation.quantity || 0),
          locationReservedDelta: -Number(reservation.quantity || 0), requireReserved: true,
          reason, relatedQuoteId: reservation.quoteId || null,
          referenceType: 'Reservation', referenceId: reservation.id, createdBy: actorUserId,
        });
      }
    }
    // A backordered row holds no stock; marking it released stops the next goods receipt from filling it.
    await tx.reservation.update({ where: { id: reservation.id }, data: { status: 'released', updatedAt: new Date() } });
    if (released > 0) await noteBookingTx(tx, { salesOrderLineId: reservation.salesOrderLineId, delta: -released, actorUserId, reason });
  }

  async cancelSalesOrderTx(tx: any, orderId: string, reason: string, actorUserId: string, options: { viaQuoteCancel: boolean; cancelPurchaseOrderIds?: string[] }) {
    const order = await tx.salesOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new NotFoundException('Sales order not found');
    const emptyAdvance = { amount: 0, receipts: [] as any[] };
    if (order.status === 'cancelled') {
      return { id: order.id, orderNumber: order.orderNumber, ownerId: order.ownerId, status: 'cancelled', alreadyCancelled: true, totalAmount: Number(order.totalAmount || 0), advance: emptyAdvance, pickListIds: [], challanIds: [] };
    }
    const [orderLines, invoices] = await Promise.all([
      tx.salesOrderLine.findMany({ where: { salesOrderId: orderId } }),
      tx.salesInvoice.findMany({ where: { salesOrderId: orderId, status: { not: 'void' } }, select: { invoiceNumber: true } }),
    ]);
    // Counted in pieces from the slips: the order line rounds down to whole boxes and would miss a part box.
    const slipLines = await tx.dispatchLine.findMany({ where: { salesOrderId: orderId }, select: { salesOrderLineId: true, status: true, dispatchedQuantity: true, returnedQuantity: true } }) as any[];
    const lineProducts = new Map(((await tx.product.findMany({ where: { id: { in: orderLines.map((line: any) => line.productId).filter(Boolean) } } })) as any[]).map((row) => [row.id, row]));
    for (const line of orderLines as any[]) {
      const product = line.productId ? lineProducts.get(line.productId) || null : null;
      const out = customerCounts(line, slipLines.filter((row) => row.salesOrderLineId === line.id), product).withCustomer;
      if (out <= 0) continue;
      throw new BadRequestException(`${order.orderNumber} cannot be cancelled: ${product ? sellingText(product, out) : `${out} ${String(line.unit || '').toLowerCase()}`} of ${line.sku} left the warehouse and have not come back. Record the return first, then cancel.`);
    }
    if (invoices.length) {
      throw new BadRequestException(`${order.orderNumber} cannot be cancelled while invoice ${invoices[0].invoiceNumber} is open on it. Cancel or credit the invoice first.`);
    }
    const now = new Date();

    // Challans that have not left.
    const pendingChallans = await tx.dispatchChallan.findMany({ where: { salesOrderId: orderId, status: 'pending' }, select: { id: true, loadId: true } });
    const challanIds = pendingChallans.map((challan: any) => challan.id);
    if (challanIds.length) {
      await tx.dispatchLine.updateMany({ where: { challanId: { in: challanIds }, dispatchedQuantity: 0, deliveredQuantity: 0 }, data: { status: 'cancelled', updatedAt: now } });
      await tx.shipment.updateMany({ where: { challanId: { in: challanIds }, status: { notIn: ['dispatched', 'delivered'] } }, data: { status: 'cancelled', updatedAt: now } });
      await cancelSlipsTx(tx, pendingChallans, actorUserId);
    }

    // Pick lists still on the floor; their stock is released with the reservations below.
    const activePicks = await tx.pickList.findMany({ where: { salesOrderId: orderId, status: { notIn: ['cancelled', 'dispatched'] } }, select: { id: true, metadata: true } });
    const pickListIds = activePicks.map((pick: any) => pick.id);
    if (pickListIds.length) {
      await tx.pickLine.updateMany({ where: { pickListId: { in: pickListIds }, status: { not: 'dispatched' } }, data: { status: 'cancelled', updatedAt: now } });
      for (const pick of activePicks) {
        await tx.pickList.update({
          where: { id: pick.id },
          data: { status: 'cancelled', cancelledAt: now, metadata: { ...((pick.metadata as any) || {}), cancelReason: `Order cancelled: ${reason}`, cancelledBy: actorUserId }, updatedAt: now },
        });
      }
    }

    // Held stock and waiting (backordered) quantities.
    const reservations = await tx.reservation.findMany({ where: { salesOrderId: orderId, status: { in: ['reserved', 'backordered'] } } });
    let releasedReserved = 0;
    let closedBackordered = 0;
    for (const reservation of reservations) {
      if (reservation.status === 'reserved') releasedReserved += Number(reservation.quantity || 0);
      else closedBackordered += Number(reservation.quantity || 0);
      await this.releaseReservationRowTx(tx, reservation, `Order ${order.orderNumber} cancelled: ${reason}`, actorUserId);
    }

    // Purchase shortfall: not yet on a purchase order is cancelled; already ordered from a supplier is left
    // on that purchase order (the goods arrive as free stock) and marked so the buyer can see why.
    const purchaseOrdersCancelled: any[] = [];
    for (const purchaseOrderId of options.cancelPurchaseOrderIds || []) {
      purchaseOrdersCancelled.push(await cancelOrderItemsOnPoTx(tx, { purchaseOrderId, salesOrderId: orderId, orderNumber: order.orderNumber, reason, actorUserId }));
    }
    const demands = await tx.purchaseDemand.findMany({ where: { sourceOrderId: orderId, status: { in: ['open', 'ordered', 'partial_received'] } } });
    let demandsCancelled = 0;
    const demandsOnPurchaseOrder: any[] = [];
    for (const demand of demands) {
      // Shared rule (common/demand-status.ts): off a PO it is cancelled; on a PO the part still to
      // order is dropped and the PO part stays on its PO, marked so the buyer can see why.
      const settled = await settleDemandOfCancelledOrderTx(tx, demand, { at: now, actorUserId, reason, orderNumber: order.orderNumber });
      if (settled.cancelled) demandsCancelled += 1;
      else demandsOnPurchaseOrder.push({ id: demand.id, sku: demand.sku, quantity: settled.quantity });
    }

    // Special-order tiles (no product record) already received and set aside for this order (gaps lane):
    // the set-aside count is cleared and the release is written to the stock ledger, the same way the
    // receipt and dispatch of these goods are recorded, so the goods show as free in the warehouse.
    const specialOrderReleased: Array<{ salesOrderLineId: string; sku: string; quantity: number }> = [];
    for (const line of orderLines) {
      const setAside = Number(line.allocatedQuantity || 0);
      if (line.productId || setAside <= 0) continue;
      await tx.stockLedgerEntry.create({
        data: {
          id: ulid(), productId: null, locationId: null, type: 'special_order_release', quantity: setAside, direction: 'out',
          referenceType: 'SalesOrder', referenceId: orderId, sourceDocumentNo: order.orderNumber,
          reason: `Special-order goods no longer set aside: order ${order.orderNumber} cancelled (${reason})`.slice(0, 500), createdBy: actorUserId,
          metadata: { salesOrderLineId: line.id, lineKey: line.lineKey, sku: line.sku, unit: line.unit, freeInWarehouse: true },
        },
      });
      specialOrderReleased.push({ salesOrderLineId: line.id, sku: line.sku, quantity: setAside });
    }

    await tx.salesOrderLine.updateMany({ where: { salesOrderId: orderId }, data: { status: 'cancelled', reservedQuantity: 0, backorderedQuantity: 0, allocatedQuantity: 0, updatedAt: now } });
    const documents = order.documents && typeof order.documents === 'object' ? order.documents as any : {};
    await tx.salesOrder.update({
      where: { id: orderId },
      data: { status: 'cancelled', documents: { ...documents, cancellation: { reason, cancelledAt: now.toISOString(), cancelledBy: actorUserId } }, updatedAt: now },
    });
    await tx.dispatchJob.updateMany({ where: { salesOrderId: orderId }, data: { status: 'cancelled', updatedAt: now } });
    await refreshCommissionTx(tx, { salesOrderId: orderId, kind: 'cancelled', reason: `Order cancelled: ${reason}`, actorUserId });

    // Stock this order held is free again: other orders waiting for the same items get it now (gaps lane).
    const freedProductIds = reservations.filter((row: any) => row.status === 'reserved' && row.productId).map((row: any) => String(row.productId));
    if (freedProductIds.length) await fillBackordersForProductsTx(tx, freedProductIds, { actorUserId, source: 'order_cancelled' });

    // Money already received stays posted; it is reported so it can be refunded or used elsewhere.
    const receipts = await tx.customerPayment.findMany({ where: { salesOrderId: orderId, status: 'posted' }, select: { id: true, receiptNumber: true, amount: true, unappliedAmount: true, metadata: true } });
    const advance = {
      // Money still held: what was already paid back is no longer an advance.
      amount: Number(receipts.reduce((sum: number, row: any) => sum + Number(row.amount || 0) - refundedFrom(row), 0).toFixed(2)),
      unapplied: Number(receipts.reduce((sum: number, row: any) => sum + Number(row.unappliedAmount || 0), 0).toFixed(2)),
      receipts: receipts.map((row: any) => ({ id: row.id, receiptNumber: row.receiptNumber, amount: Number(row.amount || 0), unappliedAmount: Number(row.unappliedAmount || 0) })),
    };

    let quoteStatus: string | null = null;
    if (!options.viaQuoteCancel && order.quoteId) {
      // The ordered quantity goes back onto the current version of the quote, so it can be ordered again or closed.
      const family = await this.quoteFamilyTx(tx, order.quoteId);
      const head = await tx.quote.findUnique({ where: { id: family.headId } });
      if (head && !['cancelled', 'closed'].includes(head.status)) {
        const headLines = await tx.quoteLine.findMany({ where: { quoteId: head.id } });
        const byKey = new Map(headLines.map((line: any) => [line.lineKey, line]));
        for (const line of orderLines) {
          const quoteLine: any = byKey.get(line.lineKey);
          if (!quoteLine) continue;
          const ordered = tidyQuantity(Math.max(0, Number(quoteLine.orderedQuantity || 0) - Number(line.orderedQuantity || 0)));
          await tx.quoteLine.update({ where: { id: quoteLine.id }, data: { orderedQuantity: ordered, status: ordered > 0 ? 'partially_ordered' : 'quoted', updatedAt: now } });
        }
        if (['partially_ordered', 'confirmed'].includes(head.status)) {
          const liveOrders = await tx.salesOrder.count({ where: { quoteId: { in: family.ids }, status: { not: 'cancelled' } } });
          quoteStatus = liveOrders > 0 ? 'partially_ordered' : head.sentAt ? 'sent' : 'draft';
          await tx.quote.update({ where: { id: head.id }, data: { status: quoteStatus, updatedAt: now } });
        }
      }
    }
    if (!options.viaQuoteCancel) {
      const liveOnLead = await tx.salesOrder.count({ where: { leadId: order.leadId, status: { not: 'cancelled' } } });
      if (!liveOnLead) {
        const lead = await tx.lead.findUnique({ where: { id: order.leadId }, select: { stage: true } });
        if (lead?.stage === 'won') await tx.lead.update({ where: { id: order.leadId }, data: { stage: order.quoteId ? 'quoted' : 'lost', updatedAt: now } });
      }
    }

    await tx.activity.create({
      data: { id: ulid(), leadId: order.leadId, quoteId: order.quoteId || null, userId: actorUserId, type: 'sales_order_cancelled', message: `${order.orderNumber} cancelled: ${reason}` },
    });
    const purchaseOrdersKept = (await openPurchaseOrdersOfOrder(tx, orderId)).map((po) => ({ id: po.id, poNumber: po.poNumber, vendorName: po.vendorName }));
    const [customerRow, actorRow] = await Promise.all([
      tx.customer.findUnique({ where: { id: order.customerId }, select: { name: true } }),
      tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } }),
    ]);
    const summary = { purchaseOrdersCancelled, purchaseOrdersKept, customerName: customerRow?.name || null, cancelledByName: actorRow?.name || null, releasedReserved, closedBackordered, demandsCancelled, demandsOnPurchaseOrder, pickListIds, challanIds, advance, quoteStatus, specialOrderReleased, customerId: order.customerId };
    await tx.auditEvent.create({
      data: { id: ulid(), actorUserId, action: 'sales_order.cancel', entityType: 'SalesOrder', entityId: orderId, summary: `Cancelled ${order.orderNumber}`, metadata: JSON.parse(JSON.stringify({ reason, quoteId: order.quoteId || null, viaQuoteCancel: options.viaQuoteCancel, ...summary })) },
    });
    return { id: order.id, orderNumber: order.orderNumber, ownerId: order.ownerId, status: 'cancelled', alreadyCancelled: false, quoteId: order.quoteId || null, totalAmount: Number(order.totalAmount || 0), ...summary };
  }

  private async generateQuoteNumber(customerName?: string | null): Promise<string> {
    // The shared counter keeps serials unique; only the visible name changes.
    // The counter re-syncs from every name format ever used, so it can always
    // recover past the highest serial already taken this year.
    const sequenced = await nextDocumentNumber(this.prisma as any, 'quote', 'QT', new Date(), {
      existingNumbers: async (prefixForYear) => {
        const year = Number(prefixForYear.split('/')[1]);
        const serial = await highestQuoteSerial(this.prisma, year);
        return serial ? [`${prefixForYear}${serial}`] : [];
      },
    });
    const [, yearText, serial] = sequenced.split('/');
    return quoteNameFor(customerName, Number(yearText), serial || sequenced);
  }

  /**
   * Hands a quote to another sales person. From now on the quote, its lead,
   * the lead's open follow-ups and open intents belong to the new person, and
   * so do orders converted from it later. What already happened stays as it
   * is: sales orders, invoices, collections and dispatch already created keep
   * their sales person, and every handover is kept on the quote with who,
   * when and why. Prices, lines and status are not touched.
   */
  async reassignOwner(quoteId: string, nextOwnerId: string, reasonInput: string, actor: { id: string; name?: string }) {
    const quote: any = await this.prisma.quote.findUnique({ where: { id: quoteId }, include: { owner: { select: { id: true, name: true } }, customer: { select: { name: true } } } } as any);
    if (!quote) throw new NotFoundException('Quote not found');
    if (quote.supersededByQuoteId) throw new BadRequestException('A newer version replaced this quote. Change the sales person on the current version.');
    const next = await this.prisma.user.findUnique({ where: { id: String(nextOwnerId || '') }, select: { id: true, name: true, role: true, active: true } });
    if (!next || !next.active || !['sales', 'sales_manager', 'owner', 'admin'].includes(next.role)) throw new BadRequestException('Choose an active sales person.');
    if (next.id === quote.ownerId) throw new BadRequestException(`${next.name} is already the sales person on ${quote.quoteNumber}.`);
    const given = await readOptionalReason(this.prisma, 'salesperson_change', reasonInput);
    const reason = given?.text || '';
    const previous = { id: quote.ownerId as string, name: String(quote.owner?.name || '') };
    const actorName = actor.name || (await this.actorName(actor.id));
    const at = new Date();
    const meta = this.parseQuoteMeta(quote.quoteMeta);
    const history = Array.isArray(meta.ownerHistory) ? meta.ownerHistory : [];
    const entry = { fromId: previous.id, fromName: previous.name, toId: next.id, toName: next.name, byId: actor.id, byName: actorName, at: at.toISOString(), reason };
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.quote.update({ where: { id: quote.id }, data: { ownerId: next.id, quoteMeta: { ...meta, ownerHistory: [...history, entry] }, updatedAt: at } as any });
      // The lead moves only if it was the previous person's; a lead someone else owns is left alone.
      const lead = quote.leadId ? await tx.lead.findUnique({ where: { id: quote.leadId }, select: { id: true, ownerId: true } }) : null;
      const leadMoved = Boolean(lead && lead.ownerId === previous.id);
      if (leadMoved) await tx.lead.update({ where: { id: lead!.id }, data: { ownerId: next.id, updatedAt: at } });
      const followUps = lead ? await tx.followUpTask.updateMany({ where: { leadId: lead.id, ownerId: previous.id, status: { in: ['pending', 'open'] } }, data: { ownerId: next.id, updatedAt: at } }) : { count: 0 };
      const intents = lead ? await (tx as any).leadIntent.updateMany({ where: { leadId: lead.id, ownerId: previous.id, status: { in: ['draft', 'pending_quote', 'in_quote'] } }, data: { ownerId: next.id, updatedAt: at } }) : { count: 0 };
      const keptOrders = await tx.salesOrder.count({ where: { quoteId: quote.id } });
      const message = `Sales person changed from ${previous.name || 'previous owner'} to ${next.name} by ${actorName}${reason ? ` (${reason})` : ''}.`;
      await tx.activity.create({ data: { id: ulid(), leadId: lead?.id || null, quoteId: quote.id, userId: actor.id, type: 'owner_changed', message } });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId: actor.id, action: 'quote.owner_change', entityType: 'Quote', entityId: quote.id, summary: `${quote.quoteNumber}: ${message}`,
        metadata: { from: previous, to: { id: next.id, name: next.name }, reason, leadMoved, followUpsMoved: followUps.count, intentsMoved: intents.count, ordersKept: keptOrders } } });
      await saveReasonUse(tx, given, { entityType: 'Quote', entityId: quote.id, actorUserId: actor.id });
      return { leadMoved, followUpsMoved: followUps.count, intentsMoved: intents.count, ordersKept: keptOrders };
    });
    await this.notifications.createMany([
      { title: 'Quote assigned to you', message: `${actorName} gave you ${quote.quoteNumber} (${quote.customer?.name || 'customer'})${reason ? `: ${reason}` : '.'}`, type: 'quote_assigned', entityType: 'Quote', entityId: quote.id, href: `/dashboard/quotes/${quote.id}`, targetUserId: next.id, metadata: { quoteNumber: quote.quoteNumber, fromId: previous.id } },
      ...(previous.id && previous.id !== actor.id ? [{ title: 'Quote moved to another sales person', message: `${quote.quoteNumber} (${quote.customer?.name || 'customer'}) is now with ${next.name}. Orders already made from it stay with you.`, type: 'quote_assigned', entityType: 'Quote', entityId: quote.id, href: '/dashboard/orders', targetUserId: previous.id, metadata: { quoteNumber: quote.quoteNumber, toId: next.id } }] : []),
    ]).catch(() => null);
    return { quoteId: quote.id, quoteNumber: quote.quoteNumber, from: previous, to: { id: next.id, name: next.name }, ...result };
  }

  /**
   * Quotes still open for a customer, newest first, so sales can see one is
   * already running before starting another. Quotes the viewer may not open
   * show their number and owner only.
   */
  async customerOpenQuotes(customerId: string, viewer: { id: string; canSeeAll: boolean }) {
    if (!customerId) return [];
    const rows: any[] = await this.prisma.quote.findMany({
      where: { customerId, supersededByQuoteId: null, status: { notIn: ['cancelled', 'superseded', 'closed', 'lost', 'expired', 'won'] } },
      select: { id: true, quoteNumber: true, status: true, quoteType: true, commercialTotal: true, createdAt: true, updatedAt: true, ownerId: true },
      orderBy: { updatedAt: 'desc' },
      take: 5,
    } as any);
    const ownerIds = Array.from(new Set(rows.map((row) => row.ownerId).filter(Boolean)));
    const owners = ownerIds.length ? await this.prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true } }) : [];
    return rows.map((row) => {
      const visible = viewer.canSeeAll || row.ownerId === viewer.id;
      return {
        id: visible ? row.id : null,
        quoteNumber: row.quoteNumber,
        status: row.status,
        quoteType: row.quoteType,
        total: visible ? Number(row.commercialTotal || 0) : null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        ownerName: owners.find((owner) => owner.id === row.ownerId)?.name || '',
        mine: row.ownerId === viewer.id,
      };
    });
  }

  private baseQuoteNumber(quote: any) {
    const meta = this.parseQuoteMeta(quote?.quoteMeta);
    if (meta.baseQuoteNumber) return String(meta.baseQuoteNumber);
    const number = String(quote?.quoteNumber || '');
    const suffix = revisionLetter(Number(quote?.versionNumber || 1));
    return suffix && number.endsWith(suffix) ? number.slice(0, -suffix.length) : number;
  }

  private async actorName(userId?: string | null) {
    if (!userId) return '';
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } }).catch(() => null);
    return String(user?.name || '');
  }

  private async shopTerms(): Promise<string> {
    return String((await this.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' }, select: { defaultTerms: true } }))?.defaultTerms || '').trim();
  }

  private serverMeta(meta: any) {
    const parsed = this.parseQuoteMeta(meta);
    return Object.fromEntries(SERVER_META_KEYS.filter((key) => parsed[key] !== undefined).map((key) => [key, parsed[key]]));
  }

  private commercialSignature(lines: any[], discount: { mode: string; value: number }, quoteType: string) {
    return JSON.stringify({
      quoteType,
      discount: { mode: discount.mode, value: Number(discount.value || 0) },
      lines: this.normalizeLines(lines).map((line: any) => COMMERCIAL_LINE_KEYS.map((key) => {
        const value = line?.[key];
        if (key === 'cuts') return Array.isArray(value) && value.length ? JSON.stringify(value.map((cut: any) => [Number(cut?.length), Number(cut?.width), cut?.unit, Number(cut?.pieces), cut?.note || ''])) : null;
        return value === undefined || value === null || value === '' ? null : typeof value === 'number' || /^-?\d+(\.\d+)?$/.test(String(value)) ? Number(value) : String(value).trim();
      })),
    });
  }

  // A quote counts as issued once every line was saved with confirmed pricing
  // or it was sent; later commercial edits then become lettered revisions.
  private isIssuedQuote(quote: any) {
    const meta = this.parseQuoteMeta(quote?.quoteMeta);
    if (meta.confirmedAt) return true;
    if (['sent', 'approved', 'confirmed', 'customer_followup', 'partially_ordered'].includes(String(quote?.status || ''))) return true;
    const lines = this.normalizeLines(quote?.lines);
    return quote?.pricingStatus === 'complete' && lines.length > 0 && lines.every((line: any) => line?.mrpConfirmedAt && line?.mrpConfirmedById);
  }

  // One product may appear in many rooms, but only once per room: order lines
  // are keyed by product and room.
  private assertUniqueProductPerArea(lines: any[]) {
    const seen = new Set<string>();
    for (const line of this.normalizeLines(lines)) {
      const productId = String(line?.productId || '').trim();
      if (!productId) continue;
      const key = `${productId}::${String(line.area || 'General Selection').trim()}`;
      if (seen.has(key)) {
        throw new BadRequestException(`${line.sku || line.name || 'An item'} is listed twice in ${line.area || 'General Selection'}. Combine the quantities into one line for that area.`);
      }
      seen.add(key);
    }
  }

  private defaultValidUntil(): Date {
    const date = new Date();
    date.setDate(date.getDate() + 30);
    return date;
  }

  private normalizeLines(lines: any) {
    if (!lines) return [];
    if (typeof lines === 'string') {
      try {
        return JSON.parse(lines);
      } catch {
        return [];
      }
    }
    return Array.isArray(lines) ? lines.map((line) => ({
      ...line,
      area: String(line.area || line.room || line.section || 'General Selection').trim() || 'General Selection',
      quoteImage: line.quoteImage || line.customImageUrl || '',
    })) : [];
  }

  private isTileLine(line: any) {
    return line?.type === 'tile' || line?.nonStock === true || String(line?.category || '').toLowerCase() === 'tiles';
  }

  private basisForQuoteUom(value: unknown) {
    const uom = String(value || 'PC').trim().toUpperCase();
    if (['SQFT', 'SQM', 'M2'].includes(uom)) return 'AREA';
    return uom === 'PC' ? 'PIECE' : 'BOX';
  }

  private normalizeTileLine(line: any, index: number, strictQuantity = false) {
    const tileCode = String(line.tileCode || line.sku || '').trim();
    const tileSize = String(line.tileSize || line.size || line.dimensions || '').trim();
    const coveragePerPack = Number(line.coveragePerPack || 0);
    const piecesPerPack = Math.max(1, Math.trunc(Number(line.piecesPerPack || line.pcsPerBox || 1)));
    const requestedBasis = String(line.rateBasis || '').trim().toUpperCase();
    const fallbackPricingUom = String(line.pricingUom || line.salesUom || line.unit || 'BOX').trim().toUpperCase();
    const rateBasis = (requestedBasis === 'PACK' ? 'BOX' : requestedBasis) || (['SQFT', 'SQM', 'M2'].includes(fallbackPricingUom)
      ? 'AREA'
      : fallbackPricingUom === 'PC' ? 'PIECE' : 'BOX');
    if (!['AREA', 'PIECE', 'BOX'].includes(rateBasis)) {
      throw new BadRequestException(`Tile ${tileCode || index + 1} price basis must be AREA, PIECE, or BOX`);
    }
    const pricingUom = rateBasis === 'PIECE'
      ? 'PC'
      : rateBasis === 'BOX'
        ? String(line.inventoryUom || line.purchaseUom || line.unit || 'BOX').trim().toUpperCase()
        : (['SQFT', 'SQM', 'M2'].includes(fallbackPricingUom) ? fallbackPricingUom : 'SQFT');
    const areaPriced = rateBasis === 'AREA';
    // Product and quote coveragePerPack remain canonical SQFT; only the
    // commercial quantity and requested area use the selected price UOM.
    const pricingCoveragePerPack = areaPriced ? tileCoveragePerPack(coveragePerPack, pricingUom) : null;
    const requestedArea = Number(line.requestedArea || 0);
    const requestedPieces = Number(line.requestedPieces || 0);
    const wastagePercent = Number(line.wastagePercent || 0);
    if (!Number.isFinite(requestedArea) || requestedArea < 0) throw new BadRequestException(`Tile ${tileCode || index + 1} requested area must be zero or greater`);
    if (!Number.isInteger(requestedPieces) || requestedPieces < 0) throw new BadRequestException(`Tile ${tileCode || index + 1} requested pieces must be a nonnegative whole number`);
    if (!Number.isFinite(wastagePercent) || wastagePercent < 0 || wastagePercent > 100) throw new BadRequestException(`Tile ${tileCode || index + 1} wastage must be between 0 and 100`);
    if (rateBasis === 'PIECE' && wastagePercent > 0) throw new BadRequestException(`Tile ${tileCode || index + 1} piece pricing does not use area wastage`);
    const areaWithWastage = requestedArea > 0 ? requestedArea * (1 + wastagePercent / 100) : 0;
    const calculatedPacks = areaPriced && areaWithWastage > 0
      ? Math.max(1, Math.ceil(areaWithWastage / pricingCoveragePerPack! - 1e-9))
      : rateBasis === 'PIECE' && requestedPieces > 0
        ? Math.ceil(requestedPieces / piecesPerPack)
        : 0;
    const inventoryUom = String(line.inventoryUom || line.purchaseUom || line.unit || 'BOX').trim().toUpperCase();
    const qty = calculatedPacks || (strictQuantity
      ? wholeQuantity(line.qty || line.quantity || 0, inventoryUom, `Tile ${tileCode || index + 1}`)
      : Math.trunc(Number(line.qty || line.quantity || 0)));
    if (!tileCode) throw new BadRequestException(`Tile row ${index + 1} needs a tile code`);
    if (!tileSize) throw new BadRequestException(`Tile ${tileCode} needs a tile size`);
    if (!Number.isFinite(qty) || qty <= 0) throw new BadRequestException(`Tile ${tileCode} needs a positive whole-number quantity`);
    return {
      ...line,
      type: 'tile',
      category: 'Tiles',
      productId: String(line.productId || '').trim(),
      sku: tileCode,
      name: String(line.name || `Tile ${tileCode} ${tileSize}`).trim(),
      tileCode,
      tileSize,
      dimensions: tileSize,
      uom: inventoryUom.toLowerCase(),
      unit: inventoryUom,
      inventoryUom,
      pricingUom,
      rateBasis,
      piecesPerPack,
      pcsPerBox: piecesPerPack,
      coveragePerPack,
      pricingCoveragePerPack,
      requestedArea: areaPriced && requestedArea > 0 ? requestedArea : null,
      requestedPieces: rateBasis === 'PIECE' && requestedPieces > 0 ? requestedPieces : null,
      wastagePercent,
      requiredArea: areaPriced ? areaWithWastage || null : null,
      requiredPieces: rateBasis === 'PIECE' ? qty * piecesPerPack : null,
      calculatedPacks: qty,
      coveredArea: pricingCoveragePerPack ? Number((qty * pricingCoveragePerPack).toFixed(6)) : null,
      qty,
      quantity: qty,
      pricingQuantity: areaPriced ? Number((qty * pricingCoveragePerPack!).toFixed(6))
        : rateBasis === 'PIECE' ? qty * piecesPerPack : qty,
      pricingVersion: RETAIL_LADDER_VERSION,
      priceRateBasis: rateBasis,
      mrpRateBasis: rateBasis,
      mrpInclusive: line.mrpInclusive ?? null,
      nrpMode: line.nrpMode || 'PERCENT_OFF_MRP',
      nrpInput: line.nrpInput ?? 0,
      specialMode: line.specialMode || 'NONE',
      specialInput: line.specialInput ?? 0,
      taxRate: lineGstRate(line),
      area: String(line.area || line.room || line.section || 'General Selection').trim() || 'General Selection',
      quoteImage: line.quoteImage || line.customImageUrl || '',
      source: 'product-master-tile',
      inventoryTracked: true,
      nonStock: false,
    };
  }

  /** The sizes to cut of a stone line, checked. Other goods have none. */
  private lineCuts(line: any, product: any) {
    if (!isAreaStock(product)) return undefined;
    try { return readCuts(line.cuts); } catch (error) { throw new BadRequestException(`${line.name || product.name}: ${(error as Error).message}`); }
  }

  /** A tile line must count the way stock counts the tile now, or the order would hold boxes as pieces (or pieces as boxes). */
  private async assertTileUnitsTx(tx: any, lines: any[]) {
    const ids = Array.from(new Set(lines.map((line) => line.productId).filter(Boolean)));
    const tiles = ids.length ? await tx.product.findMany({ where: { id: { in: ids }, category: { equals: 'Tiles', mode: 'insensitive' }, piecesPerPack: { gt: 1 } } }) : [];
    const byId = new Map<string, any>(tiles.map((product: any) => [product.id, product]));
    for (const line of lines) {
      const tile = byId.get(line.productId); const unit = String(line.inventoryUom || line.unit || '').trim().toUpperCase();
      const byBox = ['BOX', 'PACK', 'CARTON'].includes(unit);
      // The selling unit decides, not stockFactor: a tile whose stock is kept in boxes too (base unit BOX) has factor 1 and is still counted by the box.
      const tileByBox = ['BOX', 'PACK', 'CARTON'].includes(String(tile?.unit || '').trim().toUpperCase());
      if (!tile || !unit || (!byBox && !['PC', 'PCS', 'PIECE', 'NOS'].includes(unit)) || byBox === tileByBox) continue;
      throw new BadRequestException(`${tile.sku} is counted by the ${tileByBox ? 'box' : 'piece'} in Product Master, but this line is by the ${byBox ? 'box' : 'piece'}. Check the tile's unit, then add the line again. Nothing was saved.`);
    }
  }

  /**
   * A quote is a snapshot. For each line being saved this finds the price it already has on the quote, so a later
   * price change in Product Master stays out. The price is always read from the saved quote, never from the screen.
   * A line the person moved to today's price (takeCurrentPrice), or removed and added again, is priced from Product Master.
   */
  private keepQuotedPrices(linesInput: any, savedInput: any, matchByRoom = true): { lines: any[]; prices: Map<number, any> } {
    const saved = this.normalizeLines(savedInput).filter((line: any) => line.productId && String(line.pricingVersion || '') === RETAIL_LADDER_VERSION);
    const prices = new Map<number, any>();
    const lines = this.normalizeLines(linesInput).map(({ takeCurrentPrice, ...line }: any, index: number) => {
      if (takeCurrentPrice === true) return line;
      const same = saved.filter((row: any) => row.productId === line.productId);
      const before = same.find((row: any) => row.lineKey && row.lineKey === line.lineKey)
        || (matchByRoom ? same.find((row: any) => !(row.lineKey && line.lineKey) && row.area === line.area) : undefined)
        // Copied to another room, or a line without a key: the screen still shows the quoted price.
        || same.find((row: any) => hasOwnPrice(row) && hasOwnPrice(line) && Math.abs(Number(row.mrpInclusive) - Number(line.mrpInclusive)) < 0.005);
      if (!before) return line;
      const typedRate = Number(line.nrpInput || 0) > 0;
      if (hasOwnPrice(before)) {
        prices.set(index, before);
        // The price came in while the screen still showed none: take its selling rate too.
        return hasOwnPrice(line) || line.mrpInclusive == null || typedRate ? line : { ...line, ...Object.fromEntries(RATE_KEYS.map((key) => [key, before[key]])) };
      }
      // Still without a price on the quote: if there is one now, start from the item's own selling rate.
      return hasOwnPrice(line) || typedRate ? line : { ...line, nrpMode: undefined, nrpInput: undefined };
    });
    return { lines, prices };
  }

  /**
   * Items quoted before they had a price take it once it is set in Product Master. Only lines without a price on
   * quotes still marked "incomplete pricing" are touched; the quote stays a draft until someone presses Confirm.
   * Runs right after a price is saved, and once a minute for anything missed.
   */
  async fillMissingPrices(productIds?: string[], actorUserId?: string): Promise<number> {
    if (productIds && !productIds.length) return 0;
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT DISTINCT q."id" FROM "Quote" q
      JOIN "QuoteLine" l ON l."quoteId" = q."id"
      JOIN "Product" p ON p."id" = l."productId"
      WHERE q."status" = 'incomplete_pricing' AND q."supersededByQuoteId" IS NULL
        AND COALESCE(l."mrpInclusive", 0) <= 0 AND p."defaultMrpInclusive" > 0 AND p."status" = 'active'
        ${productIds ? Prisma.sql`AND p."id" = ANY(${productIds})` : Prisma.empty}`);
    let filled = 0;
    for (const { id } of rows) {
      // One quote that cannot be filled (for example, someone is saving it) never stops the others.
      try { if (await this.fillMissingPricesOf(id, actorUserId)) filled += 1; } catch (error) {
        this.logger.warn(`Prices not filled on quote ${id}: ${(error as Error).message}`);
      }
    }
    return filled;
  }

  private async fillMissingPricesOf(id: string, actorUserId?: string): Promise<boolean> {
    const current = await this.findById(id);
    // Prices are typed before GST, so they do not fit an old quote whose prices include it.
    if (current.status !== 'incomplete_pricing' || current.supersededByQuoteId || this.quoteTaxTreatment(current) !== 'EXCLUSIVE') return false;
    if (this.isPastValidity(current) && await this.quoteExpiryEnabled()) return false;
    const [orders, carried] = await Promise.all([
      this.prisma.salesOrder.count({ where: { quoteId: id, status: { not: 'cancelled' } } }),
      this.prisma.quoteLine.count({ where: { quoteId: id, orderedQuantity: { gt: 0 } } }),
    ]);
    if (orders > 0 || carried > 0) return false;
    const filled: any[] = [];
    const lines: any[] = [];
    for (const line of this.normalizeLines(current.lines)) {
      let next = line;
      if (!hasOwnPrice(line) && String(line.pricingVersion || '') === RETAIL_LADDER_VERSION) {
        try {
          const [priced] = await this.assertQuoteLines([{ ...line, nrpMode: undefined, nrpInput: undefined }], 'filling a missing price', true, true);
          if (hasOwnPrice(priced)) { next = { ...priced, taxTreatment: 'EXCLUSIVE' }; filled.push(next); }
        } catch (error) {
          // For example the tile is now priced per piece and the quote asked for sq ft: a person has to look at it.
          this.logger.warn(`${current.quoteNumber}: ${line.sku} keeps no price: ${(error as Error).message}`);
        }
      }
      lines.push(next);
    }
    if (!filled.length) return false;
    const pricing = priceQuoteLines(lines, this.quoteDiscountForQuote(current), { requireMrp: false });
    const approvalReason = await this.applyDiscountLimit(pricing);
    const incomplete = pricing.pricingErrors.length > 0;
    const total = addMoney(pricing.totals.grandTotal, Number(current.chargesTotal || 0));
    const now = new Date();
    const meta = this.parseQuoteMeta(current.quoteMeta);
    const since = [...(sameInstant(meta.priceFill?.at, current.updatedAt) ? meta.priceFill.since || [] : []), new Date(current.updatedAt).toISOString()].slice(-50);
    const nextLines = this.withMrpConfirmation(pricing.lines, null);
    const availabilityIssues = await this.getAvailabilityIssues(pricing.lines);
    const items = filled.map((line) => `${line.sku} (MRP ₹${Number(line.mrpInclusive).toLocaleString('en-IN')})`).join(', ');
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.quote.updateMany({ where: { id, updatedAt: current.updatedAt, status: 'incomplete_pricing' }, data: { updatedAt: now } });
      if (claimed.count !== 1) throw new BadRequestException('the quote was saved at the same moment; the next pass tries again');
      const saved = await tx.quote.update({ where: { id }, data: {
        lines: nextLines,
        commercialTotal: total,
        pricingStatus: incomplete ? 'incomplete' : 'complete',
        status: incomplete ? 'incomplete_pricing' : pricing.requiresApproval ? 'pending_approval' : 'draft',
        approvalStatus: incomplete ? 'incomplete' : pricing.requiresApproval ? 'pending' : 'approved',
        quoteMeta: { ...meta, quoteDiscount: { mode: pricing.quoteDiscountMode, value: pricing.quoteDiscountValue, allocatedInclusive: pricing.totals.quoteDiscountInclusive }, priceFill: { at: now.toISOString(), since } },
        approval: {
          requestedAt: now.toISOString(),
          reason: pricing.requiresApproval ? approvalReason : 'missing_price_filled_from_product_master',
          availabilityIssues, pricing: pricing.totals, discountPercent: pricing.quoteDiscountPercent, total,
          requiresPriceApproval: pricing.requiresApproval, totalDiscountPercent: pricing.totalDiscountPercent, discountLimitPercent: pricing.discountLimitPercent,
          pricingReadiness: pricing.pricingErrors,
        },
      } } as any);
      await tx.quoteLine.deleteMany({ where: { quoteId: id } });
      await this.syncQuoteLinesTx(tx, saved, nextLines);
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId: actorUserId || 'system', action: 'quote.price_filled', entityType: 'Quote', entityId: id,
        summary: `${current.quoteNumber}: missing price filled for ${items}`,
        metadata: { quoteNumber: current.quoteNumber, previousTotal: Number(current.commercialTotal || 0), total,
          lines: filled.map((line) => ({ productId: line.productId, sku: line.sku, area: line.area, mrpInclusive: line.mrpInclusive, nrpMode: line.nrpMode, nrpInput: line.nrpInput })) } } });
    }, { timeout: 15000 });
    const left = pricing.pricingErrors.length;
    await this.notifications.createMany([{
      title: 'Price added to your quote',
      message: `${current.quoteNumber}: ${items} now has a price. ${incomplete ? `${left} item${left === 1 ? ' is' : 's are'} still without one.` : pricing.requiresApproval ? 'It waits for price approval.' : 'Open it, check the total and press Confirm quote.'}`,
      type: 'quote_ready', entityType: 'Quote', entityId: id, href: `/dashboard/quotes/${id}`, targetUserId: current.ownerId,
    }]);
    return true;
  }

  private async assertQuoteLines(linesInput: any, action: string, useProductPricing = false, allowMissingMrp = false, keptPrices?: Map<number, any>) {
    const lines = this.normalizeLines(linesInput);
    if (!lines.length) {
      throw new BadRequestException(`At least one Product Master SKU or tile row is required before ${action}`);
    }

    const productLines = lines;
    const missingProduct = productLines.find((line: any) => !String(line.productId || '').trim());
    if (missingProduct) {
        throw new BadRequestException(`Every quote row, including tile designs, must be selected from Product Master before ${action}`);
    }

    const productIds: string[] = Array.from(new Set(productLines.map((line: any) => String(line.productId || '').trim()).filter(Boolean) as string[]));
    const products = productIds.length
      ? await this.prisma.product.findMany({ where: { id: { in: productIds } } })
      : [];
    const productMap = new Map(products.map((product) => [product.id, product]));

    return lines.map((typed: any, index: number) => {
      let line = typed;
      const productId = String(line.productId || '').trim();
      const product = productMap.get(productId) as any;
      if (!product || product.status !== 'active') {
        throw new BadRequestException(`${line.name || line.sku || `Line ${index + 1}`} is not an active Product Master SKU`);
      }
      // A line already priced on this quote keeps that price; only its quantity and pack details are read from Product Master.
      const keptPrice = keptPrices?.get(index);
      const priceFromMaster = useProductPricing && !keptPrice;
      if (keptPrice) line = { ...line, ...Object.fromEntries(KEPT_PRICE_KEYS.map((key) => [key, keptPrice[key]])) };
      const assertSameUnit = (basis: string, unit: string) => {
        const quoted = String(keptPrice?.inventoryUom || '').trim().toUpperCase();
        if (basis === 'BOX' && quoted && quoted !== unit) throw new BadRequestException(`${product.sku} is now sold by the ${unit} in Product Master, but its price on this quote is per ${quoted}. Remove the line and add the item again.`);
      };
      if (line.cuts !== undefined) line = { ...line, cuts: this.lineCuts(line, product) };
      if (line.remark !== undefined) {
        const problem = remarkProblem(line.remark);
        if (problem) throw new BadRequestException(`${line.name || product.name}: ${problem}`);
        line = { ...line, remark: cleanRemark(line.remark) };
      }
      if (this.isTileLine(line) || String(product.category || '').toLowerCase() === 'tiles') {
        const inventoryUom = String((useProductPricing ? null : line.inventoryUom || line.unit) || product.purchaseUom || product.unit || 'BOX').trim().toUpperCase();
        const productSalesUom = String(product.salesUom || product.unit || inventoryUom).trim().toUpperCase();
        const productPiecesPerPack = Math.max(1, Math.trunc(Number(product.piecesPerPack || 1)));
        const productCoveragePerPack = Number(product.coveragePerPack || 0);
        const stockPiecesPerUnit = inventoryUom === 'PC' ? 1 : productPiecesPerPack;
        const stockCoverageSqFt = inventoryUom === 'PC'
          ? productCoveragePerPack / productPiecesPerPack : productCoveragePerPack;
        const productPricing = priceFromMaster ? tilePricingChoice(product.priceRateBasis, product.priceUom) : null;
        const historicalBasis = String(line.rateBasis || line.priceRateBasis || line.mrpRateBasis || product.priceRateBasis || 'AREA').trim().toUpperCase();
        const historicalUom = String(line.pricingUom || line.priceUom || (historicalBasis === 'PIECE' ? 'PC' : historicalBasis === 'BOX' ? inventoryUom : 'SQFT')).trim().toUpperCase();
        const rateBasis = productPricing ? productPricing.priceRateBasis : historicalBasis;
        const pricingUom = productPricing ? productPricing.priceUom : historicalUom;
        if (productPricing) {
          const clientAreaUnit = String(line.pricingUom || '').trim().toUpperCase();
          const clientBasis = String(line.rateBasis || line.priceRateBasis || '').trim().toUpperCase();
          const meaningfulBasisChange = clientBasis && clientBasis !== rateBasis
            && ((clientBasis === 'AREA' && Number(line.requestedArea || 0) > 0)
              || (clientBasis === 'PIECE' && Number(line.requestedPieces || 0) > 0));
          if (meaningfulBasisChange || (rateBasis === 'AREA' && ['SQFT', 'SQM', 'M2'].includes(clientAreaUnit) && clientAreaUnit !== pricingUom)) {
            throw new BadRequestException(`${product.sku} price unit changed in Product Master. Refresh the quote and confirm requested quantities in ${pricingUom}.`);
          }
        }
        assertSameUnit(rateBasis, inventoryUom);
        if (rateBasis !== 'BOX' && !(!priceFromMaster && rateBasis === 'AREA' && pricingUom === 'M2')) {
          tilePricingChoice(rateBasis, pricingUom);
        }
        const defaultMrp = product.defaultMrpInclusive != null ? Number(product.defaultMrpInclusive) : null;
        const defaultNrp = product.defaultNrpInclusive != null ? Number(product.defaultNrpInclusive) : null;
        const masterUnitMatches = String(product.priceRateBasis || 'AREA').toUpperCase() === rateBasis
          && String(product.priceUom || 'SQFT').toUpperCase() === pricingUom;
        const fallbackMrp = priceFromMaster || masterUnitMatches ? defaultMrp : null;
        const fallbackNrp = priceFromMaster || masterUnitMatches ? defaultNrp : null;
        const tileMrpMissing = priceFromMaster && (!Number.isFinite(defaultMrp) || Number(defaultMrp) <= 0);
        if (tileMrpMissing && !allowMissingMrp) {
          throw new BadRequestException(`${product.sku} needs a verified Product Master MRP per ${pricingUom} before ${action}. Add it in Product Master → MRP Readiness.`);
        }
        return this.normalizeTileLine({
          ...line, productId: product.id, sku: product.sku, name: product.name, brand: product.brand,
          tileSize: line.tileSize || product.dimensions, dimensions: product.dimensions,
          media: ProductsService.mediaHasImage(line.media) ? line.media : product.media || {},
          inventoryUom, pricingUom, rateBasis, sourceSalesUom: productSalesUom,
          mrpInclusive: tileMrpMissing ? 0 : priceFromMaster ? defaultMrp : line.mrpInclusive ?? line.mrp ?? fallbackMrp,
          floorPriceInclusive: priceFromMaster ? (product.floorPriceInclusive == null ? null : Number(product.floorPriceInclusive)) : line.floorPriceInclusive,
          nrpMode: tileMrpMissing ? 'PERCENT_OFF_MRP' : line.nrpMode || (fallbackNrp != null ? 'FIXED_NRP' : 'PERCENT_OFF_MRP'),
          nrpInput: tileMrpMissing ? 0 : line.nrpInput ?? (fallbackNrp != null ? fallbackNrp : 0),
          specialMode: tileMrpMissing ? 'NONE' : line.specialMode || 'NONE',
          specialInput: tileMrpMissing ? 0 : line.specialInput ?? 0,
          mrpSource: priceFromMaster ? 'PRODUCT_MASTER' : line.mrpSource || (fallbackMrp != null ? product.mrpSource || 'PRODUCT_DEFAULT' : 'QUOTE_ENTRY'),
          piecesPerPack: useProductPricing ? stockPiecesPerUnit : line.piecesPerPack ?? stockPiecesPerUnit,
          coveragePerPack: useProductPricing ? stockCoverageSqFt : line.coveragePerPack ?? stockCoverageSqFt,
        }, index, useProductPricing);
      }
      // Fresh input (useProductPricing) refuses a fraction; lines already saved keep the old whole-number reading.
      const qty = useProductPricing
        ? sellingQuantityOf(line.qty || line.quantity || 0, product, product.salesUom || product.unit || line.unit, product.sku)
        : storedQuantity(line, product);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new BadRequestException(`${product.sku} needs a positive whole-number quantity`);
      }
      const productBasis = String(product.priceRateBasis || '').toUpperCase() === 'PACK' ? 'BOX' : String(product.priceRateBasis || '').toUpperCase();
      const isChemical = String(product.category || '').trim().toLowerCase() === 'chemicals';
      // Product Master owns the MRP basis. Older imports saved an MRP without a
      // basis, so derive it from the master's own units instead of blocking.
      const masterBasis = productBasis || this.basisForQuoteUom(product.priceUom || product.salesUom || product.purchaseUom || product.unit);
      const requestedBasis = String(isChemical ? 'BOX' : priceFromMaster ? masterBasis : line.priceRateBasis || line.mrpRateBasis || line.rateBasis || masterBasis).toUpperCase();
      const rateBasis = requestedBasis === 'PACK' ? 'BOX' : requestedBasis;
      assertSameUnit(rateBasis, isChemical ? chemicalUnit(product.unit) : String(product.purchaseUom || product.unit || 'PC').trim().toUpperCase());
      const basisMatches = masterBasis === rateBasis;
      const defaultMrp = basisMatches && product.defaultMrpInclusive != null ? Number(product.defaultMrpInclusive) : null;
      const defaultNrp = basisMatches && product.defaultNrpInclusive != null ? Number(product.defaultNrpInclusive) : null;
      const mrpMissing = priceFromMaster && (!basisMatches || !Number.isFinite(defaultMrp) || Number(defaultMrp) <= 0);
      if (mrpMissing && !allowMissingMrp) {
        throw new BadRequestException(`${product.sku} needs a verified Product Master MRP per ${rateBasis === 'PIECE' ? 'PC' : rateBasis === 'AREA' ? 'area unit' : 'BOX'} before ${action}. Add it in Product Master → MRP Readiness.`);
      }
      // An empty line media object must not hide the product's (design) image.
      const media = ProductsService.mediaHasImage(line.media) ? line.media : product.media || {};
      return {
        ...line,
        productId: product.id,
        sku: product.sku,
        name: product.name,
        category: product.category,
        brand: product.brand,
        finish: product.finish,
        dimensions: product.dimensions,
        unit: isChemical ? chemicalUnit(product.unit) : product.unit,
        // A stone line says so itself, so its sq ft are never read as a whole number later.
        ...(isAreaStock(product) ? { baseUom: product.baseUom, coveragePerPack: 1, piecesPerPack: 1, pricingQuantity: qty } : {}),
        inventoryUom: isChemical ? chemicalUnit(product.unit) : String((useProductPricing ? null : line.inventoryUom) || product.purchaseUom || product.unit || 'PC').trim().toUpperCase(),
        pricingUom: isChemical ? chemicalUnit(product.unit) : String((priceFromMaster ? null : line.pricingUom) || product.priceUom || (rateBasis === 'PIECE' ? 'PC' : product.salesUom || product.unit) || 'PC').trim().toUpperCase(),
        qty,
        quantity: qty,
        pricingVersion: RETAIL_LADDER_VERSION,
        rateBasis,
        priceRateBasis: rateBasis,
        mrpRateBasis: rateBasis,
        mrpInclusive: mrpMissing ? 0 : priceFromMaster ? defaultMrp : line.mrpInclusive ?? line.mrp ?? defaultMrp,
        floorPriceInclusive: priceFromMaster ? (product.floorPriceInclusive == null ? null : Number(product.floorPriceInclusive)) : line.floorPriceInclusive,
        nrpMode: mrpMissing ? 'PERCENT_OFF_MRP' : line.nrpMode || (defaultNrp != null ? 'FIXED_NRP' : 'PERCENT_OFF_MRP'),
        nrpInput: mrpMissing ? 0 : line.nrpInput ?? (defaultNrp != null ? defaultNrp : 0),
        specialMode: mrpMissing ? 'NONE' : line.specialMode || 'NONE',
        specialInput: mrpMissing ? 0 : line.specialInput ?? 0,
        mrpSource: priceFromMaster ? 'PRODUCT_MASTER' : line.mrpSource || product.mrpSource || (defaultMrp != null ? 'PRODUCT_DEFAULT' : 'QUOTE_ENTRY'),
        taxRate: lineGstRate(line),
        media,
        area: String(line.area || line.room || line.section || 'General Selection').trim() || 'General Selection',
        quoteImage: line.quoteImage || line.customImageUrl || '',
        source: 'product-master',
        inventoryTracked: true,
        nonStock: false,
      };
    });
  }

  private async persistQuoteLineImages(lines: any[]) {
    const cache = new Map<string, string>();
    const persisted: any[] = [];
    for (const line of lines) {
      const media = line?.media && typeof line.media === 'object' ? line.media : {};
      const gallery = Array.isArray(media.gallery) ? media.gallery : Array.isArray(media.images) ? media.images : [];
      const firstGallery = typeof gallery[0] === 'string' ? gallery[0] : gallery[0]?.url;
      const source = String(line.quoteImage || line.customImageUrl || media.primaryUrl || media.primaryImage || firstGallery || '').trim();
      if (!source) {
        persisted.push(line);
        continue;
      }
      let stored = cache.get(source);
      if (!stored) {
        try {
          stored = await this.storedImages.persistRemoteImage(source);
          cache.set(source, stored);
        } catch (error: any) {
          const detail = error?.response?.message || error?.message || 'the image could not be imported';
          throw new BadRequestException(`${line.sku || line.name || 'Quote line'} image was not saved: ${detail}`);
        }
      }
      persisted.push({ ...line, quoteImage: stored, customImageUrl: stored });
    }
    return persisted;
  }

  private normalizeDisplayMode(value?: string) {
    return String(value || '').toLowerCase() === 'selection' ? 'selection' : 'priced';
  }

  private normalizeQuoteType(value?: string | null, linesInput?: any[]) {
    const raw = String(value || '').trim().toLowerCase().replace(/[\s/&-]+/g, '_');
    if (['tile', 'tiles', 'tile_quote', 'tile_quotation'].includes(raw)) return 'tile';
    if (['cp', 'cp_sanitary', 'cp_sanitaryware', 'cp___sanitary', 'cp_quote', 'sanitary'].includes(raw)) return 'cp_sanitary';
    const lines = this.normalizeLines(linesInput);
    return lines.some(inTileFamily)
      ? 'tile'
      : 'cp_sanitary';
  }

  private async governedQuoteBrandMetadata(quoteTypeInput: string, existingMeta?: any) {
    const quoteType = this.normalizeQuoteType(quoteTypeInput);
    const existing = this.parseQuoteMeta(existingMeta);
    if (Array.isArray(existing.selectedBrandIds)) {
      const ids = Array.from(new Set<string>(existing.selectedBrandIds.map((brandId: unknown) => String(brandId)).filter(Boolean))).slice(0, 100);
      const snapshot = Array.isArray(existing.brandSelectionSnapshot)
        ? existing.brandSelectionSnapshot
          .map((brand: any) => ({
            id: String(brand?.id || '').trim(),
            name: String(brand?.name || '').trim(),
            code: String(brand?.code || '').trim(),
            logoUrl: String(brand?.logoUrl || this.parseQuoteMeta(brand?.metadata).logoUrl || '').trim(),
          }))
          .filter((brand: any) => brand.id && brand.logoUrl)
          .slice(0, 100)
        : undefined;
      return {
        showBrandLogos: ids.length > 0,
        selectedBrandIds: ids,
        ...(snapshot ? { brandSelectionSnapshot: snapshot } : {}),
        brandSelectionSource: existing.brandSelectionSource || 'locked_quote_snapshot',
        brandSelectionMode: existing.brandSelectionMode || 'snapshot',
        brandSelectionFamily: existing.brandSelectionFamily || quoteType,
        brandSelectionSnapshotAt: existing.brandSelectionSnapshotAt || existing.createdAt || new Date().toISOString(),
      };
    }

    const [settings, brands] = await Promise.all([
      this.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' } }),
      this.prisma.productBrand.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    ]);
    const familyMode = quoteType === 'tile'
      ? (settings as any)?.tileQuoteBrandSelectionMode
      : (settings as any)?.cpSanitaryQuoteBrandSelectionMode;
    const familyIds = quoteType === 'tile'
      ? (settings as any)?.tileQuoteBrandIds
      : (settings as any)?.cpSanitaryQuoteBrandIds;
    const mode = String(familyMode || (settings as any)?.quoteBrandSelectionMode || 'all').trim().toLowerCase();
    const configuredIds = Array.isArray(familyIds)
      ? familyIds
      : (Array.isArray((settings as any)?.quoteBrandIds) ? (settings as any).quoteBrandIds : []);
    const configured = new Set(configuredIds.map((brandId: unknown) => String(brandId)));
    const eligible = brands.filter((brand: any) => {
      const metadata = this.parseQuoteMeta(brand.metadata);
      return metadata.quoteEnabled !== false && Boolean(String(metadata.logoUrl || '').trim());
    });
    const selectedBrands = mode === 'none'
      ? []
      : eligible.filter((brand: any) => mode === 'all' || configured.has(String(brand.id)));
    const selectedBrandIds = selectedBrands.map((brand: any) => String(brand.id));
    return {
      showBrandLogos: selectedBrandIds.length > 0,
      selectedBrandIds,
      brandSelectionSnapshot: selectedBrands.map((brand: any) => ({
        id: String(brand.id),
        name: String(brand.name || ''),
        code: String(brand.code || ''),
        logoUrl: String(this.parseQuoteMeta(brand.metadata).logoUrl || ''),
      })),
      brandSelectionSource: 'global_quote_family_settings',
      brandSelectionMode: ['all', 'selected', 'none'].includes(mode) ? mode : 'all',
      brandSelectionFamily: quoteType,
      brandSelectionSnapshotAt: new Date().toISOString(),
    };
  }

  private assertQuoteTypeEligibility(quoteTypeInput: string, linesInput: any[], action: string) {
    const quoteType = this.normalizeQuoteType(quoteTypeInput, linesInput);
    const lines = this.normalizeLines(linesInput);
    const invalid = lines.find((line: any) => {
      return quoteType === 'tile' ? !inTileFamily(line) : inTileFamily(line);
    });
    if (!invalid) return quoteType;
    const label = invalid.sku || invalid.name || 'One selected item';
    if (quoteType === 'tile') {
      throw new BadRequestException(`${label} cannot be added while ${action}. Tile quotations accept only Tiles and Chemicals, granite and other stone.`);
    }
    throw new BadRequestException(`${label} cannot be added while ${action}. CP & Sanitary quotations exclude Tiles and Chemicals, granite and other stone.`);
  }

  private async resolveConsultingArchitect(architectId?: string | null) {
    const id = String(architectId || '').trim();
    if (!id) return null;
    const architect = await (this.prisma as any).architect.findUnique({ where: { id } });
    if (!architect) throw new BadRequestException('Consulting architect was not found');
    if (String(architect.status || '').toLowerCase() === 'inactive') {
      throw new BadRequestException('Consulting architect is inactive');
    }
    return architect;
  }

  private normalizeQuoteMeta(meta: any, lines: any[]) {
    const parsed = this.parseQuoteMeta(meta);
    const areas = Array.from(new Set(this.normalizeLines(lines).map((line: any) => String(line.area || 'General Selection'))));
    return {
      preparedBy: parsed.preparedBy || '',
      showBrandLogos: parsed.showBrandLogos !== false,
      selectedBrandIds: Array.isArray(parsed.selectedBrandIds) ? parsed.selectedBrandIds.map(String) : undefined,
      remarks: parsed.remarks && !/^prepared from quote studio\.?$/i.test(String(parsed.remarks).trim()) ? parsed.remarks : '',
      areas,
      ...parsed,
      // Terms and bank details are kept only when typed for this quote; an
      // empty value means the document uses the current Settings text.
      terms: quoteOwnText(parsed.terms),
      bankDetails: quoteOwnText(parsed.bankDetails),
    };
  }

  private parseQuoteMeta(meta: any) {
    if (typeof meta !== 'string') return meta && typeof meta === 'object' ? meta : {};
    try { return JSON.parse(meta || '{}'); } catch { return {}; }
  }

  // A quote keeps the GST treatment it was created with; only quotes created
  // after GST-on-top was introduced are EXCLUSIVE.
  private quoteTaxTreatment(quote: any): 'INCLUSIVE' | 'EXCLUSIVE' {
    if (String(this.parseQuoteMeta(quote?.quoteMeta)?.taxTreatment || '').toUpperCase() === 'EXCLUSIVE') return 'EXCLUSIVE';
    return this.normalizeLines(quote?.lines).some((line: any) => String(line?.taxTreatment || '').toUpperCase() === 'EXCLUSIVE') ? 'EXCLUSIVE' : 'INCLUSIVE';
  }

  private withTaxTreatment(lines: any[], taxTreatment: 'INCLUSIVE' | 'EXCLUSIVE') {
    return lines.map((line) => ({ ...line, taxTreatment }));
  }

  private quoteDiscountInput(meta: any, fallback: number) {
    const parsed = this.parseQuoteMeta(meta);
    const configured = parsed?.quoteDiscount;
    if (configured && typeof configured === 'object') {
      const rawMode = String(configured.mode || configured.type || 'PERCENT').toUpperCase();
      return { mode: ['AMOUNT', 'FIXED', 'FIXED_AMOUNT'].includes(rawMode) ? 'FIXED_AMOUNT' : 'PERCENT', value: Number(configured.value || 0) };
    }
    return { mode: 'PERCENT', value: Number(fallback || 0) };
  }

  private quoteDiscountForQuote(quote: any) {
    return this.quoteDiscountInput(quote?.quoteMeta, Number(quote?.discountPercent || 0));
  }

  private getLinesTotal(lines: any, quoteDiscountPercent = 0) {
    return priceQuoteLines(this.normalizeLines(lines), quoteDiscountPercent).totals.grandTotal;
  }

  /** A discount above the limit in Settings waits for the owner, the same way a below-floor rate does. */
  private async applyDiscountLimit(pricing: any): Promise<string> {
    const settings = await this.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' }, select: { approvalDiscountThreshold: true } });
    const limit = settings ? Number(settings.approvalDiscountThreshold) : 100;
    const belowFloor = pricing.floorBreaches.length > 0;
    pricing.discountLimitPercent = limit;
    pricing.requiresApproval = belowFloor || pricing.totalDiscountPercent > limit + 0.005;
    return belowFloor ? 'below_floor_rate_requires_owner_approval' : 'discount_above_limit_requires_owner_approval';
  }

  private ensureCommercialReady(quote: any, action: string) {
    const lines = this.normalizeLines(quote?.lines);
    this.assertQuoteTypeEligibility(
      this.normalizeQuoteType(quote?.quoteType || this.parseQuoteMeta(quote?.quoteMeta)?.quoteType, lines),
      lines,
      action,
    );
    const quoteVersion = String(quote?.pricingVersion || this.parseQuoteMeta(quote?.quoteMeta)?.pricingVersion || '');
    const legacyOrIncomplete = quote?.status === 'incomplete_pricing'
      || quote?.pricingStatus === 'incomplete'
      || quoteVersion !== RETAIL_LADDER_VERSION
      || lines.some((line: any) => String(line?.pricingVersion || '') !== RETAIL_LADDER_VERSION);
    if (legacyOrIncomplete) {
      throw new BadRequestException({
        message: `Cannot ${action}: this quote has legacy or incomplete pricing.`,
        code: 'QUOTE_PRICING_MIGRATION_REQUIRED',
        field: 'pricingVersion',
        remediation: 'Open the quote, verify MRP, NRP, basis and any special discount for every line, then save the pricing snapshot.',
      });
    }
    const pricing = priceQuoteLines(lines, this.quoteDiscountForQuote(quote), { requireMrp: true });
    const missingIndex = lines.findIndex((line: any) => !line.mrpConfirmedAt || !line.mrpConfirmedById);
    if (missingIndex >= 0) {
      const line = lines[missingIndex];
      throw new BadRequestException({
        // Usually the quote was last saved as a draft, which leaves pricing unconfirmed.
        message: `This quote is saved as a draft, so its prices are not confirmed yet (first unconfirmed line: ${line.sku || line.name || `line ${missingIndex + 1}`}). Press Confirm quote first.`,
        code: 'QUOTE_MRP_CONFIRMATION_REQUIRED',
        field: 'mrp',
        lineKey: line.lineKey || line.quoteLineId || String(missingIndex),
        remediation: 'Open the quote and press Confirm quote. Then try again.',
      });
    }
    // Only the approval action itself may pass a pending approval (the old wording test also let "marking the quote approved" through).
    if (quote?.approvalStatus === 'pending' && action !== 'approving this quote') {
      throw new BadRequestException(`Cannot ${action}: owner approval is still required for its price.`);
    }
    if (quote?.approvalStatus === 'rejected') {
      const note = (quote?.approval as any)?.rejection?.note;
      throw new BadRequestException(`Cannot ${action}: the owner did not approve this price${note ? ` (${note})` : ''}. Change the price and save the quote.`);
    }
    return pricing;
  }

  /**
   * One-off items will not be restocked: an order beyond what is left is refused,
   * before any stock is reserved. "Supplier can get more" (makeProductRegular) turns
   * the item into a regular one, and the order then waits for stock as usual.
   */
  private async assertOneOffStockTx(tx: any, lines: Array<{ productId?: string | null; qty?: number; quantity?: number }>) {
    await assertOneOffOrderStockTx(tx, lines);
  }

  private async createReservationsForSalesOrder(tx: any, args: { quote: any; salesOrder: any; lines: any[]; salesOrderLines: any[]; actorUserId?: string; batches?: Map<string, Array<{ lotId: string; quantity: number }>> }) {
    const { quote, salesOrder, lines, salesOrderLines } = args;
    const existing = await tx.reservation.count({ where: { salesOrderId: salesOrder.id } });
    if (existing > 0) return;
    const normalizedLines = this.normalizeLines(lines);
    const lineProductIds = Array.from(new Set(normalizedLines.map((line: any) => line.productId).filter(Boolean))) as string[];
    const lineProducts = lineProductIds.length ? await tx.product.findMany({ where: { id: { in: lineProductIds } } }) : [];
    const productById = new Map(lineProducts.map((product: any) => [product.id, product]));

    for (const [index, line] of normalizedLines.entries()) {
      const productId = line.productId;
      const orderedQty = Number(line.qty || line.quantity || 0);
      if (!productId || orderedQty <= 0) continue;
      // Stock is counted in base units (pieces for a boxed tile); the order line in selling units.
      const product = productById.get(productId);
      const quantity = toBaseQty(product, orderedQty);
      const lineKey = String(line.lineKey || this.quoteLineKey(line, index));
      // Match on the quote line when there is one; a direct order has none, so match on the line key.
      const salesOrderLine = salesOrderLines.find((row: any) => (line.quoteLineId && row.quoteLineId === line.quoteLineId) || row.lineKey === lineKey);

      // In-transit and excluded locations cannot be promised (stock lane, B2).
      const available = await reservableLotQuantityTx(tx, productId);
      // A tile sold by the box that may not be sold loose holds whole boxes only: 60 Box ordered with
      // 503 pc free at 10 a box holds 50 Box and waits for 10 Box; the 3 loose pieces stay free.
      // Same rule as the fill when stock comes in (common/backorder-fill fillableQuantity).
      const factor = stockFactor(product);
      let reserveQty = Math.min(quantity, available);
      if (reserveQty < quantity && factor > 1 && !(product as any)?.allowLoose && !isAreaStock(product as any)) reserveQty = Math.floor(reserveQty / factor) * factor;
      const backorderQty = Math.max(0, quantity - reserveQty);

      if (reserveQty > 0) {
        if (!salesOrderLine) throw new BadRequestException(`Could not match ${line.sku || 'a line'} to its order line to reserve stock. Nothing was saved; try again.`);
        const reservation = await tx.reservation.create({
          data: {
            id: ulid(),
            quoteId: quote.id || null,
            salesOrderId: salesOrder.id,
            salesOrderLineId: salesOrderLine?.id || null,
            productId,
            quantity: reserveQty,
            status: 'reserved',
            updatedAt: new Date(),
          },
        });
        const allocations = await reserveAvailableLotsTx(tx, {
          reservationId: reservation.id, salesOrderLineId: salesOrderLine?.id,
          productId, quantity: reserveQty, actorUserId: quote.ownerId, quoteId: quote.id || null,
          orderNumber: salesOrder.orderNumber, batches: args.batches?.get(lineKey),
        });
        const locations = Array.from(new Set(allocations.map((row: any) => row.locationId)));
        await tx.reservation.update({
          where: { id: reservation.id }, data: { locationId: locations.length === 1 ? locations[0] : null, updatedAt: new Date() },
        });
        await noteBookingTx(tx, { salesOrderLineId: salesOrderLine.id, delta: reserveQty, actorUserId: args.actorUserId || quote.ownerId || salesOrder.ownerId });
      }

      if (backorderQty > 0) {
        await tx.reservation.create({
          data: {
            id: ulid(),
            quoteId: quote.id || null,
            salesOrderId: salesOrder.id,
            salesOrderLineId: salesOrderLine?.id || null,
            productId,
            quantity: backorderQty,
            status: 'backordered',
            updatedAt: new Date(),
          },
        });
      }
      if (salesOrderLine) {
        const reservedSelling = Math.min(orderedQty, toSellingQtyFloor(product, reserveQty));
        const backorderedSelling = tidyQuantity(Math.max(0, orderedQty - reservedSelling));
        await tx.salesOrderLine.update({
          where: { id: salesOrderLine.id },
          data: {
            reservedQuantity: reservedSelling,
            backorderedQuantity: backorderedSelling,
            status: backorderedSelling > 0 ? (reservedSelling > 0 ? 'partial_ready' : 'backordered') : 'reserved',
            updatedAt: new Date(),
          },
        });
        if (reserveQty > 0) {
          // Order history (AuditEvent convention): what the order took from stock when it was made.
          const unit = String(salesOrderLine.unit || (product as any)?.unit || 'PC').toUpperCase();
          const sku = (product as any)?.sku || line.sku || 'Item';
          await tx.auditEvent.create({
            data: {
              id: ulid(), actorUserId: args.actorUserId || quote.ownerId || salesOrder.ownerId, action: 'order.stock_reserved',
              entityType: 'SalesOrder', entityId: salesOrder.id,
              summary: `${reservedSelling} ${unit} of ${sku} reserved for ${salesOrder.orderNumber} from stock${backorderedSelling > 0 ? `; ${backorderedSelling} ${unit} waiting for stock` : ''}.`,
              metadata: {
                salesOrderId: salesOrder.id, salesOrderLineId: salesOrderLine.id, productId, sku, quantity: reservedSelling, unit,
                baseQuantity: readQty(product, reserveQty), waitingQuantity: backorderedSelling, waitingBaseQuantity: readQty(product, backorderQty),
              },
            },
          });
        }
      }
    }
  }

  private async createPurchaseDemandForSalesOrderTx(tx: any, args: { quote: any; salesOrder: any; lines: any[] }) {
    const { quote, salesOrder } = args;
    const backorders = await tx.reservation.findMany({
      where: { salesOrderId: salesOrder.id, status: 'backordered' },
      orderBy: { createdAt: 'asc' },
    });
    const productIds = Array.from(new Set(backorders.map((reservation: any) => reservation.productId).filter(Boolean)));
    const products = productIds.length ? await tx.product.findMany({ where: { id: { in: productIds } } }) : [];
    const productMap = new Map(products.map((product: any) => [product.id, product]));
    const rows: any[] = [];

    for (const reservation of backorders) {
      const product = productMap.get(reservation.productId) as any;
      if (!product) continue;
      rows.push({
        id: ulid(),
        sourceType: 'backorder_reservation',
        sourceLineKey: `reservation:${reservation.id}`,
        sourceOrderId: salesOrder.id,
        sourceQuoteId: quote.id || null,
        sourceReservationId: reservation.id,
        customerId: quote.customerId,
        ownerId: quote.ownerId,
        productId: product.id,
        sku: product.sku,
        name: product.name,
        category: product.category,
        brand: product.brand,
        finish: product.finish,
        unit: String(product.baseUom || 'PC').toUpperCase(),
        quantity: Number(reservation.quantity || 0),
        status: 'open',
        vendorName: product.brand || null,
        notes: `${salesOrder.orderNumber} shortage for ${quote.quoteNumber || 'direct order'}`,
        metadata: {
          orderNumber: salesOrder.orderNumber,
          quoteNumber: quote.quoteNumber || null,
          source: quote.id ? 'sales_order_conversion' : 'direct_sales_order',
        },
        updatedAt: new Date(),
      });
    }

    if (!rows.length) return;
    await tx.purchaseDemand.createMany({ data: rows, skipDuplicates: true });
  }

  private tileDemandKey(orderId: string, line: any, index: number) {
    return `tile:${orderId}:${String(line.tileCode || line.sku || index).trim()}:${index}`;
  }

  /**
   * Frees what a quote still holds without a live order behind it: holds made before
   * reservations carried an order, and anything left on an order that is already
   * cancelled. Holds of live orders are never touched here; cancel the order for that.
   */
  private async releaseReservationsTx(tx: any, quoteId: string, reason: string, actorUserId = 'system') {
    const cancelledOrders = await tx.salesOrder.findMany({ where: { quoteId, status: 'cancelled' }, select: { id: true } });
    const reservations = await tx.reservation.findMany({
      where: {
        quoteId,
        status: { in: ['reserved', 'backordered'] },
        OR: [{ salesOrderId: null }, ...(cancelledOrders.length ? [{ salesOrderId: { in: cancelledOrders.map((row: any) => row.id) } }] : [])],
      },
    });
    for (const reservation of reservations) {
      const balance = reservation.status === 'reserved' ? await tx.inventoryBalance.findUnique({ where: { productId: reservation.productId } }) : null;
      if (reservation.status === 'reserved' && !balance) {
        await tx.reservation.update({ where: { id: reservation.id }, data: { status: 'released', updatedAt: new Date() } });
        continue;
      }
      await this.releaseReservationRowTx(tx, reservation, reason, actorUserId);
    }
    if (cancelledOrders.length) {
      // Demands of an order already cancelled that still have something to order: the same rule as
      // the order cancel (never-ordered ones cancelled, a part-ordered one keeps only its PO part).
      // Demands wholly on a PO were settled by the cancel itself and are left as they are.
      const demands = await tx.purchaseDemand.findMany({ where: { sourceOrderId: { in: cancelledOrders.map((row: any) => row.id) }, status: { in: ACTIVE_DEMAND_STATUSES } } });
      const orderNumbers = new Map<string, string>((await tx.salesOrder.findMany({ where: { id: { in: cancelledOrders.map((row: any) => row.id) } }, select: { id: true, orderNumber: true } })).map((row: any) => [row.id, row.orderNumber]));
      const now = new Date();
      for (const demand of demands) {
        const neverOrdered = demand.status === 'open' && Number(demand.orderedQuantity || 0) === 0;
        const partToDrop = demandOnPurchaseOrder(demand) && demandNotOnPoQuantity(demand) > 0;
        if (!neverOrdered && !partToDrop) continue;
        await settleDemandOfCancelledOrderTx(tx, demand, { at: now, actorUserId, reason, orderNumber: orderNumbers.get(String(demand.sourceOrderId)) || null });
      }
    }
    await syncSalesOrderLinesForQuoteTx(tx, quoteId);
  }

  private async getAvailabilityIssues(lines: any[]) {
    const issues: any[] = [];
    const normalized = this.normalizeLines(lines);
    const productIds = Array.from(new Set(normalized.map((line: any) => String(line.productId || '')).filter(Boolean))) as string[];
    const [truth, products] = await Promise.all([
      inventoryTruthByProduct(this.prisma, productIds),
      productIds.length ? this.prisma.product.findMany({ where: { id: { in: productIds } } }) : Promise.resolve([] as any[]),
    ]);
    const productById = new Map((products as any[]).map((product) => [product.id, product]));
    for (const line of normalized) {
      const productId = line.productId;
      const quantity = Number(line.qty || line.quantity || 0);
      if (!productId || quantity <= 0) continue;
      // Stock is counted in base units (pieces); the quote line in selling units (boxes).
      const product = productById.get(productId);
      const requestedBase = toBaseQty(product, quantity);
      const availableBase = (truth.get(productId) || zeroInventoryTruth(productId)).available;
      if (availableBase < requestedBase) {
        const available = toSellingQtyFloor(product, availableBase);
        issues.push({
          productId,
          sku: line.sku,
          name: line.name,
          requested: quantity,
          available,
          shortage: Math.max(0, quantity - available),
          requestedBase,
          availableBase,
          factor: stockFactor(product),
          approvalReason: 'availability_shortage',
        });
      }
    }
    return issues;
  }

  private async releaseReservations(quoteId: string, reason: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.releaseReservationsTx(tx, quoteId, reason);
    }, { timeout: 15000 });
  }

  /** today / week / month in India days (common/india-time.ts). */
  private rangeWhere(range?: string) {
    return indiaDateWhere(range);
  }

  private async audit(actorUserId: string, action: string, entityId: string, summary: string, metadata: any) {
    await this.prisma.auditEvent.create({
      data: {
        id: ulid(),
        actorUserId,
        action,
        entityType: 'Quote',
        entityId,
        summary,
        metadata,
      },
    }).catch(() => {});
  }
}
