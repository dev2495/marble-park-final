import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { hasPermission } from '../auth/rbac';
import { isPrivileged, type SessionUser } from '../auth/session-context';
import { WALK_IN_CUSTOMER_ID, refuseWalkIn } from '../common/counter-orders';
import { withSerializableRetry } from '../common/serializable-retry';
import { readReason, saveReasonUse } from '../reasons/reasons';
import { ADVANCE_SOURCE, customerLedger } from './customer-ledger';
import { loadHeldMoney } from './sent-due';
import { PaymentRequestsService } from './payment-requests.service';
import { ReceivablesService, refundEntries, type PaymentInput } from './receivables.service';

// Money a customer leaves with the shop before there is an order, and its use on an order later. It is an
// ordinary receipt without an order, so the ledger, the month, the cash book and "money due" already count it
// once. Using it only says which order it is for (ReceivablesService.placeOnOrderTx); no money moves.

const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
const rupees = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

@Injectable()
export class CustomerAdvancesService {
  constructor(private prisma: PrismaService, private audit: AuditService, private receivables: ReceivablesService, private requests: PaymentRequestsService) {}

  /**
   * What an order of this customer could use now: advances without an order, money left on a cancelled
   * order and what was paid above another order's bill. Money the office has not confirmed is only told.
   */
  async held(customerId: string, db: any = this.prisma) {
    if (customerId === WALK_IN_CUSTOMER_ID) return { available: 0, waiting: 0, receipts: [] as any[] };
    const [{ receipts }, waiting] = await Promise.all([
      this.receivables.spareReceipts(customerId, db),
      db.paymentRequest.aggregate({ where: { customerId, salesOrderId: null, status: 'waiting' }, _sum: { amount: true } }),
    ]);
    return { available: receipts.reduce((sum, row) => sum + paise(row.spare), 0) / 100, waiting: Number(waiting._sum.amount || 0), receipts };
  }

  /** Someone who sees only their own work may ask about, and take money from, the customers they work with. The same rule as the customer page. */
  async mine(customerId: string, user: SessionUser) {
    if (hasPermission(user, 'payments.manage') || isPrivileged(user) || ['office_staff', 'dispatch_ops'].includes(user.role)) return;
    const mine = { customerId, ownerId: user.id };
    const [order, quote, lead] = await Promise.all([
      this.prisma.salesOrder.findFirst({ where: mine, select: { id: true } }), this.prisma.quote.findFirst({ where: mine, select: { id: true } }), this.prisma.lead.findFirst({ where: mine, select: { id: true } }),
    ]);
    if (!order && !quote && !lead) throw new ForbiddenException('You have no quote, order or lead with this customer yet, so this is restricted.');
  }

  /** An advance without an order. Cash from someone who may not confirm it waits for the office, like all money. */
  async take(raw: PaymentInput, user: SessionUser) {
    refuseWalkIn(raw.customerId);
    await this.mine(raw.customerId, user);
    const key = String(raw.idempotencyKey || '').trim();
    if (key.length < 8) throw new BadRequestException('Missing payment key. Close the form and try again.');
    const input: PaymentInput = { ...this.receivables.readAccountPayment(raw), idempotencyKey: key, salesOrderId: null, salesInvoiceId: null, notes: String(raw.notes || '').trim(), autoAllocate: false, source: ADVANCE_SOURCE };
    const { payment, request, created } = await withSerializableRetry(() => this.prisma.$transaction((tx) => this.requests.takeTx(tx, input, user.id), { isolationLevel: 'Serializable', timeout: 30000 }));
    if (created && payment) await this.audit.record({ actorUserId: user.id, action: 'payment.advance_taken', entityType: 'CustomerPayment', entityId: payment.id, summary: `Advance ${rupees(Number(payment.amount))} received, receipt ${payment.receiptNumber}`, metadata: { customerId: payment.customerId, amount: payment.amount, paymentMode: payment.paymentMode } });
    const { available, waiting } = await this.held(raw.customerId);
    return {
      payment: payment ? { id: payment.id, receiptNumber: payment.receiptNumber, amount: Number(payment.amount), paymentMode: payment.paymentMode, reference: payment.reference, receivedAt: payment.receivedAt.toISOString() } : null,
      request: request && !payment ? { id: request.id, status: request.status, amount: Number(request.amount) } : null,
      available, waiting,
    };
  }

