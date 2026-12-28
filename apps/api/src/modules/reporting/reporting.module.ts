import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { ReportingResolver } from './reporting.resolver';
import { ReportingService } from './reporting.service';
import { ListViewsResolver } from './list-views.resolver';

@Module({
  imports: [PrismaModule],
  providers: [ReportingResolver, ReportingService, ListViewsResolver],
  exports: [ReportingService],
})
export class ReportingModule {}
