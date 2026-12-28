import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { PrismaService } from '../prisma/prisma.service';
import { inventoryTruthByProduct, zeroInventoryTruth } from '../common/inventory-truth';
import { AREA_BASE } from '@marble-park/pricing-contract/box-quantity';
import { ProductsService } from './products.service';

export type StoneItemInput = {
  id?: string; name: string; sku?: string; stoneType: string; category?: string; colour?: string; finish?: string; thicknessMm?: number | null;
  vendorId?: string | null; imageUrl?: string | null; mrp?: number | null; rate?: number | null; lowestRate?: number | null; hsnCode?: string; weightKg?: number | null;
  status?: string; reason?: string; expectedUpdatedAt?: string;
};

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

/**
 * The form shows and changes only the main photo. The others stay; without a main photo the next one takes its place.
 * Nothing is returned when the photo did not change.
 */
function withMainPhoto(media: any, url: string | null | undefined) {
  const entries: any[] = [media?.primaryUrl, ...(Array.isArray(media?.gallery) ? media.gallery : [])].filter(Boolean).map((entry) => (typeof entry === 'string' ? { url: entry } : entry));
  const main = media?.primaryUrl || entries[0]?.url || null;
  if (url === undefined || (url || null) === main) return undefined;
  const others = entries.filter((entry, index) => entry.url && entry.url !== main && entry.url !== url && entries.findIndex((other) => other.url === entry.url) === index);
  const gallery = [...(url ? [{ url }] : []), ...others];
  return gallery.length ? { primaryUrl: gallery[0].url, gallery, source: 'stone-register' } : {};
}

/** Granite, marble and other stone: the register under Master Data. Rates are per sq ft; units are never asked. */
@Injectable()
export class StoneItemsService {
  constructor(private prisma: PrismaService, private products: ProductsService) {}

