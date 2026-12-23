// One-off items: a normal Product row with lifecycle = 'one_off'. It came in once
// (a clearance basin, a single tile lot) and will not be restocked. Everything that
// moves stock treats it exactly like any other item; only these rules differ:
//  - an auto code OO-<yymm>-<seq>, so nobody invents a SKU;
//  - once it has been inwarded, an order beyond what is left is refused
//    ("Supplier can get more" turns it into a regular item instead);
//  - no low-stock alerts, no reorder suggestions, no MRP readiness nags, not on the website;
//  - sold out and nothing open on it: archived by the sweep (history kept, can be brought back).
import { BadRequestException } from '@nestjs/common';
import { ulid } from 'ulid';
import { chemicalUnit } from './chemical-unit';
import { reservableLotQuantityTx } from './lot-allocation';
import { toBaseQty, toSellingQtyFloor } from './stock-units';

export const ONE_OFF = 'one_off';
export const REGULAR = 'regular';
export const ONE_OFF_FOLLOW_UP_TAG = 'follow-up';
/** Error code the order screens read to offer "Supplier can get more". */
export const ONE_OFF_SHORT_CODE = 'ONE_OFF_SHORT';

export function isOneOff(product: any): boolean {
  return String(product?.lifecycle || '').toLowerCase() === ONE_OFF;
}

/** "Box" for BOX, "Set" for SET; other units stay as they are (PC, KG). */
export function unitWord(unit: unknown): string {
  const code = String(unit || 'PC').trim().toUpperCase();
  return ['BOX', 'SET', 'BAG', 'PAIR'].includes(code) ? code.charAt(0) + code.slice(1).toLowerCase() : code;
}

