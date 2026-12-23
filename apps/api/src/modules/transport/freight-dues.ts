import { Prisma } from '@prisma/client';
import { indiaDayKey } from '../common/india-time';
import { OUR_VEHICLES, clean, nameKey, paise, vehicleKey } from './freight-rules';
import { daysUntil, loadMasters, type Masters } from './transport-links';

/** Freight still to pay, in one place for the Freight to pay tab, the payment itself and the report. Amounts in paise. */
export type FreightDue = {
  forType: 'load' | 'receipt'; forId: string; number: string; date: Date; /** The India day the load was made or the goods came: no payment is dated before it. */ from: string; days: number; payeeKey: string; payeeName: string; transporterId: string | null; phone: string | null;
  vehicleNumber: string; lrNumber: string; cost: number; paid: number; due: number; cancelled: boolean; supplierName: string | null;
};

export const AGES = [
  { key: 'week', label: 'Up to 7 days', upTo: 7 }, { key: 'fortnight', label: '8 to 15 days', upTo: 15 }, { key: 'month', label: '16 to 30 days', upTo: 30 }, { key: 'older', label: 'More than 30 days', upTo: Infinity },
] as const;
export const ageOf = (days: number) => AGES.find((row) => days <= row.upTo)!;

/** Who is paid: a saved transporter, one known only by the name typed, or our own vehicles (fuel, helpers). */
export function payeeOf(row: { hired: boolean; transporterId?: string | null; transporterName?: string | null }, masters: Masters) {
  if (!row.hired) return { key: OUR_VEHICLES, name: 'Our vehicles', transporterId: null, phone: null };
  const saved = masters.transporterOf(row);
  if (saved) return { key: saved.id as string, name: saved.name as string, transporterId: saved.id as string, phone: (saved.phone || null) as string | null };
  const name = clean(row.transporterName) || 'Transporter not named';
  return { key: `name:${nameKey(name)}`, name, transporterId: null, phone: null };
}

/**
 * A trip is due once its vehicle has left (or, when every slip was cancelled, as soon as someone enters what
 * must still be paid); a goods receipt once it is posted. `only` narrows it to the rows being paid.
 */
export async function loadFreightDues(db: any, only?: { loads: string[]; receipts: string[] }, known?: Masters): Promise<FreightDue[]> {
  const masters = known || await loadMasters(db);
  const paid = (forType: string) => Prisma.sql`LEFT JOIN (SELECT fl."forId", SUM(fl."amount") AS paid FROM "FreightPaymentLine" fl JOIN "FreightPayment" fp ON fp."id" = fl."paymentId" WHERE fp."status" = 'paid' AND fl."forType" = ${forType} GROUP BY 1) p ON p."forId" = d."id"`;
  const among = (ids?: string[]) => (ids ? Prisma.sql`AND d."id" = ANY(${ids})` : Prisma.empty);
  const live = Prisma.sql`EXISTS (SELECT 1 FROM "DispatchChallan" c WHERE c."loadId" = d."id" AND c."status" <> 'cancelled')`;
  const [loads, receipts]: any[][] = await Promise.all([
    db.$queryRaw`SELECT d."id", d."loadNumber", d."transportMode", d."transporterId", d."transporterName", d."vehicleId", d."vehicleNumber", COALESCE(d."leftAt", d."createdAt") AS date, d."createdAt" AS made, d."freightCost" + d."loadingCost" + d."otherCost" AS cost, COALESCE(p.paid, 0) AS paid, NOT ${live} AS cancelled,
        (SELECT string_agg(DISTINCT c."lrNumber", ', ') FROM "DispatchChallan" c WHERE c."loadId" = d."id" AND c."lrNumber" IS NOT NULL) AS lr
      FROM "DispatchLoad" d ${paid('load')}
      WHERE d."freightTerms" <> 'customer_pays' AND d."transportMode" <> 'self_pickup' AND d."freightCost" + d."loadingCost" + d."otherCost" > COALESCE(p.paid, 0) AND (d."leftAt" IS NOT NULL OR NOT ${live}) ${among(only?.loads)}`,
    db.$queryRaw`SELECT d."id", d."grnNumber", d."vendorName", d."transporterId", d."vehicleNumber", d."lrNumber", d."receivedDate" AS date, d."freightCost" AS cost, COALESCE(p.paid, 0) AS paid
      FROM "GoodsReceiptNote" d ${paid('receipt')}
      WHERE d."freightTerms" = 'we_pay' AND d."freightCost" > COALESCE(p.paid, 0) ${among(only?.receipts)}`,
  ]);
  const row = (raw: any, forType: 'load' | 'receipt', hired: boolean, more: Partial<FreightDue>): FreightDue => {
    const payee = payeeOf({ hired, transporterId: raw.transporterId, transporterName: raw.transporterName }, masters);
    const cost = paise(raw.cost); const done = paise(raw.paid);
    return {
      forType, forId: raw.id, number: raw.loadNumber || raw.grnNumber, date: raw.date, from: indiaDayKey(new Date(raw.made || raw.date)), days: Math.max(0, -(daysUntil(raw.date) || 0)), payeeKey: payee.key, payeeName: payee.name, transporterId: payee.transporterId, phone: payee.phone,
      vehicleNumber: (raw.vehicleId || vehicleKey(raw.vehicleNumber) ? masters.vehicleOf(raw)?.displayNumber : '') || raw.vehicleNumber || '', lrNumber: raw.lr || raw.lrNumber || '', cost, paid: done, due: cost - done, cancelled: Boolean(raw.cancelled), supplierName: raw.vendorName || null, ...more,
    };
  };
  return [
    ...loads.map((raw) => row(raw, 'load', raw.transportMode === 'transporter', {})),
    ...receipts.map((raw) => row(raw, 'receipt', Boolean(raw.transporterId), {})),
  ].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime() || a.number.localeCompare(b.number));
}
