import { BadRequestException, CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { GqlExecutionContext, type GqlContextType } from '@nestjs/graphql';
import { WALK_IN_REFUSAL, namesWalkIn } from './counter-orders';

/** Goods of a walk-in sale come back like any others. */
const ALLOWED = ['createReturnOrder'];

/**
 * The one rule for the walk-in record: no change that is sent its id goes ahead. It looks at every
 * mutation, so a new one is covered without a check of its own. Reading it stays open.
 */
@Injectable()
export class WalkInGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (context.getType<GqlContextType>() !== 'graphql') return true;
    const call = GqlExecutionContext.create(context);
    const info = call.getInfo();
    if (info?.operation?.operation === 'mutation' && !ALLOWED.includes(info.fieldName) && namesWalkIn(call.getArgs())) throw new BadRequestException(WALK_IN_REFUSAL);
    return true;
  }
}
