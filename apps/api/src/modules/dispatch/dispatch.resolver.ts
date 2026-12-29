import { Resolver, Query, Mutation, Args, ArgsType, ID, InputType, Field, ObjectType, Context } from '@nestjs/graphql';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsOptional, ValidateNested } from 'class-validator';
import { DispatchService } from './dispatch.service';
import { DispatchBoardService } from './dispatch-board.service';
import { DispatchDeskService } from './dispatch-desk.service';
import { DispatchLoadService } from './dispatch-load.service';
import { GraphQLJSON } from 'graphql-scalars';
import { ForbiddenException } from '@nestjs/common';
import { isDispatchUser } from '../auth/dispatch-view';
import { hasPermission } from '../auth/rbac';
import { hasCostInput } from '../transport/trip-cost-entry';
import { GraphqlRequestContext, ownOrdersOnly, requirePermission, requireSession, type SessionUser } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { inventoryCostView } from '../common/cost-visibility';
import { MoneyAmount, OptionalPhone, Quantity, TextLimit } from '../common/input-rules';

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

  @TextLimit(500)
  @Field(() => String, { nullable: true, description: 'Why two shades of one item may go together.' })
  mixedShadeReason?: string;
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

@InputType()
export class LoadBatchInput {
  @Field() lotId!: string;
  @Field() locationId!: string;
  @Quantity() @Field(() => Number, { description: 'Base units (pieces for a boxed tile).' }) quantity!: number;
}

@InputType()
export class LoadLineInput {
  @Field() salesOrderLineId!: string;
  @Quantity() @Field(() => Number, { description: 'Base units (pieces for a boxed tile).' }) quantity!: number;
  @IsOptional() @ValidateNested({ each: true }) @Type(() => LoadBatchInput) @ArrayMaxSize(100)
  @Field(() => [LoadBatchInput], { nullable: true, description: 'Which batches it comes from. Left out: one shade when one covers it, else the oldest first.' }) batches?: LoadBatchInput[];
}

@InputType()
export class LoadOrderInput {
  @Field() salesOrderId!: string;
  @ValidateNested({ each: true }) @Type(() => LoadLineInput) @ArrayMaxSize(300)
  @Field(() => [LoadLineInput]) lines!: LoadLineInput[];
  @TextLimit(500) @Field(() => String, { nullable: true }) mixedShadeReason?: string;
  @TextLimit(500) @Field(() => String, { nullable: true, description: 'Why part of a deliver-complete order goes now. Owner or admin only.' }) partSendReason?: string;
}

@InputType()
export class LoadTransportInput {
  @TextLimit(20) @Field({ description: 'own_vehicle, transporter or self_pickup' }) transportMode!: string;
  @TextLimit(20) @Field(() => String, { nullable: true }) vehicleNumber?: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) driverName?: string;
  @OptionalPhone() @Field(() => String, { nullable: true }) driverPhone?: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) transporterName?: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) collectedBy?: string;
  @MoneyAmount() @Field(() => Number, { nullable: true, description: 'Freight we pay, GST included.' }) freightCost?: number;
  @MoneyAmount() @Field(() => Number, { nullable: true, description: 'Loading charge we pay, GST included.' }) loadingCost?: number;
  @TextLimit(20) @Field(() => String, { nullable: true, description: 'we_pay, charged or customer_pays' }) freightTerms?: string;
  @MoneyAmount() @Field(() => Number, { nullable: true, description: 'One more cost of the trip, with its reason.' }) otherCost?: number;
  @TextLimit(500) @Field(() => String, { nullable: true }) otherCostReason?: string;
  @TextLimit(500) @Field(() => String, { nullable: true, description: 'Why the freight is not the saved rate.' }) freightReason?: string;
  @TextLimit(40) @Field(() => String, { nullable: true, description: 'Kind of vehicle, when it is not a saved one.' }) vehicleType?: string;
  @Field(() => Boolean, { nullable: true, description: 'Keep this vehicle and transporter for next time.' }) saveVehicle?: boolean;
  @TextLimit(500) @Field(() => String, { nullable: true }) notes?: string;
}

@InputType()
export class DoorMoneyInput {
  @Field(() => ID, { description: 'The slip it came with. For a pickup handed over as the load is made: the order.' }) forId!: string;
  @MoneyAmount() @Field(() => Number) amount!: number;
  @TextLimit(20) @Field() paymentMode!: string;
  @TextLimit(120) @Field(() => String, { nullable: true }) reference?: string;
  @Field(() => Boolean, { nullable: true, description: "What the order does not need goes to the customer's account." }) keepOnAccount?: boolean;
}

