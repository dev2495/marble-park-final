import { Resolver, Query, Mutation, Args, ID, InputType, Field, ObjectType, Context } from '@nestjs/graphql';
import { DispatchService } from './dispatch.service';
import { DispatchBoardService } from './dispatch-board.service';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, ownOrdersOnly, requirePermission, requireSession } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { inventoryCostView } from '../common/cost-visibility';
import { OptionalPhone, Quantity, TextLimit } from '../common/input-rules';

@ObjectType()
export class DispatchOutput {
  @Field()
  id!: string;

  @Field({ nullable: true })
  quoteId?: string;

  @Field({ nullable: true })
  salesOrderId?: string;

  @Field({ nullable: true })
  customerId?: string;

  @Field({ nullable: true })
  dispatchJobId?: string;

  @Field({ nullable: true })
  siteAddress?: string;

  @Field({ nullable: true })
  status?: string;

  @Field(() => Date, { nullable: true })
  dueDate?: Date;

  @Field(() => GraphQLJSON, { nullable: true })
  customer?: any;

  @Field(() => GraphQLJSON, { nullable: true })
  quote?: any;

  @Field(() => GraphQLJSON, { nullable: true })
  lines?: any;

  @Field({ nullable: true })
  challanNumber?: string;

  // Read only: when the job or challan was made (the dispatch dashboard's 7-day chart).
  @Field(() => Date, { nullable: true })
  createdAt?: Date;

  // createChallan only: order lines carrying two or more batches ({ salesOrderLineId, sku, lots, text }). A warning, never a refusal.
  @Field(() => GraphQLJSON, { nullable: true })
  batchWarnings?: any;
}

@InputType()
export class DeliverCompleteOverrideInput {
  @TextLimit(500)
  @Field(() => String, { description: 'Why part of a deliver-complete-only order is sent now. Owner or admin only.' })
  reason!: string;
}

@InputType()
export class CreateDispatchJobInput {
  @Field(() => String, { nullable: true })
  quoteId?: string;

  @Field(() => String, { nullable: true })
  salesOrderId?: string;

  @Field(() => String, { nullable: true })
  customerId?: string;

  @Field(() => Date, { nullable: true })
  scheduledAt?: Date;

  @Field(() => String, { nullable: true })
  notes?: string;
}

@InputType()
export class CreateChallanInput {
  @Field(() => String, { nullable: true })
  jobId?: string;

  @Field(() => String, { nullable: true })
  salesOrderId?: string;

  @TextLimit(80)
  @Field(() => String, { nullable: true })
  transporter?: string;

  @TextLimit(20)
  @Field(() => String, { nullable: true })
  vehicleNo?: string;

  @TextLimit(80)
  @Field(() => String, { nullable: true })
  driverName?: string;

  @OptionalPhone()
  @Field(() => String, { nullable: true })
  driverPhone?: string;

  /** 'vehicle' (details required) or 'self_pickup' (customer collects; no vehicle details). */
  @TextLimit(20)
  @Field(() => String, { nullable: true })
  transportMode?: string;

  @TextLimit(500)
  @Field(() => String, { nullable: true })
  notes?: string;

  @Quantity()
  @Field(() => Number, { nullable: true })
  packages?: number;

  @Field(() => String, { nullable: true })
  lines?: string;

  @Field(() => String, { nullable: true })
  pickListId?: string;

  @Field(() => DeliverCompleteOverrideInput, { nullable: true, description: 'Send part of a deliver-complete-only order anyway (owner or admin).' })
  overrideDeliverComplete?: DeliverCompleteOverrideInput;
}

@InputType()
export class ChallanTransportUpdateInput {
  @TextLimit(20) @Field(() => String, { nullable: true }) transportMode?: string;
  @TextLimit(20) @Field(() => String, { nullable: true }) vehicleNo?: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) driverName?: string;
  @OptionalPhone() @Field(() => String, { nullable: true }) driverPhone?: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) transporter?: string;
  @TextLimit(500) @Field(() => String, { nullable: true }) notes?: string;
}

