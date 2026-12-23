import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ReceivablesResolver } from './receivables.resolver';
import { ReceivablesService } from './receivables.service';
import { CashOrdersResolver } from './cash-orders.resolver';
import { CashOrdersService } from './cash-orders.service';
import { PaymentRequestsService } from './payment-requests.service';

@Module({
  imports: [AuditModule],
  providers: [ReceivablesService, PaymentRequestsService, ReceivablesResolver, CashOrdersService, CashOrdersResolver],
  exports: [ReceivablesService, PaymentRequestsService],
})
export class ReceivablesModule {}
