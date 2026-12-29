import { Module } from '@nestjs/common';
import { AccountsResolver } from './accounts.resolver';
import { CommissionService } from './commission.service';
import { SalesAuditService } from './sales-audit.service';

/** Management reports on money: monthly sales audit, and architect commission. */
@Module({ providers: [SalesAuditService, CommissionService, AccountsResolver] })
export class AccountsModule {}