  /**
   * Counts `amount` of the customer's held money for an order, oldest first, money without an order before
   * money paid above another one. The caller has checked that the order needs it. If the money was used or
   * paid back meanwhile, nothing is saved.
   */
  async useTx(tx: any, input: { customerId: string; order: { id: string; orderNumber: string }; amount: number }, actorUserId: string) {
    const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { role: true, permissionOverrides: true } });
    if (!actor || !hasPermission(actor, 'payments.record')) throw new ForbiddenException('You may not use a customer\'s advance. Ask the owner for the right "Record a payment".');
    const wanted = paise(input.amount);
    const { receipts, available } = await this.held(input.customerId, tx);
    const usable = receipts.filter((row) => row.salesOrderId !== input.order.id);
    if (!(wanted > 0) || wanted > usable.reduce((sum, row) => sum + paise(row.spare), 0)) {
      throw new BadRequestException({ code: 'ADVANCE_CHANGED', message: available > 0 ? `This customer's advance is now ${rupees(available)}, so ${rupees(wanted / 100)} cannot be used. Check the amount and save again.` : 'This customer has no advance left to use. Take the advance off and save again.' });
    }
    const inOrder = [...usable.filter((row) => row.kind !== 'extra'), ...usable.filter((row) => row.kind === 'extra')];
    let left = wanted;
    const parts: Array<{ paymentId: string; receiptNumber: string; from: string; amount: number }> = [];
    for (const row of inOrder) {
      if (left <= 0) break;
      const take = Math.min(left, paise(row.spare));
      const payment = await tx.customerPayment.findUnique({ where: { id: row.paymentId } });
      const placed = await this.receivables.placeOnOrderTx(tx, payment, row.salesOrderId ? { id: row.salesOrderId, orderNumber: row.orderNumber! } : null, input.order, take / 100, { reason: `Advance used on ${input.order.orderNumber}`, advanceUse: true }, actorUserId);
      parts.push({ paymentId: placed.id, receiptNumber: placed.receiptNumber, from: row.receiptNumber, amount: take / 100 });
      left -= take;
    }
    return parts;
  }

  async usedAuditTx(tx: any, order: { id: string; orderNumber: string }, amount: number, parts: any[], actorUserId: string, key?: string) {
    await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'payment.advance_used', entityType: 'SalesOrder', entityId: order.id, summary: `Used ${rupees(amount)} of the customer's advance on ${order.orderNumber}`, metadata: { amount, parts, ...(key ? { idempotencyKey: key } : {}) } } });
  }

  /** Takes an advance off a live order again, when it was used on the wrong one. The money stays with the shop, for any order. */
  async putBack(paymentId: string, reason: string, actorUserId: string) {
    const done = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const payment = await tx.customerPayment.findUnique({ where: { id: paymentId } });
      const meta = (payment?.metadata as any) || {};
      if (payment && meta.putBack) return { payment, order: null }; // a double click: it is already back
      if (!payment || payment.status !== 'posted') throw new NotFoundException('This payment is no longer there. Refresh the order.');
      if (!payment.salesOrderId) return { payment, order: null }; // a double click: it is already back
      if (!canPutBack(payment)) throw new BadRequestException(meta.splitFrom || meta.movedToOrder ? `${payment.receiptNumber} is already on an invoice or was partly paid back, so it cannot be put back.` : `${payment.receiptNumber} was paid for this order. It is not an advance that was used on it.`);
      const order = await tx.salesOrder.findUnique({ where: { id: payment.salesOrderId }, select: { id: true, orderNumber: true } });
      const why = await readReason(tx, 'money_move', reason, { min: 3, missing: 'Choose why the advance is taken off this order.' });
      const now = new Date();
      const joined = await this.receivables.rejoinReceiptTx(tx, payment, { fromSalesOrderId: order!.id, fromOrderNumber: order!.orderNumber, at: now.toISOString(), by: actorUserId, reason: why.text }, actorUserId);
      const { movedToOrder: _was, ...rest } = meta;
      const updated = joined || await tx.customerPayment.update({ where: { id: paymentId }, data: { salesOrderId: null, updatedAt: now, metadata: { ...rest, movedToAccount: { fromSalesOrderId: order!.id, fromOrderNumber: order!.orderNumber, at: now.toISOString(), by: actorUserId, reason: why.text } } } });
      await saveReasonUse(tx, why, { entityType: 'CustomerPayment', entityId: paymentId, actorUserId, amount: Number(payment.amount) });
      await this.receivables.syncOrderPaymentStatusTx(tx, order!.id);
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'payment.advance_put_back', entityType: 'SalesOrder', entityId: order!.id, summary: `Took ${rupees(Number(payment.amount))} of advance off ${order!.orderNumber}: ${why.text}`, metadata: { paymentId, receiptNumber: payment.receiptNumber, amount: Number(payment.amount) } } });
      return { payment: updated, order };
    }, { isolationLevel: 'Serializable', timeout: 20000 }));
    return { id: done.payment.id, receiptNumber: done.payment.receiptNumber, amount: Number(done.payment.amount), ...(await this.held(done.payment.customerId)) };
  }

  async ledger(customerId: string, args: { from?: string | null; to?: string | null; skip?: number | null; take?: number | null }) {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Customer not found.');
    const [{ available, waiting, receipts }, allHeld] = await Promise.all([this.held(customerId), loadHeldMoney(this.prisma, [customerId])]);
    const ledger = await customerLedger(this.prisma, customer, args, new Map(receipts.filter((row) => row.kind === 'extra').map((row) => [row.paymentId, paise(row.spare)])));
    // Credit for returned goods is the customer's money too, but it comes off a bill; an order cannot use it as an advance.
    return { ...ledger, advance: { available, waiting }, returnCredit: Math.max(0, (allHeld.get(customerId) || 0) - paise(available)) / 100 };
  }
}

/** An advance that was used on this order and is still whole: not on an invoice, nothing of it paid back. */
export function canPutBack(payment: any): boolean {
  const meta = (payment.metadata as any) || {};
  const used = meta.splitFrom?.advanceUse || meta.movedToOrder?.advanceUse;
  return Boolean(used && payment.salesOrderId && payment.status === 'posted' && !refundEntries(payment).length && paise(payment.unappliedAmount) === paise(payment.amount));
}