@InputType()
export class CreatePickListInput {
  @Field() salesOrderId!: string;
  @Field() locationId!: string;
  @Field({ nullable: true }) assignedTo?: string;
  @Field({ nullable: true }) notes?: string;
  @Field(() => String, { nullable: true }) lines?: string;
}

@InputType()
export class PickListTransitionInput {
  @Field(() => String, { nullable: true }) lines?: string;
  @Field({ nullable: true }) assignedTo?: string;
  @Field({ nullable: true }) reason?: string;
}

@InputType()
export class ConfirmDeliveryInput {
  @Field({ nullable: true, description: "Required, except for a signed-challan delivery." }) receivedByName?: string;
  @Field({ nullable: true }) receivedByPhone?: string;
  @Field({ nullable: true }) proofType?: string;
  @Field({ nullable: true }) proofUrl?: string;
  @Field({ nullable: true }) latitude?: number;
  @Field({ nullable: true }) longitude?: number;
  @Field({ nullable: true }) notes?: string;
  @Field({ nullable: true, description: 'Signed challan copy collected back from the party.' }) partyChallanSigned?: boolean;
  @Field({ nullable: true, description: 'Signed challan copy collected back from the driver or transporter.' }) driverChallanSigned?: boolean;
}

@InputType()
export class MakeDispatchSlipInput {
  @Field() salesOrderId!: string;
  @TextLimit(20) @Field() vehicleNo!: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) driverName?: string;
  @OptionalPhone() @Field(() => String, { nullable: true }) driverPhone?: string;
  @Field(() => Boolean, { nullable: true, description: 'Tempo leaves now (default true): the slip is marked sent.' }) sendNow?: boolean;
}

const DISPATCH_TEAM_ROLES = ['admin', 'owner', 'sales_manager', 'dispatch_ops', 'inventory_manager', 'office_staff'];

@Resolver()
export class DispatchResolver {
  constructor(
    private dispatch: DispatchService,
    private board: DispatchBoardService,
    private prisma: PrismaService,
  ) {}

  /** The dispatch team's screen: ready / out for delivery / delivered, one page at a time. */
  @Query(() => GraphQLJSON)
  async dispatchBoard(
    @Args('tab', { type: () => String, nullable: true }) tab: string | undefined,
    @Args('search', { type: () => String, nullable: true }) search: string | undefined,
    @Args('ownerId', { type: () => String, nullable: true }) ownerId: string | undefined,
    @Args('page', { type: () => Number, nullable: true }) page: number | undefined,
    @Args('pageSize', { type: () => Number, nullable: true }) pageSize: number | undefined,
    @Context() ctx: GraphqlRequestContext,
  ) {
    await requirePermission(this.prisma, ctx, 'dispatch.manage', DISPATCH_TEAM_ROLES);
    return this.board.board({ tab, search, ownerId, page, pageSize });
  }

  @Mutation(() => GraphQLJSON)
  async makeDispatchSlip(@Args('input') input: MakeDispatchSlipInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.board.makeDispatchSlip(input, user.id, user.role);
  }

  @Query(() => [DispatchOutput])
  async dispatchJobs(@Args('status', { type: () => String, nullable: true }) status: string | undefined, @Context() ctx: GraphqlRequestContext) {
    const user = await requireSession(this.prisma, ctx);
    return inventoryCostView(await this.dispatch.findAllJobs({ status, ownerId: ownOrdersOnly(user, 'dispatch.manage') }), user);
  }

  @Query(() => [GraphQLJSON])
  async dispatchQueue(
    @Args('status', { type: () => String, nullable: true }) status: string | undefined,
    @Args('salesOrderId', { type: () => ID, nullable: true }) salesOrderId: string | undefined,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requireSession(this.prisma, ctx);
    return inventoryCostView(await this.dispatch.dispatchQueue({ status, salesOrderId: salesOrderId || undefined, ownerId: ownOrdersOnly(user, 'dispatch.manage') }), user);
  }

