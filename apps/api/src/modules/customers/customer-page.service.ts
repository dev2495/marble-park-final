import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { hasPermission } from '../auth/rbac';
import { isPrivileged, rightIsOff, type SessionUser } from '../auth/session-context';
import { sellingText } from '../common/backorder-fill';
import { indianMobile } from '../common/phone';
import { ADVANCE_KEY_PREFIX, loadOrderMoney } from '../receivables/order-money';
import { CustomerAdvancesService } from '../receivables/customer-advances.service';
import { loadHeldMoney } from '../receivables/sent-due';

export const TIMELINE_KINDS = ['quotes', 'orders', 'goods', 'returns', 'payments', 'reminders', 'notes'] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

const VIEW_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops'];
const QUOTE_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff'];
const WAITING_QUOTE = ['incomplete_pricing', 'draft', 'pending_approval', 'approved', 'sent', 'customer_followup', 'partially_ordered'];
const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
const num = (value: unknown) => Number(value || 0);
const iso = (value: unknown) => (value ? new Date(value as any).toISOString() : null);

/** What one person may see of a customer. The same rules as the order, quote, lead and account lists. */
type Scope = {
  orders: 'all' | 'own'; quotes: 'all' | 'own' | 'none'; leads: 'all' | 'own' | 'none';
  /** The whole account: money kept on account and payments without an order. */
  account: boolean;
  /** Every waiting or unlinked payment, not only those on orders this person sees. */
  waiting: boolean;
};

/** Everything about one customer on one page. Reads only; no cost is ever read. */
@Injectable()
export class CustomerPageService {
  constructor(private prisma: PrismaService, private advances: CustomerAdvancesService) {}

  private scope(user: SessionUser): Scope {
    const account = hasPermission(user, 'payments.manage');
    if (!VIEW_ROLES.includes(user.role) && !account) throw new ForbiddenException('This action is restricted');
    const deskQuotes = ((isPrivileged(user) || user.role === 'office_staff') && !rightIsOff(user, 'quotes.manage')) || hasPermission(user, 'quotes.manage');
    const deskLeads = isPrivileged(user) || user.role === 'office_staff';
    return {
      orders: account || isPrivileged(user) || ['office_staff', 'dispatch_ops'].includes(user.role) ? 'all' : 'own',
      quotes: deskQuotes ? 'all' : QUOTE_ROLES.includes(user.role) ? 'own' : 'none',
      leads: deskLeads ? 'all' : user.role === 'sales' ? 'own' : 'none',
      account, waiting: account || hasPermission(user, 'payments.confirm_cash'),
    };
  }

  /** The customer and the scope, or a refusal. Someone who sees only their own work needs some with this customer. */
  private async open(id: string, user: SessionUser) {
    const scope = this.scope(user);
    const customer = await this.prisma.customer.findUnique({ where: { id: String(id || '') }, include: { billingProfiles: { where: { archivedAt: null }, select: { id: true, name: true, gstin: true }, orderBy: { name: 'asc' } } } });
    if (!customer) throw new NotFoundException('Customer not found');
    if (scope.orders === 'own') {
      const mine = { customerId: customer.id, ownerId: user.id };
      const [order, quote, lead] = await Promise.all([
        this.prisma.salesOrder.findFirst({ where: mine, select: { id: true } }), this.prisma.quote.findFirst({ where: mine, select: { id: true } }), this.prisma.lead.findFirst({ where: mine, select: { id: true } }),
      ]);
      if (!order && !quote && !lead) throw new ForbiddenException('You have no quote, order or lead with this customer yet, so this page is restricted.');
    }
    return { scope, customer };
  }

