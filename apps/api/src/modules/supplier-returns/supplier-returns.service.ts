import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { PrismaService } from '../prisma/prisma.service';
import { applyLotStockPostingTx, flagHeldTx, holdsAllFreeStock, syncExcludedLocationHoldsTx } from '../common/lot-stock-posting';
import { fillBackordersForProductsTx } from '../common/backorder-fill';
import { assertInventoryPeriodOpenTx } from '../common/stock-posting';
import { nextDocumentNumber } from '../common/sequence';
import { withSerializableRetry } from '../common/serializable-retry';
import { cleanShade } from '../common/shade';
import { baseUnit, isAreaStock, sameUnitTotal } from '../common/stock-units';
import { allowStoneLossTx } from '../operations/stone-count';
import { stockText, typedStone } from '../common/stone-view';
import { BACK_FROM_SUPPLIER, SENT_TO_SUPPLIER } from '../common/stock-movement';
import { readOptionalReason, readReason, saveReasonUse } from '../reasons/reasons';
import { bucketOf, setAsideTx } from './supplier-return-stock';

export type SetAsideInput = { vendorId?: string; vendorName?: string; goodsReceiptId?: string; wants?: string; reason: string; notes?: string; idempotencyKey: string; lines: any };
export type SendInput = { id: string; vehicleNumber?: string; lrNumber?: string; notes?: string };
export type SettleInput = {
  id: string; idempotencyKey: string;
  /** New goods received: { lineId, quantity | slabs, locationId?, shade?, shadeNotMarked?, supplierBatch? } */
  replaced?: any;
  /** Goods the supplier did not accept: { lineId, quantity, action: 'back' | 'write_off' } */
  refused?: any;
  money?: number;
  /** The money settles everything that is left. */
  closeRest?: boolean;
  supplierNote?: string;
};
export type ReturnFilters = { status?: string; search?: string; vendorId?: string; skip?: number; take?: number };

const n = (value: unknown) => Number(value || 0) || 0;
const clean = (value: unknown, max = 300) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const paise = (value: unknown) => Math.round(n(value) * 100);
const RETRY = 'Someone changed these goods at the same moment. Nothing was saved. Please try again.';
const FROM = ['available', 'damaged', 'hold'] as const;

/** What happened to a line after it was sent, in base units. `left` is still with the supplier. */
function lineState(line: any) {
  const meta = line.metadata && typeof line.metadata === 'object' ? line.metadata : {};
  const back = n(meta.backQuantity); const writtenOff = n(meta.writtenOffQuantity); const replaced = n(line.replacedQuantity);
  return { replaced, back, writtenOff, left: Math.max(0, n(line.quantity) - replaced - back - writtenOff) };
}

/**
 * Goods returned to a supplier: set aside, sent, settled. It tracks what the supplier still owes us; it is not a
 * supplier account. Stock leaves the books only when the goods are sent, under its own movement name, never as a sale.
 */
@Injectable()
export class SupplierReturnsService {
  constructor(private prisma: PrismaService) {}

  // ---- Reading ----

  private include = { lines: { orderBy: { id: 'asc' as const } } };

  private where(filters: ReturnFilters) {
    const search = clean(filters.search, 80);
    const text = { contains: search, mode: 'insensitive' as const };
    const status = clean(filters.status);
    return {
      ...(filters.vendorId ? { vendorId: filters.vendorId } : {}),
      ...(status && status !== 'all' ? { status: status === 'owed' ? 'sent' : status } : {}),
      ...(search ? { OR: [{ returnNumber: text }, { vendorName: text }, { reason: text }, { lrNumber: text }, { lines: { some: { OR: [{ sku: text }, { name: text }] } } }] } : {}),
    };
  }

  /** `money`: may see buying cost. Without it the amounts are left out and what is owed shows as a number of returns. */
  async page(filters: ReturnFilters, money: boolean) {
    const where: any = this.where(filters);
    const take = Math.max(1, Math.min(100, Math.trunc(n(filters.take) || 30))); const skip = Math.max(0, Math.trunc(n(filters.skip)));
    const [rows, total, grouped, onTheWay] = await Promise.all([
      this.prisma.supplierReturn.findMany({ where, include: this.include, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip, take }),
      this.prisma.supplierReturn.count({ where }),
      this.prisma.supplierReturn.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.supplierReturn.findMany({ where: { status: 'sent' }, include: this.include }),
    ]);
    const sent = await this.withCost(this.prisma, onTheWay);
    const countOf = (status: string) => grouped.find((row) => row.status === status)?._count._all || 0;
    const owedBy = new Map<string, { vendorName: string; vendorId: string | null; returns: number; paise: number }>();
    for (const row of sent) {
      const key = row.vendorId || row.vendorName.toLowerCase();
      const entry = owedBy.get(key) || { vendorName: row.vendorName, vendorId: row.vendorId, returns: 0, paise: 0 };
      entry.returns += 1; entry.paise += this.owedPaise(row); owedBy.set(key, entry);
    }
    const owed = Array.from(owedBy.values()).sort((left, right) => right.paise - left.paise || right.returns - left.returns)
      .map(({ paise: amount, ...entry }) => ({ ...entry, ...(money ? { amount: amount / 100 } : {}) }));
    return {
      items: await this.decorate(rows, money), total, skip, take, hasNext: skip + rows.length < total, canSeeCost: money,
      counts: { set_aside: countOf('set_aside'), sent: countOf('sent'), settled: countOf('settled'), cancelled: countOf('cancelled'), ...(money ? { owed: owed.reduce((sum, row) => sum + Math.round(n((row as any).amount) * 100), 0) / 100 } : {}) },
      owed,
    };
  }

