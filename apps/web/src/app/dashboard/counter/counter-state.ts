import { gql } from '@apollo/client';
import { mobileKey } from '@/lib/customer-display';
import { PAYMENT_MODES, exactRupees } from '@/lib/payment-reminder';
import { draftNumber, mrpUom, type Line } from '../quotes/_workspace/model';
import type { BatchQty, ScannedBatch } from './counter-batches';

export const COUNTER_ITEMS = gql`query CounterItems($text: String!) { counterItems(text: $text) }`;
export const COUNTER_CUSTOMER = gql`query CounterCustomer($mobile: String!) { counterCustomer(mobile: $mobile) }`;
export const COUNTER_TODAY = gql`query CounterSalesToday { counterSalesToday }`;
export const MAKE_SALE = gql`mutation MakeCounterSale($input: CounterSaleInput!) { makeCounterSale(input: $input) }`;
export const SALE_BY_KEY = gql`query CounterSaleByKey($key: String!) { counterSaleByKey(idempotencyKey: $key) }`;
export const CANCEL_SALE = gql`mutation CancelCounterSale($id: ID!, $reason: String!) { cancelCounterSale(id: $id, reason: $reason) }`;

/** A quote line, so prices are worked out exactly as on quotes and orders, with what is free to sell. */
export type CounterLine = Line & { free: number; freeText: string; isArea: boolean; rateTyped: boolean; batches: BatchQty[] };
export type CounterItem = Record<string, any> & { id: string; name: string; free: number; freeText: string; area: boolean; batch: ScannedBatch | null };

/** One or two ways of paying. The last row always takes what is left, so the two add up. */
export type Paid = { mode: string; amount: string; reference: string };
export type Buyer = { mobile: string; name: string };

const cents = (value: unknown) => Math.round(Number(value || 0) * 100);

export function unitWord(line: Line & { stockUnit?: string }) {
  const unit = String(line.stockUnit || line.unit || 'PC').toUpperCase();
  return unit === 'SQFT' ? 'sq ft' : unit === 'BOX' ? 'box' : unit.toLowerCase();
}

/** "per sq ft": a tile sold by the box can be priced by the sq ft. */
export function rateUnit(line: Line) {
  const unit = mrpUom(line);
  return unit === 'SQFT' ? 'sq ft' : unit === 'SQM' ? 'sq m' : unit.toLowerCase();
}

export const CHEQUE_NEEDS_MOBILE = 'Take a cheque only from a customer whose mobile you have entered.';

/** What each row pays, in rupees. */
export function paidAmounts(rows: Paid[], total: number): number[] {
  if (rows.length < 2) return [cents(total) / 100];
  const first = Math.max(0, cents(rows[0].amount));
  return [first / 100, Math.max(0, cents(total) - first) / 100];
}

/** The first thing still missing, in the order the seller would fill it, or ''. */
export function saleIssue({ lines, belowLowest, buyer, known, rows, total, needShadeReason }: {
  lines: CounterLine[]; belowLowest: CounterLine | null; buyer: Buyer; known: boolean; rows: Paid[]; total: number; needShadeReason: boolean;
}): string {
  if (!lines.length) return 'Scan or add an item first.';
  const empty = lines.find((line) => draftNumber(line.qty) <= 0);
  if (empty) return `Enter how much of ${empty.name} is sold.`;
  const blank = lines.find((line) => line.batches.some((row) => draftNumber(row.qty) <= 0));
  if (blank) return `Enter how much of ${blank.name} comes from each batch, or remove the batch.`;
  const part = lines.find((line) => !line.isArea && line.batches.some((row) => !Number.isInteger(draftNumber(row.qty))));
  if (part) return `${part.name} is sold in whole numbers only.`;
  const free = lines.find((line) => draftNumber(line.mrpInclusive) <= 0);
  if (free) return `${free.name} has no price yet. Add its MRP in the MRP Control Desk first.`;
  if (belowLowest) return `${belowLowest.name} is below its lowest price. Raise the rate, or ask an owner to make this sale.`;
  if (needShadeReason) return 'Choose why both shades may go.';
  if (buyer.mobile.trim() && !mobileKey(buyer.mobile)) return 'Enter a 10-digit mobile number, or leave it empty for a walk-in.';
  if (buyer.mobile.trim() && !known && buyer.name.trim().length < 2) return 'This mobile number is new. Enter the customer name.';
  if (!mobileKey(buyer.mobile) && rows.some((row) => row.mode === 'cheque')) return CHEQUE_NEEDS_MOBILE;
  const amounts = paidAmounts(rows, total);
  if (rows.length > 1 && (amounts[0] <= 0 || amounts[1] <= 0)) return `Enter the first amount. It must be less than ${exactRupees(total)}.`;
  const bare = rows.find((row) => PAYMENT_MODES.find((mode) => mode.value === row.mode)?.needsReference && !row.reference.trim());
  if (bare) return `Enter the ${(PAYMENT_MODES.find((mode) => mode.value === bare.mode)?.referenceLabel || 'reference').replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())}.`;
  return '';
}
