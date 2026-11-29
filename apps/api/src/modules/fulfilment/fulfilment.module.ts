import { Module } from '@nestjs/common';
import { AllocationResolver } from './allocation.resolver';
import { AllocationService } from './allocation.service';
import { OrderDetailResolver } from './order-detail.resolver';
import { OrderDetailService } from './order-detail.service';
import { OrderChangesResolver } from './order-changes.resolver';
import { OrderChangesService } from './order-changes.service';

/**
 * Order fulfilment beyond creating an order:
 * - allocation.*: stock reaching waiting orders (re-run allocation, "free stock, order waiting").
 * - order-detail.*: the order page (lines, holds, picks, challans, supply, money, history).
 * - order-changes.* (added in the second wave): move, release, reserve now, reduce a line.
 */
@Module({
  providers: [AllocationService, AllocationResolver, OrderDetailService, OrderDetailResolver, OrderChangesService, OrderChangesResolver],
  exports: [AllocationService, OrderDetailService, OrderChangesService],
})
export class FulfilmentModule {}