  @Query(() => GraphQLJSON)
  async reservedDispatchLines(
    @Args('search', { type: () => String, nullable: true }) search: string | undefined,
    @Args('status', { type: () => String, nullable: true }) status: string | undefined,
    @Args('brand', { type: () => String, nullable: true }) brand: string | undefined,
    @Args('category', { type: () => String, nullable: true }) category: string | undefined,
    @Args('locationId', { type: () => String, nullable: true }) locationId: string | undefined,
    @Args('sort', { type: () => String, nullable: true }) sort: string | undefined,
    @Args('cursor', { type: () => String, nullable: true }) cursor: string | undefined,
    @Args('take', { type: () => Number, nullable: true }) take: number | undefined,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage', ['admin', 'owner', 'sales_manager', 'dispatch_ops', 'inventory_manager', 'office_staff']);
    return inventoryCostView(await this.dispatch.reservedDispatchLines({ search, status, brand, category, locationId, sort, cursor, take }), user);
  }

  @Query(() => DispatchOutput)
  async dispatchJob(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireSession(this.prisma, ctx);
    return inventoryCostView(await this.dispatch.findJobById(id, ownOrdersOnly(user, 'dispatch.manage')), user);
  }

  @Query(() => [DispatchOutput])
  async dispatchChallans(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true }) status?: string,
    @Args('dispatchJobId', { nullable: true }) dispatchJobId?: string,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage', ['admin', 'owner', 'sales_manager', 'dispatch_ops', 'inventory_manager', 'office_staff']);
    return inventoryCostView(await this.dispatch.findAllChallans({ status, dispatchJobId }), user);
  }

  @Query(() => GraphQLJSON)
  async dispatchChallan(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage', ['admin', 'owner', 'sales_manager', 'dispatch_ops', 'inventory_manager', 'office_staff']);
    return inventoryCostView(await this.dispatch.findChallanById(id), user);
  }

  @Query(() => [GraphQLJSON])
  async pickLists(
    @Context() ctx: GraphqlRequestContext,
    @Args('salesOrderId', { nullable: true }) salesOrderId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('take', { nullable: true }) take?: number,
    @Args('salesOrderIds', { type: () => [ID], nullable: true }) salesOrderIds?: string[],
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return inventoryCostView(await this.dispatch.pickLists({ salesOrderId, status, take, salesOrderIds }), user);
  }

  @Mutation(() => DispatchOutput)
  async createDispatchJob(@Args('input') input: CreateDispatchJobInput, @Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.createJob(input as any);
  }

  @Mutation(() => DispatchOutput)
  async updateDispatchJob(
    @Args('id', { type: () => ID }) id: string,
    @Args('status') status: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.updateJobStatus(id, status);
  }

  @Mutation(() => DispatchOutput)
  async createChallan(@Args('input') input: CreateChallanInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.createChallan(input as any, user.id, user.role);
  }

  // Same access as creating and moving challans.
  @Mutation(() => GraphQLJSON)
  async updateChallanTransport(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: ChallanTransportUpdateInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.updateChallanTransport(id, input as any, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async cancelChallan(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.cancelChallan(id, reason, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async reportFailedDelivery(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.reportFailedDelivery(id, reason, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async createPickList(@Args('input') input: CreatePickListInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return inventoryCostView(await this.dispatch.createPickList(input as any, user.id), user);
  }

  @Mutation(() => GraphQLJSON)
  async transitionPickList(
    @Args('id', { type: () => ID }) id: string,
    @Args('action') action: string,
    @Args('input', { type: () => PickListTransitionInput, nullable: true }) input: PickListTransitionInput | undefined,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return inventoryCostView(await this.dispatch.transitionPickList(id, action, input as any, user.id), user);
  }

  @Mutation(() => DispatchOutput)
  async updateChallanStatus(
    @Args('id', { type: () => ID }) id: string,
    @Args('status') status: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.updateChallanStatus(id, status, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async confirmDelivery(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: ConfirmDeliveryInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.confirmDelivery(id, input as any, user.id);
  }
}
