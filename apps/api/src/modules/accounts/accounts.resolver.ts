import { BadRequestException } from '@nestjs/common';
import { Args, Context, Field, Float, ID, InputType, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { Type } from 'class-transformer';
import { ValidateNested } from 'class-validator';
import { ulid } from 'ulid';
import { GraphqlRequestContext, requirePermission } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { toWorkbook } from './account-file';
import { CommissionService } from './commission.service';
import { SalesAuditService } from './sales-audit.service';

@InputType()
class AccountFilterInput {
  @Field({ nullable: true, description: 'Sales audit: a month as 2026-12.' }) month?: string;
  @Field({ nullable: true }) from?: string;
  @Field({ nullable: true }) to?: string;
  @Field({ nullable: true }) ownerId?: string;
  @Field({ nullable: true }) architectId?: string;
  @Field({ nullable: true, description: 'Commission: all, open, pending, partial, paid, overpaid, none, not_applicable.' }) payout?: string;
  @Field({ nullable: true }) search?: string;
}

@InputType()
class CommissionPayLineInput {
  @Field(() => ID) commissionId!: string;
  @Field(() => Float, { description: 'Amount paid for this order; minus to set off what was paid too much.' }) amount!: number;
}

@InputType()
class CommissionPayInput {
  @Field(() => ID) architectId!: string;
  @Field(() => [CommissionPayLineInput]) @ValidateNested({ each: true }) @Type(() => CommissionPayLineInput) lines!: CommissionPayLineInput[];
  @Field() paidOn!: string;
  @Field() mode!: string;
  @Field({ nullable: true }) reference?: string;
  @Field({ nullable: true }) note?: string;
  @Field({ nullable: true, description: 'For credit orders: the customer has paid for them.' }) customerPaidConfirmed?: boolean;
  @Field() idempotencyKey!: string;
}

@InputType()
class CommissionEditInput {
  @Field(() => ID) salesOrderId!: string;
  @Field({ nullable: true }) architectId?: string;
  @Field() applicable!: boolean;
  @Field(() => Float, { nullable: true }) percent?: number;
  @Field() reason!: string;
}

/** For management and accounts only: owner, admin, and people given the right. */
@Resolver()
export class AccountsResolver {
  constructor(private readonly prisma: PrismaService, private readonly audit: SalesAuditService, private readonly commission: CommissionService) {}

  @Query(() => GraphQLJSON, { description: 'Basic sales per salesperson for a month or a range of days. No commission figures.' })
  async monthlySalesAudit(@Context() ctx: GraphqlRequestContext, @Args('filters', { nullable: true }) filters?: AccountFilterInput) {
    await requirePermission(this.prisma, ctx, 'sales_audit.view');
    return this.audit.report(filters || {});
  }

  @Query(() => GraphQLJSON)
  async commissionLedger(@Context() ctx: GraphqlRequestContext, @Args('filters', { nullable: true }) filters?: AccountFilterInput) {
    await requirePermission(this.prisma, ctx, 'commission.manage');
    return this.commission.ledger(filters || {});
  }

  @Query(() => GraphQLJSON)
  async orderCommission(@Args('salesOrderId', { type: () => ID }) salesOrderId: string, @Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'commission.manage');
    return this.commission.ofOrder(salesOrderId);
  }

  @Query(() => [GraphQLJSON])
  async commissionPayments(@Context() ctx: GraphqlRequestContext, @Args('architectId', { type: () => ID, nullable: true }) architectId?: string) {
    await requirePermission(this.prisma, ctx, 'commission.manage');
    return this.commission.payments(architectId);
  }

  @Mutation(() => GraphQLJSON)
  async editOrderCommission(@Args('input') input: CommissionEditInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'commission.manage');
    return this.commission.edit(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async payCommission(@Args('input') input: CommissionPayInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'commission.manage');
    return this.commission.pay(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async cancelCommissionPayment(@Args('id', { type: () => ID }) id: string, @Args('reason') reason: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'commission.manage');
    return this.commission.cancelPayment(id, reason, user.id);
  }

  private async fileData(ctx: GraphqlRequestContext, kind: string, filters: AccountFilterInput) {
    if (kind === 'sales-audit') return { user: await requirePermission(this.prisma, ctx, 'sales_audit.view'), data: await this.audit.file(filters) };
    if (kind === 'commission') return { user: await requirePermission(this.prisma, ctx, 'commission.manage'), data: await this.commission.file(filters) };
    throw new BadRequestException('Unknown report');
  }

  @Mutation(() => GraphQLJSON, { description: 'The report as an Excel file. kind: sales-audit or commission.' })
  async exportAccountReport(@Args('kind') kind: string, @Context() ctx: GraphqlRequestContext, @Args('filters', { nullable: true }) filters?: AccountFilterInput) {
    const { user, data } = await this.fileData(ctx, kind, filters || {});
    const file = await toWorkbook(data);
    await (this.prisma as any).auditEvent.create({ data: { id: ulid(), actorUserId: user.id, action: 'report.export', entityType: 'Report', entityId: kind, summary: `Downloaded ${data.title}`, metadata: { filters: { ...(filters || {}) } } } });
    return file;
  }

  @Query(() => GraphQLJSON, { description: 'The same report for its PDF.' })
  async accountReportPdf(@Args('kind') kind: string, @Context() ctx: GraphqlRequestContext, @Args('filters', { nullable: true }) filters?: AccountFilterInput) {
    return (await this.fileData(ctx, kind, filters || {})).data;
  }
}
