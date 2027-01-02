import { SENT_TO_CUSTOMER } from '../common/stock-movement';
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { documentParty } from '@marble-park/pricing-contract/document-party';
import { PrismaService } from '../prisma/prisma.service';
import { SessionUser, isPrivileged } from '../auth/session-context';
import { canViewCommercialCost } from '../common/cost-visibility';
import { loadOrderMargins } from '../transport/order-margin';
import { stockFactor, tileBoxReading } from '../common/stock-units';
import { UnitQuantity, formatCount, formatEta, unitLabel, unitsText, waitingDetail } from './order-readings';
import { LineState, OrderState, fulfilmentStatusOf, lineReading, loadOrderStates, orderTotals } from './order-state';
import { cutLines } from '@marble-park/pricing-contract/stone-cuts';
import { remarkOf } from '@marble-park/pricing-contract/line-remark';

const n = (value: unknown) => Number(value || 0);
const round = (value: number) => Number(value.toFixed(3));
const money = (value: number) => `₹${Math.round(Number(value || 0)).toLocaleString('en-IN')}`;
const iso = (value: unknown) => (value ? new Date(value as any).toISOString() : null);

/** Roles that may open the order book (same as the existing salesOrder query). */
export const ORDER_VIEW_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops'];

export type NextStep = {
  salesOrderId: string;
  orderNumber: string;
  action: 'pick' | 'challan' | 'send_challan' | 'deliver' | 'resend' | 'raise_po' | 'waiting' | 'collect' | 'done' | 'cancelled' | 'open';
  label: string | null;
  href: string | null;
  tone: 'primary' | 'info' | 'warning' | 'success' | 'neutral';
  waitingText: string | null;
  quantity: UnitQuantity[];
};

/** Titles for the history, by audit action. An action not listed here shows its own summary. */
const AUDIT_TITLES: Record<string, string> = {
  'sales_order.direct_create': 'Order created',
  'sales_order.cancel': 'Order cancelled',
  'order.stock_reserved': 'Stock reserved',
  'order.stock_filled': 'Stock came in',
  'order.stock_moved_out': 'Stock moved out',
  'order.stock_moved_in': 'Stock moved in',
  'order.stock_released': 'Stock released',
  'order.line_reduced': 'Line reduced',
  'order.line_increased': 'Line increased',
  'order.charges_changed': 'Charges changed',
  'payment.post': 'Payment recorded',
  'payment.void': 'Payment cancelled',
  'payment.correct': 'Payment corrected',
  'payment.cash_waiting': 'Waiting for the office to confirm',
  'payment.cash_confirmed': 'Money confirmed',
  'payment.cash_not_received': 'Money not received',
  'payment.cash_withdrawn': 'Entry withdrawn',
  'order.bill_to_changed': 'Bill-to changed',
  'order.deliver_complete_changed': 'Deliver-complete changed',
  'order.allocation_rerun': 'Stock allocation re-run',
  'order.deliver_complete_override': 'Owner allowed a part to go',
  'order.mixed_shades_sent': 'Mixed shades sent',
  'order.batch_swapped': 'Batch changed',
  'sales_order.create': 'Order created',
  'pick_list.create': 'Pick list created',
  'pick_list.start': 'Picking started',
  'pick_list.pick': 'Picked',
  'pick_list.pack': 'Packed',
  'pick_list.complete': 'Pick finished',
  'pick_list.cancel': 'Pick cancelled',
  'pick_list.freed': 'Pick list closed',
  'dispatch_challan.create': 'Slip made',
  'dispatch_challan.transport': 'Vehicle changed',
  'dispatch_challan.dispatched': 'Goods left',
  'dispatch_challan.part_delivered': 'Not all delivered',
  'dispatch_challan.delivered': 'Delivered',
  'dispatch_challan.failed_delivery': 'Delivery failed',
  'dispatch_challan.cancel': 'Slip cancelled',
  'dispatch_challan.papers': 'LR or e-way bill written',
  'dispatch_load.create': 'Load made',
};

/** Audit filters for the order's own documents by entity id, using the (entityType, entityId) index. */
function documentAuditFilters(groups: Array<[string, any[]]>) {
  return groups
    .map(([entityType, rows]) => [entityType, Array.from(new Set((rows || []).map((row: any) => String(row?.id || '')).filter(Boolean)))] as const)
    .filter(([, ids]) => ids.length > 0)
    .map(([entityType, ids]) => ({ entityType, entityId: { in: ids } }));
}

const LEDGER_TITLES: Record<string, string> = {
  reserve: 'Reserved',
  release: 'Released',
  dispatch: 'Sent',
  failed_delivery_return: 'Back from failed delivery',
  part_delivery_return: 'Came back from the customer',
  part_delivery_damaged: 'Came back from the customer, broken',
  reserve_move_out: 'Moved out to another order',
  reserve_move_in: 'Moved in from another order',
};

type TimelineEntry = {
  id: string;
  at: string;
  group: 'order' | 'stock' | 'dispatch' | 'supply' | 'money';
  title: string;
  summary: string;
  who: string | null;
  quantityText: string | null;
  documentNo: string | null;
};

/** Everything the order page and the next-step button show about sales orders. */
@Injectable()
export class OrderDetailService {
  constructor(private readonly prisma: PrismaService) {}

  private get db(): any {
    return this.prisma as any;
  }

  /** Same rule as the `salesOrder` query: sales users see their own orders only. */
  private canSeeAll(user: SessionUser) {
    return isPrivileged(user) || user.role === 'office_staff' || user.role === 'dispatch_ops';
  }

