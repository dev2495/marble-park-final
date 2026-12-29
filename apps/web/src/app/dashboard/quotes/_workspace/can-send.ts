/** Statuses of an open offer that is not marked sent yet. The server refuses Send on every closed or ordered quote. */
const SENDABLE = ['incomplete_pricing', 'draft', 'pending_approval', 'approved', 'customer_followup', 'expired'];

export function canSendQuote(quote: { status?: string; supersededByQuoteId?: string | null } | null | undefined) {
  return Boolean(quote && !quote.supersededByQuoteId && SENDABLE.includes(String(quote.status || '')));
}
