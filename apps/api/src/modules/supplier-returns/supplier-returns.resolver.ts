import { Args, Context, Field, ID, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requirePermission } from '../auth/session-context';
import { canViewCommercialCost } from '../common/cost-visibility';
import { MoneyAmount, TextLimit } from '../common/input-rules';
import { stoneView } from '../common/stone-view';
import { PrismaService } from '../prisma/prisma.service';
import { SupplierReturnsService } from './supplier-returns.service';

@InputType()
class SetAsideInput {
  @Field(() => String, { nullable: true }) vendorId?: string;
  @TextLimit(120) @Field({ nullable: true }) vendorName?: string;
  @Field({ nullable: true }) goodsReceiptId?: string;
  @Field({ description: 'replacement or money' }) wants!: string;
  @TextLimit(500) @Field() reason!: string;
  @TextLimit(1000) @Field({ nullable: true }) notes?: string;
  @Field() idempotencyKey!: string;
  @Field({ description: 'JSON: { lotId, locationId, quantity, takenFrom: available | damaged | hold }. Stone in sq ft.' }) lines!: string;
}

@InputType()
class SendSupplierReturnInput {
  @Field(() => ID) id!: string;
  @TextLimit(40) @Field({ nullable: true }) vehicleNumber?: string;
  @TextLimit(60) @Field({ nullable: true }) lrNumber?: string;
  @TextLimit(1000) @Field({ nullable: true }) notes?: string;
}

@InputType()
class SettleSupplierReturnInput {
  @Field(() => ID) id!: string;
  @Field() idempotencyKey!: string;
  @Field({ nullable: true, description: 'JSON: new goods received' }) replaced?: string;
  @Field({ nullable: true, description: 'JSON: goods the supplier did not accept, each back or write_off' }) refused?: string;
  @MoneyAmount() @Field(() => Number, { nullable: true }) money?: number;
  @Field({ nullable: true }) closeRest?: boolean;
  @TextLimit(1000) @Field({ nullable: true }) supplierNote?: string;
}

@Resolver()
export class SupplierReturnsResolver {
  constructor(private returns: SupplierReturnsService, private prisma: PrismaService) {}

  private async user(ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'supplier_returns.manage');
    return { user, money: canViewCommercialCost(user) };
  }

  @Query(() => GraphQLJSON)
  async supplierReturns(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true, description: 'set_aside, sent, settled, cancelled or owed' }) status?: string,
    @Args('search', { nullable: true }) search?: string,
    @Args('vendorId', { nullable: true }) vendorId?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const { money } = await this.user(ctx);
    return stoneView(await this.returns.page({ status, search, vendorId, skip, take }, money));
  }

  @Query(() => GraphQLJSON)
  async supplierReturn(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const { money } = await this.user(ctx);
    return stoneView(await this.returns.one(id, money));
  }

  /** Batches a return can start from. `from`: damaged, receipt, customer_return or batch. */
  @Query(() => [GraphQLJSON])
  async supplierReturnChoices(
    @Args('from') from: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('goodsReceiptId', { nullable: true }) goodsReceiptId?: string,
    @Args('lotId', { nullable: true }) lotId?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const { money } = await this.user(ctx);
    return stoneView(await this.returns.choices({ from, search, goodsReceiptId, lotId, take }, money));
  }

  @Mutation(() => GraphQLJSON)
  async setAsideForSupplier(@Args('input') input: SetAsideInput, @Context() ctx: GraphqlRequestContext) {
    const { user, money } = await this.user(ctx);
    return stoneView(await this.returns.one(await this.returns.setAside(input, user.id), money));
  }

  @Mutation(() => GraphQLJSON)
  async sendSupplierReturn(@Args('input') input: SendSupplierReturnInput, @Context() ctx: GraphqlRequestContext) {
    const { user, money } = await this.user(ctx);
    await this.returns.send(input, user.id);
    return stoneView(await this.returns.one(input.id, money));
  }

  @Mutation(() => GraphQLJSON)
  async settleSupplierReturn(@Args('input') input: SettleSupplierReturnInput, @Context() ctx: GraphqlRequestContext) {
    const { user, money } = await this.user(ctx);
    await this.returns.settle(input, user.id, user.role);
    return stoneView(await this.returns.one(input.id, money));
  }

  @Mutation(() => GraphQLJSON)
  async cancelSupplierReturn(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext, @Args('reason', { nullable: true }) reason?: string) {
    const { user, money } = await this.user(ctx);
    await this.returns.cancel(id, reason || '', user.id);
    return stoneView(await this.returns.one(id, money));
  }
}
