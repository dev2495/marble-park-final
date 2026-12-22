import { BadRequestException } from '@nestjs/common';

// One payment date rule for the order payment form and the customer account form (22 Dec 2026):
// today by default; an earlier day, even before the order, needs a reason and is marked backdated;
// a day in the future is refused.

export function dayText(value: string) {
  const text = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  // Round trip: "2026-02-30" would roll over to 2 March, so it is not a real day.
  const parsed = new Date(`${text}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text ? null : text;
}

/** The India-time day of a moment, as yyyy-mm-dd. */
export function indiaDay(value: Date | string) {
  return new Date(new Date(value).getTime() + 330 * 60000).toISOString().slice(0, 10);
}

export type PaymentDate = { receivedAt: string | null; backdated: { day: string; reason: string } | null };

/**
 * The forms send a day ("2026-12-01"). Today means now; an earlier day is taken at noon India time,
 * so the receipt sorts on the right day.
 */
export function paymentDate(value: string | null | undefined, reason: string | null | undefined, now = new Date()): PaymentDate {
  if (!value) return { receivedAt: null, backdated: null };
  const day = dayText(value);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(String(value).trim())) throw new BadRequestException('Enter the date the money was received.');
  const today = indiaDay(now);
  if (day > today) throw new BadRequestException('The payment date cannot be in the future.');
  if (day === today) return { receivedAt: now.toISOString(), backdated: null };
  const why = String(reason || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (why.length < 3) throw new BadRequestException('This payment is dated before today. Write why it is being entered late.');
  return { receivedAt: `${day}T12:00:00+05:30`, backdated: { day, reason: why } };
}
