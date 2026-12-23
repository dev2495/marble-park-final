import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { PrismaService } from '../prisma/prisma.service';
import { nextDocumentNumber } from '../common/sequence';
import { withSerializableRetry } from '../common/serializable-retry';
import { readReason, saveReasonUse } from '../reasons/reasons';
import { PAYMENT_MODES, dayText, indiaDay, paymentReference } from '../receivables/payment-date';
import { clean, paise, rupees, vehicleKey } from './freight-rules';
import { AGES, ageOf, loadFreightDues, type FreightDue } from './freight-dues';

const has = (search: string) => ({ contains: search, mode: 'insensitive' as const });
const CONFLICT = 'Someone else is paying the same freight. Refresh the list and check what is still to pay.';
const ROWS_PER_GROUP = 50;
const dayWords = (day: string) => new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

export type PayFreightInput = {
  idempotencyKey: string; lines: Array<{ forType: string; forId: string; amount: number }>; paidOn: string; paymentMode: string; reference?: string | null; billNumber?: string | null; notes?: string | null;
};

/**
 * What we owe transporters, and what was paid. It keeps to itself: no customer money, no statement and no
 * cash order is read or written here, and it is not an account of the transporter.
 */
@Injectable()
export class FreightPaymentsService {
  constructor(private prisma: PrismaService) {}

  private view(row: FreightDue) {
    return { ...row, cost: row.cost / 100, paid: row.paid / 100, due: row.due / 100 };
  }

  /** Freight to pay, a group for each transporter, the biggest debt first. `payee` opens one group in full. */
  async dues(args: { search?: string; payee?: string } = {}) {
    const search = clean(args.search).toLowerCase();
    const key = vehicleKey(search);
    const all = await loadFreightDues(this.prisma);
    const rows = all.filter((row) => !search || [row.number, row.payeeName, row.vehicleNumber, row.lrNumber, row.supplierName].some((value) => String(value || '').toLowerCase().includes(search)) || (key.length >= 4 && vehicleKey(row.vehicleNumber).includes(key)));
    const sum = (list: FreightDue[]) => list.reduce((total, row) => total + row.due, 0) / 100;
    const groups = new Map<string, FreightDue[]>();
    for (const row of rows) groups.set(row.payeeKey, [...(groups.get(row.payeeKey) || []), row]);
    return {
      total: sum(rows), count: rows.length, everything: sum(all), ages: AGES.map((age) => ({ key: age.key, label: age.label, amount: sum(rows.filter((row) => ageOf(row.days).key === age.key)) })),
      groups: Array.from(groups, ([payeeKey, list]) => ({
        key: payeeKey, name: list[0].payeeName, transporterId: list[0].transporterId, phone: list[0].phone, total: sum(list), count: list.length, oldestDays: Math.max(...list.map((row) => row.days)),
        rows: list.slice(0, args.payee === payeeKey ? 1000 : ROWS_PER_GROUP).map((row) => this.view(row)), more: Math.max(0, list.length - (args.payee === payeeKey ? 1000 : ROWS_PER_GROUP)),
      })).sort((a, b) => b.total - a.total),
    };
  }

