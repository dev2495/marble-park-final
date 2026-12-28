import { BadRequestException } from '@nestjs/common';

// One rule for the date, mode and reference of a payment, used by the order payment form, the
// customer account form, the advance on a new order and corrections (23 Dec 2026).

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

export type PaymentDate = { receivedAt: string | null; backdated: { day: string } | null };

/**
 * The forms send a day ("2026-12-01"). Cash is always today: it counts from the moment it is in hand.
 * Other modes take the day the money came, up to today; an earlier day is taken at noon India time so
 * the receipt sorts on the right day, and the payment is marked backdated.
 */
export function paymentDate(value: string | null | undefined, mode: string, now = new Date()): PaymentDate {
  if (!value) return { receivedAt: null, backdated: null };
  const day = dayText(value);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(String(value).trim())) throw new BadRequestException('Enter the date the money was received.');
  const today = indiaDay(now);
  if (day > today) throw new BadRequestException('The payment date cannot be in the future.');
  if (day === today) return { receivedAt: now.toISOString(), backdated: null };
  if (mode === 'cash') throw new BadRequestException('Cash is always dated today. Leave the date out.');
  return { receivedAt: `${day}T12:00:00+05:30`, backdated: { day } };
}

export const PAYMENT_MODES = ['cash', 'upi', 'neft', 'rtgs', 'card', 'cheque', 'bank_transfer', 'other'];
/** Modes that leave nothing to check (no slip, no bank entry): only a person who can say "I have it" may count them. */
export const UNPROVEN_MODES = ['cash', 'other'];
const REFERENCE_MODES = ['upi', 'neft', 'rtgs', 'card', 'cheque', 'bank_transfer'];

export function paymentMode(value: unknown): string {
  const mode = String(value || '').trim().toLowerCase();
  if (!PAYMENT_MODES.includes(mode)) throw new BadRequestException('Choose how the customer paid.');
  return mode;
}

/** The cheque, card slip or UPI / UTR number, needed for every mode that has one, wherever a payment is entered. */
export function paymentReference(mode: string, value: unknown): string {
  const reference = String(value || '').trim().slice(0, 120);
  if (REFERENCE_MODES.includes(mode) && !reference) throw new BadRequestException(mode === 'cheque' ? 'Enter the cheque number.' : mode === 'card' ? 'Enter the card slip number.' : 'Enter the payment reference (UPI / UTR number).');
  return reference;
}