  /** A batch often gets its cost after its goods were set aside: a line without one uses the batch's cost today. */
  private async withCost(db: any, rows: any[]): Promise<any[]> {
    const lotIds = Array.from(new Set(rows.flatMap((row) => row.lines.filter((line: any) => n(line.unitCost) <= 0).map((line: any) => line.lotId))));
    if (!lotIds.length) return rows;
    const costs = new Map<string, number>((await db.inventoryLot.findMany({ where: { id: { in: lotIds } }, select: { id: true, unitCost: true } })).map((lot: any) => [lot.id, n(lot.unitCost)]));
    return rows.map((row) => ({ ...row, lines: row.lines.map((line: any) => (n(line.unitCost) > 0 ? line : { ...line, unitCost: costs.get(line.lotId) || 0 })) }));
  }

  async one(id: string, money: boolean) {
    const row = await this.prisma.supplierReturn.findUnique({ where: { id }, include: this.include });
    if (!row) throw new NotFoundException('This supplier return was not found. Refresh the page.');
    return (await this.decorate([row], money))[0];
  }

  private valuePaise(lines: any[], quantity: (line: any) => number): number {
    return lines.reduce((sum: number, line: any) => sum + Math.round(quantity(line) * n(line.unitCost) * 100), 0);
  }

  /** Value at buying cost of what is still with the supplier, less money already received. */
  private owedPaise(row: any): number {
    if (row.status !== 'sent') return 0;
    const value = this.valuePaise(row.lines, (line) => lineState(line).left);
    return Math.max(0, value - paise(row.settledAmount));
  }

  private async decorate(stored: any[], money: boolean) {
    const rows = await this.withCost(this.prisma, stored);
    const ids = (key: string) => Array.from(new Set(rows.flatMap((row) => row.lines.map((line: any) => line[key])).filter(Boolean))) as string[];
    const people = Array.from(new Set(rows.flatMap((row) => [row.createdBy, row.sentBy, row.settledBy, row.metadata?.cancelledBy]).filter(Boolean))) as string[];
    const receiptIds = Array.from(new Set(rows.map((row) => row.goodsReceiptId).filter(Boolean))) as string[];
    const [products, lots, locations, users, receipts] = await Promise.all([
      this.prisma.product.findMany({ where: { id: { in: ids('productId') } }, select: { id: true, sku: true, name: true, category: true, unit: true, baseUom: true, media: true } }),
      this.prisma.inventoryLot.findMany({ where: { id: { in: ids('lotId') } }, select: { id: true, lotNumber: true, shade: true, shadeNotMarked: true, supplierBatch: true, slabs: true } }),
      this.prisma.stockLocation.findMany({ where: { id: { in: ids('locationId') } }, select: { id: true, name: true, code: true } }),
      this.prisma.user.findMany({ where: { id: { in: people } }, select: { id: true, name: true } }),
      this.prisma.goodsReceiptNote.findMany({ where: { id: { in: receiptIds } }, select: { id: true, grnNumber: true } }),
    ]);
    const by = (list: any[]) => new Map(list.map((row) => [row.id, row]));
    const [productBy, lotBy, locationBy, userBy, receiptBy] = [products, lots, locations, users, receipts].map(by);
    return rows.map((row) => {
      const { settlements, ...metadata } = (row.metadata || {}) as any;
      const units = row.lines.map((line: any) => ({ quantity: n(line.quantity), unit: baseUnit(productBy.get(line.productId)) }));
      const same = sameUnitTotal(units);
      return {
        ...row, metadata: undefined, expectedAmount: undefined, settledAmount: n(row.settledAmount),
        cancelReason: metadata.cancelReason || '', cancelledAt: metadata.cancelledAt || null, cancelledByName: userBy.get(metadata.cancelledBy)?.name || '',
        createdByName: userBy.get(row.createdBy)?.name || '', sentByName: userBy.get(row.sentBy)?.name || '', settledByName: userBy.get(row.settledBy)?.name || '',
        goodsReceiptNumber: receiptBy.get(row.goodsReceiptId)?.grnNumber || null,
        ...(money ? { expected: this.valuePaise(row.lines, (line) => n(line.quantity)) / 100, owed: this.owedPaise(row) / 100, costMissing: row.lines.some((line: any) => n(line.unitCost) <= 0) } : {}),
        quantityText: same.unit ? stockText(productBy.get(row.lines[0]?.productId), same.quantity) : `${row.lines.length} items`,
        settlements: (settlements || []).map(({ key: _key, by: _by, ...entry }: any) => ({ ...entry, byName: userBy.get(_by)?.name || '' })),
        lines: row.lines.map((line: any) => {
          const state = lineState(line); const product = productBy.get(line.productId) || null; const text = (quantity: number) => stockText(product, quantity);
          return {
            id: line.id, productId: line.productId, sku: line.sku, name: line.name, takenFrom: line.takenFrom, lotId: line.lotId, locationId: line.locationId,
            product, lot: lotBy.get(line.lotId) || null, location: locationBy.get(line.locationId) || null, quantity: line.quantity, quantityText: text(line.quantity),
            replacedQuantity: state.replaced, backQuantity: state.back, writtenOffQuantity: state.writtenOff, leftQuantity: row.status === 'sent' ? state.left : 0, leftText: text(state.left),
            ...(money ? { unitCost: line.unitCost, value: Math.round(n(line.quantity) * n(line.unitCost) * 100) / 100 } : {}),
          };
        }),
      };
    });
  }

