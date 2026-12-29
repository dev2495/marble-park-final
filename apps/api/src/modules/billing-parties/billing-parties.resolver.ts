import { Args, Context, Field, ID, InputType, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requirePermission, requireRoles } from '../auth/session-context';
import { assertMayEditCustomer, customersThisPersonMayEdit } from '../customers/customer-access';
import { PrismaService } from '../prisma/prisma.service';
import { BillingPartiesService } from './billing-parties.service';

// The people who look after customers and quotes may keep a customer's billing names.
const BILLING_NAME_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff'];

@InputType()
export class CustomerBillingProfileInput {
  @Field(() => ID, { nullable: true, description: 'Leave out to add a new billing name.' }) id?: string;
  @Field(() => ID) customerId!: string;
  @Field({ description: 'Legal name printed on quotes, orders and invoices.' }) name!: string;
  @Field({ nullable: true, description: 'GSTIN. When given, the state is read from its first two digits.' }) gstin?: string;
  @Field({ nullable: true }) address?: string;
  @Field({ nullable: true }) city?: string;
  @Field({ nullable: true, description: 'Asked for only when there is no GSTIN.' }) state?: string;
  @Field({ nullable: true }) isDefault?: boolean;
}

@Resolver()
export class BillingPartiesResolver {
  constructor(private readonly billing: BillingPartiesService, private readonly prisma: PrismaService) {}

  @Query(() => [GraphQLJSON], { description: 'Saved billing names of a customer (own name, companies). Archived ones only when asked.' })
  async customerBillingProfiles(
    @Args('customerId', { type: () => ID }) customerId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('includeArchived', { type: () => Boolean, nullable: true }) includeArchived?: boolean,
  ) {
    const user = await requireRoles(this.prisma, ctx, [...BILLING_NAME_ROLES, 'dispatch_ops']);
    const [rows, editable] = await Promise.all([this.billing.profiles(customerId, Boolean(includeArchived)), customersThisPersonMayEdit(this.prisma, user, [customerId])]);
    return rows.map((row) => ({ ...row, canEdit: editable.has(customerId) }));
  }

  @Mutation(() => GraphQLJSON)
  async saveCustomerBillingProfile(@Args('input') input: CustomerBillingProfileInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, BILLING_NAME_ROLES);
    // Anyone quoting may add a name. Changing one, or making it the default, is for the customer's owner and managers.
    if (input.id || input.isDefault) await assertMayEditCustomer(this.prisma, user, String(input.customerId || '').trim());
    return this.billing.saveProfile(input, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async archiveCustomerBillingProfile(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, BILLING_NAME_ROLES);
    const profile = await this.prisma.customerBillingProfile.findUnique({ where: { id }, select: { customerId: true } });
    if (profile) await assertMayEditCustomer(this.prisma, user, profile.customerId);
    return this.billing.archiveProfile(id, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Change who an order is made out to, before its first invoice. billTo: JSON, or null for the customer.' })
  async setSalesOrderBillTo(
    @Args('salesOrderId', { type: () => ID }) salesOrderId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('billTo', { type: () => String, nullable: true }) billTo?: string,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'orders.amend');
    return this.billing.setSalesOrderBillTo(salesOrderId, billTo ?? null, user.id);
  }
}
