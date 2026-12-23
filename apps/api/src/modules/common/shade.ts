/**
 * One rule for tile shades, used when goods are received, held for an order and sent.
 * A batch (InventoryLot) has a shade, or staff looked and found none on the box ("not marked"),
 * or nobody has written it yet (all stock from before 23 Dec 2026).
 */
export type ShadeBatch = { shade?: string | null; shadeNotMarked?: boolean | null };

/** "sh 12a" and "SH  12A" are one shade. Null when nothing is written. */
export function cleanShade(value: unknown): string | null {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 30);
  return text || null;
}

export function shadeText(batch: ShadeBatch | null | undefined): string {
  const shade = cleanShade(batch?.shade);
  if (shade) return `Shade ${shade}`;
  return batch?.shadeNotMarked ? 'No shade on the box' : 'Shade not written';
}

/**
 * Would these batches of ONE item look different on one floor? `mixed` only when two written shades
 * differ. A written shade beside an unwritten one is `unsure`: tell staff, never stop them.
 */
export function compareShades(batches: ShadeBatch[]): { shades: string[]; mixed: boolean; unsure: boolean } {
  const written = batches.map((row) => cleanShade(row.shade));
  const shades = Array.from(new Set(written.filter((row): row is string => Boolean(row)))).sort();
  return { shades, mixed: shades.length > 1, unsure: shades.length === 1 && written.some((row) => !row) };
}
