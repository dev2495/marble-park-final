import { STONE_TYPES, STONE_UNITS } from '../common/stone';
import { boxFactor } from '@marble-park/pricing-contract/box-quantity';
import { chemicalUnit } from '../common/chemical-unit';
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { findProducts, productWordsWhere } from '../common/product-search';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { fillQuotesAfterPricing } from './fill-quotes';
import { ulid } from 'ulid';
import { highestNumber, nextDocumentNumber } from '../common/sequence';
import { StoredImageService } from '../assets/stored-image.service';
import { applyLotStockPostingTx } from '../common/lot-stock-posting';
import { fillBackordersTx } from '../common/backorder-fill';
import { tilePricingChoice } from '../common/tile-pricing-unit';
import { baseUnit, isAreaStock } from '../common/stock-units';
import { allowStoneLossTx } from '../operations/stone-count';
import { readCost, readQty, typedStock } from '../common/stone-view';
import { readOptionalReason, readReason, saveReasonUse } from '../reasons/reasons';
import { makeProductRegularTx, oneOffStockReadings, sweepSoldOutOneOffs } from '../common/one-off';

export interface CreateProductInput {
  stoneType?: string | null;
  thicknessMm?: number | null;
  weightKg?: number | null;
  sku: string;
  name: string;
  category: string;
  brand?: string;
  finish?: string;
  dimensions?: string;
  unit?: string;
  defaultMrpInclusive?: number;
  defaultNrpInclusive?: number;
  floorPriceInclusive?: number;
  priceRateBasis?: string;
  priceUom?: string;
  mrpSource?: string;
  pricingEffectiveFrom?: string;
  taxClass?: string;
  description?: string;
  status?: string;
  media?: any;
  internalCode?: string;
  materialId?: string;
  tileSizeId?: string;
  tileDesignId?: string;
  baseUom?: string;
  purchaseUom?: string;
  salesUom?: string;
  piecesPerPack?: number;
  coveragePerPack?: number;
  hsnCode?: string;
  allowLoose?: boolean;
  supplierAlias?: string;
}

export interface UpdateProductInput {
  stoneType?: string | null;
  thicknessMm?: number | null;
  weightKg?: number | null;
  name?: string;
  category?: string;
  brand?: string;
  finish?: string;
  dimensions?: string;
  unit?: string;
  defaultMrpInclusive?: number;
  defaultNrpInclusive?: number;
  floorPriceInclusive?: number;
  priceRateBasis?: string;
  priceUom?: string;
  mrpSource?: string;
  mrpChangeReason?: string;
  pricingEffectiveFrom?: string;
  taxClass?: string;
  description?: string;
  status?: string;
  media?: any;
  expectedUpdatedAt?: string;
  internalCode?: string;
  materialId?: string;
  tileSizeId?: string;
  tileDesignId?: string;
  baseUom?: string;
  purchaseUom?: string;
  salesUom?: string;
  piecesPerPack?: number;
  coveragePerPack?: number;
  hsnCode?: string;
  allowLoose?: boolean;
  supplierAlias?: string;
}

@Injectable()
export class ProductsService {
  constructor(private prisma: PrismaService, private storedImages: StoredImageService, private moduleRef?: ModuleRef) {}

