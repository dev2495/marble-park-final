import { Module } from '@nestjs/common';
import { BillingPartiesResolver } from './billing-parties.resolver';
import { BillingPartiesService } from './billing-parties.service';

/** Saved billing names of a customer (their own, or their company) and the bill-to of quotes and orders. */
@Module({
  providers: [BillingPartiesService, BillingPartiesResolver],
  exports: [BillingPartiesService],
})
export class BillingPartiesModule {}
