import { isDispatchUser } from '../auth/dispatch-view';
import { BadRequestException } from '@nestjs/common';
import { Args, Context, Field, ID, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, ownOrdersOnly, requireAnyPermission, requirePermission, requireRoles, requireSession } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { assertNoCostInput, inventoryCostView as costView } from '../common/cost-visibility';
import { stoneView } from '../common/stone-view';
import { OperationsService } from './operations.service';
import { MoneyAmount, TextLimit } from '../common/input-rules';
import { OpeningStockWorkbookService } from './opening-stock-workbook.service';

/** Stone in sq ft, and cost only for people who may see it. */
const inventoryCostView = <T>(value: T, user: { role?: string }): T => costView(stoneView(value), user);

@InputType()
class CountSheetFilterInput {
  @Field({ nullable: true }) search?: string;
  @Field(() => [String], { nullable: true }) categories?: string[];
  @Field(() => [String], { nullable: true }) brands?: string[];
  @Field(() => [String], { nullable: true }) productIds?: string[];
  @Field(() => [String], { nullable: true }) excludeIds?: string[];
}

@InputType()
class StockCountInput {
  @Field({ nullable: true }) scope?: string;
  @Field({ nullable: true }) locationId?: string;
  @Field({ nullable: true }) countType?: string;
  @Field({ nullable: true }) periodKey?: string;
  @Field({ nullable: true }) effectiveAt?: string;
  @Field({ nullable: true }) device?: string;
  @TextLimit(1000) @Field({ nullable: true }) notes?: string;
  @Field(() => String) lines!: string;
  @Field({ nullable: true }) submit?: boolean;
}

@InputType()
class OpeningStockInput {
  @Field({ nullable: true }) locationId?: string;
  @Field({ nullable: true }) effectiveAt?: string;
  @Field({ nullable: true }) fiscalYear?: string;
  @Field({ nullable: true }) valuationMode?: string;
  @TextLimit(1000) @Field({ nullable: true }) notes?: string;
  @Field({ nullable: true }) ownerOverrideReason?: string;
  @Field(() => String) lines!: string;
  @Field({ nullable: true }) submit?: boolean;
}

@InputType()
class StockTransferInput {
  @Field() sourceLocationId!: string;
  @Field() destinationLocationId!: string;
  @TextLimit(1000) @Field({ nullable: true }) notes?: string;
  @Field(() => String) lines!: string;
  @Field({ nullable: true }) submit?: boolean;
}

@InputType()
class StockTransferTransitionInput {
  @Field(() => String, { nullable: true }) lines?: string;
  @TextLimit(500) @Field({ nullable: true }) reason?: string;
}

@InputType()
class InventoryPeriodCloseInput {
  @Field() periodType!: string;
  @Field() periodKey!: string;
  @Field({ nullable: true }) countSessionId?: string;
  @Field({ nullable: true }) effectiveAt?: string;
  @TextLimit(1000) @Field({ nullable: true }) notes?: string;
}

@InputType()
class ReturnOrderInput {
  @Field({ nullable: true }) salesOrderId?: string;
  @Field({ nullable: true }) challanId?: string;
  @Field({ nullable: true }) customerId?: string;
  @Field({ nullable: true }) locationId?: string;
  @Field() reason!: string;
  @Field({ nullable: true }) refundMode?: string;
  @MoneyAmount() @Field({ nullable: true }) refundAmount?: number;
  @Field(() => String) lines!: string;
  @Field({ nullable: true }) receive?: boolean;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
  @Field({ nullable: true }) idempotencyKey?: string;
}