  async salesOrderDetail(id: string, user: SessionUser) {
    const states = await loadOrderStates(this.db, [id]);
    const state = states.get(id);
    if (!state) throw new NotFoundException('Sales order not found');
    if (!this.canSeeAll(user) && state.order.ownerId !== user.id) throw new ForbiddenException('This sales order is restricted');
    const order = state.order;

    const [customer, owner, quote, pickLists, reservations, returnOrders, payments, legacyReceipts, invoices] = await Promise.all([
      this.db.customer.findUnique({ where: { id: order.customerId } }),
      this.db.user.findUnique({ where: { id: order.ownerId }, select: { id: true, name: true, email: true, role: true, phone: true } }),
      order.quoteId ? this.db.quote.findUnique({ where: { id: order.quoteId }, select: { id: true, quoteNumber: true, status: true } }) : null,
      this.db.pickList.findMany({
        where: { salesOrderId: id },
        include: { location: { select: { id: true, name: true, code: true } }, lines: { include: { lot: { select: { id: true, lotNumber: true } }, location: { select: { id: true, name: true, code: true } } }, orderBy: { createdAt: 'asc' } } },
        orderBy: { createdAt: 'desc' },
      }),
      this.db.reservation.findMany({ where: { salesOrderId: id }, select: { id: true, status: true, salesOrderLineId: true, productId: true, quantity: true, owed: true } }),
      this.db.returnOrder.findMany({ where: { salesOrderId: id }, orderBy: { createdAt: 'desc' } }),
      this.db.customerPayment.findMany({ where: { salesOrderId: id }, orderBy: { receivedAt: 'desc' } }),
      this.db.paymentReceipt.findMany({ where: { salesOrderId: id }, orderBy: { receivedAt: 'desc' } }),
      this.db.salesInvoice.findMany({ where: { salesOrderId: id }, orderBy: { issueDate: 'desc' } }),
    ]);
    const challanIds = state.challans.map((row) => row.id) as string[];
    const returnIds = (returnOrders as any[]).map((row) => row.id) as string[];
    const [proofs, returnLines, creditNotes]: any[] = await Promise.all([
      challanIds.length ? this.db.deliveryProof.findMany({ where: { challanId: { in: challanIds } } }) : [],
      returnIds.length ? this.db.returnLine.findMany({ where: { returnOrderId: { in: returnIds } } }) : [],
      this.db.creditNote.findMany({ where: { salesOrderId: id }, orderBy: { issuedAt: 'desc' } }),
    ]);

    // Products and lots that rows other than the order lines mention.
    const lineProductIds = new Set(state.lines.map((l) => l.line.productId).filter(Boolean) as string[]);
    const extraProductIds = Array.from(new Set((returnLines as any[]).map((row) => row.productId).filter((pid) => pid && !lineProductIds.has(pid)))) as string[];
    const extraProducts: any[] = extraProductIds.length
      ? await this.db.product.findMany({ where: { id: { in: extraProductIds } }, select: { id: true, sku: true, name: true, category: true, unit: true, baseUom: true, salesUom: true, purchaseUom: true, piecesPerPack: true } })
      : [];
    const productById = new Map<string, any>();
    for (const l of state.lines) if (l.product) productById.set(l.product.id, l.product);
    for (const p of extraProducts) productById.set(p.id, p);
    const lineById = new Map(state.lines.map((l) => [l.line.id, l]));

    const dispatchTab = this.dispatchTab(state, pickLists, proofs, returnOrders, returnLines, creditNotes, productById, lineById);
    const supply = await this.supplyTab(state, productById);
    const moneyTab = this.moneyTab(state, payments, legacyReceipts, invoices, creditNotes);
    const margin = canViewCommercialCost(user) ? (await loadOrderMargins(this.db, [id])).get(id) || null : null;
    const history = await this.timeline(state, { pickLists, reservations, returnOrders, returnLines, payments, invoices, creditNotes, supply, productById, lineById, owner });

    const totals = orderTotals(state);
    const party = documentParty({ billTo: order.billTo }, customer);
    const lines = state.lines.map((l) => this.lineView(l));
    return {
      order: {
        id: order.id, orderNumber: order.orderNumber, status: order.status, quoteId: order.quoteId, leadId: order.leadId,
        paymentMode: order.paymentMode, paymentStatus: order.paymentStatus, paymentTerms: order.paymentTerms,
        promisedDate: iso(order.promisedDate), advanceAmount: n(order.advanceAmount), totalAmount: n(order.totalAmount), charges: order.charges || [], chargesTotal: n(order.chargesTotal),
        due: state.due, billTo: order.billTo || null, deliverComplete: Boolean(order.deliverComplete), notes: order.notes,
        architectName: order.architectName || null,
        createdAt: iso(order.createdAt), updatedAt: iso(order.updatedAt), cancellation: order.documents?.cancellation || null,
        pdfUrl: `/api/pdf/order/${order.id}`,
      },
      customer: customer ? { id: customer.id, name: customer.name, mobile: customer.mobile, city: customer.city, siteAddress: customer.siteAddress, gstNo: customer.gstNo } : null,
      owner,
      quote,
      party: { label: party.label, isOtherName: party.isOtherName, billTo: party.billTo, contact: party.contact },
      fulfilmentStatus: fulfilmentStatusOf(state),
      canCancel: order.status !== 'cancelled' && state.lines.every((l) => l.withCustomer <= 0),
      quantities: { ...totals, text: Object.fromEntries(Object.entries(totals).map(([key, list]) => [key, unitsText(list as UnitQuantity[])])) },
      lines,
      dispatch: { ...dispatchTab, failedDeliveries: history.failedDeliveries },
      supply,
      money: { ...moneyTab, margin, seesMargin: canViewCommercialCost(user) },
      timeline: history.entries,
      nextStep: this.nextStepForUser(state, user),
      canDispatch: this.canDispatch(user), canChangeCharges: order.status !== 'cancelled' && order.channel !== 'counter' && user.effectivePermissions.includes('orders.amend'), canOpenAccounts: user.effectivePermissions.includes('payments.manage'),
    };
  }

