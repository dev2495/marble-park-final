import { Args, Context, Field, InputType, Mutation, ObjectType, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requireRolesOrPermission, requirePermission, requireRoles, requireSession } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { SystemService } from './system.service';

@ObjectType()
class SystemJsonOutput {
  @Field(() => GraphQLJSON)
  data!: any;
}

@InputType()
class UpdateSettingsInput {
  @Field({ nullable: true }) canonicalAppUrl?: string;
  @Field({ nullable: true }) quotePrefix?: string;
  @Field({ nullable: true }) challanPrefix?: string;
  @Field(() => Number, { nullable: true }) approvalDiscountThreshold?: number;
  @Field({ nullable: true }) companyName?: string;
  @Field({ nullable: true }) logoUrl?: string;
  @Field({ nullable: true }) companyAddress?: string;
  @Field({ nullable: true }) gstNumber?: string;
  @Field({ nullable: true }) website?: string;
  @Field({ nullable: true }) quotationTitle?: string;
  @Field({ nullable: true }) documentTagline?: string;
  @Field({ nullable: true }) selectionCoverImage?: string;
  @Field({ nullable: true }) defaultTerms?: string;
  @Field(() => GraphQLJSON, { nullable: true, description: 'Named terms to choose on a quote: [{ id, name, text }].' }) quoteTermSets?: Array<{ id?: string; name: string; text: string }>;
  @Field({ nullable: true }) bankDetails?: string;
  @Field({ nullable: true }) documentFooter?: string;
  @Field({ nullable: true }) quoteBrandSelectionMode?: string;
  @Field(() => GraphQLJSON, { nullable: true }) quoteBrandIds?: string[];
  @Field({ nullable: true }) tileQuoteBrandSelectionMode?: string;
  @Field(() => GraphQLJSON, { nullable: true }) tileQuoteBrandIds?: string[];
  @Field({ nullable: true }) cpSanitaryQuoteBrandSelectionMode?: string;
  @Field(() => GraphQLJSON, { nullable: true }) cpSanitaryQuoteBrandIds?: string[];
  @Field({ nullable: true }) supportPhone?: string;
  @Field({ nullable: true }) supportEmail?: string;
  @Field({ nullable: true }) publicCatalogueEnabled?: boolean;
  @Field({ nullable: true }) publicPriceMode?: string;
  @Field({ nullable: true }) documentNumberingPeriod?: string;
  @Field({ nullable: true }) invoiceGstSplitEnabled?: boolean;
  @Field({ nullable: true }) quoteExpiryEnabled?: boolean;
  @Field({ nullable: true }) confirmSalesNonCash?: boolean;
  @Field({ nullable: true }) mixedShadeOwnerOnly?: boolean;
  @Field({ nullable: true }) showBalanceOnSlip?: boolean;
  @Field({ nullable: true }) trackCreditMoney?: boolean;
  @Field(() => Number, { nullable: true }) ewayReminderValue?: number;
  @Field(() => Number, { nullable: true }) stoneWastageLimit?: number;
}

