// Payment terms as staff type them: "Net 30", "net30", "NET-45", "30 days", "30", "15 day credit".
// Anything without a number of days ("Cash on order", "Immediate", "50% advance") means due at once.

const MAX_DAYS = 365;

export function paymentDays(terms: string | null | undefined): number {
  const text = String(terms || '').trim().toLowerCase();
  if (!text) return 0;
  const match = text.match(/^(\d{1,3})$/) // a bare number
    || text.match(/\bnet\s*[-:]?\s*(\d{1,3})\b/) // Net 30, net30, NET-45
    || text.match(/\b(\d{1,3})\s*(?:day|days|d)\b/); // 30 days, 15 day credit, 30d
  if (!match) return 0;
  return Math.min(MAX_DAYS, Math.max(0, Number(match[1])));
}
