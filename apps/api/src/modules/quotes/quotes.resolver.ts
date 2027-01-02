import { ForbiddenException } from '@nestjs/common';
import { Resolver, Query, Mutation, Args, ID, InputType, Field, ObjectType, Context, ResolveField, Parent } from '@nestjs/graphql';
import { QuotesService } from './quotes.service';
import { linesWithPhotosOfToday } from '../common/line-photos';
import { limitPublicViews } from '../products/public-catalogue.resolver';
import { PrismaService } from '../prisma/prisma.service';
import { GraphqlRequestContext, isPrivileged, requirePermission, requireRoles, requireRolesOrExplicitPermission, requireRolesOrPermission, requireSession, rightIsOff, type SessionUser } from '../auth/session-context';
import { GraphQLJSON } from 'graphql-scalars';
import { loadOrNull } from '../common/dataloaders';

const QUOTE_ROLES = ['admin', 'owner', 'sales_manager', 'sales', 'office_staff'];
/** Same rule as approveQuote: owner and admin decide, or someone given "Price approvals" by hand. */
function mayApprove(user: SessionUser) {
  const choice = user.permissionOverrides?.['approvals.manage'];
  return choice === true || (choice !== false && ['admin', 'owner'].includes(user.role));
}

function canManageQuotes(user: SessionUser) {
  return ((isPrivileged(user) || user.role === 'office_staff') && !rightIsOff(user, 'quotes.manage')) || user.effectivePermissions.includes('quotes.manage');
}

@ObjectType()
export class QuoteOutput {
  @Field()
  id!: string;

  @Field({ nullable: true })
  quoteNumber?: string;

  @Field({ nullable: true })
  title?: string;

  @Field({ nullable: true })
  status?: string;

  @Field({ nullable: true })
  approvalStatus?: string;

  @Field(() => Number, { nullable: true })
  discountPercent?: number;

  @Field(() => Number, { nullable: true })
  commercialTotal?: number;

  @Field(() => GraphQLJSON, { nullable: true, description: 'Freight, loading and unloading the customer pays: [{ kind, label, amount }]. Already inside commercialTotal.' })
  charges?: any;
  @Field(() => Number, { nullable: true })
  chargesTotal?: number;

  @Field({ nullable: true }) quoteDiscountMode?: string;
  @Field(() => Number, { nullable: true }) quoteDiscountValue?: number;
  @Field({ nullable: true }) pricingVersion?: string;
  @Field({ nullable: true }) pricingStatus?: string;

  @Field({ nullable: true })
  displayMode?: string;

  @Field({ nullable: true })
  quoteType?: string;

  @Field({ nullable: true })
  projectName?: string;

  @Field(() => Date, { nullable: true })
  createdAt?: Date;

  @Field(() => Date, { nullable: true })
  validUntil?: Date;

  @Field(() => Date, { nullable: true })
  sentAt?: Date;

  @Field(() => Date, { nullable: true })
  updatedAt?: Date;

  @Field(() => Date, { nullable: true })
  confirmedAt?: Date;

  @Field({ nullable: true })
  notes?: string;

  @Field({ nullable: true })
  coverImage?: string;

  // Foreign keys are exposed so resolveField below can hydrate the related
  // objects via DataLoader. Plain row payloads from QuotesService include them.
  @Field({ nullable: true })
  customerId?: string;

  @Field({ nullable: true })
  ownerId?: string;

  @Field({ nullable: true })
  leadId?: string;

  @Field({ nullable: true })
  architectId?: string;

  @Field({ nullable: true })
  architectName?: string;

  @Field({ nullable: true })
  intentId?: string;

  @Field({ nullable: true })
  supersedesQuoteId?: string;

  @Field({ nullable: true })
  supersededByQuoteId?: string;

  @Field(() => Number, { nullable: true })
  versionNumber?: number;

  @Field(() => GraphQLJSON, { nullable: true })
  lines?: any;

  @Field(() => GraphQLJSON, { nullable: true })
  quoteMeta?: any;

