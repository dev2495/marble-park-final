import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Args, Context, Field, Float, ID, InputType, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { PrismaService } from '../prisma/prisma.service';
import { GraphqlRequestContext, isPrivileged, requirePermission, requireRoles, type SessionUser } from '../auth/session-context';
import { ORDER_VIEW_ROLES } from './order-detail.service';
import { OrderChangesService } from './order-changes.service';

@InputType()
export class MoveOrderStockInput {
  @Field(() => ID) fromSalesOrderLineId!: string;
  @Field(() => ID) toSalesOrderLineId!: string;
  @Field(() => Float, { description: 'In the order line\'s selling unit (boxes for a boxed tile). Whole numbers.' }) quantity!: number;
  @Field({ description: 'Required. Shown to the first order\'s salesperson.' }) reason!: string;
  @Field({ nullable: true, description: 'Client retry key. Repeating it moves the stock once.' }) idempotencyKey?: string;
}

@InputType()
export class ReleaseOrderStockInput {
  @Field(() => ID) salesOrderLineId!: string;
  @Field(() => Float, { description: 'In the order line\'s selling unit. Whole numbers.' }) quantity!: number;
  @Field() reason!: string;
  @Field({ nullable: true }) idempotencyKey?: string;
}

@InputType()
export class ReduceOrderLineInput {
  @Field(() => ID) salesOrderLineId!: string;
  @Field(() => Float, { description: 'The new ordered quantity in the line\'s selling unit; 0 cancels the line.' }) newQuantity!: number;
  @Field() reason!: string;
  @Field({ nullable: true }) idempotencyKey?: string;
}

@InputType()
export class IncreaseOrderLineInput {
  @Field(() => ID) salesOrderLineId!: string;
  @Field(() => Float, { description: 'The new ordered quantity in the line\'s selling unit, more than now.' }) newQuantity!: number;
  @Field() reason!: string;
  @Field({ nullable: true }) idempotencyKey?: string;
}

/** A salesperson sees only their own orders; everyone else with order access sees all. */
function seesAllOrders(user: SessionUser) {
  return isPrivileged(user) || user.role === 'office_staff' || user.role === 'dispatch_ops';
}

/** Order changes after the order is placed: move, release, reduce, deliver-complete-only, holders, batch warnings. */
@Resolver()
export class OrderChangesResolver {
  constructor(private readonly changes: OrderChangesService, private readonly prisma: PrismaService) {}

  private async assertCanViewOrder(user: SessionUser, salesOrderId: string) {
    const order = await this.prisma.salesOrder.findUnique({ where: { id: salesOrderId }, select: { id: true, ownerId: true } });
    if (!order) throw new NotFoundException('Sales order not found');
    if (!seesAllOrders(user) && order.ownerId !== user.id) throw new ForbiddenException('This sales order is restricted');
  }

  @Query(() => [GraphQLJSON], { description: 'Orders holding stock of an item that is not on a pick list yet: { salesOrderId, orderNumber, salesOrderLineId, label, promisedDate, quantity, unit }. A salesperson sees only their own orders.' })
  async orderStockHolders(
    @Args('productId', { type: () => ID }) productId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('excludeSalesOrderId', { type: () => ID, nullable: true }) excludeSalesOrderId?: string,
  ) {
    // Stores (inventory manager) see who holds an item on the Inventory "Held for" panel: read-only, every order.
    const user = await requireRoles(this.prisma, ctx, [...ORDER_VIEW_ROLES, 'inventory_manager']);
    const allOrders = seesAllOrders(user) || user.role === 'inventory_manager';
    return this.changes.orderStockHolders(productId, { excludeSalesOrderId: excludeSalesOrderId || null, ownerId: allOrders ? null : user.id });
  }

