import { isDispatchUser } from '../auth/dispatch-view';
import { ArgsType, Args, Context, Field, ID, InputType, Mutation, Query, Resolver } from '@nestjs/graphql';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ValidateNested } from 'class-validator';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requireAnyPermission, requirePermission } from '../auth/session-context';
import { MoneyAmount, OptionalPhone, TextLimit } from '../common/input-rules';
import { withSerializableRetry } from '../common/serializable-retry';
import { canViewCommercialCost, inventoryCostView } from '../common/cost-visibility';
import { PrismaService } from '../prisma/prisma.service';
import { FreightPaymentsService } from './freight-payments.service';
import { correctReceiptFreightTx } from './receipt-freight';
import { GoodsReceiptFreightInput } from './receipt-freight.input';
import { TransportMastersService } from './transport-masters.service';
import { TripsService } from './trips.service';

@InputType()
class TransporterInput {
  @Field(() => ID, { nullable: true }) id?: string;
  @TextLimit(80) @Field() name!: string;
  @OptionalPhone() @Field(() => String, { nullable: true }) phone?: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) contactPerson?: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) city?: string;
  @TextLimit(20) @Field(() => String, { nullable: true }) gstNo?: string;
  @TextLimit(500) @Field(() => String, { nullable: true }) notes?: string;
  @Field(() => Boolean, { nullable: true }) active?: boolean;
}

@InputType()
class VehicleInput {
  @Field(() => ID, { nullable: true }) id?: string;
  @TextLimit(20) @Field() number!: string;
  @Field(() => Boolean, { description: 'Our own vehicle. Otherwise say whose it is.' }) own!: boolean;
  @Field(() => ID, { nullable: true }) transporterId?: string;
  @TextLimit(40) @Field(() => String, { nullable: true }) vehicleType?: string;
  @Field(() => Number, { nullable: true, description: 'How many kg it may carry.' }) capacityKg?: number;
  @TextLimit(80) @Field(() => String, { nullable: true }) driverName?: string;
  @OptionalPhone() @Field(() => String, { nullable: true }) driverPhone?: string;
  @TextLimit(10) @Field(() => String, { nullable: true, description: 'YYYY-MM-DD, like the other three dates.' }) insuranceTill?: string;
  @TextLimit(10) @Field(() => String, { nullable: true }) fitnessTill?: string;
  @TextLimit(10) @Field(() => String, { nullable: true }) permitTill?: string;
  @TextLimit(10) @Field(() => String, { nullable: true }) pollutionTill?: string;
  @TextLimit(500) @Field(() => String, { nullable: true }) notes?: string;
  @Field(() => Boolean, { nullable: true }) active?: boolean;
}

@InputType()
class FreightRateInput {
  @Field(() => ID, { nullable: true }) id?: string;
  @Field(() => ID, { nullable: true, description: "Empty: any transporter. 'own': our vehicles." }) transporterId?: string;
  @TextLimit(80) @Field(() => String, { nullable: true }) area?: string;
  @TextLimit(40) @Field(() => String, { nullable: true }) vehicleType?: string;
  @TextLimit(10) @Field({ description: 'trip, kg, box or stop' }) basis!: string;
  @MoneyAmount() @Field(() => Number) amount!: number;
  @MoneyAmount() @Field(() => Number, { nullable: true }) minimum?: number;
  @Field(() => Boolean, { nullable: true }) active?: boolean;
}

@InputType()
class TripCostsInput {
  @TextLimit(20) @Field(() => String, { nullable: true, description: 'we_pay, charged or customer_pays' }) freightTerms?: string;
  @MoneyAmount() @Field(() => Number, { nullable: true }) freightCost?: number;
  @MoneyAmount() @Field(() => Number, { nullable: true }) loadingCost?: number;
  @MoneyAmount() @Field(() => Number, { nullable: true }) otherCost?: number;
  @TextLimit(500) @Field(() => String, { nullable: true }) otherCostReason?: string;
  @TextLimit(500) @Field(() => String, { nullable: true, description: 'Why the freight is not the saved rate.' }) freightReason?: string;
}