  async findAll(args?: { search?: string; category?: string; take?: number; skip?: number; includeInactive?: boolean }) {
    const base: any = args?.includeInactive ? {} : { status: 'active' };
    if (args?.category) base.category = args.category;
    const take = Math.min(Math.max(Number(args?.take || 60), 1), 200);
    const skip = Math.max(Number(args?.skip || 0), 0);
    const find = (page: { where: any; skip: number; take: number }) => this.prisma.product.findMany({ ...page, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
    const search = String(args?.search || '').trim().slice(0, 200);
    if (!search) return find({ where: base, skip, take });
    return findProducts(find, (where) => this.prisma.product.count({ where }), {
      base, query: search, skip, take,
      phrase: [
        { name: { contains: search, mode: 'insensitive' } },
        { sku: { contains: search, mode: 'insensitive' } },
        { internalCode: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
        // The search box also promises finish and size.
        { finish: { contains: search, mode: 'insensitive' } },
        { dimensions: { contains: search, mode: 'insensitive' } },
        { category: { contains: search, mode: 'insensitive' } },
        { aliases: { some: { normalizedValue: { contains: search.toUpperCase() }, status: 'active' } } },
      ],
    });
  }

  async findById(id: string) {
    const product = await this.prisma.product.findUnique({ where: { id } });
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  async findByIds(ids: string[]) {
    const uniqueIds = Array.from(new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean)));
    if (!uniqueIds.length) return [];
    if (uniqueIds.length > 250) throw new BadRequestException('Select at most 250 Product Master items');
    const products = await this.prisma.product.findMany({ where: { id: { in: uniqueIds }, status: 'active' } });
    const byId = new Map(products.map((product: any) => [product.id, product]));
    return uniqueIds.map((id) => byId.get(id)).filter(Boolean);
  }

  async findBySku(sku: string) {
    return this.prisma.product.findUnique({ where: { sku: this.normalizeSku(sku) } });
  }

  /** Granite, marble and other stone: its units are fixed (sold by the sq ft, stocked in hundredths), whatever the screen sends. */
  private stoneInput(data: any): { stoneType: string; thicknessMm: number | null } {
    const stoneType = String(data.stoneType || '').trim().toLowerCase();
    if (!(STONE_TYPES as readonly string[]).includes(stoneType)) throw new BadRequestException('Choose the kind of stone.');
    if (['tiles', 'chemicals'].includes(String(data.category || '').trim().toLowerCase())) throw new BadRequestException('Stone needs its own category, for example Granite. Tiles are sold by the box.');
    const thickness = data.thicknessMm == null || data.thicknessMm === '' ? null : Number(data.thicknessMm);
    if (thickness !== null && !(thickness > 0 && thickness <= 500)) throw new BadRequestException('Thickness is in mm, for example 18.');
    return { stoneType, thicknessMm: thickness };
  }

  /** Weight of one selling unit in kg, or null when it is not known. */
  private weightInput(value: unknown): number | null {
    if (value === undefined || value === null || value === '') return null;
    const weight = Number(value);
    if (!(weight > 0 && weight <= 5000)) throw new BadRequestException('Weight is in kg for one unit sold, for example 28.5 for a box.');
    return Math.round(weight * 1000) / 1000;
  }

  /** `canPrice: false`: the item is saved without a price and waits on the MRP Control Desk for someone with that right. */
  async create(input: CreateProductInput, actorUserId?: string, canPrice = true): Promise<any> {
    if (!canPrice && [input.defaultMrpInclusive, input.defaultNrpInclusive, input.floorPriceInclusive].some((value) => Number(value || 0) > 0)) {
      throw new ForbiddenException('Only people with the MRP Control Desk right can set a price. Save the item without one; it then waits on the MRP Control Desk.');
    }
    const stone = input.stoneType ? this.stoneInput(input) : null;
    const data: CreateProductInput = stone ? { ...input, ...STONE_UNITS } : input;
    if (!stone && [data.unit, data.baseUom, data.purchaseUom, data.salesUom].some((unit) => String(unit || '').trim().toUpperCase() === 'SQFT100')) {
      throw new BadRequestException('Add granite and other stone on the Stone page under Master Data.');
    }
    const sku = this.normalizeSku(data.sku);
    const name = String(data.name || '').trim();
    const category = String(data.category || '').trim();
    const brand = String(data.brand || '').trim();
    const finish = String(data.finish || '').trim();
    const status = String(data.status || 'active').trim().toLowerCase();
    const tileDefaults = category.toLowerCase() === 'tiles';
    const chemicalDefaults = category.toLowerCase() === 'chemicals';
    const chemUnit = chemicalUnit(data.salesUom || data.unit);
    const tilePricing = tileDefaults ? tilePricingChoice(data.priceRateBasis, data.priceUom) : null;
    const defaults = this.validateSellingDefaults({
      ...data,
      ...(tilePricing || {}),
      ...(chemicalDefaults ? { priceRateBasis: 'BOX', priceUom: chemUnit } : {}),
    }, chemicalDefaults ? chemUnit : data.salesUom || data.unit, canPrice);
    if (!sku) throw new BadRequestException('SKU is required');
    if (!name) throw new BadRequestException('Product name is required');
    if (!category) throw new BadRequestException('Category is required');
    if (!['active', 'inactive', 'archived'].includes(status)) {
      throw new BadRequestException('Product status must be active, inactive, or archived');
    }

    const existing = await this.findBySku(sku);
    if (existing) {
      throw new BadRequestException('Product with this SKU already exists');
    }
    const [categoryMaster, brandMaster, finishMaster] = await Promise.all([
      this.ensureCategory(category), this.ensureBrand(brand), this.ensureFinish(finish),
    ]);
    const internalCode = this.normalizeInternalCode(data.internalCode || sku);
    const existingInternal = await this.prisma.product.findFirst({ where: { internalCode } });
    if (existingInternal) throw new BadRequestException('This internal product code is already assigned');
    await this.assertCodeAvailable(internalCode, '');
    const supplierAlias = String(data.supplierAlias || '').trim();
    const normalizedSupplierAlias = supplierAlias ? this.normalizeInternalCode(supplierAlias) : '';
    if (normalizedSupplierAlias && normalizedSupplierAlias !== internalCode) {
      await this.assertCodeAvailable(normalizedSupplierAlias, '');
    }
    const uoms = (chemicalDefaults
      ? [chemUnit, chemUnit, chemUnit]
      : [data.baseUom || (tileDefaults ? 'PC' : data.unit) || 'PC', data.purchaseUom || data.unit || (tileDefaults ? 'BOX' : 'PC'), data.salesUom || data.unit || (tileDefaults ? 'BOX' : 'PC')])
      .map((value) => String(value).trim().toUpperCase());
    const coveragePerPack = this.numberAtLeastZero(data.coveragePerPack || 0, 'Coverage per pack');
    if (tilePricing?.priceRateBasis === 'AREA' && coveragePerPack <= 0) {
      throw new BadRequestException('Area-priced tile needs positive SQFT coverage per pack');
    }
    const validUoms = await this.prisma.unitOfMeasure.count({ where: { code: { in: Array.from(new Set(uoms)) }, status: 'active' } });
    if (validUoms !== new Set(uoms).size) throw new BadRequestException('Base, purchase and sales UOM must use active UOM masters');
    const normalizedMedia = await this.normalizeMedia(data.media);
    return this.prisma.$transaction(async (tx) => {
      const product = await tx.product.create({
        data: {
          id: ulid(),
          sku,
          name,
          category,
          brand,
          finish,
          dimensions: String(data.dimensions || '').trim(),
          // Stock reads `unit`, prices read `purchaseUom`: for a tile the two are one choice, here as in update().
          unit: chemicalDefaults ? chemUnit : tileDefaults ? uoms[1] : String(data.unit || uoms[1]).trim().toUpperCase() || uoms[1],
          tags: [],
          sellPrice: 0,
          floorPrice: 0,
          costPrice: 0,
          mrp: defaults.defaultMrpInclusive,
          mrpRateBasis: defaults.priceRateBasis,
          defaultMrpInclusive: defaults.defaultMrpInclusive,
          defaultNrpInclusive: defaults.defaultNrpInclusive,
          floorPriceInclusive: defaults.floorPriceInclusive,
          priceRateBasis: defaults.priceRateBasis,
          priceUom: defaults.priceUom,
          mrpSource: defaults.mrpSource,
          mrpVerifiedAt: defaults.defaultMrpInclusive === null ? null : new Date(),
          mrpVerifiedById: defaults.defaultMrpInclusive === null ? null : actorUserId || 'system',
          pricingEffectiveFrom: defaults.pricingEffectiveFrom,
          pricingVersion: 'unified_retail_v1',
          taxClass: data.taxClass || 'GST_18',
          status,
          media: normalizedMedia,
          sourceRefs: {},
          description: data.description || '',
          internalCode,
          categoryId: categoryMaster?.id || null,
          brandId: brandMaster?.id || null,
          finishId: finishMaster?.id || null,
          materialId: data.materialId || null,
          tileSizeId: data.tileSizeId || null,
          tileDesignId: data.tileDesignId || null,
          baseUom: uoms[0], purchaseUom: uoms[1], salesUom: uoms[2],
          piecesPerPack: chemicalDefaults ? 1 : Math.max(1, Math.trunc(Number(data.piecesPerPack || 1))),
          coveragePerPack: chemicalDefaults ? 0 : coveragePerPack,
          hsnCode: String(data.hsnCode || '').trim() || null,
          trackLots: true, allowLoose: chemicalDefaults ? chemUnit === 'KG' : Boolean(data.allowLoose),
          stoneType: stone?.stoneType || null, thicknessMm: stone ? stone.thicknessMm : data.thicknessMm ?? null, weightKg: this.weightInput(data.weightKg),
          updatedAt: new Date(),
        } as any,
      });
      await tx.inventoryBalance.create({
        data: {
          id: ulid(),
          productId: product.id,
          onHand: 0,
          available: 0,
          reserved: 0,
          damaged: 0,
          hold: 0,
          // Stone levels are kept in hundredths of a sq ft: warn at 50 sq ft until someone sets another level.
          ...(stone ? { lowStockThreshold: 5000 } : {}),
          updatedAt: new Date(),
        } as any,
      });
      await tx.productAlias.create({
        data: { id: ulid(), productId: product.id, type: 'internal_code', value: internalCode,
          normalizedValue: internalCode, status: 'active', isPrimary: true, metadata: {}, updatedAt: new Date() },
      });
      if (normalizedSupplierAlias && normalizedSupplierAlias !== internalCode) {
        await tx.productAlias.create({
          data: {
            id: ulid(), productId: product.id, type: 'supplier_sku', value: supplierAlias,
            normalizedValue: normalizedSupplierAlias, status: 'active', isPrimary: false,
            metadata: { source: 'tile_variant' }, updatedAt: new Date(),
          },
        });
      }
      if (defaults.defaultMrpInclusive !== null) await tx.productMrpHistory.create({
        data: {
          id: ulid(),
          productId: product.id,
          previousMrpInclusive: null,
          newMrpInclusive: product.defaultMrpInclusive!,
          priceRateBasis: product.priceRateBasis || this.basisForUom(product.priceUom || product.salesUom),
          priceUom: product.priceUom || product.salesUom || product.unit || 'PC',
          source: product.mrpSource,
          reason: 'Initial MRP at SKU creation',
          changedById: actorUserId || 'system',
          effectiveFrom: product.pricingEffectiveFrom,
          metadata: { changeKind: 'initial', sku: product.sku },
        },
      });
      await tx.auditEvent.create({
        data: {
          id: ulid(),
          actorUserId: actorUserId || 'system',
          action: 'product.create',
          entityType: 'Product',
          entityId: product.id,
          summary: `Created product ${product.internalCode || product.sku} (${product.sku})`,
          metadata: { sku: product.sku, internalCode: product.internalCode, name: product.name, supplierAlias: supplierAlias || null, defaultMrpInclusive: product.defaultMrpInclusive, defaultNrpInclusive: product.defaultNrpInclusive, floorPriceInclusive: product.floorPriceInclusive, priceRateBasis: product.priceRateBasis, priceUom: product.priceUom },
        },
      });
      return product;
    });
  }

  /**
   * Item staff may correct a name or a pack; the price of an item already on sale belongs to people with the
   * MRP Control Desk right. The forms send the whole item, so an unchanged price passes and is left untouched.
   */
  private withoutPriceChange(current: any, data: any) {
    const amount = (value: unknown) => value === null || value === undefined || value === '' ? null : Number(value);
    const differs = (sent: unknown, kept: unknown) => {
      if (sent === undefined) return false;
      const left = amount(sent); const right = amount(kept);
      return left === null || right === null ? left !== right : Math.abs(left - right) > 0.0001;
    };
    const mrp = current.defaultMrpInclusive;
    const word = (value: unknown) => String(value || '').trim().toUpperCase();
    const changed = differs(data.defaultMrpInclusive, mrp)
      // A blank NRP means "same as MRP", and some forms write that out.
      || (differs(data.defaultNrpInclusive, current.defaultNrpInclusive) && !(current.defaultNrpInclusive == null && !differs(data.defaultNrpInclusive, mrp)))
      || differs(data.floorPriceInclusive, current.floorPriceInclusive)
      || Boolean(data.priceRateBasis && current.priceRateBasis && word(data.priceRateBasis) !== word(current.priceRateBasis))
      || Boolean(data.priceUom && current.priceUom && word(data.priceUom) !== word(current.priceUom));
    if (changed) throw new ForbiddenException('Only people with the MRP Control Desk right can change a price. Ask the owner, or save the item without changing its price.');
    return {
      ...data, defaultMrpInclusive: undefined, defaultNrpInclusive: undefined, floorPriceInclusive: undefined, priceRateBasis: undefined, priceUom: undefined,
      mrpSource: undefined, mrpChangeReason: undefined, pricingEffectiveFrom: undefined,
    };
  }

  /** `canPrice: false`: the person may edit the item but not its price. */
  async update(id: string, input: UpdateProductInput, actorUserId?: string, canPrice = true): Promise<any> {
    const current = await this.findById(id);
    let data: UpdateProductInput = canPrice ? input : this.withoutPriceChange(current, input);
    const wasStone = isAreaStock(current);
    if (wasStone && input.stoneType === null) throw new BadRequestException('A stone item stays a stone item. Switch it off and add a new one instead.');
    if (!wasStone && [data.unit, data.baseUom].some((unit) => String(unit || '').trim().toUpperCase() === 'SQFT100')) throw new BadRequestException('Add granite and other stone on the Stone page under Master Data.');
    if (!wasStone && input.stoneType) throw new BadRequestException('This item is stocked in another unit. Add the stone as a new item.');
    // Its units never change; a price is always per sq ft.
    if (wasStone) data = { ...data, unit: undefined, baseUom: undefined, purchaseUom: undefined, salesUom: undefined, piecesPerPack: undefined, coveragePerPack: undefined, allowLoose: undefined, priceRateBasis: undefined, priceUom: undefined } as UpdateProductInput;
    const expectedUpdatedAt = data.expectedUpdatedAt ? new Date(data.expectedUpdatedAt) : null;
    if (data.expectedUpdatedAt && (!expectedUpdatedAt || !Number.isFinite(expectedUpdatedAt.getTime()) || current.updatedAt.getTime() !== expectedUpdatedAt.getTime())) {
      throw new BadRequestException('This product was changed by another user. Refresh it before saving your changes.');
    }

    const update: any = {};
    const currentMrp = current.defaultMrpInclusive == null ? null : Number(current.defaultMrpInclusive);
    for (const key of ['name', 'category', 'brand', 'finish', 'dimensions', 'unit', 'taxClass', 'description', 'status']) {
      if ((data as any)[key] !== undefined) update[key] = String((data as any)[key] || '').trim();
    }
    if (update.unit !== undefined) update.unit = update.unit.toUpperCase() || 'PC';
    if (data.weightKg !== undefined) update.weightKg = this.weightInput(data.weightKg);
    if (wasStone && (data.stoneType !== undefined || data.thicknessMm !== undefined || data.category !== undefined)) {
      Object.assign(update, this.stoneInput({ stoneType: data.stoneType ?? current.stoneType, thicknessMm: data.thicknessMm === undefined ? current.thicknessMm : data.thicknessMm, category: data.category ?? current.category }));
    } else if (data.thicknessMm !== undefined) update.thicknessMm = data.thicknessMm;
    if (update.name !== undefined && !update.name) throw new BadRequestException('Product name is required');
    if (update.category !== undefined && !update.category) throw new BadRequestException('Category is required');
    if (update.status !== undefined && !['active', 'inactive', 'archived'].includes(update.status)) {
      throw new BadRequestException('Product status must be active, inactive, or archived');
    }
    const finalCategory = String(data.category === undefined ? current.category : data.category).trim().toLowerCase();
    const isTile = finalCategory === 'tiles';
    const isChemical = finalCategory === 'chemicals';
    // A chemical is sold per KG or per BAG; keep the current unit unless one is sent.
    const chemUnit = chemicalUnit(data.unit ?? data.salesUom, chemicalUnit(current.unit));
    const chemicalUnitChanged = isChemical && String(current.category || '').trim().toLowerCase() === 'chemicals' && chemicalUnit(current.unit) !== chemUnit;
    if (chemicalUnitChanged) {
      if (data.defaultMrpInclusive === undefined || data.defaultMrpInclusive === null) {
        throw new BadRequestException(`Changing this chemical from ${chemicalUnit(current.unit)} to ${chemUnit} needs its MRP per ${chemUnit}.`);
      }
      const stocked = await (this.prisma as any).inventoryLot.count({ where: { productId: id } });
      if (stocked > 0) {
        throw new BadRequestException(`This chemical already has stock counted in ${chemicalUnit(current.unit)}. Add a new SKU for the ${chemUnit} pack instead of changing this one.`);
      }
    }
    const pricingTouched = ['defaultMrpInclusive', 'defaultNrpInclusive', 'floorPriceInclusive', 'priceRateBasis', 'priceUom', 'mrpSource', 'pricingEffectiveFrom']
      .some((key) => (data as any)[key] !== undefined);
    const tilePricing = isTile && pricingTouched
      ? tilePricingChoice(data.priceRateBasis, data.priceUom, current.priceRateBasis, current.priceUom)
      : null;
    const rateUnitChanged = Boolean(tilePricing && (data.priceRateBasis !== undefined || data.priceUom !== undefined) && (
      tilePricing.priceRateBasis !== current.priceRateBasis || tilePricing.priceUom !== current.priceUom
    ));
    if (rateUnitChanged && (
      data.defaultMrpInclusive === undefined
      || (current.defaultNrpInclusive != null && data.defaultNrpInclusive === undefined)
      || (current.floorPriceInclusive != null && data.floorPriceInclusive === undefined)
    )) {
      throw new BadRequestException('Changing a tile price unit requires an explicit MRP, NRP, and floor price where set');
    }
    if (pricingTouched) {
      if (data.defaultMrpInclusive === null && current.defaultMrpInclusive != null) {
        throw new BadRequestException('MRP cannot be cleared after it is verified. Enter a replacement MRP or archive the SKU.');
      }
      const defaults = this.validateSellingDefaults({
        defaultMrpInclusive: data.defaultMrpInclusive === undefined ? current.defaultMrpInclusive : data.defaultMrpInclusive,
        defaultNrpInclusive: data.defaultNrpInclusive === undefined ? current.defaultNrpInclusive : data.defaultNrpInclusive,
        floorPriceInclusive: data.floorPriceInclusive === undefined ? current.floorPriceInclusive : data.floorPriceInclusive,
        priceRateBasis: tilePricing ? tilePricing.priceRateBasis : isChemical ? 'BOX' : data.priceRateBasis === undefined ? current.priceRateBasis : data.priceRateBasis,
        priceUom: tilePricing ? tilePricing.priceUom : isChemical ? chemUnit : data.priceUom === undefined ? current.priceUom : data.priceUom,
        mrpSource: data.mrpSource === undefined ? current.mrpSource : data.mrpSource,
        pricingEffectiveFrom: data.pricingEffectiveFrom === undefined ? current.pricingEffectiveFrom : data.pricingEffectiveFrom,
      }, data.salesUom || current.salesUom);
      Object.assign(update, defaults, {
        mrp: defaults.defaultMrpInclusive,
        mrpRateBasis: defaults.priceRateBasis,
        mrpVerifiedAt: defaults.defaultMrpInclusive === null ? null : new Date(),
        mrpVerifiedById: defaults.defaultMrpInclusive === null ? null : actorUserId || 'system',
        pricingVersion: 'unified_retail_v1',
      });
    }
    const nextMrp = update.defaultMrpInclusive === undefined
      ? currentMrp
      : update.defaultMrpInclusive == null ? null : Number(update.defaultMrpInclusive);
    const mrpChanged = nextMrp !== null && (currentMrp === null || Math.abs(nextMrp - currentMrp) > 0.0001);
    const priceRevision = mrpChanged || rateUnitChanged;
    const mrpReason = !priceRevision ? null : currentMrp === null
      ? await readOptionalReason(this.prisma, 'price_change', data.mrpChangeReason)
      : await readReason(this.prisma, 'price_change', data.mrpChangeReason, { min: 3, missing: 'Enter a short reason for changing an existing MRP or price unit. It will be kept in the SKU price history.' });
    const mrpChangeReason = mrpReason?.text || '';
    if (data.media !== undefined) update.media = await this.normalizeMedia(data.media);
    if (update.category) update.categoryId = (await this.ensureCategory(update.category))?.id || null;
    if (update.brand) update.brandId = (await this.ensureBrand(update.brand))?.id || null;
    if (update.finish) update.finishId = (await this.ensureFinish(update.finish))?.id || null;
    if (data.internalCode !== undefined) {
      const internalCode = this.normalizeInternalCode(data.internalCode);
      const duplicate = await this.prisma.product.findFirst({ where: { internalCode, id: { not: id } } });
      if (duplicate) throw new BadRequestException('This internal product code is already assigned');
      await this.assertCodeAvailable(internalCode, id);
      update.internalCode = internalCode;
    }
    for (const key of ['materialId', 'tileSizeId', 'tileDesignId']) if ((data as any)[key] !== undefined) update[key] = (data as any)[key] || null;
    for (const key of ['baseUom', 'purchaseUom', 'salesUom']) {
      if ((data as any)[key] !== undefined) update[key] = String((data as any)[key]).trim().toUpperCase();
    }
    // Stock and orders read `unit`, price and quotes read `purchaseUom`: for a tile the two are one choice and move together.
    if (isTile) {
      const unitBefore = String(current.unit || '').toUpperCase(); const boughtBefore = String(current.purchaseUom || '').toUpperCase();
      if (update.purchaseUom && update.purchaseUom !== boughtBefore) update.unit = update.purchaseUom;
      else if (update.unit && update.unit !== unitBefore) update.purchaseUom = update.unit;
    }
    if (data.piecesPerPack !== undefined) update.piecesPerPack = Math.max(1, Math.trunc(Number(data.piecesPerPack || 1)));
    if (data.coveragePerPack !== undefined) update.coveragePerPack = this.numberAtLeastZero(data.coveragePerPack, 'Coverage per pack');
    if (isTile && (pricingTouched || data.coveragePerPack !== undefined)
      && (tilePricing?.priceRateBasis || current.priceRateBasis) === 'AREA'
      && Number(update.coveragePerPack === undefined ? current.coveragePerPack : update.coveragePerPack) <= 0) {
      throw new BadRequestException('Area-priced tile needs positive SQFT coverage per pack');
    }
    if (data.hsnCode !== undefined) update.hsnCode = String(data.hsnCode || '').trim() || null;
    if (data.allowLoose !== undefined) update.allowLoose = Boolean(data.allowLoose);
    if (isChemical) {
      Object.assign(update, {
        unit: chemUnit,
        baseUom: chemUnit,
        purchaseUom: chemUnit,
        salesUom: chemUnit,
        piecesPerPack: 1,
        coveragePerPack: 0,
        allowLoose: chemUnit === 'KG',
        priceRateBasis: 'BOX',
        priceUom: chemUnit,
        mrpRateBasis: 'BOX',
      });
    }
    if (isTile && String(current.category || '').trim().toLowerCase() === 'tiles') await this.assertTileCountingMayChange(current, { ...current, ...update });
    const supplierAlias = data.supplierAlias === undefined ? undefined : String(data.supplierAlias || '').trim();
    const normalizedSupplierAlias = supplierAlias ? this.normalizeInternalCode(supplierAlias) : '';
    if (normalizedSupplierAlias && normalizedSupplierAlias !== current.internalCode) {
      await this.assertCodeAvailable(normalizedSupplierAlias, id);
    }
    const updatedAt = new Date();
    update.updatedAt = updatedAt;
    const saved = await this.prisma.$transaction(async (tx) => {
      const result = await tx.product.updateMany({
        where: expectedUpdatedAt ? { id, updatedAt: expectedUpdatedAt } : { id },
        data: update,
      });
      if (result.count !== 1) throw new BadRequestException('This product was changed by another user. Refresh it before saving your changes.');
      const product = await tx.product.findUniqueOrThrow({ where: { id } });
      if (data.internalCode !== undefined && product.internalCode) {
        await tx.productAlias.updateMany({ where: { productId: product.id, type: 'internal_code', status: 'active' }, data: { isPrimary: false, updatedAt: new Date() } });
        await tx.productAlias.upsert({
          where: { type_normalizedValue: { type: 'internal_code', normalizedValue: product.internalCode } },
          update: { productId: product.id, value: product.internalCode, status: 'active', isPrimary: true, updatedAt: new Date() },
          create: { id: ulid(), productId: product.id, type: 'internal_code', value: product.internalCode,
            normalizedValue: product.internalCode, status: 'active', isPrimary: true, metadata: {}, updatedAt: new Date() },
        });
      }
      if (normalizedSupplierAlias && normalizedSupplierAlias !== product.internalCode) {
        await tx.productAlias.upsert({
          where: { type_normalizedValue: { type: 'supplier_sku', normalizedValue: normalizedSupplierAlias } },
          update: { productId: product.id, value: supplierAlias || normalizedSupplierAlias, status: 'active', isPrimary: false, updatedAt: new Date() },
          create: {
            id: ulid(), productId: product.id, type: 'supplier_sku', value: supplierAlias || normalizedSupplierAlias,
            normalizedValue: normalizedSupplierAlias, status: 'active', isPrimary: false,
            metadata: { source: 'tile_variant' }, updatedAt: new Date(),
          },
        });
      }
      if (priceRevision && product.defaultMrpInclusive != null) {
        await tx.productMrpHistory.create({
          data: {
            id: ulid(),
            productId: product.id,
            previousMrpInclusive: current.defaultMrpInclusive,
            newMrpInclusive: product.defaultMrpInclusive,
            priceRateBasis: product.priceRateBasis || this.basisForUom(product.priceUom || product.salesUom),
            priceUom: product.priceUom || product.salesUom || product.unit || 'PC',
            source: product.mrpSource,
            reason: mrpChangeReason || 'Initial MRP verification',
            changedById: actorUserId || 'system',
            effectiveFrom: product.pricingEffectiveFrom,
            metadata: {
              changeKind: currentMrp === null ? 'initial_verification' : rateUnitChanged ? 'rate_unit_revision' : 'revision',
              sku: product.sku,
              previousPriceRateBasis: current.priceRateBasis,
              previousPriceUom: current.priceUom,
            },
          },
        });
        await saveReasonUse(tx, mrpReason, { entityType: 'Product', entityId: product.id, actorUserId: actorUserId || 'system', quantity: 1, unit: 'ITEM' });
      }
      await tx.auditEvent.create({
        data: {
          id: ulid(),
          actorUserId: actorUserId || 'system',
          action: 'product.update',
          entityType: 'Product',
          entityId: id,
          summary: `Updated product ${product.internalCode || product.sku} (${product.sku})`,
          metadata: { before: this.auditProduct(current), after: this.auditProduct(product), supplierAlias: supplierAlias || null, mrpChanged, rateUnitChanged, mrpChangeReason: priceRevision ? (mrpChangeReason || 'Initial MRP verification') : null },
        },
      });
      return product;
    });
    // Its first price: quotes that hold this item without a price take it now. Quotes that have one keep theirs.
    if (nextMrp !== null && nextMrp > 0 && !(Number(currentMrp) > 0)) await fillQuotesAfterPricing(this.moduleRef, [id], actorUserId);
    return saved;
  }

  async delete(id: string, actorUserId?: string) {
    const product = await this.findById(id);
    return this.prisma.$transaction(async (tx) => {
      const archived = await tx.product.update({
        where: { id },
        data: { status: 'archived', updatedAt: new Date() },
      });
      await tx.auditEvent.create({
        data: {
          id: ulid(),
          actorUserId: actorUserId || 'system',
          action: 'product.archive',
          entityType: 'Product',
          entityId: id,
          summary: `Archived product ${product.sku}`,
          metadata: { sku: product.sku, previousStatus: product.status },
        },
      });
      return archived;
    });
  }

  async getCategories() {
    const [masterCategories, productCategories] = await Promise.all([
      this.prisma.productCategory.findMany({
        where: { status: 'active' },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.product.findMany({
        select: { category: true },
        distinct: ['category'],
        orderBy: { category: 'asc' },
      }),
    ]);
    return Array.from(new Set([
      ...masterCategories.map((category) => category.name),
      ...productCategories.map((product) => product.category),
    ].filter(Boolean)));
  }

  async getBrands() {
    const [masterBrands, productBrands] = await Promise.all([
      this.prisma.productBrand.findMany({
        where: { status: 'active' },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.product.findMany({
        select: { brand: true },
        distinct: ['brand'],
        orderBy: { brand: 'asc' },
      }),
    ]);
    return Array.from(new Set([
      ...masterBrands.map((brand) => brand.name),
      ...productBrands.map((product) => product.brand),
    ].filter(Boolean)));
  }

  async getFinishes() {
    const [masterFinishes, productFinishes] = await Promise.all([
      this.prisma.productFinish.findMany({
        where: { status: 'active' },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.product.findMany({
        select: { finish: true },
        distinct: ['finish'],
        orderBy: { finish: 'asc' },
      }),
    ]);
    return Array.from(new Set([
      ...masterFinishes.map((finish) => finish.name),
      ...productFinishes.map((product) => product.finish),
    ].filter(Boolean)));
  }

  async getStats() {
    const [totalProducts, categories, brands, activeProducts] = await Promise.all([
      this.prisma.product.count(),
      this.prisma.product.groupBy({
        by: ['category'],
        _count: { _all: true },
        orderBy: { _count: { category: 'desc' } },
      } as any),
      this.prisma.product.groupBy({
        by: ['brand'],
        _count: { _all: true },
        orderBy: { _count: { brand: 'desc' } },
      } as any),
      this.prisma.product.count({ where: { status: 'active' } }),
    ]);

    return {
      totalProducts,
      activeProducts,
      totalCategories: categories.length,
      totalBrands: brands.length,
      categories: categories.map((row: any) => ({
        name: row.category,
        count: row._count._all,
      })),
      brands: brands.map((row: any) => ({
        name: row.brand,
        count: row._count._all,
      })),
    };
  }

  async getMasters() {
    const [categories, brands, finishes, materials, tileSizes, uoms, taxCodes] = await Promise.all([
      this.prisma.productCategory.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.productBrand.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.productFinish.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.productMaterial.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.tileSize.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      // The unit stone is stocked in is never chosen by hand.
      this.prisma.unitOfMeasure.findMany({ where: { status: 'active', code: { not: 'SQFT100' } }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }] }),
      this.prisma.taxCode.findMany({ where: { status: 'active' }, orderBy: [{ sortOrder: 'asc' }, { rate: 'asc' }] }),
    ]);
    return { categories, brands, finishes, materials, tileSizes, uoms, taxCodes };
  }

  async tileDesignsPage(args?: { search?: string; status?: string; readiness?: string; source?: string; sort?: string; skip?: number; take?: number }) {
    const where: any = {};
    if (args?.status && args.status !== 'all') where.status = args.status;
    const readiness = String(args?.readiness || 'all').trim().toLowerCase();
    if (readiness === 'awaiting_variant') {
      where.status = 'active';
      where.variants = { none: { status: { not: 'archived' } } };
    } else if (readiness === 'variant_ready') {
      where.variants = { some: { status: { not: 'archived' } } };
    }
    if (String(args?.source || '').trim().toLowerCase() === 'excel') {
      where.metadata = { path: ['source'], equals: 'tile-design-excel-import' };
    }
    const search = String(args?.search || '').trim();
    if (search) {
      const tokens = search.split(/\s+/).map((token) => token.trim()).filter(Boolean).slice(0, 8);
      const governedBrands = await this.prisma.productBrand.findMany({
        where: {
          status: 'active',
          OR: tokens.flatMap((token) => [
            { name: { contains: token, mode: 'insensitive' as const } },
            { code: { contains: token, mode: 'insensitive' as const } },
          ]),
        },
        select: { name: true, code: true },
      });
      where.AND = tokens.map((token) => {
        const tokenBrands = governedBrands
          .filter((brand) => [brand.name, brand.code || ''].some((value) => value.toLowerCase().includes(token.toLowerCase())))
          .map((brand) => brand.name);
        return { OR: [
          { designCode: { contains: token, mode: 'insensitive' } },
          { name: { contains: token, mode: 'insensitive' } },
          { brand: { contains: token, mode: 'insensitive' } },
          ...(tokenBrands.length ? [{ brand: { in: tokenBrands } }] : []),
          { collection: { contains: token, mode: 'insensitive' } },
          { surface: { contains: token, mode: 'insensitive' } },
          { colour: { contains: token, mode: 'insensitive' } },
          { variants: { some: { OR: [
            { sku: { contains: token, mode: 'insensitive' } },
            { internalCode: { contains: token, mode: 'insensitive' } },
            { name: { contains: token, mode: 'insensitive' } },
            { finish: { contains: token, mode: 'insensitive' } },
            { dimensions: { contains: token, mode: 'insensitive' } },
            { aliases: { some: { normalizedValue: { contains: token.toUpperCase() }, status: 'active' } } },
            { tileSizeMaster: { is: { OR: [
              { code: { contains: token, mode: 'insensitive' } },
              { name: { contains: token, mode: 'insensitive' } },
            ] } } },
          ] } } },
        ] };
      });
    }
    const take = Math.min(100, Math.max(1, Number(args?.take || 30)));
    const skip = Math.max(0, Number(args?.skip || 0));
    const orderBy: any = args?.sort === 'code_asc' ? [{ designCode: 'asc' }, { id: 'asc' }]
      : args?.sort === 'brand_asc' ? [{ brand: 'asc' }, { name: 'asc' }, { id: 'asc' }]
      : args?.sort === 'oldest' ? [{ createdAt: 'asc' }, { id: 'asc' }]
      : [{ updatedAt: 'desc' }, { id: 'desc' }];
    const [items, total] = await Promise.all([
      (this.prisma as any).tileDesign.findMany({
        where, orderBy, skip, take,
        include: {
          variants: {
            where: { status: { not: 'archived' } },
            orderBy: [{ tileSizeMaster: { sortOrder: 'asc' } }, { sku: 'asc' }],
            include: { tileSizeMaster: true, aliases: { where: { status: 'active' }, orderBy: { createdAt: 'asc' } } },
          },
        },
      }),
      (this.prisma as any).tileDesign.count({ where }),
    ]);
    return { items, total, skip, take, hasNext: skip + items.length < total };
  }

  async tileVariantsPage(args?: { search?: string; tileDesignId?: string; tileSizeId?: string; status?: string; sort?: string; skip?: number; take?: number }) {
    const where: any = { category: { equals: 'Tiles', mode: 'insensitive' } };
    if (args?.tileDesignId) where.tileDesignId = args.tileDesignId;
    if (args?.tileSizeId) where.tileSizeId = args.tileSizeId;
    if (args?.status && args.status !== 'all') where.status = args.status;
    const search = String(args?.search || '').trim();
    if (search) {
      const tokens = search.split(/\s+/).map((token) => token.trim()).filter(Boolean).slice(0, 8);
      where.AND = tokens.map((token) => ({ OR: [
        { sku: { contains: token, mode: 'insensitive' } },
        { internalCode: { contains: token, mode: 'insensitive' } },
        { name: { contains: token, mode: 'insensitive' } },
        { brand: { contains: token, mode: 'insensitive' } },
        { finish: { contains: token, mode: 'insensitive' } },
        { dimensions: { contains: token, mode: 'insensitive' } },
        { tileDesignMaster: { is: { OR: [
          { designCode: { contains: token, mode: 'insensitive' } },
          { name: { contains: token, mode: 'insensitive' } },
          { brand: { contains: token, mode: 'insensitive' } },
        ] } } },
        { tileSizeMaster: { is: { OR: [
          { code: { contains: token, mode: 'insensitive' } },
          { name: { contains: token, mode: 'insensitive' } },
        ] } } },
        { brandMaster: { is: { OR: [
          { name: { contains: token, mode: 'insensitive' } },
          { code: { contains: token, mode: 'insensitive' } },
        ] } } },
        { aliases: { some: { normalizedValue: { contains: token.toUpperCase() }, status: 'active' } } },
      ] }));
    }
    const take = Math.min(100, Math.max(1, Number(args?.take || 40)));
    const skip = Math.max(0, Number(args?.skip || 0));
    const orderBy: any = args?.sort === 'sku_asc' ? [{ sku: 'asc' }, { id: 'asc' }]
      : args?.sort === 'size_asc' ? [{ dimensions: 'asc' }, { sku: 'asc' }]
      : args?.sort === 'oldest' ? [{ createdAt: 'asc' }, { id: 'asc' }]
      : [{ updatedAt: 'desc' }, { id: 'desc' }];
    const [items, total] = await Promise.all([
      this.prisma.product.findMany({
        where, orderBy, skip, take,
        include: { tileDesignMaster: true, tileSizeMaster: true, aliases: { where: { status: 'active' }, orderBy: { createdAt: 'asc' } } },
      }),
      this.prisma.product.count({ where }),
    ]);
    return { items, total, skip, take, hasNext: skip + items.length < total };
  }

  async saveTileDesign(input: any, actorUserId: string) {
    const designCode = this.normalizeInternalCode(input.designCode);
    const name = String(input.name || '').trim();
    if (!designCode) throw new BadRequestException('Design code is required');
    if (!name) throw new BadRequestException('Design name is required');
    const status = String(input.status || 'active').trim().toLowerCase();
    if (!['active', 'inactive', 'archived'].includes(status)) throw new BadRequestException('Design status must be active, inactive, or archived');
    const existing = input.id ? await (this.prisma as any).tileDesign.findUnique({ where: { id: input.id } }) : null;
    if (input.id && !existing) throw new NotFoundException('Tile design not found');
    if (existing && existing.designCode !== designCode) {
      throw new BadRequestException('Design code is permanent after creation. Add a searchable variant alias for old or supplier codes.');
    }
    const duplicate = await (this.prisma as any).tileDesign.findFirst({ where: { designCode, ...(input.id ? { id: { not: input.id } } : {}) } });
    if (duplicate) throw new BadRequestException(`Design code ${designCode} is already used by ${duplicate.name}`);
    const requestedBrand = String(input.brand || '').trim();
    if (!requestedBrand) throw new BadRequestException('Select a brand from Brand Master');
    const brandMaster = await this.prisma.productBrand.findFirst({
      where: { name: { equals: requestedBrand, mode: 'insensitive' }, status: 'active' },
      select: { id: true, name: true, code: true },
    });
    if (!brandMaster) throw new BadRequestException('Choose an active brand from Brand Master');
    const media = input.media === undefined && existing ? existing.media : await this.normalizeMedia(input.media || {});
    const data: any = {
      designCode, name,
      brand: brandMaster.name,
      media,
      status,
      metadata: { ...(existing?.metadata || {}), ...(input.metadata || {}) },
      updatedAt: new Date(),
    };
    if (!existing) Object.assign(data, {
      collection: null, material: null, surface: null, style: null, colour: null, pattern: null,
      usage: [], origin: null, description: '', tags: [],
    });
    return this.prisma.$transaction(async (tx: any) => {
      const design = existing
        ? await tx.tileDesign.update({ where: { id: existing.id }, data })
        : await tx.tileDesign.create({ data: { id: ulid(), ...data } });
      const syncedImages = await this.syncDesignMediaToVariants(tx, design);
      const syncedVariants = await tx.product.updateMany({
        where: {
          tileDesignId: design.id,
          OR: [
            { brandId: null },
            { brandId: { not: brandMaster.id } },
            { brand: { not: brandMaster.name } },
          ],
        },
        data: { brand: brandMaster.name, brandId: brandMaster.id, updatedAt: new Date() },
      });
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: existing ? 'tile_design.update' : 'tile_design.create', entityType: 'TileDesign', entityId: design.id,
        summary: `${existing ? 'Updated' : 'Created'} tile design ${design.designCode}`, metadata: {
          before: existing || null,
          after: design,
          governedBrand: { id: brandMaster.id, name: brandMaster.name, code: brandMaster.code || null },
          syncedVariantCount: syncedVariants.count,
          syncedVariantImageCount: syncedImages,
        },
      } });
      if (syncedVariants.count > 0) {
        await tx.auditEvent.create({ data: {
          id: ulid(), actorUserId, action: 'tile_design.variant_brand_sync', entityType: 'TileDesign', entityId: design.id,
          summary: `Synced ${syncedVariants.count} variant brand${syncedVariants.count === 1 ? '' : 's'} for ${design.designCode}`,
          metadata: { brandId: brandMaster.id, brandName: brandMaster.name, brandCode: brandMaster.code || null, variantCount: syncedVariants.count },
        } });
      }
      return design;
    });
  }

  /**
   * Orders keep a tile's quantity in its selling unit and read the pieces from Product Master. Turning a box into
   * a piece, or changing the pieces in a box, would therefore change what those orders hold and what a return pays.
   */
  private async assertTileCountingMayChange(before: any, after: any) {
    if (boxFactor(before) === boxFactor(after)) return;
    const soldByBox = (product: any) => ['BOX', 'PACK', 'CARTON'].includes(String(product.unit || '').toUpperCase());
    if (soldByBox(before) !== soldByBox(after)) {
      const [balance, orders] = await Promise.all([
        this.prisma.inventoryBalance.findUnique({ where: { productId: before.id }, select: { onHand: true } }),
        this.prisma.salesOrderLine.count({ where: { productId: before.id, order: { status: { not: 'cancelled' } } } }),
      ]);
      if (Number(balance?.onHand || 0) > 0 || orders > 0) {
        throw new BadRequestException(`${before.sku} already has ${orders > 0 ? 'orders' : 'stock'}, so it cannot change between Box and Piece. Archive it and add a new SKU with the other unit.`);
      }
      return;
    }
    const lines = await this.prisma.salesOrderLine.findMany({
      where: { productId: before.id, order: { status: { notIn: ['cancelled', 'closed'] } } }, select: { status: true, orderedQuantity: true, deliveredQuantity: true },
    });
    const open = lines.filter((line) => line.status !== 'cancelled' && line.deliveredQuantity < line.orderedQuantity).length;
    if (open > 0) throw new BadRequestException(`${before.sku} is on ${open} open order line${open === 1 ? '' : 's'}, so the pieces in a box cannot change now. Finish those orders first, or add a new SKU for the new box.`);
  }

  async saveTileVariant(input: any, actorUserId: string, canPrice = true) {
    const [design, size] = await Promise.all([
      (this.prisma as any).tileDesign.findUnique({ where: { id: String(input.tileDesignId || '') } }),
      this.prisma.tileSize.findUnique({ where: { id: String(input.tileSizeId || '') } }),
    ]);
    if (!design || design.status !== 'active') throw new BadRequestException('Select an active tile design');
    if (!size || size.status !== 'active') throw new BadRequestException('Select an active tile size');
    const existing = input.id ? await this.findById(input.id) : null;
    if (existing && String(existing.category || '').toLowerCase() !== 'tiles') throw new BadRequestException('Only tile variants can be edited here');
    if (existing && existing.tileDesignId && existing.tileDesignId !== design.id) throw new BadRequestException('A variant cannot be moved to another design; archive it and create a new warehouse SKU');
    if (existing && existing.tileSizeId && existing.tileSizeId !== size.id) throw new BadRequestException('A variant size cannot change after creation; archive it and create a new warehouse SKU');
    const requestedFinish = String(input.finish || '').trim();
    if (!requestedFinish) throw new BadRequestException('Select a finish from Finish Master');
    const finishMaster = await this.prisma.productFinish.findFirst({
      where: { name: { equals: requestedFinish, mode: 'insensitive' }, status: 'active' },
      select: { name: true },
    });
    if (!finishMaster) throw new BadRequestException('Choose an active finish from Finish Master');
    const finish = finishMaster.name;
    const piecesPerPack = Math.max(1, Math.trunc(Number(input.piecesPerPack || size.pcsPerBox || 1)));
    const coveragePerPack = Number(size.areaPerPieceSqFt || 0) > 0 ? Number(size.areaPerPieceSqFt) * piecesPerPack : Number(size.areaPerBoxSqFt || 0);
    const tilePricing = tilePricingChoice(input.priceRateBasis, input.priceUom, existing?.priceRateBasis, existing?.priceUom);
    const generatedSku = [design.designCode, size.code || size.name, finish].map((value) => String(value || '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')).filter(Boolean).join('-').slice(0, 80);
    const sku = this.normalizeSku(input.sku || generatedSku);
    const internalCode = this.normalizeInternalCode(input.internalCode || sku);
    if (!existing) {
      const duplicatePair = await this.prisma.product.findFirst({ where: { tileDesignId: design.id, tileSizeId: size.id, finish: { equals: finish, mode: 'insensitive' }, status: { not: 'archived' } } });
      if (duplicatePair) throw new BadRequestException(`Variant already exists as ${duplicatePair.sku}`);
      return this.create({
        sku,
        internalCode,
        name: `${design.name} · ${size.name}${finish ? ` · ${finish}` : ''}`,
        category: 'Tiles',
        brand: design.brand || '',
        finish,
        dimensions: size.name,
        unit: String(input.purchaseUom || size.uom || 'BOX').toUpperCase(),
        defaultMrpInclusive: input.defaultMrpInclusive,
        defaultNrpInclusive: input.defaultNrpInclusive,
        floorPriceInclusive: input.floorPriceInclusive,
        ...tilePricing,
        mrpSource: input.mrpSource,
        pricingEffectiveFrom: input.pricingEffectiveFrom,
        status: input.status || 'active',
        description: design.description || '', media: this.inheritedVariantMedia(design),
        tileDesignId: design.id, tileSizeId: size.id,
        baseUom: 'PC', purchaseUom: String(input.purchaseUom || size.uom || 'BOX').toUpperCase(), salesUom: String(input.salesUom || size.uom || 'BOX').toUpperCase(),
        piecesPerPack, coveragePerPack, allowLoose: input.allowLoose === undefined ? true : Boolean(input.allowLoose), hsnCode: input.hsnCode,
        supplierAlias: input.alias,
      }, actorUserId, canPrice);
    }
    return this.update(existing.id, {
      name: `${design.name} · ${size.name}${finish ? ` · ${finish}` : ''}`,
      brand: design.brand || existing.brand,
      finish,
      dimensions: size.name,
      tileDesignId: design.id,
      tileSizeId: size.id,
      purchaseUom: input.purchaseUom || existing.purchaseUom,
      salesUom: input.salesUom || existing.salesUom,
      piecesPerPack,
      coveragePerPack,
      allowLoose: input.allowLoose === undefined ? existing.allowLoose : Boolean(input.allowLoose),
      hsnCode: input.hsnCode === undefined ? existing.hsnCode || undefined : input.hsnCode,
      defaultMrpInclusive: input.defaultMrpInclusive,
      defaultNrpInclusive: input.defaultNrpInclusive,
      floorPriceInclusive: input.floorPriceInclusive,
      ...tilePricing,
      mrpSource: input.mrpSource === undefined ? existing.mrpSource : input.mrpSource,
      mrpChangeReason: input.mrpChangeReason,
      pricingEffectiveFrom: input.pricingEffectiveFrom === undefined ? existing.pricingEffectiveFrom : input.pricingEffectiveFrom,
      expectedUpdatedAt: input.expectedUpdatedAt,
      status: input.status || existing.status,
      supplierAlias: input.alias,
    }, actorUserId, canPrice);
  }

  async displaySamples(args?: { productId?: string; locationId?: string; status?: string; take?: number }) {
    const where: any = {};
    if (args?.productId) where.productId = args.productId;
    if (args?.locationId) where.locationId = args.locationId;
    if (args?.status && args.status !== 'all') where.status = args.status;
    const rows = await this.prisma.displaySample.findMany({ where, include: { product: true }, orderBy: { createdAt: 'desc' }, take: Math.min(300, args?.take || 100) });
    const ids = rows.map((row) => row.id);
    const events = ids.length ? await (this.prisma as any).displaySampleEvent.findMany({ where: { displaySampleId: { in: ids } }, orderBy: { createdAt: 'desc' } }) : [];
    const bySample = new Map<string, any[]>();
    for (const event of events) bySample.set(event.displaySampleId, [...(bySample.get(event.displaySampleId) || []), event]);
    return rows.map((row) => ({ ...row, events: bySample.get(row.id) || [] }));
  }

  async displaySamplesPage(args?: { search?: string; locationId?: string; status?: string; sort?: string; skip?: number; take?: number }) {
    const where: any = {};
    if (args?.locationId) where.locationId = args.locationId;
    if (args?.status && args.status !== 'all') where.status = args.status;
    const search = String(args?.search || '').trim();
    if (search) where.OR = [
      { internalCode: { contains: search, mode: 'insensitive' } },
      { sampleNumber: { contains: search, mode: 'insensitive' } },
      { displayZone: { contains: search, mode: 'insensitive' } },
      { product: { is: { OR: [{ sku: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }, { internalCode: { contains: search, mode: 'insensitive' } }] } } },
      ...(productWordsWhere(search) ? [{ product: { is: productWordsWhere(search) } }] : []),
    ];
    const take = Math.min(100, Math.max(1, Number(args?.take || 30)));
    const skip = Math.max(0, Number(args?.skip || 0));
    const orderBy: any = args?.sort === 'code_asc' ? [{ internalCode: 'asc' }, { id: 'asc' }]
      : args?.sort === 'inspection_asc' ? [{ nextInspectionAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }]
      : args?.sort === 'oldest' ? [{ createdAt: 'asc' }, { id: 'asc' }]
      : [{ updatedAt: 'desc' }, { id: 'desc' }];
    const [items, total] = await Promise.all([
      this.prisma.displaySample.findMany({ where, include: { product: { include: { tileDesignMaster: true, tileSizeMaster: true } } }, orderBy, skip, take }),
      this.prisma.displaySample.count({ where }),
    ]);
    const ids = items.map((item) => item.id);
    const events = ids.length ? await (this.prisma as any).displaySampleEvent.findMany({ where: { displaySampleId: { in: ids } }, orderBy: { createdAt: 'desc' } }) : [];
    const bySample = new Map<string, any[]>();
    for (const event of events) bySample.set(event.displaySampleId, [...(bySample.get(event.displaySampleId) || []), event]);
    return { items: items.map((item) => ({ ...item, events: bySample.get(item.id) || [] })), total, skip, take, hasNext: skip + items.length < total };
  }

  async tileDesignStats() {
    const tileWhere = { status: 'active', category: { equals: 'Tiles', mode: 'insensitive' as const } };
    const [designs, products, displaySamples, awaitingFirstVariant, importedDesigns] = await Promise.all([
      (this.prisma as any).tileDesign.findMany({ where: { status: 'active' }, select: { media: true } }),
      this.prisma.product.findMany({ where: tileWhere, select: { internalCode: true, media: true } }),
      this.prisma.displaySample.count({ where: { status: 'active', product: tileWhere } }),
      (this.prisma as any).tileDesign.count({ where: { status: 'active', variants: { none: { status: { not: 'archived' } } } } }),
      (this.prisma as any).tileDesign.count({ where: { metadata: { path: ['source'], equals: 'tile-design-excel-import' } } }),
    ]);
    const hasImage = (media: any) => Boolean(media?.primaryUrl || media?.url || media?.imageUrl || (Array.isArray(media?.images) && media.images.length));
    return {
      designs: designs.length,
      variants: products.length,
      displaySamples,
      awaitingFirstVariant,
      variantReadyDesigns: Math.max(0, designs.length - awaitingFirstVariant),
      importedDesigns,
      missingImages: designs.filter((design: any) => !hasImage(design.media)).length,
      missingInternalCodes: products.filter((product) => !String(product.internalCode || '').trim()).length,
    };
  }

  static mediaHasImage(media: any) {
    if (!media || typeof media !== 'object') return false;
    const entries = Array.isArray(media.gallery) ? media.gallery : Array.isArray(media.images) ? media.images : [];
    return Boolean(media.primaryUrl || media.primaryImage || media.url || media.imageUrl || entries.some((entry: any) => (typeof entry === 'string' ? entry : entry?.url)));
  }

  private static thumbOf(media: any) {
    if (!ProductsService.mediaHasImage(media)) return null;
    const entries = Array.isArray(media.gallery) ? media.gallery : Array.isArray(media.images) ? media.images : [];
    const first = entries[0];
    return media.thumbnailUrl || media.primaryUrl || media.primaryImage || (typeof first === 'string' ? first : first?.url) || null;
  }

  /** Media a tile variant shows when it has no own image: its design's image, tagged. */
  private inheritedVariantMedia(design: { id: string; media?: any }) {
    return ProductsService.mediaHasImage(design?.media) ? { ...(design.media as any), inheritedFromDesignId: design.id } : {};
  }

  /** Variant has its own uploaded image (not inherited from the design). */
  private static variantHasOwnImage(media: any) {
    return ProductsService.mediaHasImage(media) && !media?.inheritedFromDesignId;
  }

  /**
   * Re-points every variant of the design that inherits (or has no image) at the
   * design's current image. Variants with their own image are never touched.
   */
  private async syncDesignMediaToVariants(tx: any, design: { id: string; media?: any }) {
    const variants = await tx.product.findMany({ where: { tileDesignId: design.id, status: { not: 'archived' } }, select: { id: true, media: true } });
    const next = this.inheritedVariantMedia(design);
    let synced = 0;
    for (const variant of variants) {
      if (ProductsService.variantHasOwnImage(variant.media)) continue;
      if (JSON.stringify(variant.media || {}) === JSON.stringify(next)) continue;
      await tx.product.update({ where: { id: variant.id }, data: { media: next, updatedAt: new Date() } });
      synced += 1;
    }
    return synced;
  }

  /** Replace or extend a design's images (bulk ZIP upload and missing-image queue). */
  async setTileDesignMedia(designId: string, mediaInput: any, mode: string | undefined, actorUserId: string) {
    const existing = await (this.prisma as any).tileDesign.findUnique({ where: { id: designId } });
    if (!existing) throw new NotFoundException('Tile design not found');
    if (existing.status === 'archived') throw new BadRequestException(`${existing.designCode} is archived. Restore it before adding images.`);
    const incoming = await this.normalizeMedia(mediaInput || {});
    if (!ProductsService.mediaHasImage(incoming)) throw new BadRequestException('Upload at least one image');
    let media = incoming;
    if (String(mode || 'replace').toLowerCase() === 'append' && ProductsService.mediaHasImage(existing.media)) {
      const current = await this.normalizeMedia(existing.media);
      const gallery = [...current.gallery];
      for (const entry of incoming.gallery) if (!gallery.some((item: any) => item.url === entry.url)) gallery.push(entry);
      if (gallery.length > 8) throw new BadRequestException(`${existing.designCode} already has ${current.gallery.length} images; a design can hold at most 8.`);
      media = { ...current, gallery };
    }
    return this.prisma.$transaction(async (tx: any) => {
      const design = await tx.tileDesign.update({ where: { id: existing.id }, data: { media, updatedAt: new Date() } });
      const syncedVariants = await this.syncDesignMediaToVariants(tx, design);
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: 'tile_design.images', entityType: 'TileDesign', entityId: design.id,
        summary: `Updated images for tile design ${design.designCode}`,
        metadata: { mode: mode || 'replace', before: existing.media || {}, after: media, syncedVariantCount: syncedVariants },
      } });
      return { id: design.id, designCode: design.designCode, media: design.media, syncedVariants };
    });
  }

