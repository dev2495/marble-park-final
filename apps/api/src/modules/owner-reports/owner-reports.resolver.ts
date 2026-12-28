import { hasPermission } from '../auth/rbac';
import { Args, Context, Field, InputType, Mutation, Query, Resolver } from '@nestjs/graphql';
import { ForbiddenException } from '@nestjs/common';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requireSession } from '../auth/session-context';
import { canViewCommercialCost } from '../common/cost-visibility';
import { PrismaService } from '../prisma/prisma.service';
import { OwnerReportsService, REPORT_PERMISSIONS } from './owner-reports.service';

@InputType()
class OwnerReportFilters {
  @Field({ nullable: true }) preset?: string;
  @Field({ nullable: true }) from?: string;
  @Field({ nullable: true }) to?: string;
  @Field({ nullable: true }) brand?: string;
  @Field({ nullable: true }) category?: string;
  @Field({ nullable: true }) ownerId?: string;
  @Field({ nullable: true }) locationId?: string;
  @Field({ nullable: true }) tab?: string;
  @Field({ nullable: true, description: 'Not-asked report: how many days without a customer request.' }) days?: string;
  @Field({ nullable: true, description: 'Credit orders: order number, customer, mobile or billed name contains this.' }) search?: string;
  @Field({ nullable: true, description: 'Credit orders: open / dispatched / delivered / closed / cancelled, "all" for every status. Empty = all but cancelled.' }) status?: string;
  @Field({ nullable: true, description: 'Credit orders: "outstanding" or "overdue" to show only orders with money open or past due.' }) due?: string;
  @Field({ nullable: true, description: 'Reasons: one list, for example order_cancel.' }) use?: string;
  @Field({ nullable: true, description: 'Reasons: one reason of that list by id, or "other" for typed ones.' }) reason?: string;
}

@Resolver()
export class OwnerReportsResolver {
  constructor(private reports: OwnerReportsService, private prisma: PrismaService) {}

  private async viewer(ctx: GraphqlRequestContext) {
    const user = await requireSession(this.prisma, ctx);
    return { user, viewer: { id: user.id, role: user.role, canCost: canViewCommercialCost(user), canMoney: (['reports.sales', 'reports.finance', 'reports.executive'] as const).some((right) => hasPermission(user, right)), canFreight: hasPermission(user, 'transport.manage') } };
  }

  private assertAccess(user: any, kind: string) {
    const needed = REPORT_PERMISSIONS[kind];
    if (!needed) throw new ForbiddenException('Unknown report');
    // Owners and admins hold every report right unless one was switched off for them.
    if (!needed.some((key) => user.effectivePermissions.includes(key))) throw new ForbiddenException('You do not have access to this report');
  }

  @Query(() => GraphQLJSON)
  async ownerReportOptions(@Context() ctx: GraphqlRequestContext) {
    const { user, viewer } = await this.viewer(ctx);
    const allowed = Object.keys(REPORT_PERMISSIONS).filter((kind) => REPORT_PERMISSIONS[kind].some((key) => user.effectivePermissions.includes(key as any)));
    return { ...(await this.reports.options(viewer)), allowed, canCost: viewer.canCost };
  }

  @Query(() => GraphQLJSON)
  async ownerReport(@Args('kind') kind: string, @Context() ctx: GraphqlRequestContext, @Args('filters', { type: () => OwnerReportFilters, nullable: true }) filters?: OwnerReportFilters) {
    const { user, viewer } = await this.viewer(ctx);
    this.assertAccess(user, kind);
    return this.reports.report(kind, filters || {}, viewer);
  }

  @Query(() => GraphQLJSON)
  async ownerCommandCenter(@Context() ctx: GraphqlRequestContext, @Args('filters', { type: () => OwnerReportFilters, nullable: true }) filters?: OwnerReportFilters) {
    const { user, viewer } = await this.viewer(ctx);
    if (!['owner', 'admin'].includes(user.role)) throw new ForbiddenException('This dashboard is for owners');
    return this.reports.dashboard(filters || {}, viewer);
  }

  @Mutation(() => GraphQLJSON)
  async exportOwnerReport(@Args('kind') kind: string, @Context() ctx: GraphqlRequestContext, @Args('filters', { type: () => OwnerReportFilters, nullable: true }) filters?: OwnerReportFilters) {
    const { user, viewer } = await this.viewer(ctx);
    this.assertAccess(user, kind);
    if (!user.effectivePermissions.includes('reports.export')) throw new ForbiddenException('You do not have permission to download reports');
    return this.reports.exportFile(kind, filters || {}, viewer);
  }
}