@InputType()
class SlipPapersInput {
  @Field(() => ID) slipId!: string;
  @TextLimit(40) @Field(() => String, { nullable: true }) lrNumber?: string;
  @TextLimit(20) @Field(() => String, { nullable: true }) ewayBillNumber?: string;
  @TextLimit(10) @Field(() => String, { nullable: true }) ewayBillDate?: string;
  @TextLimit(10) @Field(() => String, { nullable: true }) ewayValidTill?: string;
}

@InputType()
class FreightPaymentLineInput {
  @TextLimit(10) @Field({ description: 'load or receipt' }) forType!: string;
  @Field(() => ID) forId!: string;
  @MoneyAmount() @Field(() => Number) amount!: number;
}

@InputType()
class PayFreightInput {
  @TextLimit(120) @Field() idempotencyKey!: string;
  @ValidateNested({ each: true }) @Type(() => FreightPaymentLineInput) @ArrayMaxSize(200) @Field(() => [FreightPaymentLineInput]) lines!: FreightPaymentLineInput[];
  @TextLimit(10) @Field({ description: 'YYYY-MM-DD' }) paidOn!: string;
  @TextLimit(20) @Field() paymentMode!: string;
  @TextLimit(120) @Field(() => String, { nullable: true }) reference?: string;
  @TextLimit(60) @Field(() => String, { nullable: true, description: "The transporter's bill number." }) billNumber?: string;
  @TextLimit(500) @Field(() => String, { nullable: true }) notes?: string;
}

@ArgsType()
class TransportTripsArgs {
  @Field(() => String, { nullable: true, description: 'action, loading, road, back or all' }) view?: string;
  @Field(() => String, { nullable: true, description: 'One kind of problem of the action view.' }) flag?: string;
  @TextLimit(200) @Field(() => String, { nullable: true }) search?: string;
  @Field(() => String, { nullable: true }) transporterId?: string;
  @Field(() => String, { nullable: true }) vehicleId?: string;
  @TextLimit(10) @Field(() => String, { nullable: true }) from?: string;
  @TextLimit(10) @Field(() => String, { nullable: true }) to?: string;
  @Field(() => Number, { nullable: true }) page?: number;
  @Field(() => Number, { nullable: true }) pageSize?: number;
}

/**
 * Transport: trips, transporters, vehicles, rates and what is owed for freight. "Transport" looks after
 * trips and masters and sees what they cost; "Freight payments" is needed to mark freight as paid.
 */
@Resolver()
export class TransportResolver {
  constructor(private masters: TransportMastersService, private trips: TripsService, private freight: FreightPaymentsService, private prisma: PrismaService) {}

  @Query(() => GraphQLJSON, { description: 'Vehicles and transporters to choose from on a load.' })
  async transportChoices(@Context() ctx: GraphqlRequestContext) {
    await requireAnyPermission(this.prisma, ctx, ['dispatch.manage', 'transport.manage', 'goods_receipts.manage']);
    return this.masters.choices();
  }