  @Field(() => GraphQLJSON, { nullable: true, description: 'Who the quote is made out to when not the customer: { profileId, name, gstin, address, city, state, stateCode }. Null = the customer.' })
  billTo?: any;

  @Field(() => GraphQLJSON, { nullable: true })
  customer?: any;

  @Field(() => GraphQLJSON, { nullable: true })
  owner?: any;

  @Field(() => GraphQLJSON, { nullable: true })
  lead?: any;

  @Field(() => GraphQLJSON, { nullable: true })
  architect?: any;

  @Field(() => GraphQLJSON, { nullable: true })
  approval?: any;

  @Field(() => GraphQLJSON, { nullable: true, description: 'Change log of earlier revisions of this same quote (no separate documents).' })
  versions?: any;
}

@InputType()
export class CreateQuoteInput {
  @Field(() => String, { nullable: true, description: 'Commercial family: tile or cp_sanitary.' })
  quoteType?: string;

  @Field(() => String, { nullable: true })
  leadId?: string;

  @Field(() => String, { nullable: true })
  customerId?: string;

  @Field(() => String, { nullable: true })
  ownerId?: string;

  @Field(() => String, { nullable: true })
  title?: string;

  @Field(() => String, { nullable: true })
  projectName?: string;

  @Field(() => Date, { nullable: true })
  validUntil?: Date;

  @Field(() => String, { nullable: true })
  notes?: string;

  @Field(() => String, { nullable: true })
  lines?: string;

  @Field(() => String, { nullable: true })
  displayMode?: string;

  @Field(() => String, { nullable: true })
  quoteMeta?: string;

  @Field(() => Number, { nullable: true })
  discountPercent?: number;

  @Field(() => String, { nullable: true })
  intentId?: string;

  @Field(() => String, { nullable: true })
  supersedesQuoteId?: string;

  @Field(() => String, { nullable: true })
  architectId?: string;

  @Field(() => String, { nullable: true, description: 'JSON [{ kind: freight | loading | unloading | other, label, amount }], GST already in. Left out on a revision: copied from the quote it revises.' })
  charges?: string;

  @Field(() => Boolean, { nullable: true, description: 'Save an incomplete commercial draft without enabling send, PDF, share, approval, or conversion.' })
  saveAsDraft?: boolean;

  @Field(() => String, { nullable: true, description: 'Who the quote is made out to, as JSON { profileId?, name, gstin?, address?, city?, state? }. Null or empty = the customer.' })
  billTo?: string;
}

@InputType()
export class UpdateQuoteInput {
  @Field(() => String, { nullable: true, description: 'Commercial family: tile or cp_sanitary.' })
  quoteType?: string;

  @Field(() => String, { nullable: true })
  title?: string;

  @Field(() => String, { nullable: true })
  projectName?: string;

  @Field(() => Date, { nullable: true })
  validUntil?: Date;

  @Field(() => String, { nullable: true })
  notes?: string;

  @Field(() => String, { nullable: true })
  lines?: string;

  @Field(() => Number, { nullable: true })
  discountPercent?: number;

  @Field(() => String, { nullable: true })
  displayMode?: string;

  @Field(() => String, { nullable: true })
  quoteMeta?: string;

  @Field(() => String, { nullable: true, description: 'Hero image shown on the PDF cover page (URL or /uploaded path)' })
  coverImage?: string;

  @Field(() => String, { nullable: true })
  architectId?: string;

  @Field(() => String, { nullable: true, description: 'JSON [{ kind: freight | loading | unloading | other, label, amount }], GST already in. Left out: unchanged.' })
  charges?: string;

  @Field(() => Boolean, { nullable: true, description: 'Keep incomplete pricing as a draft. Commercial actions still require valid MRP.' })
  saveAsDraft?: boolean;

  @Field(() => Date, { nullable: true, description: 'updatedAt of the quote as the screen loaded it. A save after someone else saved is refused.' })
  expectedUpdatedAt?: Date;

  @Field(() => String, { nullable: true, description: 'Who the quote is made out to, as JSON { profileId?, name, gstin?, address?, city?, state? }. Null or empty = the customer.' })
  billTo?: string;
}

