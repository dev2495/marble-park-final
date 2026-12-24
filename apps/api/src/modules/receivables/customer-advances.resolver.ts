import { Args, Context, Field, ID, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requirePermission, requireRolesOrPermission } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { MoneyAmount, TextLimit } from '../common/input-rules';
import { CashOrdersService } from './cash-orders.service';
import { CustomerAdvancesService } from './customer-advances.service';
import { creditMoneyTracked } from './credit-tracking';

@InputType()
class CustomerAdvanceInput {
  @Field(() => ID) customerId!: string;
  @MoneyAmount() @Field() amount!: number;
  @Field() paymentMode!: string;
  @TextLimit(120) @Field({ nullable: true }) reference?: string;
  @Field({ nullable: true, description: 'The day the money came (yyyy-mm-dd), up to today. Cash is always today.' }) receivedAt?: string;
  @TextLimit(2000) @Field({ nullable: true }) notes?: string;
  @TextLimit(120) @Field() idempotencyKey!: string;
}

@Resolver()
export class CustomerAdvancesResolver {
  constructor(private advances: CustomerAdvancesService, private cash: CashOrdersService, private prisma: PrismaService) {}

  /** How much of a customer's money an order could use now, for whoever makes orders or takes payments. Totals only. */
  @Query(() => GraphQLJSON)
  async customerAdvance(@Args('customerId', { type: () => ID }) customerId: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRolesOrPermission(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'office_staff'], ['payments.record']);
    await this.advances.mine(customerId, user);
    const { available, waiting } = await this.advances.held(customerId);
    // Whether a credit order may use it too (Settings).
    return { available, waiting, onCredit: await creditMoneyTracked(this.prisma) };
  }

  @Mutation(() => GraphQLJSON, { description: 'Money from a customer before there is an order. It may wait for the office: see `request` in the reply.' })
  async takeCustomerAdvance(@Args('input') input: CustomerAdvanceInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'payments.record');
    return this.advances.take(input, user);
  }

  @Mutation(() => GraphQLJSON, { description: 'Counts the customer\'s advance for an order this person can see. Replies with the order\'s money.' })
  async useAdvanceOnOrder(@Args('salesOrderId', { type: () => ID }) salesOrderId: string, @Args('amount') amount: number, @Args('idempotencyKey') idempotencyKey: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'payments.record');
    return this.cash.useAdvanceOnOrder({ salesOrderId, amount, idempotencyKey }, user);
  }

  /** Changes what a posted receipt is for, so the same right as moving one. */
  @Mutation(() => GraphQLJSON)
  async putAdvanceBack(@Args('paymentId', { type: () => ID }) paymentId: string, @Args('reason') reason: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.advances.putBack(paymentId, reason, user.id);
  }

  /** Orders, advances, payments and returns of one customer with a running balance, with or without invoices. */
  @Query(() => GraphQLJSON)
  async customerLedger(
    @Args('customerId', { type: () => ID }) customerId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('from', { type: () => String, nullable: true }) from?: string,
    @Args('to', { type: () => String, nullable: true }) to?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.advances.ledger(customerId, { from, to, skip, take });
  }
}