@InputType()
class StockLocationInput {
  @Field({ nullable: true }) code?: string;
  @Field() name!: string;
  @Field({ nullable: true }) type?: string;
  @Field({ nullable: true }) status?: string;
  @Field({ nullable: true }) address?: string;
  @Field({ nullable: true }) sortOrder?: number;
  @Field({ nullable: true }) defaultStockScope?: boolean;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class InternalLabelJobInput {
  @Field({ nullable: true }) sourceType?: string;
  @Field({ nullable: true }) sourceId?: string;
  @Field({ nullable: true }) productId?: string;
  @Field({ nullable: true }) lotId?: string;
  @Field({ nullable: true }) displaySampleId?: string;
  @Field({ nullable: true }) template?: string;
  @Field({ nullable: true }) newJob?: boolean;
  @Field() quantity!: number;
}

@InputType()
class InternalLabelPrintRunInput {
  @Field(() => ID, { nullable: true }) labelJobId?: string;
  @Field() templateCode!: string;
  @Field(() => [ID], { nullable: true }) labelIds?: string[];
  @Field(() => Int, { nullable: true }) copies?: number;
  @Field({ nullable: true }) reason?: string;
  @Field({ nullable: true }) orientation?: string;
  @Field({ nullable: true }) labelSize?: string;
}

@InputType()
class InternalLabelScanInput {
  @Field({ nullable: true }) action?: string;
  @Field({ nullable: true }) locationId?: string;
  @Field({ nullable: true }) entityType?: string;
  @Field({ nullable: true }) entityId?: string;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class StockAdjustmentRequestInput {
  @Field() productId!: string;
  @Field() lotId!: string;
  @Field() locationId!: string;
  @Field() quantity!: number;
  @Field() type!: string;
  @Field() reason!: string;
  @Field({ nullable: true }) referenceId?: string;
  @Field(() => GraphQLJSON, { nullable: true }) metadata?: any;
}

@InputType()
class StockAdjustmentDecisionInput {
  @Field({ nullable: true }) reason?: string;
}

@InputType()
class LotShadeInput {
  @Field(() => ID) lotId!: string;
  @TextLimit(30) @Field({ nullable: true }) shade?: string;
  @Field({ nullable: true, description: 'Staff looked and the box carries no shade.' }) notMarked?: boolean;
}

@Resolver()
export class OperationsResolver {
  constructor(private operations: OperationsService, private prisma: PrismaService, private openingWorkbook: OpeningStockWorkbookService) {}

  @Query(() => [GraphQLJSON])
  async documentJobs(
    @Context() ctx: GraphqlRequestContext,
    @Args('entityType', { nullable: true }) entityType?: string,
    @Args('entityId', { nullable: true }) entityId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'reports.view');
    return this.operations.documentJobs({ entityType, entityId, status, take, skip });
  }

  @Query(() => [GraphQLJSON])
  async paymentReceipts(
    @Context() ctx: GraphqlRequestContext,
    @Args('salesOrderId', { nullable: true }) salesOrderId?: string,
    @Args('customerId', { nullable: true }) customerId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const user = await requireAnyPermission(this.prisma, ctx, ['payments.manage', 'payments.record', 'payments.confirm_cash']);
    return this.operations.paymentReceipts({ salesOrderId, customerId, status, take, ownerId: ownOrdersOnly(user, 'payments.manage') });
  }

  @Query(() => [GraphQLJSON])
  async creditNotes(
    @Context() ctx: GraphqlRequestContext,
    @Args('salesOrderId', { nullable: true }) salesOrderId?: string,
    @Args('customerId', { nullable: true }) customerId?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'reports.view');
    return this.operations.creditNotes({ salesOrderId, customerId, take });
  }

  @Query(() => GraphQLJSON)
  async managementReport(
    @Context() ctx: GraphqlRequestContext,
    @Args('from', { nullable: true }) from?: string,
    @Args('to', { nullable: true }) to?: string,
  ) {
    await requirePermission(this.prisma, ctx, 'reports.view');
    return this.operations.managementReport({ from, to });
  }

  @Query(() => [GraphQLJSON])
  async stockLocations(@Context() ctx: GraphqlRequestContext, @Args('status', { nullable: true }) status?: string) {
    await requireSession(this.prisma, ctx);
    return this.operations.stockLocations({ status });
  }

  @Query(() => [GraphQLJSON])
  async stockLocationBalances(
    @Context() ctx: GraphqlRequestContext,
    @Args('locationId', { nullable: true }) locationId?: string,
    @Args('productId', { nullable: true }) productId?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const user = await requireSession(this.prisma, ctx);
    return inventoryCostView(await this.operations.stockLocationBalances({ locationId, productId, take }), user);
  }

  @Mutation(() => GraphQLJSON)
  async createStockLocation(@Args('input') input: StockLocationInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'stock_locations.manage');
    return this.operations.createStockLocation(input as any, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async updateStockLocation(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: StockLocationInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'stock_locations.manage');
    return this.operations.updateStockLocation(id, input as any, user.id);
  }

