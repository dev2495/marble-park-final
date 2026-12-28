import { BadRequestException } from '@nestjs/common';
import { ulid } from 'ulid';
import { reasonUse } from './reason-uses';

/**
 * How a reason travels: always as plain words, "Broken on arrival" or "Broken on arrival: two corners".
 * The server finds the part before the first colon in the Reasons master. Words that are not in the
 * master are kept as typed ("Other: ..."), so an older screen or import still works.
 */
export type Reason = { use: string; reasonCodeId: string | null; label: string; note: string; text: string };

const OTHER = 'other';
const tidy = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

/**
 * Reads and checks a reason. `min` is the shortest typed reason allowed; a reason picked from the
 * master is never too short. Throws the message staff should see.
 */
export async function readReason(db: any, use: string, raw: unknown, options: { min?: number; missing?: string } = {}): Promise<Reason> {
  const reason = await readOptionalReason(db, use, raw, options);
  if (!reason) throw new BadRequestException(options.missing || 'Choose a reason.');
  return reason;
}

/** The same, where a reason may be left out: null when it is empty. */
export async function readOptionalReason(db: any, use: string, raw: unknown, options: { min?: number; missing?: string } = {}): Promise<Reason | null> {
  if (!reasonUse(use)) throw new Error(`Unknown reason use: ${use}`);
  const text = tidy(raw).slice(0, 500);
  if (!text) return null;
  const at = text.indexOf(':');
  const head = tidy(at < 0 ? text : text.slice(0, at));
  const tail = at < 0 ? '' : tidy(text.slice(at + 1));
  const match = await db.reasonCode.findFirst({ where: { use, label: { equals: head, mode: 'insensitive' } } });
  if (match) {
    if (match.needsNote && tail.length < 3) throw new BadRequestException(`Add a short note for "${match.label}".`);
    return { use, reasonCodeId: match.id, label: match.label, note: tail, text: tail ? `${match.label}: ${tail}` : match.label };
  }
  const other = head.toLowerCase() === OTHER;
  const note = other ? tail : text;
  const min = Math.max(1, options.min ?? 1);
  if (other && note.length < 3) throw new BadRequestException('Write the reason.');
  if (note.length < min) throw new BadRequestException(options.missing || `Write a reason of at least ${min} characters.`);
  return { use, reasonCodeId: null, label: 'Other', note, text: note };
}

/** Keeps one use of a reason for the report. Call it in the same transaction as the change it explains. */
export async function saveReasonUse(tx: any, reason: Reason | null | undefined, about: { entityType: string; entityId: string; actorUserId: string; quantity?: number | null; unit?: string | null; amount?: number | null }) {
  if (!reason) return;
  const number = (value: unknown) => (value == null || !Number.isFinite(Number(value)) ? null : Number(value));
  await tx.reasonUse.create({
    data: {
      id: ulid(), use: reason.use, reasonCodeId: reason.reasonCodeId, label: reason.label, note: reason.note,
      entityType: about.entityType, entityId: about.entityId, actorUserId: about.actorUserId,
      quantity: number(about.quantity), unit: about.unit || null, amount: number(about.amount),
    },
  });
}
