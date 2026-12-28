import { Module } from '@nestjs/common';
import { FreightPaymentsService } from './freight-payments.service';
import { TransportMastersService } from './transport-masters.service';
import { TransportResolver } from './transport.resolver';
import { TripsService } from './trips.service';

/**
 * Transport. The dispatch desk makes loads; this looks after the vehicles, the trips and what they cost.
 * - transport-masters: transporters, vehicles, rates, item weights.
 * - trips: the trip list, one trip, the trip sheet, stops, papers, costs, "vehicle came back".
 * - freight-payments, freight-dues: what we owe for trips and incoming goods, and what was paid.
 * - trip-costs, trip-cost-entry, eway, receipt-freight, order-margin: rules used inside other modules' saves.
 */
@Module({
  providers: [TransportMastersService, TripsService, FreightPaymentsService, TransportResolver],
  exports: [TripsService],
})
export class TransportModule {}
