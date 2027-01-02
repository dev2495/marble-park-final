import { startOfIndiaMonth } from '../common/india-time';
import { LineMoney } from '../common/money-parts';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { AuditService } from '../audit/audit.service';
import { highestNumber, nextDocumentNumber } from '../common/sequence';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { isAreaStock, stockFactor, tileBoxReading } from '../common/stock-units';
import { invoiceGstSplit } from './gst-split';
import { billToSnapshot, documentParty } from '@marble-park/pricing-contract/document-party';
import { receivablePosition } from './receivable-position';
import { withSerializableRetry } from '../common/serializable-retry';
import { receiptStory } from './customer-ledger';
import { WALK_IN_CUSTOMER_ID, refuseChequeFromWalkIn, refuseDueOnWalkIn, refuseMoveForWalkIn } from '../common/counter-orders';
import { mobileKey } from '../common/phone';
import { paymentDays } from './payment-terms';
import { loadOrderMoney, storedPaymentStatusTx } from './order-money';
import { hasPermission } from '../auth/rbac';
import { CONFIRM_RIGHT } from './cash-work';
import { readOptionalReason, readReason, saveReasonUse } from '../reasons/reasons';
import { loadHeldMoney, loadSentDue } from './sent-due';
import { creditOrdersWithoutMoney, refuseMoneyOnCancelledOrder, refuseMoneyOnCreditOrder } from './credit-tracking';
import { PAYMENT_MODES, indiaDay, paymentDate, paymentMode as readPaymentMode, paymentReference } from './payment-date';
import { withRemarks } from '../common/line-remarks';

type InvoiceInput = {
  salesOrderId: string;
  dispatchLineIds?: string[];
  dueDate?: string | Date | null;
  notes?: string;
  idempotencyKey?: string;
};

export type PaymentInput = {
  customerId: string;
  salesOrderId?: string | null;
  salesInvoiceId?: string | null;
  paymentMode: string;
  moneyAccount?: string;
  amount: number;
  receivedAt?: string | Date | null;
  /** Set by the payment date rule (payment-date.ts), never by a caller's own input. */
  backdated?: { day: string } | null;
  /** Set when the money waited for someone to confirm it (payment-requests.service.ts): who took it and when. */
  cashRequest?: { requestId: string; takenBy: string; takenByName: string | null; takenAt: string } | null;
  /** Which form it came from, kept with the receipt. */
  source?: string;
  valueDate?: string | Date | null;
  reference?: string;
  notes?: string;
  attachmentUrls?: string[];
  autoAllocate?: boolean;
  idempotencyKey?: string;
};

type PaymentReading = { receivedAt: string; amount: number; paymentMode: string; reference: string | null; notes: string };
export type CorrectPaymentInput = { receivedAt?: string | null; amount: number; paymentMode: string; reference?: string | null; notes?: string | null };

