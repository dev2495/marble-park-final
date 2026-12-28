// One quote-value rule for owner reports and role dashboards.
// Value is the pre-GST taxable total the pricing library stored on each line;
// GST and the commercial total are kept beside it. Replaced revisions and
// cancelled quotes are never counted.

const num = (value: unknown) => Number(value || 0) || 0;
const round2 = (value: number) => Math.round(value * 100) / 100;

export type QuoteValue = { taxable: number; gst: number; total: number; mrpValue: number; maxDisc: number };

export function quoteValue(quote: { lines?: unknown; commercialTotal?: unknown }): QuoteValue {
  const lines: any[] = Array.isArray(quote?.lines) ? (quote.lines as any[]) : [];
  let taxable = 0; let gst = 0; let mrpValue = 0; let maxDisc = 0;
  for (const line of lines) {
    const value = num(line?.taxableValue);
    taxable += value; gst += num(line?.taxAmount);
    const mrp = num(line?.mrpValueInclusive);
    if (mrp > 0) { mrpValue += mrp; maxDisc = Math.max(maxDisc, 1 - value / mrp); }
  }
  return { taxable: round2(taxable), gst: round2(gst), total: round2(num(quote?.commercialTotal) || taxable + gst), mrpValue: round2(mrpValue), maxDisc };
}

export const CONFIRMED_QUOTE_STATUSES = ['confirmed', 'won', 'ordered', 'partially_ordered', 'closed'];

export function isQuoteConfirmed(quote: { status?: string | null; confirmedAt?: unknown }) {
  return CONFIRMED_QUOTE_STATUSES.includes(String(quote?.status || '')) || Boolean(quote?.confirmedAt);
}

export function isQuoteDraft(quote: { status?: string | null }) {
  return ['draft', 'incomplete_pricing'].includes(String(quote?.status || ''));
}

export function isQuoteSent(quote: { status?: string | null }) {
  return !isQuoteDraft(quote) && !['cancelled', 'superseded'].includes(String(quote?.status || ''));
}

/** A quote that still counts: not replaced by a later revision and not cancelled. */
export function isQuoteCounted(quote: { status?: string | null; supersededByQuoteId?: string | null }) {
  return !quote?.supersededByQuoteId && !['cancelled', 'superseded'].includes(String(quote?.status || ''));
}

/** Prisma filter for quotes that still count (same rule as isQuoteCounted). */
export const COUNTED_QUOTE_WHERE = { supersededByQuoteId: null, status: { notIn: ['cancelled', 'superseded'] } };

/**
 * The same quotes with only what a value needs. A quote's lines carry names, photos and price history,
 * so reading them all for one total made the home screen slower with every quote (Dec 2026).
 */
export async function countedQuoteValues(db: any, ownerId?: string): Promise<Array<{ ownerId: string; status: string; confirmedAt: Date | null; taxable: number }>> {
  const rows: any[] = await db.$queryRawUnsafe(`
    SELECT "ownerId", "status", "confirmedAt",
      CASE WHEN jsonb_typeof("lines") = 'array' THEN jsonb_path_query_array("lines", '$[*].taxableValue') ELSE '[]'::jsonb END AS "values"
    FROM "Quote"
    WHERE "supersededByQuoteId" IS NULL AND "status" NOT IN ('cancelled', 'superseded') AND ($1::text IS NULL OR "ownerId" = $1::text)
    ORDER BY "createdAt" DESC`, ownerId ?? null);
  return rows.map(({ values, ...row }) => ({ ...row, taxable: quoteValue({ lines: values.map((taxableValue: unknown) => ({ taxableValue })) }).taxable }));
}

/** Each quote's lines with only what the reports add up: item, brand, category, quantity and value. */
export async function quoteReportLines(db: any, quoteIds: string[]): Promise<Map<string, any[]>> {
  if (!quoteIds.length) return new Map();
  const rows: any[] = await db.$queryRawUnsafe(`
    SELECT quote."id", COALESCE(jsonb_agg(jsonb_build_object(
      'productId', line.value->'productId', 'brand', line.value->'brand', 'category', line.value->'category', 'qty', line.value->'qty', 'quantity', line.value->'quantity',
      'taxableValue', line.value->'taxableValue', 'taxAmount', line.value->'taxAmount', 'mrpValueInclusive', line.value->'mrpValueInclusive') ORDER BY line.place), '[]'::jsonb) AS "lines"
    FROM "Quote" quote, jsonb_array_elements(CASE WHEN jsonb_typeof(quote."lines") = 'array' THEN quote."lines" ELSE '[]'::jsonb END) WITH ORDINALITY AS line(value, place)
    WHERE quote."id" = ANY($1::text[]) GROUP BY quote."id"`, quoteIds);
  return new Map(rows.map((row) => [row.id, row.lines]));
}