  /** The single next step for each order, worked out on the server (plan section 3). */
  async orderNextSteps(orderIds: string[], user: SessionUser): Promise<NextStep[]> {
    const ids = Array.from(new Set((orderIds || []).map((id) => String(id || '').trim()).filter(Boolean))).slice(0, 100);
    const states = await loadOrderStates(this.db, ids);
    const result: NextStep[] = [];
    for (const id of ids) {
      const state = states.get(id);
      if (!state) continue;
      if (!this.canSeeAll(user) && state.order.ownerId !== user.id) continue;
      result.push(this.nextStepForUser(state, user));
    }
    return result;
  }

  private waitingTextOf(state: OrderState): string | null {
    const waiting = state.lines.filter((l) => l.waiting > 0);
    if (!waiting.length) return null;
    const slices = waiting.flatMap((l) => l.supply);
    const unmatched = waiting.some((l) => !l.supply.length);
    const detail = waitingDetail(slices);
    if (!detail) return 'Waiting: no purchase order yet';
    return `Waiting: ${detail}${unmatched && !detail.includes('no purchase order') ? ' · some not on a PO yet' : ''}`;
  }

  /** Picking, challans and delivery need the Dispatch right; reading the board does not make someone able to act. */
  private canDispatch(user: SessionUser) { return user.effectivePermissions.includes('dispatch.manage'); }

  /** The step as this person can act on it: work that belongs to a page they cannot open is named, not linked. */
  private nextStepForUser(state: OrderState, user: SessionUser): NextStep {
    const step = this.nextStepFor(state, { canBuy: user.effectivePermissions.includes('procurement.manage') });
    if (step.href?.startsWith('/dashboard/dispatch') && !this.canDispatch(user)) return { ...step, label: step.action === 'deliver' ? 'Out for delivery' : 'With the dispatch team', href: null, tone: 'neutral' };
    if (step.href?.startsWith('/dashboard/payments') && !user.effectivePermissions.includes('payments.manage')) return { ...step, label: `Payment due ${money(state.due)}`, href: `/dashboard/orders/${encodeURIComponent(state.order.id)}?tab=money` };
    return step;
  }

  private nextStepFor(state: OrderState, ctx: { canBuy: boolean }): NextStep {
    const order = state.order;
    const base = { salesOrderId: order.id as string, orderNumber: order.orderNumber as string };
    const dispatchHref = (action?: string) => `/dashboard/dispatch?order=${encodeURIComponent(order.id)}${action ? `&action=${action}` : ''}`;
    const totals = orderTotals(state);
    const waitingText = this.waitingTextOf(state);
    if (order.status === 'cancelled') return { ...base, action: 'cancelled', label: 'Cancelled', href: null, tone: 'neutral', waitingText: null, quantity: [] };

    const toPick = sumList(state.lines.map((l) => ({ unit: l.line.unit, quantity: l.toPick })));
    if (toPick.length) return { ...base, action: 'pick', label: `Send ${unitsText(toPick)}`, href: dispatchHref('pick'), tone: 'primary', waitingText, quantity: toPick };
    if (totals.toChallan.length) return { ...base, action: 'challan', label: 'Make slip', href: dispatchHref('challan'), tone: 'primary', waitingText, quantity: totals.toChallan };
    if (totals.awaitingSend.length) return { ...base, action: 'send_challan', label: 'Vehicle leaves', href: dispatchHref(), tone: 'primary', waitingText, quantity: totals.awaitingSend };
    if (totals.inTransit.length) return { ...base, action: 'deliver', label: 'Confirm delivery', href: dispatchHref(), tone: 'info', waitingText, quantity: totals.inTransit };
    const failed = sumList(state.lines.map((l) => ({ unit: l.line.unit, quantity: l.failedOut })));
    if (failed.length) return { ...base, action: 'resend', label: 'Fix failed delivery', href: dispatchHref(), tone: 'warning', waitingText, quantity: failed };

    const waiting = state.lines.filter((l) => l.waiting > 0);
    if (waiting.length) {
      // Anything waiting that is not on a purchase order yet is for the buyer.
      const noPo = waiting.some((l) => !l.supply.length || l.supply.some((slice) => !slice.onPo));
      if (noPo && ctx.canBuy) {
        return { ...base, action: 'raise_po', label: 'Raise PO', href: `/dashboard/procurement?view=demand&search=${encodeURIComponent(order.orderNumber)}`, tone: 'warning', waitingText, quantity: totals.waiting };
      }
      return { ...base, action: 'waiting', label: null, href: null, tone: 'neutral', waitingText, quantity: totals.waiting };
    }
    if (state.due > 0 && totals.leftToSend.length === 0) {
      return { ...base, action: 'collect', label: `Collect ${money(state.due)}`, href: order.paymentMode === 'cash' ? `/dashboard/orders/${encodeURIComponent(order.id)}?tab=money` : `/dashboard/payments?customerId=${encodeURIComponent(order.customerId)}`, tone: 'warning', waitingText: null, quantity: [] };
    }
    if (totals.leftToSend.length === 0) return { ...base, action: 'done', label: 'Complete', href: null, tone: 'success', waitingText: null, quantity: [] };
    return { ...base, action: 'open', label: 'Open order', href: `/dashboard/orders/${order.id}`, tone: 'neutral', waitingText, quantity: totals.leftToSend };
  }

