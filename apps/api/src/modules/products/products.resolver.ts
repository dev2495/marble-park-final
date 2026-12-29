import { Resolver, Query, Mutation, Args, ID, InputType, Field, ObjectType, Int, Context, GraphQLISODateTime } from '@nestjs/graphql';
import { canViewCommercialCost } from '../common/cost-visibility';
import { stoneView } from '../common/stone-view';
import { ProductsService } from './products.service';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requirePermission, requireSession } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { ProductMrpBulkService } from './product-mrp-bulk.service';

@ObjectType()
export class ProductOutput {
  @Field()
  id!: string;

  @Field({ nullable: true })
  sku?: string;

  @Field({ nullable: true }) internalCode?: string;

  @Field({ nullable: true })
  name?: string;

  @Field({ nullable: true })
  category?: string;

  @Field({ nullable: true })
  brand?: string;

  @Field({ nullable: true })
  finish?: string;

  @Field({ nullable: true })
  dimensions?: string;

  @Field({ nullable: true })
  unit?: string;

  @Field(() => Number, { nullable: true }) defaultMrpInclusive?: number;
  @Field(() => Number, { nullable: true }) defaultNrpInclusive?: number;
  @Field(() => Number, { nullable: true }) floorPriceInclusive?: number;
  @Field({ nullable: true }) priceRateBasis?: string;
  @Field({ nullable: true }) priceUom?: string;
  @Field(() => GraphQLISODateTime, { nullable: true }) mrpVerifiedAt?: Date;
  @Field({ nullable: true }) mrpVerifiedById?: string;
  @Field({ nullable: true }) mrpSource?: string;
  @Field(() => GraphQLISODateTime, { nullable: true }) pricingEffectiveFrom?: Date;
  @Field({ nullable: true }) pricingVersion?: string;

  @Field({ nullable: true })
  taxClass?: string;

  @Field({ nullable: true })
  status?: string;

  @Field({ nullable: true })
  description?: string;

  @Field(() => GraphQLJSON, { nullable: true })
  media?: any;

  @Field({ nullable: true }) categoryId?: string;
  @Field({ nullable: true }) brandId?: string;
  @Field({ nullable: true }) finishId?: string;
  @Field({ nullable: true }) materialId?: string;
  @Field({ nullable: true }) tileSizeId?: string;
  @Field({ nullable: true }) tileDesignId?: string;
  @Field({ nullable: true }) baseUom?: string;
  @Field({ nullable: true }) purchaseUom?: string;
  @Field({ nullable: true }) salesUom?: string;
  @Field(() => Number, { nullable: true }) piecesPerPack?: number;
  @Field(() => Number, { nullable: true }) coveragePerPack?: number;
  @Field({ nullable: true }) hsnCode?: string;
  @Field({ nullable: true }) allowLoose?: boolean;
  /** regular, or one_off (came in once, will not be restocked). */
  @Field({ nullable: true }) lifecycle?: string;

  @Field(() => GraphQLISODateTime, { nullable: true })
  updatedAt?: Date;
}

@InputType()
export class CreateProductInput {
  /** Stone: granite, marble, quartz, kota or other. Its units are then fixed to sq ft. */
  @Field(() => String, { nullable: true }) stoneType?: string | null;
  @Field(() => Number, { nullable: true }) thicknessMm?: number | null;
  /** Weight of one unit sold, in kg. */
  @Field(() => Number, { nullable: true }) weightKg?: number | null;
  @Field(() => String, { nullable: true })
  sku?: string;

  @Field(() => String, { nullable: true })
  name?: string;

  @Field(() => String, { nullable: true })
  category?: string;

  @Field(() => String, { nullable: true })
  brand?: string;

  @Field(() => String, { nullable: true })
  finish?: string;

  @Field(() => String, { nullable: true })
  dimensions?: string;

  @Field(() => String, { nullable: true })
  unit?: string;

  @Field(() => Number, { nullable: true }) defaultMrpInclusive?: number;
  @Field(() => Number, { nullable: true }) defaultNrpInclusive?: number;
  @Field(() => Number, { nullable: true }) floorPriceInclusive?: number;
  @Field({ nullable: true }) priceRateBasis?: string;
  @Field({ nullable: true }) priceUom?: string;
  @Field({ nullable: true }) mrpSource?: string;
  @Field(() => String, { nullable: true }) pricingEffectiveFrom?: string;