@InputType()
export class UpdateQuotePresentationInput {
  @Field(() => String, { nullable: true })
  displayMode?: string;

  @Field(() => String, { nullable: true })
  quoteMeta?: string;

  @Field(() => String, { nullable: true, description: 'Hero image shown on the PDF cover page (URL or /uploaded path)' })
  coverImage?: string;

  @Field(() => String, { nullable: true, description: 'JSON array of non-commercial line presentation fields' })
  linePresentation?: string;
}

/** Stock taken from other orders at order time needs the right to move held stock. */
function hasTakeFrom(value: unknown) {
  const text = String(value ?? '').trim();
  return Boolean(text) && text !== '[]' && text !== 'null';
}

@InputType()
export class CreateSalesOrderInput {
  @Field(() => Boolean, { nullable: true, description: 'Whether the architect of this order earns commission on it. Needed when it has an architect.' })
  commissionApplicable?: boolean;

  @Field(() => Number, { nullable: true, description: 'Commission % on the basic amount of the tiles. 5 when left out.' })
  commissionPercent?: number;

  @Field(() => String)
  quoteId!: string;

  @Field(() => String)
  paymentMode!: string;

  @Field(() => Number, { nullable: true })
  advanceAmount?: number;

  @Field(() => String, { nullable: true })
  notes?: string;

  @Field(() => String, { nullable: true, description: 'JSON array of selected quoteLineId/lineKey and quantity rows' })
  lines?: string;

  @Field(() => String, { nullable: true, description: 'Client retry key. Repeating it returns the original order.' })
  idempotencyKey?: string;

  @Field(() => Date, { nullable: true })
  promisedDate?: Date;

  @Field(() => String, { nullable: true })
  paymentTerms?: string;

  @Field(() => String, { nullable: true, description: 'How the advance was paid: cash (default), upi, neft, rtgs, card, cheque, bank_transfer, other.' })
  advancePaymentMode?: string;

  @Field(() => String, { nullable: true, description: 'Cheque number or UPI / UTR number of the advance. Needed for those modes.' })
  advanceReference?: string;

  @Field(() => String, { nullable: true, description: 'The day the advance came (yyyy-mm-dd), up to today. Cash is always today.' })
  advanceReceivedAt?: string;

  @Field(() => Number, { nullable: true, description: 'How much of the money the customer already left with the shop to count for this order. Refused if they no longer have that much.' })
  useAdvance?: number;

  @Field(() => String, { nullable: true, description: 'Bill-to of the order as JSON. Left out: copied from the quote. "null" or empty name: the customer.' })
  billTo?: string;

  @Field(() => Boolean, { nullable: true, description: 'Deliver complete only: part challans are refused unless an owner overrides.' })
  deliverComplete?: boolean;

  @Field(() => String, { nullable: true, description: 'JSON [{ fromSalesOrderLineId, productId, quantity }]: held stock moved from other orders to this one in the same transaction. Permission reservations.move.' })
  takeFrom?: string;

  @Field(() => String, { nullable: true, description: 'Required with takeFrom. Shown to the other order\'s salesperson.' })
  takeFromReason?: string;
}

@InputType()
export class CreateDirectSalesOrderInput {
  @Field(() => Boolean, { nullable: true, description: 'Whether the architect of this order earns commission on it. Needed when it has an architect.' })
  commissionApplicable?: boolean;

  @Field(() => Number, { nullable: true, description: 'Commission % on the basic amount of the tiles. 5 when left out.' })
  commissionPercent?: number;

