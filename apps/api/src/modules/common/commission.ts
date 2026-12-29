import { BadRequestException } from '@nestjs/common';
import { ulid } from 'ulid';
import { basicPaise, familyOf, fromPaise, liveLine, toPaise } from './order-basics';

/**
 * Architect commission on an order (client requirement 29 Dec 2026). On tiles only, on their basic amount:
 * before GST, without freight or loading, less what came back. Set while the order is confirmed; every later
 * change of the order works it out again here, in the same save, and leaves a line in the adjustment log.
 */
export const DEFAULT_COMMISSION_PERCENT = 5;

export type CommissionChoice = { applicable: boolean; percent: number };

/** What the person confirming the order chose. An order of an architect cannot be saved without it. */
export function readCommissionChoice(input: { commissionApplicable?: boolean | null; commissionPercent?: number | null }, architectName: string): CommissionChoice {
  if (typeof input.commissionApplicable !== 'boolean') {
    throw new BadRequestException(`This order comes through architect ${architectName}. Choose whether architect commission applies, Yes or No.`);
  }
  if (!input.commissionApplicable) return { applicable: false, percent: 0 };
  return { applicable: true, percent: commissionPercent(input.commissionPercent ?? DEFAULT_COMMISSION_PERCENT) };
}

export function commissionPercent(value: unknown): number {
  const percent = Number(value);
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) throw new BadRequestException('Enter a commission % above 0 and up to 100');
  if (Math.abs(percent * 100 - Math.round(percent * 100)) > 1e-6) throw new BadRequestException('Enter the commission % with up to two decimals');
  return percent;
}

async function basicAmountsTx(tx: any, salesOrderId: string) {
  const order = await tx.salesOrder.findUnique({ where: { id: salesOrderId }, select: { status: true, lineItems: true } });
  let eligible = 0; let excluded = 0;
  if (order && order.status !== 'cancelled') {
    const lines = (order.lineItems as any[]).filter(liveLine);
    const returned: any[] = await tx.returnLine.findMany({ where: { salesOrderLineId: { in: lines.map((line) => line.id) }, status: 'received' }, select: { salesOrderLineId: true, taxableValue: true } });
    for (const line of lines) {
      const back = returned.filter((row) => row.salesOrderLineId === line.id).reduce((sum, row) => sum + toPaise(row.taxableValue), 0);
      const net = Math.max(0, basicPaise(line) - back);
      if (familyOf(line) === 'tiles') eligible += net; else excluded += net;
    }
  }
  return { eligible, excluded };
}

const snapshot = (row: any) => ({
  architectName: row.architectName, applicable: row.applicable, percent: Number(row.percent), eligibleAmount: Number(row.eligibleAmount), excludedAmount: Number(row.excludedAmount), commissionAmount: Number(row.commissionAmount),
});

const nameOfTx = async (tx: any, userId: string) => (await tx.user.findUnique({ where: { id: userId }, select: { name: true } }))?.name || 'System';

async function logTx(tx: any, row: any, before: any, args: { kind: string; reason: string; actorUserId: string }) {
  const after = snapshot(row);
  await tx.architectCommissionAdjustment.create({
    data: { id: ulid(), commissionId: row.id, kind: args.kind, reason: args.reason.slice(0, 500), before: before || {}, after, userId: args.actorUserId, userName: await nameOfTx(tx, args.actorUserId) },
  });
  await tx.auditEvent.create({
    data: { id: ulid(), actorUserId: args.actorUserId, action: `architect_commission.${args.kind}`, entityType: 'ArchitectCommission', entityId: row.id, summary: `Architect commission: ${args.reason}`.slice(0, 500), metadata: { salesOrderId: row.salesOrderId, before: before || null, after } },
  });
}

/** Sets or edits the commission of an order. */
export async function saveCommissionTx(tx: any, args: { salesOrderId: string; architect: { id: string; name: string }; choice: CommissionChoice; kind: 'set' | 'edited'; reason: string; actorUserId: string }) {
  const { eligible, excluded } = await basicAmountsTx(tx, args.salesOrderId);
  const old = await tx.architectCommission.findUnique({ where: { salesOrderId: args.salesOrderId } });
  const data = {
    architectId: args.architect.id, architectName: args.architect.name, applicable: args.choice.applicable, percent: args.choice.percent,
    eligibleAmount: fromPaise(eligible), excludedAmount: fromPaise(excluded),
    commissionAmount: args.choice.applicable ? fromPaise(Math.round((eligible * args.choice.percent) / 100)) : 0, updatedAt: new Date(),
  };
  const row = old
    ? await tx.architectCommission.update({ where: { id: old.id }, data })
    : await tx.architectCommission.create({ data: { id: ulid(), salesOrderId: args.salesOrderId, createdBy: args.actorUserId, ...data } });
  await logTx(tx, row, old ? snapshot(old) : null, args);
  return row;
}

/** The order changed, was cancelled, or goods came back: work the commission out again and say so in the log. */
export async function refreshCommissionTx(tx: any, args: { salesOrderId: string | null | undefined; kind: 'order_changed' | 'returned' | 'cancelled'; reason: string; actorUserId: string }) {
  if (!args.salesOrderId) return null;
  const old = await tx.architectCommission.findUnique({ where: { salesOrderId: args.salesOrderId } });
  if (!old) return null;
  const { eligible, excluded } = await basicAmountsTx(tx, args.salesOrderId);
  const commission = old.applicable ? Math.round((eligible * Number(old.percent)) / 100) : 0;
  if (eligible === toPaise(old.eligibleAmount) && excluded === toPaise(old.excludedAmount) && commission === toPaise(old.commissionAmount)) return old;
  const row = await tx.architectCommission.update({ where: { id: old.id }, data: { eligibleAmount: fromPaise(eligible), excludedAmount: fromPaise(excluded), commissionAmount: fromPaise(commission), updatedAt: new Date() } });
  await logTx(tx, row, snapshot(old), args);
  return row;
}
