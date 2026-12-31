import { Args, Context, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, isPrivileged, requireRoles } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { WebsiteEnquiriesService } from './website-enquiries.service';

@Resolver()
export class WebsiteEnquiriesResolver {
  constructor(private enquiries: WebsiteEnquiriesService, private prisma: PrismaService) {}

  /** Names and mobile numbers are for the people who answer them: the roles with Website leads in their menu. */
  private staff(ctx: GraphqlRequestContext) {
    return requireRoles(this.prisma, ctx, ['admin', 'owner', 'sales_manager', 'sales', 'office_staff']);
  }

  @Query(() => GraphQLJSON)
  async websiteEnquiries(
    @Context() ctx: GraphqlRequestContext,
    @Args('status', { nullable: true }) status?: string,
    @Args('search', { nullable: true }) search?: string,
    @Args('take', { type: () => Number, nullable: true }) take?: number,
    @Args('skip', { type: () => Number, nullable: true }) skip?: number,
  ) {
    const user = await this.staff(ctx);
    return this.enquiries.list({ status, search, take, skip }, isPrivileged(user) || user.role === 'office_staff' ? undefined : user.id);
  }

  @Mutation(() => GraphQLJSON)
  async contactWebsiteEnquiry(@Args('id', { type: () => ID }) id: string, @Args('by') by: string, @Context() ctx: GraphqlRequestContext) {
    return this.enquiries.contacted(id, by, (await this.staff(ctx)).id);
  }

  @Mutation(() => GraphQLJSON)
  async setWebsiteEnquiryStatus(@Args('id', { type: () => ID }) id: string, @Args('status') status: string, @Context() ctx: GraphqlRequestContext) {
    return this.enquiries.setStatus(id, status, (await this.staff(ctx)).id);
  }

  @Mutation(() => GraphQLJSON)
  async convertWebsiteEnquiry(@Args('id', { type: () => ID }) id: string, @Context() ctx: GraphqlRequestContext) {
    return this.enquiries.convert(id, (await this.staff(ctx)).id);
  }
}
