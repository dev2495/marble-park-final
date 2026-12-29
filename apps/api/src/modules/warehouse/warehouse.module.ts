import { Module } from '@nestjs/common';
import { ProcurementModule } from '../procurement/procurement.module';
import { InwardService } from './inward.service';
import { StockBookingsService } from './stock-bookings.service';
import { WarehouseResolver } from './warehouse.resolver';

@Module({ imports: [ProcurementModule], providers: [InwardService, StockBookingsService, WarehouseResolver] })
export class WarehouseModule {}
