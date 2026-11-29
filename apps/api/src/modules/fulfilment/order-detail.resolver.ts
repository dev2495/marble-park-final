import { Args, Context, ID, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { PrismaService } from '../prisma/prisma.service';
import { GraphqlRequestContext, requireRoles } from '../auth/session-context';
import { ORDER_VIEW_ROLES, OrderDetailService } from './order-detail.service';

@Resolver()
export class OrderDetailResolver {
  constructor(private readonly orders: OrderDetailService, private readonly prisma: PrismaService) {}

  /** The order page: header, lines in selling units, dispatch, supply, money and the history. Same access as `salesOrder`. */
  @Query(() => GraphQLJSON)
  async salesOrderDetail(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ORDER_VIEW_ROLES);
    return this.orders.salesOrderDetail(id, user);
  }

  /** One next-step button per order: { salesOrderId, action, label, href, tone, waitingText }. */
  @Query(() => [GraphQLJSON])
  async orderNextSteps(@Args('orderIds', { type: () => [ID] }) orderIds: string[], @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ORDER_VIEW_ROLES);
    return this.orders.orderNextSteps(orderIds, user);
  }
}