  @Query(() => [GraphQLJSON], { description: 'Order lines waiting for an item (where held stock can be moved to): { salesOrderId, orderNumber, salesOrderLineId, label, promiseText, waitingQuantity, unit }.' })
  async orderLinesWaitingFor(
    @Args('productId', { type: () => ID }) productId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('excludeSalesOrderId', { type: () => ID, nullable: true }) excludeSalesOrderId?: string,
  ) {
    const user = await requireRoles(this.prisma, ctx, ORDER_VIEW_ROLES);
    return this.changes.orderLinesWaitingFor(productId, { excludeSalesOrderId: excludeSalesOrderId || null, ownerId: seesAllOrders(user) ? null : user.id });
  }

  @Query(() => [GraphQLJSON], { description: 'Free stock and the orders holding stock, per item: { productId, freeQuantity, unit, holders: [...] }. For "Take from SO/…" when an order is short.' })
  async orderStockPositions(
    @Args('productIds', { type: () => [ID] }) productIds: string[],
    @Context() ctx: GraphqlRequestContext,
    @Args('excludeSalesOrderId', { type: () => ID, nullable: true }) excludeSalesOrderId?: string,
  ) {
    const user = await requireRoles(this.prisma, ctx, ORDER_VIEW_ROLES);
    return this.changes.orderStockPositions(productIds, { excludeSalesOrderId: excludeSalesOrderId || null, ownerId: seesAllOrders(user) ? null : user.id });
  }

  @Query(() => [GraphQLJSON], { description: 'Order lines carrying two or more batches (lots): { salesOrderLineId, sku, lots, text }. With a pick list: that pick only.' })
  async orderBatchWarnings(
    @Args('salesOrderId', { type: () => ID }) salesOrderId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('pickListId', { type: () => ID, nullable: true }) pickListId?: string,
  ) {
    const user = await requireRoles(this.prisma, ctx, ORDER_VIEW_ROLES);
    await this.assertCanViewOrder(user, salesOrderId);
    return this.changes.orderBatchWarnings(salesOrderId, pickListId || null);
  }

  @Mutation(() => GraphQLJSON, { description: 'Move held stock (not on a pick list) to another order line of the same item. The same lots move; the first order is owed it back.' })
  async moveOrderStock(@Args('input') input: MoveOrderStockInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'reservations.move');
    return this.changes.moveOrderStock(input, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Release held stock to the shelf. The line waits for it again; the stock goes to other waiting orders by the standard rule.' })
  async releaseOrderStock(@Args('input') input: ReleaseOrderStockInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'reservations.move');
    return this.changes.releaseOrderStock(input, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Reduce one order line (0 cancels it). Refused below what is sent and once an invoice covers the line.' })
  async reduceOrderLine(@Args('input') input: ReduceOrderLineInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'orders.amend');
    return this.changes.reduceOrderLine(input, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Order more of one line at the order\'s own rate. Free stock is held first, the rest waits. Refused once everything has left.' })
  async increaseOrderLine(@Args('input') input: IncreaseOrderLineInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'orders.amend');
    return this.changes.increaseOrderLine(input, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Set the freight, loading and unloading the customer pays on an order. Part of the order total. Refused on a cancelled order.' })
  async setOrderCharges(
    @Args('salesOrderId', { type: () => ID }) salesOrderId: string,
    @Args('charges', { type: () => String, description: 'JSON [{ kind: freight | loading | unloading | other, label, amount }], GST already in. Replaces what is there.' }) charges: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('reason', { type: () => String, nullable: true }) reason?: string,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'orders.amend');
    return this.changes.setOrderCharges(salesOrderId, charges, reason, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Deliver complete only: part challans are refused unless an owner overrides on the challan.' })
  async setOrderDeliverComplete(
    @Args('salesOrderId', { type: () => ID }) salesOrderId: string,
    @Args('value', { type: () => Boolean }) value: boolean,
    @Context() ctx: GraphqlRequestContext,
    @Args('reason', { type: () => String, nullable: true }) reason?: string,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'orders.amend');
    return this.changes.setOrderDeliverComplete(salesOrderId, value, reason, user.id);
  }
}