  @Field(() => String, { nullable: true })
  taxClass?: string;

  @Field(() => String, { nullable: true })
  description?: string;

  @Field(() => String, { nullable: true })
  status?: string;

  @Field(() => GraphQLJSON, { nullable: true })
  media?: any;

  @Field({ nullable: true }) internalCode?: string;
  @Field({ nullable: true }) materialId?: string;
  @Field({ nullable: true }) tileSizeId?: string;
  @Field({ nullable: true }) tileDesignId?: string;
  @Field({ nullable: true }) baseUom?: string;
  @Field({ nullable: true }) purchaseUom?: string;
  @Field({ nullable: true }) salesUom?: string;
  @Field(() => Number, { nullable: true }) piecesPerPack?: number;
  @Field(() => Number, { nullable: true }) coveragePerPack?: number;
  @Field({ nullable: true }) hsnCode?: string;
  @Field({ nullable: true }) allowLoose?: boolean;

}

@InputType()
export class UpdateProductInput {
  /** Stone: granite, marble, quartz, kota or other. Its units are then fixed to sq ft. */
  @Field(() => String, { nullable: true }) stoneType?: string | null;
  @Field(() => Number, { nullable: true }) thicknessMm?: number | null;
  /** Weight of one unit sold, in kg. */
  @Field(() => Number, { nullable: true }) weightKg?: number | null;
  @Field(() => String, { nullable: true })
  name?: string;

  @Field(() => String, { nullable: true })
  category?: string;

  @Field(() => String, { nullable: true })
  brand?: string;

  @Field(() => String, { nullable: true })
  finish?: string;

  @Field(() => String, { nullable: true })
  dimensions?: string;

  @Field(() => String, { nullable: true })
  unit?: string;

  @Field(() => Number, { nullable: true }) defaultMrpInclusive?: number;
  @Field(() => Number, { nullable: true }) defaultNrpInclusive?: number;
  @Field(() => Number, { nullable: true }) floorPriceInclusive?: number;
  @Field({ nullable: true }) priceRateBasis?: string;
  @Field({ nullable: true }) priceUom?: string;
  @Field({ nullable: true }) mrpSource?: string;
  @Field({ nullable: true }) mrpChangeReason?: string;
  @Field(() => String, { nullable: true }) pricingEffectiveFrom?: string;

  @Field(() => String, { nullable: true })
  taxClass?: string;

  @Field(() => String, { nullable: true })
  description?: string;

  @Field(() => String, { nullable: true })
  status?: string;

  @Field(() => GraphQLJSON, { nullable: true })
  media?: any;

  @Field(() => String, { nullable: true })
  expectedUpdatedAt?: string;

  @Field({ nullable: true }) internalCode?: string;
  @Field({ nullable: true }) materialId?: string;
  @Field({ nullable: true }) tileSizeId?: string;
  @Field({ nullable: true }) tileDesignId?: string;
  @Field({ nullable: true }) baseUom?: string;
  @Field({ nullable: true }) purchaseUom?: string;
  @Field({ nullable: true }) salesUom?: string;
  @Field(() => Number, { nullable: true }) piecesPerPack?: number;
  @Field(() => Number, { nullable: true }) coveragePerPack?: number;
  @Field({ nullable: true }) hsnCode?: string;
  @Field({ nullable: true }) allowLoose?: boolean;
}

