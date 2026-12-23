import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ulid } from 'ulid';
import { readReason, saveReasonUse, type Reason } from '../reasons/reasons';
import { OUR_VEHICLES, clean, paise, pickRate, rateAmount, rateText, rupees, tripCostPaise } from './freight-rules';
import { loadSlipGoods, measureGoods, paidFor, settleLoadTx } from './trip-costs';

export const FREIGHT_TERMS = ['we_pay', 'charged', 'customer_pays'];
export type TripCostInput = { freightTerms?: string | null; freightCost?: number | null; loadingCost?: number | null; otherCost?: number | null; otherCostReason?: string | null; freightReason?: string | null };
export type RateAbout = { mode: string; transporterId: string | null; vehicleType: string | null; areas: string[]; kg: number | null; /** An item on it has no weight, so `kg` is not all of it. */ partWeighed: boolean; boxes: number; stops: number };
/** `known`: what a rate per kg comes to for the part that has a weight, in words. It is a hint and never the amount. */
export type Suggestion = { rateId: string; text: string; basis: string; amount: number; minimum: number; suggested: number | null; known: string | null };

/** The rate that fits a load, and what it comes to. Null when no rate is saved for it. */
export async function suggestFreight(db: any, about: RateAbout): Promise<Suggestion | null> {
  if (about.mode === 'self_pickup') return null;
  const rates = await db.freightRate.findMany({ where: { status: 'active' } });
  const rate: any = pickRate(rates, { transporterId: about.mode === 'own_vehicle' ? OUR_VEHICLES : about.transporterId, areas: about.areas, vehicleType: about.vehicleType });
  if (!rate) return null;
  const amount = rateAmount(rate, about);
  const known = rate.basis === 'kg' && about.partWeighed && amount !== null;
  return {
    rateId: rate.id, text: rateText(rate), basis: rate.basis, amount: Number(rate.amount), minimum: Number(rate.minimum), suggested: known ? null : amount,
    known: known ? `${rupees(amount)} for the ${Number(about.kg).toLocaleString('en-IN', { maximumFractionDigits: 2 })} kg that is known` : null,
  };
}

/** What a saved load is, for finding its rate. */
export async function rateAboutLoad(db: any, load: any): Promise<RateAbout> {
  const live = load.challans.filter((slip: any) => slip.status !== 'cancelled');
  const slips = live.length ? live : load.challans;
  const goods = await loadSlipGoods(db, slips.map((slip: any) => slip.id));
  const going = new Set(slips.map((slip: any) => slip.id));
  return {
    mode: load.transportMode, transporterId: load.transporterId, vehicleType: load.vehicle?.vehicleType || load.metadata?.vehicleType || null,
    areas: Array.from(new Set(slips.map((slip: any) => clean(slip.customer?.city)).filter(Boolean))) as string[], kg: load.weightKg == null ? null : Number(load.weightKg),
    partWeighed: (load.metadata?.notWeighed || []).some((row: any) => going.has(row.challanId)), boxes: measureGoods(Array.from(goods.values()).flat()).boxes, stops: new Set(slips.map((slip: any) => slip.customerId)).size,
  };
}

/** Any cost or term in the request: only people with the Transport right may send one. */
export const hasCostInput = (input: any) => ['freightTerms', 'freightCost', 'loadingCost', 'otherCost'].some((key) => input?.[key] !== undefined && input[key] !== null && input[key] !== 0 && !(key === 'freightTerms' && input[key] === 'we_pay'));

/**
 * Saves who pays and what a trip costs, then lays the cost over its slips. An amount left out stays as it
 * was. A freight that is not the saved rate needs a reason, and nothing goes below what was already paid.
 */
