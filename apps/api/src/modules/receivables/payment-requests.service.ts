import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { hasPermission } from '../auth/rbac';
import type { SessionUser } from '../auth/session-context';
import { withSerializableRetry } from '../common/serializable-retry';
import { readReason, saveReasonUse } from '../reasons/reasons';
import { loadOrderMoney } from './order-money';
import { creditMoneyTracked, refuseMoneyOnCancelledOrder, refuseMoneyOnCreditOrder } from './credit-tracking';
import { PAYMENT_MODES, UNPROVEN_MODES, indiaDay, paymentMode, paymentReference } from './payment-date';
import { ReceivablesService, asDate, assertSamePayment, type PaymentInput } from './receivables.service';
import { CONFIRM_RIGHT, cashTaskKey, cashWork } from './cash-work';

// Money entered by someone who may not confirm it. It waits here, apart from payments, so nothing that
// reads payments (money due, statements, reports, receipts, order status) can count it by mistake.
// When someone else confirms it is in hand, the receipt is made, once.

const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
const rupees = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const iso = (value: unknown) => (value ? new Date(value as any).toISOString() : null);
const DECIDED: Record<string, string> = { confirmed: 'was already confirmed', not_received: 'was marked as not received', withdrawn: 'was withdrawn by the person who entered it' };

type Taken = { payment: any | null; request: any | null; created: boolean };
/** Money a driver collected with a slip. `keepOnAccount`: staff agreed that what the order does not need stays on the customer's account. */
export type DoorMoney = { amount: number; paymentMode: string; reference?: string | null; keepOnAccount?: boolean | null };

@Injectable()
export class PaymentRequestsService {
  constructor(private prisma: PrismaService, private audit: AuditService, private receivables: ReceivablesService) {}

  /** What this person's entries do, so a form can say so before they press the button. The server decides again when it is saved. */
  async rules(user: Pick<SessionUser, 'role' | 'permissionOverrides'>, db: any = this.prisma) {
    const canConfirm = hasPermission(user, CONFIRM_RIGHT);
    const setting = !canConfirm && user.role === 'sales' ? await db.appSetting.findFirst({ orderBy: { updatedAt: 'desc' }, select: { confirmSalesNonCash: true } }) : null;
    return {
      // Whether payments are recorded on credit orders at all (Settings).
      creditOrders: await creditMoneyTracked(db),
      canRecord: hasPermission(user, 'payments.record'), canRecordOnAccount: hasPermission(user, 'payments.manage'), canConfirm,
      /** Modes that wait for the office when this person enters them. */
      waitingModes: canConfirm ? [] : setting?.confirmSalesNonCash ? PAYMENT_MODES : UNPROVEN_MODES,
    };
  }

  /** Whether money entered by this person waits. Read from their account inside the transaction, never from the caller. */
  async waitsTx(tx: any, mode: string, actorUserId: string): Promise<boolean> {
    const user = await tx.user.findUnique({ where: { id: actorUserId }, select: { role: true, permissionOverrides: true } });
    if (!user) return true;
    return (await this.rules(user as any, tx)).waitingModes.includes(mode);
  }

  /** The same key pressed again: what the first press made. A different payment under the same key is refused. */
  async repeatedTx(tx: any, input: PaymentInput): Promise<Taken | null> {
    const key = input.idempotencyKey;
    if (!key) return null;
    const request = await tx.paymentRequest.findUnique({ where: { idempotencyKey: key } });
    if (!request) {
      const saved = await tx.customerPayment.findUnique({ where: { idempotencyKey: key } });
      return saved ? { payment: assertSamePayment(saved, input), request: null, created: false } : null;
    }
    const same = request.customerId === input.customerId && (!input.salesOrderId || request.salesOrderId === input.salesOrderId)
      && request.paymentMode === input.paymentMode && paise(request.amount) === paise(input.amount) && String(request.reference || '') === String(input.reference || '').trim();
    if (!same) throw new BadRequestException(`This payment was already entered for ${rupees(Number(request.amount))}. Close the form and open it again to enter another payment.`);
    return { payment: request.paymentId ? await tx.customerPayment.findUnique({ where: { id: request.paymentId } }) : null, request, created: false };
  }

