import { assertMayEditCustomer } from '../customers/customer-access';
import { Args, Context, Field, Float, ID, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { PrismaService } from '../prisma/prisma.service';
import { GraphqlRequestContext, requireAnyPermission, requirePermission, requireRoles } from '../auth/session-context';
import { FollowUpsService } from './follow-ups.service';

const DESK_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'inventory_manager'];

@InputType()
export class QuickAddCustomerInput {
  @Field() name!: string;
  @Field() mobile!: string;
  @Field({ nullable: true }) city?: string;
}

@InputType()
export class QuickAddProductInput {
  @Field() name!: string;
  @Field() category!: string;
  @Field(() => Float) mrp!: number;
  @Field({ nullable: true }) brand?: string;
  @Field({ nullable: true }) unit?: string;
  @Field({ nullable: true }) finish?: string;
  @Field({ nullable: true }) mediaUrl?: string;
  /** One-off item (won't be restocked). Tiles are allowed in this mode with the tile fields below. */
  @Field({ nullable: true }) oneOff?: boolean;
  @Field({ nullable: true }) tileSizeId?: string;
  /** Size as typed, e.g. "600 x 1200 mm", when no Tile Size master row is picked. */
  @Field({ nullable: true }) size?: string;
  @Field(() => Int, { nullable: true }) piecesPerBox?: number;
  @Field(() => Float, { nullable: true }) sqftPerBox?: number;
  /** Tiles: the MRP entered is per SQFT, BOX or PC. */
  @Field({ nullable: true }) mrpPer?: string;
  @Field({ nullable: true }) hsnCode?: string;
}

@InputType()
export class QuickAddMasterInput {
  @Field() name!: string;
  @Field({ nullable: true }) phone?: string;
  @Field({ nullable: true }) code?: string;
}

@Resolver()
export class FollowUpsResolver {
  constructor(private readonly prisma: PrismaService, private readonly followUps: FollowUpsService) {}

  @Query(() => [GraphQLJSON])
  async followUpQueue(@Context() ctx: GraphqlRequestContext) {
    await requireAnyPermission(this.prisma, ctx, ['follow_ups.manage'], DESK_ROLES);
    return this.followUps.queue();
  }

  @Mutation(() => GraphQLJSON)
  async quickAddCustomer(@Args('input') input: QuickAddCustomerInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff']);
    return this.followUps.quickAddCustomer(input, user.id);
  }

  // Staff who build quotes may add a new arrival with its MRP; it is flagged
  // so product managers complete HSN, photo and floor price later.
  @Mutation(() => GraphQLJSON)
  async quickAddProduct(@Args('input') input: QuickAddProductInput, @Context() ctx: GraphqlRequestContext) {
    // A one-off item has no stock until a GRN, so sales staff who build quotes may add one too.
    const user = await requirePermission(this.prisma, ctx, 'quick_add.sku', input.oneOff ? ['sales'] : []);
    return this.followUps.quickAddProduct(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async quickAddMaster(@Args('kind') kind: string, @Args('input') input: QuickAddMasterInput, @Context() ctx: GraphqlRequestContext) {
    // Whoever may build a quote may add the architect on it, sales staff too. Nobody else gains the other masters.
    const user = kind === 'architect'
      ? await requireAnyPermission(this.prisma, ctx, ['quick_add.masters', 'quotes.manage'], ['sales'])
      : await requirePermission(this.prisma, ctx, 'quick_add.masters');
    return this.followUps.quickAddMaster(kind, input, user.id);
  }

  @Mutation(() => Boolean)
  async completeFollowUp(
    @Args('entityType') entityType: string,
    @Args('id', { type: () => ID }) id: string,
    @Args('values', { type: () => GraphQLJSON }) values: any,
    @Args('markComplete') markComplete: boolean,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'follow_ups.manage');
    if (entityType === 'Customer') await assertMayEditCustomer(this.prisma, user, id);
    return this.followUps.completeRecord(entityType, id, values, markComplete, { id: user.id, canPrice: user.effectivePermissions.includes('pricing.manage') });
  }

  @Mutation(() => Boolean)
  async setFollowUp(
    @Args('entityType') entityType: string,
    @Args('id', { type: () => ID }) id: string,
    @Args('flagged') flagged: boolean,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'follow_ups.manage');
    return this.followUps.setFlag(entityType, id, flagged, user.id);
  }
}