  @Query(() => GraphQLJSON, { description: 'Trips, first the ones that need someone.' })
  async transportTrips(@Args() args: TransportTripsArgs, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'transport.manage');
    return this.trips.list(args, !isDispatchUser(user));
  }

  @Query(() => GraphQLJSON)
  async transportTrip(@Args('id', { type: () => ID, description: 'The trip, by id or load number.' }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'transport.manage');
    return this.trips.trip(id, !isDispatchUser(user));
  }

  @Query(() => GraphQLJSON, { description: "The driver's page: stops and goods, no prices and no freight." })
  async tripSheet(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    await requireAnyPermission(this.prisma, ctx, ['dispatch.manage', 'transport.manage']);
    return this.trips.sheet(id);
  }

  @Query(() => GraphQLJSON, { description: 'Transporters and vehicles with their trips and papers.' })
  async transportFleet(@Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'transport.manage');
    return this.masters.fleet();
  }

  @Query(() => GraphQLJSON)
  async freightRates(@Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'transport.manage');
    return this.masters.rates();
  }

  @Query(() => GraphQLJSON, { description: 'Freight still to pay, by transporter.' })
  async freightDues(@Context() ctx: GraphqlRequestContext, @Args('search', { type: () => String, nullable: true }) search?: string, @Args('payee', { type: () => String, nullable: true, description: 'Every row of one group.' }) payee?: string) {
    await requireAnyPermission(this.prisma, ctx, ['transport.manage', 'transport.pay']);
    return this.freight.dues({ search, payee });
  }

  @Query(() => GraphQLJSON)
  async freightPayments(
    @Context() ctx: GraphqlRequestContext, @Args('search', { type: () => String, nullable: true }) search?: string, @Args('transporterId', { type: () => String, nullable: true }) transporterId?: string,
    @Args('page', { type: () => Number, nullable: true }) page?: number, @Args('pageSize', { type: () => Number, nullable: true }) pageSize?: number,
  ) {
    await requireAnyPermission(this.prisma, ctx, ['transport.manage', 'transport.pay']);
    return this.freight.payments({ search, transporterId, page, pageSize });
  }

  @Mutation(() => GraphQLJSON)
  async saveTransporter(@Args('input') input: TransporterInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'transport.manage');
    return this.masters.saveTransporter(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async saveVehicle(@Args('input') input: VehicleInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'transport.manage');
    return this.masters.saveVehicle(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async saveFreightRate(@Args('input') input: FreightRateInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'transport.manage');
    return this.masters.saveFreightRate(input, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Kg of one selling unit of an item. Empty goes back to the estimate.' })
  async setItemWeight(@Args('productId', { type: () => ID }) productId: string, @Context() ctx: GraphqlRequestContext, @Args('weightKg', { type: () => Number, nullable: true }) weightKg?: number) {
    const user = await requireAnyPermission(this.prisma, ctx, ['transport.manage', 'products.manage']);
    return this.masters.setItemWeight(productId, weightKg ?? null, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'The stops of a trip in another order, before it leaves.' })
  async setTripStops(@Args('id', { type: () => ID }) id: string, @Args('customerIds', { type: () => [ID] }) customerIds: string[], @Context() ctx: GraphqlRequestContext) {
    const user = await requireAnyPermission(this.prisma, ctx, ['transport.manage', 'dispatch.manage']);
    return this.trips.setStops(id, customerIds, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'LR and e-way bill of some slips.' })
  async saveSlipPapers(@Args('rows', { type: () => [SlipPapersInput] }) rows: SlipPapersInput[], @Context() ctx: GraphqlRequestContext) {
    const user = await requireAnyPermission(this.prisma, ctx, ['transport.manage', 'dispatch.manage']);
    return this.trips.savePapers(rows, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Who pays the freight of a trip, and what it costs.' })
  async saveTripCosts(@Args('id', { type: () => ID }) id: string, @Args('input') input: TripCostsInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'transport.manage');
    return this.trips.saveCosts(id, input, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'The vehicle came back and every slip is closed.' })
  async markTripBack(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireAnyPermission(this.prisma, ctx, ['transport.manage', 'dispatch.manage']);
    return this.trips.markBack(id, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async payFreight(@Args('input') input: PayFreightInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'transport.pay');
    return this.freight.pay(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async cancelFreightPayment(@Args('id', { type: () => ID }) id: string, @Args('reason') reason: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'transport.pay');
    return this.freight.cancel(id, reason, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Freight on a goods receipt that is already posted.' })
  async correctReceiptFreight(@Args('id', { type: () => ID }) id: string, @Args('freight') freight: GoodsReceiptFreightInput, @Args('reason') reason: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'goods_receipts.manage');
    return inventoryCostView(await withSerializableRetry(() => this.prisma.$transaction((tx) => correctReceiptFreightTx(tx, id, freight, reason, user.id, canViewCommercialCost(user)), { isolationLevel: 'Serializable', timeout: 20000 }), 3, 'Someone else changed this receipt at the same moment. Refresh and try again.'), user);
  }
}