  async page(args: { search?: string; stoneType?: string; status?: string; skip?: number; take?: number }) {
    const search = clean(args.search).slice(0, 80);
    const text = (key: string) => ({ [key]: { contains: search, mode: 'insensitive' } });
    const base: any = { baseUom: AREA_BASE };
    const where: any = {
      ...base,
      status: args.status === 'inactive' ? { not: 'active' } : 'active',
      ...(args.stoneType ? { stoneType: args.stoneType } : {}),
      ...(search ? { OR: ['name', 'sku', 'internalCode', 'finish', 'category'].map(text) } : {}),
    };
    const take = Math.max(1, Math.min(100, Math.trunc(Number(args.take || 40))));
    const skip = Math.max(0, Math.trunc(Number(args.skip || 0)));
    const [rows, total, active, inactive, all] = await Promise.all([
      this.prisma.product.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip, take }),
      this.prisma.product.count({ where }),
      this.prisma.product.count({ where: { ...base, status: 'active' } }),
      this.prisma.product.count({ where: { ...base, status: { not: 'active' } } }),
      this.prisma.product.findMany({ where: base, select: { id: true, defaultMrpInclusive: true } }),
    ]);
    const truth = await inventoryTruthByProduct(this.prisma, all.map((row) => row.id));
    const vendors = rows.length ? await this.prisma.productVendor.findMany({ where: { productId: { in: rows.map((row) => row.id) }, status: 'active' }, orderBy: [{ preferred: 'desc' }, { updatedAt: 'desc' }] }) : [];
    const two = (value: number) => Math.round(value * 100) / 100;
    const totals = all.reduce((sum, row) => {
      const stock = truth.get(row.id) || zeroInventoryTruth(row.id);
      return { onHand: sum.onHand + stock.onHand, available: sum.available + stock.available, stockValue: sum.stockValue + stock.onHandValue, valueAtMrp: sum.valueAtMrp + (stock.onHand / 100) * Number(row.defaultMrpInclusive || 0) };
    }, { onHand: 0, available: 0, stockValue: 0, valueAtMrp: 0 });
    return {
      items: rows.map((row) => {
        const stock = truth.get(row.id) || zeroInventoryTruth(row.id);
        const vendor = vendors.find((entry) => entry.productId === row.id);
        return { ...this.read(row), vendorId: vendor?.vendorId || null, vendorName: vendor?.vendorName || '', onHandSqft: stock.onHand / 100, availableSqft: stock.available / 100, reservedSqft: stock.reserved / 100, stockValue: two(stock.onHandValue), valueAtMrp: two((stock.onHand / 100) * Number(row.defaultMrpInclusive || 0)) };
      }),
      total, skip, take, hasNext: skip + rows.length < total,
      counts: { active, inactive },
      totals: { onHandSqft: totals.onHand / 100, availableSqft: totals.available / 100, stockValue: two(totals.stockValue), valueAtMrp: two(totals.valueAtMrp) },
    };
  }

  private read(row: any) {
    const money = (value: any) => (value == null ? null : Number(value));
    return {
      id: row.id, name: row.name, sku: row.sku, internalCode: row.internalCode, stoneType: row.stoneType, category: row.category, colour: String(row.sourceRefs?.stone?.colour || ''),
      finish: row.finish, thicknessMm: row.thicknessMm, media: row.media, mrp: money(row.defaultMrpInclusive), rate: money(row.defaultNrpInclusive), lowestRate: money(row.floorPriceInclusive),
      hsnCode: row.hsnCode || '', weightKg: money(row.weightKg), status: row.status, updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** A short code from the name when none is typed: "Black galaxy" becomes BLACK-GALAXY, then BLACK-GALAXY-2. */
  private async freeCode(name: string): Promise<string> {
    const stem = name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28) || 'STONE';
    const taken = new Set((await this.prisma.product.findMany({ where: { OR: [{ sku: { startsWith: stem } }, { internalCode: { startsWith: stem } }] }, select: { sku: true, internalCode: true } })).flatMap((row) => [row.sku, row.internalCode || '']));
    for (let number = 1; number < 1000; number += 1) {
      const code = number === 1 ? stem : `${stem}-${number}`;
      if (!taken.has(code)) return code;
    }
    throw new BadRequestException('Type a code for this item.');
  }

  async save(input: StoneItemInput, actorUserId: string, canPrice = true) {
    const name = clean(input.name);
    if (name.length < 2) throw new BadRequestException('Write the name of the stone.');
    const vendor = input.vendorId ? await this.prisma.vendor.findUnique({ where: { id: input.vendorId } }) : null;
    if (input.vendorId && (!vendor || vendor.status !== 'active')) throw new BadRequestException('Choose a supplier from the list.');
    const existing = input.id ? await this.prisma.product.findUnique({ where: { id: input.id } }) : null;
    if (input.id && (!existing || existing.baseUom !== AREA_BASE)) throw new NotFoundException('This stone item was not found. Refresh the page.');
    if (canPrice && !(Number(input.mrp) > 0)) throw new BadRequestException('Write the MRP per sq ft.');
    const priceSent = [[input.mrp, existing?.defaultMrpInclusive], [input.rate, existing?.defaultNrpInclusive ?? existing?.defaultMrpInclusive], [input.lowestRate, existing?.floorPriceInclusive]]
      .some(([sent, kept]) => Number(sent || 0) > 0 && Math.abs(Number(sent) - Number(kept || 0)) > 0.0001);
    if (!canPrice && priceSent) throw new ForbiddenException('Only people with the MRP Control Desk right can set or change a price. Save the stone without changing its price.');
    const media = withMainPhoto(existing?.media, input.imageUrl);
    const common: any = {
      name, category: clean(input.category) || 'Granite', finish: clean(input.finish), stoneType: input.stoneType, thicknessMm: input.thicknessMm ?? null, weightKg: input.weightKg ?? null,
      ...(canPrice ? { defaultMrpInclusive: input.mrp, defaultNrpInclusive: input.rate || input.mrp, floorPriceInclusive: input.lowestRate || null } : {}), hsnCode: clean(input.hsnCode), ...(media === undefined ? {} : { media }),
    };
    const product = existing
      ? await this.products.update(existing.id, { ...common, status: input.status || existing.status, mrpChangeReason: input.reason, expectedUpdatedAt: input.expectedUpdatedAt }, actorUserId, canPrice)
      : await this.products.create({ ...common, brand: '', sku: clean(input.sku) || await this.freeCode(name), mrpSource: 'MANUAL', taxClass: 'GST_18' }, actorUserId, canPrice);
    await this.prisma.$transaction(async (tx) => {
      const refs = product.sourceRefs && typeof product.sourceRefs === 'object' && !Array.isArray(product.sourceRefs) ? product.sourceRefs as any : {};
      if (input.colour !== undefined) await tx.product.update({ where: { id: product.id }, data: { sourceRefs: { ...refs, stone: { ...(refs.stone || {}), colour: clean(input.colour) } } } });
      if (input.vendorId === undefined) return;
      await tx.productVendor.updateMany({ where: { productId: product.id, ...(vendor ? { vendorId: { not: vendor.id } } : {}) }, data: { preferred: false, ...(vendor ? {} : { status: 'inactive' }), updatedAt: new Date() } });
      if (vendor) await tx.productVendor.upsert({
        where: { productId_vendorId: { productId: product.id, vendorId: vendor.id } },
        update: { vendorName: vendor.name, preferred: true, status: 'active', updatedAt: new Date() },
        create: { id: ulid(), productId: product.id, vendorId: vendor.id, vendorName: vendor.name, preferred: true, status: 'active', metadata: { source: 'stone_register' }, updatedAt: new Date() },
      });
    });
    return this.read(await this.prisma.product.findUniqueOrThrow({ where: { id: product.id } }));
  }
}
