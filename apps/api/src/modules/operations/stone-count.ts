import { BadRequestException } from '@nestjs/common';
import { BACK_FROM_CUSTOMER, CUTTING_WASTAGE, SENT_TO_CUSTOMER, SENT_TO_SUPPLIER, BACK_FROM_SUPPLIER } from '../common/stock-movement';
import { isAreaStock } from '../common/stock-units';
import { stockText } from '../common/stone-view';
import { readOptionalReason, type Reason } from '../reasons/reasons';

/** The "Cutting wastage" row of the Reasons master. The owner may reword it; its id stays. */
export const WASTAGE_REASON_ID = 'reason-ct01';
export const isWastage = (reason: { reasonCodeId?: string | null } | null | undefined) => reason?.reasonCodeId === WASTAGE_REASON_ID;

/**
 * What happened to one stone batch at one godown since it was last counted. All figures in sq ft. `lost` is what
 * already went without being used: corrections, displays that were removed, and goods written off at a supplier.
 * So many small losses measure as one shortage.
 */
export type StoneSum = { lotId: string; last: number; lastAt: string | null; received: number; cameBack: number; sent: number; supplier: number; moved: number; shouldBe: number; used: number; lost: number };

/** Corrections that take stone off the books, or put it back. What an owner or admin approved is settled and left out. */
const BY_HAND = ['adjustment_decrease', 'adjustment_scrap_damage', 'adjustment_increase', CUTTING_WASTAGE];
const lostByHand = (row: any) => row.referenceType === 'StockAdjustmentApproval' && BY_HAND.includes(row.type) && row.metadata?.ownerApproved !== true;
const RECEIVED = ['grn_receipt', 'opening_stock'];
const sqft = (base: number) => Math.round(base) / 100;

type Loss = { lotId: string; quantity: number; at: Date };
/** Displays made from a batch of this godown and removed since, and goods a supplier kept: lost on the day staff gave them up. */
async function lostElsewhere(db: any, locationId: string, lotIds: string[], entries: any[]): Promise<Loss[]> {
  const issuedHere = new Set(entries.filter((row) => row.type === 'display_issue').map((row) => row.referenceId));
  const [displays, lines] = await Promise.all([
    issuedHere.size ? db.displaySample.findMany({ where: { id: { in: Array.from(issuedHere) }, status: 'removed', issuedQuantity: { gt: 0 } }, select: { id: true, sourceLotId: true, issuedQuantity: true, removedAt: true, updatedAt: true } }) : [],
    db.supplierReturnLine.findMany({ where: { lotId: { in: lotIds }, locationId }, select: { lotId: true, metadata: true } }),
  ]);
  const events = displays.length ? await db.displaySampleEvent.findMany({ where: { displaySampleId: { in: displays.map((row: any) => row.id) }, action: 'remove' }, orderBy: { createdAt: 'desc' }, select: { displaySampleId: true, createdAt: true, metadata: true } }) : [];
  const removed = displays.flatMap((row: any) => {
    const event = events.find((item: any) => item.displaySampleId === row.id);
    return event?.metadata?.ownerApproved === true ? [] : [{ lotId: row.sourceLotId, quantity: Number(row.issuedQuantity), at: new Date(event?.createdAt || row.removedAt || row.updatedAt) }];
  });
  const kept = lines.flatMap((line: any) => (Array.isArray(line.metadata?.stoneLost) ? line.metadata.stoneLost : []).filter((loss: any) => loss.ownerApproved !== true).map((loss: any) => ({ lotId: line.lotId, quantity: Number(loss.quantity), at: new Date(loss.at) })));
  return [...removed, ...kept];
}

/**
 * Last count + received + came back - sent - sent to supplier (and moved or corrected by hand) = should be here.
 * It is added up from the stock ledger and always ends at what the system holds now.
 */
export async function stoneSums(db: any, locationId: string, lotIds: string[]): Promise<Map<string, StoneSum>> {
  const ids = Array.from(new Set(lotIds.filter(Boolean)));
  const out = new Map<string, StoneSum>();
  if (!ids.length) return out;
  const [balances, counts, entries] = await Promise.all([
    db.inventoryLotBalance.findMany({ where: { lotId: { in: ids }, locationId }, select: { lotId: true, onHand: true } }),
    db.stockCountLine.findMany({
      where: { lotId: { in: ids }, locationId, status: 'posted', stockCount: { status: 'posted' } },
      select: { lotId: true, countedQuantity: true, stockCount: { select: { postedAt: true } } },
      orderBy: { stockCount: { postedAt: 'desc' } },
    }),
    db.inventoryLotLedgerEntry.findMany({
      where: { lotId: { in: ids }, locationId, onHandDelta: { not: 0 } },
      select: { lotId: true, type: true, onHandDelta: true, createdAt: true, referenceType: true, referenceId: true, metadata: true },
    }),
  ]);
  const elsewhere = await lostElsewhere(db, locationId, ids, entries);
  for (const lotId of ids) {
    const last = counts.find((row: any) => row.lotId === lotId);
    const lastAt: Date | null = last?.stockCount?.postedAt || null;
    const base = { received: 0, cameBack: 0, sent: 0, supplier: 0, moved: 0, lost: 0 };
    let added = Number(last?.countedQuantity || 0);
    for (const loss of elsewhere) if (loss.lotId === lotId && (!lastAt || loss.at.getTime() > lastAt.getTime())) base.lost += loss.quantity;
    for (const row of entries) {
      if (row.lotId !== lotId || (lastAt && new Date(row.createdAt).getTime() <= lastAt.getTime())) continue;
      const delta = Number(row.onHandDelta || 0);
      added += delta;
      if (lostByHand(row)) base.lost -= delta;
      if (RECEIVED.includes(row.type)) base.received += delta;
      else if (BACK_FROM_CUSTOMER.includes(row.type)) base.cameBack += delta;
      else if (row.type === SENT_TO_CUSTOMER) base.sent -= delta;
      else if (row.type === SENT_TO_SUPPLIER || row.type === BACK_FROM_SUPPLIER) base.supplier -= delta;
      else base.moved += delta;
    }
    const onHand = Number(balances.find((row: any) => row.lotId === lotId)?.onHand || 0);
    // Stock from before the ledger began has no entry: it shows as moved, never as missing.
    base.moved += onHand - added;
    out.set(lotId, {
      lotId, last: sqft(Number(last?.countedQuantity || 0)), lastAt: lastAt ? new Date(lastAt).toISOString() : null,
      received: sqft(base.received), cameBack: sqft(base.cameBack), sent: sqft(base.sent), supplier: sqft(base.supplier), moved: sqft(base.moved),
      shouldBe: sqft(onHand), used: Math.max(0, sqft(base.sent - base.cameBack)), lost: Math.max(0, sqft(base.lost)),
    });
  }
  return out;
}