const IST_OFFSET_MS = 330 * 60000;
function yymm(date: Date) {
  const india = new Date(date.getTime() + IST_OFFSET_MS);
  return `${String(india.getUTCFullYear() % 100).padStart(2, '0')}${String(india.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Next OO-<yymm>-<seq> code (India month, 4-digit serial that restarts each month). Runs inside the caller's transaction. */
export async function nextOneOffCode(tx: any, date = new Date()): Promise<string> {
  const period = yymm(date);
  const prefix = `OO-${period}-`;
  const scope = `one_off_item:${period}`;
  const existing = await tx.product.findMany({ where: { sku: { startsWith: prefix } }, select: { sku: true } });
  const existingMax = existing.reduce((max: number, row: any) => {
    const serial = Number(String(row.sku).slice(prefix.length));
    return Number.isFinite(serial) ? Math.max(max, serial) : max;
  }, 0);
  await tx.sequenceCounter.upsert({ where: { scope }, update: { updatedAt: new Date() }, create: { scope, value: existingMax, updatedAt: new Date() } });
  if (existingMax > 0) await tx.sequenceCounter.updateMany({ where: { scope, value: { lt: existingMax } }, data: { value: existingMax, updatedAt: new Date() } });
  const counter = await tx.sequenceCounter.update({ where: { scope }, data: { value: { increment: 1 }, updatedAt: new Date() } });
  return `${prefix}${String(counter.value).padStart(4, '0')}`;
}

export type OneOffInput = {
  name?: string; category?: string; unit?: string; mrp?: number | string; brand?: string; finish?: string;
  mediaUrl?: string; vendorId?: string; vendorName?: string; hsnCode?: string;
  /** Tiles only. */
  tileSizeId?: string; size?: string; piecesPerBox?: number | string; sqftPerBox?: number | string;
  /** Tiles only: the MRP entered is per SQFT, per BOX or per PC. */
  mrpPer?: string;
};

export type OneOffSpec = {
  name: string; category: string; brand: string; finish: string; dimensions: string;
  unit: string; baseUom: string; purchaseUom: string; salesUom: string;
  piecesPerPack: number; coveragePerPack: number; allowLoose: boolean;
  priceRateBasis: string; priceUom: string; defaultMrpInclusive: number;
  tileSizeId: string | null; hsnCode: string; vendorId: string | null; vendorName: string;
  enteredMrp: { amount: number; per: string };
  isTile: boolean;
};

const money2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/**
 * Checks what a one-off needs and turns it into Product Master fields, the same
 * fields Tile Master writes for a boxed tile (base unit PC, sold and bought by the
 * BOX, pieces per box, sq ft per box, MRP per piece or per sq ft), so a one-off tile
 * quotes, reserves, picks and dispatches exactly like a Tile Master tile.
 * `size` is the Tile Size master row when tileSizeId was given.
 */
export function normalizeOneOffInput(input: OneOffInput, size?: any): OneOffSpec {
  const name = String(input.name || '').trim();
  const category = String(input.category || '').trim();
  const mrp = Number(input.mrp);
  if (name.length < 2) throw new BadRequestException('Enter the item name.');
  if (!category) throw new BadRequestException('Choose a category.');
  if (!Number.isFinite(mrp) || mrp <= 0) throw new BadRequestException('Enter the MRP. A line cannot be priced without it.');
  const brand = String(input.brand || '').trim();
  const finish = String(input.finish || '').trim();
  const hsnCode = String(input.hsnCode || '').trim();
  const base = { name, category, brand, finish, hsnCode, vendorId: String(input.vendorId || '').trim() || null, vendorName: String(input.vendorName || '').trim() };
  const lower = category.toLowerCase();
  if (lower === 'tiles') {
    const dimensions = String(input.size || size?.name || '').trim();
    if (!dimensions) throw new BadRequestException('Enter the tile size, for example 600 x 1200 mm.');
    const pieces = Number(input.piecesPerBox ?? (Number(size?.pcsPerBox || 0) || ''));
    if (!Number.isInteger(pieces) || pieces <= 0) throw new BadRequestException('Enter the pieces in one box (a whole number).');
    const sizeCoverage = Number(size?.areaPerPieceSqFt || 0) > 0 ? Number(size.areaPerPieceSqFt) * pieces : Number(size?.areaPerBoxSqFt || 0);
    const coverage = Number(input.sqftPerBox ?? (sizeCoverage || ''));
    if (!Number.isFinite(coverage) || coverage <= 0) throw new BadRequestException('Enter the sq ft one box covers.');
    const per = String(input.mrpPer || 'SQFT').trim().toUpperCase();
    if (!['SQFT', 'BOX', 'PC'].includes(per)) throw new BadRequestException('Tile MRP must be per sq ft, per box or per piece.');
    // Tile Master prices a tile per piece or per sq ft; a box MRP is kept as the MRP per piece.
    const pricing = per === 'SQFT'
      ? { priceRateBasis: 'AREA', priceUom: 'SQFT', defaultMrpInclusive: money2(mrp) }
      : { priceRateBasis: 'PIECE', priceUom: 'PC', defaultMrpInclusive: money2(per === 'BOX' ? mrp / pieces : mrp) };
    if (pricing.defaultMrpInclusive <= 0) throw new BadRequestException('The MRP is too small to price one piece.');
    return {
      ...base, dimensions, unit: 'BOX', baseUom: 'PC', purchaseUom: 'BOX', salesUom: 'BOX',
      piecesPerPack: pieces, coveragePerPack: Math.round(coverage * 10000) / 10000, allowLoose: false,
      ...pricing, tileSizeId: size?.id || null, enteredMrp: { amount: money2(mrp), per }, isTile: true,
    };
  }
  const unit = lower === 'chemicals' ? chemicalUnit(input.unit) : String(input.unit || 'PC').trim().toUpperCase() || 'PC';
  return {
    ...base, dimensions: String(input.size || '').trim(), unit, baseUom: unit, purchaseUom: unit, salesUom: unit,
    piecesPerPack: 1, coveragePerPack: 0, allowLoose: lower === 'chemicals' ? unit === 'KG' : false,
    priceRateBasis: unit === 'PC' ? 'PIECE' : 'BOX', priceUom: unit, defaultMrpInclusive: money2(mrp),
    tileSizeId: null, enteredMrp: { amount: money2(mrp), per: unit }, isTile: false,
  };
}

function asObject(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {};
}

/** HSN and GST class from the category: its master metadata first, else what most of its items already use. */
export async function categoryTaxDefaultsTx(tx: any, category: { name: string; metadata?: any }) {
  const meta = asObject(category.metadata);
  let hsnCode = String(meta.hsnCode || meta.defaultHsnCode || '').trim();
  let taxClass = String(meta.taxClass || meta.defaultTaxClass || '').trim();
  if (!hsnCode || !taxClass) {
    const rows = await tx.product.findMany({ where: { category: category.name, status: 'active' }, select: { hsnCode: true, taxClass: true }, take: 500, orderBy: { updatedAt: 'desc' } });
    const mode = (values: string[]) => {
      const counts = new Map<string, number>();
      for (const value of values) if (value) counts.set(value, (counts.get(value) || 0) + 1);
      return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    };
    if (!hsnCode) hsnCode = mode(rows.map((row: any) => String(row.hsnCode || '').trim()));
    if (!taxClass) taxClass = mode(rows.map((row: any) => String(row.taxClass || '').trim()));
  }
  return { hsnCode, taxClass: taxClass || 'GST_18' };
}

async function upsertNamedMasterTx(tx: any, delegate: string, name: string) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  const found = await tx[delegate].findFirst({ where: { name: { equals: clean, mode: 'insensitive' } } });
  if (found) return found;
  return tx[delegate].create({
    data: {
      id: ulid(), name: clean, code: clean.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || null,
      description: 'Created with a one-off item', status: 'active', sortOrder: 100, metadata: { source: 'one-off-item' }, updatedAt: new Date(),
    },
  });
}

/**
 * Creates a one-off item inside the caller's transaction: the Product row (auto code,
 * lifecycle one_off, low-stock alert levels off), its empty stock balance, its code
 * alias, the initial MRP history row and an AuditEvent. It is always flagged for the
 * Follow-up queue (HSN, photo, floor price; and the inward when it has no stock yet).
 * Stock is never created here: only a GRN or opening stock does that.
 */
export async function createOneOffProductTx(tx: any, spec: OneOffSpec, actorUserId: string, opts: { source: 'quick_add' | 'manual_grn'; media?: any; grnNumber?: string }) {
  const category = await tx.productCategory.findFirst({ where: { name: { equals: spec.category, mode: 'insensitive' }, status: 'active' } });
  if (!category) throw new BadRequestException(`Choose a category from the list (${spec.category} is not an active category).`);
  const uoms = Array.from(new Set([spec.unit, spec.baseUom, spec.purchaseUom, spec.salesUom, spec.priceUom].map((value) => String(value).toUpperCase())));
  const validUoms = await tx.unitOfMeasure.count({ where: { code: { in: uoms, not: 'SQFT100' }, status: 'active' } });
  if (validUoms !== uoms.length) throw new BadRequestException(`Unit ${spec.unit} is not an active unit. Choose another unit.`);
  const [brandMaster, finishMaster, defaults] = await Promise.all([
    upsertNamedMasterTx(tx, 'productBrand', spec.brand),
    upsertNamedMasterTx(tx, 'productFinish', spec.finish),
    categoryTaxDefaultsTx(tx, category),
  ]);
  const hsnCode = spec.hsnCode || defaults.hsnCode;
  const code = await nextOneOffCode(tx);
  const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } }).catch(() => null);
  const now = new Date();
  const followUp = { flaggedAt: now.toISOString(), flaggedById: actorUserId, flaggedByName: actor?.name || '' };
  const product = await tx.product.create({
    data: {
      id: ulid(), sku: code, internalCode: code, name: spec.name, category: category.name,
      brand: brandMaster?.name || '', finish: finishMaster?.name || '', dimensions: spec.dimensions,
      unit: spec.unit, tags: [ONE_OFF_FOLLOW_UP_TAG, 'one-off'],
      sellPrice: 0, floorPrice: 0, costPrice: 0, mrp: spec.defaultMrpInclusive, mrpRateBasis: spec.priceRateBasis,
      defaultMrpInclusive: spec.defaultMrpInclusive, priceRateBasis: spec.priceRateBasis, priceUom: spec.priceUom,
      mrpSource: 'MANUAL', mrpVerifiedAt: now, mrpVerifiedById: actorUserId, pricingEffectiveFrom: now, pricingVersion: 'unified_retail_v1',
      taxClass: defaults.taxClass, status: 'active', media: opts.media || {},
      sourceRefs: {
        followUp,
        oneOff: { createdFrom: opts.source, createdAt: now.toISOString(), createdById: actorUserId, grnNumber: opts.grnNumber || null, vendorId: spec.vendorId, vendorName: spec.vendorName || null, enteredMrp: spec.enteredMrp, thresholdsOff: true },
      },
      description: '', categoryId: category.id, brandId: brandMaster?.id || null, finishId: finishMaster?.id || null,
      tileSizeId: spec.tileSizeId, baseUom: spec.baseUom, purchaseUom: spec.purchaseUom, salesUom: spec.salesUom,
      piecesPerPack: spec.piecesPerPack, coveragePerPack: spec.coveragePerPack, hsnCode: hsnCode || null,
      trackLots: true, allowLoose: spec.allowLoose, lifecycle: ONE_OFF, updatedAt: now,
    } as any,
  });
  // Alert levels off: a one-off is never "running low", it is simply sold out.
  await tx.inventoryBalance.create({ data: { id: ulid(), productId: product.id, onHand: 0, available: 0, reserved: 0, damaged: 0, hold: 0, lowStockThreshold: 0, criticalStockThreshold: null, reorderPoint: null, updatedAt: now } as any });
  await tx.productAlias.create({ data: { id: ulid(), productId: product.id, type: 'internal_code', value: code, normalizedValue: code, status: 'active', isPrimary: true, metadata: { source: 'one-off-item' }, updatedAt: now } });
  await tx.productMrpHistory.create({
    data: {
      id: ulid(), productId: product.id, previousMrpInclusive: null, newMrpInclusive: product.defaultMrpInclusive,
      priceRateBasis: spec.priceRateBasis, priceUom: spec.priceUom, source: 'MANUAL', reason: 'Initial MRP of a one-off item',
      changedById: actorUserId, effectiveFrom: now, metadata: { changeKind: 'initial', sku: code, oneOff: true, enteredMrp: spec.enteredMrp },
    },
  });
  await tx.auditEvent.create({
    data: {
      id: ulid(), actorUserId, action: 'product.one_off_create', entityType: 'Product', entityId: product.id,
      summary: `${actor?.name || 'Staff'} added one-off item ${code} ${spec.name}${opts.grnNumber ? ` on ${opts.grnNumber}` : ''}`,
      metadata: { sku: code, name: spec.name, category: category.name, unit: spec.unit, source: opts.source, grnNumber: opts.grnNumber || null, defaultMrpInclusive: spec.defaultMrpInclusive, priceUom: spec.priceUom, piecesPerPack: spec.piecesPerPack, coveragePerPack: spec.coveragePerPack, hsnCode: hsnCode || null },
    },
  });
  return product;
}

/** Ever had a lot (inwarded at least once). Before that the one lot is still coming. */
export async function oneOffEverStockedTx(tx: any, productId: string) {
  return (await tx.inventoryLot.count({ where: { productId } })) > 0;
}

/**
 * Refuses an order line set that asks a one-off item for more than is left.
 * A one-off that has never been inwarded may still be ordered: the order waits for
 * its first (and only) inward, exactly like a regular item, and the GRN fills it.
 * Quantities are summed per item across the order's lines (one item in two rooms).
 */
export async function assertOneOffOrderStockTx(tx: any, lines: any[]) {
  const wanted = new Map<string, number>();
  for (const line of lines || []) {
    const productId = String(line?.productId || '').trim();
    const qty = Number(line?.qty ?? line?.quantity ?? 0);
    if (productId && qty > 0) wanted.set(productId, (wanted.get(productId) || 0) + qty);
  }
  if (!wanted.size) return;
  const products = await tx.product.findMany({ where: { id: { in: Array.from(wanted.keys()) }, lifecycle: ONE_OFF } });
  for (const product of products) {
    if (!(await oneOffEverStockedTx(tx, product.id))) continue;
    const available = await reservableLotQuantityTx(tx, product.id);
    const requested = toBaseQty(product, wanted.get(product.id));
    if (requested <= available) continue;
    const left = toSellingQtyFloor(product, available);
    const unit = unitWord(product.salesUom || product.unit);
    throw new BadRequestException({
      message: `${left > 0 ? `Only ${left} ${unit} left.` : `No ${unit} left.`} ${product.name} is a one-off item and will not be restocked.`,
      code: ONE_OFF_SHORT_CODE,
      field: product.id,
    });
  }
}

/** What search shows for one-off items: "One-off · 12 Box left". Keyed by product id. */
export async function oneOffStockReadings(prisma: any, products: any[]) {
  const ids = products.filter(isOneOff).map((product) => product.id);
  const result = new Map<string, { available: number; unit: string; everStocked: boolean; label: string }>();
  if (!ids.length) return result;
  const [balances, lots] = await Promise.all([
    prisma.inventoryBalance.findMany({ where: { productId: { in: ids } }, select: { productId: true, available: true } }),
    prisma.inventoryLot.groupBy({ by: ['productId'], where: { productId: { in: ids } }, _count: { _all: true } }),
  ]);
  const availableBy = new Map<string, number>(balances.map((row: any) => [row.productId, Number(row.available || 0)]));
  const stocked = new Set<string>(lots.map((row: any) => row.productId));
  for (const product of products.filter(isOneOff)) {
    const available = toSellingQtyFloor(product, availableBy.get(product.id) || 0);
    const unit = unitWord(product.salesUom || product.unit);
    const everStocked = stocked.has(product.id);
    result.set(product.id, { available, unit, everStocked, label: everStocked ? `One-off · ${available} ${unit} left` : 'One-off · awaiting inward' });
  }
  return result;
}

/**
 * One-off items that are sold out and that nothing open still refers to:
 * inwarded at least once, nothing on hand in any lot, no live quote line with a
 * quantity still to order, no live order line still to dispatch or holding/waiting
 * for stock, and no pick line still open.
 */
export async function soldOutOneOffIdsTx(tx: any, productIds?: string[]): Promise<string[]> {
  const only = productIds?.length ? productIds : null;
  const rows: Array<{ id: string }> = await tx.$queryRawUnsafe(`
    SELECT p."id" FROM "Product" p
    WHERE p."lifecycle" = 'one_off' AND p."status" = 'active'
      ${only ? `AND p."id" = ANY($1::text[])` : ''}
      AND EXISTS (SELECT 1 FROM "InventoryLot" l WHERE l."productId" = p."id")
      AND NOT EXISTS (SELECT 1 FROM "InventoryLotBalance" lb JOIN "InventoryLot" l ON l."id" = lb."lotId" WHERE l."productId" = p."id" AND lb."onHand" > 0)
      AND COALESCE((SELECT b."onHand" FROM "InventoryBalance" b WHERE b."productId" = p."id"), 0) <= 0
      AND NOT EXISTS (
        SELECT 1 FROM "QuoteLine" ql JOIN "Quote" q ON q."id" = ql."quoteId"
        WHERE ql."productId" = p."id" AND q."status" NOT IN ('cancelled', 'superseded', 'closed', 'lost', 'expired')
          AND ql."quantity" > ql."orderedQuantity" + ql."cancelledQuantity" + ql."closedQuantity")
      AND NOT EXISTS (
        SELECT 1 FROM "SalesOrderLine" sol JOIN "SalesOrder" so ON so."id" = sol."salesOrderId"
        WHERE sol."productId" = p."id" AND so."status" NOT IN ('cancelled', 'closed', 'completed', 'delivered')
          AND sol."status" NOT IN ('cancelled', 'closed', 'dispatched', 'delivered')
          AND sol."orderedQuantity" > sol."dispatchedQuantity")
      AND NOT EXISTS (SELECT 1 FROM "Reservation" r WHERE r."productId" = p."id" AND r."status" IN ('reserved', 'backordered'))
      AND NOT EXISTS (SELECT 1 FROM "PickLine" pl WHERE pl."productId" = p."id" AND pl."status" NOT IN ('cancelled', 'dispatched', 'returned'))
    ORDER BY p."id" LIMIT 500`, ...(only ? [only] : []));
  return rows.map((row) => row.id);
}

/**
 * The sold-out sweep. Each item is re-checked and archived in its own Serializable
 * transaction, so a GRN, quote or order touching it at the same moment either
 * commits first (and the item is no longer sold out) or makes this one retry/skip.
 * Only the status changes: lots, ledger, quotes, orders and invoices keep their rows,
 * and setting the item active again (or "Make regular") brings it back.
 */
export async function sweepSoldOutOneOffs(prisma: any, opts: { actorUserId?: string; productIds?: string[] } = {}) {
  const candidates = await soldOutOneOffIdsTx(prisma, opts.productIds);
  const archived: Array<{ id: string; sku: string; name: string }> = [];
  for (const id of candidates) {
    try {
      const row = await prisma.$transaction(async (tx: any) => {
        const still = await soldOutOneOffIdsTx(tx, [id]);
        if (!still.length) return null;
        const changed = await tx.product.updateMany({ where: { id, lifecycle: ONE_OFF, status: 'active' }, data: { status: 'archived', updatedAt: new Date() } });
        if (changed.count !== 1) return null;
        const product = await tx.product.findUnique({ where: { id }, select: { id: true, sku: true, name: true, sourceRefs: true } });
        await tx.product.update({ where: { id }, data: { sourceRefs: { ...asObject(product?.sourceRefs), oneOff: { ...asObject(asObject(product?.sourceRefs).oneOff), archivedAt: new Date().toISOString(), archivedBy: opts.actorUserId || 'system' } } } });
        await tx.auditEvent.create({
          data: {
            id: ulid(), actorUserId: opts.actorUserId || 'system', action: 'product.one_off_archived', entityType: 'Product', entityId: id,
            summary: `One-off item ${product?.sku} ${product?.name} sold out and archived. Its history is kept; set it active again to bring it back.`,
            metadata: { sku: product?.sku, reason: 'sold_out', trigger: opts.actorUserId ? 'manual' : 'sweep' },
          },
        });
        return { id, sku: product?.sku || '', name: product?.name || '' };
      }, { isolationLevel: 'Serializable', timeout: 15000 });
      if (row) archived.push(row);
    } catch (error: any) {
      if (error?.code === 'P2034') continue; // something else touched it; the next sweep looks again
      throw error;
    }
  }
  return { checked: candidates.length, archived };
}

/**
 * Turns a one-off into a regular item (it does come again, or the supplier can get
 * more). Keeps every row of history; turns the category's low-stock alert level back
 * on if the one-off had it off; brings an archived one-off back to active.
 */
export async function makeProductRegularTx(tx: any, productId: string, actorUserId: string, reason: string) {
  const product = await tx.product.findUnique({ where: { id: productId } });
  if (!product) throw new BadRequestException('Item not found.');
  if (!isOneOff(product)) return { product, changed: false };
  const refs = asObject(product.sourceRefs);
  const oneOff = asObject(refs.oneOff);
  const now = new Date();
  const updated = await tx.product.update({
    where: { id: productId },
    data: {
      lifecycle: REGULAR, status: product.status === 'archived' ? 'active' : product.status,
      tags: (Array.isArray(product.tags) ? product.tags : []).filter((tag: any) => tag !== 'one-off'),
      sourceRefs: { ...refs, oneOff: { ...oneOff, madeRegularAt: now.toISOString(), madeRegularById: actorUserId, madeRegularReason: reason } },
      updatedAt: now,
    } as any,
  });
  // Back to the stored default (5 = "use the category level") only where the one-off switched it off.
  if (oneOff.thresholdsOff) await tx.inventoryBalance.updateMany({ where: { productId, lowStockThreshold: 0 }, data: { lowStockThreshold: 5, updatedAt: now } });
  const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { name: true } }).catch(() => null);
  await tx.auditEvent.create({
    data: {
      id: ulid(), actorUserId, action: 'product.made_regular', entityType: 'Product', entityId: productId,
      summary: `${actor?.name || 'Staff'} made one-off item ${product.sku} ${product.name} a regular item${reason ? `: ${reason}` : ''}`,
      metadata: { sku: product.sku, reason, previousStatus: product.status },
    },
  });
  return { product: updated, changed: true };
}