  /**
   * Goods that can be set aside, by where a return starts: damaged stock, one goods receipt, goods a customer
   * returned for the supplier, or any batch. Stock held for orders is never offered.
   */
  async choices(args: { from: string; search?: string; goodsReceiptId?: string; lotId?: string; take?: number }, money: boolean) {
    const search = clean(args.search, 80); const text = { contains: search, mode: 'insensitive' as const };
    const lot: any = { status: 'active' };
    if (args.lotId) lot.id = args.lotId;
    if (args.goodsReceiptId) Object.assign(lot, { sourceId: args.goodsReceiptId, sourceType: { in: ['grn', 'manual_grn'] } });
    else if (args.from === 'receipt') {
      const notes = await this.prisma.goodsReceiptNote.findMany({ where: search ? { OR: [{ grnNumber: text }, { vendorName: text }, { supplierChallan: text }, { supplierBill: text }, { lines: { some: { OR: [{ sku: text }, { name: text }] } } }] } : {}, orderBy: { receivedDate: 'desc' }, take: 40, select: { id: true } });
      Object.assign(lot, { sourceId: { in: notes.map((note) => note.id) }, sourceType: { in: ['grn', 'manual_grn'] } });
    } else if (search) lot.OR = [{ lotNumber: text }, { supplierBatch: text }, { product: { is: { OR: [{ sku: text }, { internalCode: text }, { name: text }, { brand: text }] } } }];
    if (args.from === 'customer_return') {
      const returned = await this.prisma.returnLine.findMany({ where: { disposition: 'supplier_return', status: 'received', lotId: { not: null } }, orderBy: { updatedAt: 'desc' }, take: 300, select: { lotId: true } });
      lot.AND = [{ id: { in: Array.from(new Set(returned.map((row) => row.lotId as string))) } }];
    }
    const balances: any[] = await this.prisma.inventoryLotBalance.findMany({
      where: {
        lot, location: { status: 'active', type: { not: 'transit' } },
        ...(args.from === 'damaged' ? { damaged: { gt: 0 } } : args.from === 'customer_return' ? { hold: { gt: 0 } } : { OR: FROM.map((key) => ({ [key]: { gt: 0 } })) }),
      } as any,
      include: { location: { select: { id: true, name: true } }, lot: { include: { product: { select: { id: true, sku: true, internalCode: true, name: true, category: true, unit: true, baseUom: true, media: true } } } } },
      orderBy: [{ lot: { receivedAt: 'desc' } }, { id: 'asc' }], take: Math.max(1, Math.min(100, Math.trunc(n(args.take) || 40))),
    } as any);
    const vendors = await this.vendorsOf(balances.map((row) => row.lot));
    const kept = await setAsideTx(this.prisma, balances);
    return balances.map((row) => {
      const aside = kept.get(`${row.lotId}:${row.locationId}`); const vendor = vendors.get(row.lotId);
      const free = { available: n(row.available), damaged: Math.max(0, n(row.damaged) - n(aside?.damaged)), hold: Math.max(0, n(row.hold) - n(aside?.hold)) };
      return {
        id: `${row.lotId}:${row.locationId}`, lotId: row.lotId, locationId: row.locationId, locationName: row.location?.name || '', lotNumber: row.lot.lotNumber, supplierBatch: row.lot.supplierBatch,
        shade: row.lot.shade, receivedAt: row.lot.receivedAt, product: row.lot.product, ...free, setAsideFor: aside?.returns || [],
        vendorId: vendor?.id || null, vendorName: vendor?.name || '', goodsReceiptId: vendor?.receiptId || null, goodsReceiptNumber: vendor?.receipt || null, ...(money ? { unitCost: row.lot.unitCost } : {}),
      };
    }).filter((row) => (args.from === 'damaged' ? row.damaged > 0 : args.from === 'customer_return' ? row.hold > 0 : row.available + row.damaged + row.hold > 0));
  }

  /** Who a batch came from: its goods receipt, else the item's usual supplier. */
  private async vendorsOf(lots: any[]) {
    const receipts = await this.prisma.goodsReceiptNote.findMany({ where: { id: { in: lots.filter((lot) => ['grn', 'manual_grn'].includes(lot.sourceType)).map((lot) => lot.sourceId) } }, select: { id: true, grnNumber: true, vendorId: true, vendorName: true } });
    const usual = await this.prisma.productVendor.findMany({ where: { productId: { in: lots.map((lot) => lot.productId) }, status: 'active' }, orderBy: [{ preferred: 'desc' }, { updatedAt: 'desc' }] });
    return new Map(lots.map((lot) => {
      const receipt = receipts.find((row) => row.id === lot.sourceId); const vendor = usual.find((row) => row.productId === lot.productId);
      return [lot.id, receipt ? { id: receipt.vendorId, name: receipt.vendorName, receiptId: receipt.id, receipt: receipt.grnNumber } : vendor ? { id: vendor.vendorId, name: vendor.vendorName, receiptId: null, receipt: null } : null];
    }));
  }

  // ---- Set aside ----

