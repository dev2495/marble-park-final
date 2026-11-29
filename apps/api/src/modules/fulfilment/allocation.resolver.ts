import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Args, Context, ID, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { PrismaService } from '../prisma/prisma.service';
import { GraphqlRequestContext, isPrivileged, requirePermission, requireRoles, type SessionUser } from '../auth/session-context';
import { AllocationService } from './allocation.service';

/** Same roles as the `salesOrder` query. */
const ORDER_VIEW_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops'];

/** A salesperson sees only their own orders; everyone else with order access sees all. */
function seesAllOrders(user: SessionUser) {
  return isPrivileged(user) || user.role === 'office_staff' || user.role === 'dispatch_ops';
}

@Resolver()
export class AllocationResolver {
  constructor(private readonly allocation: AllocationService, private readonly prisma: PrismaService) {}

  private async assertCanViewOrder(user: SessionUser, salesOrderId: string) {
    const order = await this.prisma.salesOrder.findUnique({ where: { id: salesOrderId }, select: { id: true, ownerId: true } });
    if (!order) throw new NotFoundException('Sales order not found');
    if (!seesAllOrders(user) && order.ownerId !== user.id) throw new ForbiddenException('This sales order is restricted');
  }

  /**
   * "Free stock, order waiting": order lines waiting for an item that sits free on the shelf.
   * Rows { salesOrderId, orderNumber, salesOrderLineId, productId, sku, name, unit, waitingQuantity,
   * freeQuantity, canFillQuantity } in the order line's selling unit.
   */
  @Query(() => [GraphQLJSON])
  async waitingOrdersWithFreeStock(
    @Context() ctx: GraphqlRequestContext,
    @Args('salesOrderId', { type: () => ID, nullable: true }) salesOrderId?: string,
    @Args('productId', { type: () => ID, nullable: true }) productId?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Args('salesOrderIds', { type: () => [ID], nullable: true, description: 'Only these orders (the order book asks for the orders on screen).' }) salesOrderIds?: string[],
  ) {
    const user = await requireRoles(this.prisma, ctx, ORDER_VIEW_ROLES);
    if (salesOrderId) await this.assertCanViewOrder(user, salesOrderId);
    return this.allocation.waitingOrdersWithFreeStock({ salesOrderId, salesOrderIds: salesOrderIds || null, productId, take, ownerId: seesAllOrders(user) ? null : user.id });
  }

  /**
   * Runs the standard fill again. With an order: anyone who may view that order (stock may go
   * to an earlier order first; the result says where). For one item, or every item (the
   * post-release repair, no arguments): permission inventory.manage.
   */
  @Mutation(() => GraphQLJSON)
  async rerunStockAllocation(
    @Context() ctx: GraphqlRequestContext,
    @Args('salesOrderId', { type: () => ID, nullable: true }) salesOrderId?: string,
    @Args('productId', { type: () => ID, nullable: true }) productId?: string,
  ) {
    let user: SessionUser;
    if (salesOrderId) {
      user = await requireRoles(this.prisma, ctx, ORDER_VIEW_ROLES);
      await this.assertCanViewOrder(user, salesOrderId);
    } else {
      user = await requirePermission(this.prisma, ctx, 'inventory.manage');
    }
    return this.allocation.rerunStockAllocation({ salesOrderId: salesOrderId || null, productId: productId || null, actorUserId: user.id });
  }
}
