import { readTermSets } from '@marble-park/pricing-contract/quote-terms';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { appAddress } from '../common/app-address';
import { ulid } from 'ulid';
import * as bcrypt from 'bcrypt';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class SystemService {
  private readonly logger = new Logger(SystemService.name);
  constructor(private prisma: PrismaService) {}

  async getSettings() {
    let settings = await this.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' } });
    if (!settings) {
      const railwayUrl = process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '';
      settings = await this.prisma.appSetting.create({
        data: {
          id: 'default',
          canonicalAppUrl: process.env.PUBLIC_APP_URL || railwayUrl || '',
          quotePrefix: 'QT',
          challanPrefix: 'CH',
          approvalDiscountThreshold: 15,
          companyName: 'Marble Park',
          logoUrl: '/brand/marble-park-logo.png',
          companyAddress: 'Near DCB Bank, Char Rasta, Vapi (Guj)-396191, India',
          gstNumber: '24AHPPS9407D1Z3',
          website: '',
          quotationTitle: 'PROFORMA / QUOTATION',
          documentTagline: 'Premium bath, tile and surface selections for considered spaces.',
          defaultTerms: '1. Freight and labour are extra and subject to applicable GST.\n2. Payment is 100% advance unless otherwise agreed in writing.\n3. Goods once sold cannot be returned except through an approved return.\n4. Confirmed orders cannot be cancelled without written approval.\n5. Tile spacers must be used as recommended by the manufacturer.\n6. Product images are references and may vary from the supplied product.',
          bankDetails: 'Account name: Marble Park\nBank: IDFC Bank\nAccount no.: 10033526350\nIFSC: IDFB0042441\nBranch: Vapi - 396195, Gujarat',
          documentFooter: 'Thank you for choosing Marble Park. Product availability, shade and batch are confirmed at order stage.',
          quoteBrandSelectionMode: 'all',
          quoteBrandIds: [],
          tileQuoteBrandSelectionMode: 'all',
          tileQuoteBrandIds: [],
          cpSanitaryQuoteBrandSelectionMode: 'all',
          cpSanitaryQuoteBrandIds: [],
          supportPhone: '0260-2424498 · 9427119271 · 7506133166 · 9712508070',
          supportEmail: '',
          updatedAt: new Date(),
        },
      });
    }
    return settings;
  }

  async getDocumentSettings() {
    const settings = await this.getSettings();
    return {
      companyName: settings.companyName,
      logoUrl: settings.logoUrl === '/brand/marble-park-logo.jpg' ? '/brand/marble-park-logo.png' : settings.logoUrl,
      companyAddress: settings.companyAddress,
      gstNumber: settings.gstNumber,
      website: settings.website,
      quotationTitle: settings.quotationTitle,
      documentTagline: settings.documentTagline,
      selectionCoverImage: (settings as any).selectionCoverImage || '/brand/showroom-front.jpg',
      defaultTerms: settings.defaultTerms,
      quoteTermSets: Array.isArray((settings as any).quoteTermSets) ? (settings as any).quoteTermSets : [],
      bankDetails: settings.bankDetails,
      documentFooter: settings.documentFooter,
      quoteBrandSelectionMode: settings.quoteBrandSelectionMode || 'all',
      quoteBrandIds: Array.isArray(settings.quoteBrandIds) ? settings.quoteBrandIds : [],
      tileQuoteBrandSelectionMode: settings.tileQuoteBrandSelectionMode || settings.quoteBrandSelectionMode || 'all',
      tileQuoteBrandIds: Array.isArray(settings.tileQuoteBrandIds) ? settings.tileQuoteBrandIds : (Array.isArray(settings.quoteBrandIds) ? settings.quoteBrandIds : []),
      cpSanitaryQuoteBrandSelectionMode: settings.cpSanitaryQuoteBrandSelectionMode || settings.quoteBrandSelectionMode || 'all',
      cpSanitaryQuoteBrandIds: Array.isArray(settings.cpSanitaryQuoteBrandIds) ? settings.cpSanitaryQuoteBrandIds : (Array.isArray(settings.quoteBrandIds) ? settings.quoteBrandIds : []),
      supportPhone: settings.supportPhone,
      supportEmail: settings.supportEmail,
      invoiceGstSplitEnabled: Boolean((settings as any).invoiceGstSplitEnabled),
    };
  }

  private termSets(input: unknown) {
    try { return readTermSets(input); } catch (error) { throw new BadRequestException((error as Error).message); }
  }

  async updateSettings(input: any, actorUserId: string) {
    const current = await this.getSettings();
    const policy = (modeInput: unknown, idsInput: unknown, currentMode: unknown, currentIds: unknown, label: string) => {
      const mode = modeInput === undefined ? String(currentMode || 'all') : String(modeInput || '').trim().toLowerCase();
      if (!['all', 'selected', 'none'].includes(mode)) {
        throw new BadRequestException(`${label} brand policy must be all, selected, or none`);
      }
      const ids = idsInput === undefined
        ? (Array.isArray(currentIds) ? currentIds : [])
        : (Array.isArray(idsInput) ? idsInput : []);
      return {
        mode,
        ids: Array.from(new Set<string>(ids.map((brandId: unknown) => String(brandId)).filter(Boolean))).slice(0, 100),
      };
    };
    const legacyPolicy = policy(input.quoteBrandSelectionMode, input.quoteBrandIds, current.quoteBrandSelectionMode, current.quoteBrandIds, 'Quote');
    const tilePolicy = policy(input.tileQuoteBrandSelectionMode, input.tileQuoteBrandIds, current.tileQuoteBrandSelectionMode || legacyPolicy.mode, current.tileQuoteBrandIds || legacyPolicy.ids, 'Tile & Chemical quote');
    const cpSanitaryPolicy = policy(input.cpSanitaryQuoteBrandSelectionMode, input.cpSanitaryQuoteBrandIds, current.cpSanitaryQuoteBrandSelectionMode || legacyPolicy.mode, current.cpSanitaryQuoteBrandIds || legacyPolicy.ids, 'CP & Sanitary quote');
    const publicPriceMode = input.publicPriceMode === undefined ? (current as any).publicPriceMode || 'mrp' : String(input.publicPriceMode || '').trim().toLowerCase();
    if (!['hidden', 'mrp', 'nrp'].includes(publicPriceMode)) throw new BadRequestException('Customer page price must be hidden, mrp or nrp');
    const documentNumberingPeriod = input.documentNumberingPeriod === undefined || input.documentNumberingPeriod === null ? (current as any).documentNumberingPeriod || 'calendar' : String(input.documentNumberingPeriod).trim().toLowerCase();
    if (!['calendar', 'financial'].includes(documentNumberingPeriod)) throw new BadRequestException('Numbering must restart each calendar year or each financial year');
    // Stickers and customer pages are built on this address, so it is kept whole and never emptied.
    const typedAddress = String(input.canonicalAppUrl ?? '').trim();
    const canonicalAppUrl = typedAddress ? appAddress(typedAddress) : current.canonicalAppUrl;
    if (typedAddress && !canonicalAppUrl) throw new BadRequestException('Enter the app address as a web address, for example https://erp.example.in');
    const settings = await this.prisma.appSetting.update({
      where: { id: current.id },
      data: {
        canonicalAppUrl,
        quotePrefix: input.quotePrefix ?? current.quotePrefix,
        challanPrefix: input.challanPrefix ?? current.challanPrefix,
        approvalDiscountThreshold: input.approvalDiscountThreshold ?? current.approvalDiscountThreshold,
        companyName: input.companyName ?? current.companyName,
        logoUrl: input.logoUrl ?? (current.logoUrl === '/brand/marble-park-logo.jpg' ? '/brand/marble-park-logo.png' : current.logoUrl),
        companyAddress: input.companyAddress ?? current.companyAddress,
        gstNumber: input.gstNumber ?? current.gstNumber,
        website: input.website ?? current.website,
        quotationTitle: input.quotationTitle ?? current.quotationTitle,
        documentTagline: input.documentTagline ?? current.documentTagline,
        // An empty value puts the showroom photo back.
        selectionCoverImage: input.selectionCoverImage === undefined || input.selectionCoverImage === null
          ? (current as any).selectionCoverImage || '/brand/showroom-front.jpg'
          : String(input.selectionCoverImage).trim() || '/brand/showroom-front.jpg',
        defaultTerms: input.defaultTerms ?? current.defaultTerms,
        ...(input.quoteTermSets === undefined || input.quoteTermSets === null ? {} : { quoteTermSets: this.termSets(input.quoteTermSets) as any }),
        bankDetails: input.bankDetails ?? current.bankDetails,
        documentFooter: input.documentFooter ?? current.documentFooter,
        quoteBrandSelectionMode: legacyPolicy.mode,
        quoteBrandIds: legacyPolicy.ids,
        tileQuoteBrandSelectionMode: tilePolicy.mode,
        tileQuoteBrandIds: tilePolicy.ids,
        cpSanitaryQuoteBrandSelectionMode: cpSanitaryPolicy.mode,
        cpSanitaryQuoteBrandIds: cpSanitaryPolicy.ids,
        supportPhone: input.supportPhone ?? current.supportPhone,
        supportEmail: input.supportEmail ?? current.supportEmail,
        publicCatalogueEnabled: input.publicCatalogueEnabled ?? (current as any).publicCatalogueEnabled ?? true,
        publicPriceMode,
        documentNumberingPeriod,
        invoiceGstSplitEnabled: input.invoiceGstSplitEnabled ?? (current as any).invoiceGstSplitEnabled ?? false,
        quoteExpiryEnabled: input.quoteExpiryEnabled ?? (current as any).quoteExpiryEnabled ?? false,
        confirmSalesNonCash: input.confirmSalesNonCash ?? current.confirmSalesNonCash,
        mixedShadeOwnerOnly: input.mixedShadeOwnerOnly ?? current.mixedShadeOwnerOnly,
        showBalanceOnSlip: input.showBalanceOnSlip ?? current.showBalanceOnSlip,
        trackCreditMoney: input.trackCreditMoney ?? current.trackCreditMoney,
        ewayReminderValue: input.ewayReminderValue == null ? current.ewayReminderValue : this.settingNumber(input.ewayReminderValue, 0, 100000000, 'The e-way bill value'),
        stoneWastageLimit: input.stoneWastageLimit == null ? current.stoneWastageLimit : this.settingNumber(input.stoneWastageLimit, 0, 100, 'The wastage limit'),
        updatedAt: new Date(),
      },
    });
    await this.audit(actorUserId, 'settings.update', 'AppSetting', settings.id, 'Updated system settings', input);
    return settings;
  }

  private settingNumber(value: unknown, min: number, max: number, label: string) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > max) throw new BadRequestException(`${label} must be between ${min.toLocaleString('en-IN')} and ${max.toLocaleString('en-IN')}.`);
    return max === 100 ? Math.round(number * 100) / 100 : Math.round(number);
  }

  async resetClientWorkspace(confirm: string, _actorUserId: string) {
    if (process.env.NODE_ENV === 'production') {
      throw new BadRequestException('Workspace reset is disabled in production. Use the documented backup and restore procedure instead.');
    }
    if (confirm !== 'RESET_CLIENT_WORKSPACE') {
      throw new BadRequestException('Invalid reset confirmation');
    }

    await (this.prisma as any).customerAllocation.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).salesInvoiceLine.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).customerLedgerEntry.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    // The Reasons master stays; the record of who used which reason goes with the records it explains.
    for (const table of ['reasonUse', 'paymentRequest', 'customerPaymentChange', 'freightPaymentLine', 'freightPayment', 'supplierReturnLine', 'supplierReturn']) {
      await (this.prisma as any)[table].deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    }
    await (this.prisma as any).customerPayment.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).collectionTask.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).salesInvoice.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).customerCreditProfile.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).returnLine.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).returnOrder.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).deliveryProof.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).shipment.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).dispatchLine.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).dispatchPackage.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).stockAdjustmentApproval.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).stockCountLine.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).stockCountSession.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).stockLedgerEntry.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).stockBalanceByLocation.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).stockLocation.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).productVendor.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).reorderPolicy.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).paymentReceipt.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).documentJob.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).salesOrderLine.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).quoteLine.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).goodsReceiptLine.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).goodsReceiptNote.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).purchaseOrderLine.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).purchaseOrder.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).purchaseDemand.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await (this.prisma as any).sequenceCounter.deleteMany().catch((error: Error) => this.logger.warn(`Workspace reset step failed: ${error.message}`));
    await this.prisma.dispatchChallan.deleteMany();
    await this.prisma.dispatchLoad.deleteMany();
    await this.prisma.vehicle.deleteMany();
    await this.prisma.transporter.deleteMany();
    await this.prisma.freightRate.deleteMany();
    await this.prisma.dispatchJob.deleteMany();
    await this.prisma.reservation.deleteMany();
    await this.prisma.salesOrder.deleteMany();
    await this.prisma.activity.deleteMany();
    await this.prisma.followUpTask.deleteMany();
    await this.prisma.quote.deleteMany();
    await this.prisma.leadIntent.deleteMany();
    await this.prisma.lead.deleteMany();
    await this.prisma.inventoryMovement.deleteMany();
    await this.prisma.inventoryInwardBatch.deleteMany();
    await this.prisma.inventoryBalance.deleteMany();
    await this.prisma.notification.deleteMany();
    await this.prisma.auditEvent.deleteMany();
    await this.prisma.customer.deleteMany();
    await this.prisma.vendor.deleteMany();
    await (this.prisma as any).architect.deleteMany();
    await this.prisma.product.deleteMany();
    await this.prisma.productBrand.deleteMany();
    await this.prisma.productCategory.deleteMany();
    await this.prisma.productFinish.deleteMany();
    await (this.prisma as any).tileSize.deleteMany();
    await this.prisma.passwordResetToken.deleteMany();
    await this.prisma.session.deleteMany();

    const resetAdminPassword = String(process.env.CLIENT_RESET_ADMIN_PASSWORD || '');
    if (resetAdminPassword.length < 12) {
      throw new BadRequestException('CLIENT_RESET_ADMIN_PASSWORD must be configured with at least 12 characters for a disposable test reset');
    }
    const passwordHash = await bcrypt.hash(resetAdminPassword, 12);
    await this.prisma.user.deleteMany({ where: { email: { not: 'admin@marblepark.com' } } });
    await this.prisma.user.upsert({
      where: { email: 'admin@marblepark.com' },
      update: { name: 'Marble Park Admin', role: 'admin', phone: '9820098199', active: true, passwordHash },
      create: {
        id: ulid(),
        email: 'admin@marblepark.com',
        passwordHash,
        name: 'Marble Park Admin',
        role: 'admin',
        phone: '9820098199',
        active: true,
      },
    });

    const catalogueImageRoot = process.env.CATALOGUE_IMAGE_STORAGE_DIR || path.resolve(process.cwd(), '../../apps/web/public/catalogue-images');
    for (const folder of [path.join(catalogueImageRoot, 'manual')]) {
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(folder, { recursive: true });
    }

    const counts = {
      users: await this.prisma.user.count(),
      products: await this.prisma.product.count(),
      customers: await this.prisma.customer.count(),
      leads: await this.prisma.lead.count(),
      quotes: await this.prisma.quote.count(),
      productImages: await this.countProductsWithImages(),
      inventoryBalances: await this.prisma.inventoryBalance.count(),
    };
    return { ok: true, counts };
  }

  async auditEvents(args?: { entityType?: string; entityId?: string; take?: number }) {
    const where: any = {};
    if (args?.entityType) where.entityType = args.entityType;
    if (args?.entityId) where.entityId = args.entityId;
    return this.prisma.auditEvent.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(Number(args?.take) || 100, 1), 1000),
    });
  }

  private async countProductsWithImages() {
    const products = await this.prisma.product.findMany({ select: { media: true } });
    return products.filter((product) => {
      const media: any = product.media || {};
      return Boolean(media.primary || (Array.isArray(media.gallery) && media.gallery.length));
    }).length;
  }

  async productCategories(args?: { status?: string }) {
    await this.backfillProductCategories();
    const where: any = {};
    if (args?.status) where.status = args.status;
    return this.prisma.productCategory.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async productBrands(args?: { status?: string }) {
    await this.backfillProductMasterValues('brand');
    const where: any = {};
    if (args?.status) where.status = args.status;
    return this.prisma.productBrand.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async productFinishes(args?: { status?: string }) {
    await this.backfillProductMasterValues('finish');
    const where: any = {};
    if (args?.status) where.status = args.status;
    return this.prisma.productFinish.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async tileSizes(args?: { status?: string }) {
    await this.backfillTileSizes();
    const where: any = {};
    if (args?.status) where.status = args.status;
    return (this.prisma as any).tileSize.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  async upsertProductCategory(input: any, actorUserId: string) {
    const name = String(input.name || '').trim();
    if (!name) throw new BadRequestException('Category name is required');
    const existing = input.id ? await this.prisma.productCategory.findUnique({ where: { id: String(input.id) } }) : null;
    if (input.id && !existing) throw new BadRequestException('Category no longer exists');
    this.assertExpectedUpdatedAt(existing, input.expectedUpdatedAt, 'category');
    const code = String(input.code || this.slugCode(name)).trim().toUpperCase();
    const duplicate = await this.prisma.productCategory.findFirst({ where: { OR: [{ name: { equals: name, mode: 'insensitive' } }, { code }], ...(input.id ? { id: { not: String(input.id) } } : {}) } });
    if (duplicate) throw new BadRequestException(`Category name or code is already used by ${duplicate.name}`);
    const data = {
      name,
      code,
      description: input.description || '',
      status: input.status || 'active',
      sortOrder: Number(input.sortOrder || 0),
      metadata: { ...((existing?.metadata as any) || {}), ...(input.metadata || {}) },
      updatedAt: new Date(),
    };
    return this.prisma.$transaction(async (tx) => {
      const category = existing
        ? await this.updateMasterRow(tx.productCategory, existing.id, existing.updatedAt, data, 'category')
        : await tx.productCategory.create({ data: { id: ulid(), ...data } });
      await tx.auditEvent.create({ data: this.auditData(actorUserId, existing ? 'master.category.update' : 'master.category.create', 'ProductCategory', category.id, `${existing ? 'Updated' : 'Created'} inventory category ${category.name}`, { before: existing, after: category }) });
      return category;
    });
  }

  async upsertProductBrand(input: any, actorUserId: string) {
    return this.upsertProductMasterValue('brand', input, actorUserId);
  }

  async upsertProductFinish(input: any, actorUserId: string) {
    return this.upsertProductMasterValue('finish', input, actorUserId);
  }

  async upsertTileSize(input: any, actorUserId: string) {
    const name = String(input.name || '').trim();
    const code = String(input.code || '').trim().toUpperCase();
    if (!name) throw new Error('Tile size name is required');
    if (!code) throw new Error('Tile size code is required');
    const existing = input.id ? await this.prisma.tileSize.findUnique({ where: { id: String(input.id) } }) : null;
    if (input.id && !existing) throw new BadRequestException('Tile size no longer exists');
    this.assertExpectedUpdatedAt(existing, input.expectedUpdatedAt, 'tile size');
    const duplicateCode = await (this.prisma as any).tileSize.findFirst({ where: { OR: [{ code }, { name: { equals: name, mode: 'insensitive' } }], ...(input.id ? { id: { not: input.id } } : {}) } });
    if (duplicateCode) throw new Error(`Tile size code ${code} is already used by ${duplicateCode.name}`);
    const uom = String(input.uom || 'BOX').trim().toUpperCase() === 'PC' ? 'PC' : 'BOX';
    const positive = (value: any, label: string) => {
      if (value === undefined || value === null || value === '') return null;
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0) throw new BadRequestException(`${label} must be greater than zero`);
      return number;
    };
    const widthMm = positive(input.widthMm, 'Width');
    const heightMm = positive(input.heightMm, 'Height');
    const thicknessMm = positive(input.thicknessMm, 'Thickness');
    const derivedSqM = widthMm && heightMm ? (widthMm * heightMm) / 1_000_000 : null;
    const areaPerPieceSqM = positive(input.areaPerPieceSqM, 'Area per piece') || derivedSqM;
    const areaPerPieceSqFt = positive(input.areaPerPieceSqFt, 'Area per piece in square feet') || (areaPerPieceSqM ? areaPerPieceSqM * 10.7639104167 : null);
    const pcsPerBox = Math.max(0, Math.trunc(Number(input.pcsPerBox || 0)));
    const data = {
      name,
      code,
      uom,
      pcsPerBox,
      widthMm,
      heightMm,
      thicknessMm,
      areaPerPieceSqM,
      areaPerPieceSqFt,
      areaPerBoxSqM: areaPerPieceSqM && pcsPerBox ? areaPerPieceSqM * pcsPerBox : null,
      areaPerBoxSqFt: areaPerPieceSqFt && pcsPerBox ? areaPerPieceSqFt * pcsPerBox : null,
      description: input.description || '',
      status: input.status || 'active',
      sortOrder: Number(input.sortOrder || 0),
      metadata: { ...((existing?.metadata as any) || {}), ...(input.metadata || {}) },
      updatedAt: new Date(),
    };
    return this.prisma.$transaction(async (tx) => {
      const tileSize = existing
        ? await this.updateMasterRow(tx.tileSize, existing.id, existing.updatedAt, data, 'tile size')
        : await tx.tileSize.create({ data: { id: ulid(), ...data } });
      await tx.auditEvent.create({ data: this.auditData(actorUserId, existing ? 'master.tile_size.update' : 'master.tile_size.create', 'TileSize', tileSize.id, `${existing ? 'Updated' : 'Created'} tile size ${tileSize.name}`, { before: existing, after: tileSize }) });
      // Variants copy box coverage from this size when saved. Every save of a
      // size brings its variants back in step, so quotes never use a stale area.
      const areaPerPiece = Number(tileSize.areaPerPieceSqFt || 0);
      if (existing && areaPerPiece > 0) {
        const variants = await tx.product.findMany({ where: { tileSizeId: tileSize.id }, select: { id: true, sku: true, piecesPerPack: true, coveragePerPack: true } });
        const changed: Array<{ sku: string; from: number; to: number }> = [];
        for (const variant of variants) {
          const coverage = Number((areaPerPiece * Math.max(1, Number(variant.piecesPerPack || 1))).toFixed(6));
          if (Math.abs(coverage - Number(variant.coveragePerPack || 0)) <= 0.0001) continue;
          await tx.product.update({ where: { id: variant.id }, data: { coveragePerPack: coverage, updatedAt: new Date() } });
          changed.push({ sku: variant.sku, from: Number(variant.coveragePerPack || 0), to: coverage });
        }
        if (changed.length) {
          await tx.auditEvent.create({ data: this.auditData(actorUserId, 'master.tile_size.coverage_sync', 'TileSize', tileSize.id, `Updated box coverage on ${changed.length} variant(s) of ${tileSize.name}`, { changed: changed.slice(0, 2000) }) });
        }
      }
      return tileSize;
    }, { timeout: 60000 });
  }

  async vendors(args?: { search?: string; status?: string; take?: number }) {
    const where: any = {};
    if (args?.status) where.status = args.status;
    if (args?.search) {
      where.OR = [
        { name: { contains: args.search, mode: 'insensitive' } },
        { phone: { contains: args.search, mode: 'insensitive' } },
        { email: { contains: args.search, mode: 'insensitive' } },
        { gstNo: { contains: args.search, mode: 'insensitive' } },
        { city: { contains: args.search, mode: 'insensitive' } },
        { contactPerson: { contains: args.search, mode: 'insensitive' } },
      ];
    }
    return this.prisma.vendor.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: Math.min(Math.max(Number(args?.take) || 100, 1), 1000),
    });
  }

  /** Active and total vendors, for the master page header (not limited by the list's page size). */
  async masterCounts(kind: 'vendor' | 'architect') {
    const model = kind === 'vendor' ? this.prisma.vendor : (this.prisma as any).architect;
    const [total, inactive] = await Promise.all([model.count(), model.count({ where: { status: 'inactive' } })]);
    return { total, active: total - inactive };
  }

  async upsertVendor(input: any, actorUserId: string) {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('Vendor name is required');
    const data = {
      name,
      phone: input.phone || '',
      email: input.email || '',
      gstNo: input.gstNo || '',
      address: input.address || '',
      city: input.city || '',
      state: input.state || '',
      contactPerson: input.contactPerson || '',
      category: input.category || '',
      status: input.status || 'active',
      notes: input.notes || '',
      metadata: input.metadata || {},
      updatedAt: new Date(),
    };
    const vendor = input.id
      ? await this.prisma.vendor.update({ where: { id: input.id }, data })
      : await this.prisma.vendor.create({ data: { id: ulid(), ...data } });
    await this.audit(actorUserId, 'master.vendor.save', 'Vendor', vendor.id, `Saved vendor ${vendor.name}`, data);
    return vendor;
  }

  async architects(args?: { search?: string; status?: string; take?: number }) {
    const where: any = {};
    if (args?.status) where.status = args.status;
    if (args?.search) {
      where.OR = [
        { name: { contains: args.search, mode: 'insensitive' } },
        { phone: { contains: args.search, mode: 'insensitive' } },
        { email: { contains: args.search, mode: 'insensitive' } },
        { firmName: { contains: args.search, mode: 'insensitive' } },
        { city: { contains: args.search, mode: 'insensitive' } },
        { registrationNo: { contains: args.search, mode: 'insensitive' } },
      ];
    }
    return (this.prisma as any).architect.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: Math.min(Math.max(Number(args?.take) || 100, 1), 1000),
    });
  }

  async upsertArchitect(input: any, actorUserId: string) {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('Architect name is required');
    const status = String(input.status || 'active').trim().toLowerCase();
    if (!['active', 'inactive'].includes(status)) throw new Error('Architect status must be active or inactive');
    const data = {
      name,
      phone: input.phone || '',
      email: input.email || '',
      firmName: input.firmName || '',
      city: input.city || '',
      address: input.address || '',
      registrationNo: input.registrationNo || '',
      status,
      notes: input.notes || '',
      metadata: input.metadata || {},
      updatedAt: new Date(),
    };
    const architect = input.id
      ? await (this.prisma as any).architect.update({ where: { id: input.id }, data })
      : await (this.prisma as any).architect.create({ data: { id: ulid(), ...data } });
    await this.audit(actorUserId, 'master.architect.save', 'Architect', architect.id, `Saved architect ${architect.name}`, data);
    return architect;
  }

  async audit(actorUserId: string, action: string, entityType: string, entityId: string, summary: string, metadata: any = {}) {
    return this.prisma.auditEvent.create({
      data: {
        id: ulid(),
        actorUserId,
        action,
        entityType,
        entityId,
        summary,
        metadata,
      },
    });
  }

  private async backfillProductCategories() {
    const [existing, productCategories] = await Promise.all([
      this.prisma.productCategory.findMany({ select: { name: true } }),
      this.prisma.product.findMany({
        select: { category: true },
        distinct: ['category'],
      }),
    ]);
    const existingNames = new Set(existing.map((row) => row.name));
    for (const row of productCategories) {
      const name = String(row.category || '').trim();
      if (!name || existingNames.has(name)) continue;
      await this.prisma.productCategory.create({
        data: {
          id: ulid(),
          name,
          code: this.slugCode(name),
          description: 'Backfilled from existing product master',
          status: 'active',
          sortOrder: 100,
          metadata: { source: 'product-backfill' },
          updatedAt: new Date(),
        },
      });
      existingNames.add(name);
    }
  }

  private async backfillProductMasterValues(kind: 'brand' | 'finish') {
    const delegate: any = kind === 'brand' ? this.prisma.productBrand : this.prisma.productFinish;
    const productField = kind === 'brand' ? 'brand' : 'finish';
    const [existing, productValues] = await Promise.all([
      delegate.findMany({ select: { name: true } }),
      this.prisma.product.findMany({
        select: { [productField]: true } as any,
        distinct: [productField] as any,
      } as any),
    ]);
    const existingNames = new Set(existing.map((row: any) => row.name));
    for (const row of productValues as any[]) {
      const name = String(row[productField] || '').trim();
      if (!name || existingNames.has(name)) continue;
      await delegate.create({
        data: {
          id: ulid(),
          name,
          code: this.slugCode(name),
          description: `Backfilled from existing product ${kind}`,
          status: 'active',
          sortOrder: 100,
          metadata: { source: 'product-backfill' },
          updatedAt: new Date(),
        },
      });
      existingNames.add(name);
    }
  }

  private async backfillTileSizes() {
    const tileDelegate = (this.prisma as any).tileSize;
    const [existing, tileProducts] = await Promise.all([
      tileDelegate.findMany({ select: { name: true } }),
      this.prisma.product.findMany({
        where: { category: { equals: 'Tiles', mode: 'insensitive' } as any },
        select: { dimensions: true, unit: true },
        distinct: ['dimensions'],
      } as any),
    ]);
    const existingNames = new Set(existing.map((row: any) => row.name));
    for (const product of tileProducts as any[]) {
      const name = String(product.dimensions || '').trim();
      if (!name || existingNames.has(name)) continue;
      const uom = String(product.unit || 'BOX').toUpperCase() === 'PC' ? 'PC' : 'BOX';
      await tileDelegate.create({
        data: {
          id: ulid(),
          name,
          code: this.slugCode(name),
          uom,
          pcsPerBox: 0,
          description: 'Backfilled from tile products in Product Master',
          status: 'active',
          sortOrder: 100,
          metadata: { source: 'product-backfill' },
          updatedAt: new Date(),
        },
      });
      existingNames.add(name);
    }
  }

  private async upsertProductMasterValue(kind: 'brand' | 'finish', input: any, actorUserId: string) {
    const name = String(input.name || '').trim();
    const label = kind === 'brand' ? 'Brand' : 'Finish';
    if (!name) throw new BadRequestException(`${label} name is required`);
    const delegate: any = kind === 'brand' ? this.prisma.productBrand : this.prisma.productFinish;
    const existing = input.id ? await delegate.findUnique({ where: { id: String(input.id) } }) : null;
    if (input.id && !existing) throw new BadRequestException(`${label} no longer exists`);
    this.assertExpectedUpdatedAt(existing, input.expectedUpdatedAt, kind);
    const code = String(input.code || this.slugCode(name)).trim().toUpperCase();
    const duplicate = await delegate.findFirst({ where: { OR: [{ name: { equals: name, mode: 'insensitive' } }, { code: { equals: code, mode: 'insensitive' } }], ...(input.id ? { id: { not: String(input.id) } } : {}) } });
    if (duplicate) throw new BadRequestException(`${label} name or code is already used by ${duplicate.name}`);
    const data = {
      name,
      code,
      description: input.description || '',
      status: input.status || 'active',
      sortOrder: Number(input.sortOrder || 0),
      metadata: { ...((existing?.metadata as any) || {}), ...(input.metadata || {}) },
      updatedAt: new Date(),
    };
    return this.prisma.$transaction(async (tx: any) => {
      const txDelegate = kind === 'brand' ? tx.productBrand : tx.productFinish;
      const value = existing
        ? await this.updateMasterRow(txDelegate, existing.id, existing.updatedAt, data, kind)
        : await txDelegate.create({ data: { id: ulid(), ...data } });
      await tx.auditEvent.create({ data: this.auditData(actorUserId, `master.${kind}.${existing ? 'update' : 'create'}`, kind === 'brand' ? 'ProductBrand' : 'ProductFinish', value.id, `${existing ? 'Updated' : 'Created'} product ${kind} ${value.name}`, { before: existing, after: value }) });
      return value;
    });
  }

  private assertExpectedUpdatedAt(existing: any, expectedUpdatedAt: unknown, label: string) {
    if (!existing || !expectedUpdatedAt) return;
    const expected = new Date(String(expectedUpdatedAt));
    if (!Number.isFinite(expected.getTime()) || new Date(existing.updatedAt).getTime() !== expected.getTime()) {
      throw new BadRequestException(`This ${label} was changed by another user. Refresh it before saving.`);
    }
  }

  private async updateMasterRow(delegate: any, id: string, updatedAt: Date, data: any, label: string) {
    const result = await delegate.updateMany({ where: { id, updatedAt }, data });
    if (result.count !== 1) throw new BadRequestException(`This ${label} was changed by another user. Refresh it before saving.`);
    return delegate.findUniqueOrThrow({ where: { id } });
  }

  private auditData(actorUserId: string, action: string, entityType: string, entityId: string, summary: string, metadata: any) {
    return { id: ulid(), actorUserId, action, entityType, entityId, summary, metadata };
  }

  private slugCode(value: string) {
    return value
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32);
  }
}
