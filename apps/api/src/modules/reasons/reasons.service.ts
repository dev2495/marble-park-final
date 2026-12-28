import { BadRequestException, Injectable } from '@nestjs/common';
import { ulid } from 'ulid';
import { PrismaService } from '../prisma/prisma.service';
import { REASON_GROUPS, REASON_USES, reasonUse } from './reason-uses';

export type SaveReasonInput = { id?: string; use?: string; code?: string; label: string; needsNote?: boolean; status?: string; sortOrder?: number; expectedUpdatedAt?: string };

@Injectable()
export class ReasonsService {
  constructor(private prisma: PrismaService) {}

  /** What a screen offers for one action: reasons in use, in their order. */
  async choices(use: string) {
    if (!reasonUse(use)) throw new BadRequestException('Unknown reason list.');
    const rows = await this.prisma.reasonCode.findMany({ where: { use, status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] });
    return rows.map((row) => ({ id: row.id, code: row.code, label: row.label, needsNote: row.needsNote }));
  }

  /** The Reasons screen: every list with its reasons and how often each was used. */
  async master() {
    const [rows, used] = await Promise.all([
      this.prisma.reasonCode.findMany({ orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }] }),
      this.prisma.reasonUse.groupBy({ by: ['use', 'reasonCodeId'], _count: { _all: true }, _max: { createdAt: true } }),
    ]);
    const usedBy = new Map(used.map((row) => [row.reasonCodeId || `other:${row.use}`, row]));
    return {
      groups: REASON_GROUPS,
      uses: REASON_USES.map(({ key, label, group, prefix }) => ({
        key, label, group, prefix,
        otherCount: usedBy.get(`other:${key}`)?._count._all || 0,
        reasons: rows.filter((row) => row.use === key).map((row) => ({
          id: row.id, code: row.code, label: row.label, needsNote: row.needsNote, status: row.status, sortOrder: row.sortOrder,
          updatedAt: row.updatedAt.toISOString(), used: usedBy.get(row.id)?._count._all || 0, lastUsedAt: usedBy.get(row.id)?._max.createdAt?.toISOString() || null,
        })),
      })),
    };
  }

  async save(input: SaveReasonInput, actorUserId: string) {
    const label = String(input.label || '').replace(/\s+/g, ' ').trim();
    if (label.length < 3 || label.length > 80) throw new BadRequestException('Write the reason in 3 to 80 characters.');
    if (label.includes(':')) throw new BadRequestException('A reason cannot contain a colon ( : ). Staff add their own note after it.');
    if (label.toLowerCase() === 'other') throw new BadRequestException('"Other" is always offered. You do not need to add it.');
    const status = input.status === 'inactive' ? 'inactive' : 'active';
    return this.prisma.$transaction(async (tx) => {
      const existing = input.id ? await tx.reasonCode.findUnique({ where: { id: input.id } }) : null;
      if (input.id && !existing) throw new BadRequestException('This reason no longer exists. Refresh the page.');
      if (existing && input.expectedUpdatedAt && existing.updatedAt.toISOString() !== new Date(input.expectedUpdatedAt).toISOString()) {
        throw new BadRequestException('Someone else changed this reason. Refresh the page and try again.');
      }
      const info = reasonUse(existing?.use || String(input.use || ''));
      if (!info) throw new BadRequestException('Choose where this reason is used.');
      const siblings = await tx.reasonCode.findMany({ where: { use: info.key } });
      if (siblings.some((row) => row.id !== existing?.id && row.label.toLowerCase() === label.toLowerCase())) throw new BadRequestException(`"${label}" is already in this list.`);
      const nextNumber = Math.max(0, ...siblings.map((row) => Number(row.code.match(/(\d+)$/)?.[1] || 0))) + 1;
      const code = String(input.code || existing?.code || `${info.prefix}${String(nextNumber).padStart(2, '0')}`).trim().toUpperCase();
      if (!/^[A-Z0-9-]{2,12}$/.test(code)) throw new BadRequestException('The code can use 2 to 12 letters, numbers and dashes.');
      const taken = await tx.reasonCode.findUnique({ where: { code } });
      if (taken && taken.id !== existing?.id) throw new BadRequestException(`The code ${code} is already used by "${taken.label}".`);
      const sortOrder = Number.isFinite(Number(input.sortOrder)) && input.sortOrder != null ? Math.trunc(Number(input.sortOrder)) : existing?.sortOrder ?? (Math.max(0, ...siblings.map((row) => row.sortOrder)) + 10);
      const data = { label, code, needsNote: input.needsNote ?? existing?.needsNote ?? false, status, sortOrder, updatedAt: new Date() };
      const row = existing
        ? await tx.reasonCode.update({ where: { id: existing.id }, data })
        : await tx.reasonCode.create({ data: { id: ulid(), use: info.key, createdBy: actorUserId, ...data } });
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: `master.reason.${existing ? 'update' : 'create'}`, entityType: 'ReasonCode', entityId: row.id,
        summary: `${existing ? 'Changed' : 'Added'} reason "${row.label}" for ${info.label}`, metadata: JSON.parse(JSON.stringify({ before: existing, after: row })),
      } });
      return { ...row, updatedAt: row.updatedAt.toISOString() };
    }, { isolationLevel: 'Serializable' });
  }
}
