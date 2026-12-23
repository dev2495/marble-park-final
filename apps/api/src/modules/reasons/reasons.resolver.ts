import { Args, Context, Field, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { GraphQLJSON } from 'graphql-scalars';
import { GraphqlRequestContext, requirePermission, requireSession } from '../auth/session-context';
import { PrismaService } from '../prisma/prisma.service';
import { ReasonsService } from './reasons.service';

@InputType()
class SaveReasonCodeInput {
  @Field({ nullable: true }) id?: string;
  /** Needed for a new reason; an existing one stays in its list. */
  @Field({ nullable: true }) use?: string;
  @Field({ nullable: true }) code?: string;
  @Field() label!: string;
  @Field({ nullable: true }) needsNote?: boolean;
  @Field({ nullable: true }) status?: string;
  @Field(() => Int, { nullable: true }) sortOrder?: number;
  @Field({ nullable: true }) expectedUpdatedAt?: string;
}

@Resolver()
export class ReasonsResolver {
  constructor(private reasons: ReasonsService, private prisma: PrismaService) {}

  @Query(() => [GraphQLJSON])
  async reasonChoices(@Args('use') use: string, @Context() ctx: GraphqlRequestContext) {
    await requireSession(this.prisma, ctx);
    return this.reasons.choices(use);
  }

  @Query(() => GraphQLJSON)
  async reasonMaster(@Context() ctx: GraphqlRequestContext) {
    await requirePermission(this.prisma, ctx, 'master_data.manage');
    return this.reasons.master();
  }

  @Mutation(() => GraphQLJSON)
  async saveReasonCode(@Args('input') input: SaveReasonCodeInput, @Context() ctx: GraphqlRequestContext) {
    const user = await requirePermission(this.prisma, ctx, 'master_data.manage');
    return this.reasons.save(input, user.id);
  }
}
