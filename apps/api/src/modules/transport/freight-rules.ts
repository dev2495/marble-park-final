/** The sums of transport, with nothing read from the database: sharing a cost, and finding a rate. */

export const paise = (value: unknown) => Math.round((Number(value || 0) || 0) * 100);
export const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const same = (a: unknown, b: unknown) => clean(a).toLowerCase() === clean(b).toLowerCase();

/** A vehicle however it is typed: capitals and digits only. */
export const vehicleKey = (value: unknown) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const nameKey = (value: unknown) => clean(value).toLowerCase();

/** `transporterId` of a rate for our own vehicles. Null means any transporter. */
export const OUR_VEHICLES = 'own';

/** Splits paise by weight. The paise left over go to the largest remainders, so the parts always add up. */
export function splitPaise(total: number, weights: number[]): number[] {
  if (!weights.length) return [];
  const sum = weights.reduce((all, weight) => all + Math.max(0, weight), 0);
  const exact = weights.map((weight) => (sum > 0 ? (total * Math.max(0, weight)) / sum : total / weights.length));
  const parts = exact.map(Math.floor);
  const order = exact.map((value, index) => ({ index, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest || a.index - b.index);
  let left = total - parts.reduce((all, part) => all + part, 0);
  for (let at = 0; left > 0; at = (at + 1) % order.length, left -= 1) parts[order[at].index] += 1;
  return parts;
}

export type RateRow = { id: string; transporterId: string | null; area: string | null; vehicleType: string | null; basis: string; amount: unknown; minimum: unknown; createdAt: Date };
export type RateFor = { /** OUR_VEHICLES, a saved transporter, or null when the name is not saved. */ transporterId: string | null; areas: string[]; vehicleType?: string | null };

/** The rate that names most of: this transporter, one of these areas, this vehicle type. Then the newest. */
export function pickRate<T extends RateRow>(rates: T[], about: RateFor): T | null {
  const fits = rates.flatMap((rate) => {
    const own = rate.transporterId === OUR_VEHICLES;
    if (own !== (about.transporterId === OUR_VEHICLES)) return [];
    if (rate.transporterId && rate.transporterId !== about.transporterId) return [];
    if (rate.area && !about.areas.some((area) => same(area, rate.area))) return [];
    if (rate.vehicleType && !same(rate.vehicleType, about.vehicleType)) return [];
    return [{ rate, matches: [rate.transporterId, rate.area, rate.vehicleType].filter(Boolean).length }];
  });
  fits.sort((a, b) => b.matches - a.matches || new Date(b.rate.createdAt).getTime() - new Date(a.rate.createdAt).getTime());
  return fits[0]?.rate || null;
}

/** Rupees for a load at a rate, or null when the rate is per kg and the weight is not known. */
export function rateAmount(rate: Pick<RateRow, 'basis' | 'amount' | 'minimum'>, load: { kg: number | null; boxes: number; stops: number }): number | null {
  if (rate.basis === 'kg' && !(Number(load.kg) > 0)) return null;
  const times = rate.basis === 'kg' ? Number(load.kg) : rate.basis === 'box' ? load.boxes : rate.basis === 'stop' ? load.stops : 1;
  // Weights have two decimals, so whole numbers are multiplied: 1.005 x 100 must not lose a paisa.
  const amount = Math.round((paise(rate.amount) * Math.round(times * 100)) / 100);
  return Math.max(amount, paise(rate.minimum)) / 100;
}

const BASIS_WORDS: Record<string, string> = { trip: 'for the trip', kg: 'per kg', box: 'per box', stop: 'per stop' };
export const RATE_BASES = Object.keys(BASIS_WORDS);
export const rupees = (value: unknown) => `₹${Number(value || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
/** "₹1.35 per kg, at least ₹500" */
export function rateText(rate: Pick<RateRow, 'basis' | 'amount' | 'minimum'>): string {
  return `${rupees(rate.amount)} ${BASIS_WORDS[rate.basis] || ''}${Number(rate.minimum) > 0 ? `, at least ${rupees(rate.minimum)}` : ''}`;
}

/** What we owe for a trip: freight, loading and the other cost. Nothing when the customer pays the transporter. */
export function tripCostPaise(load: { freightTerms: string; freightCost: unknown; loadingCost: unknown; otherCost: unknown }): number {
  return load.freightTerms === 'customer_pays' ? 0 : paise(load.freightCost) + paise(load.loadingCost) + paise(load.otherCost);
}