  /** The one door for money coming in: a receipt now, or a request that waits for someone who can confirm it. */
  async takeTx(tx: any, input: PaymentInput, actorUserId: string): Promise<Taken> {
    const repeated = await this.repeatedTx(tx, input);
    if (repeated) return repeated;
    // The one check for every way of entering money: an advance on an order asks for no payment right of its own.
    const actorRow = await tx.user.findUnique({ where: { id: actorUserId }, select: { role: true, permissionOverrides: true } });
    if (!actorRow || !hasPermission(actorRow, 'payments.record')) throw new ForbiddenException('You may not record payments. Leave the amount empty, or ask the owner for the right "Record a payment".');
    if (!(await this.waitsTx(tx, input.paymentMode, actorUserId))) {
      return { payment: await this.receivables.recordCustomerPaymentTx(tx, input, actorUserId), request: null, created: true };
    }
    return this.waitTx(tx, input, actorUserId);
  }

  /**
   * Money the driver brought back, saved with the delivery that closes the slip. It goes through takeTx like
   * all money. The one difference: dispatch staff, who may not record payments, may hand it in for a slip
   * they are closing right now, and then it always waits for the office, whatever the mode. One slip takes
   * money once: the slip is the key, so pressing twice cannot make two.
   */
  async takeAtDoorTx(tx: any, slip: { id: string; challanNumber: string; customerId: string; salesOrderId: string | null }, money: DoorMoney, actorUserId: string): Promise<{ receivedNow: number; waiting: number; receipts: string[] }> {
    const mode = paymentMode(money.paymentMode);
    const amount = paise(money.amount);
    if (!(amount > 0) || amount > 1e11) throw new BadRequestException(`${slip.challanNumber}: enter the money collected.`);
    const reference = paymentReference(mode, money.reference);
    const key = `door:${slip.id}`;
    const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { role: true, permissionOverrides: true } });
    const mayRecord = Boolean(actor) && hasPermission(actor, 'payments.record');
    if (!mayRecord) {
      const closedNow = actor && hasPermission(actor, 'dispatch.manage') && (actor.permissionOverrides as any)?.['payments.record'] !== false
        && await tx.auditEvent.findFirst({ where: { entityType: 'DispatchChallan', entityId: slip.id, action: 'dispatch_challan.delivered', actorUserId }, select: { id: true } });
      if (!closedNow) throw new ForbiddenException('You may not enter money. Leave the amount empty and hand the money to the office.');
    }
    const order = slip.salesOrderId ? await tx.salesOrder.findUnique({ where: { id: slip.salesOrderId }, select: { id: true, orderNumber: true, status: true } }) : null;
    const reading = order ? (await loadOrderMoney(tx, [order.id])).get(order.id) : undefined;
    const balance = paise(reading?.balance);
    const alreadyWaiting = order ? paise(await this.waitingOnOrderTx(tx, order.id)) : 0;
    const needed = Math.max(0, balance - alreadyWaiting);
    if (amount > needed && !money.keepOnAccount) {
      const short = reading && !reading.tracked ? `${order!.orderNumber} is a credit order, so no money is asked for on it` : !order || needed <= 0 ? `${order?.orderNumber || slip.challanNumber} needs no more money` : `${order.orderNumber} needs only ${rupees(needed / 100)} more`;
      throw new BadRequestException({ code: 'ABOVE_BALANCE', message: `${short}${alreadyWaiting ? ` (${rupees(alreadyWaiting / 100)} is already waiting for the office)` : ''}. Check the amount, or tick that ${needed > 0 ? `the other ${rupees((amount - needed) / 100)}` : 'it'} goes to the customer's account.` });
    }
    const base = { customerId: slip.customerId, paymentMode: mode, reference, notes: `Collected on delivery of ${slip.challanNumber}.`, autoAllocate: true, source: 'delivery', receivedAt: null };
    if (!mayRecord || (await this.waitsTx(tx, mode, actorUserId))) {
      // Whole on the order: whoever confirms it is asked again about what the order does not need. A credit
      // order takes no money, so there it is the customer's from the start.
      const { request } = await this.waitTx(tx, { ...base, amount: amount / 100, salesOrderId: reading && !reading.tracked ? null : order?.id || null, idempotencyKey: key }, actorUserId);
      return { receivedNow: 0, waiting: Number(request.amount), receipts: [] };
    }
    const receipts: any[] = [];
    const onOrder = Math.min(amount, needed);
    if (onOrder > 0) receipts.push((await this.takeTx(tx, { ...base, amount: onOrder / 100, salesOrderId: order!.id, idempotencyKey: key }, actorUserId)).payment);
    if (amount > onOrder) receipts.push((await this.takeTx(tx, { ...base, amount: (amount - onOrder) / 100, notes: `${base.notes} Kept on the customer's account.`, idempotencyKey: onOrder > 0 ? `${key}:account` : key }, actorUserId)).payment);
    for (const row of receipts) {
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'payment.post', entityType: 'CustomerPayment', entityId: row.id, summary: `Posted receipt ${row.receiptNumber} for money collected on delivery of ${slip.challanNumber}`, metadata: { customerId: row.customerId, salesOrderId: row.salesOrderId, amount: row.amount, paymentMode: row.paymentMode, challanId: slip.id, source: 'delivery' } } });
    }
    return { receivedNow: amount / 100, waiting: 0, receipts: receipts.map((row) => row.receiptNumber) };
  }

  /** What was handed in with a slip when it was closed, in paise. */
  async takenAtDoorTx(tx: any, slipId: string): Promise<number> {
    const [request, payments] = await Promise.all([
      tx.paymentRequest.findUnique({ where: { idempotencyKey: `door:${slipId}` }, select: { amount: true } }),
      tx.customerPayment.findMany({ where: { idempotencyKey: { in: [`door:${slipId}`, `door:${slipId}:account`] } }, select: { amount: true } }),
    ]);
    return request ? paise(request.amount) : payments.reduce((sum: number, row: any) => sum + paise(row.amount), 0);
  }

  /** Keeps the money apart until someone who can confirm it does. The caller has checked who may hand it in. */
  private async waitTx(tx: any, input: PaymentInput, actorUserId: string): Promise<Taken> {
    const amount = paise(input.amount) / 100;
    if (!(amount > 0)) throw new BadRequestException('Enter the amount received.');
    const invoice = input.salesInvoiceId ? await tx.salesInvoice.findUnique({ where: { id: input.salesInvoiceId }, select: { customerId: true, salesOrderId: true, status: true } }) : null;
    if (input.salesInvoiceId && (invoice?.customerId !== input.customerId || !['posted', 'partial'].includes(invoice.status))) throw new BadRequestException('The selected invoice is not open for this customer.');
    const salesOrderId = invoice?.salesOrderId || input.salesOrderId || null;
    await refuseMoneyOnCreditOrder(tx, salesOrderId);
    const [customer, order, actor] = await Promise.all([
      tx.customer.findUnique({ where: { id: input.customerId }, select: { name: true } }),
      salesOrderId ? tx.salesOrder.findUnique({ where: { id: salesOrderId }, select: { customerId: true, orderNumber: true, status: true } }) : null,
      tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } }),
    ]);
    if (!customer) throw new NotFoundException('Customer not found.');
    if (salesOrderId && order?.customerId !== input.customerId) throw new BadRequestException('The selected sales order does not belong to this customer.');
    if (order) refuseMoneyOnCancelledOrder(order, Boolean(invoice));
    const now = new Date();
    const request = await tx.paymentRequest.create({
      data: {
        id: ulid(), idempotencyKey: input.idempotencyKey || ulid(), customerId: input.customerId, salesOrderId, paymentMode: input.paymentMode, amount,
        reference: String(input.reference || '').trim() || null, notes: String(input.notes || ''),
        receivedAt: input.paymentMode === 'cash' ? null : new Date(input.receivedAt || now),
        requestedBy: actorUserId, requestedAt: now, updatedAt: now,
        metadata: { source: input.source || 'customer_accounts', customerName: customer.name, orderNumber: order?.orderNumber || null, requestedByName: actor?.name || null, salesInvoiceId: input.salesInvoiceId || null, moneyAccount: input.moneyAccount || null, autoAllocate: input.autoAllocate !== false, valueDate: asDate(input.valueDate)?.toISOString() || null, attachmentUrls: Array.isArray(input.attachmentUrls) ? input.attachmentUrls : [] },
      },
    });
    await this.auditTx(tx, request, actorUserId, 'payment.cash_waiting', `${rupees(amount)} ${this.word(request)} entered. It waits for the office to confirm`);
    await this.tellConfirmersTx(tx, request);
    return { payment: null, request, created: true };
  }

  /** A payment from the customer account form. The reply is the receipt, or `{ request }` when it waits. */
  async recordOnAccount(raw: PaymentInput, actorUserId: string) {
    const input = this.receivables.readAccountPayment(raw);
    const { payment, request, created } = await withSerializableRetry(() => this.prisma.$transaction((tx) => this.takeTx(tx, input, actorUserId), { isolationLevel: 'Serializable', timeout: 30000 }));
    if (!payment) return { id: null, request: { id: request.id, status: request.status, amount: Number(request.amount) } };
    if (created) await this.audit.record({ actorUserId, action: 'payment.post', entityType: 'CustomerPayment', entityId: payment.id, summary: `Posted receipt ${payment.receiptNumber}`, metadata: { customerId: payment.customerId, amount: payment.amount, paymentMode: payment.paymentMode } });
    return this.receivables.customerPayment(payment.id);
  }

  /** Money already waiting for an order, so the same money is not entered twice. */
  async waitingOnOrderTx(tx: any, salesOrderId: string): Promise<number> {
    const sum = await tx.paymentRequest.aggregate({ where: { salesOrderId, status: 'waiting' }, _sum: { amount: true } });
    return Number(sum._sum.amount || 0);
  }

  /**
   * The money is in hand: the receipt is made now. The order is read again, because it may have been
   * paid, reduced or cancelled since. What the order no longer needs goes to the customer's account,
   * and only after the person agreed to that (`keepOnAccount`).
   */
  async confirm(id: string, user: SessionUser, keepOnAccount = false) {
    const done = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const request = await this.waitingRowTx(tx, id);
      if (request.requestedBy === user.id) throw new BadRequestException('You entered this money yourself, so someone else has to confirm it.');
      const meta = (request.metadata as any) || {};
      const amount = paise(request.amount);
      const order = request.salesOrderId ? await tx.salesOrder.findUnique({ where: { id: request.salesOrderId }, select: { id: true, orderNumber: true, status: true, ownerId: true } }) : null;
      const reading = order ? (await loadOrderMoney(tx, [order.id])).get(order.id) : undefined;
      const needed = paise(reading?.balance); const tracked = reading?.tracked !== false;
      const onOrder = order ? Math.min(amount, needed) : 0;
      const onAccount = amount - onOrder;
      if (order && onAccount > 0 && !keepOnAccount) {
        throw new BadRequestException({ code: 'CASH_ABOVE_BALANCE', message: `${this.whyLess(order, needed, tracked)} If you have the money, confirm it and keep ${onOrder > 0 ? `the other ${rupees(onAccount / 100)}` : 'it'} on the customer's account.` });
      }
      const taken = await tx.user.findUnique({ where: { id: request.requestedBy }, select: { name: true } });
      const cash = request.paymentMode === 'cash';
      // Another mode keeps the day the money came; cash is dated now.
      const day = cash || !request.receivedAt ? null : indiaDay(request.receivedAt);
      const base = {
        customerId: request.customerId, paymentMode: request.paymentMode, reference: request.reference || '', moneyAccount: meta.moneyAccount || undefined,
        valueDate: meta.valueDate || null, attachmentUrls: meta.attachmentUrls || [],
        receivedAt: cash ? null : request.receivedAt, backdated: day && day < indiaDay(new Date()) ? { day } : null, source: meta.source,
        cashRequest: { requestId: request.id, takenBy: request.requestedBy, takenByName: taken?.name || null, takenAt: request.requestedAt.toISOString() },
      };
      const invoice = meta.salesInvoiceId && onAccount === 0 ? await tx.salesInvoice.findUnique({ where: { id: meta.salesInvoiceId }, select: { id: true, status: true } }) : null;
      const forOrder = onOrder > 0 ? await this.receivables.recordCustomerPaymentTx(tx, {
        ...base, amount: onOrder / 100, salesOrderId: order!.id, salesInvoiceId: invoice && ['posted', 'partial'].includes(invoice.status) ? invoice.id : null,
        notes: request.notes, autoAllocate: meta.autoAllocate !== false, idempotencyKey: request.idempotencyKey,
      }, user.id) : null;
      const forAccount = onAccount > 0 ? await this.receivables.recordCustomerPaymentTx(tx, {
        ...base, amount: onAccount / 100, notes: [request.notes, order ? `Kept on the customer's account. ${this.whyLess(order, needed, tracked)}` : ''].filter(Boolean).join(' '),
        autoAllocate: meta.autoAllocate !== false, idempotencyKey: forOrder ? `${request.idempotencyKey}:account` : request.idempotencyKey,
      }, user.id) : null;
      const now = new Date();
      const payment = forOrder || forAccount;
      const row = await tx.paymentRequest.update({
        where: { id }, data: { status: 'confirmed', paymentId: payment.id, decidedBy: user.id, decidedAt: now, updatedAt: now, metadata: { ...meta, ...(forOrder && forAccount ? { accountPaymentId: forAccount.id } : {}) } },
      });
      const receipts = [forOrder, forAccount].filter(Boolean).map((made: any) => made.receiptNumber).join(' and ');
      await this.auditTx(tx, row, user.id, 'payment.cash_confirmed', `${rupees(amount / 100)} ${this.word(row)} confirmed as received. Receipt ${receipts}`);
      await this.closeTaskTx(tx, id);
      // The order's salesperson is told with the receipt. Anyone else who took the money is told here.
      if (request.requestedBy !== order?.ownerId || !forOrder) {
        await tx.notification.create({ data: {
          id: ulid(), title: `${cash ? 'Cash' : 'Payment'} confirmed: ${rupees(amount / 100)}`, type: 'cash_confirmed', entityType: 'PaymentRequest', entityId: id, targetUserId: request.requestedBy,
          message: `The office has the ${this.word(row)} from ${meta.customerName || 'the customer'}${order ? ` for ${order.orderNumber}` : ''}. Receipt ${receipts}.`,
          href: order ? `/dashboard/orders/${order.id}?tab=money` : `/dashboard/customers/${request.customerId}`, metadata: { salesOrderId: request.salesOrderId, paymentId: payment.id },
        } });
      }
      return { row, payment, accountPayment: forOrder ? forAccount : null };
    }, { isolationLevel: 'Serializable', timeout: 30000 }));
    for (const made of [done.payment, done.accountPayment].filter(Boolean)) {
      await this.audit.record({ actorUserId: user.id, action: 'payment.post', entityType: 'CustomerPayment', entityId: made.id, summary: `Posted receipt ${made.receiptNumber}`, metadata: { customerId: made.customerId, salesOrderId: made.salesOrderId, amount: made.amount, paymentMode: made.paymentMode, cashRequestId: id } });
    }
    const brief = (row: any) => (row ? { id: row.id, receiptNumber: row.receiptNumber, amount: Number(row.amount), salesOrderId: row.salesOrderId } : null);
    return { request: (await this.views([done.row], user))[0], payment: brief(done.payment), accountPayment: brief(done.accountPayment) };
  }

  /** The office does not have the money. The person who entered it is told why. */
  async notReceived(id: string, reasonInput: string, user: SessionUser) {
    const row = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const request = await this.waitingRowTx(tx, id);
      if (request.requestedBy === user.id) throw new BadRequestException('You entered this money yourself. Withdraw it instead.');
      const reason = await readReason(tx, 'cash_not_received', reasonInput, { min: 3, missing: 'Choose why the money was not received.' });
      const now = new Date();
      const updated = await tx.paymentRequest.update({ where: { id }, data: { status: 'not_received', decidedBy: user.id, decidedAt: now, decisionReason: reason.text, updatedAt: now } });
      await saveReasonUse(tx, reason, { entityType: 'PaymentRequest', entityId: id, actorUserId: user.id, amount: Number(request.amount) });
      await this.auditTx(tx, updated, user.id, 'payment.cash_not_received', `${rupees(Number(request.amount))} ${this.word(request)} not received: ${reason.text}`);
      await this.closeTaskTx(tx, id);
      const meta = (request.metadata as any) || {};
      await tx.notification.create({ data: {
        id: ulid(), title: `Not received: ${rupees(Number(request.amount))}`, type: 'cash_not_received', entityType: 'PaymentRequest', entityId: id, targetUserId: request.requestedBy,
        message: `The office did not receive the ${this.word(request)} from ${meta.customerName || 'the customer'}${meta.orderNumber ? ` for ${meta.orderNumber}` : ''}. ${reason.text}.`,
        href: request.salesOrderId ? `/dashboard/orders/${request.salesOrderId}?tab=money` : `/dashboard/customers/${request.customerId}`, metadata: { salesOrderId: request.salesOrderId, reason: reason.text },
      } });
      return updated;
    }, { isolationLevel: 'Serializable', timeout: 20000 }));
    return (await this.views([row], user))[0];
  }

  async withdraw(id: string, user: SessionUser) {
    const row = await withSerializableRetry(() => this.prisma.$transaction(async (tx) => {
      const request = await this.waitingRowTx(tx, id);
      if (request.requestedBy !== user.id) throw new ForbiddenException('Only the person who entered this money can withdraw it.');
      const now = new Date();
      const updated = await tx.paymentRequest.update({ where: { id }, data: { status: 'withdrawn', decidedBy: user.id, decidedAt: now, updatedAt: now } });
      await this.auditTx(tx, updated, user.id, 'payment.cash_withdrawn', `${rupees(Number(request.amount))} ${this.word(request)} withdrawn before it was confirmed`);
      await this.closeTaskTx(tx, id);
      return updated;
    }, { isolationLevel: 'Serializable', timeout: 20000 }));
    return (await this.views([row], user))[0];
  }

  private canSeeAll(user: SessionUser) {
    return hasPermission(user, CONFIRM_RIGHT) || hasPermission(user, 'payments.manage');
  }

  /** Money waiting, oldest first: everything for the office and payments people, else what this person entered. */
  async waiting(args: { salesOrderId?: string | null; customerId?: string | null; take?: number | null }, user: SessionUser) {
    const where: any = { status: 'waiting', ...(args.salesOrderId ? { salesOrderId: args.salesOrderId } : {}), ...(args.customerId ? { customerId: args.customerId } : {}), ...(this.canSeeAll(user) ? {} : { requestedBy: user.id }) };
    const [rows, sum] = await Promise.all([
      this.prisma.paymentRequest.findMany({ where, orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }], take: Math.min(Math.max(Number(args.take || 200), 1), 500) }),
      this.prisma.paymentRequest.aggregate({ where, _sum: { amount: true }, _count: { _all: true } }),
    ]);
    return { rows: await this.views(rows, user), total: sum._count._all, totalAmount: Number(sum._sum.amount || 0), canConfirm: hasPermission(user, CONFIRM_RIGHT) };
  }

  /** How many this person can confirm, for the number beside the menu. */
  async waitingCount(user: SessionUser) {
    return hasPermission(user, CONFIRM_RIGHT) ? this.prisma.paymentRequest.count({ where: { status: 'waiting', requestedBy: { not: user.id } } }) : 0;
  }

  /** Waiting and refused money on some orders, for people who may already see those orders. */
  async onOrders(salesOrderIds: string[], user: SessionUser, statuses = ['waiting', 'not_received']) {
    const rows = salesOrderIds.length ? await this.prisma.paymentRequest.findMany({ where: { salesOrderId: { in: salesOrderIds }, status: { in: statuses } }, orderBy: { requestedAt: 'asc' } }) : [];
    return this.views(rows, user);
  }

  private async views(rows: any[], user: SessionUser) {
    const ids = (values: any[]) => Array.from(new Set(values.filter(Boolean))) as string[];
    const orderIds = ids(rows.map((row) => row.salesOrderId));
    const [customers, orders, people, money] = await Promise.all([
      this.prisma.customer.findMany({ where: { id: { in: ids(rows.map((row) => row.customerId)) } }, select: { id: true, name: true, mobile: true, city: true } }),
      this.prisma.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, orderNumber: true, status: true } }),
      this.prisma.user.findMany({ where: { id: { in: ids(rows.flatMap((row) => [row.requestedBy, row.decidedBy])) } }, select: { id: true, name: true } }),
      loadOrderMoney(this.prisma, orderIds),
    ]);
    const by = (list: any[]) => new Map(list.map((row) => [row.id, row]));
    const [customerBy, orderBy, personBy] = [by(customers), by(orders), by(people)];
    const confirms = hasPermission(user, CONFIRM_RIGHT);
    return rows.map((row) => {
      const order = orderBy.get(row.salesOrderId) || null;
      const balance = order ? money.get(order.id)?.balance || 0 : null;
      const waiting = row.status === 'waiting';
      return {
        id: row.id, status: row.status, amount: Number(row.amount), paymentMode: row.paymentMode, reference: row.reference, notes: row.notes,
        receivedAt: iso(row.receivedAt), requestedAt: iso(row.requestedAt), requestedBy: personBy.get(row.requestedBy) || { id: row.requestedBy, name: null },
        decidedBy: personBy.get(row.decidedBy) || null, decidedAt: iso(row.decidedAt), reason: row.decisionReason,
        customer: customerBy.get(row.customerId) || null, order: order ? { id: order.id, orderNumber: order.orderNumber } : null, orderCancelled: order?.status === 'cancelled', orderOnCredit: Boolean(order) && money.get(order!.id)?.tracked === false, orderBalance: balance,
        // What the order no longer needs: confirming keeps this part on the customer's account.
        overOrder: waiting && balance !== null ? Math.max(0, paise(row.amount) - paise(balance)) / 100 : 0,
        canConfirm: waiting && confirms && row.requestedBy !== user.id, canWithdraw: waiting && row.requestedBy === user.id,
      };
    });
  }

  private async waitingRowTx(tx: any, id: string) {
    const request = await tx.paymentRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundException('This payment is not in the waiting list.');
    if (request.status !== 'waiting') throw new BadRequestException(`This payment ${DECIDED[request.status] || 'is no longer waiting'}. Refresh the list.`);
    return request;
  }

  private word(request: { paymentMode: string }) {
    return request.paymentMode === 'cash' ? 'cash' : request.paymentMode === 'other' ? 'payment' : `${String(request.paymentMode).replaceAll('_', ' ').toUpperCase()} payment`;
  }

  private whyLess(order: { orderNumber: string; status: string }, needed: number, tracked = true) {
    if (!tracked) return `${order.orderNumber} is a credit order, so no payment is recorded on it.`;
    if (order.status === 'cancelled') return `${order.orderNumber} was cancelled after this money was entered.`;
    return needed > 0 ? `${order.orderNumber} now needs only ${rupees(needed / 100)}.` : `${order.orderNumber} is already paid in full.`;
  }

  /** On the order's history when there is an order, else on the customer's. */
  private auditTx(tx: any, request: any, actorUserId: string, action: string, summary: string) {
    return tx.auditEvent.create({ data: {
      id: ulid(), actorUserId, action, entityType: request.salesOrderId ? 'SalesOrder' : 'Customer', entityId: request.salesOrderId || request.customerId, summary: `${summary}.`,
      metadata: { cashRequestId: request.id, amount: Number(request.amount), paymentMode: request.paymentMode, customerId: request.customerId, salesOrderId: request.salesOrderId, requestedBy: request.requestedBy },
    } });
  }

  /** Told at once. The notifications worker then keeps the same task and reminds while it waits. */
  private async tellConfirmersTx(tx: any, request: any) {
    const users = await tx.user.findMany({ where: { active: true, id: { not: request.requestedBy } }, select: { id: true, role: true, permissionOverrides: true } });
    const { actionLabel, ...work } = cashWork(request);
    const now = new Date();
    const task = await tx.notification.create({ data: { id: ulid(), taskKey: cashTaskKey(request.id), type: 'work_cash', category: 'action', status: 'open', deliveredAt: now, reconciledAt: now, ...work, metadata: { actionLabel, rule: 'work_cash' } } });
    await tx.notificationRecipient.createMany({ data: users.filter((row: any) => hasPermission(row, CONFIRM_RIGHT)).map((row: any) => ({ notificationId: task.id, userId: row.id })), skipDuplicates: true });
  }

  private closeTaskTx(tx: any, requestId: string) {
    return tx.notification.updateMany({ where: { taskKey: cashTaskKey(requestId), status: 'open' }, data: { status: 'resolved', resolvedAt: new Date(), assignedUserId: null } });
  }
}

/** Money waiting for the office on some orders, by order, in rupees. */
export async function waitingByOrder(db: any, salesOrderIds: string[]): Promise<Map<string, number>> {
  if (!salesOrderIds.length) return new Map();
  const rows: any[] = await db.paymentRequest.groupBy({ by: ['salesOrderId'], where: { salesOrderId: { in: salesOrderIds }, status: 'waiting' }, _sum: { amount: true } });
  return new Map(rows.map((row) => [row.salesOrderId as string, Number(row._sum.amount || 0)]));
}