  private rows(value: any): any[] {
    if (Array.isArray(value)) return value;
    try { const parsed = JSON.parse(String(value || '[]')); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  }

  async setAside(input: SetAsideInput, actorUserId: string): Promise<string> {
    const key = clean(input.idempotencyKey, 120);
    if (!key) throw new BadRequestException('Refresh the page and try again.');
    const existing = await this.prisma.supplierReturn.findUnique({ where: { idempotencyKey: key }, select: { id: true } });
    if (existing) return existing.id;
    const wants = input.wants === 'money' ? 'money' : 'replacement';
    const typed = this.rows(input.lines);
    if (!typed.length) throw new BadRequestException('Choose at least one batch to send back.');
    if (typed.length > 100) throw new BadRequestException('Send back at most 100 batches at a time.');
    return withSerializableRetry(() => this.prisma.$transaction(async (tx: any) => {
      const done = await tx.supplierReturn.findUnique({ where: { idempotencyKey: key }, select: { id: true } });
      if (done) return done.id;
      const reason = await readReason(tx, 'supplier_return', input.reason, { missing: 'Choose why the goods go back.' });
      const vendor = input.vendorId ? await tx.vendor.findUnique({ where: { id: input.vendorId } }) : null;
      if (input.vendorId && !vendor) throw new BadRequestException('Choose a supplier from the list.');
      const vendorName = vendor?.name || clean(input.vendorName, 120);
      if (!vendorName) throw new BadRequestException('Choose the supplier the goods go back to.');
      const returnNumber = await nextDocumentNumber(tx, 'supplier_return', 'SR', new Date(), {
        existingNumbers: async (prefix) => (await tx.supplierReturn.findMany({ where: { returnNumber: { startsWith: prefix } }, select: { returnNumber: true } })).map((row: any) => row.returnNumber),
      });
      const id = ulid();
      const lines: any[] = []; const seen = new Set<string>();
      for (const row of typed) {
        const lot = await tx.inventoryLot.findUnique({ where: { id: String(row.lotId || '') }, include: { product: true } });
        const location = await tx.stockLocation.findUnique({ where: { id: String(row.locationId || '') } });
        if (!lot || !location) throw new BadRequestException('One batch was not found. Refresh the page and choose it again.');
        if (String(location.type || '').toLowerCase() === 'transit') throw new BadRequestException(`${lot.product.sku} is on the way between godowns. Receive the transfer first.`);
        const takenFrom = String(row.takenFrom || 'available');
        if (!(FROM as readonly string[]).includes(takenFrom)) throw new BadRequestException('Choose available, damaged or on-hold goods.');
        const place = `${lot.id}:${location.id}:${takenFrom}`;
        if (seen.has(place)) throw new BadRequestException(`${lot.product.sku} batch ${lot.lotNumber} is listed twice. Put the full quantity on one line.`);
        seen.add(place);
        const { base: quantity } = typedStone(lot.product, row.quantity, `${lot.product.sku} quantity`);
        const balance = await tx.inventoryLotBalance.findUnique({ where: { lotId_locationId: { lotId: lot.id, locationId: location.id } } });
        const kept = (await setAsideTx(tx, [{ lotId: lot.id, locationId: location.id }])).get(`${lot.id}:${location.id}`);
        const mine = lines.filter((line) => line.lotId === lot.id && line.locationId === location.id && bucketOf(line.takenFrom) === 'hold' && takenFrom === 'hold').reduce((sum, line) => sum + line.quantity, 0);
        const free = takenFrom === 'available' ? n(balance?.available) : Math.max(0, n(balance?.[takenFrom]) - n(kept?.[bucketOf(takenFrom)]) - mine);
        if (quantity > free) {
          const words = takenFrom === 'available' ? 'free to take' : takenFrom === 'damaged' ? 'damaged and not set aside yet' : 'on hold and not set aside yet';
          throw new BadRequestException(`${lot.product.sku} batch ${lot.lotNumber}: only ${stockText(lot.product, free)} is ${words} at ${location.name}. Goods held for orders are never taken.`);
        }
        const line = { id: ulid(), productId: lot.productId, lotId: lot.id, locationId: location.id, sku: lot.product.sku, name: lot.product.name, quantity, takenFrom, unitCost: n(lot.unitCost), product: lot.product };
        if (takenFrom === 'available') await applyLotStockPostingTx(tx, {
          productId: lot.productId, lotId: lot.id, locationId: location.id, idempotencyKey: `supplier-return:${id}:${line.id}:hold`, type: 'supplier_return_hold', direction: 'hold',
          quantity, holdDelta: quantity, requireAvailable: true, reason: `Set aside for ${vendorName}: ${reason.text}`, createdBy: actorUserId, referenceType: 'SupplierReturn', referenceId: id, sourceDocumentNo: returnNumber,
        });
        lines.push(line);
      }
      const expected = lines.reduce((sum, line) => sum + Math.round(line.quantity * line.unitCost * 100), 0) / 100;
      await tx.supplierReturn.create({
        data: {
          id, returnNumber, idempotencyKey: key, vendorId: vendor?.id || null, vendorName, goodsReceiptId: input.goodsReceiptId || null, wants, reason: reason.text, notes: clean(input.notes, 1000), expectedAmount: expected, createdBy: actorUserId, updatedAt: new Date(),
          lines: { create: lines.map(({ product: _product, ...line }) => line) },
        },
      });
      await this.auditTx(tx, actorUserId, 'set_aside', id, `Set aside ${lines.length} batch${lines.length === 1 ? '' : 'es'} for ${vendorName} on ${returnNumber}`, { reason: reason.text, wants, lines: lines.map((line) => ({ sku: line.sku, lotId: line.lotId, takenFrom: line.takenFrom, quantity: stockText(line.product, line.quantity) })) });
      await saveReasonUse(tx, reason, { entityType: 'SupplierReturn', entityId: id, actorUserId, amount: expected || null, ...sameUnitTotal(lines.map((line) => ({ quantity: line.quantity, unit: baseUnit(line.product) }))) });
      await this.tellTx(tx, 'inventory_manager', 'Goods set aside for a supplier', `${returnNumber}: ${lines.length} batch${lines.length === 1 ? '' : 'es'} to go back to ${vendorName}. Send them when the vehicle is here.`, id, actorUserId);
      return id;
    }, { isolationLevel: 'Serializable', timeout: 30000 }), 4, RETRY);
  }

  // ---- Send ----

  async send(input: SendInput, actorUserId: string) {
    await withSerializableRetry(() => this.prisma.$transaction(async (tx: any) => {
      const row = await this.openTx(tx, input.id);
      if (row.status === 'sent') return;
      if (row.status !== 'set_aside') throw new BadRequestException(`${row.returnNumber} is ${row.status} and cannot be sent.`);
      const now = new Date();
      await assertInventoryPeriodOpenTx(tx, now);
      for (const line of row.lines) {
        const bucket = bucketOf(line.takenFrom);
        const balance = await tx.inventoryLotBalance.findUnique({ where: { lotId_locationId: { lotId: line.lotId, locationId: line.locationId } } });
        if (n(balance?.[bucket]) < line.quantity) throw new BadRequestException(`${line.sku}: only ${stockText(line.product, n(balance?.[bucket]))} of this batch is still set aside. Cancel this return and set the goods aside again.`);
        // Goods held only because of their godown take that hold with them, so it is not released twice later.
        const flagHeld = line.takenFrom === 'hold' ? Math.min(line.quantity, await flagHeldTx(tx, line.lotId, line.locationId)) : 0;
        await applyLotStockPostingTx(tx, {
          ...(flagHeld ? { metadata: { excludedLocationHold: -flagHeld } } : {}),
          productId: line.productId, lotId: line.lotId, locationId: line.locationId, idempotencyKey: `supplier-return:${row.id}:${line.id}:sent`, type: SENT_TO_SUPPLIER, direction: 'out',
          quantity: line.quantity, onHandDelta: -line.quantity, ...(bucket === 'damaged' ? { damagedDelta: -line.quantity } : { holdDelta: -line.quantity }), requireOnHand: true,
          reason: `Sent back to ${row.vendorName}: ${row.reason}`, createdBy: actorUserId, referenceType: 'SupplierReturn', referenceId: row.id, sourceDocumentNo: row.returnNumber, unitCost: n(line.unitCost), effectiveAt: now,
        });
        if (flagHeld) await tx.supplierReturnLine.update({ where: { id: line.id }, data: { metadata: { ...(line.metadata || {}), flagHeld } } });
      }
      await tx.supplierReturn.update({ where: { id: row.id }, data: { status: 'sent', sentAt: now, sentBy: actorUserId, vehicleNumber: clean(input.vehicleNumber, 40).toUpperCase() || null, lrNumber: clean(input.lrNumber, 60) || null, ...(clean(input.notes) ? { notes: [row.notes, clean(input.notes, 1000)].filter(Boolean).join('\n') } : {}), updatedAt: now } });
      await this.auditTx(tx, actorUserId, 'send', row.id, `Sent ${row.returnNumber} to ${row.vendorName}`, { vehicleNumber: clean(input.vehicleNumber, 40) || null, lrNumber: clean(input.lrNumber, 60) || null });
      await this.tellTx(tx, 'owner', 'Goods sent back to a supplier', `${row.returnNumber} went to ${row.vendorName}. We wait for ${row.wants === 'money' ? 'the money' : 'new goods'}.`, row.id, actorUserId);
    }, { isolationLevel: 'Serializable', timeout: 30000 }), 4, RETRY);
  }

  // ---- Settle ----

  async settle(input: SettleInput, actorUserId: string, actorRole?: string) {
    const key = clean(input.idempotencyKey, 120);
    if (!key) throw new BadRequestException('Refresh the page and try again.');
    const replaced = this.rows(input.replaced); const refused = this.rows(input.refused);
    const money = input.money === undefined || input.money === null ? 0 : Number(input.money);
    if (!Number.isFinite(money) || money < 0 || Math.abs(money * 100 - Math.round(money * 100)) > 1e-6) throw new BadRequestException('Write the money received in rupees and paise.');
    if (!replaced.length && !refused.length && !money && !input.closeRest) throw new BadRequestException('Say what came: new goods, money, or goods the supplier did not accept.');
    await withSerializableRetry(() => this.prisma.$transaction(async (tx: any) => {
      const row = await this.openTx(tx, input.id);
      const settlements: any[] = Array.isArray(row.metadata?.settlements) ? row.metadata.settlements : [];
      if (settlements.some((entry) => entry.key === key)) return;
      if (row.status !== 'sent') throw new BadRequestException(row.status === 'set_aside' ? `${row.returnNumber} is not sent yet. Send the goods first.` : `${row.returnNumber} is already ${row.status}.`);
      // Tax and freight can come on top of the cost, but twice the cost is a slip of the finger.
      const open = row.lines.filter((line: any) => lineState(line).left > 0);
      if (money && open.every((line: any) => n(line.unitCost) > 0) && paise(row.settledAmount) + paise(money) > 2 * this.valuePaise(open, (line) => lineState(line).left)) {
        throw new BadRequestException(`This is far more than the goods still with ${row.vendorName} are worth. Check the amount. Nothing was saved.`);
      }
      const now = new Date();
      const lineBy = new Map<string, any>(row.lines.map((line: any) => [line.id, line]));
      const take = (entry: any, what: string) => {
        const line = lineBy.get(String(entry.lineId || ''));
        if (!line) throw new BadRequestException('One line does not belong to this return. Refresh the page.');
        const { base, slabs } = typedStone(line.product, entry.quantity, `${line.sku} ${what}`, { slabs: entry.slabs });
        const { left } = lineState(line);
        if (base > left) throw new BadRequestException(`${line.sku}: only ${stockText(line.product, left)} is still with ${row.vendorName}.`);
        return { line, base, slabs };
      };
      const lost = new Map<any, number>(); const words: string[] = []; const gained = new Set<string>(); let receipt: any = null;
      for (const entry of replaced) {
        const { line, base, slabs } = take(entry, 'new goods');
        receipt = receipt || await this.receiptTx(tx, row, now, actorUserId);
        await this.newBatchTx(tx, { row, line, base, slabs, entry, receipt, now, actorUserId });
        line.replacedQuantity = n(line.replacedQuantity) + base; gained.add(line.productId);
        await tx.supplierReturnLine.update({ where: { id: line.id }, data: { replacedQuantity: line.replacedQuantity } });
        words.push(`${stockText(line.product, base)} of ${line.sku} replaced on ${receipt.grnNumber}`);
      }
      for (const [index, entry] of refused.entries()) {
        if (!['back', 'write_off'].includes(String(entry.action || ''))) throw new BadRequestException('Say if the goods came back or are written off.');
        const { line, base } = take(entry, 'not accepted'); const back = entry.action === 'back';
        const field = back ? 'backQuantity' : 'writtenOffQuantity';
        // Goods on hold for a reason of their own go back on hold. Those held only by their godown come back the way it stands now.
        const held = back && line.takenFrom === 'hold' ? Math.min(base, Math.max(0, n(line.quantity) - n(line.metadata?.flagHeld) - n(line.metadata?.heldBack))) : 0;
        line.metadata = { ...(line.metadata || {}), [field]: n(line.metadata?.[field]) + base, ...(held ? { heldBack: n(line.metadata?.heldBack) + held } : {}) };
        if (!back) lost.set(line, n(lost.get(line)) + base);
        await tx.supplierReturnLine.update({ where: { id: line.id }, data: { metadata: line.metadata } });
        if (back) {
          const bucket = line.takenFrom;
          await applyLotStockPostingTx(tx, {
            productId: line.productId, lotId: line.lotId, locationId: line.locationId, idempotencyKey: `supplier-return:${row.id}:${line.id}:back:${key}:${index}`, type: BACK_FROM_SUPPLIER, direction: 'in',
            quantity: base, onHandDelta: base, ...(bucket === 'damaged' ? { damagedDelta: base } : held ? { holdDelta: held } : {}),
            reason: `${row.vendorName} did not accept ${row.returnNumber}`, createdBy: actorUserId, referenceType: 'SupplierReturn', referenceId: row.id, sourceDocumentNo: row.returnNumber, unitCost: n(line.unitCost), effectiveAt: now,
          });
          if (bucket === 'available' || (bucket === 'hold' && held < base)) gained.add(line.productId);
        }
        words.push(`${stockText(line.product, base)} of ${line.sku} not accepted, ${back ? 'back in stock' : 'written off'}`);
      }
      if (money) words.push(`Rs ${money.toLocaleString('en-IN', { minimumFractionDigits: 2 })} received`);
      const settledAmount = (paise(row.settledAmount) + paise(money)) / 100;
      const states = row.lines.map(lineState); const left = states.reduce((sum: number, state: any) => sum + state.left, 0);
      const leftPaise = this.valuePaise(row.lines, (line) => lineState(line).left);
      // Money that covers what is left settles it; less than that settles it only when staff say so.
      const covered = left > 0 && leftPaise > 0 && paise(settledAmount) >= leftPaise;
      if (input.closeRest && left > 0 && !settledAmount && !clean(input.supplierNote)) throw new BadRequestException('Nothing came for the goods that are left. Write what the supplier said before closing it.');
      const settled = left === 0 || covered || Boolean(input.closeRest);
      // Closed with goods still there and no money that covers them: they are gone as well.
      if (settled && !covered) for (const line of row.lines) { const rest = lineState(line).left; if (rest) lost.set(line, n(lost.get(line)) + rest); }
      await this.stoneLossTx(tx, lost, now, actorRole);
      const total = (field: 'replaced' | 'back' | 'writtenOff') => states.reduce((sum: number, state: any) => sum + state[field], 0);
      const ways = [total('replaced') > 0, settledAmount > 0, total('back') + total('writtenOff') > 0 || (settled && left > 0 && !settledAmount)];
      const outcome = !settled ? null : ways.filter(Boolean).length > 1 ? 'part' : ways[0] ? (left > 0 ? 'part' : 'replaced') : ways[1] ? 'money_back' : 'refused';
      const note = clean(input.supplierNote, 1000);
      await tx.supplierReturn.update({
        where: { id: row.id },
        data: {
          settledAmount, ...(note ? { supplierNote: [row.supplierNote, note].filter(Boolean).join('\n') } : {}), ...(settled ? { status: 'settled', outcome, settledAt: now, settledBy: actorUserId } : {}),
          metadata: { ...(row.metadata || {}), settlements: [...settlements, { key, at: now.toISOString(), by: actorUserId, text: words.join('; ') || 'Closed', money, note, goodsReceiptId: receipt?.id || null, goodsReceiptNumber: receipt?.grnNumber || null }] }, updatedAt: now,
        },
      });
      await this.auditTx(tx, actorUserId, 'settle', row.id, `${row.returnNumber}: ${words.join('; ') || 'closed'}${settled ? '. Settled' : '. Still open'}`, { money, settled, outcome, note, goodsReceiptId: receipt?.id || null });
      if (receipt) await this.auditTx(tx, actorUserId, 'grn', receipt.id, `Posted ${receipt.grnNumber}: replacement from ${row.vendorName} for ${row.returnNumber}`, { supplierReturnId: row.id });
      if (gained.size) await fillBackordersForProductsTx(tx, Array.from(gained), { actorUserId, source: 'goods_receipt', sourceDocumentNo: receipt?.grnNumber || row.returnNumber });
    }, { isolationLevel: 'Serializable', timeout: 30000 }), 4, RETRY);
  }

  /** Stone that will not come back counts towards the wastage limit of its batch, with counts and corrections. */
  private async stoneLossTx(tx: any, lost: Map<any, number>, now: Date, actorRole?: string) {
    const stone = Array.from(lost.entries()).filter(([line]) => isAreaStock(line.product));
    const batches = new Map<string, { lotId: string; locationId: string; sku: string; quantity: number }>();
    for (const [line, quantity] of stone) {
      const key = `${line.lotId}:${line.locationId}`;
      batches.set(key, { lotId: line.lotId, locationId: line.locationId, sku: line.sku, quantity: n(batches.get(key)?.quantity) + quantity });
    }
    let ownerApproved = false;
    for (const batch of batches.values()) ownerApproved = await allowStoneLossTx(tx, batch, actorRole, 'write it off or close this return');
    for (const [line, quantity] of stone) {
      line.metadata = { ...(line.metadata || {}), stoneLost: [...(line.metadata?.stoneLost || []), { quantity, at: now.toISOString(), ownerApproved }] };
      await tx.supplierReturnLine.update({ where: { id: line.id }, data: { metadata: line.metadata } });
    }
  }

  private async receiptTx(tx: any, row: any, now: Date, actorUserId: string) {
    await assertInventoryPeriodOpenTx(tx, now);
    const grnNumber = await nextDocumentNumber(tx, 'goods_receipt', 'GRN', now, {
      existingNumbers: async (prefix) => (await tx.goodsReceiptNote.findMany({ where: { grnNumber: { startsWith: prefix } }, select: { grnNumber: true } })).map((note: any) => note.grnNumber),
    });
    return tx.goodsReceiptNote.create({ data: {
      id: ulid(), grnNumber, vendorId: row.vendorId, vendorName: row.vendorName, receivedDate: now, receivedBy: actorUserId, status: 'posted',
      notes: `Replacement for supplier return ${row.returnNumber}`, metadata: { supplierReturnId: row.id, returnNumber: row.returnNumber }, updatedAt: now,
    } });
  }

  /** The new goods: a normal batch at the cost of the ones sent back, on a goods receipt that names the return. */
  private async newBatchTx(tx: any, { row, line, base, slabs, entry, receipt, now, actorUserId }: any) {
    const location = await tx.stockLocation.findUnique({ where: { id: String(entry.locationId || line.locationId) } });
    if (!location || location.status !== 'active' || String(location.type || '').toLowerCase() === 'transit') throw new BadRequestException('Choose the godown the new goods came to.');
    const tile = String(line.product.category || '').trim().toLowerCase() === 'tiles';
    const shade = tile ? cleanShade(entry.shade) : null; const shadeNotMarked = tile && entry.shadeNotMarked === true;
    if (tile && !shade && !shadeNotMarked) throw new BadRequestException(`${line.sku}: write the shade from the box, or choose "No shade on the box".`);
    if (shade && shadeNotMarked) throw new BadRequestException(`${line.sku}: write the shade or choose "No shade on the box", not both.`);
    const unitCost = n(line.unitCost); const metadata = { supplierReturnId: row.id, supplierReturnLineId: line.id, costSource: 'supplier_return_replacement' };
    const number = (await tx.goodsReceiptLine.count({ where: { goodsReceiptNoteId: receipt.id } })) + 1;
    const receiptLine = await tx.goodsReceiptLine.create({ data: {
      id: ulid(), goodsReceiptNoteId: receipt.id, productId: line.productId, sku: line.sku, name: line.name, orderedQuantity: base, receivedQuantity: base, acceptedQuantity: base, damagedQuantity: 0,
      location: location.name, unitCost, costStatus: unitCost > 0 ? 'complete' : 'pending', metadata: { ...metadata, locationId: location.id },
    } });
    const lot = await tx.inventoryLot.create({ data: {
      id: ulid(), lotNumber: `${receipt.grnNumber}-${String(number).padStart(3, '0')}`, productId: line.productId, sourceType: 'manual_grn', sourceId: receipt.id, sourceLineId: receiptLine.id,
      supplierBatch: clean(entry.supplierBatch, 60) || null, qualityStatus: 'available', receivedAt: now, unitCost, costStatus: unitCost > 0 ? 'complete' : 'pending', status: 'active', shade, shadeNotMarked, slabs: slabs || undefined, attributes: { shade }, metadata, createdBy: actorUserId, updatedAt: now,
    } });
    await tx.goodsReceiptLine.update({ where: { id: receiptLine.id }, data: { lotId: lot.id } });
    await applyLotStockPostingTx(tx, {
      productId: line.productId, lotId: lot.id, locationId: location.id, idempotencyKey: `grn:${receipt.id}:${lot.id}`, type: 'grn_receipt', direction: 'in', quantity: base, onHandDelta: base,
      reason: `Replacement from ${row.vendorName} for ${row.returnNumber}`, createdBy: actorUserId, referenceType: 'GoodsReceiptNote', referenceId: receipt.id, sourceDocumentNo: receipt.grnNumber, unitCost, effectiveAt: now, metadata,
    });
  }

  // ---- Cancel ----

  /** Before sending only. Goods that were available become available again; damaged and held goods never moved. */
  async cancel(id: string, reasonInput: string, actorUserId: string) {
    await withSerializableRetry(() => this.prisma.$transaction(async (tx: any) => {
      const row = await this.openTx(tx, id);
      if (row.status === 'cancelled') return;
      if (row.status !== 'set_aside') throw new BadRequestException(`${row.returnNumber} has already left, so it cannot be cancelled. If the goods came back, record that the supplier did not accept them.`);
      const given = await readOptionalReason(tx, 'supplier_return', reasonInput);
      const released: string[] = [];
      for (const line of row.lines) {
        if (line.takenFrom !== 'available') continue;
        await applyLotStockPostingTx(tx, {
          productId: line.productId, lotId: line.lotId, locationId: line.locationId, idempotencyKey: `supplier-return:${row.id}:${line.id}:release`, type: 'supplier_return_release', direction: 'hold_release',
          quantity: line.quantity, holdDelta: -line.quantity, reason: `${row.returnNumber} cancelled`, createdBy: actorUserId, referenceType: 'SupplierReturn', referenceId: row.id, sourceDocumentNo: row.returnNumber,
        });
        released.push(line.productId);
      }
      const now = new Date();
      await tx.supplierReturn.update({ where: { id: row.id }, data: { status: 'cancelled', metadata: { ...(row.metadata || {}), cancelReason: given?.text || '', cancelledBy: actorUserId, cancelledAt: now.toISOString() }, updatedAt: now } });
      await this.auditTx(tx, actorUserId, 'cancel', row.id, `Cancelled ${row.returnNumber}; the goods are back where they were`, { reason: given?.text || '' });
      // At a godown that was kept out of stock and no longer is, these goods had stayed on hold for this return only.
      for (const locationId of new Set<string>(row.lines.filter((line: any) => bucketOf(line.takenFrom) === 'hold' && line.takenFrom !== 'available').map((line: any) => line.locationId))) {
        if (holdsAllFreeStock(await tx.stockLocation.findUnique({ where: { id: locationId } }))) continue;
        released.push(...(await syncExcludedLocationHoldsTx(tx, locationId, actorUserId, `supplier-return:${row.id}:flag`)).map((change) => change.productId));
      }
      if (released.length) await fillBackordersForProductsTx(tx, released, { actorUserId, source: 'stock_adjustment', sourceDocumentNo: row.returnNumber });
    }, { isolationLevel: 'Serializable', timeout: 30000 }), 4, RETRY);
  }

  // ---- Shared ----

  private async openTx(tx: any, id: string) {
    const row = await tx.supplierReturn.findUnique({ where: { id: String(id || '') }, include: this.include });
    if (!row) throw new NotFoundException('This supplier return was not found. Refresh the page.');
    const products = new Map((await tx.product.findMany({ where: { id: { in: row.lines.map((line: any) => line.productId) } } })).map((product: any) => [product.id, product]));
    const [costed] = await this.withCost(tx, [row]);
    return { ...row, lines: costed.lines.map((line: any) => ({ ...line, product: products.get(line.productId) || { sku: line.sku } })) };
  }

  private async auditTx(tx: any, actorUserId: string, action: string, entityId: string, summary: string, metadata: any) {
    const receipt = action === 'grn';
    await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: receipt ? 'grn.manual_post' : `supplier_return.${action}`, entityType: receipt ? 'GoodsReceiptNote' : 'SupplierReturn', entityId, summary, metadata: JSON.parse(JSON.stringify(metadata)) } });
  }

  private async tellTx(tx: any, targetRole: string, title: string, message: string, id: string, actorUserId: string) {
    const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { role: true } });
    if (actor?.role === targetRole) return;
    await tx.notification.create({ data: { id: ulid(), title, message, type: 'supplier_return', entityType: 'SupplierReturn', entityId: id, href: `/dashboard/supplier-returns?id=${id}`, targetRole, metadata: { supplierReturnId: id } } });
  }
}