/** "amount ₹1,000 to ₹800, date 2026-12-20 to 2026-12-17" */
function correctionText(before: PaymentReading, after: PaymentReading) {
  const labels: Array<[keyof PaymentReading, string]> = [['amount', 'amount'], ['receivedAt', 'date'], ['paymentMode', 'payment type'], ['reference', 'reference'], ['notes', 'note']];
  const show = (key: keyof PaymentReading, value: unknown) => (key === 'amount' ? `₹${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : key === 'paymentMode' ? String(value).replaceAll('_', ' ').toUpperCase() : String(value || 'none'));
  return labels.filter(([key]) => (before[key] || '') !== (after[key] || '')).map(([key, label]) => (key === 'notes' ? 'note changed' : `${label} ${show(key, before[key])} to ${show(key, after[key])}`)).join(', ');
}

/** Why a receipt cannot be corrected, or null when it can. The screens use it to show the button. */
export function correctionRefusal(payment: any): string | null {
  const meta = (payment.metadata as any) || {};
  if (payment.status !== 'posted') return `${payment.receiptNumber} was cancelled, so it cannot be corrected.`;
  if (payment.paymentMode === 'cash') return 'Cash cannot be corrected. An owner can cancel this payment, and then it can be entered again.';
  if (meta.advanceRefund) return `Money from ${payment.receiptNumber} was paid back to the customer, so it cannot be corrected.`;
  const moved = meta.splitFrom || (Array.isArray(meta.splits) && meta.splits.length) || meta.movedToOrder || meta.movedToAccount;
  return moved ? `Money from ${payment.receiptNumber} was moved, so it cannot be corrected.` : null;
}

type CollectionTaskInput = {
  customerId: string;
  salesInvoiceId?: string | null;
  ownerId?: string | null;
  priority?: string;
  dueAt?: string | Date | null;
  note?: string;
};

const ACTIVE_ALLOCATION = 'posted';
const ACTIVE_INVOICE = ['posted', 'partial'];

function roundMoney(value: number) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

export function asDate(value?: string | Date | null) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new BadRequestException('Enter a valid date.');
  return parsed;
}

/** Dispatched quantity still to bill: what went out, less what came back before the invoice. */
function billableQuantity(line: { dispatchedQuantity?: unknown; packedQuantity?: unknown; returnedQuantity?: unknown }) {
  const sent = Number(line.dispatchedQuantity || line.packedQuantity || 0);
  return Math.max(0, sent - Math.max(0, Number(line.returnedQuantity || 0)));
}



function sourceLabel(type: string) {
  if (type === 'SalesInvoice') return 'Invoice';
  if (type === 'CustomerPayment') return 'Receipt';
  if (type === 'CreditNote') return 'Credit note';
  if (type === 'CreditNoteRefund') return 'Refund';
  if (type === 'AdvanceRefund') return 'Advance refund';
  if (type === 'ReceiptSplit') return 'Moved to another order';
  if (type === 'CustomerPaymentVoid') return 'Receipt cancelled';
  if (type === 'CustomerPaymentCorrection') return 'Receipt corrected';
  return type;
}

/**
 * A repeated payment key is a double click or a retry: it returns the first receipt, but only
 * when it is the same payment. A different amount, mode, reference, customer or order under the
 * same key is refused, so a second real payment is never swallowed.
 */
export function assertSamePayment(existing: any, input: { customerId?: string | null; salesOrderId?: string | null; paymentMode?: string | null; amount?: number | null; reference?: string | null }) {
  const text = (value: unknown) => String(value ?? '').trim().toLowerCase();
  const same = existing.customerId === input.customerId
    && (!input.salesOrderId || existing.salesOrderId === input.salesOrderId)
    && text(existing.paymentMode) === text(input.paymentMode)
    && Math.round(Number(existing.amount || 0) * 100) === Math.round(Number(input.amount || 0) * 100)
    && text(existing.reference) === text(input.reference);
  if (!same) throw new BadRequestException(`This payment was already saved as ${existing.receiptNumber} for ₹${Number(existing.amount || 0).toLocaleString('en-IN')}. Close the form and open it again to record another payment.`);
  return existing;
}

/** Money of a receipt already paid back to the customer. */
export function refundedFrom(payment: any) {
  return Number((payment?.metadata as any)?.advanceRefund?.amount || 0);
}

/**
 * What each receipt of one live order can give up when the customer has paid above its bill:
 * the newest receipt first, so the money that paid the order stays where it is. The screen and
 * the refund both use this, so the amount shown is the amount recorded.
 */
export function spareByReceipt(receipts: any[], extraPaid: number): Map<string, number> {
  const newestFirst = [...receipts].sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime() || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || String(b.id).localeCompare(String(a.id)));
  let left = roundMoney(extraPaid);
  const spare = new Map<string, number>();
  for (const row of newestFirst) {
    const take = Math.max(0, roundMoney(Math.min(Number(row.unappliedAmount || 0), left)));
    left = roundMoney(left - take);
    spare.set(row.id, take);
  }
  return spare;
}

/** Every pay-back from a receipt, oldest first (older records hold a single one). */
export function refundEntries(payment: any): any[] {
  const refund = (payment?.metadata as any)?.advanceRefund;
  if (!refund) return [];
  return Array.isArray(refund.entries) && refund.entries.length ? refund.entries : [refund];
}

@Injectable()
export class ReceivablesService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  private async nextNumber(tx: any, scope: string, prefix: string, model: string, field: string, date = new Date()) {
    return nextDocumentNumber(tx, scope, prefix, date, {
      existingNumbers: highestNumber(tx, `${model[0].toUpperCase()}${model.slice(1)}`, field),
    });
  }

  private ledgerEntry(tx: any, input: {
    customerId: string; sourceType: string; sourceId: string; sourceKey: string;
    effectiveAt?: Date; debit?: number; credit?: number; narration: string; createdBy: string; metadata?: any;
  }) {
    return tx.customerLedgerEntry.upsert({
      where: { sourceKey: input.sourceKey },
      update: {},
      create: {
        id: ulid(),
        entryNumber: `AR/${ulid()}`,
        customerId: input.customerId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        sourceKey: input.sourceKey,
        effectiveAt: input.effectiveAt || new Date(),
        debit: roundMoney(input.debit || 0),
        credit: roundMoney(input.credit || 0),
        narration: input.narration,
        createdBy: input.createdBy,
        metadata: input.metadata || {},
      },
    });
  }

  private async syncInvoiceOpenAmountTx(tx: any, invoiceId: string) {
    const invoice = await tx.salesInvoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) return null;
    if (invoice.status === 'void') return invoice; // a voided invoice stays void with nothing open
    const rows = await tx.customerAllocation.findMany({
      where: { salesInvoiceId: invoiceId, status: ACTIVE_ALLOCATION },
      select: { amount: true },
    });
    const allocated = roundMoney(rows.reduce((sum: number, row: any) => sum + Number(row.amount || 0), 0));
    const openAmount = Math.max(0, roundMoney(Number(invoice.totalAmount || 0) - allocated));
    const status = openAmount <= 0 ? 'paid' : allocated > 0 ? 'partial' : 'posted';
    return tx.salesInvoice.update({ where: { id: invoiceId }, data: { openAmount, status, updatedAt: new Date() } });
  }

  /** Re-reads an order's payment status inside the caller's transaction (returns, other modules). */
  async syncOrderPaymentStatusTx(tx: any, salesOrderId: string) {
    return this.syncSalesOrderPaymentStatusTx(tx, salesOrderId);
  }

  private async syncSalesOrderPaymentStatusTx(tx: any, salesOrderId: string) {
    const [order, invoices, payments] = await Promise.all([
      tx.salesOrder.findUnique({ where: { id: salesOrderId }, select: { totalAmount: true, chargesTotal: true, paymentMode: true, status: true } }),
      tx.salesInvoice.findMany({ where: { salesOrderId, status: { not: 'void' } }, select: { id: true, openAmount: true, totalAmount: true } }),
      tx.customerPayment.findMany({ where: { salesOrderId, status: 'posted' }, select: { amount: true, unappliedAmount: true } }),
    ]);
    if (!order) return;
    // What this order has really received: receipt money applied to its own invoices,
    // plus its own receipts still waiting unapplied. An advance that was applied to
    // another order's invoice no longer counts here.
    const appliedToOrder = invoices.length ? await tx.customerAllocation.findMany({
      where: { salesInvoiceId: { in: invoices.map((row: any) => row.id) }, sourceType: 'CustomerPayment', status: ACTIVE_ALLOCATION },
      select: { amount: true },
    }) : [];
    const received = roundMoney(
      appliedToOrder.reduce((sum: number, row: any) => sum + Number(row.amount || 0), 0)
      + payments.reduce((sum: number, row: any) => sum + Number(row.unappliedAmount || 0), 0),
    );
    const orderTotal = roundMoney(Number(order.totalAmount || 0));
    const advanceAmount = Math.max(0, Math.min(received, orderTotal));
    if (!invoices.length) {
      const fallback = order.paymentMode === 'credit'
        ? 'credit'
        : received >= orderTotal && orderTotal > 0 ? 'paid' : received > 0 ? 'advance' : 'pending_cash';
      const paymentStatus = await storedPaymentStatusTx(tx, salesOrderId, order, fallback);
      await tx.salesOrder.update({ where: { id: salesOrderId }, data: { paymentStatus, advanceAmount, updatedAt: new Date() } });
      return;
    }
    const total = invoices.reduce((sum: number, row: any) => sum + Number(row.totalAmount || 0), 0);
    const open = invoices.reduce((sum: number, row: any) => sum + Number(row.openAmount || 0), 0);
    const paymentStatus = await storedPaymentStatusTx(tx, salesOrderId, order, open <= 0 ? 'paid' : open < total ? 'partial' : 'awaiting_payment');
    await tx.salesOrder.update({ where: { id: salesOrderId }, data: { paymentStatus, advanceAmount, updatedAt: new Date() } });
  }

  private async allocateSourceTx(tx: any, args: {
    customerId: string;
    sourceType: string;
    sourceId: string;
    amount: number;
    createdBy: string;
    invoiceIds?: string[];
    /** Apply in the order of invoiceIds instead of oldest due first. */
    keepOrder?: boolean;
  }) {
    let remaining = roundMoney(args.amount);
    if (remaining <= 0) return { allocated: 0, remaining: 0, invoiceIds: [] as string[] };
    const where: any = {
      customerId: args.customerId,
      status: { in: ACTIVE_INVOICE },
      openAmount: { gt: 0 },
    };
    // An explicit list limits the target; an empty list means "nothing to apply to"
    // (an order with no invoice yet keeps its advance), never "any invoice of the customer".
    if (args.invoiceIds) {
      if (!args.invoiceIds.length) return { allocated: 0, remaining, invoiceIds: [] as string[] };
      where.id = { in: args.invoiceIds };
    }
    const invoices = await tx.salesInvoice.findMany({ where, orderBy: [{ dueDate: 'asc' }, { issueDate: 'asc' }] });
    if (args.keepOrder && args.invoiceIds && args.invoiceIds.length > 1) {
      const rank = new Map(args.invoiceIds.map((id, index) => [id, index]));
      invoices.sort((a: any, b: any) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
    }
    const touched: string[] = [];
    for (const invoice of invoices) {
      if (remaining <= 0) break;
      const existing = await tx.customerAllocation.findUnique({
        where: { sourceType_sourceId_salesInvoiceId: { sourceType: args.sourceType, sourceId: args.sourceId, salesInvoiceId: invoice.id } },
      });
      const existingAmount = existing?.status === ACTIVE_ALLOCATION ? Number(existing.amount || 0) : 0;
      const amount = roundMoney(Math.min(remaining, Math.max(0, Number(invoice.openAmount || 0))));
      if (amount <= 0) continue;
      await tx.customerAllocation.upsert({
        where: { sourceType_sourceId_salesInvoiceId: { sourceType: args.sourceType, sourceId: args.sourceId, salesInvoiceId: invoice.id } },
        update: { amount: roundMoney(existingAmount + amount), status: ACTIVE_ALLOCATION, updatedAt: new Date() },
        create: {
          id: ulid(), customerId: args.customerId, salesInvoiceId: invoice.id,
          sourceType: args.sourceType, sourceId: args.sourceId, amount: roundMoney(amount),
          status: ACTIVE_ALLOCATION, createdBy: args.createdBy, updatedAt: new Date(),
        },
      });
      remaining = roundMoney(remaining - amount);
      touched.push(invoice.id);
      await this.syncInvoiceOpenAmountTx(tx, invoice.id);
    }
    return { allocated: roundMoney(args.amount - remaining), remaining, invoiceIds: touched };
  }

  private async updatePaymentUnappliedTx(tx: any, paymentId: string) {
    const payment = await tx.customerPayment.findUnique({ where: { id: paymentId } });
    if (!payment) return null;
    const allocations = await tx.customerAllocation.findMany({
      where: { sourceType: 'CustomerPayment', sourceId: paymentId, status: ACTIVE_ALLOCATION },
      select: { amount: true },
    });
    const allocated = allocations.reduce((sum: number, row: any) => sum + Number(row.amount || 0), 0);
    return tx.customerPayment.update({
      where: { id: paymentId },
      // Money already paid back from this receipt is gone: it must not become free again when an invoice is voided.
      data: { unappliedAmount: Math.max(0, roundMoney(Number(payment.amount || 0) - allocated - refundedFrom(payment))), updatedAt: new Date() },
    });
  }

  private async completeInvoiceView(id: string) {
    const invoice = await this.prisma.salesInvoice.findUnique({
      where: { id },
      include: { lines: true, allocations: { where: { status: ACTIVE_ALLOCATION }, orderBy: { createdAt: 'asc' } } },
    } as any) as any;
    if (!invoice) throw new NotFoundException('Invoice not found.');
    const productIds = Array.from(new Set((invoice.lines || []).map((line: any) => line.productId).filter(Boolean))) as string[];
    const [customer, order, products, settings] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: invoice.customerId } }),
      this.prisma.salesOrder.findUnique({ where: { id: invoice.salesOrderId } }),
      productIds.length ? this.prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, hsnCode: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true } }) : [],
      this.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' } }),
    ]);
    const hsnByProduct = new Map((products as any[]).map((row) => [row.id, row.hsnCode || null]));
    const factorByProduct = new Map((products as any[]).map((row) => [row.id, stockFactor(row)]));
    const invoiceProductById = new Map((products as any[]).map((row) => [row.id, row]));
    // piecesPerUnit / piecesPerBox / soldBy: a tile's line is billed in pieces; the invoice reads it in boxes like the order. Older lines billed in boxes stay as stored.
    const lines = (await withRemarks(this.prisma, invoice.lines || [])).map((line: any) => {
      const inPieces = Boolean(line.productId) && String(line.unit || '').toUpperCase() === 'PC';
      return {
        ...line,
        hsnCode: line.productId ? hsnByProduct.get(line.productId) || null : null,
        piecesPerUnit: inPieces ? factorByProduct.get(line.productId) || 1 : 1,
        ...(inPieces ? tileBoxReading(invoiceProductById.get(line.productId)) : { piecesPerBox: 1, soldBy: null }),
        ...(isAreaStock(invoiceProductById.get(line.productId)) ? { stone: true } : {}),
      };
    });
    const quote = invoice.quoteId ? await this.prisma.quote.findUnique({ where: { id: invoice.quoteId }, select: { quoteMeta: true } }).catch(() => null) : null;
    const withoutGst = (order as any)?.documents?.taxMode === 'non_gst' || (quote as any)?.quoteMeta?.taxMode === 'non_gst'
      || (lines.length > 0 && lines.every((line: any) => Number(line.taxRate || 0) === 0 && Number(line.taxAmount || 0) === 0));
    // Made out to the invoice's own frozen copy (the customer for an invoice without one); the
    // place of supply follows that party, so a company GSTIN in another state gives IGST.
    const party = documentParty(invoice, customer);
    const gstSplit = invoiceGstSplit({ enabled: Boolean((settings as any)?.invoiceGstSplitEnabled), companyGstin: settings?.gstNumber, customer: { gstNo: party.billTo.gstin, state: party.billTo.state }, withoutGst, lines });
    return { ...invoice, lines, customer, salesOrder: order, gstSplit, party };
  }

  async invoiceableOrders(args?: { take?: number }) {
    const take = Math.min(Math.max(Number(args?.take || 80), 1), 300);
    // Every sent line not on an invoice yet, however old. This used to read only the newest
    // take x 10 sent lines, so an older line never invoiced dropped off the list (Dec 2026).
    const open: Array<{ id: string }> = await this.prisma.$queryRaw(Prisma.sql`
      SELECT dl."id" FROM "DispatchLine" dl
      WHERE dl."salesOrderId" IS NOT NULL AND dl."status" IN ('dispatched', 'delivered') AND dl."dispatchedQuantity" > 0
        AND NOT EXISTS (SELECT 1 FROM "SalesInvoiceLine" il WHERE il."dispatchLineId" = dl."id")
      ORDER BY dl."createdAt" DESC, dl."id" DESC
      LIMIT 5000`);
    const dispatchLines = open.length ? await this.prisma.dispatchLine.findMany({ where: { id: { in: open.map((row) => row.id) } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }) : [];
    const used = new Set<string>();
    // Goods returned before invoicing are not billed: a fully returned line has nothing left to invoice.
    const candidates = dispatchLines.filter((row: any) => !used.has(row.id) && billableQuantity(row) > 0);
    const orderIds = [...new Set(candidates.map((row: any) => row.salesOrderId).filter(Boolean))];
    const orders = orderIds.length ? await this.prisma.salesOrder.findMany({ where: { id: { in: orderIds } } }) : [];
    const orderById = new Map((orders as any[]).map((row) => [row.id, row]));
    const stoneIds = new Set((candidates.length ? await this.prisma.product.findMany({ where: { id: { in: [...new Set(candidates.map((row: any) => row.productId).filter(Boolean))] as string[] }, baseUom: 'SQFT100' }, select: { id: true } }) : []).map((row) => row.id));
    const customerIds = [...new Set(candidates.map((row: any) => orderById.get(row.salesOrderId || '')?.customerId).filter(Boolean))];
    const customers = customerIds.length ? await this.prisma.customer.findMany({ where: { id: { in: customerIds } } }) : [];
    const customerById = new Map((customers as any[]).map((row) => [row.id, row]));
    const groups = new Map<string, any[]>();
    for (const row of candidates) groups.set(row.salesOrderId!, [...(groups.get(row.salesOrderId!) || []), row]);
    // Credit orders that carry no money here are not invoiced here either.
    for (const id of (await creditOrdersWithoutMoney(this.prisma, { id: { in: [...groups.keys()] } })).keys()) groups.delete(id);
    return [...groups.entries()].slice(0, take).map(([salesOrderId, rows]) => {
      const order = orderById.get(salesOrderId);
      return {
        salesOrderId,
        orderNumber: order?.orderNumber || salesOrderId,
        customer: customerById.get(order?.customerId) || null,
        billToLabel: documentParty(order || {}, customerById.get(order?.customerId)).label,
        paymentTerms: order?.paymentTerms || '',
        lineCount: rows.length,
        dispatchLineIds: rows.map((row) => row.id),
        // Stone reads in sq ft here too, never in hundredths.
        lines: rows.map((row) => ({ id: row.id, sku: row.sku, name: row.name, unit: stoneIds.has(row.productId) ? 'SQFT' : row.unit, quantity: billableQuantity(row) / (stoneIds.has(row.productId) ? 100 : 1), dispatchedQuantity: Number(row.dispatchedQuantity || 0) / (stoneIds.has(row.productId) ? 100 : 1), returnedQuantity: Number(row.returnedQuantity || 0) / (stoneIds.has(row.productId) ? 100 : 1), status: row.status, challanId: row.challanId })),
      };
    });
  }

  async issueSalesInvoice(input: InvoiceInput, actorUserId: string) {
    const now = new Date();
    const result = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      if (input.idempotencyKey) {
        const existing = await tx.salesInvoice.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        if (existing) return existing;
      }
      const order = await tx.salesOrder.findUnique({ where: { id: input.salesOrderId } });
      if (!order) throw new NotFoundException('Sales order not found.');
      await refuseMoneyOnCreditOrder(tx, order.id, 'no invoice is made for it here');
      // An invoice carries goods only. Until it can carry freight too, mixing them would leave the customer's statement short.
      if (Number(order.chargesTotal || 0) > 0) throw new BadRequestException(`${order.orderNumber} has freight or other charges, and an invoice cannot carry them yet. Leave it without an invoice: what the customer has to pay is already right on the order.`);
      const dispatchWhere: any = {
        salesOrderId: order.id,
        status: { in: ['dispatched', 'delivered'] },
        dispatchedQuantity: { gt: 0 },
      };
      if (input.dispatchLineIds?.length) dispatchWhere.id = { in: input.dispatchLineIds };
      const fetchedDispatchLines = await tx.dispatchLine.findMany({ where: dispatchWhere, include: { lot: { select: { unitCost: true, lotNumber: true } } } });
      if (!fetchedDispatchLines.length) throw new BadRequestException('There are no dispatched lines available to invoice. Dispatch goods first.');
      if (input.dispatchLineIds?.length && fetchedDispatchLines.length !== new Set(input.dispatchLineIds).size) {
        throw new BadRequestException('One or more selected lines are not dispatched for this sales order.');
      }
      // Goods returned before invoicing are not billed.
      const fullyReturned = fetchedDispatchLines.filter((row: any) => billableQuantity(row) <= 0);
      if (input.dispatchLineIds?.length && fullyReturned.length) {
        throw new BadRequestException(`${fullyReturned.map((row: any) => row.sku).join(', ')} came back in full before invoicing, so there is nothing to bill. Refresh the list.`);
      }
      const dispatchLines = fetchedDispatchLines.filter((row: any) => billableQuantity(row) > 0);
      if (!dispatchLines.length) throw new BadRequestException('Everything dispatched on this order was returned, so there is nothing to invoice.');
      const previous = await tx.salesInvoiceLine.findMany({ where: { dispatchLineId: { in: dispatchLines.map((row: any) => row.id) } }, select: { dispatchLineId: true } });
      if (previous.length) throw new BadRequestException('One or more selected dispatch lines are already invoiced. Refresh the invoiceable queue.');

      const orderLineIds = dispatchLines.map((row: any) => row.salesOrderLineId).filter(Boolean);
      const orderLines = orderLineIds.length ? await tx.salesOrderLine.findMany({ where: { id: { in: orderLineIds } } }) : [];
      const orderLineById = new Map((orderLines as any[]).map((row) => [row.id, row]));
      const orderJsonLines: any[] = Array.isArray(order.lines) ? (order.lines as any[]) : [];
      // Dispatch lines count base units (pieces for a boxed tile); order lines count selling units (boxes).
      const invoiceProductIds = Array.from(new Set(dispatchLines.map((row: any) => row.productId).filter(Boolean))) as string[];
      const invoiceProducts = invoiceProductIds.length ? await tx.product.findMany({ where: { id: { in: invoiceProductIds } } }) : [];
      const factorByProduct = new Map((invoiceProducts as any[]).map((product) => [product.id, stockFactor(product)]));
      const productById = new Map((invoiceProducts as any[]).map((product) => [product.id, product]));
      const earlierLines: any[] = orderLineIds.length ? await tx.salesInvoiceLine.findMany({
        where: { salesOrderLineId: { in: orderLineIds }, salesInvoice: { status: { not: 'void' } } },
        select: { salesOrderLineId: true, productId: true, quantity: true, taxableValue: true, taxAmount: true, grossLineTotal: true, quoteDiscountAllocatedInclusive: true },
      }) : [];
      const moneyByLine = new Map<string, LineMoney>();
      const computed = dispatchLines.map((dispatchLine: any) => {
        const orderLine = orderLineById.get(dispatchLine.salesOrderLineId);
        const fallback: any = orderJsonLines.find((row: any) => String(row.lineKey || row.sku || '') === String(dispatchLine.dispatchKey || dispatchLine.sku || ''))
          || orderJsonLines.find((row: any) => String(row.sku || '') === String(dispatchLine.sku || '')) || {};
        const factor = factorByProduct.get(dispatchLine.productId) || 1;
        const orderedSelling = Number(orderLine?.orderedQuantity || fallback.qty || fallback.quantity || 0);
        const orderedQuantity = Math.max(1, orderedSelling > 0 ? Math.round(orderedSelling * factor) : Number(dispatchLine.orderedQuantity || 1));
        const quantity = Math.max(1, billableQuantity(dispatchLine));
        // Stone is billed in sq ft with its cost per sq ft; the stock tables keep hundredths.
        const parts = isAreaStock(productById.get(dispatchLine.productId)) ? factor : 1;
        const line = {
          taxableValue: orderLine?.taxableValue ?? fallback.taxableValue,
          taxAmount: orderLine?.taxAmount ?? fallback.taxAmount,
          grossLineTotal: orderLine?.grossLineTotal ?? fallback.grossLineTotal ?? fallback.lineTotal,
          quoteDiscountAllocatedInclusive: orderLine?.quoteDiscountAllocatedInclusive ?? fallback.quoteDiscountAllocatedInclusive,
        };
        const moneyKey = String(dispatchLine.salesOrderLineId || dispatchLine.id);
        const money = moneyByLine.get(moneyKey) || new LineMoney(line, orderedQuantity, earlierLines
          .filter((row) => row.salesOrderLineId === dispatchLine.salesOrderLineId).map((row) => ({ ...row, quantity: Number(row.quantity) * parts })));
        moneyByLine.set(moneyKey, money);
        const { taxableValue, taxAmount, grossLineTotal, quoteDiscountAllocatedInclusive } = money.next(quantity);
        const lotUnitCost = Number(dispatchLine.lot?.unitCost || 0);
        const costSnapshot = Number.isFinite(lotUnitCost) && lotUnitCost > 0 ? lotUnitCost * parts : null;
        const costSnapshotSource = costSnapshot ? 'InventoryLot.unitCost' : null;
        return {
          dispatchLineId: dispatchLine.id, salesOrderLineId: dispatchLine.salesOrderLineId || null, productId: dispatchLine.productId || orderLine?.productId || fallback.productId || null,
          sku: dispatchLine.sku, name: dispatchLine.name, brand: orderLine?.brand || fallback.brand || '', finish: orderLine?.finish || fallback.finish || null,
          unit: parts > 1 ? 'SQFT' : factor > 1 ? String(productById.get(dispatchLine.productId)?.baseUom || 'PC').toUpperCase() : (orderLine?.unit || fallback.unit || 'PC'), quantity: quantity / parts,
          unitPrice: roundMoney(grossLineTotal / (quantity / parts)), taxRate: Number(orderLine?.taxRate ?? fallback.taxRate ?? 0), taxableValue, taxAmount, grossLineTotal,
          pricingVersion: orderLine?.pricingVersion || 'unified_retail_v1',
          priceRateBasis: orderLine?.priceRateBasis || orderLine?.mrpRateBasis || fallback.priceRateBasis || fallback.rateBasis || null,
          mrpInclusive: orderLine?.mrpInclusive ?? orderLine?.mrp ?? fallback.mrpInclusive ?? null,
          nrpMode: orderLine?.nrpMode || fallback.nrpMode || null,
          nrpInput: orderLine?.nrpInput ?? fallback.nrpInput ?? null,
          nrpInclusive: orderLine?.nrpInclusive ?? fallback.nrpInclusive ?? null,
          specialMode: orderLine?.specialMode || fallback.specialMode || 'NONE',
          specialInput: orderLine?.specialInput ?? fallback.specialInput ?? null,
          specialRateInclusive: orderLine?.specialRateInclusive ?? fallback.specialRateInclusive ?? null,
          quoteDiscountAllocatedInclusive,
          costSnapshot, costSnapshotSource, costSnapshotAt: costSnapshot ? now : null,
          metadata: { dispatchChallanId: dispatchLine.challanId || null, dispatchStatus: dispatchLine.status, lotId: dispatchLine.lotId || null, lotNumber: dispatchLine.lot?.lotNumber || null },
        };
      });
      const taxableValue = roundMoney(computed.reduce((sum: number, row: any) => sum + row.taxableValue, 0));
      const taxAmount = roundMoney(computed.reduce((sum: number, row: any) => sum + row.taxAmount, 0));
      const totalAmount = roundMoney(computed.reduce((sum: number, row: any) => sum + row.grossLineTotal, 0));
      if (totalAmount < 0) throw new BadRequestException('An invoice amount cannot be negative.');

      const profile = await tx.customerCreditProfile.findUnique({ where: { customerId: order.customerId } });
      const terms = String(order.paymentTerms || profile?.defaultPaymentTerms || '');
      const dueDate = asDate(input.dueDate) || new Date(now.getTime() + paymentDays(terms) * 86400000);
      const invoiceNumber = await this.nextNumber(tx, 'sales_invoice', 'INV', 'salesInvoice', 'invoiceNumber', now);
      // Who the invoice is made out to, copied from the order now and frozen for ever.
      const billToCustomer = await tx.customer.findUnique({ where: { id: order.customerId } });
      const billTo = billToSnapshot(order, billToCustomer);
      const invoice = await tx.salesInvoice.create({
        data: {
          id: ulid(), invoiceNumber, idempotencyKey: input.idempotencyKey || null, salesOrderId: order.id, quoteId: order.quoteId,
          customerId: order.customerId, billTo: billTo as any, status: totalAmount <= 0 ? 'paid' : 'posted', issueDate: now, dueDate,
          taxableValue, taxAmount, totalAmount, openAmount: totalAmount, paymentTerms: terms, notes: String(input.notes || ''),
          createdBy: actorUserId, postedAt: now, updatedAt: now,
          metadata: { dispatchLineIds: computed.map((row: any) => row.dispatchLineId), challanIds: [...new Set(computed.map((row: any) => row.metadata.dispatchChallanId).filter(Boolean))] },
          lines: { create: computed.map((row: any) => ({ id: ulid(), ...row })) },
        },
      });
      await this.ledgerEntry(tx, {
        customerId: order.customerId, sourceType: 'SalesInvoice', sourceId: invoice.id, sourceKey: `invoice:${invoice.id}`,
        effectiveAt: now, debit: totalAmount, narration: `Invoice ${invoiceNumber}`, createdBy: actorUserId,
        metadata: { invoiceNumber, salesOrderId: order.id },
      });
      // Money waiting for this invoice: first this order's own advances, then receipts
      // taken on account (no order), oldest first. Another order's advance stays with that order.
      const waiting = await tx.customerPayment.findMany({
        where: { customerId: order.customerId, status: 'posted', unappliedAmount: { gt: 0 }, OR: [{ salesOrderId: order.id }, { salesOrderId: null }] },
        orderBy: [{ receivedAt: 'asc' }, { createdAt: 'asc' }],
      });
      const advances = [...waiting.filter((row: any) => row.salesOrderId === order.id), ...waiting.filter((row: any) => !row.salesOrderId)];
      let openNow = Number(invoice.openAmount || 0);
      for (const payment of advances) {
        if (openNow <= 0) break;
        await this.allocateSourceTx(tx, { customerId: order.customerId, sourceType: 'CustomerPayment', sourceId: payment.id, amount: Number(payment.unappliedAmount || 0), createdBy: actorUserId, invoiceIds: [invoice.id] });
        await this.updatePaymentUnappliedTx(tx, payment.id);
        const refreshed = await this.syncInvoiceOpenAmountTx(tx, invoice.id);
        openNow = Number(refreshed?.openAmount || 0);
      }
      // Customer credit from an earlier return on this same order (store credit / adjust balance) is used next.
      if (openNow > 0) {
        const credits = await tx.creditNote.findMany({
          where: { customerId: order.customerId, salesOrderId: order.id, status: 'issued', unappliedAmount: { gt: 0 }, refundMode: { not: 'refund' } },
          orderBy: { issuedAt: 'asc' },
        });
        // Only credit for goods that were billed (return lines carry the invoice line they
        // came from). Older credit notes for goods returned before billing are already left
        // out of this invoice's quantity, so applying them too would credit the customer twice;
        // they stay as customer credit.
        const creditReturnIds = credits.map((row: any) => row.returnOrderId).filter(Boolean);
        const billedReturnLines = creditReturnIds.length ? await tx.returnLine.findMany({ where: { returnOrderId: { in: creditReturnIds } }, select: { returnOrderId: true, metadata: true } }) : [];
        const billedReturnIds = new Set(billedReturnLines.filter((row: any) => String(row.metadata?.sourceInvoiceLineId || '')).map((row: any) => row.returnOrderId));
        for (const credit of credits) {
          if (openNow <= 0) break;
          if (!credit.returnOrderId || !billedReturnIds.has(credit.returnOrderId)) continue;
          const applied = await this.allocateSourceTx(tx, { customerId: order.customerId, sourceType: 'CreditNote', sourceId: credit.id, amount: Number(credit.unappliedAmount || 0), createdBy: actorUserId, invoiceIds: [invoice.id] });
          await tx.creditNote.update({ where: { id: credit.id }, data: { unappliedAmount: roundMoney(Number(credit.unappliedAmount || 0) - applied.allocated), updatedAt: new Date() } });
          const refreshed = await tx.salesInvoice.findUnique({ where: { id: invoice.id }, select: { openAmount: true } });
          openNow = Number(refreshed?.openAmount || 0);
        }
      }
      await this.syncSalesOrderPaymentStatusTx(tx, order.id);
      return invoice;
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    await this.audit.record({ actorUserId, action: 'invoice.post', entityType: 'SalesInvoice', entityId: result.id, summary: `Posted invoice ${result.invoiceNumber}`, metadata: { salesOrderId: result.salesOrderId, totalAmount: result.totalAmount } });
    return this.completeInvoiceView(result.id);
  }

  async recordCustomerPaymentTx(tx: any, input: PaymentInput, actorUserId: string) {
    const amount = roundMoney(Number(input.amount || 0));
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Payment amount must be greater than zero.');
    const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw new NotFoundException('Customer not found.');
    if (input.idempotencyKey) {
      const existing = await tx.customerPayment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) return assertSamePayment(existing, input);
    }
    let salesOrderId = input.salesOrderId || null;
    let selectedInvoice: any = null;
    if (input.salesInvoiceId) {
      selectedInvoice = await tx.salesInvoice.findUnique({ where: { id: input.salesInvoiceId } });
      if (!selectedInvoice || selectedInvoice.customerId !== input.customerId || !ACTIVE_INVOICE.includes(selectedInvoice.status)) {
        throw new BadRequestException('The selected invoice is not open for this customer.');
      }
      if (salesOrderId && salesOrderId !== selectedInvoice.salesOrderId) {
        throw new BadRequestException('The selected invoice does not belong to the selected sales order.');
      }
      salesOrderId = selectedInvoice.salesOrderId;
    }
    if (salesOrderId) {
      const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId } });
      if (!order || order.customerId !== input.customerId) throw new BadRequestException('The selected sales order does not belong to this customer.');
      refuseMoneyOnCancelledOrder(order, Boolean(selectedInvoice));
      await refuseMoneyOnCreditOrder(tx, order.id);
    }
    const receivedAt = asDate(input.receivedAt) || new Date();
    const paymentMode = readPaymentMode(input.paymentMode);
    const receiptNumber = await this.nextNumber(tx, 'customer_receipt', 'RCPT', 'customerPayment', 'receiptNumber', receivedAt);
    const payment = await tx.customerPayment.create({
      data: {
        id: ulid(), receiptNumber, idempotencyKey: input.idempotencyKey || null, customerId: input.customerId,
        salesOrderId, paymentMode, moneyAccount: String(input.moneyAccount || (paymentMode === 'cash' ? 'cash_drawer' : 'bank')),
        amount, unappliedAmount: amount, status: 'posted', receivedAt, valueDate: asDate(input.valueDate), reference: String(input.reference || '').trim() || null,
        notes: String(input.notes || ''), attachmentUrls: Array.isArray(input.attachmentUrls) ? input.attachmentUrls : [],
        createdBy: actorUserId, postedAt: new Date(), updatedAt: new Date(),
        metadata: { source: input.source || 'customer_accounts', ...(input.backdated ? { backdated: input.backdated } : {}), ...(input.cashRequest ? { cashRequest: input.cashRequest } : {}) },
      },
    });
    await this.ledgerEntry(tx, {
      customerId: payment.customerId, sourceType: 'CustomerPayment', sourceId: payment.id, sourceKey: `payment:${payment.id}`,
      effectiveAt: receivedAt, credit: amount, narration: `Receipt ${receiptNumber}`, createdBy: actorUserId,
      metadata: { receiptNumber, paymentMode, salesOrderId: payment.salesOrderId || null },
    });
    let targets = input.salesInvoiceId ? [input.salesInvoiceId] : undefined;
    if (!targets && salesOrderId) {
      const orderInvoices = await tx.salesInvoice.findMany({
        where: { salesOrderId, customerId: payment.customerId, status: { in: ACTIVE_INVOICE }, openAmount: { gt: 0 } },
        select: { id: true },
      });
      targets = orderInvoices.map((invoice: any) => invoice.id);
    }
    let allocation: { invoiceIds: string[] } = { invoiceIds: [] };
    if (input.autoAllocate !== false) {
      allocation = await this.allocateSourceTx(tx, { customerId: payment.customerId, sourceType: 'CustomerPayment', sourceId: payment.id, amount, createdBy: actorUserId, invoiceIds: targets });
      await this.updatePaymentUnappliedTx(tx, payment.id);
    }
    const touchedInvoices = allocation.invoiceIds.length
      ? await tx.salesInvoice.findMany({ where: { id: { in: allocation.invoiceIds } }, select: { salesOrderId: true } })
      : [];
    const touchedOrderIds = [...new Set([salesOrderId, ...touchedInvoices.map((invoice: any) => invoice.salesOrderId)].filter(Boolean))];
    for (const orderId of touchedOrderIds) await this.syncSalesOrderPaymentStatusTx(tx, String(orderId));
    await this.notifyPaymentTx(tx, payment, customer, actorUserId);
    return tx.customerPayment.findUnique({ where: { id: payment.id } });
  }

  /**
   * Tells the owners and the order's salesperson about money received. Written with the receipt, so
   * every way of recording one (order, customer account, advance on a new order) is covered once.
   */
  private async notifyPaymentTx(tx: any, payment: any, customer: any, actorUserId: string) {
    const order = payment.salesOrderId ? await tx.salesOrder.findUnique({ where: { id: payment.salesOrderId }, select: { id: true, orderNumber: true, ownerId: true } }) : null;
    const [actor, sales] = await Promise.all([
      tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } }),
      order?.ownerId ? tx.user.findUnique({ where: { id: order.ownerId }, select: { id: true, role: true } }) : null,
    ]);
    const backdated = (payment.metadata as any)?.backdated;
    const waited = (payment.metadata as any)?.cashRequest;
    const by = waited ? `, taken by ${waited.takenByName || 'a colleague'}, confirmed by ${actor?.name || 'the office'}` : actor?.name ? `, recorded by ${actor.name}` : '';
    const amount = `₹${Number(payment.amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
    const data = {
      title: `Payment received: ${amount}`, type: 'payment_received', entityType: 'CustomerPayment', entityId: payment.id,
      message: `${amount} from ${customer.name} by ${String(payment.paymentMode).replaceAll('_', ' ').toUpperCase()}${order ? ` for ${order.orderNumber}` : ''}. Receipt ${payment.receiptNumber}${by}.${backdated ? ` Dated ${backdated.day}, entered ${indiaDay(new Date())}.` : ''}`,
      metadata: { receiptNumber: payment.receiptNumber, salesOrderId: payment.salesOrderId, customerId: payment.customerId, backdated: Boolean(backdated) },
    };
    await tx.notification.createMany({ data: [
      { id: ulid(), ...data, href: order ? `/dashboard/orders/${order.id}` : `/dashboard/payments?customerId=${encodeURIComponent(payment.customerId)}`, targetRole: 'owner' },
      // An owner who is also the salesperson is told once, with the other owners.
      ...(sales && sales.role !== 'owner' ? [{ id: ulid(), ...data, href: `/dashboard/orders/${order.id}`, targetUserId: sales.id }] : []),
      // Whoever took the cash hears that it now counts, when they are not the order's salesperson.
      ...(waited && waited.takenBy !== sales?.id ? [{ id: ulid(), ...data, href: order ? `/dashboard/orders/${order.id}?tab=money` : '/dashboard/orders', targetUserId: waited.takenBy }] : []),
    ] });
  }

  /** The customer account form: the same date and reference rules as the order form. */
  readAccountPayment(raw: PaymentInput): PaymentInput {
    const mode = readPaymentMode(raw.paymentMode);
    // A full timestamp is read as its India day; the form sends the day itself.
    const sent = raw.receivedAt ? String(raw.receivedAt instanceof Date ? raw.receivedAt.toISOString() : raw.receivedAt).trim() : null;
    const date = paymentDate(sent && sent.length > 10 ? indiaDay(asDate(sent)!) : sent, mode);
    return { ...raw, paymentMode: mode, reference: paymentReference(mode, raw.reference), receivedAt: date.receivedAt, backdated: date.backdated };
  }

  async allocateCustomerPayment(paymentId: string, salesInvoiceId: string, amount: number, actorUserId: string) {
    const result = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const [payment, invoice] = await Promise.all([
        tx.customerPayment.findUnique({ where: { id: paymentId } }),
        tx.salesInvoice.findUnique({ where: { id: salesInvoiceId } }),
      ]);
      if (!payment || payment.status !== 'posted') throw new BadRequestException('Only a posted receipt can be allocated.');
      if (!invoice || !ACTIVE_INVOICE.includes(invoice.status) || payment.customerId !== invoice.customerId) throw new BadRequestException('Choose an open invoice for the same customer.');
      const available = Number(payment.unappliedAmount || 0);
      const requested = roundMoney(Number(amount || 0));
      if (requested <= 0 || requested > available + 0.001 || requested > Number(invoice.openAmount || 0) + 0.001) {
        throw new BadRequestException('Allocation exceeds the receipt balance or invoice balance.');
      }
      await this.allocateSourceTx(tx, { customerId: payment.customerId, sourceType: 'CustomerPayment', sourceId: payment.id, amount: requested, createdBy: actorUserId, invoiceIds: [invoice.id] });
      await this.updatePaymentUnappliedTx(tx, payment.id);
      await this.syncSalesOrderPaymentStatusTx(tx, invoice.salesOrderId);
      if (payment.salesOrderId && payment.salesOrderId !== invoice.salesOrderId) await this.syncSalesOrderPaymentStatusTx(tx, payment.salesOrderId);
      return payment;
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    await this.audit.record({ actorUserId, action: 'payment.allocate', entityType: 'CustomerPayment', entityId: paymentId, summary: `Allocated receipt ${result.receiptNumber}`, metadata: { salesInvoiceId, amount } });
    return this.customerPayment(paymentId);
  }

  async voidCustomerPayment(id: string, actorUserId: string, reason?: string) {
    let note = '';
    let changed = false;
    const payment = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      changed = false;
      const why = await readReason(tx, 'payment_cancel', reason, { min: 3, missing: 'Choose why this payment is cancelled.' });
      note = why.text;
      const payment = await tx.customerPayment.findUnique({ where: { id } });
      if (!payment) throw new NotFoundException('Receipt not found.');
      if (payment.status === 'void') return payment;
      // A refunded advance already has its money-out debit on the ledger; a void would charge the customer twice.
      if ((payment.metadata as any)?.advanceRefund) throw new BadRequestException('This advance was already refunded. It cannot be voided.');
      refuseDueOnWalkIn(payment, await this.orderOfPaymentTx(tx, payment), 'its payment cannot be cancelled on its own');
      const movedPart = await tx.customerPayment.findFirst({ where: { status: 'posted', metadata: { path: ['splitFrom', 'paymentId'], equals: id } }, select: { receiptNumber: true } });
      if (movedPart) throw new BadRequestException(`Part of ${payment.receiptNumber} was moved to another order as ${movedPart.receiptNumber}. Cancel ${movedPart.receiptNumber} first, then this one.`);
      changed = true;
      await saveReasonUse(tx, why, { entityType: 'CustomerPayment', entityId: id, actorUserId, amount: Number(payment.amount || 0) });
      const allocations = await tx.customerAllocation.findMany({ where: { sourceType: 'CustomerPayment', sourceId: id, status: ACTIVE_ALLOCATION } });
      await tx.customerAllocation.updateMany({ where: { id: { in: allocations.map((row: any) => row.id) } }, data: { status: 'void', updatedAt: new Date() } });
      // Mark the receipt void first so the order figures below no longer count it.
      const voided = await tx.customerPayment.update({ where: { id }, data: { status: 'void', unappliedAmount: 0, voidedAt: new Date(), voidedBy: actorUserId, updatedAt: new Date(), metadata: { ...((payment.metadata as any) || {}), voidReason: note } } });
      const returnedTo = await this.returnSplitTx(tx, payment, actorUserId);
      const orderIds = new Set<string>();
      if (returnedTo?.salesOrderId) orderIds.add(returnedTo.salesOrderId);
      for (const allocation of allocations) {
        const invoice = await this.syncInvoiceOpenAmountTx(tx, allocation.salesInvoiceId);
        if (invoice?.salesOrderId) orderIds.add(invoice.salesOrderId);
      }
      if (payment.salesOrderId) orderIds.add(payment.salesOrderId);
      for (const orderId of orderIds) await this.syncSalesOrderPaymentStatusTx(tx, orderId);
      await this.ledgerEntry(tx, {
        customerId: payment.customerId, sourceType: 'CustomerPaymentVoid', sourceId: payment.id, sourceKey: `payment-void:${payment.id}`,
        debit: Number(payment.amount || 0), narration: `Receipt reversal ${payment.receiptNumber} (${note})`, createdBy: actorUserId,
      });
      return voided;
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    if (changed) await this.audit.record({ actorUserId, action: 'payment.void', entityType: 'CustomerPayment', entityId: id, summary: `Voided receipt ${payment.receiptNumber}`, metadata: { amount: payment.amount, reason: note } });
    return payment;
  }

  /**
   * Corrects a receipt that is not cash: the day, amount, mode, reference or note. The receipt keeps
   * its number. The ledger keeps every old entry; the old figure is taken back on its own day and the
   * right one added on the right day, so a statement up to any date reads correctly. How the receipt
   * read before and after is kept with the reason.
   */
  async correctPayment(id: string, input: CorrectPaymentInput, reasonInput: string, expectedUpdatedAt: string, actorUserId: string) {
    const done = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const payment = await tx.customerPayment.findUnique({ where: { id } });
      if (!payment) throw new NotFoundException('Receipt not found.');
      const refused = correctionRefusal(payment);
      if (refused) throw new BadRequestException(refused);
      const meta = (payment.metadata as any) || {};
      const seen = asDate(expectedUpdatedAt);
      if (!seen || Math.abs(seen.getTime() - payment.updatedAt.getTime()) > 1) throw new BadRequestException('This payment was changed after you opened it. Close this, refresh and check it again.');
      const why = await readReason(tx, 'payment_correct', reasonInput, { min: 3, missing: 'Choose a reason for the correction.' });

      const mode = readPaymentMode(input.paymentMode);
      if (mode === 'cash') throw new BadRequestException('A payment cannot be changed to cash. Cancel it, and enter the cash as a new payment.');
      if (mode === 'other' && payment.paymentMode !== 'other') throw new BadRequestException('A payment cannot be changed to Other, because its reference would be lost. Choose how it was really paid.');
      const reference = paymentReference(mode, input.reference);
      const amount = roundMoney(Number(input.amount || 0));
      if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Enter the amount received.');
      const oldAmount = roundMoney(Number(payment.amount || 0));
      if (mode !== payment.paymentMode && payment.customerId === WALK_IN_CUSTOMER_ID) refuseChequeFromWalkIn(payment.customerId, mode);
      if (amount !== oldAmount) refuseDueOnWalkIn(payment, await this.orderOfPaymentTx(tx, payment), 'the amount of its payment cannot be changed');
      // "Other" has nothing to check it by, so making it bigger is new money that someone must confirm.
      if (mode === 'other' && amount > oldAmount) {
        const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { role: true, permissionOverrides: true } });
        if (!actor || !hasPermission(actor, CONFIRM_RIGHT)) throw new BadRequestException('Enter the extra money as a new payment, so the office can confirm it.');
      }
      const oldDay = indiaDay(payment.receivedAt);
      const date = paymentDate(input.receivedAt, mode);
      const day = date.receivedAt ? indiaDay(date.receivedAt) : oldDay;
      const receivedAt = day === oldDay ? payment.receivedAt : asDate(date.receivedAt)!;
      const notes = String(input.notes ?? payment.notes ?? '').trim().slice(0, 2000);
      const read = (row: { amount: number; paymentMode: string; reference: string | null; notes: string }, on: string) => ({ receivedAt: on, amount: row.amount, paymentMode: row.paymentMode, reference: row.reference || null, notes: row.notes });
      const before = read({ ...payment, amount: oldAmount, notes: String(payment.notes || '') }, oldDay);
      const after = read({ amount, paymentMode: mode, reference, notes }, day);
      if (JSON.stringify(before) === JSON.stringify(after)) throw new BadRequestException('Nothing was changed.');

      const allocations = await tx.customerAllocation.findMany({ where: { sourceType: 'CustomerPayment', sourceId: id, status: ACTIVE_ALLOCATION }, select: { amount: true, salesInvoiceId: true } });
      const matched = roundMoney(allocations.reduce((sum: number, row: any) => sum + Number(row.amount || 0), 0));
      const rs = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
      if (amount < matched) throw new BadRequestException(`${rs(matched)} of this payment is already matched to invoices, so it cannot be less than that.`);
      const money = payment.salesOrderId ? (await loadOrderMoney(tx, [payment.salesOrderId])).get(payment.salesOrderId) : null;
      if (money && amount > oldAmount) {
        const most = roundMoney(oldAmount + money.balance);
        if (amount > most) throw new BadRequestException(`That is more than the order can take. This payment can be at most ${rs(most)}. Enter the rest as a payment on the customer's account.`);
      }

      const now = new Date();
      const { backdated: _old, ...rest } = meta;
      await tx.customerPayment.update({
        where: { id },
        data: { amount, paymentMode: mode, reference: reference || null, notes, receivedAt, updatedAt: now, metadata: { ...rest, ...(day < indiaDay(payment.createdAt) ? { backdated: day === oldDay && meta.backdated ? meta.backdated : { day } } : {}) } },
      });
      const updated = await this.updatePaymentUnappliedTx(tx, id);
      const change = await tx.customerPaymentChange.create({ data: { id: ulid(), paymentId: id, before, after, reason: why.text, changedBy: actorUserId, changedAt: now } });
      await saveReasonUse(tx, why, { entityType: 'CustomerPayment', entityId: id, actorUserId, amount });
      // Same day: only the difference. Another day: the old figure back on its day, the new one on the right day.
      const entry = (part: string, effectiveAt: Date, value: { debit?: number; credit?: number }) => this.ledgerEntry(tx, {
        customerId: payment.customerId, sourceType: 'CustomerPaymentCorrection', sourceId: id, sourceKey: `payment-correct:${change.id}:${part}`, effectiveAt, ...value,
        narration: `Receipt ${payment.receiptNumber} corrected: ${why.text}`, createdBy: actorUserId, metadata: { receiptNumber: payment.receiptNumber, changeId: change.id, salesOrderId: payment.salesOrderId || null },
      });
      if (day !== oldDay) {
        await entry('old', payment.receivedAt, { debit: oldAmount });
        await entry('new', receivedAt, { credit: amount });
      } else if (amount !== oldAmount) {
        await entry('difference', receivedAt, amount > oldAmount ? { credit: roundMoney(amount - oldAmount) } : { debit: roundMoney(oldAmount - amount) });
      }
      const invoices = allocations.length ? await tx.salesInvoice.findMany({ where: { id: { in: allocations.map((row: any) => row.salesInvoiceId) } }, select: { salesOrderId: true } }) : [];
      for (const orderId of new Set([payment.salesOrderId, ...invoices.map((row: any) => row.salesOrderId)].filter(Boolean))) await this.syncSalesOrderPaymentStatusTx(tx, String(orderId));
      await this.notifyCorrectionTx(tx, updated, before, after, why.text, actorUserId);
      return { updated, before, after, reason: why.text };
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    await this.audit.record({ actorUserId, action: 'payment.correct', entityType: 'CustomerPayment', entityId: id, summary: `Corrected receipt ${done.updated!.receiptNumber}: ${correctionText(done.before, done.after)}. ${done.reason}`, metadata: { before: done.before, after: done.after, reason: done.reason } });
    return this.customerPayment(id);
  }

  private orderOfPaymentTx(tx: any, payment: any) {
    return payment.salesOrderId ? tx.salesOrder.findUnique({ where: { id: payment.salesOrderId }, select: { orderNumber: true, channel: true, status: true } }) : null;
  }

  private async notifyCorrectionTx(tx: any, payment: any, before: PaymentReading, after: PaymentReading, reason: string, actorUserId: string) {
    const [actor, order] = await Promise.all([
      tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } }),
      payment.salesOrderId ? tx.salesOrder.findUnique({ where: { id: payment.salesOrderId }, select: { id: true, orderNumber: true, ownerId: true } }) : null,
    ]);
    const sales = order ? await tx.user.findUnique({ where: { id: order.ownerId }, select: { id: true, role: true } }) : null;
    const data = {
      title: `Payment corrected: ${payment.receiptNumber}`, type: 'payment_corrected', entityType: 'CustomerPayment', entityId: payment.id,
      message: `${actor?.name || 'Someone'} corrected ${payment.receiptNumber}${order ? ` on ${order.orderNumber}` : ''}: ${correctionText(before, after)}. ${reason}.`,
      href: order ? `/dashboard/orders/${order.id}?tab=money` : `/dashboard/payments?customerId=${encodeURIComponent(payment.customerId)}`, metadata: { before, after, reason },
    };
    await tx.notification.createMany({ data: [
      { id: ulid(), ...data, targetRole: 'owner' },
      ...(sales && sales.role !== 'owner' ? [{ id: ulid(), ...data, targetUserId: sales.id }] : []),
    ] });
  }

  /** Every correction of a receipt, newest first, with who made it. */
  async paymentChanges(paymentIds: string[]) {
    const rows = paymentIds.length ? await this.prisma.customerPaymentChange.findMany({ where: { paymentId: { in: paymentIds } }, orderBy: [{ changedAt: 'desc' }, { id: 'desc' }] }) : [];
    const people = rows.length ? await this.prisma.user.findMany({ where: { id: { in: Array.from(new Set(rows.map((row) => row.changedBy))) } }, select: { id: true, name: true } }) : [];
    const nameOf = new Map(people.map((row) => [row.id, row.name]));
    return rows.map((row) => ({ id: row.id, paymentId: row.paymentId, before: row.before, after: row.after, reason: row.reason, changedAt: row.changedAt.toISOString(), changedBy: nameOf.get(row.changedBy) || null }));
  }

  /**
   * Money on a receipt that its order does not need, and so may be paid back or moved:
   *  - on a cancelled order: everything not used;
   *  - on a live order: only what the customer paid above the bill (after the order was reduced
   *    or goods came back). The money the order needs stays with it;
   *  - on the customer's account (no order): everything not used.
   */
  private async spareMoneyTx(tx: any, paymentId: string) {
    const payment = await tx.customerPayment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new NotFoundException('Receipt not found.');
    if (payment.status !== 'posted') throw new BadRequestException(`Receipt ${payment.receiptNumber} is cancelled, so there is nothing to refund or move.`);
    const free = Math.max(0, roundMoney(Number(payment.unappliedAmount || 0)));
    if (!payment.salesOrderId) return { payment, order: null, spare: free, kind: 'account' as const };
    const order = await tx.salesOrder.findUnique({ where: { id: payment.salesOrderId }, select: { id: true, orderNumber: true, status: true } });
    if (order?.status === 'cancelled') return { payment, order, spare: free, kind: 'cancelled' as const };
    const extra = order ? Number((await loadOrderMoney(tx, [order.id])).get(order.id)?.extraPaid || 0) : 0;
    const receipts = extra > 0 ? await tx.customerPayment.findMany({ where: { salesOrderId: payment.salesOrderId, status: 'posted', unappliedAmount: { gt: 0 } } }) : [];
    return { payment, order, spare: spareByReceipt(receipts, extra).get(payment.id) || 0, kind: 'extra' as const };
  }

  /** The person confirmed one amount; if the money changed meanwhile, nothing is recorded. */
  private assertShownAmount(amount: number, shown?: number | null) {
    if (shown == null || Math.round(Number(shown) * 100) === Math.round(amount * 100)) return;
    throw new BadRequestException(`The amount is now ₹${amount.toLocaleString('en-IN')}, not ₹${Number(shown).toLocaleString('en-IN')}. Close this, refresh the customer and check again.`);
  }

  /**
   * Takes part of a receipt out as its own receipt, with the same date, mode and account, so
   * collections for every day and month stay the same. On the statement the two lines cancel out.
   */
  private async splitReceiptTx(tx: any, payment: any, amount: number, to: { id: string; orderNumber: string } | null, trail: any, actorUserId: string) {
    const now = new Date();
    const meta = (payment.metadata as any) || {};
    const place = to ? to.orderNumber : "the customer's account";
    const receiptNumber = await this.nextNumber(tx, 'customer_receipt', 'RCPT', 'customerPayment', 'receiptNumber', payment.receivedAt);
    const part = await tx.customerPayment.create({
      data: {
        id: ulid(), receiptNumber, customerId: payment.customerId, salesOrderId: to?.id || null, paymentMode: payment.paymentMode, moneyAccount: payment.moneyAccount,
        amount, unappliedAmount: amount, status: 'posted', receivedAt: payment.receivedAt, valueDate: payment.valueDate, reference: payment.reference,
        notes: `Moved from receipt ${payment.receiptNumber}: ${trail.reason}`, attachmentUrls: payment.attachmentUrls as any, createdBy: payment.createdBy, postedAt: now, updatedAt: now,
        metadata: { source: 'receipt_split', splitFrom: { paymentId: payment.id, receiptNumber: payment.receiptNumber, ...trail }, ...(meta.backdated ? { backdated: meta.backdated } : {}) },
      },
    });
    await tx.customerPayment.update({
      where: { id: payment.id },
      data: {
        amount: roundMoney(Number(payment.amount || 0) - amount), unappliedAmount: roundMoney(Number(payment.unappliedAmount || 0) - amount), updatedAt: now,
        notes: [String(payment.notes || '').trim(), `₹${amount.toLocaleString('en-IN')} of this receipt was moved to ${place} as ${receiptNumber}.`].filter(Boolean).join(' '),
        metadata: { ...meta, splits: [...(Array.isArray(meta.splits) ? meta.splits : []), { ...trail, paymentId: part.id, receiptNumber }] },
      },
    });
    await this.ledgerEntry(tx, {
      customerId: payment.customerId, sourceType: 'ReceiptSplit', sourceId: payment.id, sourceKey: `receipt-split:${part.id}`, effectiveAt: now, debit: amount,
      narration: `Moved from ${payment.receiptNumber} to ${place}`, createdBy: actorUserId, metadata: { receiptNumber: payment.receiptNumber, salesOrderId: payment.salesOrderId || null, toPaymentId: part.id },
    });
    await this.ledgerEntry(tx, {
      customerId: payment.customerId, sourceType: 'CustomerPayment', sourceId: part.id, sourceKey: `payment:${part.id}`, effectiveAt: now, credit: amount,
      narration: `Receipt ${receiptNumber} (moved from ${payment.receiptNumber})`, createdBy: actorUserId, metadata: { receiptNumber, paymentMode: payment.paymentMode, salesOrderId: to?.id || null, movedFrom: payment.id },
    });
    return part;
  }

  /** Voiding a moved part undoes the move: its money goes back to the receipt it came from. */
  private async returnSplitTx(tx: any, part: any, actorUserId: string, how = 'was voided') {
    const from = (part.metadata as any)?.splitFrom;
    if (!from?.paymentId) return null;
    const source = await tx.customerPayment.findUnique({ where: { id: from.paymentId } });
    if (!source || source.status !== 'posted') return null;
    const amount = roundMoney(Number(part.amount || 0));
    const meta = (source.metadata as any) || {};
    await tx.customerPayment.update({
      where: { id: source.id },
      data: {
        amount: roundMoney(Number(source.amount || 0) + amount), updatedAt: new Date(),
        notes: `${String(source.notes || '').trim()} ₹${amount.toLocaleString('en-IN')} came back when ${part.receiptNumber} ${how}.`.trim(),
        metadata: { ...meta, splits: (Array.isArray(meta.splits) ? meta.splits : []).map((row: any) => (row.paymentId === part.id ? { ...row, returned: true } : row)) },
      },
    });
    await this.updatePaymentUnappliedTx(tx, source.id);
    await this.ledgerEntry(tx, {
      customerId: part.customerId, sourceType: 'ReceiptSplit', sourceId: source.id, sourceKey: `receipt-split-back:${part.id}`, credit: amount,
      narration: `Back to ${source.receiptNumber} from ${part.receiptNumber} (voided)`, createdBy: actorUserId, metadata: { receiptNumber: source.receiptNumber, fromPaymentId: part.id },
    });
    return source;
  }

  /**
   * An advance taken off an order again. The part that was used goes back into the receipt the customer was
   * given, so one payment keeps one paper. Null when that receipt is no longer free: the part then stays a
   * receipt of its own, without an order.
   */
  async rejoinReceiptTx(tx: any, part: any, putBack: Record<string, any>, actorUserId: string) {
    const from = (part.metadata as any)?.splitFrom;
    const source = from?.paymentId ? await tx.customerPayment.findUnique({ where: { id: from.paymentId } }) : null;
    if (!source || source.status !== 'posted' || source.salesOrderId || source.customerId !== part.customerId) return null;
    const now = new Date();
    await tx.customerPayment.update({ where: { id: part.id }, data: { status: 'void', unappliedAmount: 0, voidedAt: now, voidedBy: actorUserId, updatedAt: now, metadata: { ...((part.metadata as any) || {}), putBack, voidReason: `Put back into ${source.receiptNumber}: ${putBack.reason}` } } });
    await this.returnSplitTx(tx, part, actorUserId, 'was put back');
    await this.ledgerEntry(tx, {
      customerId: part.customerId, sourceType: 'CustomerPaymentVoid', sourceId: part.id, sourceKey: `payment-void:${part.id}`,
      debit: Number(part.amount || 0), narration: `${part.receiptNumber} put back into ${source.receiptNumber}`, createdBy: actorUserId,
    });
    return tx.customerPayment.findUnique({ where: { id: source.id } });
  }

  private liveOrderRefusal(payment: any, order: any) {
    return new BadRequestException(`Receipt ${payment.receiptNumber} belongs to a live order${order ? ` (${order.orderNumber})` : ''}, and that order needs this money. Only money paid above the order's bill, or on a cancelled order, can be refunded or moved.`);
  }

  /**
   * Pay money back from a receipt: an advance no order used, the unused advance of a cancelled
   * order, or what the customer paid above the bill of a live one. Recorded as money going out, the same way a
   * cash refund on a return is: a debit on the customer ledger (marked moneyOut) that cancels
   * that part of the receipt's credit. The receipt keeps its amount and its history.
   */
  async refundOrderAdvance(paymentId: string, reason: string, actorUserId: string, refundMode?: string | null, shownAmount?: number | null, outerTx?: any) {
    let note = '';
    const mode = String(refundMode || 'cash').trim().toLowerCase();
    if (!PAYMENT_MODES.includes(mode)) throw new BadRequestException('Choose how the refund was paid.');
    let changed = false;
    let refunded = 0;
    // `outerTx`: a counter sale being undone, saved together with its return and cancel.
    const saved = <T>(work: (tx: any) => Promise<T>): Promise<T> => (outerTx ? work(outerTx) : withSerializableRetry(() => this.prisma.$transaction(work, { isolationLevel: 'Serializable', timeout: 30000 })));
    const result = await saved(async (tx) => {
      changed = false;
      const why = await readReason(tx, 'money_move', reason, { min: 3, missing: 'Give a short reason for the refund.' });
      note = why.text;
      const { payment, order, spare: amount, kind } = await this.spareMoneyTx(tx, paymentId);
      const before = refundEntries(payment);
      if (before.length && amount <= 0) return payment; // already refunded: a double click does nothing
      if (amount <= 0) throw kind === 'extra' ? this.liveOrderRefusal(payment, order) : new BadRequestException(`Receipt ${payment.receiptNumber} has no unused money left to refund.`);
      this.assertShownAmount(amount, shownAmount);
      await saveReasonUse(tx, why, { entityType: 'CustomerPayment', entityId: payment.id, actorUserId, amount });
      const paidAt = new Date();
      const moneyAccount = mode === 'cash' ? 'cash_drawer' : 'bank';
      await this.ledgerEntry(tx, {
        customerId: payment.customerId, sourceType: 'AdvanceRefund', sourceId: payment.id, sourceKey: `advance-refund:${payment.id}${before.length ? `:${before.length + 1}` : ''}`,
        effectiveAt: paidAt, debit: amount,
        narration: `${kind === 'extra' ? `Extra payment refunded from ${payment.receiptNumber} (order ${order!.orderNumber})` : `Advance refunded from ${payment.receiptNumber}${order ? ` (order ${order.orderNumber} cancelled)` : ''}`}: ${note}`,
        createdBy: actorUserId, metadata: { moneyOut: true, moneyAccount, paymentMode: mode, salesOrderId: order?.id || null, receiptNumber: payment.receiptNumber },
      });
      const entry = { amount, paidAt: paidAt.toISOString(), paidBy: actorUserId, reason: note, paymentMode: mode, moneyAccount, salesOrderId: order?.id || null, kind };
      const total = roundMoney(refundedFrom(payment) + amount);
      const updated = await tx.customerPayment.update({
        where: { id: payment.id },
        data: { unappliedAmount: roundMoney(Number(payment.unappliedAmount || 0) - amount), updatedAt: paidAt, metadata: { ...((payment.metadata as any) || {}), advanceRefund: { ...entry, amount: total, entries: [...before, entry] } } },
      });
      if (order) await this.syncSalesOrderPaymentStatusTx(tx, order.id);
      changed = true;
      refunded = amount;
      return updated;
    });
    const event = { actorUserId, action: 'payment.advance_refund', entityType: 'CustomerPayment', entityId: paymentId, summary: `Refunded ${refunded.toFixed(2)} from ${result.receiptNumber}`, metadata: { amount: refunded, reason: note, paymentMode: mode, salesOrderId: result.salesOrderId } };
    if (outerTx) {
      if (changed) await outerTx.auditEvent.create({ data: { id: ulid(), ...event } });
      return result;
    }
    if (changed) await this.audit.record(event);
    return this.customerPayment(paymentId);
  }

  /**
   * Counts `amount` of a receipt for an order. The whole receipt changes its order; a part becomes a receipt
   * of its own with the same date and mode, so collections for every day and month stay exactly the same.
   * The caller has checked that the money is spare and that the order needs it.
   */
  async placeOnOrderTx(tx: any, payment: any, from: { id: string; orderNumber: string } | null, target: { id: string; orderNumber: string }, amount: number, note: { reason: string; advanceUse?: boolean }, actorUserId: string) {
    await refuseMoneyOnCreditOrder(tx, target.id, 'an advance or payment cannot be used on it');
    const now = new Date();
    const trail = { amount, fromSalesOrderId: from?.id || null, fromOrderNumber: from?.orderNumber || null, toSalesOrderId: target.id, toOrderNumber: target.orderNumber, at: now.toISOString(), by: actorUserId, ...note };
    const onTarget = amount === roundMoney(Number(payment.amount || 0))
      ? await tx.customerPayment.update({ where: { id: payment.id }, data: { salesOrderId: target.id, updatedAt: now, metadata: { ...((payment.metadata as any) || {}), movedToOrder: trail } } })
      : await this.splitReceiptTx(tx, payment, amount, target, trail, actorUserId);
    const open = await tx.salesInvoice.findMany({ where: { salesOrderId: target.id, customerId: payment.customerId, status: { in: ACTIVE_INVOICE }, openAmount: { gt: 0 } }, select: { id: true } });
    await this.allocateSourceTx(tx, { customerId: payment.customerId, sourceType: 'CustomerPayment', sourceId: onTarget.id, amount, createdBy: actorUserId, invoiceIds: open.map((row: any) => row.id) });
    await this.updatePaymentUnappliedTx(tx, onTarget.id);
    for (const id of [from?.id, target.id].filter(Boolean)) await this.syncSalesOrderPaymentStatusTx(tx, String(id));
    return onTarget;
  }

  /**
   * Use spare money on another order of the same customer: what was paid above a live order's
   * bill, the unused advance of a cancelled order, or money kept on the account. Never more
   * than the other order still owes. When the whole receipt moves, only its order changes.
   * When part of it moves, that part becomes its own receipt with the same date and mode, so
   * collections for every day and month stay exactly the same.
   */
  async moveReceiptToOrder(paymentId: string, salesOrderId: string, reason: string, actorUserId: string, shownAmount?: number | null) {
    let note = '';
    let moved: { amount: number; from: string | null; to: string; receiptNumber: string } | null = null;
    const resultId = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      moved = null;
      const why = await readReason(tx, 'money_move', reason, { min: 3, missing: 'Give a short reason for moving this money.' });
      note = why.text;
      const { payment, order, spare, kind } = await this.spareMoneyTx(tx, paymentId);
      refuseMoveForWalkIn(payment);
      if (payment.salesOrderId === salesOrderId) {
        if ((payment.metadata as any)?.movedToOrder) return payment.id; // a double click does nothing
        throw new BadRequestException(`Receipt ${payment.receiptNumber} is already on this order.`);
      }
      const target = await tx.salesOrder.findUnique({ where: { id: salesOrderId }, select: { id: true, orderNumber: true, status: true, customerId: true } });
      if (!target || target.customerId !== payment.customerId) throw new BadRequestException('Choose an order of the same customer.');
      if (target.status === 'cancelled') throw new BadRequestException(`${target.orderNumber} is cancelled. Nothing is due on it.`);
      const last = ((payment.metadata as any)?.splits || []).at(-1);
      // The same request again within a minute is a double click; anything later is a new wish and gets a true answer.
      const again = last && last.toSalesOrderId === target.id && !last.returned && Date.now() - new Date(last.at).getTime() < 60000
        && (shownAmount == null || Math.round(Number(shownAmount) * 100) === Math.round(Number(last.amount) * 100)) ? String(last.paymentId) : null;
      if (spare <= 0) {
        if (again) return again; // a double click: the money has just been moved there
        throw kind === 'extra' ? this.liveOrderRefusal(payment, order) : new BadRequestException(`Receipt ${payment.receiptNumber} has no unused money left to move.`);
      }
      await refuseMoneyOnCreditOrder(tx, target.id, 'an advance or payment cannot be used on it');
      const due = Number((await loadOrderMoney(tx, [target.id])).get(target.id)?.balance || 0);
      if (due <= 0) { if (again) return again; throw new BadRequestException(`${target.orderNumber} is already paid in full.`); }
      const amount = roundMoney(Math.min(spare, due));
      this.assertShownAmount(amount, shownAmount);
      await saveReasonUse(tx, why, { entityType: 'CustomerPayment', entityId: payment.id, actorUserId, amount });
      const onTarget = await this.placeOnOrderTx(tx, payment, order, target, amount, { reason: note }, actorUserId);
      moved = { amount, from: order?.orderNumber || null, to: target.orderNumber, receiptNumber: onTarget.receiptNumber };
      return onTarget.id as string;
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    const done = moved as { amount: number; from: string | null; to: string; receiptNumber: string } | null;
    if (done) await this.audit.record({ actorUserId, action: 'payment.move_to_order', entityType: 'CustomerPayment', entityId: paymentId, summary: `Moved ${done.amount.toFixed(2)} from ${done.from || 'the customer account'} to ${done.to}`, metadata: { ...done, reason: note, salesOrderId, resultPaymentId: resultId } });
    return this.customerPayment(resultId);
  }

  /**
   * Move the unused advance of a receipt on a cancelled order onto the customer's
   * account: the order link is removed, so it is treated like a receipt taken on
   * account and goes to the oldest open invoice now (and to the next invoice later).
   */
  async moveAdvanceToAccount(paymentId: string, reason: string, actorUserId: string) {
    let note = '';
    let changed = false;
    let fromOrder: { id: string; orderNumber: string } | null = null;
    let applied = 0;
    const result = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      changed = false;
      const why = await readReason(tx, 'money_move', reason, { min: 3, missing: 'Give a short reason for moving this advance.' });
      note = why.text;
      const { payment, order, spare, kind } = await this.spareMoneyTx(tx, paymentId);
      refuseMoveForWalkIn(payment);
      if (!order) return payment; // already on account: a double click does nothing
      if (kind === 'extra') throw this.liveOrderRefusal(payment, order);
      const refundedBefore = refundEntries(payment).length > 0;
      const lastSplit = ((payment.metadata as any)?.splits || []).at(-1);
      if (spare <= 0 && lastSplit && !lastSplit.toSalesOrderId && !lastSplit.returned) return payment; // already moved: a double click does nothing
      if (spare <= 0 && refundedBefore) throw new BadRequestException(`The advance on ${payment.receiptNumber} was already refunded.`);
      const now = new Date();
      // A receipt already partly paid back stays on its order with that refund; only the rest moves.
      const moving = refundedBefore
        ? await this.splitReceiptTx(tx, payment, spare, null, { amount: spare, fromSalesOrderId: order.id, fromOrderNumber: order.orderNumber, toSalesOrderId: null, toOrderNumber: null, at: now.toISOString(), by: actorUserId, reason: note }, actorUserId)
        : payment;
      if (!refundedBefore) await tx.customerPayment.update({
        where: { id: payment.id },
        data: { salesOrderId: null, updatedAt: now, metadata: { ...((payment.metadata as any) || {}), movedToAccount: { fromSalesOrderId: order.id, fromOrderNumber: order.orderNumber, at: now.toISOString(), by: actorUserId, reason: note } } },
      });
      const allocation = await this.allocateSourceTx(tx, { customerId: payment.customerId, sourceType: 'CustomerPayment', sourceId: moving.id, amount: spare, createdBy: actorUserId });
      const updated = await this.updatePaymentUnappliedTx(tx, moving.id);
      const touched = allocation.invoiceIds.length ? await tx.salesInvoice.findMany({ where: { id: { in: allocation.invoiceIds } }, select: { salesOrderId: true } }) : [];
      for (const orderId of new Set<string>([order.id, ...touched.map((row: any) => row.salesOrderId).filter(Boolean)])) await this.syncSalesOrderPaymentStatusTx(tx, orderId);
      await saveReasonUse(tx, why, { entityType: 'CustomerPayment', entityId: payment.id, actorUserId, amount: spare });
      changed = true;
      fromOrder = { id: order.id, orderNumber: order.orderNumber };
      applied = allocation.allocated;
      return updated;
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    if (changed) await this.audit.record({ actorUserId, action: 'payment.advance_to_account', entityType: 'CustomerPayment', entityId: paymentId, summary: `Moved advance on ${result.receiptNumber} to the customer's account`, metadata: { reason: note, fromOrder, appliedToInvoices: applied } });
    return this.customerPayment(paymentId);
  }

  /**
   * Void a wrong invoice. Receipt money applied to it goes back to unapplied (each
   * receipt keeps its order link), the ledger gets a reversing entry, and its
   * dispatch lines can be invoiced again. Refused once a return or credit note
   * touched it, because voiding cannot undo those.
   */
  async voidSalesInvoice(id: string, reason: string, actorUserId: string) {
    let note = '';
    let changed = false;
    const result = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      changed = false;
      const why = await readReason(tx, 'invoice_cancel', reason, { min: 3, missing: 'Give a short reason for cancelling this invoice.' });
      note = why.text;
      const invoice = await tx.salesInvoice.findUnique({ where: { id }, include: { lines: true } });
      if (!invoice) throw new NotFoundException('Invoice not found.');
      if (invoice.status === 'void') throw new BadRequestException(`Invoice ${invoice.invoiceNumber} is already cancelled.`);
      changed = true;
      const allocations = await tx.customerAllocation.findMany({ where: { salesInvoiceId: id, status: ACTIVE_ALLOCATION } });
      if (allocations.some((row: any) => row.sourceType !== 'CustomerPayment')) {
        throw new BadRequestException('A credit note from a return is applied to this invoice. A return cannot be undone by voiding, so this invoice cannot be voided.');
      }
      const lineIds = (invoice.lines || []).map((line: any) => line.id);
      const dispatchLineIds = (invoice.lines || []).map((line: any) => line.dispatchLineId);
      const returns = dispatchLineIds.length ? await tx.returnLine.findMany({ where: { dispatchLineId: { in: dispatchLineIds }, status: { not: 'cancelled' } }, select: { metadata: true } }) : [];
      if (returns.some((row: any) => lineIds.includes(String(row.metadata?.sourceInvoiceLineId || '')))) {
        throw new BadRequestException('Goods on this invoice were returned against it. Voiding cannot undo the return, so this invoice cannot be voided.');
      }
      await tx.customerAllocation.updateMany({ where: { id: { in: allocations.map((row: any) => row.id) } }, data: { status: 'void', updatedAt: new Date() } });
      const now = new Date();
      // Free the dispatch lines for a fresh invoice; the void document keeps its lines (original link kept in metadata).
      for (const line of invoice.lines || []) {
        await tx.salesInvoiceLine.update({ where: { id: line.id }, data: { dispatchLineId: `void:${line.id}`, metadata: { ...((line.metadata as any) || {}), voidedDispatchLineId: line.dispatchLineId } } });
      }
      const voided = await tx.salesInvoice.update({
        where: { id }, data: { status: 'void', openAmount: 0, voidedAt: now, voidedBy: actorUserId, updatedAt: now, metadata: { ...((invoice.metadata as any) || {}), voidReason: note, openAmountAtVoid: Number(invoice.openAmount || 0) } },
      });
      for (const paymentId of new Set(allocations.map((row: any) => row.sourceId))) await this.updatePaymentUnappliedTx(tx, String(paymentId));
      await this.ledgerEntry(tx, {
        customerId: invoice.customerId, sourceType: 'SalesInvoiceVoid', sourceId: invoice.id, sourceKey: `invoice-void:${invoice.id}`,
        effectiveAt: now, credit: Number(invoice.totalAmount || 0), narration: `Invoice ${invoice.invoiceNumber} voided: ${note}`, createdBy: actorUserId,
        metadata: { invoiceNumber: invoice.invoiceNumber, salesOrderId: invoice.salesOrderId },
      });
      const orderIds = new Set<string>([invoice.salesOrderId]);
      const payments = allocations.length ? await tx.customerPayment.findMany({ where: { id: { in: allocations.map((row: any) => row.sourceId) } }, select: { salesOrderId: true } }) : [];
      payments.forEach((row: any) => { if (row.salesOrderId) orderIds.add(row.salesOrderId); });
      for (const orderId of orderIds) await this.syncSalesOrderPaymentStatusTx(tx, orderId);
      await saveReasonUse(tx, why, { entityType: 'SalesInvoice', entityId: id, actorUserId, amount: Number(invoice.totalAmount || 0) });
      return voided;
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    if (changed) await this.audit.record({ actorUserId, action: 'invoice.void', entityType: 'SalesInvoice', entityId: id, summary: `Voided invoice ${result.invoiceNumber}`, metadata: { reason: note, totalAmount: result.totalAmount, salesOrderId: result.salesOrderId } });
    return this.completeInvoiceView(id);
  }

  async issueCreditNoteForReturnTx(tx: any, creditNote: any, actorUserId: string) {
    if (!creditNote.customerId || Number(creditNote.amount || 0) <= 0) return null;
    const existing = await tx.customerLedgerEntry.findUnique({ where: { sourceKey: `credit-note:${creditNote.id}` } });
    if (existing) return existing;
    await this.ledgerEntry(tx, {
      customerId: creditNote.customerId, sourceType: 'CreditNote', sourceId: creditNote.id, sourceKey: `credit-note:${creditNote.id}`,
      effectiveAt: creditNote.issuedAt || new Date(), credit: Number(creditNote.amount || 0), narration: `Credit note ${creditNote.creditNoteNumber}`,
      createdBy: actorUserId, metadata: { salesOrderId: creditNote.salesOrderId || null },
    });
    const refundMode = String(creditNote.refundMode || '').toLowerCase();
    const amount = roundMoney(Number(creditNote.amount || 0));
    const touchedOrders = new Set<string>(creditNote.salesOrderId ? [creditNote.salesOrderId] : []);
    if (refundMode === 'refund') {
      // Cash paid back to the customer: money going out of the cash drawer. The credit
      // and the refund cancel out on the ledger; the invoice is left as it is.
      const paidAt = new Date();
      await this.ledgerEntry(tx, {
        customerId: creditNote.customerId, sourceType: 'CreditNoteRefund', sourceId: creditNote.id, sourceKey: `credit-note-refund:${creditNote.id}`,
        effectiveAt: paidAt, debit: amount, narration: `Refund paid against ${creditNote.creditNoteNumber}`,
        createdBy: actorUserId, metadata: { moneyOut: true, moneyAccount: 'cash_drawer', paymentMode: 'cash', salesOrderId: creditNote.salesOrderId || null },
      });
      await tx.creditNote.update({ where: { id: creditNote.id }, data: { unappliedAmount: 0, updatedAt: new Date(), metadata: { ...((creditNote.metadata as any) || {}), refundPaidAt: paidAt.toISOString(), refundMoneyAccount: 'cash_drawer', refundPaidBy: actorUserId } } });
    } else {
      // Store credit, adjust balance or a plain credit note: first reduce the invoice the
      // returned goods were billed on (never above what is open on it). "Adjust customer
      // balance" then also clears the customer's other open invoices, oldest first.
      // Whatever is left stays as customer credit.
      const returnLines = creditNote.returnOrderId ? await tx.returnLine.findMany({ where: { returnOrderId: creditNote.returnOrderId }, select: { metadata: true } }) : [];
      const invoiceLineIds = Array.from(new Set(returnLines.map((row: any) => String(row.metadata?.sourceInvoiceLineId || '')).filter(Boolean))) as string[];
      const invoiceLines = invoiceLineIds.length ? await tx.salesInvoiceLine.findMany({ where: { id: { in: invoiceLineIds } }, select: { salesInvoiceId: true } }) : [];
      const sourceInvoiceIds = Array.from(new Set(invoiceLines.map((row: any) => row.salesInvoiceId))) as string[];
      let remaining = amount;
      if (sourceInvoiceIds.length) {
        const applied = await this.allocateSourceTx(tx, { customerId: creditNote.customerId, sourceType: 'CreditNote', sourceId: creditNote.id, amount: remaining, createdBy: actorUserId, invoiceIds: sourceInvoiceIds });
        remaining = applied.remaining;
      }
      if (refundMode === 'order_adjustment' && remaining > 0) {
        const applied = await this.allocateSourceTx(tx, { customerId: creditNote.customerId, sourceType: 'CreditNote', sourceId: creditNote.id, amount: remaining, createdBy: actorUserId });
        remaining = applied.remaining;
      }
      await tx.creditNote.update({ where: { id: creditNote.id }, data: { unappliedAmount: remaining, updatedAt: new Date() } });
      const allocated = await tx.customerAllocation.findMany({ where: { sourceType: 'CreditNote', sourceId: creditNote.id, status: ACTIVE_ALLOCATION }, select: { salesInvoiceId: true } });
      if (allocated.length) {
        const invoices = await tx.salesInvoice.findMany({ where: { id: { in: allocated.map((row: any) => row.salesInvoiceId) } }, select: { salesOrderId: true } });
        invoices.forEach((row: any) => touchedOrders.add(row.salesOrderId));
      }
    }
    for (const orderId of touchedOrders) await this.syncSalesOrderPaymentStatusTx(tx, orderId);
    return tx.customerLedgerEntry.findUnique({ where: { sourceKey: `credit-note:${creditNote.id}` } });
  }

  async customerPayment(id: string) {
    const payment = await this.prisma.customerPayment.findUnique({ where: { id } });
    if (!payment) throw new NotFoundException('Receipt not found.');
    const [customer, allocations] = await Promise.all([
      this.prisma.customer.findUnique({ where: { id: payment.customerId } }),
      this.prisma.customerAllocation.findMany({ where: { sourceType: 'CustomerPayment', sourceId: id }, orderBy: { createdAt: 'asc' } }),
    ]);
    const invoiceIds = allocations.map((row: any) => row.salesInvoiceId);
    const invoices = invoiceIds.length ? await this.prisma.salesInvoice.findMany({ where: { id: { in: invoiceIds } } }) : [];
    const orderIds = Array.from(new Set((invoices as any[]).map((row) => row.salesOrderId).filter(Boolean))) as string[];
    const orders = orderIds.length ? await this.prisma.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, orderNumber: true } }) : [];
    const orderNumberById = new Map((orders as any[]).map((row) => [row.id, row.orderNumber]));
    const invoiceById = new Map((invoices as any[]).map((row) => [row.id, { ...row, orderNumber: orderNumberById.get(row.salesOrderId) || null, billToLabel: documentParty(row, customer).label }]));
    const billTo = await this.paymentBillTo(payment, customer, allocations as any[], invoices as any[]);
    const order = payment.salesOrderId ? await this.prisma.salesOrder.findUnique({ where: { id: payment.salesOrderId }, select: { id: true, orderNumber: true } }) : null;
    return { ...payment, order, story: await receiptStory(this.prisma, payment), canCorrect: !correctionRefusal(payment), changes: await this.paymentChanges([id]), customer, billTo, party: documentParty({ billTo }, customer), allocations: allocations.map((row: any) => ({ ...row, invoice: invoiceById.get(row.salesInvoiceId) || null })) };
  }

  /**
   * The name a receipt was received from: the order's bill-to when the money came for an
   * order, else the one name every invoice it paid was made out to, else the customer (null).
   */
  private async paymentBillTo(payment: any, customer: any, allocations: any[], invoices: any[]) {
    const other = (doc: any) => { const party = documentParty(doc, customer); return party.isOtherName ? party.billTo : null; };
    if (payment.salesOrderId) {
      const order = await this.prisma.salesOrder.findUnique({ where: { id: payment.salesOrderId }, select: { billTo: true } });
      return order ? other(order) : null;
    }
    const posted = new Set(allocations.filter((row) => row.status === ACTIVE_ALLOCATION).map((row) => row.salesInvoiceId));
    const names = invoices.filter((row) => posted.has(row.id)).map(other);
    if (!names.length || names.some((row) => !row)) return null;
    return names.every((row) => row!.name === names[0]!.name) ? names[0] : null;
  }

  async salesInvoice(id: string) {
    return this.completeInvoiceView(id);
  }

  async customerAccount(customerId: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Customer not found.');
    const [profile, invoices, payments, ledger, ledgerTotals, creditNotes, salesOrders, tasks] = await Promise.all([
      this.prisma.customerCreditProfile.findUnique({ where: { customerId } }),
      this.prisma.salesInvoice.findMany({ where: { customerId }, orderBy: [{ dueDate: 'asc' }, { issueDate: 'desc' }], take: 120 }),
      this.prisma.customerPayment.findMany({ where: { customerId }, orderBy: { receivedAt: 'desc' }, take: 120 }),
      this.prisma.customerLedgerEntry.findMany({ where: { customerId }, orderBy: [{ effectiveAt: 'desc' }, { createdAt: 'desc' }], take: 240 }),
      this.prisma.customerLedgerEntry.aggregate({ where: { customerId }, _sum: { debit: true, credit: true } }),
      this.prisma.creditNote.findMany({ where: { customerId, status: 'issued' }, orderBy: { issuedAt: 'desc' }, take: 120 }),
      this.prisma.salesOrder.findMany({ where: { customerId, status: { notIn: ['cancelled', 'closed'] } }, orderBy: { createdAt: 'desc' }, take: 120 }),
      this.prisma.collectionTask.findMany({ where: { customerId }, orderBy: [{ status: 'asc' }, { dueAt: 'asc' }], take: 80 }),
    ]);
    const debit = Number(ledgerTotals._sum.debit || 0);
    const credit = Number(ledgerTotals._sum.credit || 0);
    const spare = await this.spareReceipts(customerId);
    // Unused advances still tied to a cancelled order: the screen offers refund or move to account.
    const cancelledOrderAdvances = spare.receipts.filter((row) => row.kind === 'cancelled');
    const sentDue = (await loadSentDue(this.prisma, { customerId })).byCustomer.get(customerId);
    const held = ((await loadHeldMoney(this.prisma, [customerId])).get(customerId) || 0) / 100;
    const now = new Date();
    const aging = { current: 0, d1to30: 0, d31to60: 0, d61plus: 0 };
    for (const invoice of invoices as any[]) {
      if (!ACTIVE_INVOICE.includes(invoice.status) || Number(invoice.openAmount || 0) <= 0) continue;
      const anchor = new Date(invoice.dueDate || invoice.issueDate);
      const days = Math.floor((now.getTime() - anchor.getTime()) / 86400000);
      const amount = Number(invoice.openAmount || 0);
      if (days <= 0) aging.current += amount;
      else if (days <= 30) aging.d1to30 += amount;
      else if (days <= 60) aging.d31to60 += amount;
      else aging.d61plus += amount;
    }
    return {
      customer, profile: profile || { creditLimit: 0, defaultPaymentTerms: '', creditHold: false, holdReason: '' },
      // spareMoney: what the shop holds for this customer that no order needs.
      // advance: the part of it an order can use now; the rest is credit for returned goods.
      summary: { advance: roundMoney(spare.receipts.reduce((sum, row) => sum + row.spare, 0)), spareMoney: held, sentDue: sentDue?.due || 0, sentDueOnOrders: sentDue?.onOrders || 0, held, debit: roundMoney(debit), credit: roundMoney(credit), balance: roundMoney(debit - credit), openInvoices: roundMoney(invoices.filter((row: any) => ACTIVE_INVOICE.includes(row.status)).reduce((sum: number, row: any) => sum + Number(row.openAmount || 0), 0)), unallocatedCredit: roundMoney(payments.filter((row: any) => row.status === 'posted').reduce((sum: number, row: any) => sum + Number(row.unappliedAmount || 0), 0) + creditNotes.reduce((sum: number, row: any) => sum + Number(row.unappliedAmount || 0), 0)), aging: Object.fromEntries(Object.entries(aging).map(([key, value]) => [key, roundMoney(value)])) },
      invoices: (invoices as any[]).map((row) => ({ ...row, billToLabel: documentParty(row, customer).label })),
      payments: await this.withPaymentLabels(payments as any[], customer),
      creditNotes, salesOrders: (salesOrders as any[]).map((row) => ({ ...row, billToLabel: documentParty(row, customer).label })), cancelledOrderAdvances, spareReceipts: spare.receipts, ordersWithBalance: spare.ordersWithBalance,
      sentDueOrders: (sentDue?.orders || []).map(({ billTo, ...row }) => ({ ...row, billToLabel: documentParty({ billTo }, customer).label })), ledger: ledger.map((entry: any) => ({ ...entry, sourceLabel: sourceLabel(entry.sourceType) })), tasks,
    };
  }

  /**
   * Money the customer has paid that no order needs right now (see spareMoneyTx), and the live
   * orders that still owe something, so the screen can offer to use one on the other.
   */
  async spareReceipts(customerId: string, db: any = this.prisma) {
    const [receipts, orders] = await Promise.all([
      db.customerPayment.findMany({ where: { customerId, status: 'posted', unappliedAmount: { gt: 0 } }, orderBy: [{ receivedAt: 'asc' }, { createdAt: 'asc' }] }),
      db.salesOrder.findMany({ where: { customerId }, select: { id: true, orderNumber: true, status: true, documents: true, createdAt: true }, orderBy: { createdAt: 'asc' } }),
    ]) as [any[], any[]];
    const orderBy = new Map(orders.map((row) => [row.id, row]));
    const money = await loadOrderMoney(db, orders.filter((row) => row.status !== 'cancelled').map((row) => row.id));
    const spareOf = new Map<string, number>();
    for (const row of receipts) {
      const order = row.salesOrderId ? orderBy.get(row.salesOrderId) : null;
      if (!order || order.status === 'cancelled') spareOf.set(row.id, roundMoney(Number(row.unappliedAmount || 0)));
    }
    for (const row of money.values()) {
      if (row.extraPaid > 0) spareByReceipt(receipts.filter((receipt) => receipt.salesOrderId === row.salesOrderId), row.extraPaid).forEach((value, id) => spareOf.set(id, value));
    }
    return {
      receipts: receipts.filter((row) => (spareOf.get(row.id) || 0) > 0).map((row) => {
        const order = row.salesOrderId ? orderBy.get(row.salesOrderId) : null;
        const cancellation = order?.documents?.cancellation;
        return {
          paymentId: row.id, receiptNumber: row.receiptNumber, receivedAt: row.receivedAt, paymentMode: row.paymentMode, amount: Number(row.amount || 0), unappliedAmount: Number(row.unappliedAmount || 0), spare: spareOf.get(row.id)!,
          kind: !order ? 'account' as const : order.status === 'cancelled' ? 'cancelled' as const : 'extra' as const,
          salesOrderId: order?.id || null, orderNumber: order?.orderNumber || null, cancelledAt: cancellation?.cancelledAt || null, cancelReason: cancellation?.reason || null,
        };
      }),
      ordersWithBalance: orders.filter((row) => (money.get(row.id)?.balance || 0) > 0).map((row) => ({ id: row.id, orderNumber: row.orderNumber, balance: money.get(row.id)!.balance })),
    };
  }

  /**
   * Customer statement that adds up: opening balance (everything before `from`),
   * every entry in the range oldest first with a running balance (paged on screen,
   * whole range for the PDF), and closing = opening + debits - credits in range.
   */
  async customerStatement(customerId: string, args?: { from?: string | null; to?: string | null; skip?: number; take?: number }) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Customer not found.');
    const day = (value: string | null | undefined, end = false) => {
      if (!value) return null;
      const text = String(value).slice(0, 10);
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00+05:30`) : new Date(value);
      if (Number.isNaN(parsed.getTime())) throw new BadRequestException('Enter a valid statement date.');
      return end ? new Date(parsed.getTime() + 86400000) : parsed;
    };
    const from = day(args?.from);
    const to = day(args?.to, true);
    if (from && to && from >= to) throw new BadRequestException('The statement start date must be before the end date.');
    const take = Math.min(Math.max(Number(args?.take || 100), 1), 5000);
    const skip = Math.max(Math.trunc(Number(args?.skip || 0)), 0);
    const range: any = {};
    if (from) range.gte = from;
    if (to) range.lt = to;
    const where: any = { customerId, ...(from || to ? { effectiveAt: range } : {}) };
    const order = [{ effectiveAt: 'asc' as const }, { createdAt: 'asc' as const }, { id: 'asc' as const }];
    const [before, within, total, beforePage] = await Promise.all([
      from ? this.prisma.customerLedgerEntry.aggregate({ where: { customerId, effectiveAt: { lt: from } }, _sum: { debit: true, credit: true } }) : null,
      this.prisma.customerLedgerEntry.aggregate({ where, _sum: { debit: true, credit: true } }),
      this.prisma.customerLedgerEntry.count({ where }),
      skip ? this.prisma.customerLedgerEntry.findMany({ where, orderBy: order, take: skip, select: { debit: true, credit: true } }) : [],
    ]);
    const entries = await this.prisma.customerLedgerEntry.findMany({ where, orderBy: order, skip, take });
    const p = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
    const opening = before ? p(before._sum.debit) - p(before._sum.credit) : 0;
    const debit = p(within._sum.debit); const credit = p(within._sum.credit);
    let running = opening + (beforePage as any[]).reduce((sum, row) => sum + p(row.debit) - p(row.credit), 0);
    const pageOpening = running;
    const billedAs = await this.statementBilledAs(entries as any[], customer);
    const rows = entries.map((entry: any) => {
      running += p(entry.debit) - p(entry.credit);
      return { ...entry, sourceLabel: sourceLabel(entry.sourceType), runningBalance: running / 100, billedAs: billedAs.get(entry.id) || null };
    });
    return {
      customer, from: from ? from.toISOString() : null, to: to ? to.toISOString() : null,
      openingBalance: opening / 100, totalDebit: debit / 100, totalCredit: credit / 100, closingBalance: (opening + debit - credit) / 100,
      pageOpeningBalance: pageOpening / 100, entries: rows, total, skip, take,
    };
  }

  /** Receipts against an order read "Received from <the order's bill-to>". */
  private async withPaymentLabels(payments: any[], customer: any) {
    const orderIds = Array.from(new Set(payments.map((row) => row.salesOrderId).filter(Boolean))) as string[];
    const orders = orderIds.length ? await this.prisma.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, billTo: true, channel: true, status: true } }) : [];
    const orderById = new Map((orders as any[]).map((row) => [row.id, row]));
    const changes = await this.paymentChanges(payments.map((row) => row.id));
    // A walk-in sale is cancelled as a whole, so its receipt has no cancel button of its own.
    const onWalkInSale = (row: any) => { const order: any = orderById.get(row.salesOrderId); return row.customerId === WALK_IN_CUSTOMER_ID && order?.channel === 'counter' && order.status !== 'cancelled'; };
    return payments.map((row) => ({ ...row, onWalkInSale: onWalkInSale(row), canCorrect: !correctionRefusal(row), changes: changes.filter((change) => change.paymentId === row.id), billToLabel: documentParty(orderById.get(row.salesOrderId) || {}, customer).label }));
  }

  /**
   * "Billed as" per statement entry: the other name an invoice was made out to, or the order's
   * bill-to for a receipt taken against an order. Absent when it is the customer's own name.
   */
  private async statementBilledAs(entries: any[], customer: any) {
    const result = new Map<string, string>();
    const invoiceIds = entries.filter((row) => row.sourceType === 'SalesInvoice').map((row) => row.sourceId);
    const ofPayment = (row: any) => ['CustomerPayment', 'CustomerPaymentCorrection'].includes(row.sourceType);
    const paymentIds = entries.filter(ofPayment).map((row) => row.sourceId);
    const [invoices, payments] = await Promise.all([
      invoiceIds.length ? this.prisma.salesInvoice.findMany({ where: { id: { in: invoiceIds } }, select: { id: true, billTo: true } }) : [],
      paymentIds.length ? this.prisma.customerPayment.findMany({ where: { id: { in: paymentIds }, salesOrderId: { not: null } }, select: { id: true, salesOrderId: true } }) : [],
    ]);
    const orderIds = Array.from(new Set((payments as any[]).map((row) => row.salesOrderId)));
    const orders = orderIds.length ? await this.prisma.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, billTo: true } }) : [];
    const nameOf = (doc: any) => { const party = documentParty(doc, customer); return party.isOtherName ? party.billTo.name : null; };
    const invoiceName = new Map((invoices as any[]).map((row) => [row.id, nameOf(row)]));
    const orderName = new Map((orders as any[]).map((row) => [row.id, nameOf(row)]));
    const paymentName = new Map((payments as any[]).map((row) => [row.id, orderName.get(row.salesOrderId) || null]));
    for (const entry of entries) {
      const name = entry.sourceType === 'SalesInvoice' ? invoiceName.get(entry.sourceId) : ofPayment(entry) ? paymentName.get(entry.sourceId) : null;
      if (name) result.set(entry.id, name);
    }
    return result;
  }

  /** Quantity sent and returned per order line, in the order's selling unit (boxes for boxed tiles). */
  async salesOrderDispatchedQuantities(salesOrderId: string) {
    const [orderLines, dispatchLines] = await Promise.all([
      this.prisma.salesOrderLine.findMany({ where: { salesOrderId }, select: { id: true, lineKey: true, productId: true, sku: true } }),
      this.prisma.dispatchLine.findMany({ where: { salesOrderId, status: { in: ['dispatched', 'delivered'] }, dispatchedQuantity: { gt: 0 } }, select: { salesOrderLineId: true, productId: true, sku: true, dispatchedQuantity: true, returnedQuantity: true } }),
    ]);
    const productIds = Array.from(new Set([...orderLines, ...dispatchLines].map((row: any) => row.productId).filter(Boolean))) as string[];
    const products = productIds.length ? await this.prisma.product.findMany({ where: { id: { in: productIds } } }) : [];
    const factor = new Map((products as any[]).map((row) => [row.id, stockFactor(row)]));
    const productById = new Map((products as any[]).map((row) => [row.id, row]));
    const byLine = new Map<string, { sent: number; returned: number }>();
    for (const row of dispatchLines as any[]) {
      const key = row.salesOrderLineId || `sku:${row.sku}`;
      const entry = byLine.get(key) || { sent: 0, returned: 0 };
      entry.sent += Number(row.dispatchedQuantity || 0); entry.returned += Number(row.returnedQuantity || 0);
      byLine.set(key, entry);
    }
    return (orderLines as any[]).map((line) => {
      const entry = byLine.get(line.id) || { sent: 0, returned: 0 };
      const f = factor.get(line.productId) || 1;
      return { salesOrderLineId: line.id, lineKey: line.lineKey, productId: line.productId, sku: line.sku, sentQuantity: Math.round((entry.sent / f) * 1000) / 1000, returnedQuantity: Math.round((entry.returned / f) * 1000) / 1000, piecesPerUnit: f, ...tileBoxReading(productById.get(line.productId)) };
    });
  }

  async dashboard(args?: { search?: string; take?: number; skip?: number; queueTake?: number; queueSkip?: number }) {
    const take = Math.min(Math.max(Number(args?.take || 120), 1), 300);
    const skip = Math.max(Math.trunc(Number(args?.skip || 0)), 0);
    const queueTake = Math.min(Math.max(Number(args?.queueTake || take), 1), 300);
    const queueSkip = Math.max(Math.trunc(Number(args?.queueSkip || 0)), 0);
    // Only what can still be owed or used: open invoices, receipts and credit notes with money left
    // to apply, open follow-ups. These used to be the newest 2,500 rows of each, so an old open
    // invoice or unused advance dropped out of an account's overdue and credit (Dec 2026).
    const [balances, invoices, payments, creditNotes, tasks] = await Promise.all([
      (this.prisma as any).customerLedgerEntry.groupBy({ by: ['customerId'], _sum: { debit: true, credit: true } }),
      this.prisma.salesInvoice.findMany({ where: { status: { in: ACTIVE_INVOICE }, openAmount: { gt: 0 } }, orderBy: [{ dueDate: 'asc' }, { id: 'asc' }] }),
      this.prisma.customerPayment.findMany({ where: { status: 'posted', unappliedAmount: { gt: 0 } }, orderBy: { receivedAt: 'desc' } }),
      this.prisma.creditNote.findMany({ where: { status: 'issued', unappliedAmount: { gt: 0 } }, orderBy: { issuedAt: 'desc' } }),
      this.prisma.collectionTask.findMany({ where: { status: 'open' }, orderBy: [{ dueAt: 'asc' }, { id: 'asc' }], take: 2000 }),
    ]);
    const searchText = String(args?.search || '').trim().toLowerCase();
    const searchDigits = searchText.replace(/[\s+()-]/g, '');
    const phoneSearch = /^\d{4,}$/.test(searchDigits) ? (mobileKey(searchDigits) || searchDigits) : '';
    // Name, mobile (typed any way), city or GSTIN of the customer, plus the bill-to name and invoice
    // number for an invoice in the collection queue.
    const matches = (customer: any, extra: string[] = []) => {
      if (!searchText) return true;
      if (phoneSearch && String(customer?.mobile || '').replace(/\D/g, '').includes(phoneSearch)) return true;
      return [customer?.name, customer?.mobile, customer?.city, customer?.gstNo, ...extra].join(' ').toLowerCase().includes(searchText);
    };
    const balanceRows = (balances as any[]).map((row) => ({ customerId: row.customerId, debit: Number(row._sum?.debit || 0), credit: Number(row._sum?.credit || 0) }));
    const sentDue = await loadSentDue(this.prisma);
    // What the next order can use: advances, extra paid, money of cancelled orders. Credit for returned goods is not in it.
    const heldBy = await loadHeldMoney(this.prisma, Array.from(new Set((payments as any[]).map((row) => row.customerId).filter(Boolean))) as string[], true);
    // A customer whose goods went out on credit has no ledger entry until they pay or are billed; they still owe.
    const listed = new Set(balanceRows.map((row) => row.customerId));
    for (const customerId of sentDue.byCustomer.keys()) if (!listed.has(customerId)) balanceRows.push({ customerId, debit: 0, credit: 0 });
    const customerIds = [...new Set([...balanceRows.map((row) => row.customerId), ...(invoices as any[]).map((row) => row.customerId), ...(creditNotes as any[]).map((row) => row.customerId), ...(tasks as any[]).map((row) => row.customerId)])];
    const customers = customerIds.length ? await this.prisma.customer.findMany({ where: { id: { in: customerIds } } }) : [];
    const profiles = customerIds.length ? await this.prisma.customerCreditProfile.findMany({ where: { customerId: { in: customerIds } } }) : [];
    const customerById = new Map((customers as any[]).map((row) => [row.id, row]));
    const profileByCustomer = new Map((profiles as any[]).map((row) => [row.customerId, row]));
    const invoiceByCustomer = new Map<string, any[]>();
    for (const invoice of invoices as any[]) invoiceByCustomer.set(invoice.customerId, [...(invoiceByCustomer.get(invoice.customerId) || []), invoice]);
    const tasksByCustomer = new Map<string, any[]>();
    for (const task of tasks as any[]) tasksByCustomer.set(task.customerId, [...(tasksByCustomer.get(task.customerId) || []), task]);
    // Added up once per customer: looking through every receipt for each customer grew with both (Dec 2026).
    const unappliedByCustomer = new Map<string, number>();
    for (const list of [payments, creditNotes] as any[][]) {
      const sums = new Map<string, number>();
      for (const row of list) sums.set(row.customerId, (sums.get(row.customerId) || 0) + Number(row.unappliedAmount || 0));
      for (const [customerId, sum] of sums) unappliedByCustomer.set(customerId, (unappliedByCustomer.get(customerId) || 0) + sum);
    }
    const now = new Date();
    const allAccounts = balanceRows.map((balance) => {
      const customer = customerById.get(balance.customerId);
      const profile = profileByCustomer.get(balance.customerId);
      const customerInvoices = invoiceByCustomer.get(balance.customerId) || [];
      const openInvoices = customerInvoices.reduce((sum, row) => sum + Number(row.openAmount || 0), 0);
      const overdue = customerInvoices.filter((row) => row.dueDate && new Date(row.dueDate) < now).reduce((sum, row) => sum + Number(row.openAmount || 0), 0);
      return {
        customerId: balance.customerId, customer, profile: profile || null,
        sentDue: sentDue.byCustomer.get(balance.customerId)?.due || 0, sentDueOrders: sentDue.byCustomer.get(balance.customerId)?.orders.length || 0,
        balance: roundMoney(balance.debit - balance.credit), openInvoices: roundMoney(openInvoices), overdue: roundMoney(overdue),
        unallocatedCredit: roundMoney(unappliedByCustomer.get(balance.customerId) || 0),
        advanceHeld: (heldBy.get(balance.customerId) || 0) / 100,
        openTaskCount: (tasksByCustomer.get(balance.customerId) || []).length,
        nextDueDate: customerInvoices.find((row) => Number(row.openAmount || 0) > 0)?.dueDate || null,
      };
    }).filter((row) => row.customer && !row.customer.isWalkIn && matches(row.customer)).sort((a, b) => b.sentDue - a.sentDue || b.balance - a.balance || String(a.customerId).localeCompare(String(b.customerId)));
    const accounts = allAccounts.slice(skip, skip + take);
    // Every open invoice, most overdue and largest first, searched like the accounts, in pages.
    const queue = (invoices as any[])
      .map((invoice) => ({ ...invoice, customer: customerById.get(invoice.customerId) || null, billToLabel: documentParty(invoice, customerById.get(invoice.customerId)).label, overdueDays: invoice.dueDate ? Math.max(0, Math.floor((now.getTime() - new Date(invoice.dueDate).getTime()) / 86400000)) : 0 }))
      .filter((invoice) => matches(invoice.customer, [invoice.billToLabel, invoice.invoiceNumber]))
      .sort((a, b) => b.overdueDays - a.overdueDays || Number(b.openAmount) - Number(a.openAmount) || String(a.id).localeCompare(String(b.id)));
    // Tiles are company-wide and server-side: the search box changes the list, never the totals.
    const monthStart = startOfIndiaMonth(now);
    const [position, monthReceipts, monthRefunds, monthBilling] = await Promise.all([
      receivablePosition(this.prisma, now),
      this.prisma.customerPayment.aggregate({ where: { status: 'posted', receivedAt: { gte: monthStart } }, _sum: { amount: true } }),
      this.prisma.customerLedgerEntry.aggregate({ where: { sourceType: { in: ['CreditNoteRefund', 'AdvanceRefund'] }, effectiveAt: { gte: monthStart } }, _sum: { debit: true } }),
      // Every invoice issued this month counts, paid or not; only voided ones are left out.
      this.prisma.salesInvoice.aggregate({ where: { status: { not: 'void' }, issueDate: { gte: monthStart } }, _sum: { totalAmount: true } }),
    ]);
    const currentMonthRefunds = Number(monthRefunds._sum?.debit || 0);
    return {
      kpis: {
        // What customers owe for goods already sent, billed or not. "receivable" is the part on invoices.
        sentDue: sentDue.total, sentDueOrders: sentDue.orderCount,
        receivable: position.receivable, overdue: position.overdue,
        currentMonthCollections: roundMoney(Number(monthReceipts._sum?.amount || 0) - currentMonthRefunds),
        currentMonthReceipts: roundMoney(Number(monthReceipts._sum?.amount || 0)), currentMonthRefunds: roundMoney(currentMonthRefunds),
        currentMonthBilling: roundMoney(Number(monthBilling._sum?.totalAmount || 0)),
        advanceHeld: [...heldBy.values()].reduce((sum, value) => sum + value, 0) / 100, advanceCustomers: heldBy.size,
        unappliedCredit: position.unappliedCredit, openInvoices: position.openInvoices, openTasks: tasks.length,
      },
      accounts,
      accountsTotal: allAccounts.length,
      collectionQueue: queue.slice(queueSkip, queueSkip + queueTake),
      collectionQueueTotal: queue.length,
      tasks: tasks.map((task: any) => ({ ...task, customer: customerById.get(task.customerId) || null })),
    };
  }

  async upsertCreditProfile(customerId: string, input: any, actorUserId: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Customer not found.');
    const profile = await this.prisma.$transaction(async (tx) => {
      const before = await tx.customerCreditProfile.findUnique({ where: { customerId }, select: { creditHold: true, holdReason: true } });
      const why = input.creditHold ? await readOptionalReason(tx, 'credit_hold', input.holdReason) : null;
      const data = { creditLimit: Math.max(0, Number(input.creditLimit || 0)), defaultPaymentTerms: String(input.defaultPaymentTerms || ''), creditHold: !!input.creditHold, holdReason: why?.text || '', collectionOwnerId: input.collectionOwnerId || null, updatedAt: new Date() };
      const saved = await tx.customerCreditProfile.upsert({ where: { customerId }, update: data, create: { id: ulid(), customerId, ...data } });
      if (why && (!before?.creditHold || before.holdReason !== why.text)) await saveReasonUse(tx, why, { entityType: 'Customer', entityId: customerId, actorUserId });
      return saved;
    });
    await this.audit.record({ actorUserId, action: 'customer.credit_profile.update', entityType: 'Customer', entityId: customerId, summary: `Updated credit profile for ${customer.name}`, metadata: { creditLimit: profile.creditLimit, creditHold: profile.creditHold } });
    return profile;
  }

  async createCollectionTask(input: CollectionTaskInput, actorUserId: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw new NotFoundException('Customer not found.');
    if (input.salesInvoiceId) {
      const invoice = await this.prisma.salesInvoice.findUnique({ where: { id: input.salesInvoiceId } });
      if (!invoice || invoice.customerId !== input.customerId) throw new BadRequestException('The selected invoice does not belong to this customer.');
    }
    const task = await this.prisma.collectionTask.create({ data: { id: ulid(), customerId: input.customerId, salesInvoiceId: input.salesInvoiceId || null, ownerId: input.ownerId || null, priority: ['low', 'normal', 'high'].includes(String(input.priority)) ? String(input.priority) : 'normal', dueAt: asDate(input.dueAt), note: String(input.note || ''), createdBy: actorUserId, updatedAt: new Date() } });
    await this.audit.record({ actorUserId, action: 'collection_task.create', entityType: 'CollectionTask', entityId: task.id, summary: `Created collection task for ${customer.name}`, metadata: { customerId: task.customerId, salesInvoiceId: task.salesInvoiceId } });
    return task;
  }

  async completeCollectionTask(id: string, outcome: string, actorUserId: string) {
    const task = await this.prisma.collectionTask.findUnique({ where: { id } });
    if (!task) throw new NotFoundException('Collection task not found.');
    const updated = await this.prisma.collectionTask.update({ where: { id }, data: { status: 'completed', outcome: String(outcome || ''), completedAt: new Date(), updatedAt: new Date() } });
    await this.audit.record({ actorUserId, action: 'collection_task.complete', entityType: 'CollectionTask', entityId: id, summary: 'Completed collection task', metadata: { customerId: task.customerId } });
    return updated;
  }
}
