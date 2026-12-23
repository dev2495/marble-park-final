/**
 * Which batches a line of the sale comes from. A scanned label adds to its own batch, so the books take
 * the goods in the seller's hand. A typed or searched item has no batch (`lotId` null): the server
 * chooses, one shade when it can. The line's quantity is always the sum of its batches.
 */
export type BatchQty = { lotId: string | null; text: string; free: number; freeText: string; qty: string | number };
export type ScannedBatch = { lotId: string; text: string; free: number; freeText: string };
type WithBatches = { batches: BatchQty[]; qty?: any };

const hundredths = (value: unknown) => { const amount = Number(value); return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : 0; };

/** The line with new batches and their sum. An empty box stays empty, so nothing is sold by accident. */
export function withBatches<T extends WithBatches>(line: T, batches: BatchQty[]): T {
  const sum = batches.reduce((all, row) => all + hundredths(row.qty), 0) / 100;
  return { ...line, batches, qty: sum || '' };
}

/** One more from this batch (or from any batch when null). Stone starts empty: its sq ft are typed. */
export function addToBatch<T extends WithBatches>(line: T, batch: ScannedBatch | null, byArea: boolean): T {
  const lotId = batch?.lotId || null;
  const known = line.batches.some((row) => row.lotId === lotId);
  const stock = batch ? { text: batch.text, free: batch.free, freeText: batch.freeText } : { text: '', free: 0, freeText: '' };
  if (!known) return withBatches(line, [...line.batches, { lotId, ...stock, qty: byArea ? '' : 1 }]);
  return withBatches(line, line.batches.map((row) => (row.lotId === lotId ? { ...row, ...stock, qty: byArea ? row.qty : (hundredths(row.qty) + 100) / 100 } : row)));
}

/** More was entered than this scanned batch has free. */
export function shortBy(row: BatchQty): number {
  return row.lotId ? Math.max(0, hundredths(row.qty) - hundredths(row.free)) / 100 : 0;
}

/** The seller agrees: this batch gives what it has, and the rest comes from another batch. */
export function takeRestElsewhere<T extends WithBatches>(line: T, lotId: string): T {
  const row = line.batches.find((entry) => entry.lotId === lotId);
  const rest = row ? shortBy(row) : 0;
  if (!row || !rest) return line;
  const kept = line.batches.map((entry) => (entry === row ? { ...entry, qty: row.free } : entry)).filter((entry) => entry.lotId !== lotId || row.free > 0);
  const any = kept.find((entry) => entry.lotId === null);
  return withBatches(line, any
    ? kept.map((entry) => (entry === any ? { ...entry, qty: (hundredths(entry.qty) + hundredths(rest)) / 100 } : entry))
    : [...kept, { lotId: null, text: '', free: 0, freeText: '', qty: rest }]);
}

/** What the server is told: scanned batches only. What they leave over is its own choice. */
export function batchesInput(line: WithBatches) {
  const rows = line.batches.filter((row) => row.lotId && hundredths(row.qty) > 0).map((row) => ({ lotId: row.lotId, qty: hundredths(row.qty) / 100 }));
  return rows.length ? { batches: rows } : {};
}