  @Field({ nullable: true, description: 'The architect who brought this order.' }) architectId?: string;
  @Field(() => ID) customerId!: string;
  @Field(() => ID) ownerId!: string;
  @Field() paymentMode!: string;
  @Field(() => Number, { nullable: true }) advanceAmount?: number;
  @Field({ nullable: true }) paymentTerms?: string;
  @Field(() => Date, { nullable: true }) promisedDate?: Date;
  @Field({ nullable: true }) notes?: string;
  @Field({ description: 'JSON array of fully priced order lines' }) lines!: string;
  @Field({ nullable: true }) idempotencyKey?: string;
  @Field({ nullable: true, description: 'gst (default) or non_gst, as on a quote' }) taxMode?: string;
  @Field({ nullable: true, description: 'How the advance was paid: cash (default), upi, neft, rtgs, card, cheque, bank_transfer, other.' }) advancePaymentMode?: string;
  @Field({ nullable: true, description: 'Cheque number or UPI / UTR number of the advance. Needed for those modes.' }) advanceReference?: string;
  @Field({ nullable: true, description: 'The day the advance came (yyyy-mm-dd), up to today. Cash is always today.' }) advanceReceivedAt?: string;
  @Field(() => Number, { nullable: true, description: 'How much of the money the customer already left with the shop to count for this order. Refused if they no longer have that much.' }) useAdvance?: number;
  @Field({ nullable: true, description: 'JSON [{ kind: freight | loading | unloading | other, label, amount }], GST already in. Added to the order total.' }) charges?: string;
  @Field({ nullable: true, description: 'Who the order is made out to, as JSON. Null = the customer.' }) billTo?: string;
  @Field(() => Boolean, { nullable: true, description: 'Deliver complete only: part challans are refused unless an owner overrides.' }) deliverComplete?: boolean;
  @Field(() => String, { nullable: true, description: 'JSON [{ fromSalesOrderLineId, productId, quantity }]: held stock moved from other orders to this one in the same transaction. Permission reservations.move.' }) takeFrom?: string;
  @Field(() => String, { nullable: true, description: 'Required with takeFrom. Shown to the other order\'s salesperson.' }) takeFromReason?: string;
}

@Resolver(() => QuoteOutput)
export class QuotesResolver {
  constructor(
    private quotes: QuotesService,
    private prisma: PrismaService,
  ) {}