  /** Marks trips and incoming deliveries of one transporter as paid, in full or in part. The same key again returns the first payment. */
  async pay(input: PayFreightInput, actorUserId: string) {
    const idempotencyKey = clean(input.idempotencyKey);
    if (idempotencyKey.length < 8 || idempotencyKey.length > 120) throw new BadRequestException('Missing payment key. Close the form and try again.');
    const lines = (input.lines || []).map((line) => ({ forType: line.forType, forId: clean(line.forId), amount: paise(line.amount) }));
    if (!lines.length) throw new BadRequestException('Tick what you are paying.');
    if (lines.length > 200) throw new BadRequestException('Pay up to 200 trips at a time.');
    if (lines.some((line) => !['load', 'receipt'].includes(line.forType) || !line.forId)) throw new BadRequestException('One of the rows could not be read. Refresh the list.');
    if (new Set(lines.map((line) => `${line.forType}:${line.forId}`)).size !== lines.length) throw new BadRequestException('A trip is ticked twice. Refresh the list.');
    if (lines.some((line) => !(line.amount > 0))) throw new BadRequestException('Enter an amount above zero for each trip you ticked.');
    const mode = clean(input.paymentMode).toLowerCase();
    if (!PAYMENT_MODES.includes(mode)) throw new BadRequestException('Choose how it was paid.');
    const reference = paymentReference(mode, input.reference) || null;
    const day = dayText(input.paidOn);
    const today = indiaDay(new Date());
    if (!day) throw new BadRequestException('Enter the date it was paid.');
    if (day > today) throw new BadRequestException('The payment date cannot be in the future.');
    if (mode === 'cash' && day !== today) throw new BadRequestException('Cash is always dated today.');
    const paidOn = new Date(`${day}T12:00:00+05:30`);
    const total = lines.reduce((sum, line) => sum + line.amount, 0);

    const payment = await withSerializableRetry(() => this.prisma.$transaction(async (tx: any) => {
      const first = await tx.freightPayment.findUnique({ where: { idempotencyKey }, include: { lines: true } });
      if (first) {
        const same = paise(first.amount) === total && first.lines.length === lines.length && lines.every((line) => first.lines.some((row: any) => row.forId === line.forId && row.forType === line.forType && paise(row.amount) === line.amount));
        if (!same) throw new BadRequestException(`This payment was already saved as ${first.paymentNumber}. Close the form and open it again to enter another.`);
        return first;
      }
      const dues = await loadFreightDues(tx, { loads: lines.filter((line) => line.forType === 'load').map((line) => line.forId), receipts: lines.filter((line) => line.forType === 'receipt').map((line) => line.forId) });
      const dueOf = new Map(dues.map((row) => [`${row.forType}:${row.forId}`, row]));
      for (const line of lines) {
        const due = dueOf.get(`${line.forType}:${line.forId}`);
        if (!due) throw new BadRequestException('One of these has nothing left to pay. Someone may have just paid it. Refresh the list.');
        if (line.amount > due.due) throw new BadRequestException(`${due.number}: only ${rupees(due.due / 100)} is still to pay.`);
        // An advance may be given while the vehicle is being loaded, so the day the load was made is the first one.
        if (due.forType === 'load' && day < due.from) throw new BadRequestException(`${due.number} was made on ${dayWords(due.from)}, so its payment cannot be before that day.`);
        // Goods coming in are often paid for where they are loaded, days before they arrive.
        if (due.forType === 'receipt' && day < indiaDay(new Date(new Date(`${due.from}T12:00:00+05:30`).getTime() - 60 * 86400000))) throw new BadRequestException(`${due.number} came on ${dayWords(due.from)}. Its payment cannot be more than 60 days before that.`);
      }
      const payees = new Map(dues.map((row) => [row.payeeKey, row]));
      if (payees.size > 1) throw new BadRequestException(`One payment is for one transporter. These belong to ${Array.from(payees.values()).map((row) => row.payeeName).join(' and ')}.`);
      const payee = dues[0];
      const now = new Date();
      const paymentNumber = await nextDocumentNumber(tx, 'freight_payment', 'FP', now, {
        existingNumbers: async (prefix) => (await tx.freightPayment.findMany({ where: { paymentNumber: { startsWith: prefix } }, select: { paymentNumber: true } })).map((row: any) => row.paymentNumber),
      });
      const row = await tx.freightPayment.create({ data: {
        id: ulid(), paymentNumber, idempotencyKey, transporterId: payee.transporterId, paidTo: payee.payeeName, paidOn, paymentMode: mode, reference, billNumber: clean(input.billNumber).slice(0, 60) || null, amount: total / 100,
        notes: clean(input.notes).slice(0, 500), createdBy: actorUserId, updatedAt: now, lines: { create: lines.map((line) => ({ id: ulid(), forType: line.forType, forId: line.forId, amount: line.amount / 100 })) },
      }, include: { lines: true } });
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: 'freight_payment.post', entityType: 'FreightPayment', entityId: row.id, summary: `${paymentNumber}: ${rupees(total / 100)} paid to ${payee.payeeName} for ${lines.map((line) => dueOf.get(`${line.forType}:${line.forId}`)!.number).join(', ')}`.slice(0, 1000),
        metadata: { lines: lines.map((line) => ({ ...line, amount: line.amount / 100 })), paymentMode: mode, reference, billNumber: row.billNumber },
      } });
      for (const line of lines) {
        const due = dueOf.get(`${line.forType}:${line.forId}`)!;
        await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'freight.paid', entityType: line.forType === 'load' ? 'DispatchLoad' : 'GoodsReceiptNote', entityId: line.forId, summary: `${rupees(line.amount / 100)} of freight paid on ${paymentNumber}${line.amount < due.due ? `. ${rupees((due.due - line.amount) / 100)} is still to pay` : ''}`, metadata: { paymentId: row.id } } });
      }
      return row;
    }, { isolationLevel: 'Serializable', timeout: 30000 }), 4, CONFLICT);
    return (await this.views([payment]))[0];
  }

  /** A payment is never deleted. Cancelling keeps it, with who and why, and what it covered is to pay again. */
  async cancel(id: string, reasonInput: string, actorUserId: string) {
    const row = await withSerializableRetry(() => this.prisma.$transaction(async (tx: any) => {
      const payment = await tx.freightPayment.findUnique({ where: { id: clean(id) }, include: { lines: true } });
      if (!payment) throw new NotFoundException('Freight payment not found.');
      if (payment.status === 'cancelled') return payment;
      const reason = await readReason(tx, 'freight_cancel', reasonInput, { min: 3, missing: 'Choose why this payment is cancelled.' });
      const now = new Date();
      const updated = await tx.freightPayment.update({ where: { id: payment.id }, data: { status: 'cancelled', cancelReason: reason.text, cancelledBy: actorUserId, cancelledAt: now, updatedAt: now }, include: { lines: true } });
      await saveReasonUse(tx, reason, { entityType: 'FreightPayment', entityId: payment.id, actorUserId, amount: Number(payment.amount) });
      const summary = `Freight payment ${payment.paymentNumber} of ${rupees(payment.amount)} to ${payment.paidTo} cancelled: ${reason.text}`;
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'freight_payment.cancel', entityType: 'FreightPayment', entityId: payment.id, summary, metadata: { reason: reason.text } } });
      for (const line of payment.lines) await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'freight.payment_cancelled', entityType: line.forType === 'load' ? 'DispatchLoad' : 'GoodsReceiptNote', entityId: line.forId, summary: `${rupees(line.amount)} paid on ${payment.paymentNumber} is to pay again: ${reason.text}`, metadata: { paymentId: payment.id } } });
      return updated;
    }, { isolationLevel: 'Serializable', timeout: 20000 }), 3, CONFLICT);
    return (await this.views([row]))[0];
  }

  async payments(args: { search?: string; transporterId?: string; page?: number; pageSize?: number } = {}) {
    const search = clean(args.search).slice(0, 80);
    const pageSize = Math.max(5, Math.min(50, Math.trunc(Number(args.pageSize) || 20)));
    const page = Math.max(1, Math.trunc(Number(args.page) || 1));
    const and: any[] = [];
    if (args.transporterId) and.push({ transporterId: args.transporterId });
    if (search) {
      const [loads, receipts] = await Promise.all([
        this.prisma.dispatchLoad.findMany({ where: { loadNumber: has(search) }, select: { id: true }, take: 500 }),
        this.prisma.goodsReceiptNote.findMany({ where: { grnNumber: has(search) }, select: { id: true }, take: 500 }),
      ]);
      and.push({ OR: [{ paymentNumber: has(search) }, { paidTo: has(search) }, { billNumber: has(search) }, { reference: has(search) }, { lines: { some: { forId: { in: [...loads, ...receipts].map((row) => row.id) } } } }] });
    }
    const where = { AND: and };
    const [rows, total] = await Promise.all([
      this.prisma.freightPayment.findMany({ where, include: { lines: true }, orderBy: [{ paidOn: 'desc' }, { createdAt: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.freightPayment.count({ where }),
    ]);
    return { rows: await this.views(rows), total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
  }

  private async views(rows: any[]) {
    const ids = (type: string) => Array.from(new Set(rows.flatMap((row) => row.lines.filter((line: any) => line.forType === type).map((line: any) => line.forId)))) as string[];
    const [loads, receipts, users] = await Promise.all([
      this.prisma.dispatchLoad.findMany({ where: { id: { in: ids('load') } }, select: { id: true, loadNumber: true } }),
      this.prisma.goodsReceiptNote.findMany({ where: { id: { in: ids('receipt') } }, select: { id: true, grnNumber: true } }),
      this.prisma.user.findMany({ where: { id: { in: rows.flatMap((row) => [row.createdBy, row.cancelledBy]).filter(Boolean) } }, select: { id: true, name: true } }),
    ]);
    const numberOf = new Map([...loads.map((row) => [row.id, row.loadNumber] as const), ...receipts.map((row) => [row.id, row.grnNumber] as const)]);
    const nameOf = new Map(users.map((row) => [row.id, row.name]));
    return rows.map((row) => ({
      id: row.id, paymentNumber: row.paymentNumber, transporterId: row.transporterId, paidTo: row.paidTo, paidOn: row.paidOn, paymentMode: row.paymentMode, reference: row.reference, billNumber: row.billNumber, amount: Number(row.amount), notes: row.notes,
      status: row.status, cancelReason: row.cancelReason, cancelledAt: row.cancelledAt, cancelledBy: nameOf.get(row.cancelledBy) || null, createdBy: nameOf.get(row.createdBy) || null, createdAt: row.createdAt,
      lines: row.lines.map((line: any) => ({ forType: line.forType, forId: line.forId, number: numberOf.get(line.forId) || 'Record', amount: Number(line.amount) })),
    }));
  }
}