  // ---------------------------------------------------------------- lines

  private lineView(l: LineState) {
    const line = l.line;
    const waitingText = l.waiting > 0 ? (l.supply.length ? waitingDetail(l.supply) : 'no purchase order yet') : null;
    return {
      id: line.id, lineNo: line.lineNo, lineKey: line.lineKey, productId: line.productId, sku: line.sku, name: line.name, brand: line.brand,
      category: line.category, finish: line.finish, area: line.area, status: line.status, isSpecialOrder: !line.productId, cuts: cutLines((line.metadata as any)?.snapshot?.cuts), remark: remarkOf(line),
      ...lineReading(l),
      ordered: l.ordered, ready: l.ready, picked: l.picked, toPick: l.toPick, toChallan: l.toChallan, awaitingSend: l.awaitingSend, inTransit: l.inTransit,
      failedOut: l.failedOut, sent: l.sent, sentText: l.sentText, lowestQuantity: l.lowestQuantity, delivered: l.delivered, returned: l.returned, waiting: l.waiting,
      holds: l.holds,
      picks: l.picks,
      waitingOn: l.supply.map((slice) => ({
        demandId: slice.demandId, onPo: slice.onPo, purchaseOrderId: slice.purchaseOrderId, poNumber: slice.poNumber, poStatus: slice.poStatus,
        expectedDate: iso(slice.expectedDate), etaText: formatEta(slice.expectedDate) || null, quantity: round(slice.baseQuantity / l.factor),
      })),
      waitingText,
      unitPrice: n(line.unitPrice), lineTotal: n(line.grossLineTotal || line.lineTotal),
    };
  }

  // ------------------------------------------------------------- dispatch

  private dispatchTab(state: OrderState, pickLists: any[], proofs: any[], returnOrders: any[], returnLines: any[], creditNotes: any[], productById: Map<string, any>, lineById: Map<string, LineState>) {
    const factorOf = (productId: string | null | undefined, lineId?: string | null) => {
      const byLine = lineId ? lineById.get(lineId) : null;
      if (byLine) return byLine.factor;
      const product = productId ? productById.get(productId) : null;
      return product ? stockFactor(product) : 1;
    };
    const readingOf = (lineId?: string | null) => {
      const l = lineId ? lineById.get(lineId) : null;
      return l ? lineReading(l) : { unit: 'PC', unitLabel: 'pc', piecesPerUnit: 1, piecesPerBox: 1, soldBy: null };
    };
    const lotNumbers = new Map<string, string>();
    for (const pick of pickLists) for (const row of pick.lines) if (row.lot) lotNumbers.set(row.lotId, row.lot.lotNumber);
    const picks = pickLists.map((pick) => ({
      id: pick.id, pickNumber: pick.pickNumber, status: pick.status, createdAt: iso(pick.createdAt), completedAt: iso(pick.completedAt), cancelledAt: iso(pick.cancelledAt),
      location: pick.location, assignedTo: pick.assignedTo, notes: pick.notes,
      lines: pick.lines.map((row: any) => {
        const l = lineById.get(row.salesOrderLineId);
        const factor = factorOf(row.productId, row.salesOrderLineId);
        return {
          id: row.id, salesOrderLineId: row.salesOrderLineId, sku: l?.line.sku || null, name: l?.line.name || null, status: row.status,
          lotNumber: row.lot?.lotNumber || null, locationName: row.location?.name || null,
          requested: round(n(row.requestedQuantity) / factor), picked: round(n(row.pickedQuantity) / factor), packed: round(n(row.packedQuantity) / factor), ...readingOf(row.salesOrderLineId),
        };
      }),
    }));
    const dispatchByChallan = new Map<string, any[]>();
    for (const row of state.dispatchLines) dispatchByChallan.set(row.challanId, [...(dispatchByChallan.get(row.challanId) || []), row]);
    const proofByChallan = new Map(proofs.map((row) => [row.challanId, row]));
    const challans = state.challans.slice().reverse().map((challan) => {
      const rows = dispatchByChallan.get(challan.id) || [];
      const proof = proofByChallan.get(challan.id) || null;
      const legacyProof: any = challan.proof && typeof challan.proof === 'object' ? challan.proof : null;
      return {
        id: challan.id, challanNumber: challan.challanNumber, status: challan.status, createdAt: iso(challan.createdAt), packedAt: iso(challan.packedAt),
        dispatchedAt: iso(challan.dispatchedAt), deliveredAt: iso(challan.deliveredAt), transportMode: challan.transportMode, vehicleNumber: challan.vehicleNumber,
        driverName: challan.driverName, transporterName: challan.transporterName, contactPhone: challan.contactPhone, siteAddress: challan.siteAddress, remarks: challan.remarks,
        pdfUrl: `/api/pdf/dispatch/${challan.id}`,
        lines: rows.map((row) => {
          const l = row.salesOrderLineId ? lineById.get(row.salesOrderLineId) : null;
          const factor = factorOf(row.productId, row.salesOrderLineId);
          const lot = row.lotId ? lotNumbers.get(row.lotId) || null : null;
          return {
            id: row.id, salesOrderLineId: row.salesOrderLineId, sku: row.sku, name: row.name, status: row.status, lotNumber: lot,
            packed: round(n(row.packedQuantity) / factor), sent: round(n(row.dispatchedQuantity) / factor), delivered: round(n(row.deliveredQuantity) / factor), returned: round(n(row.returnedQuantity) / factor),
            ...(l ? lineReading(l) : readingOf(row.salesOrderLineId)),
          };
        }),
        proof: proof || legacyProof
          ? {
            receivedByName: proof?.receivedByName || legacyProof?.receivedByName || null, receivedByPhone: proof?.receivedByPhone || legacyProof?.receivedByPhone || null,
            proofType: proof?.proofType || legacyProof?.proofType || null, proofUrl: proof?.proofUrl || legacyProof?.proofUrl || null,
            capturedAt: iso(proof?.capturedAt || legacyProof?.capturedAt), notes: legacyProof?.notes || null,
          }
          : null,
      };
    });
    const linesByReturn = new Map<string, any[]>();
    for (const row of returnLines) linesByReturn.set(row.returnOrderId, [...(linesByReturn.get(row.returnOrderId) || []), row]);
    const creditByReturn = new Map(creditNotes.map((row) => [row.returnOrderId, row]));
    const returns = returnOrders.map((ro) => ({
      id: ro.id, returnNumber: ro.returnNumber, status: ro.status, reason: ro.reason, refundMode: ro.refundMode, refundAmount: n(ro.refundAmount),
      createdAt: iso(ro.createdAt), receivedAt: iso(ro.receivedAt),
      creditNote: creditByReturn.get(ro.id) ? { id: creditByReturn.get(ro.id).id, creditNoteNumber: creditByReturn.get(ro.id).creditNoteNumber, amount: n(creditByReturn.get(ro.id).amount) } : null,
      lines: (linesByReturn.get(ro.id) || []).map((row) => {
        const factor = factorOf(row.productId, row.salesOrderLineId);
        return { id: row.id, sku: row.sku, name: row.name, quantity: round(n(row.quantity) / factor), disposition: row.disposition, status: row.status, ...readingOf(row.salesOrderLineId) };
      }),
    }));
    return { picks, challans, returns };
  }