export async function saveCostsTx(tx: any, loadId: string, input: TripCostInput, actorUserId: string, options: { first?: boolean; linked?: boolean } = {}) {
  await settleLoadTx(tx, loadId, { weigh: options.first });
  const load = await tx.dispatchLoad.findUnique({ where: { id: loadId }, include: { vehicle: true, challans: { include: { customer: { select: { city: true } } } } } });
  const metadata = { ...((load.metadata as any) || {}) };
  const terms = clean(input.freightTerms) || load.freightTerms;
  if (!FREIGHT_TERMS.includes(terms)) throw new BadRequestException('Choose who pays the freight.');
  const amount = (key: 'freightCost' | 'loadingCost' | 'otherCost', label: string) => {
    if (input[key] === undefined || input[key] === null) return terms === 'customer_pays' ? 0 : Number(load[key]);
    const value = Number(input[key]);
    if (!Number.isFinite(value) || value < 0 || value > 10_000_000) throw new BadRequestException(`${label} must be an amount in rupees, zero or more.`);
    if (value > 0 && terms === 'customer_pays') throw new BadRequestException('The customer pays the transporter for this trip, so leave our freight, loading and other cost empty.');
    return Math.round(value * 100) / 100;
  };
  const next = { freightTerms: terms, freightCost: amount('freightCost', 'Freight'), loadingCost: amount('loadingCost', 'Loading charge'), otherCost: amount('otherCost', 'Other cost') };

  let otherReason: Reason | null = null;
  let otherCostReason: string | null = next.otherCost > 0 ? load.otherCostReason : null;
  if (next.otherCost > 0 && (paise(next.otherCost) !== paise(load.otherCost) || !otherCostReason || clean(input.otherCostReason))) {
    otherReason = await readReason(tx, 'trip_cost', input.otherCostReason, { min: 3, missing: 'Choose what the other cost is for.' });
    otherCostReason = otherReason.text;
  }

  const before = { freightTerms: load.freightTerms, freightCost: Number(load.freightCost), loadingCost: Number(load.loadingCost), otherCost: Number(load.otherCost), otherCostReason: load.otherCostReason };
  let snapshot: any = load.rateSnapshot;
  let freightReason: Reason | null = null;
  const given = input.freightCost !== undefined && input.freightCost !== null && terms !== 'customer_pays';
  if (given || options.linked || options.first) {
    const rate = terms === 'customer_pays' ? null : await suggestFreight(tx, await rateAboutLoad(tx, load));
    const differs = given && rate?.suggested != null && paise(next.freightCost) !== paise(rate.suggested);
    const alreadyExplained = snapshot?.reason && snapshot.rateId === rate?.rateId && paise(snapshot.suggested) === paise(rate?.suggested) && paise(next.freightCost) === paise(load.freightCost);
    if (differs && !alreadyExplained) freightReason = await readReason(tx, 'freight_change', input.freightReason, { min: 3, missing: `The saved rate comes to ${rupees(rate!.suggested)} (${rate!.text}). Enter that, or choose why the freight is different.` });
    snapshot = rate ? { ...rate, ...(differs ? { reason: freightReason?.text || snapshot.reason } : {}) } : null;
  }
  if (given) metadata.freightEntered = true;
  if (terms === 'customer_pays') delete metadata.freightEntered;
  // Our own vehicle may have only a loading cost; a hired one is answered with its freight, or zero.
  const own = load.transportMode === 'own_vehicle' && [input.loadingCost, input.otherCost].some((value) => value !== undefined && value !== null);
  if (metadata.askCost && (given || own || terms === 'customer_pays')) metadata.askCost = false;

  const cost = tripCostPaise(next);
  const paid = (await paidFor(tx, 'load', [loadId])).get(loadId) || 0;
  if (cost < paid) throw new BadRequestException(`${rupees(paid / 100)} is already paid for this trip, so its cost cannot be less. Cancel that payment first if it was wrong.`);

  await tx.dispatchLoad.update({ where: { id: loadId }, data: { ...next, otherCostReason, rateSnapshot: snapshot ?? Prisma.DbNull, metadata, updatedAt: new Date() } });
  const after = { ...next, otherCostReason };
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    await tx.auditEvent.create({ data: {
      id: ulid(), actorUserId, action: 'dispatch_load.costs', entityType: 'DispatchLoad', entityId: loadId, metadata: { before, after, freightReason: freightReason?.text || null, rate: snapshot },
      summary: `${load.loadNumber}: ${terms === 'customer_pays' ? 'the customer pays the transporter' : `freight ${rupees(next.freightCost)}, loading ${rupees(next.loadingCost)}${next.otherCost ? `, other ${rupees(next.otherCost)} (${otherCostReason})` : ''}${terms === 'charged' ? ', charged on the order' : ''}`}${freightReason ? `. Different from the rate: ${freightReason.text}` : ''}`.slice(0, 1000),
    } });
  }
  await saveReasonUse(tx, otherReason, { entityType: 'DispatchLoad', entityId: loadId, actorUserId, amount: next.otherCost });
  await saveReasonUse(tx, freightReason, { entityType: 'DispatchLoad', entityId: loadId, actorUserId, amount: next.freightCost });
  return settleLoadTx(tx, loadId);
}
