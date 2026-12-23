import { stockFactor, toSellingQtyCeil } from './stock-units';

/** Slip lines that left the godown and are not back: on the road, delivered, or a failed delivery still out. */
export const SENT_LINE = ['dispatched', 'delivered', 'failed_delivery'];

const num = (value: unknown) => Number(value || 0);

/**
 * What left for one order line, in base units (pieces for a boxed tile), from its slip lines. The order
 * line itself counts whole boxes rounded down, so it misses a part box the customer kept; use this for
 * every "can it still be cancelled or reduced" question. An older line without slip rows falls back to
 * its own counts.
 *   sent          left, less what came back at the door
 *   withCustomer  sent, less what the customer returned later
 *   lowest        the smallest order quantity (selling units) that still covers what was sent
 */
export function customerCounts(line: any, slipLines: any[], product: any): { sent: number; withCustomer: number; lowest: number } {
  const factor = product ? stockFactor(product) : 1;
  const out = (slipLines || []).filter((row) => SENT_LINE.includes(String(row.status)));
  const sentRows = out.reduce((sum, row) => sum + num(row.dispatchedQuantity), 0);
  const returnedRows = out.reduce((sum, row) => sum + num(row.returnedQuantity), 0);
  const counted = Math.round(Math.max(num(line.dispatchedQuantity), num(line.deliveredQuantity)) * factor);
  const sent = Math.max(sentRows, counted);
  const withCustomer = Math.max(0, sentRows - returnedRows, counted - Math.round(num(line.returnedQuantity) * factor));
  return { sent, withCustomer, lowest: product ? toSellingQtyCeil(product, sent) : sent };
}
