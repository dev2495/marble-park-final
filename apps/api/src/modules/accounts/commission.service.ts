import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { commissionPercent, saveCommissionTx } from '../common/commission';
import { indiaDayKey, parseDayKey, startOfIndiaDay } from '../common/india-time';
import { fromPaise, toPaise } from '../common/order-basics';
import { highestNumber, nextDocumentNumber } from '../common/sequence';
import { withSerializableRetry } from '../common/serializable-retry';
import { PrismaService } from '../prisma/prisma.service';
import { loadOrderMoney } from '../receivables/order-money';
import { PAYMENT_MODES, paymentReference } from '../receivables/payment-date';
import type { FileData } from './account-file';

const DAY_MS = 86400000;
const CONFLICT = 'Someone was changing the same commission at that moment. Nothing was saved. Please try again.';
const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const inr = (value: number) => `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ADJUSTED = 'adjusted';
export const MODE_WORDS: Record<string, string> = { cash: 'Cash', upi: 'UPI', neft: 'NEFT', rtgs: 'RTGS', card: 'Card', cheque: 'Cheque', bank_transfer: 'Bank transfer', other: 'Other', [ADJUSTED]: 'Set off' };
export const PAYOUT_WORDS: Record<string, string> = { pending: 'Pending', partial: 'Partially paid', paid: 'Paid', overpaid: 'Paid too much', none: 'Nothing to pay', not_applicable: 'No commission' };

export type LedgerFilters = { from?: string | null; to?: string | null; architectId?: string | null; ownerId?: string | null; payout?: string | null; search?: string | null };
export type PayInput = { architectId: string; lines: Array<{ commissionId: string; amount: number }>; paidOn: string; mode: string; reference?: string | null; note?: string | null; customerPaidConfirmed?: boolean | null; idempotencyKey: string };

export function payoutOf(row: { applicable: boolean; commissionAmount: unknown; paidAmount: unknown }) {
  const earned = toPaise(row.commissionAmount); const paid = toPaise(row.paidAmount);
  if (paid > earned) return 'overpaid';
  if (!row.applicable) return 'not_applicable';
  if (earned <= 0) return 'none';
  return paid >= earned ? 'paid' : paid > 0 ? 'partial' : 'pending';
}

/** Architect commission: what each order earned, what was paid out, and why it changed. For owner, admin and whoever has the right. */
@Injectable()
export class CommissionService {
  constructor(private readonly prisma: PrismaService) {}

  private get db() { return this.prisma as any; }

  async ledger(filters: LedgerFilters) {
    const from = parseDayKey(filters.from); const to = parseDayKey(filters.to);
    if ((filters.from && !from) || (filters.to && !to)) throw new BadRequestException('The date could not be read');
    if (from && to && from > to) throw new BadRequestException('The from date is after the to date');
    const orderWhere: any = { ...(from || to ? { createdAt: { ...(from ? { gte: startOfIndiaDay(from) } : {}), ...(to ? { lt: new Date(startOfIndiaDay(to).getTime() + DAY_MS) } : {}) } } : {}), ...(filters.ownerId ? { ownerId: filters.ownerId } : {}) };
    const commissions: any[] = await this.db.architectCommission.findMany({
      where: filters.architectId ? { architectId: filters.architectId } : {},
      include: { paymentLines: { where: { payment: { status: 'posted' } }, include: { payment: true }, orderBy: { payment: { paidOn: 'asc' } } }, _count: { select: { adjustments: true } } },
    });
    const orders: any[] = await this.db.salesOrder.findMany({
      where: { ...orderWhere, id: { in: commissions.map((row) => row.salesOrderId) } },
      select: { id: true, orderNumber: true, createdAt: true, status: true, ownerId: true, customer: { select: { name: true } }, owner: { select: { name: true } } },
    });
    const orderById = new Map(orders.map((row) => [row.id, row]));
    const words = clean(filters.search).toLowerCase().split(' ').filter(Boolean);
    const all = commissions.filter((row) => orderById.has(row.salesOrderId)).map((row) => {
      const order: any = orderById.get(row.salesOrderId);
      const last = row.paymentLines[row.paymentLines.length - 1]?.payment;
      return {
        id: row.id, salesOrderId: order.id, orderNumber: order.orderNumber, orderDate: order.createdAt, orderStatus: order.status, customerName: order.customer?.name || 'Customer', ownerId: order.ownerId, ownerName: order.owner?.name || '',
        architectId: row.architectId, architectName: row.architectName, applicable: row.applicable, percent: Number(row.percent),
        eligible: Number(row.eligibleAmount), excluded: Number(row.excludedAmount), earned: Number(row.commissionAmount), paid: Number(row.paidAmount),
        balance: fromPaise(toPaise(row.commissionAmount) - toPaise(row.paidAmount)), payout: payoutOf(row), changes: Math.max(0, row._count.adjustments - 1),
        lastPaidOn: last?.paidOn || null, paidHow: row.paymentLines.map((line: any) => [line.payment.paymentNumber, MODE_WORDS[line.payment.mode] || line.payment.mode, line.payment.reference].filter(Boolean).join(' ')).join('; '),
      };
    }).filter((row) => words.every((word) => [row.orderNumber, row.customerName, row.architectName, row.ownerName].join(' ').toLowerCase().includes(word)));
    const wanted = clean(filters.payout) || 'all';
    // "No commission" orders are there to look at, not part of the ledger's sums.
    const rows = all.filter((row) => (wanted === 'all' ? row.payout !== 'not_applicable' : wanted === 'open' ? ['pending', 'partial', 'overpaid'].includes(row.payout) : row.payout === wanted))
      .sort((a, b) => new Date(b.orderDate).getTime() - new Date(a.orderDate).getTime());
    const money = await loadOrderMoney(this.db, rows.map((row) => row.salesOrderId));
    const byArchitect = new Map<string, any>();
    const totals = { orders: 0, eligible: 0, earned: 0, paid: 0, balance: 0 };
    for (const row of rows) {
      const sums = byArchitect.get(row.architectId) || { architectId: row.architectId, architectName: row.architectName, orders: 0, eligible: 0, earned: 0, paid: 0, balance: 0 };
      for (const target of [sums, totals]) {
        target.orders += 1; target.eligible += row.applicable ? toPaise(row.eligible) : 0; target.earned += toPaise(row.earned); target.paid += toPaise(row.paid); target.balance += toPaise(row.balance);
      }
      byArchitect.set(row.architectId, sums);
    }
    const rupees = (row: any) => ({ ...row, eligible: fromPaise(row.eligible), earned: fromPaise(row.earned), paid: fromPaise(row.paid), balance: fromPaise(row.balance) });
    const people = new Map(all.map((row) => [row.ownerId, row.ownerName]));
    const architects = await this.db.architect.findMany({ where: { id: { in: Array.from(new Set((await this.db.architectCommission.findMany({ select: { architectId: true }, distinct: ['architectId'] })).map((row: any) => row.architectId))) } }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
    return {
      rows: rows.map((row) => {
        const due = money.get(row.salesOrderId);
        return { ...row, customerOwes: due?.tracked ? due.balance : null, customerPaid: Boolean(due?.tracked && due.balance <= 0), customerTracked: Boolean(due?.tracked), orderCancelled: row.orderStatus === 'cancelled' };
      }),
      summary: Array.from(byArchitect.values()).sort((a, b) => b.balance - a.balance || a.architectName.localeCompare(b.architectName)).map(rupees),
      totals: rupees(totals), architects, salespeople: Array.from(people, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /** Commission of one order with its log and payments. */
  async ofOrder(salesOrderId: string) {
    const order = await this.db.salesOrder.findUnique({ where: { id: salesOrderId }, select: { id: true, orderNumber: true, status: true, architectId: true, architectName: true, channel: true } });
    if (!order) throw new NotFoundException('Sales order not found');
    const row = await this.db.architectCommission.findUnique({ where: { salesOrderId }, include: { adjustments: { orderBy: { createdAt: 'desc' } }, paymentLines: { include: { payment: true }, orderBy: { payment: { createdAt: 'desc' } } } } });
    return {
      orderNumber: order.orderNumber, architectId: order.architectId, architectName: order.architectName, cancelled: order.status === 'cancelled',
      commission: row ? {
        id: row.id, applicable: row.applicable, percent: Number(row.percent), eligible: Number(row.eligibleAmount), excluded: Number(row.excludedAmount), earned: Number(row.commissionAmount), paid: Number(row.paidAmount),
        balance: fromPaise(toPaise(row.commissionAmount) - toPaise(row.paidAmount)), payout: payoutOf(row),
      } : null,
      log: (row?.adjustments || []).map((item: any) => ({ id: item.id, kind: item.kind, reason: item.reason, before: item.before, after: item.after, userName: item.userName, at: item.createdAt })),
      payments: (row?.paymentLines || []).map((line: any) => ({ id: line.id, paymentId: line.payment.id, paymentNumber: line.payment.paymentNumber, amount: Number(line.amount), paidOn: line.payment.paidOn, mode: MODE_WORDS[line.payment.mode] || line.payment.mode, reference: line.payment.reference, status: line.payment.status, cancelReason: line.payment.cancelReason })),
    };
  }

  /** Changing it after the order is confirmed: management only, with a reason, kept in the log. */
  async edit(input: { salesOrderId: string; architectId?: string | null; applicable: boolean; percent?: number | null; reason: string }, actorUserId: string) {
    const reason = clean(input.reason);
    if (reason.length < 3) throw new BadRequestException('Write why the commission is changed');
    const percent = input.applicable ? commissionPercent(input.percent) : 0;
    await withSerializableRetry(() => this.db.$transaction(async (tx: any) => {
      const order = await tx.salesOrder.findUnique({ where: { id: input.salesOrderId } });
      if (!order) throw new NotFoundException('Sales order not found');
      if (order.status === 'cancelled') throw new BadRequestException(`${order.orderNumber} is cancelled: there is no commission on it`);
      const old = await tx.architectCommission.findUnique({ where: { salesOrderId: order.id } });
      const architectId = clean(input.architectId) || order.architectId;
      if (!architectId) throw new BadRequestException('Choose the architect of this order');
      const architect = await tx.architect.findUnique({ where: { id: architectId } });
      if (!architect) throw new BadRequestException('Architect not found');
      if (old && old.architectId !== architect.id && toPaise(old.paidAmount) > 0) throw new BadRequestException(`${inr(Number(old.paidAmount))} was already paid to ${old.architectName} for this order. Cancel that payment before you change the architect.`);
      if (old && old.architectId === architect.id && old.applicable === input.applicable && Number(old.percent) === percent) throw new BadRequestException('Nothing was changed');
      if (order.architectId !== architect.id) await tx.salesOrder.update({ where: { id: order.id }, data: { architectId: architect.id, architectName: architect.name, updatedAt: new Date() } });
      await saveCommissionTx(tx, { salesOrderId: order.id, architect, choice: { applicable: input.applicable, percent }, kind: old ? 'edited' : 'set', reason, actorUserId });
    }, { isolationLevel: 'Serializable', timeout: 20000 }), 4, CONFLICT);
    return this.ofOrder(input.salesOrderId);
  }

  /**
   * Pays an architect for one or more orders. An order that was paid too much (it was reduced or cancelled
   * afterwards) can be set off in the same payment with a minus amount.
   */
  async pay(input: PayInput, actorUserId: string) {
    const idempotencyKey = clean(input.idempotencyKey);
    if (idempotencyKey.length < 8 || idempotencyKey.length > 120) throw new BadRequestException('Missing payment key. Close the form and try again.');
    const lines = (input.lines || []).map((line) => ({ commissionId: clean(line.commissionId), amount: toPaise(line.amount) })).filter((line) => line.amount !== 0);
    if (!lines.length) throw new BadRequestException('Enter an amount for at least one order');
    if (new Set(lines.map((line) => line.commissionId)).size !== lines.length) throw new BadRequestException('An order is there twice. Refresh the list.');
    const total = lines.reduce((sum, line) => sum + line.amount, 0);
    if (total < 0) throw new BadRequestException('More is set off than paid. Leave some of the paid-too-much amount for the next payment.');
    const mode = total === 0 ? ADJUSTED : clean(input.mode).toLowerCase();
    if (total > 0 && !PAYMENT_MODES.includes(mode)) throw new BadRequestException('Choose how it was paid');
    const reference = total === 0 ? clean(input.reference) : paymentReference(mode, input.reference || undefined) || '';
    const day = parseDayKey(input.paidOn);
    if (!day) throw new BadRequestException('Enter the date it was paid');
    if (day > indiaDayKey()) throw new BadRequestException('The payment date cannot be in the future');

    const payment: any = await withSerializableRetry(() => this.db.$transaction(async (tx: any) => {
      const first = await tx.architectCommissionPayment.findUnique({ where: { idempotencyKey } });
      if (first) return first;
      const rows: any[] = await tx.architectCommission.findMany({ where: { id: { in: lines.map((line) => line.commissionId) } } });
      const byId = new Map(rows.map((row) => [row.id, row]));
      const orders: any[] = await tx.salesOrder.findMany({ where: { id: { in: rows.map((row) => row.salesOrderId) } }, select: { id: true, orderNumber: true, createdAt: true } });
      const orderOf = new Map(orders.map((row) => [row.id, row]));
      const money = await loadOrderMoney(tx, orders.map((row) => row.id));
      const unsure: string[] = [];
      for (const line of lines) {
        const row: any = byId.get(line.commissionId);
        const order: any = row && orderOf.get(row.salesOrderId);
        if (!row || !order) throw new BadRequestException('One of these orders was not found. Refresh the list.');
        if (row.architectId !== input.architectId) throw new BadRequestException(`${order.orderNumber} belongs to another architect. One payment is for one architect.`);
        const balance = toPaise(row.commissionAmount) - toPaise(row.paidAmount);
        if (line.amount > 0 && line.amount > balance) throw new BadRequestException(`${order.orderNumber}: ${balance > 0 ? `only ${inr(fromPaise(balance))} is still to pay` : 'nothing is left to pay'}`);
        if (line.amount < 0 && line.amount < balance) throw new BadRequestException(`${order.orderNumber}: only ${inr(fromPaise(Math.max(0, -balance)))} was paid too much`);
        if (line.amount < 0) continue;
        if (day < indiaDayKey(new Date(order.createdAt))) throw new BadRequestException(`${order.orderNumber} was made after ${day}. Check the payment date.`);
        const due = money.get(order.id);
        if (due?.tracked && due.balance > 0) throw new BadRequestException(`${order.orderNumber}: the customer still owes ${inr(due.balance)}. Commission is paid after the customer has paid.`);
        if (!due?.tracked) unsure.push(order.orderNumber);
      }
      if (unsure.length && input.customerPaidConfirmed !== true) throw new BadRequestException(`${unsure.join(', ')} ${unsure.length === 1 ? 'is a credit order' : 'are credit orders'}: the app does not follow the customer's payment. Tick that the customer has paid.`);
      const architect = await tx.architect.findUnique({ where: { id: input.architectId } });
      const paymentNumber = await nextDocumentNumber(tx, 'architect_commission_payment', 'AC', new Date(), { existingNumbers: highestNumber(tx, 'ArchitectCommissionPayment', 'paymentNumber') });
      const row = await tx.architectCommissionPayment.create({ data: {
        id: ulid(), paymentNumber, idempotencyKey, architectId: input.architectId, architectName: architect?.name || rows[0].architectName, amount: fromPaise(total), paidOn: new Date(`${day}T12:00:00+05:30`), mode, reference, note: clean(input.note).slice(0, 500), createdBy: actorUserId,
        lines: { create: lines.map((line) => ({ id: ulid(), commissionId: line.commissionId, amount: fromPaise(line.amount) })) },
      } });
      for (const line of lines) await tx.architectCommission.update({ where: { id: line.commissionId }, data: { paidAmount: { increment: fromPaise(line.amount) }, updatedAt: new Date() } });
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: 'architect_commission.paid', entityType: 'ArchitectCommissionPayment', entityId: row.id,
        summary: `${paymentNumber}: ${inr(fromPaise(total))} commission paid to ${row.architectName} for ${lines.map((line) => orderOf.get((byId.get(line.commissionId) as any).salesOrderId)?.orderNumber).join(', ')}`.slice(0, 1000),
        metadata: { mode, reference, paidOn: day, creditOrdersConfirmed: unsure, lines: lines.map((line) => ({ commissionId: line.commissionId, amount: fromPaise(line.amount) })) },
      } });
      return row;
    }, { isolationLevel: 'Serializable', timeout: 20000 }), 4, CONFLICT);
    return { id: payment.id, paymentNumber: payment.paymentNumber, amount: Number(payment.amount), message: `${payment.paymentNumber}: ${inr(Number(payment.amount))} paid to ${payment.architectName}.` };
  }

  /** A payment is never deleted: cancelling keeps it, with who and why, and the orders are to pay again. */
  async cancelPayment(id: string, reasonInput: string, actorUserId: string) {
    const reason = clean(reasonInput);
    if (reason.length < 3) throw new BadRequestException('Write why this payment is cancelled');
    return withSerializableRetry(() => this.db.$transaction(async (tx: any) => {
      const payment = await tx.architectCommissionPayment.findUnique({ where: { id }, include: { lines: true } });
      if (!payment) throw new NotFoundException('Payment not found');
      if (payment.status === 'cancelled') throw new BadRequestException(`${payment.paymentNumber} is already cancelled`);
      await tx.architectCommissionPayment.update({ where: { id }, data: { status: 'cancelled', cancelReason: reason, cancelledBy: actorUserId, cancelledAt: new Date() } });
      for (const line of payment.lines) await tx.architectCommission.update({ where: { id: line.commissionId }, data: { paidAmount: { decrement: line.amount }, updatedAt: new Date() } });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'architect_commission.payment_cancelled', entityType: 'ArchitectCommissionPayment', entityId: id, summary: `${payment.paymentNumber} of ${inr(Number(payment.amount))} to ${payment.architectName} cancelled: ${reason}`, metadata: { reason } } });
      return { id, message: `${payment.paymentNumber} is cancelled. Its orders are to pay again.` };
    }, { isolationLevel: 'Serializable', timeout: 20000 }), 4, CONFLICT);
  }

  async payments(architectId?: string | null) {
    const rows: any[] = await this.db.architectCommissionPayment.findMany({ where: architectId ? { architectId } : {}, include: { lines: { include: { commission: { select: { salesOrderId: true } } } } }, orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }], take: 200 });
    const orders: any[] = await this.db.salesOrder.findMany({ where: { id: { in: rows.flatMap((row) => row.lines.map((line: any) => line.commission.salesOrderId)) } }, select: { id: true, orderNumber: true } });
    const numberOf = new Map(orders.map((row) => [row.id, row.orderNumber]));
    const users: any[] = await this.db.user.findMany({ where: { id: { in: rows.map((row) => row.createdBy) } }, select: { id: true, name: true } });
    const nameOf = new Map(users.map((row) => [row.id, row.name]));
    return rows.map((row) => ({
      id: row.id, paymentNumber: row.paymentNumber, architectId: row.architectId, architectName: row.architectName, amount: Number(row.amount), paidOn: row.paidOn, mode: MODE_WORDS[row.mode] || row.mode, reference: row.reference, note: row.note,
      status: row.status, cancelReason: row.cancelReason, by: nameOf.get(row.createdBy) || '', lines: row.lines.map((line: any) => ({ id: line.id, orderNumber: numberOf.get(line.commission.salesOrderId) || '', amount: Number(line.amount) })),
    }));
  }

  async file(filters: LedgerFilters): Promise<FileData> {
    const ledger = await this.ledger(filters);
    const log: any[] = await this.db.architectCommissionAdjustment.findMany({ where: { commissionId: { in: ledger.rows.map((row) => row.id) }, kind: { not: 'set' } }, orderBy: { createdAt: 'desc' }, take: 2000 });
    const rowById = new Map(ledger.rows.map((row) => [row.id, row]));
    const pick = (list: Array<{ id: string; name: string }>, id?: string | null) => (id ? list.find((row) => row.id === id)?.name || 'Chosen' : 'All');
    const period = filters.from || filters.to ? `${filters.from || 'the start'} to ${filters.to || indiaDayKey()}` : 'All dates';
    return {
      title: 'Architect commission ledger', fileName: `marble-park-architect-commission-${indiaDayKey()}`,
      notes: [['Order date', period], ['Architect', pick(ledger.architects, filters.architectId)], ['Salesperson', pick(ledger.salespeople, filters.ownerId)], ['Payout', PAYOUT_WORDS[String(filters.payout || '')] || (filters.payout === 'open' ? 'Still to pay' : 'All')], ['Amounts', 'Commission is on the basic amount of tiles, before GST, without freight and loading, less what came back.'], ['Made on', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })]],
      tables: [
        { title: 'Architects', columns: [{ key: 'architectName', label: 'Architect' }, { key: 'orders', label: 'Orders', kind: 'num' }, { key: 'eligible', label: 'Eligible basic sales', kind: 'inr' }, { key: 'earned', label: 'Commission earned', kind: 'inr' }, { key: 'paid', label: 'Paid', kind: 'inr' }, { key: 'balance', label: 'Balance to pay', kind: 'inr' }], rows: ledger.summary, totals: ledger.totals },
        {
          title: 'Orders', columns: [{ key: 'orderNumber', label: 'Order', width: 18 }, { key: 'orderDate', label: 'Date', kind: 'date' }, { key: 'customerName', label: 'Customer' }, { key: 'architectName', label: 'Architect' }, { key: 'ownerName', label: 'Salesperson', width: 18 }, { key: 'eligible', label: 'Eligible tiles basic', kind: 'inr' }, { key: 'excluded', label: 'Left out (CP, sanitary, other)', kind: 'inr' }, { key: 'percent', label: 'Comm. %', kind: 'pct' }, { key: 'earned', label: 'Commission', kind: 'inr' }, { key: 'paid', label: 'Paid', kind: 'inr' }, { key: 'state', label: 'Payout', width: 16 }, { key: 'lastPaidOn', label: 'Paid on', kind: 'date' }, { key: 'paidHow', label: 'Payment ref / mode', width: 26 }],
          rows: ledger.rows.map((row) => ({ ...row, state: PAYOUT_WORDS[row.payout] })), totals: { eligible: ledger.totals.eligible, earned: ledger.totals.earned, paid: ledger.totals.paid, excluded: fromPaise(ledger.rows.reduce((sum, row) => sum + toPaise(row.excluded), 0)) },
        },
        ...(log.length ? [{
          title: 'Changes', columns: [{ key: 'at', label: 'Date', kind: 'date' as const }, { key: 'orderNumber', label: 'Order', width: 18 }, { key: 'architectName', label: 'Architect' }, { key: 'was', label: 'Commission was', kind: 'inr' as const }, { key: 'now', label: 'Commission now', kind: 'inr' as const }, { key: 'reason', label: 'Why', width: 44 }, { key: 'userName', label: 'By', width: 18 }],
          rows: log.map((item) => ({ at: item.createdAt, orderNumber: rowById.get(item.commissionId)?.orderNumber, architectName: rowById.get(item.commissionId)?.architectName, was: item.before?.commissionAmount ?? 0, now: item.after?.commissionAmount ?? 0, reason: item.reason, userName: item.userName })),
        }] : []),
      ],
    };
  }
}
