import { assertMayEditCustomer, customersThisPersonMayEdit } from './customer-access';
import { Resolver, Query, Mutation, Args, ID, InputType, Int, Field, ObjectType, Context } from '@nestjs/graphql';
import { CustomersService } from './customers.service';
import { CustomerPageService } from './customer-page.service';
import { GraphqlRequestContext, requireRoles, requireSession } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { GraphQLJSON } from 'graphql-scalars';
import { OptionalEmail, OptionalPhone, TextLimit } from '../common/input-rules';

@ObjectType()
export class CustomerOutput {
  @Field()
  id!: string;

  @Field(() => Boolean, { nullable: true, description: 'In the customer list: may the person asking correct these details.' })
  canEdit?: boolean;

  @Field(() => GraphQLJSON, { nullable: true, description: 'Labels such as walk-in or follow-up.' })
  tags?: any;

  @Field({ nullable: true })
  name?: string;

  @Field({ nullable: true })
  mobile?: string;

  @Field({ nullable: true })
  email?: string;

  @Field({ nullable: true })
  architectName?: string;

  @Field({ nullable: true })
  siteAddress?: string;

  @Field({ nullable: true })
  city?: string;

  @Field({ nullable: true })
  companyName?: string;

  @Field({ nullable: true })
  phone?: string;

  @Field({ nullable: true })
  state?: string;

  @Field({ nullable: true })
  architect?: string;

  @Field({ nullable: true })
  designer?: string;

  @Field({ nullable: true })
  gstNo?: string;

  @Field({ nullable: true })
  notes?: string;
}

@InputType()
export class CreateCustomerInput {
  @Field(() => String, { nullable: true })
  @TextLimit(160)
  name?: string;

  @Field(() => String, { nullable: true })
  companyName?: string;

  @Field(() => String, { nullable: true })
  @OptionalEmail()
  email?: string;

  @Field(() => String, { nullable: true })
  @OptionalPhone()
  phone?: string;

  @Field(() => String, { nullable: true })
  gstNo?: string;

  @Field(() => String, { nullable: true })
  @TextLimit(500)
  address?: string;

  @Field(() => String, { nullable: true })
  city?: string;

  @Field(() => String, { nullable: true })
  state?: string;

  @Field(() => String, { nullable: true })
  architect?: string;

  @Field(() => String, { nullable: true })
  designer?: string;

  @Field(() => String, { nullable: true })
  @TextLimit(2000)
  notes?: string;

  @Field(() => String, { nullable: true })
  tags?: string;

  @Field(() => Boolean, { nullable: true, description: 'Bypass duplicate-customer guard. Owners/admins only.' })
  forceCreate?: boolean;

  @Field(() => String, { nullable: true, description: 'Why a phone, GST or email that already belongs to a customer is reused (owner/admin override).' })
  overrideReason?: string;
}

@InputType()
export class UpdateCustomerInput {
  @Field(() => String, { nullable: true })
  @TextLimit(160)
  name?: string;

  @Field(() => String, { nullable: true })
  companyName?: string;

  @Field(() => String, { nullable: true })
  @OptionalEmail()
  email?: string;

  @Field(() => String, { nullable: true })
  @OptionalPhone()
  phone?: string;

  @Field(() => String, { nullable: true })
  gstNo?: string;

  @Field(() => String, { nullable: true })
  address?: string;

  @Field(() => String, { nullable: true })
  city?: string;

  @Field(() => String, { nullable: true })
  state?: string;

  @Field(() => String, { nullable: true })
  architect?: string;

  @Field(() => String, { nullable: true })
  designer?: string;

  @Field(() => String, { nullable: true })
  @TextLimit(2000)
  notes?: string;

  @Field(() => String, { nullable: true })
  tags?: string;
}

@Resolver()
export class CustomersResolver {
  constructor(
    private customers: CustomersService,
    private pages: CustomerPageService,
    private prisma: PrismaService,
  ) {}

  @Query(() => [CustomerOutput], { name: 'customers' })
  async getCustomers(
    @Args('search', { type: () => String, nullable: true }) search: string | undefined,
    @Context() ctx: GraphqlRequestContext,
    @Args('take', { type: () => Number, nullable: true }) take?: number,
    @Args('skip', { type: () => Number, nullable: true }) skip?: number,
  ) {
    const user = await requireSession(this.prisma, ctx);
    const rows = await this.customers.findAll({ search, take, skip });
    const editable = await customersThisPersonMayEdit(this.prisma, user, rows.map((row) => row.id));
    return rows.map((row) => ({ ...row, canEdit: editable.has(row.id) }));
  }

  @Query(() => CustomerOutput)
  async customer(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.customers.findById(id);
  }

  /** The customer page: details, money still to pay, open orders, quotes, returns. Sales see it for their own customers, with their own work only. */
  @Query(() => GraphQLJSON)
  async customerPage(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    return this.pages.page(id, await requireSession(this.prisma, ctx));
  }

  /** What happened with a customer, newest first: { rows, next }. Send `next` back as `before` for the page after. */
  @Query(() => GraphQLJSON)
  async customerTimeline(
    @Args('id', { type: () => ID }) id: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('kinds', { type: () => [String], nullable: true, description: 'quotes, orders, goods, returns, payments, reminders, notes. Left out: all.' }) kinds?: string[],
    @Args('before', { type: () => String, nullable: true }) before?: string,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ) {
    return this.pages.timeline(id, { kinds, before, take }, await requireSession(this.prisma, ctx));
  }

  @Mutation(() => CustomerOutput)
  async createCustomer(@Args('input') input: CreateCustomerInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff']);
    // Only owners/admins may force-create past the duplicate guard.
    const sanitized = { ...input };
    if (sanitized.forceCreate && !user.effectivePermissions.includes('customers.force_create')) {
      sanitized.forceCreate = false;
    }
    return this.customers.create(sanitized as any, user.id);
  }

  @Query(() => [GraphQLJSON], { name: 'customerDuplicateCandidates', description: 'Probe for existing customers that look like duplicates of the provided fields.' })
  async customerDuplicateCandidates(
    @Context() ctx: GraphqlRequestContext,
    @Args('gstNo', { nullable: true }) gstNo?: string,
    @Args('email', { nullable: true }) email?: string,
    @Args('phone', { nullable: true }) phone?: string,
    @Args('name', { nullable: true }) name?: string,
    @Args('city', { nullable: true }) city?: string,
    @Args('excludeId', { nullable: true }) excludeId?: string,
  ) {
    await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff']);
    return this.customers.findDuplicateCandidates({ gstNo, email, phone, name, city, excludeId });
  }

  @Mutation(() => CustomerOutput)
  async updateCustomer(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: UpdateCustomerInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const actor = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff']);
    await assertMayEditCustomer(this.prisma, actor, id);
    return this.customers.update(id, input as any, actor.id);
  }

  @Mutation(() => CustomerOutput)
  async deleteCustomer(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const actor = await requireRoles(this.prisma, ctx, ['admin', 'owner']);
    return this.customers.delete(id, actor.id);
  }
}
