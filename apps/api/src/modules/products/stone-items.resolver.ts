import { Args, Context, Field, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requirePermission, requireSession } from '../auth/session-context';
import { inventoryCostView } from '../common/cost-visibility';
import { PrismaService } from '../prisma/prisma.service';
import { StoneItemsService } from './stone-items.service';

@InputType()
class StoneItemInput {
  @Field({ nullable: true }) id?: string;
  @Field() name!: string;
  @Field({ nullable: true, description: 'Left empty, a code is made from the name.' }) sku?: string;
  @Field({ description: 'granite, marble, quartz, kota or other' }) stoneType!: string;
  @Field({ nullable: true }) category?: string;
  @Field({ nullable: true }) colour?: string;
  @Field({ nullable: true }) finish?: string;
  @Field(() => Number, { nullable: true }) thicknessMm?: number | null;
  @Field(() => String, { nullable: true }) vendorId?: string | null;
  @Field(() => String, { nullable: true }) imageUrl?: string | null;
  @Field(() => Number, { nullable: true, description: 'MRP per sq ft. Needed from anyone who may set prices.' }) mrp?: number | null;
  @Field(() => Number, { nullable: true }) rate?: number | null;
  @Field(() => Number, { nullable: true }) lowestRate?: number | null;
  @Field({ nullable: true }) hsnCode?: string;
  @Field(() => Number, { nullable: true, description: 'kg for one sq ft' }) weightKg?: number | null;
  @Field({ nullable: true }) status?: string;
  @Field({ nullable: true, description: 'Why the MRP changed. Needed only when it did.' }) reason?: string;
  @Field({ nullable: true }) expectedUpdatedAt?: string;
}

@Resolver()
export class StoneItemsResolver {
  constructor(private stone: StoneItemsService, private prisma: PrismaService) {}

  /** The Stone register: rates and stock in sq ft. Value at cost only for people who may see cost. */
  @Query(() => GraphQLJSON)
  async stoneItems(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('stoneType', { nullable: true }) stoneType?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const user = await requireSession(this.prisma, ctx);
    return inventoryCostView(await this.stone.page({ search, stoneType, status, skip, take }), user);
  }

  @Mutation(() => GraphQLJSON)
  async saveStoneItem(@Args('input') input: StoneItemInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'products.manage');
    return this.stone.save(input, user.id, user.effectivePermissions.includes('pricing.manage'));
  }
}