/** Wastage as a share of all the stone that is gone: wastage / (used + wastage), in percent with one decimal. */
export function wastagePercent(used: number, short: number): number {
  return short > 0 ? Math.round((short / (Math.max(0, used) + short)) * 1000) / 10 : 0;
}

/**
 * Keeps the sum with the count line, so the count reads the same later. `short` is what is missing, in sq ft;
 * the percent also counts what was lost in other ways since the last count.
 */
export function countedSum(sum: StoneSum, countedBase: number, limit: number) {
  const found = sqft(countedBase);
  const short = Math.max(0, sqft(Math.round(sum.shouldBe * 100) - countedBase));
  const percent = short > 0 ? wastagePercent(sum.used, short + sum.lost) : 0;
  return { ...sum, found, short, percent, limit, needsOwner: short > 0 && percent > limit };
}

export async function wastageLimit(db: any): Promise<number> {
  const setting = await db.appSetting.findFirst({ select: { stoneWastageLimit: true } });
  return Number(setting?.stoneWastageLimit ?? 5);
}

/** More stone than expected cannot be wastage. */
export function refuseWastageSurplus(product: any, difference: number, reason: Reason | null) {
  if (difference > 0 && isWastage(reason)) {
    throw new BadRequestException(`${product.sku}: ${isAreaStock(product) ? stockText(product, difference) : difference} more than expected was counted, so it cannot be cutting wastage. Choose another reason.`);
  }
}

const TAKES_OFF = ['decrease', 'scrap_damage'];

/** A stock correction that takes stone off the books is a shortage like one found by a count, on the same measure. */
export async function correctionSum(db: any, request: { type: string; quantity: number; lotId: string | null; locationId: string | null; product: any }) {
  if (!TAKES_OFF.includes(request.type) || !request.lotId || !request.locationId || !isAreaStock(request.product)) return null;
  return lossSum(db, { lotId: request.lotId, locationId: request.locationId, quantity: Number(request.quantity) });
}

/** `quantity` more of a batch lost, measured with everything lost since the last count. */
async function lossSum(db: any, loss: { lotId: string; locationId: string; quantity: number }) {
  const sum = (await stoneSums(db, loss.locationId, [loss.lotId])).get(loss.lotId)!;
  return countedSum(sum, Math.round(sum.shouldBe * 100) - loss.quantity, await wastageLimit(db));
}

/**
 * Stone given up for good outside a count or correction: a display removed, or goods written off at a supplier.
 * Above the limit it needs the owner or an admin. `what` ends the sentence "Only the owner or an admin can ...".
 * Returns whether an owner or admin approved it, to be kept with the loss.
 */
export async function allowStoneLossTx(tx: any, loss: { lotId: string; locationId: string; quantity: number; sku: string }, actorRole: string | undefined, what: string): Promise<boolean> {
  if (['owner', 'admin'].includes(String(actorRole || ''))) return true;
  const sum = await lossSum(tx, loss);
  if (!sum.needsOwner) return false;
  const lot = await tx.inventoryLot.findUnique({ where: { id: loss.lotId }, select: { lotNumber: true } });
  throw new BadRequestException(`${loss.sku} (${lot?.lotNumber}): ${sum.percent}% of the stone used since the last count would be lost and the limit is ${sum.limit}%${sum.lost ? `, counting ${sum.lost.toFixed(2)} sq ft lost already` : ''}. Only the owner or an admin can ${what}. Nothing was saved.`);
}

/** The reason of a correction when it says cutting wastage, picked or typed: the same reason a count offers. */
export async function wastageReason(db: any, raw: unknown): Promise<Reason | null> {
  const words = String(raw ?? '').replace(/^\s*other\s*:/i, '');
  // Another reason of that list is for counts; the correction's own list has already read it.
  const given = await readOptionalReason(db, 'stock_count', words).catch(() => null);
  return isWastage(given) ? given : null;
}
