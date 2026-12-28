import { Args, Context, Field, ID, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requireRolesOrPermission, requirePermission, requireRoles } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { MoneyAmount, TextLimit } from '../common/input-rules';
import { CashOrdersService, REMINDER_ROLES } from './cash-orders.service';

/** Same people who can open an order page. */
const ORDER_VIEW_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops'];

@InputType()
class OrderPaymentInput {
  @Field(() => ID) salesOrderId!: string;
  @MoneyAmount() @Field() amount!: number;
  @Field() paymentMode!: string;
  @TextLimit(120) @Field({ nullable: true }) reference?: string;
  @Field({ nullable: true, description: 'The day the money came (yyyy-mm-dd), up to today. Cash is always today.' }) receivedAt?: string;
  @TextLimit(300) @Field({ nullable: true, description: 'No longer needed and not used. Kept so a form opened before the 23 December 2026 release still saves.' }) backdateReason?: string;
  @TextLimit(2000) @Field({ nullable: true }) notes?: string;
  @TextLimit(120) @Field() idempotencyKey!: string;
}

@InputType()
class PaymentReminderInput {
  @Field(() => ID) salesOrderId!: string;
  @Field({ nullable: true }) channel?: string;
  @Field({ nullable: true }) payBy?: string;
  @TextLimit(120) @Field() idempotencyKey!: string;
}

@InputType()
class PaymentPromiseInput {
  @Field(() => ID) salesOrderId!: string;
  @Field() promisedOn!: string;
  @TextLimit(500) @Field({ nullable: true }) note?: string;
  @TextLimit(120) @Field() idempotencyKey!: string;
}

@Resolver()
export class CashOrdersResolver {
  constructor(private cash: CashOrdersService, private prisma: PrismaService) {}

  /** The order page Money tab: position, ledger, reminders. Same access as the order. */
  @Query(() => GraphQLJSON)
  async orderMoney(@Args('salesOrderId', { type: () => ID }) salesOrderId: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ORDER_VIEW_ROLES);
    return this.cash.orderMoney(salesOrderId, user);
  }

  /** [{ salesOrderId, balance }] for the cash orders among these that still owe money. One query for a whole screen. */
  @Query(() => [GraphQLJSON])
  async cashOrderBalances(@Args('salesOrderIds', { type: () => [ID] }) salesOrderIds: string[], @Context() ctx: GraphqlRequestContext) {
    const user = await requireRolesOrPermission(this.prisma, ctx, ORDER_VIEW_ROLES, ['dispatch.manage']);
    return this.cash.cashOrderBalances(salesOrderIds, user);
  }

  /** Cash orders with money still due. A salesperson sees their own orders. */
  @Query(() => GraphQLJSON)
  async cashOrdersDue(
    @Context() ctx: GraphqlRequestContext,
    @Args('stage', { type: () => String, nullable: true }) stage?: string,
    @Args('ownerId', { type: () => ID, nullable: true }) ownerId?: string,
    @Args('minDays', { type: () => Int, nullable: true }) minDays?: number,
    @Args('search', { type: () => String, nullable: true }) search?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const user = await requireRoles(this.prisma, ctx, ORDER_VIEW_ROLES);
    return this.cash.cashOrdersDue({ stage, ownerId, minDays, search, take }, user);
  }

  /** A payment against an order this person can see. It may wait for the office: see `request` in the reply. */
  @Mutation(() => GraphQLJSON)
  async recordOrderPayment(@Args('input') input: OrderPaymentInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'payments.record');
    return this.cash.recordOrderPayment(input, user);
  }

  /** Logs a reminder the user sent from their own WhatsApp (or a call). Nothing is sent by the system. */
  @Mutation(() => GraphQLJSON)
  async recordPaymentReminder(@Args('input') input: PaymentReminderInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, REMINDER_ROLES);
    return this.cash.recordReminder(input, user);
  }

  @Mutation(() => GraphQLJSON)
  async recordPaymentPromise(@Args('input') input: PaymentPromiseInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, REMINDER_ROLES);
    return this.cash.recordPromise(input, user);
  }
}