@InputType()
export class MakeDispatchLoadInput extends LoadTransportInput {
  @TextLimit(100) @Field() idempotencyKey!: string;
  @Field(() => Boolean, { nullable: true, description: 'The vehicle leaves now, or a pickup is handed over now (default true).' }) leavesNow?: boolean;
  @ValidateNested({ each: true }) @Type(() => LoadOrderInput) @ArrayMaxSize(40)
  @Field(() => [LoadOrderInput]) orders!: LoadOrderInput[];
  @TextLimit(40) @Field(() => String, { nullable: true, description: 'LR number for every slip of the load.' }) lrNumber?: string;
  @TextLimit(20) @Field(() => String, { nullable: true, description: 'E-way bill for every slip of the load.' }) ewayBillNumber?: string;
  @TextLimit(10) @Field(() => String, { nullable: true, description: 'Last valid day, YYYY-MM-DD.' }) ewayValidTill?: string;
  @IsOptional() @ValidateNested({ each: true }) @Type(() => DoorMoneyInput) @ArrayMaxSize(40)
  @Field(() => [DoorMoneyInput], { nullable: true, description: 'Pickup handed over now: what the customer paid, by order.' }) money?: DoorMoneyInput[];
}

@InputType()
export class LoadPreviewInput {
  @TextLimit(20) @Field() transportMode!: string;
  @TextLimit(20) @Field(() => String, { nullable: true }) vehicleNumber?: string;
  @TextLimit(40) @Field(() => String, { nullable: true }) vehicleType?: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) transporterName?: string;
  @ValidateNested({ each: true }) @Type(() => LoadOrderInput) @ArrayMaxSize(40)
  @Field(() => [LoadOrderInput]) orders!: LoadOrderInput[];
}

@InputType()
export class PartDeliveryLineInput {
  @Field() dispatchLineId!: string;
  @Quantity() @Field(() => Number, { nullable: true, description: 'Came back fit to sell, base units.' }) cameBackGood?: number;
  @Quantity() @Field(() => Number, { nullable: true, description: 'Came back broken, base units.' }) cameBackDamaged?: number;
}

@InputType()
export class SwapHeldBatchInput {
  @Field() salesOrderLineId!: string;
  @Field() fromLotId!: string;
  @Field() toLotId!: string;
  @Field({ description: 'Godown of the batch held now.' }) locationId!: string;
  @Field(() => String, { nullable: true, description: 'Godown of the new batch, when it is another one.' }) toLocationId?: string;
  @Quantity() @Field(() => Number, { description: 'Base units.' }) quantity!: number;
}

@ArgsType()
export class DispatchDeskArgs {
  @Field(() => String, { nullable: true, description: 'waiting, ready, loading, road or delivered' }) stage?: string;
  @TextLimit(200) @Field(() => String, { nullable: true }) search?: string;
  @Field(() => String, { nullable: true }) ownerId?: string;
  @Field(() => String, { nullable: true }) area?: string;
  @Field(() => String, { nullable: true }) goods?: string;
  @Field(() => String, { nullable: true }) locationId?: string;
  @Field(() => Number, { nullable: true }) waitingDays?: number;
  @Field(() => Boolean, { nullable: true }) moneyDue?: boolean;
  @Field(() => Boolean, { nullable: true }) completeOnly?: boolean;
  @Field(() => String, { nullable: true }) salesOrderId?: string;
  @Field(() => [String], { nullable: true, description: 'Only these orders (up to 50).' }) orderIds?: string[];
  @Field(() => Number, { nullable: true }) page?: number;
  @Field(() => Number, { nullable: true }) pageSize?: number;
}

/** What a trip costs is entered, and seen, with the Transport right only. */
function transportInput<T extends LoadTransportInput>(input: T, user: SessionUser): T {
  if (isDispatchUser(user)) {
    if (hasCostInput(input)) throw new ForbiddenException(NO_MONEY);
    return Object.assign(input, { freightTerms: undefined, freightCost: undefined, loadingCost: undefined, otherCost: undefined });
  }
  if (hasPermission(user, 'transport.manage')) return input;
  if (hasCostInput(input) || input.saveVehicle) throw new ForbiddenException('You may not enter freight or save vehicles. Leave them empty, or ask the owner for the right "Transport".');
  return Object.assign(input, { freightTerms: undefined, freightCost: undefined, loadingCost: undefined, otherCost: undefined });
}
/** The office writes down what a driver brought back, on the order. Dispatch sees and enters no amounts. */
const NO_MONEY = 'Dispatch does not enter amounts. The office records money and freight.';
function doorMoney(money: DoorMoneyInput[] | null | undefined, user: SessionUser) {
  if (money?.length && isDispatchUser(user)) throw new ForbiddenException(NO_MONEY);
  return money || [];
}
const slipMoney = (money: DoorMoneyInput[] | null | undefined, user: SessionUser) => doorMoney(money, user).map((row) => ({ ...row, slipId: row.forId }));

const DISPATCH_TEAM_ROLES = ['admin', 'owner', 'sales_manager', 'dispatch_ops', 'inventory_manager', 'office_staff'];

@Resolver()
export class DispatchResolver {
  constructor(
    private dispatch: DispatchService,
    private board: DispatchBoardService,
    private desk: DispatchDeskService,
    private loads: DispatchLoadService,
    private prisma: PrismaService,
  ) {}

