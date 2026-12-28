import { Args, Context, Field, Float, ID, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { ForbiddenException } from '@nestjs/common';
import { GraphqlRequestContext, isPrivileged, requireAnyPermission, requirePermission, requireRoles, requireSession } from '../auth/session-context';
import { hasPermission } from '../auth/rbac';
import { PrismaService } from '../prisma/prisma.service';
import { MoneyAmount, TextLimit } from '../common/input-rules';
import { ReceivablesService } from './receivables.service';
import { customerMonths } from './customer-months';
import { PaymentRequestsService } from './payment-requests.service';

@InputType()
class IssueSalesInvoiceInput {
  @Field(() => ID) salesOrderId!: string;
  @Field(() => [ID], { nullable: true }) dispatchLineIds?: string[];
  @Field({ nullable: true }) dueDate?: string;
  @Field({ nullable: true }) notes?: string;
  @Field({ nullable: true }) idempotencyKey?: string;
}

@InputType()
class CustomerPaymentInput {
  @Field(() => ID) customerId!: string;
  @Field(() => ID, { nullable: true }) salesOrderId?: string;
  @Field(() => ID, { nullable: true }) salesInvoiceId?: string;
  @Field() paymentMode!: string;
  @Field({ nullable: true }) moneyAccount?: string;
  @MoneyAmount() @Field() amount!: number;
  @Field({ nullable: true, description: 'The day the money came (yyyy-mm-dd), up to today. Cash is always today.' }) receivedAt?: string;
  @TextLimit(300) @Field({ nullable: true, description: 'No longer needed and not used. Kept so a form opened before the 23 December 2026 release still saves.' }) backdateReason?: string;
  @Field({ nullable: true }) valueDate?: string;
  @TextLimit(120) @Field({ nullable: true }) reference?: string;
  @TextLimit(2000) @Field({ nullable: true }) notes?: string;
  @Field(() => [String], { nullable: true }) attachmentUrls?: string[];
  @Field({ nullable: true }) autoAllocate?: boolean;
  @Field({ nullable: true }) idempotencyKey?: string;
}

@InputType()
class CorrectPaymentInput {
  @Field({ nullable: true, description: 'The day the money came (yyyy-mm-dd), up to today.' }) receivedAt?: string;
  @MoneyAmount() @Field() amount!: number;
  @Field({ description: 'Any mode except cash.' }) paymentMode!: string;
  @TextLimit(120) @Field({ nullable: true }) reference?: string;
  @TextLimit(2000) @Field({ nullable: true }) notes?: string;
}

@InputType()
class CustomerCreditProfileInput {
  @MoneyAmount() @Field({ nullable: true }) creditLimit?: number;
  @Field({ nullable: true }) defaultPaymentTerms?: string;
  @Field({ nullable: true }) creditHold?: boolean;
  @Field({ nullable: true }) holdReason?: string;
  @Field(() => ID, { nullable: true }) collectionOwnerId?: string;
}

@InputType()
class CollectionTaskInput {
  @Field(() => ID) customerId!: string;
  @Field(() => ID, { nullable: true }) salesInvoiceId?: string;
  @Field(() => ID, { nullable: true }) ownerId?: string;
  @Field({ nullable: true }) priority?: string;
  @Field({ nullable: true }) dueAt?: string;
  @Field({ nullable: true }) note?: string;
}

@Resolver()
export class ReceivablesResolver {
  constructor(private receivables: ReceivablesService, private requests: PaymentRequestsService, private prisma: PrismaService) {}

  @Query(() => GraphQLJSON)
  async receivablesDashboard(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('queueTake', { type: () => Int, nullable: true }) queueTake?: number,
    @Args('queueSkip', { type: () => Int, nullable: true }) queueSkip?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.dashboard({ search, take, skip, queueTake, queueSkip });
  }

  @Query(() => GraphQLJSON)
  async customerAccount(@Args('customerId', { type: () => ID }) customerId: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    const [account, waiting] = await Promise.all([this.receivables.customerAccount(customerId), this.requests.waiting({ customerId }, user)]);
    return { ...account, cashWaiting: waiting.rows };
  }

  @Query(() => [GraphQLJSON])
  async invoiceableOrders(@Context() ctx: GraphqlRequestContext, @Args('take', { type: () => Int, nullable: true }) take?: number) {
    await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.invoiceableOrders({ take });
  }

  @Query(() => GraphQLJSON)
  async salesInvoice(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.salesInvoice(id);
  }

  @Query(() => GraphQLJSON)
  async customerPayment(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    // The receipt can be printed by whoever may take or confirm the money: the office any receipt, sales the ones on their own orders.
    const user = await requireAnyPermission(this.prisma, ctx, ['payments.manage', 'payments.record', 'payments.confirm_cash']);
    const payment = await this.receivables.customerPayment(id);
    if (!hasPermission(user, 'payments.manage') && !hasPermission(user, 'payments.confirm_cash')) {
      const order = payment.salesOrderId ? await this.prisma.salesOrder.findUnique({ where: { id: payment.salesOrderId }, select: { ownerId: true } }) : null;
      // An advance has no order yet: whoever took it may print its receipt.
      const taken = !payment.salesOrderId && [payment.createdBy, (payment.metadata as any)?.cashRequest?.takenBy].includes(user.id);
      if (order?.ownerId !== user.id && !taken) throw new ForbiddenException('This receipt is restricted');
      // Where the rest of the money went is told only when all of it is on this person's own orders.
      const used = (payment.story?.orderIds || []) as Array<string | null>;
      const own = used.length ? await this.prisma.salesOrder.count({ where: { id: { in: used.filter(Boolean) as string[] }, ownerId: user.id } }) : 0;
      if (own !== used.length) return { ...payment, story: null };
    }
    return payment;
  }

  @Mutation(() => GraphQLJSON)
  async issueSalesInvoice(@Args('input') input: IssueSalesInvoiceInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.issueSalesInvoice(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async recordCustomerPayment(@Args('input') input: CustomerPaymentInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.requests.recordOnAccount(input, user.id);
  }

  /** What this person's payments do: may they enter one, and does it wait for the office. */
  @Query(() => GraphQLJSON)
  async paymentRules(@Context() ctx: GraphqlRequestContext) {
    return this.requests.rules(await requireSession(this.prisma, ctx));
  }

  /** Money entered but not confirmed, oldest first. A person who can neither confirm nor manage payments sees their own. */
  @Query(() => GraphQLJSON)
  async cashWaiting(
    @Context() ctx: GraphqlRequestContext,
    @Args('salesOrderId', { type: () => ID, nullable: true }) salesOrderId?: string,
    @Args('customerId', { type: () => ID, nullable: true }) customerId?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    return this.requests.waiting({ salesOrderId, customerId, take }, await requireSession(this.prisma, ctx));
  }

  @Query(() => Int, { description: 'How many waiting payments this person can confirm. 0 without the right.' })
  async cashWaitingCount(@Context() ctx: GraphqlRequestContext) {
    return this.requests.waitingCount(await requireSession(this.prisma, ctx));
  }

  @Mutation(() => GraphQLJSON, { description: 'The money is in hand: makes the receipt, once. Never by the person who entered it.' })
  async confirmCash(
    @Args('id', { type: () => ID }) id: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('keepOnAccount', { type: () => Boolean, nullable: true, description: 'Agree to keep what the order no longer needs on the customer account.' }) keepOnAccount?: boolean,
  ) {
    return this.requests.confirm(id, await requirePermission(this.prisma, ctx, 'payments.confirm_cash'), Boolean(keepOnAccount));
  }

  @Mutation(() => GraphQLJSON)
  async cashNotReceived(@Args('id', { type: () => ID }) id: string, @Args('reason') reason: string, @Context() ctx: GraphqlRequestContext) {
    return this.requests.notReceived(id, reason, await requirePermission(this.prisma, ctx, 'payments.confirm_cash'));
  }

  @Mutation(() => GraphQLJSON, { description: 'Only the person who entered it, while it waits.' })
  async withdrawCash(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    return this.requests.withdraw(id, await requireSession(this.prisma, ctx));
  }

  @Mutation(() => GraphQLJSON, { description: 'Correct the date, amount, mode or reference of a payment that is not cash. The receipt number stays and the history is kept.' })
  async correctPayment(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: CorrectPaymentInput,
    @Args('reason') reason: string,
    @Args('expectedUpdatedAt', { type: () => String, description: 'updatedAt of the payment as the screen loaded it.' }) expectedUpdatedAt: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.correctPayment(id, input, reason, expectedUpdatedAt, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async allocateCustomerPayment(
    @Args('paymentId', { type: () => ID }) paymentId: string,
    @Args('salesInvoiceId', { type: () => ID }) salesInvoiceId: string,
    @Args('amount') amount: number,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.allocateCustomerPayment(paymentId, salesInvoiceId, amount, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async voidCustomerPayment(
    @Args('id', { type: () => ID }) id: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('reason', { type: () => String, nullable: true }) reason?: string,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner'], 'payments.manage');
    return this.receivables.voidCustomerPayment(id, user.id, reason);
  }

  /** Money going out, so the same roles as voiding a receipt. */
  @Mutation(() => GraphQLJSON)
  async refundOrderAdvance(
    @Args('paymentId', { type: () => ID }) paymentId: string,
    @Args('reason', { type: () => String }) reason: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('refundMode', { type: () => String, nullable: true }) refundMode?: string,
    @Args('shownAmount', { type: () => Float, nullable: true, description: 'The amount the person confirmed; refused if it changed.' }) shownAmount?: number,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner'], 'payments.manage');
    return this.receivables.refundOrderAdvance(paymentId, reason, user.id, refundMode, shownAmount);
  }

  /** Re-applies a receipt, so the same right as allocating one. */
  @Mutation(() => GraphQLJSON)
  async moveAdvanceToAccount(
    @Args('paymentId', { type: () => ID }) paymentId: string,
    @Args('reason', { type: () => String }) reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.moveAdvanceToAccount(paymentId, reason, user.id);
  }

  /** Moves money between orders of one customer, nothing goes out: the same right as allocating a receipt. */
  @Mutation(() => GraphQLJSON)
  async moveReceiptToOrder(
    @Args('paymentId', { type: () => ID }) paymentId: string,
    @Args('salesOrderId', { type: () => ID }) salesOrderId: string,
    @Args('reason', { type: () => String }) reason: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('shownAmount', { type: () => Float, nullable: true, description: 'The amount the person confirmed; refused if it changed.' }) shownAmount?: number,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.moveReceiptToOrder(paymentId, salesOrderId, reason, user.id, shownAmount);
  }

  /** Same roles as voiding a receipt (its closest sibling). */
  @Mutation(() => GraphQLJSON)
  async voidSalesInvoice(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason', { type: () => String }) reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner'], 'payments.manage');
    return this.receivables.voidSalesInvoice(id, reason, user.id);
  }

  @Query(() => GraphQLJSON)
  async customerStatement(
    @Args('customerId', { type: () => ID }) customerId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('from', { type: () => String, nullable: true }) from?: string,
    @Args('to', { type: () => String, nullable: true }) to?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.customerStatement(customerId, { from, to, skip, take });
  }

  /** Every customer's month: opening, ordered, received, returned, closing. */
  @Query(() => GraphQLJSON)
  async customerMonths(
    @Context() ctx: GraphqlRequestContext,
    @Args('month', { type: () => String, nullable: true }) month?: string,
    @Args('search', { type: () => String, nullable: true }) search?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'payments.manage');
    return customerMonths(this.prisma, { month, search, skip, take });
  }

  /** For the sales order PDF "Sent" and "Bal" columns: same access as reading the order. */
  @Query(() => [GraphQLJSON])
  async salesOrderDispatchedQuantities(@Args('salesOrderId', { type: () => ID }) salesOrderId: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops']);
    if (!isPrivileged(user) && user.role !== 'office_staff' && user.role !== 'dispatch_ops') {
      const order = await this.prisma.salesOrder.findUnique({ where: { id: salesOrderId }, select: { ownerId: true } });
      if (!order || order.ownerId !== user.id) throw new ForbiddenException('This sales order is restricted');
    }
    return this.receivables.salesOrderDispatchedQuantities(salesOrderId);
  }

  @Mutation(() => GraphQLJSON)
  async updateCustomerCreditProfile(
    @Args('customerId', { type: () => ID }) customerId: string,
    @Args('input') input: CustomerCreditProfileInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager'], 'payments.manage');
    return this.receivables.upsertCreditProfile(customerId, input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async createCollectionTask(@Args('input') input: CollectionTaskInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.createCollectionTask(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async completeCollectionTask(
    @Args('id', { type: () => ID }) id: string,
    @Args('outcome', { type: () => String, nullable: true }) outcome: string | undefined,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'payments.manage');
    return this.receivables.completeCollectionTask(id, outcome || '', user.id);
  }
}