  async page(id: string, user: SessionUser) {
    const { scope, customer } = await this.open(id, user);
    const ownOrders = scope.orders === 'own' ? { ownerId: user.id } : {};
    const ownSql = scope.orders === 'own' ? Prisma.sql`AND so."ownerId" = ${user.id}` : Prisma.empty;
    const quoteWhere: any = { customerId: customer.id, supersededByQuoteId: null, status: { in: WAITING_QUOTE }, ...(scope.quotes === 'own' ? { ownerId: user.id } : {}) };
    // Returns and waiting money have no link to their order in the schema, so own orders are named by id.
    const ownIds = scope.orders === 'own' ? (await this.prisma.salesOrder.findMany({ where: { customerId: customer.id, ownerId: user.id }, select: { id: true } })).map((row) => row.id) : null;
    const returnWhere: any = { customerId: customer.id, ...(ownIds ? { salesOrderId: { in: ownIds } } : {}) };
    const waitingWhere: any = { customerId: customer.id, status: 'waiting', ...(scope.waiting ? {} : { OR: [{ requestedBy: user.id }, { salesOrderId: ownIds ? { in: ownIds } : { not: null } }] }) };
    const [unpaid, open, quoteCount, quotes, lastReturn, returnCount, waiting, held, lastOrder, lastQuote, advance] = await Promise.all([
      // A paid order is skipped, as on the money lists; one with goods returned is read again.
      this.prisma.salesOrder.findMany({
        where: { customerId: customer.id, ...ownOrders, status: { not: 'cancelled' }, OR: [{ paymentStatus: { not: 'paid' } }, { lineItems: { some: { returnedQuantity: { gt: 0 } } } }] },
        select: { id: true, orderNumber: true, createdAt: true, promisedDate: true, paymentMode: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT o.*, COUNT(*) OVER ()::int AS "count", COUNT(*) FILTER (WHERE o."ready") OVER ()::int AS "readyCount" FROM (
          SELECT so."id", so."orderNumber", so."createdAt", so."promisedDate", so."paymentMode", so."totalAmount"::float8 AS "total",
            SUM(l."reservedQuantity" + l."allocatedQuantity") > 0 AS "ready", SUM(l."backorderedQuantity") > 0 AS "waiting",
            SUM(l."dispatchedQuantity") > SUM(l."deliveredQuantity") AS "onRoad", SUM(l."dispatchedQuantity") > 0 AS "partSent"
          FROM "SalesOrder" so JOIN "SalesOrderLine" l ON l."salesOrderId" = so."id" AND l."status" <> 'cancelled'
          WHERE so."customerId" = ${customer.id} AND so."status" NOT IN ('cancelled', 'closed', 'void') ${ownSql}
          GROUP BY so."id" HAVING SUM(l."deliveredQuantity") < SUM(l."orderedQuantity")
        ) o ORDER BY o."ready" DESC, o."createdAt" DESC LIMIT 20`),
      scope.quotes === 'none' ? 0 : this.prisma.quote.count({ where: quoteWhere }),
      scope.quotes === 'none' ? [] : this.prisma.quote.findMany({ where: quoteWhere, select: { id: true, quoteNumber: true, status: true, commercialTotal: true, createdAt: true, sentAt: true }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 10 }),
      this.prisma.returnOrder.findFirst({ where: returnWhere, select: { returnNumber: true, createdAt: true }, orderBy: { createdAt: 'desc' } }),
      this.prisma.returnOrder.count({ where: returnWhere }),
      this.prisma.paymentRequest.findMany({ where: waitingWhere, select: { salesOrderId: true, amount: true } }),
      scope.account ? loadHeldMoney(this.prisma, [customer.id]) : null,
      this.prisma.salesOrder.findFirst({ where: { customerId: customer.id, ...ownOrders }, select: { createdAt: true, owner: { select: { name: true } } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.quote.findFirst({ where: { customerId: customer.id, ...(scope.quotes === 'all' ? {} : { ownerId: user.id }) }, select: { createdAt: true, owner: { select: { name: true } } }, orderBy: { createdAt: 'desc' } }),
      hasPermission(user, 'payments.record') && !customer.isWalkIn ? this.advances.held(customer.id) : null,
    ]);
    const money = await loadOrderMoney(this.prisma, unpaid.map((row) => row.id));
    const sumOf = (rows: any[]) => rows.reduce((sum, row) => sum + paise(row.amount), 0) / 100;
    const owing = unpaid.map((row) => {
      const reading = money.get(row.id);
      return { id: row.id, orderNumber: row.orderNumber, createdAt: iso(row.createdAt), paymentMode: row.paymentMode, bill: reading?.bill || 0, received: reading?.received || 0, credits: reading?.credits || 0, balance: reading?.balance || 0, cashWaiting: sumOf(waiting.filter((entry) => entry.salesOrderId === row.id)) };
    }).filter((row) => row.balance > 0);
    const latest = [lastOrder, lastQuote].filter(Boolean).sort((a, b) => b!.createdAt.getTime() - a!.createdAt.getTime())[0];
    return {
      customer: {
        id: customer.id, name: customer.name, phone: customer.mobile, whatsapp: indianMobile(customer.mobile) ? `91${indianMobile(customer.mobile)}` : null, email: customer.email, city: customer.city, address: customer.siteAddress,
        gstNo: customer.gstNo, notes: customer.notes, since: iso(customer.createdAt), walkIn: customer.isWalkIn, billingNames: customer.billingProfiles,
      },
      salesperson: latest?.owner?.name || null,
      sees: { ownOnly: scope.orders === 'own', quotes: scope.quotes !== 'none', account: scope.account },
      money: {
        toPay: owing.reduce((sum, row) => sum + paise(row.balance), 0) / 100, since: owing[0]?.createdAt || null, orderCount: owing.length, orders: owing.slice(0, 50),
        onAccount: held ? (held.get(customer.id) || 0) / 100 : null,
        // What a new order could use now. The receipts behind it are for people who see the whole account.
        advance: advance ? { available: advance.available, waiting: advance.waiting, receipts: scope.account ? advance.receipts : [] } : null,
      },
      openOrders: { count: num(open[0]?.count), readyCount: num(open[0]?.readyCount), rows: open.map((row) => ({ id: row.id, orderNumber: row.orderNumber, createdAt: iso(row.createdAt), promisedDate: iso(row.promisedDate), onCredit: row.paymentMode === 'credit', total: num(row.total), ready: Boolean(row.ready), waiting: Boolean(row.waiting), onRoad: Boolean(row.onRoad), partSent: Boolean(row.partSent) })) },
      quotes: { count: quoteCount, rows: (quotes as any[]).map((row) => ({ id: row.id, quoteNumber: row.quoteNumber, status: row.status, total: num(row.commercialTotal), at: iso(row.sentAt || row.createdAt), sent: Boolean(row.sentAt) })) },
      returns: { count: returnCount, last: lastReturn ? { number: lastReturn.returnNumber, at: iso(lastReturn.createdAt) } : null },
      cashWaiting: { count: waiting.length, amount: sumOf(waiting) },
      can: this.can(user, scope, customer.isWalkIn),
    };
  }

  /** Buttons the server will accept from this person. */
  private can(user: SessionUser, scope: Scope, walkIn: boolean) {
    return {
      quote: !walkIn && ((QUOTE_ROLES.includes(user.role) && !rightIsOff(user, 'quotes.manage')) || hasPermission(user, 'quotes.manage')),
      payOnOrder: hasPermission(user, 'payments.record'), takeAdvance: !walkIn && hasPermission(user, 'payments.record'), refund: !walkIn && ['admin', 'owner'].includes(user.role) && scope.account, payOnAccount: !walkIn && scope.account, statement: !walkIn && scope.account,
      edit: !walkIn && ['admin', 'owner', 'sales_manager', 'sales', 'office_staff'].includes(user.role),
    };
  }

  /**
   * One list of what happened, newest first, in pages. Each source gives at most one page of rows, so the
   * cost is the same for a customer with five orders or five hundred. `before` is the cursor of the last page.
   */
  async timeline(id: string, args: { kinds?: string[] | null; before?: string | null; take?: number | null }, user: SessionUser) {
    const { scope, customer } = await this.open(id, user);
    const kinds = new Set<TimelineKind>((args.kinds?.length ? args.kinds : [...TIMELINE_KINDS]).filter((kind): kind is TimelineKind => (TIMELINE_KINDS as readonly string[]).includes(kind)));
    const take = Math.min(Math.max(Math.trunc(Number(args.take) || 30), 1), 100);
    const sources = this.sources(customer.id, scope, user).filter((row) => kinds.has(row.kind)).map((row) => row.sql);
    if (!sources.length) return { rows: [], next: null };
    const [at, ...rest] = String(args.before || '').split('|');
    const cursorAt = at && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString().replace('Z', '') : null;
    const after = cursorAt ? Prisma.sql`WHERE (e."at", e."key") < (${cursorAt}::timestamp(3), ${rest.join('|')})` : Prisma.empty;
    const each = sources.map((sql) => Prisma.sql`(SELECT * FROM (${sql}) e ${after} ORDER BY e."at" DESC, e."key" DESC LIMIT ${take + 1})`);
    const found = await this.prisma.$queryRaw<any[]>(Prisma.sql`SELECT * FROM (${Prisma.join(each, ' UNION ALL ')}) t ORDER BY t."at" DESC, t."key" DESC LIMIT ${take + 1}`);
    const rows = found.slice(0, take);
    const last = rows[rows.length - 1];
    const [goods, people] = await Promise.all([
      this.goodsText(rows.filter((row) => row.kind === 'goods').map((row) => row.ref), rows.filter((row) => row.kind === 'returns').map((row) => row.ref)),
      this.prisma.user.findMany({ where: { id: { in: Array.from(new Set(rows.map((row) => row.who).filter(Boolean))) as string[] } }, select: { id: true, name: true } }),
    ]);
    const nameOf = new Map(people.map((row) => [row.id, row.name]));
    return {
      rows: rows.map((row) => ({
        key: row.key, kind: row.kind, event: row.event, at: new Date(row.at).toISOString(), id: row.ref, number: row.number, amount: row.amount === null ? null : num(row.amount),
        orderId: row.orderId, orderNumber: row.orderNumber, status: row.state, text: goods.get(row.ref) || row.note || '', who: nameOf.get(row.who) || null,
      })),
      next: found.length > take && last ? `${new Date(last.at).toISOString()}|${last.key}` : null,
    };
  }

  /** Every source has the same columns: kind, event, key, at, ref, number, amount, orderId, orderNumber, state, note, who. */
  private sources(customerId: string, scope: Scope, user: SessionUser): Array<{ kind: TimelineKind; sql: Prisma.Sql }> {
    const own = scope.orders === 'own' ? Prisma.sql`AND so."ownerId" = ${user.id}` : Prisma.empty;
    // Money without an order is on the customer's account: only the desk that handles accounts and cash sees it.
    const onOrder = scope.waiting ? Prisma.empty : Prisma.sql`AND so."id" IS NOT NULL`;
    const waiting = scope.waiting ? Prisma.empty : scope.orders === 'all' ? Prisma.sql`AND (so."id" IS NOT NULL OR q."requestedBy" = ${user.id})` : Prisma.sql`AND (so."ownerId" = ${user.id} OR q."requestedBy" = ${user.id})`;
    const none = Prisma.sql`NULL::text`;
    const list: Array<{ kind: TimelineKind; sql: Prisma.Sql }> = [
      { kind: 'orders', sql: Prisma.sql`SELECT 'orders'::text AS "kind", CASE WHEN so."channel" = 'counter' THEN 'counter_sale' ELSE 'order' END AS "event", 'order:' || so."id" AS "key", so."createdAt" AS "at", so."id" AS "ref", so."orderNumber" AS "number", so."totalAmount"::float8 AS "amount", so."id" AS "orderId", so."orderNumber" AS "orderNumber", so."status" AS "state", ''::text AS "note", so."ownerId" AS "who" FROM "SalesOrder" so WHERE so."customerId" = ${customerId} ${own}` },
      { kind: 'orders', sql: Prisma.sql`SELECT 'orders'::text AS "kind", 'order_cancelled'::text AS "event", 'cancel:' || so."id" AS "key", ((so."documents"->'cancellation'->>'cancelledAt')::timestamptz AT TIME ZONE 'UTC')::timestamp(3) AS "at", so."id" AS "ref", so."orderNumber" AS "number", so."totalAmount"::float8 AS "amount", so."id" AS "orderId", so."orderNumber" AS "orderNumber", so."status" AS "state", COALESCE(so."documents"->'cancellation'->>'reason', '') AS "note", so."documents"->'cancellation'->>'cancelledBy' AS "who" FROM "SalesOrder" so WHERE so."customerId" = ${customerId} AND so."status" = 'cancelled' AND so."documents"->'cancellation'->>'cancelledAt' IS NOT NULL ${own}` },
      { kind: 'goods', sql: Prisma.sql`SELECT 'goods'::text AS "kind", 'sent'::text AS "event", 'sent:' || c."id" AS "key", c."dispatchedAt" AS "at", c."id" AS "ref", c."challanNumber" AS "number", NULL::float8 AS "amount", so."id" AS "orderId", so."orderNumber" AS "orderNumber", c."status" AS "state", ''::text AS "note", ${none} AS "who" FROM "DispatchChallan" c JOIN "SalesOrder" so ON so."id" = c."salesOrderId" WHERE c."customerId" = ${customerId} AND c."dispatchedAt" IS NOT NULL AND c."status" <> 'cancelled' AND COALESCE(c."transportMode", '') <> 'self_pickup' ${own}` },
      { kind: 'goods', sql: Prisma.sql`SELECT 'goods'::text AS "kind", CASE WHEN c."transportMode" = 'self_pickup' THEN 'collected' ELSE 'delivered' END AS "event", 'delivered:' || c."id" AS "key", c."deliveredAt" AS "at", c."id" AS "ref", c."challanNumber" AS "number", NULL::float8 AS "amount", so."id" AS "orderId", so."orderNumber" AS "orderNumber", c."status" AS "state", ''::text AS "note", ${none} AS "who" FROM "DispatchChallan" c JOIN "SalesOrder" so ON so."id" = c."salesOrderId" WHERE c."customerId" = ${customerId} AND c."deliveredAt" IS NOT NULL ${own}` },
      { kind: 'returns', sql: Prisma.sql`SELECT 'returns'::text AS "kind", 'return'::text AS "event", 'return:' || r."id" AS "key", COALESCE(r."receivedAt", r."createdAt") AS "at", r."id" AS "ref", r."returnNumber" AS "number", NULLIF(r."refundAmount", 0)::float8 AS "amount", so."id" AS "orderId", so."orderNumber" AS "orderNumber", r."status" AS "state", r."reason" AS "note", r."createdBy" AS "who" FROM "ReturnOrder" r LEFT JOIN "SalesOrder" so ON so."id" = r."salesOrderId" WHERE r."customerId" = ${customerId} ${own}` },
      { kind: 'payments', sql: Prisma.sql`SELECT 'payments'::text AS "kind", CASE WHEN p."status" = 'void' THEN 'payment_cancelled' WHEN p."metadata"->'splitFrom'->>'advanceUse' = 'true' THEN 'advance_used' WHEN p."metadata"->>'source' = 'customer_advance' OR p."idempotencyKey" LIKE ${`${ADVANCE_KEY_PREFIX}%`} THEN 'advance' ELSE 'payment' END AS "event", 'payment:' || p."id" AS "key", CASE WHEN p."status" = 'void' THEN COALESCE(p."voidedAt", p."receivedAt") WHEN p."metadata"->'splitFrom'->>'advanceUse' = 'true' THEN COALESCE(((p."metadata"->'movedToOrder'->>'at')::timestamptz AT TIME ZONE 'UTC')::timestamp(3), p."createdAt") ELSE p."receivedAt" END AS "at", p."id" AS "ref", p."receiptNumber" AS "number", p."amount"::float8 + (SELECT CASE WHEN p."metadata" ? 'splitFrom' THEN 0 ELSE COALESCE(SUM((part->>'amount')::float8), 0) END FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p."metadata"->'splits') = 'array' THEN p."metadata"->'splits' ELSE '[]'::jsonb END) part WHERE part->>'advanceUse' = 'true' AND COALESCE(part->>'returned', '') <> 'true') AS "amount", so."id" AS "orderId", so."orderNumber" AS "orderNumber", p."paymentMode" AS "state", CASE WHEN p."status" = 'void' THEN COALESCE(p."metadata"->>'voidReason', '') ELSE COALESCE(p."reference", '') END AS "note", CASE WHEN p."metadata"->'splitFrom'->>'advanceUse' = 'true' THEN COALESCE(p."metadata"->'movedToOrder'->>'by', p."metadata"->'splitFrom'->>'by', p."createdBy") ELSE p."createdBy" END AS "who" FROM "CustomerPayment" p LEFT JOIN "SalesOrder" so ON so."id" = p."salesOrderId" WHERE p."customerId" = ${customerId} AND NOT COALESCE(p."metadata" ? 'putBack', false) AND NOT (p."salesOrderId" IS NULL AND COALESCE(p."metadata"->'splitFrom'->>'advanceUse', '') = 'true') ${own} ${onOrder}` },
      { kind: 'payments', sql: Prisma.sql`SELECT 'payments'::text AS "kind", 'refund'::text AS "event", 'refund:' || g."id" AS "key", g."effectiveAt" AS "at", g."id" AS "ref", COALESCE(g."metadata"->>'receiptNumber', '') AS "number", g."debit"::float8 AS "amount", so."id" AS "orderId", so."orderNumber" AS "orderNumber", COALESCE(g."metadata"->>'paymentMode', 'cash') AS "state", ''::text AS "note", g."createdBy" AS "who" FROM "CustomerLedgerEntry" g LEFT JOIN "SalesOrder" so ON so."id" = g."metadata"->>'salesOrderId' WHERE g."customerId" = ${customerId} AND g."sourceType" IN ('AdvanceRefund', 'CreditNoteRefund') ${own} ${onOrder}` },
      { kind: 'payments', sql: Prisma.sql`SELECT 'payments'::text AS "kind", CASE WHEN q."status" = 'waiting' THEN 'payment_waiting' ELSE 'payment_not_received' END AS "event", 'request:' || q."id" AS "key", CASE WHEN q."status" = 'waiting' THEN q."requestedAt" ELSE COALESCE(q."decidedAt", q."requestedAt") END AS "at", q."id" AS "ref", ''::text AS "number", q."amount"::float8 AS "amount", so."id" AS "orderId", so."orderNumber" AS "orderNumber", q."paymentMode" AS "state", COALESCE(q."decisionReason", '') AS "note", q."requestedBy" AS "who" FROM "PaymentRequest" q LEFT JOIN "SalesOrder" so ON so."id" = q."salesOrderId" WHERE q."customerId" = ${customerId} AND q."status" IN ('waiting', 'not_received') ${waiting}` },
      { kind: 'reminders', sql: Prisma.sql`SELECT 'reminders'::text AS "kind", CASE WHEN a."action" = 'order.payment_promise' THEN 'promise' ELSE 'reminder' END AS "event", 'audit:' || a."id" AS "key", a."createdAt" AS "at", a."id" AS "ref", ''::text AS "number", NULL::float8 AS "amount", so."id" AS "orderId", so."orderNumber" AS "orderNumber", ''::text AS "state", a."summary" AS "note", a."actorUserId" AS "who" FROM "SalesOrder" so JOIN "AuditEvent" a ON a."entityType" = 'SalesOrder' AND a."entityId" = so."id" AND a."action" IN ('order.payment_reminder', 'order.payment_promise') WHERE so."customerId" = ${customerId} ${own}` },
    ];
    if (scope.quotes !== 'none') {
      const mine = scope.quotes === 'own' ? Prisma.sql`AND q."ownerId" = ${user.id}` : Prisma.empty;
      // Replaced versions are left out: the newest version stands for the quote.
      list.push({ kind: 'quotes', sql: Prisma.sql`SELECT 'quotes'::text AS "kind", CASE WHEN q."sentAt" IS NULL THEN 'quote' ELSE 'quote_sent' END AS "event", 'quote:' || q."id" AS "key", COALESCE(q."sentAt", q."createdAt") AS "at", q."id" AS "ref", q."quoteNumber" AS "number", q."commercialTotal"::float8 AS "amount", ${none} AS "orderId", ${none} AS "orderNumber", q."status" AS "state", COALESCE(q."projectName", '') AS "note", q."ownerId" AS "who" FROM "Quote" q WHERE q."customerId" = ${customerId} AND q."supersededByQuoteId" IS NULL ${mine}` });
    }
    if (scope.leads !== 'none') {
      const mine = scope.leads === 'own' ? Prisma.sql`AND l."ownerId" = ${user.id}` : Prisma.empty;
      list.push({ kind: 'notes', sql: Prisma.sql`SELECT 'notes'::text AS "kind", CASE WHEN v."type" = 'owner_changed' THEN 'salesperson_changed' ELSE 'follow_up_done' END AS "event", 'note:' || v."id" AS "key", v."createdAt" AS "at", l."id" AS "ref", ''::text AS "number", NULL::float8 AS "amount", ${none} AS "orderId", ${none} AS "orderNumber", ''::text AS "state", v."message" AS "note", v."userId" AS "who" FROM "Lead" l JOIN "Activity" v ON v."leadId" = l."id" AND v."type" IN ('followup_completed', 'owner_changed') WHERE l."customerId" = ${customerId} ${mine}` });
      list.push({ kind: 'reminders', sql: Prisma.sql`SELECT 'reminders'::text AS "kind", 'follow_up'::text AS "event", 'follow:' || f."id" AS "key", f."createdAt" AS "at", l."id" AS "ref", ''::text AS "number", NULL::float8 AS "amount", ${none} AS "orderId", ${none} AS "orderNumber", f."status" AS "state", f."notes" AS "note", f."ownerId" AS "who" FROM "Lead" l JOIN "FollowUpTask" f ON f."leadId" = l."id" WHERE l."customerId" = ${customerId} ${mine}` });
    }
    if (scope.account) {
      list.push({ kind: 'reminders', sql: Prisma.sql`SELECT 'reminders'::text AS "kind", 'collection'::text AS "event", 'collect:' || t."id" AS "key", t."createdAt" AS "at", t."id" AS "ref", ''::text AS "number", NULL::float8 AS "amount", ${none} AS "orderId", ${none} AS "orderNumber", t."status" AS "state", CONCAT_WS('. ', NULLIF(t."note", ''), NULLIF(t."outcome", '')) AS "note", t."createdBy" AS "who" FROM "CollectionTask" t WHERE t."customerId" = ${customerId}` });
    }
    return list;
  }

  /** "Closet 2 pc, granite 12.35 sq ft" for the slips and returns on one page of the list. */
  private async goodsText(slipIds: string[], returnIds: string[]) {
    const text = new Map<string, string>();
    if (!slipIds.length && !returnIds.length) return text;
    const [slipLines, returnLines] = await Promise.all([
      slipIds.length ? this.prisma.dispatchLine.findMany({ where: { challanId: { in: slipIds }, status: { not: 'cancelled' } }, select: { challanId: true, productId: true, name: true, dispatchedQuantity: true, packedQuantity: true }, orderBy: { id: 'asc' } }) : [],
      returnIds.length ? this.prisma.returnLine.findMany({ where: { returnOrderId: { in: returnIds } }, select: { returnOrderId: true, productId: true, name: true, unit: true, quantity: true }, orderBy: { id: 'asc' } }) : [],
    ]) as [any[], any[]];
    const rows = [...slipLines.map((row) => ({ ...row, ref: row.challanId, base: num(row.dispatchedQuantity) || num(row.packedQuantity) })), ...returnLines.map((row) => ({ ...row, ref: row.returnOrderId, base: num(row.quantity) }))];
    const products = await this.prisma.product.findMany({ where: { id: { in: Array.from(new Set(rows.map((row) => row.productId).filter(Boolean))) as string[] } }, select: { id: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true, category: true } });
    const productById = new Map(products.map((row) => [row.id, row]));
    const items = new Map<string, Map<string, { name: string; base: number; product: any; unit: string }>>();
    for (const row of rows) {
      const own = items.get(row.ref) || new Map();
      const key = row.productId || row.name;
      const item = own.get(key) || { name: row.name, base: 0, product: productById.get(row.productId) || null, unit: String(row.unit || 'pc').toLowerCase() };
      item.base += row.base;
      own.set(key, item);
      items.set(row.ref, own);
    }
    for (const [ref, own] of items) {
      const all = Array.from(own.values());
      const said = all.slice(0, 3).map((item) => `${item.name} ${item.product ? sellingText(item.product, item.base) : `${item.base} ${item.unit}`}`);
      text.set(ref, `${said.join(', ')}${all.length > 3 ? ` and ${all.length - 3} more` : ''}`);
    }
    return text;
  }
}
