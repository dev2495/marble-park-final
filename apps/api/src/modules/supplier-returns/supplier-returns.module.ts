import { Module } from '@nestjs/common';
import { SupplierReturnsResolver } from './supplier-returns.resolver';
import { SupplierReturnsService } from './supplier-returns.service';

/** Goods returned to a supplier: set aside, sent back, settled with new goods or money. */
@Module({ providers: [SupplierReturnsService, SupplierReturnsResolver] })
export class SupplierReturnsModule {}