  /** Give one tile variant its own image, or (media null) go back to the design image. */
  async setTileVariantMedia(productId: string, mediaInput: any, actorUserId: string) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } }) as any;
    if (!product || !product.tileDesignId) throw new NotFoundException('Tile variant not found');
    const design = await (this.prisma as any).tileDesign.findUnique({ where: { id: product.tileDesignId } });
    const useDesign = mediaInput === null || mediaInput === undefined || mediaInput === '' || mediaInput === 'null';
    const media = useDesign ? this.inheritedVariantMedia(design) : await this.normalizeMedia(mediaInput);
    if (!useDesign) {
      delete (media as any).inheritedFromDesignId;
      if (!ProductsService.mediaHasImage(media)) throw new BadRequestException('Upload an image, or choose to use the design image');
    }
    const updated = await this.prisma.product.update({ where: { id: product.id }, data: { media, updatedAt: new Date() } });
    await this.prisma.auditEvent.create({ data: {
      id: ulid(), actorUserId, action: useDesign ? 'tile_variant.image_inherit' : 'tile_variant.image_override', entityType: 'Product', entityId: product.id,
      summary: useDesign ? `${product.sku} now uses its design image` : `${product.sku} uses its own image`,
      metadata: { before: product.media || {}, after: media },
    } });
    return { id: updated.id, sku: updated.sku, media: updated.media, inherited: useDesign };
  }

  /** Every design code and variant SKU, used to match bulk ZIP file names. */
  async tileImageMatchIndex() {
    const [designs, variants] = await Promise.all([
      (this.prisma as any).tileDesign.findMany({ where: { status: { not: 'archived' } }, select: { id: true, designCode: true, name: true, brand: true, status: true, media: true, _count: { select: { variants: true } } }, orderBy: { designCode: 'asc' } }),
      this.prisma.product.findMany({ where: { tileDesignId: { not: null }, status: { not: 'archived' } } as any, select: { id: true, sku: true, internalCode: true, name: true, tileDesignId: true, media: true } as any }),
    ]);
    return {
      designs: designs.map((design: any) => ({
        id: design.id, designCode: design.designCode, name: design.name, brand: design.brand, status: design.status,
        hasImage: ProductsService.mediaHasImage(design.media),
        imageCount: (Array.isArray(design.media?.gallery) ? design.media.gallery : Array.isArray(design.media?.images) ? design.media.images : []).length,
        variantCount: design._count?.variants || 0,
      })),
      variants: variants.map((variant: any) => ({
        id: variant.id, sku: variant.sku, internalCode: variant.internalCode, name: variant.name, tileDesignId: variant.tileDesignId,
        hasOwnImage: ProductsService.variantHasOwnImage(variant.media),
      })),
    };
  }

  /** Designs grouped by image status for the missing-image work queue. */
  async tileImageQueue(args?: { search?: string; filter?: string; skip?: number; take?: number }) {
    const skip = Math.max(0, Number(args?.skip || 0));
    const take = Math.min(100, Math.max(1, Number(args?.take || 30)));
    const search = String(args?.search || '').trim();
    const filter = ['missing', 'has', 'all'].includes(String(args?.filter)) ? String(args?.filter) : 'missing';
    const designs = await (this.prisma as any).tileDesign.findMany({
      where: {
        status: { not: 'archived' },
        ...(search ? { OR: [
          { designCode: { contains: search, mode: 'insensitive' } },
          { name: { contains: search, mode: 'insensitive' } },
          { brand: { contains: search, mode: 'insensitive' } },
        ] } : {}),
      },
      select: { id: true, designCode: true, name: true, brand: true, status: true, media: true, updatedAt: true, _count: { select: { variants: true } } },
      orderBy: { designCode: 'asc' },
    });
    const variantRows = await this.prisma.product.findMany({ where: { tileDesignId: { not: null }, status: { not: 'archived' } } as any, select: { tileDesignId: true, media: true } as any });
    const overridesByDesign = new Map<string, number>();
    for (const row of variantRows as any[]) {
      if (ProductsService.variantHasOwnImage(row.media)) overridesByDesign.set(row.tileDesignId, (overridesByDesign.get(row.tileDesignId) || 0) + 1);
    }
    const withImage = designs.filter((design: any) => ProductsService.mediaHasImage(design.media));
    const filtered = filter === 'missing' ? designs.filter((design: any) => !ProductsService.mediaHasImage(design.media)) : filter === 'has' ? withImage : designs;
    const page = filtered.slice(skip, skip + take);
    const allDesigns = search ? await (this.prisma as any).tileDesign.findMany({ where: { status: { not: 'archived' } }, select: { media: true } }) : designs;
    const totalWithImage = allDesigns.filter((design: any) => ProductsService.mediaHasImage(design.media)).length;
    return {
      items: page.map((design: any) => ({
        id: design.id, designCode: design.designCode, name: design.name, brand: design.brand, status: design.status, updatedAt: design.updatedAt,
        hasImage: ProductsService.mediaHasImage(design.media),
        thumbnailUrl: ProductsService.thumbOf(design.media),
        imageCount: (Array.isArray(design.media?.gallery) ? design.media.gallery : Array.isArray(design.media?.images) ? design.media.images : []).length,
        variantCount: design._count?.variants || 0,
        variantOverrides: overridesByDesign.get(design.id) || 0,
      })),
      total: filtered.length, skip, take, hasNext: skip + page.length < filtered.length,
      summary: {
        designs: allDesigns.length,
        withImage: totalWithImage,
        missing: allDesigns.length - totalWithImage,
        variants: variantRows.length,
        variantOverrides: Array.from(overridesByDesign.values()).reduce((sum, value) => sum + value, 0),
      },
    };
  }

  async productAliases(productId: string) {
    await this.findById(productId);
    return this.prisma.productAlias.findMany({
      where: { productId }, orderBy: [{ status: 'asc' }, { isPrimary: 'desc' }, { createdAt: 'asc' }],
    });
  }

  async saveProductAlias(input: any, actorUserId: string) {
    const product = await this.findById(String(input.productId || ''));
    const type = String(input.type || 'legacy_code').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
    const value = String(input.value || '').trim();
    const normalizedValue = this.normalizeInternalCode(value);
    if (!value) throw new BadRequestException('Alias value is required');
    await this.assertCodeAvailable(normalizedValue, product.id);
    return this.prisma.$transaction(async (tx: any) => {
      if (input.isPrimary) await tx.productAlias.updateMany({ where: { productId: product.id, type, status: 'active' }, data: { isPrimary: false, updatedAt: new Date() } });
      const alias = await tx.productAlias.upsert({
        where: { type_normalizedValue: { type, normalizedValue } },
        update: { productId: product.id, value, status: 'active', isPrimary: Boolean(input.isPrimary), updatedAt: new Date() },
        create: { id: ulid(), productId: product.id, type, value, normalizedValue, status: 'active', isPrimary: Boolean(input.isPrimary), metadata: { source: 'manual' }, updatedAt: new Date() },
      });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'product.alias.save', entityType: 'ProductAlias', entityId: alias.id, summary: `Saved alias ${value} for ${product.sku}`, metadata: { productId: product.id, type, normalizedValue } } });
      return alias;
    });
  }

  async archiveProductAlias(id: string, reason: string, actorUserId: string) {
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) throw new BadRequestException('An archive reason is required');
    return this.prisma.$transaction(async (tx: any) => {
      const alias = await tx.productAlias.findUnique({ where: { id }, include: { product: true } });
      if (!alias) throw new NotFoundException('Product alias not found');
      if (alias.type === 'internal_code' && alias.isPrimary) throw new BadRequestException('The primary display code must be changed from Product Master, not archived');
      const updated = await tx.productAlias.update({ where: { id }, data: { status: 'archived', isPrimary: false, metadata: { ...(alias.metadata || {}), archiveReason: cleanReason }, updatedAt: new Date() } });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'product.alias.archive', entityType: 'ProductAlias', entityId: id, summary: `Archived alias ${alias.value} for ${alias.product.sku}`, metadata: { reason: cleanReason } } });
      return updated;
    });
  }

  async createDisplaySample(input: any, actorUserId: string) {
    const product = await this.findById(String(input.productId || ''));
    const internalCode = this.normalizeInternalCode(input.internalCode || product.internalCode || product.sku);
    const locationId = String(input.locationId || '').trim();
    const displayZone = String(input.displayZone || '').trim();
    const displayPosition = String(input.displayPosition || '').trim() || null;
    if (!locationId || !displayZone) throw new BadRequestException('Display location and zone are required so the physical asset can be found');
    const location = await this.prisma.stockLocation.findFirst({ where: { id: locationId, status: 'active' }, select: { id: true } });
    if (!location) throw new BadRequestException('Choose an active stock/showroom location');
    if (await this.prisma.displaySample.findUnique({ where: { internalCode } })) throw new BadRequestException('This display code is already registered');
    await this.assertCodeAvailable(internalCode, product.id);
    const issuedQuantity = isAreaStock(product) ? typedStock(product, input.issuedQuantity, `${product.sku} quantity`, { zero: true }) : Math.max(0, Math.trunc(Number(input.issuedQuantity || 0)));
    if ((input.sourceLotId && issuedQuantity <= 0) || (!input.sourceLotId && issuedQuantity > 0)) {
      throw new BadRequestException('Choose both a source lot and issued quantity when a display consumes stock');
    }
    return this.prisma.$transaction(async (tx: any) => {
      const sampleNumber = await nextDocumentNumber(tx, 'display_sample', 'DS', new Date(), {
        existingNumbers: highestNumber(tx, 'DisplaySample', 'sampleNumber'),
      });
      const sample = await tx.displaySample.create({ data: {
        id: ulid(), sampleNumber, productId: product.id, internalCode, locationId,
        displayZone, displayPosition,
        imageUrl: input.imageUrl || (product.media as any)?.primaryUrl || null, status: 'active', sellable: false,
        sourceLotId: input.sourceLotId || null, issuedQuantity, condition: String(input.condition || 'good').trim().toLowerCase(),
        installedAt: input.installedAt ? new Date(input.installedAt) : new Date(), nextInspectionAt: input.nextInspectionAt ? new Date(input.nextInspectionAt) : null,
        metadata: input.metadata || {}, updatedAt: new Date(),
      } });
      if (input.sourceLotId && issuedQuantity > 0) {
        const lot = await tx.inventoryLot.findUnique({ where: { id: input.sourceLotId } });
        if (!lot || lot.productId !== product.id) throw new BadRequestException('Display source lot must belong to the selected product or tile variant');
        const balances = await tx.inventoryLotBalance.findMany({ where: { lotId: lot.id, available: { gt: 0 } }, orderBy: { available: 'desc' } });
        // The piece may stand in the showroom and come out of the godown: the stock leaves the place it was taken from.
        const takenFrom = String(input.sourceLocationId || '').trim() || locationId;
        const balance = balances.find((row: any) => row.locationId === takenFrom);
        if (!balance) throw new BadRequestException('The selected lot has no available stock at the place it is taken from');
        if (!balance || Number(balance.available || 0) < issuedQuantity) throw new BadRequestException('Selected lot does not have enough available stock for this display');
        await applyLotStockPostingTx(tx, {
          productId: product.id, lotId: lot.id, locationId: balance.locationId,
          idempotencyKey: `display-issue:${sample.id}`, type: 'display_issue', direction: 'out', quantity: issuedQuantity, onHandDelta: -issuedQuantity,
          reason: `Issued stock to display ${sample.sampleNumber}`, referenceType: 'DisplaySample', referenceId: sample.id,
          sourceDocumentNo: sample.sampleNumber, createdBy: actorUserId, requireAvailable: true,
          metadata: { displaySampleId: sample.id, displayCode: internalCode },
        });
      }
      await tx.productAlias.upsert({
        where: { type_normalizedValue: { type: 'showroom_code', normalizedValue: internalCode } },
        update: { productId: product.id, value: internalCode, status: 'active', updatedAt: new Date() },
        create: { id: ulid(), productId: product.id, type: 'showroom_code', value: internalCode, normalizedValue: internalCode, status: 'active', isPrimary: false, metadata: { displaySampleId: sample.id }, updatedAt: new Date() },
      });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'display_sample.create', entityType: 'DisplaySample', entityId: sample.id,
        summary: `Registered display ${internalCode}`, metadata: { productId: product.id, sampleNumber, sourceLotId: input.sourceLotId || null, sourceLocationId: input.sourceLotId ? String(input.sourceLocationId || '').trim() || locationId : null, issuedQuantity: readQty(product, issuedQuantity) } } });
      await tx.displaySampleEvent.create({ data: { id: ulid(), displaySampleId: sample.id, action: issuedQuantity > 0 ? 'issue_to_display' : 'register', toStatus: 'active', quantity: issuedQuantity, reason: issuedQuantity > 0 ? 'Stock issued to showroom display' : 'Non-stock display asset registered', createdBy: actorUserId, metadata: { sourceLotId: input.sourceLotId || null } } });
      return tx.displaySample.findUnique({ where: { id: sample.id }, include: { product: true } });
      // Strict mode like every other stock posting (stock lane, B3).
    }, { isolationLevel: 'Serializable', timeout: 20000 });
  }

  /** Removing a display made of stone loses that stone for good, so it counts towards the wastage limit. Nothing for other items. */
  private async stoneDisplayLossTx(tx: any, sample: any, actorRole?: string): Promise<{ ownerApproved: boolean; stoneLost: number } | null> {
    if (!isAreaStock(sample.product) || !sample.sourceLotId || Number(sample.issuedQuantity || 0) <= 0) return null;
    const issue = await tx.inventoryLotLedgerEntry.findUnique({ where: { idempotencyKey: `display-issue:${sample.id}` }, select: { locationId: true } });
    const quantity = Number(sample.issuedQuantity);
    const ownerApproved = await allowStoneLossTx(tx, { lotId: sample.sourceLotId, locationId: issue?.locationId || sample.locationId, quantity, sku: sample.product.sku }, actorRole, 'remove this display');
    return { ownerApproved, stoneLost: readQty(sample.product, quantity) };
  }

  async updateDisplaySample(id: string, input: any, actorUserId: string, actorRole?: string) {
    const existing = await this.prisma.displaySample.findUnique({ where: { id }, include: { product: true } });
    if (!existing) throw new NotFoundException('Display sample not found');
    const internalCode = input.internalCode === undefined ? existing.internalCode : this.normalizeInternalCode(input.internalCode);
    if (await this.prisma.displaySample.findFirst({ where: { internalCode, id: { not: id } } })) throw new BadRequestException('This display code is already registered');
    await this.assertCodeAvailable(internalCode, existing.productId, id);
    const status = String(input.status ?? existing.status).trim().toLowerCase();
    if (!['active', 'removed', 'maintenance'].includes(status)) throw new BadRequestException('Display status must be active, maintenance, or removed');
    const losesStone = status === 'removed' && existing.status !== 'removed' && isAreaStock(existing.product);
    return this.prisma.$transaction(async (tx: any) => {
      const loss = losesStone ? await this.stoneDisplayLossTx(tx, existing, actorRole) : null;
      if (loss) await tx.displaySampleEvent.create({ data: { id: ulid(), displaySampleId: id, action: 'remove', fromStatus: existing.status, toStatus: status, quantity: 0, reason: String(input.removalReason || '').trim() || 'Display removed', createdBy: actorUserId, metadata: { sourceLotId: existing.sourceLotId, ...loss } } });
      const sample = await tx.displaySample.update({
        where: { id },
        data: {
          internalCode,
          locationId: input.locationId === undefined ? existing.locationId : input.locationId || null,
          displayZone: input.displayZone === undefined ? existing.displayZone : input.displayZone || null,
          displayPosition: input.displayPosition === undefined ? existing.displayPosition : input.displayPosition || null,
          imageUrl: input.imageUrl === undefined ? existing.imageUrl : input.imageUrl || null,
          status,
          condition: input.condition === undefined ? existing.condition : String(input.condition || 'good').trim().toLowerCase(),
          lastInspectedAt: input.lastInspectedAt === undefined ? existing.lastInspectedAt : input.lastInspectedAt ? new Date(input.lastInspectedAt) : null,
          nextInspectionAt: input.nextInspectionAt === undefined ? existing.nextInspectionAt : input.nextInspectionAt ? new Date(input.nextInspectionAt) : null,
          removalReason: input.removalReason === undefined ? existing.removalReason : String(input.removalReason || '').trim() || null,
          removedAt: status === 'removed' ? new Date() : null,
          metadata: input.metadata === undefined ? existing.metadata : { ...(existing.metadata as any), ...(input.metadata || {}) },
          updatedAt: new Date(),
        },
        include: { product: true },
      });
      await tx.productAlias.upsert({
        where: { type_normalizedValue: { type: 'showroom_code', normalizedValue: internalCode } },
        update: { productId: existing.productId, value: internalCode, status: 'active', updatedAt: new Date() },
        create: { id: ulid(), productId: existing.productId, type: 'showroom_code', value: internalCode, normalizedValue: internalCode, status: 'active', isPrimary: false, metadata: { displaySampleId: id }, updatedAt: new Date() },
      });
      await tx.auditEvent.create({ data: {
        id: ulid(), actorUserId, action: 'display_sample.update', entityType: 'DisplaySample', entityId: id,
        summary: `Updated display ${internalCode}`, metadata: { status, locationId: sample.locationId },
      } });
      return sample;
    }, losesStone ? { isolationLevel: 'Serializable', timeout: 20000 } : undefined);
  }

  async transitionDisplaySample(id: string, input: any, actorUserId: string, actorRole?: string) {
    const existing = await this.prisma.displaySample.findUnique({ where: { id }, include: { product: true } });
    if (!existing) throw new NotFoundException('Display sample not found');
    const action = String(input.action || '').trim().toLowerCase();
    const given = await readReason(this.prisma, 'sample_move', input.reason, { missing: 'A reason is required for every display lifecycle action' });
    const reason = given.text;
    if (!['inspect', 'maintenance', 'reactivate', 'remove', 'return_to_stock'].includes(action)) throw new BadRequestException('Unsupported display lifecycle action');
    if (existing.status === 'removed' && !['inspect'].includes(action)) throw new BadRequestException('Removed displays cannot be reactivated; register a new display asset');
    const returnQuantity = isAreaStock(existing.product) ? typedStock(existing.product, input.returnQuantity, `${existing.product.sku} quantity`, { zero: true }) : Math.max(0, Math.trunc(Number(input.returnQuantity || 0)));
    if (action === 'return_to_stock') {
      if (!existing.sourceLotId || Number(existing.issuedQuantity || 0) <= 0) throw new BadRequestException('This display was not issued from an inventory lot');
      if (returnQuantity !== Number(existing.issuedQuantity || 0)) throw new BadRequestException('Return the complete issued display quantity; split or partial stock returns are not allowed for one display asset');
    }
    const toStatus = action === 'maintenance' ? 'maintenance' : action === 'reactivate' ? 'active' : ['remove', 'return_to_stock'].includes(action) ? 'removed' : existing.status;
    return this.prisma.$transaction(async (tx: any) => {
      const loss = action === 'remove' ? await this.stoneDisplayLossTx(tx, existing, actorRole) : null;
      if (action === 'return_to_stock') {
        const balances = await tx.inventoryLotBalance.findMany({ where: { lotId: existing.sourceLotId }, orderBy: { updatedAt: 'desc' } });
        // Back to the place it was taken from; the display itself may have stood somewhere else.
        const issue = await tx.inventoryLotLedgerEntry.findUnique({ where: { idempotencyKey: `display-issue:${existing.id}` }, select: { locationId: true } });
        const balance = balances.find((row: any) => row.locationId === issue?.locationId) || balances.find((row: any) => row.locationId === existing.locationId) || balances[0];
        if (!balance) throw new BadRequestException('The original lot no longer has a valid stock location');
        await applyLotStockPostingTx(tx, {
          productId: existing.productId, lotId: String(existing.sourceLotId), locationId: balance.locationId,
          idempotencyKey: `display-return:${existing.id}`, type: 'display_return', direction: 'in', quantity: returnQuantity, onHandDelta: returnQuantity,
          reason, referenceType: 'DisplaySample', referenceId: existing.id, sourceDocumentNo: existing.sampleNumber,
          createdBy: actorUserId, metadata: { displaySampleId: existing.id, displayCode: existing.internalCode, condition: input.condition || existing.condition },
        });
      }
      const sample = await tx.displaySample.update({
        where: { id },
        data: {
          status: toStatus,
          condition: String(input.condition || existing.condition || 'good').trim().toLowerCase(),
          lastInspectedAt: action === 'inspect' ? new Date() : existing.lastInspectedAt,
          nextInspectionAt: input.nextInspectionAt ? new Date(input.nextInspectionAt) : existing.nextInspectionAt,
          removedAt: ['remove', 'return_to_stock'].includes(action) ? new Date() : existing.removedAt,
          removalReason: ['remove', 'return_to_stock'].includes(action) ? reason : existing.removalReason,
          issuedQuantity: action === 'return_to_stock' ? 0 : existing.issuedQuantity,
          updatedAt: new Date(),
        }, include: { product: true },
      });
      await tx.displaySampleEvent.create({ data: { id: ulid(), displaySampleId: id, action, fromStatus: existing.status, toStatus, quantity: action === 'return_to_stock' ? returnQuantity : 0, reason, createdBy: actorUserId, metadata: { condition: sample.condition, sourceLotId: existing.sourceLotId, ...(loss || {}) } } });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: `display_sample.${action}`, entityType: 'DisplaySample', entityId: id, summary: `${action.replaceAll('_', ' ')} for display ${existing.internalCode}`, metadata: { reason, fromStatus: existing.status, toStatus, returnQuantity: readQty(existing.product, returnQuantity) } } });
      await saveReasonUse(tx, given, { entityType: 'DisplaySample', entityId: id, actorUserId, ...(action === 'return_to_stock' ? { quantity: returnQuantity, unit: baseUnit(existing.product) } : {}) });
      // A display piece back in stock goes to waiting orders first (stock lane, B9).
      if (action === 'return_to_stock') await fillBackordersTx(tx, existing.productId, { actorUserId, source: 'display_return' });
      return sample;
      // Strict mode like every other stock posting (stock lane, B3).
    }, { isolationLevel: 'Serializable', timeout: 20000 });
  }

  private async assertCodeAvailable(normalizedCode: string, productId: string, displaySampleId?: string) {
    const [product, alias, display] = await Promise.all([
      this.prisma.product.findFirst({ where: { id: { not: productId }, OR: [{ sku: normalizedCode }, { internalCode: normalizedCode }] }, select: { sku: true } }),
      this.prisma.productAlias.findFirst({ where: { productId: { not: productId }, normalizedValue: normalizedCode, status: 'active' }, include: { product: { select: { sku: true } } } }),
      this.prisma.displaySample.findFirst({ where: { id: displaySampleId ? { not: displaySampleId } : undefined, productId: { not: productId }, internalCode: normalizedCode, status: { not: 'removed' } }, include: { product: { select: { sku: true } } } }),
    ]);
    const owner = product?.sku || alias?.product?.sku || display?.product?.sku;
    if (owner) throw new BadRequestException(`Code ${normalizedCode} is already assigned to ${owner}`);
  }

  private async ensureCategory(name: string) {
    const clean = String(name || '').trim();
    if (!clean) return;
    return this.prisma.productCategory.upsert({
      where: { name: clean },
      update: { status: 'active', updatedAt: new Date() },
      create: {
        id: ulid(),
        name: clean,
        code: clean.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32),
        description: 'Created from product master entry',
        status: 'active',
        sortOrder: 100,
        metadata: { source: 'product-create' },
        updatedAt: new Date(),
      },
    });
  }

  private numberAtLeastZero(value: unknown, label: string) {
    const numberValue = Number(value);
    if (!Number.isFinite(numberValue) || numberValue < 0) throw new BadRequestException(`${label} must be zero or greater`);
    return numberValue;
  }

  async makeRegular(id: string, actorUserId: string, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      const given = await readOptionalReason(tx, 'item_regular', reason);
      const { product, changed } = await makeProductRegularTx(tx, id, actorUserId, given?.text || 'Will be restocked');
      if (changed) await saveReasonUse(tx, given, { entityType: 'Product', entityId: id, actorUserId });
      return product;
    });
  }

  async oneOffStock(productIds: string[]) {
    const ids = Array.from(new Set((productIds || []).map((id) => String(id || '').trim()).filter(Boolean))).slice(0, 250);
    if (!ids.length) return [];
    const products = await this.prisma.product.findMany({ where: { id: { in: ids }, lifecycle: 'one_off' } as any });
    const readings = await oneOffStockReadings(this.prisma, products);
    return products.map((product: any) => ({ productId: product.id, sku: product.sku, name: product.name, status: product.status, ...readings.get(product.id) }));
  }

  async archiveSoldOutOneOffs(actorUserId?: string) {
    return sweepSoldOutOneOffs(this.prisma, { actorUserId });
  }

  /** Same media rules as Product Master create, for callers that build the product row themselves (one-off items). */
  async normalizeMediaInput(media: any) {
    return this.normalizeMedia(media);
  }

  private async normalizeMedia(media: any) {
    if (!media) return {};
    let candidate = media;
    if (typeof candidate === 'string') {
      try {
        candidate = JSON.parse(candidate);
      } catch {
        throw new BadRequestException('Product media must be valid structured data');
      }
    }
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      throw new BadRequestException('Product media must be an object');
    }
    const entries = Array.isArray(candidate.gallery) ? candidate.gallery : Array.isArray(candidate.images) ? candidate.images : [];
    if (entries.length > 8) throw new BadRequestException('A product can have at most 8 images');
    const galleryInput = entries.map((entry: any) => {
      const url = typeof entry === 'string' ? entry : entry?.url;
      if (!this.isSafeMediaUrl(url)) throw new BadRequestException('Product images must use an approved uploaded image URL');
      return typeof entry === 'string' ? { url } : { url, alt: String(entry.alt || '').slice(0, 180) };
    });
    const persisted = await Promise.all(galleryInput.map((entry: any) => this.storedImages.persistRemoteImage(entry.url)));
    const gallery = galleryInput.map((entry: any, index: number) => ({ ...entry, url: persisted[index] }));
    const urls = new Set<string>();
    for (const image of gallery) {
      if (urls.has(image.url)) throw new BadRequestException('Product image URLs must be unique');
      urls.add(image.url);
    }
    const primaryInput = candidate.primaryUrl || candidate.primaryImage || galleryInput[0]?.url || null;
    const primaryIndex = primaryInput ? galleryInput.findIndex((entry: any) => entry.url === primaryInput) : -1;
    if (primaryInput && primaryIndex < 0) throw new BadRequestException('The primary product image must be part of the gallery');
    const normalized: any = { gallery, primaryUrl: primaryIndex >= 0 ? gallery[primaryIndex].url : gallery[0]?.url || null };
    // Optional small rendition used by lists and search; full image stays primary.
    if (normalized.primaryUrl && this.isSafeMediaUrl(candidate.thumbnailUrl)) {
      normalized.thumbnailUrl = await this.storedImages.persistRemoteImage(String(candidate.thumbnailUrl));
    }
    // Tile variants that show their design's image carry the design id so a
    // later design image change flows to them; an own (override) image does not.
    if (normalized.primaryUrl && typeof candidate.inheritedFromDesignId === 'string' && candidate.inheritedFromDesignId) {
      normalized.inheritedFromDesignId = candidate.inheritedFromDesignId;
    }
    return normalized;
  }

  private isSafeMediaUrl(value: unknown) {
    const url = String(value || '').trim();
    if (!url || url.length > 2048 || url.startsWith('data:') || url.startsWith('file:')) return false;
    return /^https:\/\//i.test(url) || /^\/catalogue-images\/manual\/[A-Za-z0-9_-]+\.(?:jpe?g|png|webp)$/i.test(url);
  }

  async pricingReadinessPage(args?: { search?: string; status?: string; sort?: string; brand?: string; category?: string; includeCost?: boolean; skip?: number; take?: number }) {
    const skip = Math.max(0, Number(args?.skip || 0));
    const take = Math.min(100, Math.max(1, Number(args?.take || 25)));
    const search = String(args?.search || '').trim();
    const pricingStatus = String(args?.status || 'missing').toLowerCase();
    if (!['all', 'ready', 'missing'].includes(pricingStatus)) throw new BadRequestException('Pricing status must be all, ready, or missing');
    const missingMrp = { OR: [{ defaultMrpInclusive: null }, { defaultMrpInclusive: { lte: 0 } }] };
    // One-off items are left out of the readiness lists: they are priced once, when added.
    const listed = { status: { not: 'archived' }, lifecycle: { not: 'one_off' } };
    const where: any = {
      ...listed,
      ...(String(args?.brand || '').trim() ? { brand: String(args?.brand).trim() } : {}),
      ...(String(args?.category || '').trim() ? { category: String(args?.category).trim() } : {}),
      ...(pricingStatus === 'missing' ? missingMrp : {}),
      ...(pricingStatus === 'ready' ? { defaultMrpInclusive: { gt: 0 } } : {}),
      ...(search ? { AND: [{ OR: [
        { sku: { contains: search, mode: 'insensitive' } },
        { internalCode: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
        { brand: { contains: search, mode: 'insensitive' } },
      ] }] } : {}),
    };
    const orderBy: any = args?.sort === 'brand'
      ? [{ brand: 'asc' }, { name: 'asc' }]
      : args?.sort === 'recent'
        ? [{ updatedAt: 'desc' }, { id: 'desc' }]
        : [{ sku: 'asc' }, { id: 'asc' }];
    const [totalActive, totalMissing, filtered, products] = await Promise.all([
      this.prisma.product.count({ where: listed as any }),
      this.prisma.product.count({ where: { ...listed, ...missingMrp } as any }),
      this.prisma.product.count({ where }),
      this.prisma.product.findMany({
        where, orderBy, skip, take,
        include: {
          brandMaster: { select: { code: true, name: true } },
          ...(args?.includeCost !== false ? { inventoryLots: {
            where: { status: 'active' },
            select: { unitCost: true, costStatus: true, balances: { select: { onHand: true } } },
          } } : {}),
        },
      }),
    ]);
    const rows = products.map((product: any) => {
      let costQuantity = 0;
      let costValue = 0;
      let onHand = 0;
      let completeCostLots = 0;
      for (const lot of product.inventoryLots || []) {
        const quantity = (lot.balances || []).reduce((sum: number, balance: any) => sum + Number(balance.onHand || 0), 0);
        onHand += quantity;
        if (quantity > 0 && lot.costStatus === 'complete' && Number(lot.unitCost || 0) > 0) {
          costQuantity += quantity;
          costValue += quantity * Number(lot.unitCost);
          completeCostLots += 1;
        }
      }
      return {
        id: product.id, sku: product.sku, internalCode: product.internalCode, name: product.name,
        category: product.category, brand: product.brand, brandCode: product.brandMaster?.code || product.brand,
        dimensions: product.dimensions, finish: product.finish, media: product.media, status: product.status,
        unit: product.unit, purchaseUom: product.purchaseUom, salesUom: product.salesUom,
        defaultMrpInclusive: product.defaultMrpInclusive == null ? null : Number(product.defaultMrpInclusive),
        defaultNrpInclusive: product.defaultNrpInclusive == null ? null : Number(product.defaultNrpInclusive),
        floorPriceInclusive: product.floorPriceInclusive == null ? null : Number(product.floorPriceInclusive),
        priceRateBasis: product.priceRateBasis, priceUom: product.priceUom, baseUom: product.baseUom,
        mrpSource: product.mrpSource, pricingEffectiveFrom: product.pricingEffectiveFrom,
        updatedAt: product.updatedAt,
        cost: {
          // Stone reads in sq ft with its cost per sq ft.
          onHand: readQty(product, onHand), coveredQuantity: readQty(product, costQuantity), completeCostLots,
          weightedUnitCost: costQuantity > 0 ? Number(readCost(product, costValue / costQuantity).toFixed(4)) : null,
          coveragePercent: onHand > 0 ? Number(Math.min(100, costQuantity / onHand * 100).toFixed(1)) : null,
          authority: 'INVENTORY_LOT',
        },
      };
    });
    return {
      totalActive, totalMissing, ready: Math.max(0, totalActive - totalMissing), filtered,
      skip, take, hasPreviousPage: skip > 0, hasNextPage: skip + rows.length < filtered, rows,
    };
  }

  async completePricing(input: any, actorUserId: string) {
    const id = String(input?.productId || '').trim();
    if (!id) throw new BadRequestException('Choose a Product Master SKU');
    return this.update(id, {
      defaultMrpInclusive: input.defaultMrpInclusive,
      defaultNrpInclusive: input.defaultNrpInclusive,
      floorPriceInclusive: input.floorPriceInclusive,
      priceRateBasis: input.priceRateBasis,
      priceUom: input.priceUom,
      mrpSource: input.mrpSource,
      mrpChangeReason: input.mrpChangeReason,
      pricingEffectiveFrom: input.pricingEffectiveFrom,
      expectedUpdatedAt: input.expectedUpdatedAt,
    }, actorUserId);
  }

  async mrpHistoryPage(args?: { productId?: string; search?: string; actorUserId?: string; from?: string; to?: string; skip?: number; take?: number }) {
    const where: any = {};
    if (args?.productId) where.productId = String(args.productId);
    if (args?.actorUserId) where.changedById = String(args.actorUserId);
    const search = String(args?.search || '').trim();
    if (search) {
      where.product = { is: { OR: [
        { sku: { contains: search, mode: 'insensitive' } },
        { internalCode: { contains: search, mode: 'insensitive' } },
        { name: { contains: search, mode: 'insensitive' } },
      ] } };
    }
    const createdAt: any = {};
    if (args?.from) {
      const from = new Date(args.from);
      if (!Number.isFinite(from.getTime())) throw new BadRequestException('MRP history start date is invalid');
      createdAt.gte = from;
    }
    if (args?.to) {
      const to = new Date(args.to);
      if (!Number.isFinite(to.getTime())) throw new BadRequestException('MRP history end date is invalid');
      createdAt.lte = to;
    }
    if (Object.keys(createdAt).length) where.createdAt = createdAt;
    const skip = Math.max(0, Number(args?.skip || 0));
    const take = Math.min(100, Math.max(1, Number(args?.take || 25)));
    const [items, total] = await Promise.all([
      this.prisma.productMrpHistory.findMany({
        where,
        skip,
        take,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        include: { product: { select: { id: true, sku: true, internalCode: true, name: true, category: true, brand: true } } },
      }),
      this.prisma.productMrpHistory.count({ where }),
    ]);
    const actorIds = Array.from(new Set(items.map((row) => row.changedById).filter(Boolean)));
    const actors = actorIds.length ? await this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true, role: true } }) : [];
    const actorById = new Map(actors.map((actor) => [actor.id, actor]));
    return {
      items: items.map((row) => ({
        ...row,
        previousMrpInclusive: row.previousMrpInclusive == null ? null : Number(row.previousMrpInclusive),
        newMrpInclusive: Number(row.newMrpInclusive),
        actor: actorById.get(row.changedById) || null,
      })),
      total,
      skip,
      take,
      hasPreviousPage: skip > 0,
      hasNextPage: skip + items.length < total,
    };
  }

  private auditProduct(product: any) {
    return {
      sku: product.sku,
      name: product.name,
      category: product.category,
      brand: product.brand,
      finish: product.finish,
      dimensions: product.dimensions,
      unit: product.unit,
      defaultMrpInclusive: product.defaultMrpInclusive,
      defaultNrpInclusive: product.defaultNrpInclusive,
      floorPriceInclusive: product.floorPriceInclusive,
      priceRateBasis: product.priceRateBasis,
      priceUom: product.priceUom,
      mrpSource: product.mrpSource,
      mrpVerifiedAt: product.mrpVerifiedAt,
      mrpVerifiedById: product.mrpVerifiedById,
      taxClass: product.taxClass,
      status: product.status,
      media: product.media,
    };
  }

  private validateSellingDefaults(data: any, fallbackUom?: string, requireMrp = false) {
    const parseOptional = (value: unknown, label: string) => {
      if (value === undefined || value === null || value === '') return null;
      const amount = Number(value);
      if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException(`${label} must be greater than zero when provided`);
      return Number(amount.toFixed(2));
    };
    const defaultMrpInclusive = parseOptional(data.defaultMrpInclusive, 'Default MRP');
    const defaultNrpInclusive = parseOptional(data.defaultNrpInclusive, 'Default NRP');
    const floorPriceInclusive = parseOptional(data.floorPriceInclusive, 'Floor price');
    if (requireMrp && defaultMrpInclusive === null) throw new BadRequestException('MRP is required before a new SKU can be created');
    // MRP is an entered reference price, not a ceiling; the floor only has to
    // sit at or below the normal retail price when one is set.
    if (floorPriceInclusive !== null && defaultNrpInclusive !== null && floorPriceInclusive > defaultNrpInclusive) {
      throw new BadRequestException('Floor price cannot exceed the normal retail price (NRP)');
    }
    const hasPrice = defaultMrpInclusive !== null || defaultNrpInclusive !== null;
    const priceRateBasis = hasPrice ? this.normalizeMrpBasis(data.priceRateBasis || this.basisForUom(data.priceUom || fallbackUom)) : null;
    const priceUom = hasPrice ? String(data.priceUom || fallbackUom || (priceRateBasis === 'PIECE' ? 'PC' : priceRateBasis === 'BOX' ? 'BOX' : '')).trim().toUpperCase() : null;
    if (hasPrice && !priceUom) throw new BadRequestException('Select the UOM used by the default MRP and NRP');
    const effective = data.pricingEffectiveFrom ? new Date(data.pricingEffectiveFrom) : hasPrice ? new Date() : null;
    if (effective && !Number.isFinite(effective.getTime())) throw new BadRequestException('Pricing effective date is invalid');
    return {
      defaultMrpInclusive,
      defaultNrpInclusive,
      floorPriceInclusive,
      priceRateBasis,
      priceUom,
      mrpSource: defaultMrpInclusive === null ? null : this.normalizeMrpSource(data.mrpSource || 'MANUAL'),
      pricingEffectiveFrom: effective,
    };
  }

  private async ensureBrand(name: string) {
    const clean = String(name || '').trim();
    if (!clean) return;
    return this.prisma.productBrand.upsert({
      where: { name: clean },
      update: { status: 'active', updatedAt: new Date() },
      create: {
        id: ulid(),
        name: clean,
        code: clean.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32),
        description: 'Created from product master entry',
        status: 'active',
        sortOrder: 100,
        metadata: { source: 'product-create' },
        updatedAt: new Date(),
      },
    });
  }

  private async ensureFinish(name: string) {
    const clean = String(name || '').trim();
    if (!clean) return;
    return this.prisma.productFinish.upsert({
      where: { name: clean },
      update: { status: 'active', updatedAt: new Date() },
      create: {
        id: ulid(),
        name: clean,
        code: clean.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32),
        description: 'Created from product master entry',
        status: 'active',
        sortOrder: 100,
        metadata: { source: 'product-create' },
        updatedAt: new Date(),
      },
    });
  }

  private normalizeSku(sku: string) {
    return String(sku || '').trim().replace(/\s+/g, '').toUpperCase();
  }

  private basisForUom(value: unknown) {
    const uom = String(value || 'PC').trim().toUpperCase();
    if (['SQFT', 'SQM', 'M2'].includes(uom)) return 'AREA';
    if (uom === 'PC') return 'PIECE';
    return 'BOX';
  }

  private normalizeMrpBasis(value: unknown) {
    const raw = String(value || '').trim().toUpperCase();
    const basis = raw === 'PACK' ? 'BOX' : raw;
    if (!['BOX', 'PIECE', 'AREA'].includes(basis)) {
      throw new BadRequestException('Price basis must be BOX, PIECE, or AREA');
    }
    return basis;
  }

  private normalizeMrpSource(value: unknown) {
    const source = String(value || '').trim().toUpperCase();
    if (!['PACKAGE', 'BRAND_LIST', 'MANUAL'].includes(source)) {
      throw new BadRequestException('MRP source must be PACKAGE, BRAND_LIST, or MANUAL');
    }
    return source;
  }

  private normalizeInternalCode(value: string) {
    const code = String(value || '').trim().toUpperCase().replace(/\s+/g, '-');
    if (!code) throw new BadRequestException('Internal product code is required');
    if (!/^[A-Z0-9][A-Z0-9._/-]{1,63}$/.test(code)) throw new BadRequestException('Internal product code contains unsupported characters');
    return code;
  }
}