  // --------------------------------------------------------------- supply

  /** Purchase needs of this order -> purchase orders -> goods receipts, and where each receipt went. */
  private async supplyTab(state: OrderState, productById: Map<string, any>) {
    const order = state.order;
    const demands: any[] = await this.db.purchaseDemand.findMany({ where: { sourceOrderId: order.id }, orderBy: { createdAt: 'asc' } });
    if (!demands.length) return { demands: [] };
    const demandIds = demands.map((row) => row.id) as string[];
    const poLines: any[] = await this.db.purchaseOrderLine.findMany({ where: { purchaseDemandId: { in: demandIds } }, orderBy: { createdAt: 'asc' } });
    const poIds = Array.from(new Set(poLines.map((row) => row.purchaseOrderId))) as string[];
    const poLineIds = poLines.map((row) => row.id) as string[];
    const [pos, grnLines, allPoLines]: any[] = await Promise.all([
      poIds.length ? this.db.purchaseOrder.findMany({ where: { id: { in: poIds } }, select: { id: true, poNumber: true, vendorName: true, status: true, expectedDate: true } }) : [],
      poLineIds.length ? this.db.goodsReceiptLine.findMany({ where: { purchaseOrderLineId: { in: poLineIds } }, include: { goodsReceiptNote: { select: { id: true, grnNumber: true, receivedDate: true, status: true } }, lot: { select: { id: true, lotNumber: true } } }, orderBy: { createdAt: 'asc' } }) : [],
      // Every line of those POs: a PO often carries other orders' goods, and its status covers all of them.
      poIds.length ? this.db.purchaseOrderLine.findMany({ where: { purchaseOrderId: { in: poIds } }, select: { id: true, purchaseOrderId: true, orderedQuantity: true, receivedQuantity: true, cancelledQuantity: true } }) : [],
    ]);
    const stillToCome = (line: any) => n(line.receivedQuantity) + n(line.cancelledQuantity) < n(line.orderedQuantity);
    const lotIds = Array.from(new Set((grnLines as any[]).map((row) => row.lotId).filter(Boolean))) as string[];
    // Where each receipt went: the reservations written on its lot, by order.
    const reserved: any[] = lotIds.length
      ? await this.db.inventoryLotLedgerEntry.findMany({ where: { lotId: { in: lotIds }, type: 'reserve' }, select: { lotId: true, quantity: true, sourceDocumentNo: true, referenceId: true } })
      : [];
    const poById = new Map((pos as any[]).map((row) => [row.id, row]));
    const grnByPoLine = new Map<string, any[]>();
    for (const row of grnLines) grnByPoLine.set(row.purchaseOrderLineId, [...(grnByPoLine.get(row.purchaseOrderLineId) || []), row]);
    const poLinesByDemand = new Map<string, any[]>();
    for (const row of poLines) poLinesByDemand.set(row.purchaseDemandId, [...(poLinesByDemand.get(row.purchaseDemandId) || []), row]);
    const reservationLine = new Map<string, string>();
    const reservations: any[] = demands.map((row) => row.sourceReservationId).filter(Boolean).length
      ? await this.db.reservation.findMany({ where: { id: { in: demands.map((row) => row.sourceReservationId).filter(Boolean) } }, select: { id: true, salesOrderLineId: true } })
      : [];
    for (const row of reservations) if (row.salesOrderLineId) reservationLine.set(row.id, row.salesOrderLineId);

    return {
      demands: demands.map((demand) => {
        const product = demand.productId ? productById.get(demand.productId) : null;
        const factor = product ? stockFactor(product) : 1;
        const sell = (base: number) => round(n(base) / factor);
        const reading = { unit: demand.unit, unitLabel: unitLabel(product?.unit || demand.unit), piecesPerUnit: factor, ...tileBoxReading(product) };
        return {
          id: demand.id, sku: demand.sku, name: demand.name, status: demand.status, createdAt: iso(demand.createdAt), expectedDate: iso(demand.expectedDate),
          quantity: sell(demand.quantity), ordered: sell(demand.orderedQuantity), received: sell(demand.receivedQuantity), ...reading,
          salesOrderLineId: reservationLine.get(demand.sourceReservationId) || (demand.metadata as any)?.salesOrderLineId || null,
          purchaseOrders: (poLinesByDemand.get(demand.id) || []).map((poLine) => {
            const po = poById.get(poLine.purchaseOrderId);
            return {
              id: poLine.id, purchaseOrderId: poLine.purchaseOrderId, poNumber: po?.poNumber || null, vendorName: po?.vendorName || null, poStatus: po?.status || null,
              expectedDate: iso(po?.expectedDate || demand.expectedDate), lineStatus: poLine.status,
              // Other lines on the same PO still waiting: why the PO can be "partial received" while this line is in.
              poOtherLinesOpen: (allPoLines as any[]).filter((row) => row.purchaseOrderId === poLine.purchaseOrderId && row.id !== poLine.id && stillToCome(row)).length,
              ordered: sell(poLine.orderedQuantity), received: sell(poLine.receivedQuantity), cancelled: sell(poLine.cancelledQuantity),
              receipts: (grnByPoLine.get(poLine.id) || []).map((grn) => {
                const byOrder = new Map<string, number>();
                for (const r of reserved.filter((row) => row.lotId === grn.lotId)) {
                  const key = r.sourceDocumentNo || 'another order';
                  byOrder.set(key, (byOrder.get(key) || 0) + n(r.quantity));
                }
                return {
                  id: grn.id, grnId: grn.goodsReceiptNoteId, grnNumber: grn.goodsReceiptNote?.grnNumber || null, receivedDate: iso(grn.goodsReceiptNote?.receivedDate),
                  received: sell(grn.receivedQuantity), accepted: sell(grn.acceptedQuantity), damaged: sell(grn.damagedQuantity),
                  lotNumber: grn.lot?.lotNumber || null, location: grn.location || null,
                  wentTo: Array.from(byOrder.entries()).map(([orderNumber, quantity]) => ({ orderNumber, quantity: sell(quantity), thisOrder: orderNumber === order.orderNumber })),
                };
              }),
            };
          }),
        };
      }),
    };
  }

