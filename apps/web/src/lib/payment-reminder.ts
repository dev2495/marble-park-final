// Cash order money on screen: payment modes, ₹ amounts, and the WhatsApp messages staff send
// from their own phone. The system never sends a message itself: it opens wa.me with the text
// filled in, and the person presses send.

export const PAYMENT_MODES: Array<{ value: string; label: string; needsReference?: boolean; referenceLabel?: string }> = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI', needsReference: true, referenceLabel: 'UPI reference' },
  { value: 'card', label: 'Card' },
  { value: 'cheque', label: 'Cheque', needsReference: true, referenceLabel: 'Cheque number' },
  { value: 'neft', label: 'NEFT', needsReference: true, referenceLabel: 'UTR number' },
  { value: 'rtgs', label: 'RTGS', needsReference: true, referenceLabel: 'UTR number' },
  { value: 'bank_transfer', label: 'Bank transfer', needsReference: true, referenceLabel: 'Bank reference' },
  { value: 'other', label: 'Other' },
];

export function modeLabel(value: unknown) {
  return PAYMENT_MODES.find((mode) => mode.value === String(value || '').toLowerCase())?.label || String(value || '').replaceAll('_', ' ');
}

/** ₹1,23,456 (Indian grouping, no paise). */
export function rupees(value: unknown) {
  return `₹${Math.round(Number(value || 0)).toLocaleString('en-IN')}`;
}

/** "28 Nov 2026" in India time. */
export function dayLabel(value: unknown) {
  if (!value) return '';
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${value}T00:00:00+05:30` : (value as any));
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

/** "today", "yesterday", "3 days ago". */
export function daysAgo(value: unknown) {
  if (!value) return '';
  const then = new Date(value as any).getTime();
  if (!Number.isFinite(then)) return '';
  const days = Math.floor((Date.now() - then) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/** Today as yyyy-mm-dd in India time (for date inputs). */
export function indiaToday() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}

/** A key that makes a double click or a retry record once. */
export function requestKey(prefix: string) {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}:${random}`;
}

/** wa.me link: to the customer's number when we have one, else WhatsApp asks whom to send it to. */
export function whatsappHref(number: string | null | undefined, text: string) {
  const digits = String(number || '').replace(/\D/g, '');
  return `https://wa.me/${digits.length >= 12 ? digits : ''}?text=${encodeURIComponent(text)}`;
}

export type ReminderFacts = { customerName?: string | null; orderNumber: string; bill: number; received: number; credits?: number; balance: number; payBy?: string | null };

/** The polite reminder. Plain words, numbers in ₹, signed by the shop. */
export function reminderMessage(facts: ReminderFacts) {
  const name = String(facts.customerName || '').trim();
  const lines = [
    `Namaste${name ? ` ${name}` : ''},`,
    '',
    `This is a gentle reminder about your order ${facts.orderNumber} with Marble Park.`,
    '',
    `Order value: ${rupees(facts.bill)}`,
    ...(Number(facts.credits || 0) > 0 ? [`Returns / credit: ${rupees(facts.credits)}`] : []),
    `Received so far: ${rupees(facts.received)}`,
    `Balance due: ${rupees(facts.balance)}`,
    '',
    facts.payBy ? `Kindly pay the balance by ${dayLabel(facts.payBy)}.` : 'Kindly pay the balance at your earliest convenience.',
    'You can pay by cash, UPI, cheque or bank transfer. If you have already paid, please share the payment reference and ignore this message.',
    '',
    'Thank you,',
    'Marble Park',
  ];
  return lines.join('\n');
}

export type ReceiptFacts = { customerName?: string | null; orderNumber: string; receiptNumber: string; amount: number; mode?: string | null; reference?: string | null; receivedAt?: string | null; balance: number };

/** Thank-you message for a payment received, with what is still due. */
export function receiptMessage(facts: ReceiptFacts) {
  const name = String(facts.customerName || '').trim();
  return [
    `Namaste${name ? ` ${name}` : ''},`,
    '',
    `Thank you. We have received ${rupees(facts.amount)}${facts.mode ? ` by ${modeLabel(facts.mode)}` : ''}${facts.receivedAt ? ` on ${dayLabel(facts.receivedAt)}` : ''} for your order ${facts.orderNumber}.`,
    `Receipt no: ${facts.receiptNumber}${facts.reference ? ` (ref ${facts.reference})` : ''}`,
    facts.balance > 0 ? `Balance due: ${rupees(facts.balance)}` : 'Your order is now fully paid.',
    '',
    'Marble Park',
  ].join('\n');
}

export const STAGE_LABEL: Record<string, string> = {
  not_dispatched: 'Not dispatched',
  part_dispatched: 'Part dispatched',
  dispatched: 'Dispatched',
  delivered: 'Delivered',
};