@InputType()
class DisplaySampleInput {
  @Field() productId!: string;
  @Field({ nullable: true }) internalCode?: string;
  @Field({ nullable: true }) locationId?: string;
  @Field({ nullable: true }) displayZone?: string;
  @Field({ nullable: true }) displayPosition?: string;
  @Field({ nullable: true }) imageUrl?: string;
  @Field({ nullable: true }) installedAt?: string;
  @Field({ nullable: true }) sourceLotId?: string;
  @Field({ nullable: true, description: 'Where the lot is taken from. Left out = the place the display stands in.' }) sourceLocationId?: string;
  @Field(() => Number, { nullable: true }) issuedQuantity?: number;
  @Field({ nullable: true }) condition?: string;
  @Field({ nullable: true }) nextInspectionAt?: string;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class UpdateDisplaySampleInput {
  @Field({ nullable: true }) internalCode?: string;
  @Field({ nullable: true }) locationId?: string;
  @Field({ nullable: true }) displayZone?: string;
  @Field({ nullable: true }) displayPosition?: string;
  @Field({ nullable: true }) imageUrl?: string;
  @Field({ nullable: true }) status?: string;
  @Field({ nullable: true }) condition?: string;
  @Field({ nullable: true }) lastInspectedAt?: string;
  @Field({ nullable: true }) nextInspectionAt?: string;
  @Field({ nullable: true }) removalReason?: string;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class DisplaySampleTransitionInput {
  @Field() action!: string;
  @Field() reason!: string;
  @Field({ nullable: true }) condition?: string;
  @Field(() => Number, { nullable: true }) returnQuantity?: number;
  @Field({ nullable: true }) nextInspectionAt?: string;
}

@InputType()
class ProductAliasInput {
  @Field(() => ID) productId!: string;
  @Field() type!: string;
  @Field() value!: string;
  @Field({ nullable: true }) isPrimary?: boolean;
}

@InputType()
class TileDesignInput {
  @Field({ nullable: true }) id?: string;
  @Field() designCode!: string;
  @Field() name!: string;
  @Field({ nullable: true }) brand?: string;
  @Field({ nullable: true }) collection?: string;
  @Field({ nullable: true }) material?: string;
  @Field({ nullable: true }) surface?: string;
  @Field({ nullable: true }) style?: string;
  @Field({ nullable: true }) colour?: string;
  @Field({ nullable: true }) pattern?: string;
  @Field(() => GraphQLJSON, { nullable: true }) usage?: any;
  @Field({ nullable: true }) origin?: string;
  @Field({ nullable: true }) description?: string;
  @Field(() => GraphQLJSON, { nullable: true }) media?: any;
  @Field(() => GraphQLJSON, { nullable: true }) tags?: any;
  @Field({ nullable: true }) status?: string;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class TileVariantInput {
  @Field({ nullable: true }) id?: string;
  @Field() tileDesignId!: string;
  @Field() tileSizeId!: string;
  @Field({ nullable: true }) sku?: string;
  @Field({ nullable: true }) internalCode?: string;
  @Field({ nullable: true }) finish?: string;
  @Field({ nullable: true }) piecesPerPack?: number;
  @Field({ nullable: true }) purchaseUom?: string;
  @Field({ nullable: true }) salesUom?: string;
  @Field({ nullable: true }) allowLoose?: boolean;
  @Field({ nullable: true }) hsnCode?: string;
  @Field({ nullable: true }) defaultMrpInclusive?: number;
  @Field({ nullable: true }) defaultNrpInclusive?: number;
  @Field({ nullable: true }) floorPriceInclusive?: number;
  @Field({ nullable: true }) priceRateBasis?: string;
  @Field({ nullable: true }) priceUom?: string;
  @Field({ nullable: true }) mrpSource?: string;
  @Field({ nullable: true }) mrpChangeReason?: string;
  @Field({ nullable: true }) pricingEffectiveFrom?: string;
  @Field({ nullable: true }) expectedUpdatedAt?: string;
  @Field({ nullable: true }) status?: string;
  @Field({ nullable: true }) alias?: string;
}

@InputType()
class ProductPricingCompletionInput {
  @Field() productId!: string;
  @Field(() => Number) defaultMrpInclusive!: number;
  @Field(() => Number, { nullable: true }) defaultNrpInclusive?: number;
  @Field(() => Number, { nullable: true }) floorPriceInclusive?: number;
  @Field({ nullable: true }) priceRateBasis?: string;
  @Field({ nullable: true }) priceUom?: string;
  @Field({ nullable: true }) mrpSource?: string;
  @Field({ nullable: true }) mrpChangeReason?: string;
  @Field({ nullable: true }) pricingEffectiveFrom?: string;
  @Field({ nullable: true }) expectedUpdatedAt?: string;
}

@Resolver()
export class ProductsResolver {
  constructor(
    private products: ProductsService,
    private mrpBulk: ProductMrpBulkService,
    private prisma: PrismaService,
  ) {}

  @Query(() => [ProductOutput], { name: 'products' })
  async getProducts(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('category', { nullable: true }) category?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('includeInactive', { nullable: true }) includeInactive?: boolean,
  ) {
    await requireSession(this.prisma, ctx);
    return this.products.findAll({ search, category, take, skip, includeInactive });
  }

  @Query(() => ProductOutput)
  async product(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.findById(id);
  }

  @Query(() => [ProductOutput])
  async productsByIds(@Args('ids', { type: () => [ID] }) ids: string[], @Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.findByIds(ids);
  }

  @Query(() => [String])
  async productCategories(@Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.getCategories();
  }

  @Query(() => [String])
  async productBrands(@Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.getBrands();
  }

  @Query(() => [String])
  async productFinishes(@Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.getFinishes();
  }

  @Query(() => GraphQLJSON)
  async productStats(@Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.getStats();
  }

  @Query(() => GraphQLJSON)
  async productMasters(@Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.getMasters();
  }

  @Query(() => [GraphQLJSON])
  async displaySamples(
    @Context() ctx: GraphqlRequestContext,
    @Args('productId', { nullable: true }) productId?: string,
    @Args('locationId', { nullable: true }) locationId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requireSession(this.prisma, ctx);
    return stoneView(await this.products.displaySamples({ productId, locationId, status, take }));
  }

  @Query(() => GraphQLJSON)
  async displaySamplesPage(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('locationId', { nullable: true }) locationId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('sort', { nullable: true }) sort?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requireSession(this.prisma, ctx);
    return stoneView(await this.products.displaySamplesPage({ search, locationId, status, sort, skip, take }));
  }

  @Query(() => GraphQLJSON)
  async tileDesignStats(@Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.tileDesignStats();
  }

  @Query(() => GraphQLJSON)
  async tileDesignsPage(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('readiness', { nullable: true }) readiness?: string,
    @Args('source', { nullable: true }) source?: string,
    @Args('sort', { nullable: true }) sort?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requireSession(this.prisma, ctx);
    return this.products.tileDesignsPage({ search, status, readiness, source, sort, skip, take });
  }

  @Query(() => GraphQLJSON)
  async tileVariantsPage(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('tileDesignId', { nullable: true }) tileDesignId?: string,
    @Args('tileSizeId', { nullable: true }) tileSizeId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('sort', { nullable: true }) sort?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requireSession(this.prisma, ctx);
    return this.products.tileVariantsPage({ search, tileDesignId, tileSizeId, status, sort, skip, take });
  }

  @Mutation(() => GraphQLJSON)
  async saveTileDesign(@Args('input') input: TileDesignInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.saveTileDesign(input, user.id);
  }

  @Query(() => GraphQLJSON)
  async tileImageMatchIndex(@Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.tileImageMatchIndex();
  }

  @Query(() => GraphQLJSON)
  async tileImageQueue(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('filter', { nullable: true }) filter?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.tileImageQueue({ search, filter, skip, take });
  }

  @Mutation(() => GraphQLJSON)
  async setTileDesignMedia(
    @Args('designId', { type: () => ID }) designId: string,
    @Args('media', { type: () => GraphQLJSON }) media: any,
    @Context() ctx: GraphqlRequestContext,
    @Args('mode', { nullable: true }) mode?: string,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.setTileDesignMedia(designId, media, mode, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async setTileVariantMedia(
    @Args('productId', { type: () => ID }) productId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('media', { type: () => GraphQLJSON, nullable: true }) media?: any,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.setTileVariantMedia(productId, media ?? null, user.id);
  }

  @Mutation(() => ProductOutput)
  async saveTileVariant(@Args('input') input: TileVariantInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.saveTileVariant(input, user.id, user.effectivePermissions.includes('pricing.manage'));
  }

  @Query(() => GraphQLJSON)
  async productPricingReadinessPage(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('sort', { nullable: true }) sort?: string,
    @Args('brand', { nullable: true }) brand?: string,
    @Args('category', { nullable: true }) category?: string,
    @Args('includeCost', { nullable: true }) includeCost?: boolean,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'pricing.manage');
    const page = await this.products.pricingReadinessPage({ search, status, sort, brand, category, includeCost, skip, take });
    // The pricing right alone does not show buying cost.
    return canViewCommercialCost(user) ? page : { ...page, rows: page.rows.map((row: any) => ({ ...row, cost: null })) };
  }

  @Query(() => GraphQLJSON)
  async productMrpBulkFilterOptions(@Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'pricing.manage');
    return this.mrpBulk.filterOptions();
  }

  @Query(() => GraphQLJSON)
  async productMrpBulkWorkbook(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('mrpStatus', { nullable: true }) mrpStatus?: string,
    @Args('brand', { nullable: true }) brand?: string,
    @Args('category', { nullable: true }) category?: string,
    @Args('selectedIds', { type: () => [String], nullable: true }) selectedIds?: string[],
    @Args('excludedIds', { type: () => [String], nullable: true }) excludedIds?: string[],
    @Args('selectAllMatching', { nullable: true }) selectAllMatching?: boolean,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'pricing.manage');
    return this.mrpBulk.workbook({ search, mrpStatus, brand, category, selectedIds, excludedIds, selectAllMatching }, user);
  }

  @Mutation(() => GraphQLJSON)
  async previewProductMrpBulkWorkbook(
    @Context() ctx: GraphqlRequestContext,
    @Args('filename') filename: string,
    @Args('contentBase64') contentBase64: string,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'pricing.manage');
    return this.mrpBulk.preview(filename, contentBase64, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async applyProductMrpBulkWorkbook(
    @Context() ctx: GraphqlRequestContext,
    @Args('filename') filename: string,
    @Args('contentBase64') contentBase64: string,
    @Args('confirmationToken') confirmationToken: string,
    @Args('reason') reason: string,
    @Args('effectiveFrom') effectiveFrom: string,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'pricing.manage');
    return this.mrpBulk.apply(filename, contentBase64, confirmationToken, reason, effectiveFrom, user);
  }

  @Query(() => GraphQLJSON)
  async productMrpHistoryPage(
    @Context() ctx: GraphqlRequestContext,
    @Args('productId', { nullable: true }) productId?: string,
    @Args('search', { nullable: true }) search?: string,
    @Args('actorUserId', { nullable: true }) actorUserId?: string,
    @Args('from', { nullable: true }) from?: string,
    @Args('to', { nullable: true }) to?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requireSession(this.prisma, ctx);
    return this.products.mrpHistoryPage({ productId, search, actorUserId, from, to, skip, take });
  }

  @Mutation(() => ProductOutput)
  async completeProductPricing(@Args('input') input: ProductPricingCompletionInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'pricing.manage');
    return this.products.completePricing(input, user.id);
  }

  @Query(() => [GraphQLJSON])
  async productAliases(@Args('productId', { type: () => ID }) productId: string, @Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.productAliases(productId);
  }

  @Mutation(() => GraphQLJSON)
  async saveProductAlias(@Args('input') input: ProductAliasInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.saveProductAlias(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async archiveProductAlias(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.archiveProductAlias(id, reason, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async createDisplaySample(@Args('input') input: DisplaySampleInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'display_assets.manage');
    return stoneView(await this.products.createDisplaySample(input, user.id));
  }

  @Mutation(() => GraphQLJSON)
  async updateDisplaySample(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: UpdateDisplaySampleInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'display_assets.manage');
    return stoneView(await this.products.updateDisplaySample(id, input, user.id, user.role));
  }

  @Mutation(() => GraphQLJSON)
  async transitionDisplaySample(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: DisplaySampleTransitionInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'display_assets.manage');
    return stoneView(await this.products.transitionDisplaySample(id, input, user.id, user.role));
  }

  @Mutation(() => ProductOutput)
  async createProduct(@Args('input') input: CreateProductInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.create(input as any, user.id, user.effectivePermissions.includes('pricing.manage'));
  }

  @Mutation(() => ProductOutput)
  async updateProduct(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: UpdateProductInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.update(id, input as any, user.id, user.effectivePermissions.includes('pricing.manage'));
  }

  /**
   * One-off item to regular item: it does come again, or (at order time) "Supplier can
   * get more". Keeps all history. Product managers, and the owner and sales manager who
   * take that call while placing an order.
   */
  @Mutation(() => ProductOutput)
  async makeProductRegular(
    @Args('id', { type: () => ID }) id: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('reason', { nullable: true }) reason?: string,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage', ['owner', 'sales_manager']);
    return this.products.makeRegular(id, user.id, reason);
  }

  /** What is left of the one-off items among these ids ("One-off · 12 Box left"); regular items are left out. */
  @Query(() => [GraphQLJSON])
  async oneOffStock(@Args('productIds', { type: () => [ID] }) productIds: string[], @Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.products.oneOffStock(productIds);
  }

  /** Archives one-off items that are sold out with nothing open on them. The worker runs the same sweep every minute. */
  @Mutation(() => GraphQLJSON)
  async archiveSoldOutOneOffItems(@Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'inventory.manage');
    return this.products.archiveSoldOutOneOffs(user.id);
  }

  @Mutation(() => ProductOutput)
  async deleteProduct(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.products.delete(id, user.id);
  }
}