  // ---------------------------------------------------------------- money

  private moneyTab(state: OrderState, payments: any[], legacyReceipts: any[], invoices: any[], creditNotes: any[]) {
    const order = state.order;
    const linked = new Set(payments.map((row) => row.legacyReceiptId).filter(Boolean));
    const receipts = [
      ...payments.map((row) => ({ id: row.id, receiptNumber: row.receiptNumber, source: 'receipt', backdated: (row.metadata as any)?.backdated ? { ...(row.metadata as any).backdated, enteredAt: iso(row.createdAt) } : null, paymentMode: row.paymentMode, amount: n(row.amount), unapplied: n(row.unappliedAmount), status: row.status, receivedAt: iso(row.receivedAt), reference: row.reference || null })),
      ...legacyReceipts.filter((row) => !linked.has(row.id)).map((row) => ({ id: row.id, receiptNumber: row.receiptNumber, source: 'order_time', paymentMode: row.paymentMode, amount: n(row.amount), unapplied: 0, status: row.status, receivedAt: iso(row.receivedAt), reference: row.reference || null })),
    ].sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)));
    const live = invoices.filter((row) => row.status !== 'void');
    return {
      orderTotal: n(order.totalAmount), chargesTotal: n(order.chargesTotal), advanceAmount: state.money ? state.money.advance : n(order.advanceAmount), received: state.money ? state.money.received : n(order.advanceAmount), credits: state.money?.credits ?? state.creditNoteTotal, extraPaid: state.money?.extraPaid ?? 0, moneyStatus: state.money?.status ?? null,
      invoicedTotal: round(live.reduce((sum, row) => sum + n(row.totalAmount), 0)), openOnInvoices: round(live.reduce((sum, row) => sum + n(row.openAmount), 0)),
      creditNoteTotal: state.creditNoteTotal, tracked: state.money?.tracked ?? true, due: state.due, paymentMode: order.paymentMode, paymentStatus: order.paymentStatus, paymentTerms: order.paymentTerms,
      receipts,
      invoices: invoices.map((row) => ({ id: row.id, invoiceNumber: row.invoiceNumber, status: row.status, issueDate: iso(row.issueDate), dueDate: iso(row.dueDate), totalAmount: n(row.totalAmount), openAmount: n(row.openAmount) })),
      creditNotes: creditNotes.map((row) => ({ id: row.id, creditNoteNumber: row.creditNoteNumber, status: row.status, amount: n(row.amount), unappliedAmount: n(row.unappliedAmount), issuedAt: iso(row.issuedAt), refundMode: row.refundMode })),
    };
  }

  // -------------------------------------------------------------- history

  /**
   * One timeline, newest first: audit events (order, pick lists, challans), the lot ledger
   * (reserve, release, sent, each with lot and location), and rows that carry their own date
   * (receipts, invoices, returns). A pick list or challan that has an audit event is not repeated.
   */
  private async timeline(state: OrderState, ctx: { pickLists: any[]; reservations: any[]; returnOrders: any[]; returnLines: any[]; payments: any[]; invoices: any[]; creditNotes: any[]; supply: any; productById: Map<string, any>; lineById: Map<string, LineState>; owner: any }): Promise<{ entries: TimelineEntry[]; failedDeliveries: any[] }> {
    const order = state.order;
    const pickIds = ctx.pickLists.map((row) => row.id) as string[];
    const challanIds = state.challans.map((row) => row.id) as string[];
    const reservationIds = ctx.reservations.map((row) => row.id) as string[];
    const [audits, ledger]: any[] = await Promise.all([
      this.db.auditEvent.findMany({
        where: {
          OR: [
            { entityType: 'SalesOrder', entityId: order.id },
            ...(pickIds.length ? [{ entityType: 'PickList', entityId: { in: pickIds } }] : []),
            ...(challanIds.length ? [{ entityType: 'DispatchChallan', entityId: { in: challanIds } }] : []),
            // The order's own documents, by id (indexed). A JSON path filter on metadata here
            // would scan the whole audit table on every order page open.
            ...documentAuditFilters([
              ['SalesInvoice', ctx.invoices], ['CustomerPayment', ctx.payments],
              ['ReturnOrder', ctx.returnOrders], ['CreditNote', ctx.creditNotes],
            ]),
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 400,
      }),
      this.db.inventoryLotLedgerEntry.findMany({
        where: {
          OR: [
            ...(reservationIds.length ? [{ referenceType: 'Reservation', referenceId: { in: reservationIds } }] : []),
            ...(challanIds.length ? [{ referenceType: 'DispatchChallan', referenceId: { in: challanIds }, type: { in: [SENT_TO_CUSTOMER, 'failed_delivery_return', 'part_delivery_return', 'part_delivery_damaged'] } }] : []),
          ],
        },
        include: { lot: { select: { lotNumber: true } }, location: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 400,
      }),
    ]);
    const userIds = Array.from(new Set([
      ...(audits as any[]).map((row) => row.actorUserId), ...(ledger as any[]).map((row) => row.createdBy),
      ...ctx.pickLists.map((row) => row.createdBy), ...ctx.payments.map((row) => row.createdBy), ...ctx.invoices.map((row) => row.createdBy),
    ].filter((id) => id && !['system', 'dispatch'].includes(String(id))))) as string[];
    const users: any[] = userIds.length ? await this.db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
    const userName = new Map(users.map((row) => [row.id, row.name]));
    const who = (id: unknown) => (!id ? null : ['system', 'dispatch'].includes(String(id)) ? 'System' : userName.get(String(id)) || null);
    const entries: TimelineEntry[] = [];

    const auditFor = new Set((audits as any[]).map((row) => `${row.entityType}:${row.entityId}:${row.action}`));
    for (const row of audits as any[]) {
      const meta: any = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
      const group: TimelineEntry['group'] = row.entityType === 'PickList' || row.entityType === 'DispatchChallan' ? 'dispatch' : String(row.action).startsWith('order.stock') ? 'stock' : String(row.action).startsWith('payment.') || row.action === 'order.charges_changed' ? 'money' : 'order';
      const quantity = meta.quantity != null && meta.quantity !== '' ? `${formatCount(n(meta.quantity))}${meta.unit ? ` ${meta.unit}` : ''}${meta.sku ? ` · ${meta.sku}` : ''}` : null;
      entries.push({
        id: `audit:${row.id}`, at: new Date(row.createdAt).toISOString(), group, title: AUDIT_TITLES[row.action] || prettyAction(row.action),
        summary: row.summary || prettyAction(row.action), who: who(row.actorUserId), quantityText: quantity, documentNo: meta.grnNumber || meta.challanNumber || meta.pickNumber || null,
      });
    }

    for (const row of ledger as any[]) {
      const product = ctx.productById.get(row.productId);
      const factor = product ? stockFactor(product) : 1;
      const sku = product?.sku || '';
      const lineLabel = unitLabel(product?.unit || 'PC');
      const sellingQty = round(n(row.quantity) / factor);
      const where = [row.lot?.lotNumber ? `lot ${row.lot.lotNumber}` : null, row.location?.name ? `at ${row.location.name}` : null].filter(Boolean).join(' ');
      const verb = LEDGER_TITLES[row.type] || prettyAction(row.type);
      entries.push({
        id: `ledger:${row.id}`, at: new Date(row.createdAt).toISOString(), group: 'stock', title: verb,
        summary: `${verb} ${formatCount(sellingQty)} ${lineLabel}${sku ? ` of ${sku}` : ''}${where ? ` · ${where}` : ''}${row.type === 'dispatch' && row.sourceDocumentNo ? ` on ${row.sourceDocumentNo}` : ''}`,
        who: who(row.createdBy), quantityText: `${formatCount(sellingQty)} ${lineLabel}${sku ? ` · ${sku}` : ''}`, documentNo: row.sourceDocumentNo || null,
      });
    }

    // Older orders have no creation audit row; newer ones do, so show the plain entry only when it is missing.
    if (!auditFor.has(`SalesOrder:${order.id}:sales_order.create`) && !auditFor.has(`SalesOrder:${order.id}:sales_order.direct_create`)) entries.push({ id: 'order:created', at: new Date(order.createdAt).toISOString(), group: 'order', title: 'Order created', summary: `${order.orderNumber} created${order.quoteId ? ' from its quote' : ''}`, who: ctx.owner?.name || null, quantityText: null, documentNo: order.orderNumber });
    if (order.status === 'cancelled' && !auditFor.has(`SalesOrder:${order.id}:sales_order.cancel`)) {
      const cancel = order.documents?.cancellation || {};
      entries.push({ id: 'order:cancelled', at: new Date(cancel.cancelledAt || order.updatedAt).toISOString(), group: 'order', title: 'Order cancelled', summary: `Cancelled ${order.orderNumber}${cancel.reason ? `: ${cancel.reason}` : ''}`, who: who(cancel.cancelledBy), quantityText: null, documentNo: order.orderNumber });
    }

    for (const pick of ctx.pickLists) {
      if (auditFor.has(`PickList:${pick.id}:pick_list.create`)) continue;
      const total = pick.lines.reduce((sum: number, row: any) => sum + n(row.requestedQuantity), 0);
      entries.push({ id: `pick:${pick.id}`, at: new Date(pick.createdAt).toISOString(), group: 'dispatch', title: 'Pick list created', summary: `Created ${pick.pickNumber}${pick.location?.name ? ` at ${pick.location.name}` : ''}`, who: who(pick.createdBy), quantityText: `${formatCount(total)} pc`, documentNo: pick.pickNumber });
    }
    for (const challan of state.challans) {
      if (auditFor.has(`DispatchChallan:${challan.id}:dispatch_challan.create`)) continue;
      entries.push({ id: `challan:${challan.id}`, at: new Date(challan.createdAt).toISOString(), group: 'dispatch', title: 'Challan created', summary: `Created ${challan.challanNumber}`, who: null, quantityText: null, documentNo: challan.challanNumber });
    }
    for (const demand of ctx.supply.demands || []) {
      for (const po of demand.purchaseOrders || []) {
        for (const receipt of po.receipts || []) {
          entries.push({
            id: `grn:${receipt.id}`, at: receipt.receivedDate || new Date().toISOString(), group: 'supply', title: 'Goods received',
            summary: `${receipt.grnNumber || 'Goods receipt'} received ${formatCount(receipt.accepted)} ${demand.unitLabel} of ${demand.sku} against ${po.poNumber || 'a purchase order'}${receipt.lotNumber ? ` · lot ${receipt.lotNumber}` : ''}`,
            who: null, quantityText: `${formatCount(receipt.accepted)} ${demand.unitLabel} · ${demand.sku}`, documentNo: receipt.grnNumber,
          });
        }
      }
    }
    for (const ro of ctx.returnOrders) {
      const lines = ctx.returnLines.filter((row) => row.returnOrderId === ro.id);
      const text = lines.map((row) => {
        const line = row.salesOrderLineId ? ctx.lineById.get(row.salesOrderLineId) : null;
        const factor = line?.factor || 1;
        return `${formatCount(round(n(row.quantity) / factor))} ${line?.unit || unitLabel(row.unit)} · ${row.sku}`;
      }).join(', ');
      entries.push({ id: `return:${ro.id}`, at: new Date(ro.receivedAt || ro.createdAt).toISOString(), group: 'dispatch', title: 'Goods returned', summary: `${ro.returnNumber}${ro.reason ? `: ${ro.reason}` : ''}`, who: who(ro.createdBy), quantityText: text || null, documentNo: ro.returnNumber });
    }
    for (const row of ctx.payments) {
      entries.push({ id: `payment:${row.id}`, at: new Date(row.receivedAt).toISOString(), group: 'money', title: row.status === 'void' ? 'Payment cancelled' : 'Money received', summary: `${row.receiptNumber}: ${money(n(row.amount))} by ${String(row.paymentMode || '').replaceAll('_', ' ')}`, who: who(row.createdBy), quantityText: money(n(row.amount)), documentNo: row.receiptNumber });
    }
    for (const row of ctx.invoices) {
      entries.push({ id: `invoice:${row.id}`, at: new Date(row.postedAt || row.issueDate).toISOString(), group: 'money', title: row.status === 'void' ? 'Invoice cancelled' : 'Invoice issued', summary: `${row.invoiceNumber}: ${money(n(row.totalAmount))}`, who: who(row.createdBy), quantityText: money(n(row.totalAmount)), documentNo: row.invoiceNumber });
    }
    for (const row of ctx.creditNotes) {
      entries.push({ id: `credit:${row.id}`, at: new Date(row.issuedAt).toISOString(), group: 'money', title: 'Credit note', summary: `${row.creditNoteNumber}: ${money(n(row.amount))}`, who: who(row.createdBy), quantityText: money(n(row.amount)), documentNo: row.creditNoteNumber });
    }
    entries.sort((a, b) => b.at.localeCompare(a.at));
    const challanById = new Map(state.challans.map((row) => [row.id, row]));
    const failedDeliveries = (audits as any[])
      .filter((row) => row.entityType === 'DispatchChallan' && row.action === 'dispatch_challan.failed_delivery')
      .map((row) => ({
        challanId: row.entityId, challanNumber: challanById.get(row.entityId)?.challanNumber || null, status: challanById.get(row.entityId)?.status || null,
        at: new Date(row.createdAt).toISOString(), reason: (row.metadata as any)?.reason || null, who: who(row.actorUserId),
      }));
    return { entries: entries.slice(0, 400), failedDeliveries };
  }
}

function sumList(rows: Array<{ unit: unknown; quantity: number }>): UnitQuantity[] {
  const list: UnitQuantity[] = [];
  for (const row of rows) {
    if (!(row.quantity > 0)) continue;
    const key = unitLabel(row.unit);
    const found = list.find((item) => item.unit === key);
    if (found) found.quantity = round(found.quantity + row.quantity);
    else list.push({ unit: key, quantity: round(row.quantity) });
  }
  return list;
}

function prettyAction(action: unknown): string {
  const text = String(action || '').replace(/[._]+/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : 'Update';
}