@InputType()
class ProductCategoryInput {
  @Field({ nullable: true }) id?: string;
  @Field({ nullable: true }) expectedUpdatedAt?: string;
  @Field() name!: string;
  @Field({ nullable: true }) code?: string;
  @Field({ nullable: true }) description?: string;
  @Field({ nullable: true }) status?: string;
  @Field(() => Number, { nullable: true }) sortOrder?: number;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class ProductBrandInput {
  @Field({ nullable: true }) id?: string;
  @Field({ nullable: true }) expectedUpdatedAt?: string;
  @Field() name!: string;
  @Field({ nullable: true }) code?: string;
  @Field({ nullable: true }) description?: string;
  @Field({ nullable: true }) status?: string;
  @Field(() => Number, { nullable: true }) sortOrder?: number;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class ProductFinishInput {
  @Field({ nullable: true }) id?: string;
  @Field({ nullable: true }) expectedUpdatedAt?: string;
  @Field() name!: string;
  @Field({ nullable: true }) code?: string;
  @Field({ nullable: true }) description?: string;
  @Field({ nullable: true }) status?: string;
  @Field(() => Number, { nullable: true }) sortOrder?: number;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class TileSizeInput {
  @Field({ nullable: true }) id?: string;
  @Field({ nullable: true }) expectedUpdatedAt?: string;
  @Field() name!: string;
  @Field({ nullable: true }) code?: string;
  @Field({ nullable: true }) uom?: string;
  @Field(() => Number, { nullable: true }) pcsPerBox?: number;
  @Field(() => Number, { nullable: true }) widthMm?: number;
  @Field(() => Number, { nullable: true }) heightMm?: number;
  @Field(() => Number, { nullable: true }) thicknessMm?: number;
  @Field(() => Number, { nullable: true }) areaPerPieceSqM?: number;
  @Field(() => Number, { nullable: true }) areaPerPieceSqFt?: number;
  @Field({ nullable: true }) description?: string;
  @Field({ nullable: true }) status?: string;
  @Field(() => Number, { nullable: true }) sortOrder?: number;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class VendorInput {
  @Field({ nullable: true }) id?: string;
  @Field() name!: string;
  @Field({ nullable: true }) phone?: string;
  @Field({ nullable: true }) email?: string;
  @Field({ nullable: true }) gstNo?: string;
  @Field({ nullable: true }) address?: string;
  @Field({ nullable: true }) city?: string;
  @Field({ nullable: true }) state?: string;
  @Field({ nullable: true }) contactPerson?: string;
  @Field({ nullable: true }) category?: string;
  @Field({ nullable: true }) status?: string;
  @Field({ nullable: true }) notes?: string;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class ArchitectInput {
  @Field({ nullable: true }) id?: string;
  @Field() name!: string;
  @Field({ nullable: true }) phone?: string;
  @Field({ nullable: true }) email?: string;
  @Field({ nullable: true }) firmName?: string;
  @Field({ nullable: true }) city?: string;
  @Field({ nullable: true }) address?: string;
  @Field({ nullable: true }) registrationNo?: string;
  @Field({ nullable: true }) status?: string;
  @Field({ nullable: true }) notes?: string;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@Resolver()
export class SystemResolver {
  constructor(private system: SystemService, private prisma: PrismaService) {}

  @Query(() => SystemJsonOutput)
  async appSettings(@Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'settings.manage');
    return { data: await this.system.getSettings() };
  }

  /** The % off MRP above which a quote waits for the owner; the quote desk warns before saving. */
  @Query(() => Number)
  async discountApprovalLimit(@Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return Number((await this.system.getSettings()).approvalDiscountThreshold);
  }

  @Query(() => SystemJsonOutput)
  async documentSettings(@Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return { data: await this.system.getDocumentSettings() };
  }

  @Mutation(() => SystemJsonOutput)
  async updateAppSettings(@Args('input') input: UpdateSettingsInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'settings.manage');
    return { data: await this.system.updateSettings(input, user.id) };
  }

  @Mutation(() => SystemJsonOutput)
  async resetClientWorkspace(@Args('confirm') confirm: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ['admin'], 'settings.manage');
    return { data: await this.system.resetClientWorkspace(confirm, user.id) };
  }

  @Query(() => [GraphQLJSON], { name: 'legacyAuditEvents' })
  async legacyAuditEvents(
    @Context() ctx: GraphqlRequestContext,
    @Args('entityType', { nullable: true }) entityType?: string,
    @Args('entityId', { nullable: true }) entityId?: string,
    @Args('take', { nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'audit.view');
    return this.system.auditEvents({ entityType, entityId, take });
  }

  @Query(() => [GraphQLJSON])
  async masterProductCategories(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true }) status?: string,
  ) {
    await requireRoles(this.prisma, ctx, ['admin', 'owner', 'inventory_manager', 'sales_manager', 'sales', 'office_staff']);
    return this.system.productCategories({ status });
  }

  @Mutation(() => SystemJsonOutput)
  async saveProductCategory(@Args('input') input: ProductCategoryInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'master_data.manage');
    return { data: await this.system.upsertProductCategory(input, user.id) };
  }

  @Query(() => [GraphQLJSON])
  async masterProductBrands(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true }) status?: string,
  ) {
    await requireRoles(this.prisma, ctx, ['admin', 'owner', 'inventory_manager', 'sales_manager', 'sales', 'office_staff']);
    return this.system.productBrands({ status });
  }

  @Mutation(() => SystemJsonOutput)
  async saveProductBrand(@Args('input') input: ProductBrandInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'master_data.manage');
    return { data: await this.system.upsertProductBrand(input, user.id) };
  }

  @Query(() => [GraphQLJSON])
  async masterProductFinishes(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true }) status?: string,
  ) {
    await requireRoles(this.prisma, ctx, ['admin', 'owner', 'inventory_manager', 'sales_manager', 'sales', 'office_staff']);
    return this.system.productFinishes({ status });
  }

  @Mutation(() => SystemJsonOutput)
  async saveProductFinish(@Args('input') input: ProductFinishInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'master_data.manage');
    return { data: await this.system.upsertProductFinish(input, user.id) };
  }

  @Query(() => [GraphQLJSON])
  async tileSizes(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true }) status?: string,
  ) {
    await requireRoles(this.prisma, ctx, ['admin', 'owner', 'inventory_manager', 'sales_manager', 'sales', 'office_staff']);
    return this.system.tileSizes({ status });
  }

  @Mutation(() => SystemJsonOutput)
  async saveTileSize(@Args('input') input: TileSizeInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'master_data.manage');
    return { data: await this.system.upsertTileSize(input, user.id) };
  }

  @Query(() => [GraphQLJSON])
  async vendors(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { nullable: true }) take?: number,
  ) {
    await requireRolesOrPermission(this.prisma, ctx, ['admin', 'owner', 'inventory_manager', 'sales_manager', 'sales', 'dispatch_ops', 'office_staff'], ['procurement.manage', 'quotes.manage']);
    return this.system.vendors({ search, status, take });
  }

  @Query(() => GraphQLJSON)
  async vendorCounts(@Context() ctx: GraphqlRequestContext) {
    await requireRolesOrPermission(this.prisma, ctx, ['admin', 'owner', 'inventory_manager', 'sales_manager', 'sales', 'dispatch_ops', 'office_staff'], ['procurement.manage', 'quotes.manage']);
    return this.system.masterCounts('vendor');
  }

  @Query(() => GraphQLJSON)
  async architectCounts(@Context() ctx: GraphqlRequestContext) {
    await requireRolesOrPermission(this.prisma, ctx, ['admin', 'owner', 'inventory_manager', 'sales_manager', 'sales', 'office_staff'], ['quotes.manage']);
    return this.system.masterCounts('architect');
  }

  @Mutation(() => SystemJsonOutput)
  async saveVendor(@Args('input') input: VendorInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'master_data.manage');
    return { data: await this.system.upsertVendor(input, user.id) };
  }

  @Query(() => [GraphQLJSON])
  async architects(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { nullable: true }) take?: number,
  ) {
    await requireRolesOrPermission(this.prisma, ctx, ['admin', 'owner', 'inventory_manager', 'sales_manager', 'sales', 'office_staff'], ['quotes.manage']);
    return this.system.architects({ search, status, take });
  }

  @Mutation(() => SystemJsonOutput)
  async saveArchitect(@Args('input') input: ArchitectInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'master_data.manage');
    return { data: await this.system.upsertArchitect(input, user.id) };
  }
}