  @Query(() => [GraphQLJSON])
  async salesAssignees(@Context() ctx: GraphqlRequestContext) {
    await requireRolesOrPermission(this.prisma, ctx, QUOTE_ROLES, ['quotes.manage']);
    return this.prisma.user.findMany({
      where: { active: true, role: { in: ['sales', 'sales_manager', 'owner', 'admin'] } as any },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, email: true, role: true },
    });
  }

  // ----- DataLoader-backed field resolvers -----
  // For a list of N quotes, GraphQL would otherwise issue N findUnique() per
  // relation field. The loader collapses them into one batched findMany() per
  // relation per request.

  @ResolveField('customer', () => GraphQLJSON, { nullable: true })
  async resolveCustomer(@Parent() quote: any, @Context() ctx: GraphqlRequestContext) {
    // If the row already carries a populated `customer` (e.g. mutation responses
    // that did `include: quoteInclude`), just pass it through.
    if (quote?.customer) return quote.customer;
    if (!ctx.loaders) return null;
    return loadOrNull(ctx.loaders.customerById, quote?.customerId);
  }

  @ResolveField('owner', () => GraphQLJSON, { nullable: true })
  async resolveOwner(@Parent() quote: any, @Context() ctx: GraphqlRequestContext) {
    if (quote?.owner) return quote.owner;
    if (!ctx.loaders) return null;
    return loadOrNull(ctx.loaders.userById, quote?.ownerId);
  }

  @ResolveField('lead', () => GraphQLJSON, { nullable: true })
  async resolveLead(@Parent() quote: any, @Context() ctx: GraphqlRequestContext) {
    if (quote?.lead) return quote.lead;
    if (!ctx.loaders) return null;
    return loadOrNull(ctx.loaders.leadById, quote?.leadId);
  }

  @ResolveField('architect', () => GraphQLJSON, { nullable: true })
  async resolveArchitect(@Parent() quote: any, @Context() ctx: GraphqlRequestContext) {
    if (quote?.architect) return quote.architect;
    if (!ctx.loaders) return null;
    return loadOrNull(ctx.loaders.architectById, quote?.architectId);
  }

  @Query(() => [QuoteOutput], { name: 'quotes' })
  getQuotes(
    @Context() ctx: GraphqlRequestContext,
    @Args('leadId', { nullable: true }) leadId?: string,
    @Args('customerId', { nullable: true }) customerId?: string,
    @Args('ownerId', { nullable: true }) ownerId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('quoteType', { nullable: true }) quoteType?: string,
    @Args('architectId', { nullable: true }) architectId?: string,
    @Args('take', { type: () => Number, nullable: true }) take?: number,
    @Args('skip', { type: () => Number, nullable: true }) skip?: number,
  ) {
    return requireSession(this.prisma, ctx).then((user) =>
      this.quotes.findAll({ leadId, customerId, ownerId: canManageQuotes(user) ? ownerId : user.id, status, quoteType, architectId, take, skip }),
    );
  }

  @Query(() => GraphQLJSON)
  async quotePage(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('customerSearch', { nullable: true }) customerSearch?: string,
    @Args('ownerSearch', { nullable: true }) ownerSearch?: string,
    @Args('ownerId', { nullable: true }) ownerId?: string,
    @Args('architectId', { nullable: true }) architectId?: string,
    @Args('status', { nullable: true }) status?: string,
    @Args('quoteType', { nullable: true }) quoteType?: string,
    @Args('dateFrom', { type: () => Date, nullable: true }) dateFrom?: Date,
    @Args('dateTo', { type: () => Date, nullable: true }) dateTo?: Date,
    @Args('sort', { nullable: true }) sort?: string,
    @Args('skip', { type: () => Number, nullable: true }) skip?: number,
    @Args('take', { type: () => Number, nullable: true }) take?: number,
  ) {
    // The quote register: closed when the right was switched off for this person.
    const user = await requireSession(this.prisma, ctx);
    const deciding = status === 'pending_approval' && mayApprove(user); // the Approvals page reads this list too
    if (rightIsOff(user, 'quotes.manage') && !deciding) throw new ForbiddenException('This action is restricted');
    return this.quotes.quotePage({
      search, customerSearch, ownerSearch, architectId, status, quoteType, dateFrom, dateTo, sort, skip, take,
      ownerId: canManageQuotes(user) || deciding ? ownerId : user.id,
    });
  }

  @Mutation(() => GraphQLJSON, { description: 'Hand a quote to another sales person. Office staff, sales managers, owners and admins.' })
  async reassignQuoteOwner(
    @Args('quoteId', { type: () => ID }) quoteId: string,
    @Args('ownerId', { type: () => ID }) ownerId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('reason', { nullable: true }) reason?: string,
  ) {
    const user = await requireRoles(this.prisma, ctx, QUOTE_ROLES, 'quotes.manage');
    if (!canManageQuotes(user)) throw new Error('Only office staff, sales managers, owners and admins can change the sales person.');
    return this.quotes.reassignOwner(quoteId, ownerId, reason || '', { id: user.id, name: (user as any).name });
  }

  @Query(() => [GraphQLJSON], { description: 'Open quotes for a customer, for the heads-up when starting a new one.' })
  async customerOpenQuotes(@Args('customerId', { type: () => ID }) customerId: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, QUOTE_ROLES, 'quotes.manage');
    return this.quotes.customerOpenQuotes(customerId, { id: user.id, canSeeAll: canManageQuotes(user) });
  }

  @Query(() => QuoteOutput)
  async quote(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireSession(this.prisma, ctx);
    const quote = await this.quotes.findById(id);
    if (!canManageQuotes(user) && quote.ownerId !== user.id && !(quote.approvalStatus === 'pending' && mayApprove(user))) throw new Error('This quote is restricted');
    // An open offer past its valid-until date shows as expired, so it is not sent or ordered by mistake.
    const current = await this.quotes.expireIfPastValidity(quote);
    return { ...current, lines: await linesWithPhotosOfToday(this.prisma, current.lines) };
  }

  @Mutation(() => Boolean)
  async recordCommercialPdfResult(
    @Args('entityType') entityType: string,
    @Args('id', { type: () => ID }) id: string,
    @Args('success') success: boolean,
    @Context() ctx: GraphqlRequestContext,
  ) {
    // Reuse the exact source-read scope; a guessed document ID is not authority.
    if (entityType === 'Quote') await this.quote(id, ctx);
    else if (entityType === 'SalesOrder') await this.salesOrder(id, ctx);
    else throw new Error('Unsupported commercial document');
    const user = await requireSession(this.prisma, ctx);
    await this.quotes.recordCommercialPdfResult(entityType, id, success, user.id);
    return true;
  }

  @Mutation(() => QuoteOutput)
  async createQuote(
    @Args('input') input: CreateQuoteInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const sessionUser = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quoteInput = { ...input };
    const canAssignOwner = canManageQuotes(sessionUser);
    quoteInput.ownerId = canAssignOwner && input.ownerId ? input.ownerId : sessionUser.id;
    return this.quotes.create(quoteInput as any, sessionUser.id);
  }

  @Mutation(() => QuoteOutput)
  async updateQuote(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: UpdateQuoteInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(id);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.update(id, input as any, user.id);
  }

  @Mutation(() => QuoteOutput)
  async updateQuotePresentation(
    @Args('id', { type: () => ID }) id: string,
    @Args('input') input: UpdateQuotePresentationInput,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(id);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.updatePresentation(id, input as any, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async createQuoteShare(
    @Args('quoteId', { type: () => ID }) quoteId: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('expiresInDays', { nullable: true }) expiresInDays?: number,
    @Args('allowDownload', { nullable: true }) allowDownload?: boolean,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(quoteId);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.createShare(quoteId, user.id, expiresInDays, allowDownload ?? true);
  }

  @Query(() => [GraphQLJSON])
  async quoteShares(@Args('quoteId', { type: () => ID }) quoteId: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(quoteId);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.quoteShares(quoteId);
  }

  @Mutation(() => GraphQLJSON)
  async revokeQuoteShare(
    @Args('quoteId', { type: () => ID }) quoteId: string,
    @Args('shareId', { type: () => ID }) shareId: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(quoteId);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.revokeShare(quoteId, shareId, user.id);
  }

  @Query(() => GraphQLJSON)
  async publicQuoteShareDocument(@Args('token') token: string, @Context() ctx: GraphqlRequestContext) {
    limitPublicViews(ctx);
    return this.quotes.publicQuoteShareDocument(token);
  }

  @Mutation(() => QuoteOutput)
  async updateQuoteStatus(
    @Args('id', { type: () => ID }) id: string,
    @Args('status') status: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('reason', { nullable: true }) reason?: string,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(id);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.updateStatus(id, status, user.id, reason);
  }

  @Mutation(() => QuoteOutput)
  async sendQuote(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(id);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.sendQuote(id, user.id);
  }

  @Mutation(() => QuoteOutput)
  async confirmQuote(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(id);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.confirmQuote(id, user.id);
  }

  @Mutation(() => QuoteOutput)
  async approveQuote(
    @Args('id', { type: () => ID }) id: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('note', { nullable: true }) note?: string,
  ) {
    const user = await requireRolesOrExplicitPermission(this.prisma, ctx, 'approvals.manage', ['admin', 'owner']);
    return this.quotes.approveQuote(id, user.id, note);
  }

  @Mutation(() => QuoteOutput, { description: 'Owner turns down a below-floor price. A note for the sales person is required. Same roles as approveQuote.' })
  async rejectQuote(
    @Args('id', { type: () => ID }) id: string,
    @Args('note') note: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requireRolesOrExplicitPermission(this.prisma, ctx, 'approvals.manage', ['admin', 'owner']);
    return this.quotes.rejectQuote(id, user.id, note);
  }

  @Mutation(() => QuoteOutput, { description: 'The customer did not go ahead. A reason is required. Same roles as the other quote actions.' })
  async markQuoteLost(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(id);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.markQuoteLost(id, reason, user.id);
  }

  @Mutation(() => GraphQLJSON, { description: 'Cancel one sales order (from a quote or direct). Same roles as cancelQuote. Returns what was released and any advance held.' })
  async cancelSalesOrder(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
    @Args('cancelPurchaseOrderIds', { type: () => [ID], nullable: true, description: 'Open POs to take this order\'s items off. Any other PO stays and its goods go to the customer\'s next order.' }) cancelPurchaseOrderIds?: string[],
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager'], 'orders.amend');
    // Cancelling a purchase order is for owners and admins, here as on the PO page.
    if (cancelPurchaseOrderIds?.length) await requireRoles(this.prisma, ctx, ['admin', 'owner'], 'procurement.manage');
    return this.quotes.cancelSalesOrder(id, reason, user.id, { cancelPurchaseOrderIds });
  }

  @Query(() => GraphQLJSON, { description: 'Open purchase orders bringing goods for one sales order, for the cancel dialog. No costs.' })
  async salesOrderOpenPurchaseOrders(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager']);
    return this.quotes.salesOrderOpenPurchaseOrders(id);
  }

  @Query(() => GraphQLJSON, { description: 'Public: is this share link usable, and may it be downloaded. Does not count as a view.' })
  async publicQuoteShareStatus(@Args('token') token: string, @Context() ctx: GraphqlRequestContext) {
    limitPublicViews(ctx);
    return this.quotes.publicQuoteShareStatus(token);
  }

  @Mutation(() => GraphQLJSON)
  async createSalesOrderFromQuote(@Args('input') input: CreateSalesOrderInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, QUOTE_ROLES, 'quotes.manage');
    // A salesperson orders from their own quotes. The price still needs the owner when it is below the floor or above the discount limit.
    if (!canManageQuotes(user) && (await this.quotes.findById(input.quoteId)).ownerId !== user.id) throw new ForbiddenException('This quote is restricted');
    if (hasTakeFrom(input.takeFrom)) await requirePermission(this.prisma, ctx, 'reservations.move');
    return this.quotes.createSalesOrderFromQuote(input as any, user.id);
  }

  @Mutation(() => GraphQLJSON)
  async createDirectSalesOrder(@Args('input') input: CreateDirectSalesOrderInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'office_staff']);
    if (hasTakeFrom(input.takeFrom)) await requirePermission(this.prisma, ctx, 'reservations.move');
    return this.quotes.createDirectSalesOrder(input as any, user.id, user.role);
  }

  @Query(() => GraphQLJSON)
  async directOrderCustomerCredit(@Args('customerId', { type: () => ID }) customerId: string, @Context() ctx: GraphqlRequestContext) {
    await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'office_staff']);
    return this.quotes.customerCreditPosition(customerId);
  }

  @Query(() => GraphQLJSON)
  async quoteFulfillment(@Args('quoteId', { type: () => ID }) quoteId: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops']);
    const quote = await this.quotes.findById(quoteId);
    if (!isPrivileged(user) && user.role !== 'office_staff' && user.role !== 'dispatch_ops' && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.quoteFulfillment(quoteId);
  }

  @Mutation(() => QuoteOutput)
  async closeQuoteRemainder(
    @Args('quoteId', { type: () => ID }) quoteId: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'office_staff'], 'quotes.manage');
    const quote = await this.quotes.findById(quoteId);
    if (!isPrivileged(user) && user.role !== 'office_staff' && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.closeQuoteRemainder(quoteId, user.id, reason);
  }

  @Query(() => [GraphQLJSON])
  async salesOrders(
    @Context() ctx: GraphqlRequestContext,
    @Args('paymentMode', { nullable: true }) paymentMode?: string,
    @Args('range', { nullable: true }) range?: string,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops']);
    return this.quotes.salesOrders({ paymentMode, range, ownerId: isPrivileged(user) || user.role === 'office_staff' || user.role === 'dispatch_ops' ? undefined : user.id });
  }

  @Query(() => GraphQLJSON)
  async salesOrder(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops']);
    const order = await this.quotes.salesOrder(id);
    if (!isPrivileged(user) && user.role !== 'office_staff' && user.role !== 'dispatch_ops' && order.ownerId !== user.id) {
      throw new Error('This sales order is restricted');
    }
    return order;
  }

  @Query(() => GraphQLJSON)
  async salesOrderStats(@Context() ctx: GraphqlRequestContext, @Args('range', { nullable: true }) range?: string) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops']);
    // The same people see the same orders as in the orders list: a salesperson only their own.
    return this.quotes.salesOrderStats({ range, ownerId: isPrivileged(user) || user.role === 'office_staff' || user.role === 'dispatch_ops' ? undefined : user.id });
  }

  /** Salespeople who own orders, for the order book's salesperson filter. Empty for users who see only their own. */
  @Query(() => GraphQLJSON)
  async orderBookOwners(@Context() ctx: GraphqlRequestContext) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops']);
    if (!(isPrivileged(user) || user.role === 'office_staff' || user.role === 'dispatch_ops')) return [];
    const groups = await this.prisma.salesOrder.groupBy({ by: ['ownerId'], _count: { _all: true } } as any) as any[];
    const owners = await this.prisma.user.findMany({ where: { id: { in: groups.map((row) => row.ownerId) } }, select: { id: true, name: true, active: true } });
    const countBy = new Map(groups.map((row) => [row.ownerId, Number(row._count?._all || 0)]));
    return owners.map((owner) => ({ ...owner, orders: countBy.get(owner.id) || 0 })).sort((a, b) => a.name.localeCompare(b.name));
  }

  @Query(() => GraphQLJSON)
  async salesOrderControlTower(
    @Context() ctx: GraphqlRequestContext,
    @Args('search', { nullable: true }) search?: string,
    @Args('fulfillmentStatus', { nullable: true }) fulfillmentStatus?: string,
    @Args('paymentMode', { nullable: true }) paymentMode?: string,
    @Args('range', { nullable: true }) range?: string,
    @Args('brand', { nullable: true }) brand?: string,
    @Args('category', { nullable: true }) category?: string,
    @Args('locationId', { nullable: true }) locationId?: string,
    @Args('promisedRisk', { nullable: true }) promisedRisk?: string,
    @Args('completeness', { nullable: true }) completeness?: string,
    @Args('sort', { nullable: true }) sort?: string,
    @Args('cursor', { nullable: true }) cursor?: string,
    @Args('take', { type: () => Number, nullable: true }) take?: number,
    @Args('pageOnly', { type: () => Boolean, nullable: true }) pageOnly?: boolean,
    @Args('dateFrom', { nullable: true }) dateFrom?: string,
    @Args('dateTo', { nullable: true }) dateTo?: string,
    @Args('salesOwnerId', { nullable: true }) salesOwnerId?: string,
    @Args('paymentStatus', { nullable: true }) paymentStatus?: string,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff', 'dispatch_ops']);
    return this.quotes.salesOrderControlTower({
      pageOnly, dateFrom, dateTo, salesOwnerId, paymentStatus,
      search,
      fulfillmentStatus,
      paymentMode,
      range,
      brand,
      category,
      locationId,
      promisedRisk,
      completeness,
      sort,
      cursor,
      take,
      ownerId: isPrivileged(user) || user.role === 'office_staff' || user.role === 'dispatch_ops' ? undefined : user.id,
    });
  }

  @Mutation(() => QuoteOutput)
  async createQuoteVersion(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'quotes.manage', QUOTE_ROLES);
    const quote = await this.quotes.findById(id);
    if (!canManageQuotes(user) && quote.ownerId !== user.id) throw new Error('This quote is restricted');
    return this.quotes.createVersion(id);
  }

  @Mutation(() => QuoteOutput)
  async cancelQuote(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason') reason: string,
    @Context() ctx: GraphqlRequestContext,
  ) {
    const user = await requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager'], 'quotes.manage');
    return this.quotes.cancelQuote(id, reason, user.id);
  }
}