  @Query(() => [GraphQLJSON])
  async stockLedgerEntries(
    @Context() ctx: GraphqlRequestContext,
    @Args('productId', { nullable: true }) productId?: string,
    @Args('referenceId', { nullable: true }) referenceId?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
  ) {
    const user = await requireAnyPermission(this.prisma, ctx, ['stock_counts.manage', 'inventory.manage'], ['admin', 'owner', 'inventory_manager']);
    return inventoryCostView(await this.operations.stockLedgerEntries({ productId, referenceId, take, skip }), user);
  }

  @Query(() => [GraphQLJSON])
  async stockCountSessions(
    @Context() ctx: GraphqlRequestContext,
    @Args('recordId', { nullable: true }) recordId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const user = await requireAnyPermission(this.prisma, ctx, ['stock_counts.manage', 'inventory.manage'], ['admin', 'owner', 'inventory_manager']);
    return inventoryCostView(await this.operations.stockCountSessions({ status, take, recordId }), user);
  }

  @Query(() => [GraphQLJSON])
  async inventoryLots(
    @Context() ctx: GraphqlRequestContext,
    @Args('productId', { nullable: true }) productId?: string,
    @Args('locationId', { nullable: true }) locationId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('search', { nullable: true }) search?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Args('lotIds', { type: () => [String], nullable: true, description: 'Only these batches, at most 500.' }) lotIds?: string[],
  ) {
    const user = await requirePermission(this.prisma, ctx, 'inventory.manage');
    return inventoryCostView(await this.operations.inventoryLots({ productId, locationId, status, search, take, lotIds }), user);
  }

  @Mutation(() => GraphQLJSON)
  async correctMissingInventoryLotCost(
    @Args('id', { type: () => ID }) id: string,
    @Args('unitCost') unitCost: number,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner'], 'inventory.manage');
    return stoneView(await this.operations.correctMissingInventoryLotCost(id, unitCost, reason, user.id));
  }

  /** The people who count, receive or look after stock can write a batch's shade. */
  @Mutation(() => GraphQLJSON)
  async setLotShade(@Args('input') input: LotShadeInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requireAnyPermission(this.prisma, ctx, ['inventory.manage', 'stock_counts.manage', 'goods_receipts.manage']);
    return stoneView(await this.operations.setLotShade(input, user.id));
  }

