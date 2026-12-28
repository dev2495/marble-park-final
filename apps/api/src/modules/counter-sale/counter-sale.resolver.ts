import { Args, Context, Field, ID, InputType, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requirePermission } from '../auth/session-context';
import { TextLimit } from '../common/input-rules';
import { PrismaService } from '../prisma/prisma.service';
import { CounterSaleService } from './counter-sale.service';

@InputType()
export class CounterSaleInput {
  @Field({ description: 'One key per filled-in sale. The same key again returns the first sale.' }) idempotencyKey!: string;
  @Field({ description: 'JSON [{ productId, qty, rate?, batches? }]. qty in the selling unit; rate before GST, left out = the normal price. batches [{ lotId, qty }]: how much comes from each scanned batch; what they leave over follows the usual choice.' }) lines!: string;
  @Field({ description: 'JSON [{ mode, amount, reference? }], one or two rows that add up to the total.' }) payments!: string;
  @Field(() => Number, { description: 'The total the customer was told, with GST.' }) total!: number;
  @Field({ nullable: true, description: 'gst (default) or non_gst.' }) taxMode?: string;
  @Field(() => String, { nullable: true, description: 'Empty for a walk-in.' }) @TextLimit(20) customerMobile?: string;
  @Field(() => String, { nullable: true, description: 'Needed when the mobile number is new.' }) @TextLimit(160) customerName?: string;
  @Field({ nullable: true, description: 'Why two shades of one item may go together.' }) mixedShadeReason?: string;
}

@Resolver()
export class CounterSaleResolver {
  constructor(private readonly counter: CounterSaleService, private readonly prisma: PrismaService) {}

  private user(ctx: GraphqlRequestContext) {
    return requirePermission(this.prisma, ctx, 'counter_sale.manage');
  }

  /** What was scanned or typed: { exact, items, message }. `exact` is the one item a label or full code names, with its `batch` when the label was printed for one. */
  @Query(() => GraphQLJSON)
  async counterItems(@Args('text') text: string, @Context() ctx: GraphqlRequestContext) {
    await this.user(ctx);
    return this.counter.items(text);
  }

  /** The customer with this mobile number, or null when it is new. */
  @Query(() => GraphQLJSON, { nullable: true })
  async counterCustomer(@Args('mobile') mobile: string, @Context() ctx: GraphqlRequestContext) {
    await this.user(ctx);
    return this.counter.customerByMobile(mobile);
  }

  /** Today's counter sales: this person's own; everyone's for an owner or admin. With totals by payment type. */
  @Query(() => GraphQLJSON)
  async counterSalesToday(@Context() ctx: GraphqlRequestContext) {
    return this.counter.today(await this.user(ctx));
  }

  /** After a lost reply: the sale this key made, or null when nothing was saved. */
  @Query(() => GraphQLJSON, { nullable: true })
  async counterSaleByKey(@Args('idempotencyKey') idempotencyKey: string, @Context() ctx: GraphqlRequestContext) {
    return this.counter.saleByKey(idempotencyKey, await this.user(ctx));
  }

  /** One counter sale, for the receipt and slip. */
  @Query(() => GraphQLJSON)
  async counterSale(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    return this.counter.sale(id, await this.user(ctx));
  }

  @Mutation(() => GraphQLJSON)
  async makeCounterSale(@Args('input') input: CounterSaleInput, @Context() ctx: GraphqlRequestContext) {
    return this.counter.make(input, await this.user(ctx));
  }

  @Mutation(() => GraphQLJSON, { description: 'Same day, owner or admin: goods back in stock, order cancelled, money given back the way it was paid.' })
  async cancelCounterSale(@Args('id', { type: () => ID }) id: string, @Args('reason') reason: string, @Context() ctx: GraphqlRequestContext) {
    return this.counter.cancel(id, reason, await this.user(ctx));
  }
}
