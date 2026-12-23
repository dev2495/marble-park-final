import { Module } from '@nestjs/common';
import { CustomersService } from './customers.service';
import { CustomersResolver } from './customers.resolver';
import { AuditModule } from '../audit/audit.module';
import { CustomerPageService } from './customer-page.service';
import { ShowroomVisitsService } from './showroom-visits.service';
import { ShowroomVisitsResolver } from './showroom-visits.resolver';

@Module({
  imports: [AuditModule],
  providers: [CustomersService, CustomerPageService, CustomersResolver, ShowroomVisitsService, ShowroomVisitsResolver],
  exports: [CustomersService],
})
export class CustomersModule {}
