import { BadRequestException } from '@nestjs/common';

/**
 * Counter sales without a name share one customer record and one closed lead, both with fixed ids.
 * Nothing else may use them: a quote, a credit order or a payment there would belong to nobody.
 */
export const WALK_IN_CUSTOMER_ID = 'walk-in-customer';
export const WALK_IN_LEAD_ID = 'walk-in-lead';
export const WALK_IN_REFUSAL = 'Walk-in is for counter sales without a name, and nothing else can use it. Choose the customer, or add them with a mobile number.';

// Spaces around an id do not hide it: some services trim what they are sent. A long text is not copied.
const isWalkInId = (value: unknown) => {
  if (typeof value !== 'string') return false;
  const text = value.trimStart();
  return text.startsWith('walk-in-') && [WALK_IN_CUSTOMER_ID, WALK_IN_LEAD_ID].includes(text.trimEnd());
};

/**
 * True when a change names the walk-in customer or its lead. Ids come as an argument, as a field of an
 * input, or in a list called "...ids"; only those are looked at. Rows, photos and files are never walked
 * through, so the cost does not grow with what is sent. (A test checks that no change takes an id deeper.)
 */
export function namesWalkIn(args: Record<string, unknown>): boolean {
  const named = (key: string, value: unknown) => isWalkInId(value) || (Array.isArray(value) && /ids$/i.test(key) && value.some(isWalkInId));
  return Object.entries(args || {}).some(([key, value]) => named(key, value)
    || (Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.entries(value as Record<string, unknown>).some(([field, inner]) => named(field, inner))));
}

/** For a service that trims the id it is sent, so the record is safe there without the guard too. */
export function refuseWalkIn(customerId: string | null | undefined) {
  if (isWalkInId(customerId)) throw new BadRequestException(WALK_IN_REFUSAL);
}

/** Credit of a walk-in would rest on an account nobody can use, so their return is paid out or not refunded at all. */
export function refuseCreditForWalkIn(customerId: string | null | undefined, refundMode: string | null | undefined) {
  if (isWalkInId(customerId) && refundMode !== 'refund') throw new BadRequestException('This is a walk-in sale, so there is no customer account to keep the money on. Choose "Cash refund paid now" or "No refund now".');
}

/** A bounced cheque needs someone to ask for the money. */
export function refuseChequeFromWalkIn(customerId: string | null | undefined, paymentMode: string) {
  if (paymentMode === 'cheque' && (!customerId || isWalkInId(customerId))) throw new BadRequestException('Take a cheque only from a customer whose mobile you have entered.');
}

/** Money of a walk-in sale has no account to rest on and no other order to go to: it can only be given back. */
export function refuseMoveForWalkIn(payment: { customerId: string; receiptNumber: string }) {
  if (isWalkInId(payment.customerId)) throw new BadRequestException(`${payment.receiptNumber} is from a walk-in sale, so there is no customer account to keep the money on. Refund it instead.`);
}

/**
 * A counter sale was paid in full and its goods are gone. A change that would make it owe money again is
 * refused: the sale is cancelled the same day, or the goods come back as a return. Freight, loading and the like are
 * closed for every counter sale; its payment only for a walk-in (refuseDueOnWalkIn).
 */
export function refuseDueOnCounterSale(order: { channel?: string | null; status?: string | null; orderNumber: string } | null | undefined, what: string) {
  if (order?.channel !== 'counter' || order.status === 'cancelled') return;
  throw new BadRequestException(`${order.orderNumber} is a counter sale, paid in full and handed over, so ${what}. Cancel the sale on the Counter sale page the same day, or record a return.`);
}

/** The same for its payment, for a walk-in only: a named customer can be asked for the money, as on any order. */
export function refuseDueOnWalkIn(payment: { customerId: string }, order: Parameters<typeof refuseDueOnCounterSale>[0], what: string) {
  if (isWalkInId(payment.customerId)) refuseDueOnCounterSale(order, what);
}