  @Query(() => [GraphQLJSON])
  async openingStockSessions(
    @Context() ctx: GraphqlRequestContext,
    @Args('recordId', { nullable: true }) recordId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'inventory.manage');
    return inventoryCostView(await this.operations.openingStockSessions({ status, take, recordId }), user);
  }

  @Query(() => GraphQLJSON)
  async countSheetOptions(@Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'inventory.manage');
    return this.openingWorkbook.options();
  }

  @Query(() => GraphQLJSON)
  async countSheetCandidates(
    @Context() ctx: GraphqlRequestContext,
    @Args('filter', { type: () => CountSheetFilterInput, nullable: true }) filter?: CountSheetFilterInput,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'inventory.manage');
    return this.openingWorkbook.candidates(filter || {}, skip || 0, take || 50);
  }

  @Query(() => GraphQLJSON)
  async openingStockWorkbook(@Context() ctx: GraphqlRequestContext, @Args('filter', { type: () => CountSheetFilterInput, nullable: true }) filter?: CountSheetFilterInput) {
    await requirePermission(this.prisma, ctx, 'inventory.manage');
    return this.openingWorkbook.openingTemplate(filter || {});
  }

  @Mutation(() => GraphQLJSON)
  async previewOpeningStockWorkbook(@Args('filename') filename: string, @Args('contentBase64') contentBase64: string, @Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'inventory.manage');
    return this.openingWorkbook.openingPreview(filename, contentBase64);
  }

  @Query(() => GraphQLJSON)
  async stockCountWorkbook(@Args('locationId') locationId: string, @Context() ctx: GraphqlRequestContext, @Args('search', { nullable: true }) search?: string) {
    await requirePermission(this.prisma, ctx, 'inventory.manage');
    return this.openingWorkbook.countTemplate(locationId, search);
  }

  @Mutation(() => GraphQLJSON)
  async previewStockCountWorkbook(@Args('filename') filename: string, @Args('contentBase64') contentBase64: string, @Args('locationId') locationId: string, @Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'inventory.manage');
    return this.openingWorkbook.countPreview(filename, contentBase64, locationId);
  }

  @Mutation(() => GraphQLJSON)
  async createOpeningStockSession(@Args('input') input: OpeningStockInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'inventory.manage');
    assertNoCostInput(input.lines, user, (message) => new BadRequestException(message));
    return stoneView(await this.operations.createOpeningStockSession(input as any, user.id));
  }

  @Mutation(() => GraphQLJSON)
  async approveOpeningStockSession(
    @Args('id', { type: () => ID }) id: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('ownerOverrideReason', { nullable: true }) ownerOverrideReason?: string,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner'], 'inventory.manage');
    return stoneView(await this.operations.approveOpeningStockSession(id, user.id, ownerOverrideReason));
  }

  @Mutation(() => GraphQLJSON)
  async cancelOpeningStockSession(@Args('id', { type: () => ID }) id: string, @Args('reason') reason: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'inventory.manage');
    return stoneView(await this.operations.cancelOpeningStockSession(id, reason, user.id));
  }

  @Query(() => [GraphQLJSON])
  async stockTransfers(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'transfers.manage');
    return inventoryCostView(await this.operations.stockTransfers({ status, take }), user);
  }

  @Mutation(() => GraphQLJSON)
  async createStockTransfer(@Args('input') input: StockTransferInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'transfers.manage');
    return stoneView(await this.operations.createStockTransfer(input as any, user.id));
  }

  @Mutation(() => GraphQLJSON)
  async transitionStockTransfer(
    @Args('id', { type: () => ID }) id: string,
    @Args('action') action: string,
    @Args('input', { type: () => StockTransferTransitionInput, nullable: true }) input: StockTransferTransitionInput | undefined,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'transfers.manage');
    return stoneView(await this.operations.transitionStockTransfer(id, action, input as any, user.id));
  }

  @Query(() => [GraphQLJSON])
  async inventoryPeriodCloses(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'stock_counts.manage');
    return stoneView(await this.operations.inventoryPeriodCloses({ status, take }));
  }

  @Mutation(() => GraphQLJSON)
  async closeInventoryPeriod(@Args('input') input: InventoryPeriodCloseInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'stock_counts.manage');
    return stoneView(await this.operations.closeInventoryPeriod(input as any, user.id));
  }

  @Mutation(() => GraphQLJSON)
  async createStockCountSession(@Args('input') input: StockCountInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'stock_counts.manage');
    return inventoryCostView(await this.operations.createStockCountSession(input as any, user.id), user);
  }

  @Mutation(() => GraphQLJSON)
  async approveStockCountSession(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'stock_counts.manage');
    return inventoryCostView(await this.operations.approveStockCountSession(id, user.id, user.role), user);
  }

  /** For each stone batch at a godown: last count, what came and went since, and what should be here. In sq ft. */
  @Query(() => GraphQLJSON)
  async stoneCountSheet(@Args('locationId') locationId: string, @Context() ctx: GraphqlRequestContext, @Args('lotIds', { type: () => [String], nullable: true }) lotIds?: string[]) {
    await requireAnyPermission(this.prisma, ctx, ['stock_counts.manage', 'inventory.manage']);
    return this.operations.stoneCountSheet({ locationId, lotIds });
  }

  @Mutation(() => GraphQLJSON)
  async rejectStockCountSession(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    // Same people who can approve a count can reject it.
    const user = await requirePermission(this.prisma, ctx, 'stock_counts.manage');
    return inventoryCostView(await this.operations.rejectStockCountSession(id, reason, user.id), user);
  }

  @Mutation(() => GraphQLJSON)
  async reopenInventoryPeriod(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    // Reopening books is an owner decision: owner and admin only, always audited.
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner'], 'stock_counts.manage');
    return stoneView(await this.operations.reopenInventoryPeriod(id, reason, user.id));
  }

  @Query(() => [GraphQLJSON])
  async returnOrders(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Args('search', { nullable: true }) search?: string,
  ) {
    const user = await requireSession(this.prisma, ctx);
    return inventoryCostView(await this.operations.returnOrders({ status, take, search, ownerId: ownOrdersOnly(user, 'returns.manage') }), user);
  }

  @Query(() => [GraphQLJSON])
  async returnableDispatchLines(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'returns.manage');
    return inventoryCostView(await this.operations.returnableDispatchLines({ search, take }), user);
  }

  @Mutation(() => GraphQLJSON)
  async createReturnOrder(@Args('input') input: ReturnOrderInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'returns.manage');
    // The dispatch team takes the goods in; the office decides about the money (client requirement 29 Dec 2026).
    if (isDispatchUser(user) && (Number(input.refundAmount || 0) > 0 || (input.refundMode && input.refundMode !== 'none'))) throw new BadRequestException('The office enters refunds and credit notes. Record the goods only.');
    return inventoryCostView(await this.operations.createReturnOrder(input as any, user.id), user);
  }

  @Query(() => GraphQLJSON)
  async stockReconciliation(
    @Context() ctx: GraphqlRequestContext,
    @Args('productId', { nullable: true }) productId?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'inventory.manage');
    return stoneView(await this.operations.stockReconciliation({ productId, take }));
  }

  @Query(() => [GraphQLJSON])
  async internalLabelJobs(
    @Context() ctx: GraphqlRequestContext,
    @Args('sourceType', { nullable: true }) sourceType?: string,
    @Args('sourceId', { nullable: true }) sourceId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('search', { nullable: true }) search?: string,
    @Args('printState', { nullable: true }) printState?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'labels.manage');
    return stoneView(await this.operations.internalLabelJobs({ sourceType, sourceId, status, search, printState, take, skip }));
  }

  @Query(() => [GraphQLJSON])
  async internalLabelTemplates(@Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'labels.manage');
    return this.operations.internalLabelTemplates();
  }

  @Query(() => GraphQLJSON)
  async internalLabelPrintRun(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'labels.manage');
    return stoneView(await this.operations.internalLabelPrintRun(id));
  }

  @Query(() => GraphQLJSON)
  async internalLabelPrintData(
    @Args('id', { type: () => ID }) id: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    await requirePermission(this.prisma, ctx, 'labels.manage');
    return stoneView(await this.operations.internalLabelPrintData(id));
  }

  @Mutation(() => GraphQLJSON)
  async createInternalLabelJob(@Args('input') input: InternalLabelJobInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'labels.manage');
    return this.operations.createInternalLabelJob(input as any, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async printInternalLabelJob(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'labels.manage');
    return stoneView(await this.operations.printInternalLabelJob(id, user.id));
  }

  @Mutation(() => GraphQLJSON)
  async prepareInternalLabelPrintRun(@Args('input') input: InternalLabelPrintRunInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'labels.manage');
    return this.operations.prepareInternalLabelPrintRun(input as any, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async confirmInternalLabelPrintRun(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'labels.manage');
    return this.operations.confirmInternalLabelPrintRun(id, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async cancelInternalLabelPrintRun(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'labels.manage');
    return this.operations.cancelInternalLabelPrintRun(id, reason, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async scanInternalLabel(
    @Args('labelCode') labelCode: string,
    @Args('input', { type: () => InternalLabelScanInput, nullable: true }) input: InternalLabelScanInput | undefined,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requireSession(this.prisma, ctx);
    return inventoryCostView(await this.operations.scanInternalLabel(labelCode, input as any, user.id), user);
  }

  @Mutation(() => GraphQLJSON)
  async voidInternalLabel(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'labels.manage');
    return this.operations.voidInternalLabel(id, reason, user.id);
  }

  @Query(() => [GraphQLJSON])
  async stockAdjustmentRequests(
    @Context() ctx: GraphqlRequestContext,
    @Args('recordId', { nullable: true }) recordId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    await requirePermission(this.prisma, ctx, 'inventory.manage');
    return stoneView(await this.operations.stockAdjustmentRequests({ status, take, recordId }));
  }

  @Mutation(() => GraphQLJSON)
  async requestStockAdjustment(@Args('input') input: StockAdjustmentRequestInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'inventory.manage');
    return stoneView(await this.operations.requestStockAdjustment(input as any, user.id));
  }

  @Mutation(() => GraphQLJSON)
  async decideStockAdjustment(
    @Args('id', { type: () => ID }) id: string,
    @Args('action') action: string,
    @Args('input', { type: () => StockAdjustmentDecisionInput, nullable: true }) input: StockAdjustmentDecisionInput | undefined,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'stock_counts.manage');
    return stoneView(await this.operations.decideStockAdjustment(id, action, input as any, user.id, user.role));
  }

  @Query(() => GraphQLJSON)
  async productionReadinessSummary(@Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'reports.view');
    return this.operations.productionReadinessSummary();
  }
}
