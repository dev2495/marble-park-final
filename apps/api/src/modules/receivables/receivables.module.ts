import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ReceivablesResolver } from './receivables.resolver';
import { ReceivablesService } from './receivables.service';
import { CashOrdersResolver } from './cash-orders.resolver';
import { CashOrdersService } from './cash-orders.service';
import { PaymentRequestsService } from './payment-requests.service';
import { CustomerAdvancesService } from './customer-advances.service';
import { CustomerAdvancesResolver } from './customer-advances.resolver';

@Module({
  imports: [AuditModule],
  providers: [ReceivablesService, PaymentRequestsService, CustomerAdvancesService, CustomerAdvancesResolver, ReceivablesResolver, CashOrdersService, CashOrdersResolver],
  exports: [ReceivablesService, PaymentRequestsService, CustomerAdvancesService],
})
export class ReceivablesModule {}
