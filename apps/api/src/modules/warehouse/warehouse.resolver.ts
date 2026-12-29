import { ForbiddenException } from '@nestjs/common';
import { Args, Context, Field, Float, ID, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { hasPermission } from '../auth/rbac';
import { GraphqlRequestContext, isPrivileged, requireAnyPermission, requirePermission, requireSession, type SessionUser } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { InwardService } from './inward.service';
import { StockBookingsService } from './stock-bookings.service';

@InputType()
class InwardEntryInput {
  @Field(() => ID) lineId!: string;
  @Field(() => Int, { nullable: true, description: 'Boxes, or the count for an item counted in pieces.' }) boxes?: number;
  @Field(() => Int, { nullable: true, description: 'Loose pieces beside the boxes.' }) pieces?: number;
  @Field(() => Float, { nullable: true, description: 'Stone: what came in, in sq ft.' }) sqft?: number;
  @Field(() => Float, { nullable: true, description: 'How much of it is damaged: pieces, or sq ft for stone.' }) damaged?: number;
  @Field({ nullable: true }) damageReason?: string;
  @Field({ nullable: true }) shade?: string;
  @Field({ nullable: true }) shadeNotMarked?: boolean;
  @Field({ nullable: true, description: 'Stone: this is all of it, as measured.' }) measured?: boolean;
  @Field({ nullable: true }) locationId?: string;
  @Field({ nullable: true }) challanNumber?: string;
  @Field({ nullable: true }) note?: string;
  @Field({ nullable: true }) idempotencyKey?: string;
}

const VIEW_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'inventory_manager', 'dispatch_ops', 'office_staff'];
const VIEW_RIGHTS = ['stock_bookings.manage', 'dispatch.manage', 'goods_receipts.manage', 'inventory.manage'] as const;

/** Godown screens without any money: goods coming in, daily stock bookings, free and reserved stock. */
@Resolver()
export class WarehouseResolver {
  constructor(private readonly prisma: PrismaService, private readonly inward: InwardService, private readonly bookings: StockBookingsService) {}

  private async viewer(ctx: GraphqlRequestContext): Promise<{ user: SessionUser; ownOnly: string | null }> {
    const user = await requireSession(this.prisma, ctx);
    if (!VIEW_ROLES.includes(user.role) && !VIEW_RIGHTS.some((right) => hasPermission(user, right))) throw new ForbiddenException('This action is restricted');
    // A salesperson sees what is coming and booked for their own orders.
    const seesAll = isPrivileged(user) || user.role !== 'sales' || VIEW_RIGHTS.some((right) => hasPermission(user, right));
    return { user, ownOnly: seesAll ? null : user.id };
  }

  @Query(() => GraphQLJSON, { description: 'Goods still to come from suppliers and what came in the last days, by salesperson and order. No purchase order, supplier or rate.' })
  async inwardBoard(@Context() ctx: GraphqlRequestContext, @Args('search', { nullable: true }) search?: string) {
    const { user, ownOnly } = await this.viewer(ctx);
    const canRecord = hasPermission(user, 'dispatch.manage') || hasPermission(user, 'goods_receipts.manage');
    return { ...(await this.inward.board({ search, ownerId: ownOnly })), canRecord };
  }

  @Mutation(() => GraphQLJSON, { description: 'Record goods that came in for one line of the list. Makes a goods receipt; a missing rate stays for the office.' })
  async recordInward(@Args('input') input: InwardEntryInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requireAnyPermission(this.prisma, ctx, ['dispatch.manage', 'goods_receipts.manage']);
    return this.inward.record(input, user.id);
  }

  @Query(() => GraphQLJSON)
  async stockBookings(
    @Context() ctx: GraphqlRequestContext,
    @Args('view', { nullable: true, description: 'pending (default), day (made on that day) or done (acknowledged on that day)' }) view?: string,
    @Args('day', { nullable: true }) day?: string,
    @Args('search', { nullable: true }) search?: string,
    @Args('page', { type: () => Int, nullable: true }) page?: number,
  ) {
    const { user, ownOnly } = await this.viewer(ctx);
    return { ...(await this.bookings.list({ view, day, search, page, ownerId: ownOnly })), canAcknowledge: hasPermission(user, 'stock_bookings.manage') };
  }

  @Query(() => GraphQLJSON, { description: 'The 7 PM Reserve Sheet: every booking still to be set aside.' })
  async reserveSheet(@Context() ctx: GraphqlRequestContext, @Args('search', { nullable: true }) search?: string) {
    const { user, ownOnly } = await this.viewer(ctx);
    return { ...(await this.bookings.sheet({ search, ownerId: ownOnly })), madeBy: user.name || '' };
  }

  @Mutation(() => GraphQLJSON)
  async acknowledgeStockBookings(@Args('ids', { type: () => [ID] }) ids: string[], @Context() ctx: GraphqlRequestContext) {
    return this.bookings.acknowledge(ids, await requirePermission(this.prisma, ctx, 'stock_bookings.manage'));
  }

  @Query(() => GraphQLJSON)
  async freeAndReserved(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('onlyReserved', { nullable: true }) onlyReserved?: boolean,
    @Args('page', { type: () => Int, nullable: true }) page?: number,
  ) {
    await this.viewer(ctx);
    return this.bookings.freeAndReserved({ search, onlyReserved, page });
  }

  @Query(() => GraphQLJSON)
  async reservedFor(@Args('productId', { type: () => ID }) productId: string, @Context() ctx: GraphqlRequestContext) {
    await this.viewer(ctx);
    return this.bookings.reservedFor(productId);
  }
}
