import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { WalkInGuard } from '../common/walk-in.guard';
import { DispatchModule } from '../dispatch/dispatch.module';
import { FulfilmentModule } from '../fulfilment/fulfilment.module';
import { OperationsModule } from '../operations/operations.module';
import { QuotesModule } from '../quotes/quotes.module';
import { ReceivablesModule } from '../receivables/receivables.module';
import { SearchModule } from '../search/search.module';
import { CounterSaleResolver } from './counter-sale.resolver';
import { CounterSaleService } from './counter-sale.service';

/** Goods paid for and handed over at once. It joins the order, payment, slip and return code; it has no rules of its own for them. */
@Module({
  imports: [QuotesModule, DispatchModule, ReceivablesModule, OperationsModule, FulfilmentModule, SearchModule],
  providers: [CounterSaleService, CounterSaleResolver, { provide: APP_GUARD, useClass: WalkInGuard }],
})
export class CounterSaleModule {}