  /** The dispatch page: counts for the five stages, one page of the stage asked for, and the filter choices. */
  @Query(() => GraphQLJSON)
  async dispatchDesk(@Args() args: DispatchDeskArgs, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage', DISPATCH_TEAM_ROLES);
    const seesMoney = !isDispatchUser(user);
    const seesCost = seesMoney && hasPermission(user, 'transport.manage');
    const desk = await this.desk.desk(seesMoney ? args : { ...args, moneyDue: undefined }, seesCost);
    // Dispatch staff may hand in money with a slip they close, unless an owner switched the right off for them.
    const money = !seesMoney ? 'no' : hasPermission(user, 'payments.record') ? 'yes' : user.permissionOverrides?.['payments.record'] === false ? 'no' : 'waits';
    return { ...desk, rules: { ...desk.rules, seesCost, money, seesTrips: hasPermission(user, 'transport.manage') } };
  }

  /** Every row of a stage that matches the filters, for the download. */
  @Query(() => GraphQLJSON)
  async dispatchDeskList(@Args() args: DispatchDeskArgs, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage', DISPATCH_TEAM_ROLES);
    return isDispatchUser(user) ? this.desk.list({ ...args, moneyDue: undefined }, false) : this.desk.list(args);
  }

  @Query(() => [GraphQLJSON], { description: 'Free batches of the same item an order line could hold instead.' })
  async dispatchBatchChoices(@Args('salesOrderLineId', { type: () => ID }) salesOrderLineId: string, @Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.loads.batchChoices(salesOrderLineId);
  }

  @Mutation(() => GraphQLJSON, { description: 'Every slip of one vehicle (or one pickup) made together, or none.' })
  async makeDispatchLoad(@Args('input') input: MakeDispatchLoadInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.loads.makeDispatchLoad({ ...transportInput(input, user), money: doorMoney(input.money, user).map((row) => ({ ...row, salesOrderId: row.forId })) }, user);
  }

  @Query(() => GraphQLJSON, { description: 'Weight, saved rate and reminders for a load that is not made yet.' })
  async dispatchLoadPreview(@Args('input') input: LoadPreviewInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.loads.previewLoad(input, !isDispatchUser(user) && hasPermission(user, 'transport.manage'));
  }

  @Mutation(() => GraphQLJSON, { description: 'Another vehicle, driver or cost for every slip of a load that has not left.' })
  async changeLoadTransport(@Args('ids', { type: () => [ID] }) ids: string[], @Args('input') input: LoadTransportInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.loads.changeLoadTransport(ids, transportInput(input, user), user);
  }

  @Mutation(() => GraphQLJSON, { description: 'The vehicle has left, or goes again after a failed delivery: all slips given, or none.' })
  async markSlipsLeft(@Args('ids', { type: () => [ID] }) ids: string[], @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.markSlipsLeft(ids, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Several slips delivered with one set of signatures: all, or none.' })
  async confirmDeliveries(
    @Args('ids', { type: () => [ID] }) ids: string[], @Args('proof') proof: ConfirmDeliveryInput, @Context() ctx: GraphqlRequestContext,
    @Args('money', { type: () => [DoorMoneyInput], nullable: true, description: 'Money collected, by slip.' }) money?: DoorMoneyInput[],
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.dispatch.confirmDeliveries(ids, proof, user.id, slipMoney(money, user));
  }

  @Mutation(() => GraphQLJSON, { description: 'Not all delivered: what came back, item by item. The rest closes as delivered.' })
  async confirmPartDelivery(
    @Args('id', { type: () => ID }) id: string,
    @Args('lines', { type: () => [PartDeliveryLineInput] }) lines: PartDeliveryLineInput[],
    @Args('reason') reason: string,
    @Args('proof') proof: ConfirmDeliveryInput,
    @Context() ctx: GraphqlRequestContext,
    @Args('money', { type: () => DoorMoneyInput, nullable: true, description: 'Money collected with this slip.' }) money?: DoorMoneyInput,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    // A money argument that was not sent arrives here as an empty one.
    return inventoryCostView(await this.dispatch.confirmPartDelivery(id, lines, reason, proof, user.id, slipMoney(money?.forId ? [money] : [], user)), user);
  }

  @Mutation(() => GraphQLJSON, { description: 'Hold another batch of the same item for an order.' })
  async swapHeldBatch(@Args('input') input: SwapHeldBatchInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return this.loads.swapHeldBatch(input, user);
  }

  /** The first board (ready / out / delivered), for pages still open from before. */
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
    return this.loads.makeDispatchSlip(input, user);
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
    return inventoryCostView(await this.loads.changeSlipTransport(id, input, user), user);
  }

  @Mutation(() => GraphQLJSON)
  async cancelChallan(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('releasePick', { type: () => Boolean, nullable: true, description: 'Close its pick list too, so the goods are simply ready to send again.' }) releasePick?: boolean,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return inventoryCostView(await this.dispatch.cancelChallan(id, reason, user.id, { releasePick: releasePick === true }), user);
  }

  @Mutation(() => GraphQLJSON)
  async reportFailedDelivery(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'dispatch.manage');
    return inventoryCostView(await this.dispatch.reportFailedDelivery(id, reason, user.id), user);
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
    return inventoryCostView(await this.dispatch.confirmDelivery(id, input as any, user.id), user);
  }
}
