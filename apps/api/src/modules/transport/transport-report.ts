import { indiaCalendarDay } from '../common/india-day';
import type { PrismaService } from '../prisma/prisma.service';
import { AGES, ageOf, loadFreightDues, payeeOf } from './freight-dues';
import { clean, paise, tripCostPaise } from './freight-rules';
import { ewayLimitPaise, ewayReading } from './eway';
import { daysUntil, loadMasters, paperWarnings } from './transport-links';
import { loadSlipGoods, paidFor } from './trip-costs';
import { LATE_DAYS, tripState } from './trips.service';

const n = (value: unknown) => Number(value || 0) || 0;
const day = (value: Date) => indiaCalendarDay(new Date(value));
const monthLabel = (key: string) => new Date(`${key}-15T12:00:00+05:30`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
const per = (amount: number, count: number) => (count > 0 ? Math.round(amount / count) / 100 : null);
const kgText = (value: number) => Math.round(value * 100) / 100;
const TERMS: Record<string, string> = { we_pay: 'We pay', charged: 'Charged on the order', customer_pays: 'Customer pays' };
const STATE: Record<string, string> = { loading: 'Loading', road: 'On the road', to_close: 'Not marked back', back: 'Back', cancelled: 'Cancelled' };

type Sum = { label: string; trips: Set<string>; stops: number; kg: number; /** Of the trips where everything has a weight. */ weighed: { kg: number; cost: number }; goods: number; cost: number; freight: number; loading: number; other: number; failed: number; part: number };
const empty = (label: string): Sum => ({ label, trips: new Set(), stops: 0, kg: 0, weighed: { kg: 0, cost: 0 }, goods: 0, cost: 0, freight: 0, loading: 0, other: 0, failed: 0, part: 0 });

/**
 * What transport costs. A trip counts on the day its vehicle left; every tab adds up the same trips, so the
 * totals agree. "Overdue" and "Still to pay" are as things stand now, whatever the period, and the second is
 * the same reading as the Freight to pay tab.
 */
export async function transportReport(prisma: PrismaService, range: { from: Date; to: Date; label: string }, filters: { tab?: string }) {
  const masters = await loadMasters(prisma);
  const [loads, events, dues] = await Promise.all([
    prisma.dispatchLoad.findMany({
      where: { transportMode: { not: 'self_pickup' }, leftAt: { gte: range.from, lt: range.to } }, orderBy: [{ leftAt: 'desc' }, { id: 'desc' }],
      include: { challans: { select: { id: true, challanNumber: true, status: true, customerId: true, salesOrderId: true, weightKg: true, freightShare: true, customer: { select: { name: true, city: true } } } } },
    }) as Promise<any[]>,
    prisma.auditEvent.findMany({ where: { entityType: 'DispatchChallan', action: { in: ['dispatch_challan.failed_delivery', 'dispatch_challan.part_delivered'] }, createdAt: { gte: range.from, lt: range.to } }, orderBy: { createdAt: 'desc' }, select: { id: true, action: true, entityId: true, createdAt: true, metadata: true } }) as Promise<any[]>,
    loadFreightDues(prisma, undefined, masters),
  ]);
  const goods = await loadSlipGoods(prisma, loads.flatMap((load) => load.challans.map((slip: any) => slip.id)));
  const eventSlips: any[] = await prisma.dispatchChallan.findMany({ where: { id: { in: events.map((row) => row.entityId) } }, select: { id: true, challanNumber: true, salesOrderId: true, transporterName: true, transportMode: true, vehicleNumber: true, customer: { select: { name: true, city: true } }, load: { select: { id: true, loadNumber: true, transportMode: true, transporterId: true, transporterName: true } } } });
  const eventSlipById = new Map(eventSlips.map((slip) => [slip.id, slip]));
  const payee = (load: any) => payeeOf({ hired: load.transportMode === 'transporter', transporterId: load.transporterId, transporterName: load.transporterName }, masters);

  const trips = loads.map((load) => {
    const live = load.challans.filter((slip: any) => slip.status !== 'cancelled');
    const slips: any[] = live.length ? live : load.challans;
    const vehicle = masters.vehicleOf(load);
    const worth = (slip: any) => goods.get(slip.id)!.reduce((sum, row) => sum + row.value, 0);
    return { load, slips, vehicle, payee: payee(load), cost: tripCostPaise(load), kg: n(load.weightKg), weighed: n(load.weightKg) > 0 && !(load.metadata?.notWeighed || []).some((row: any) => slips.some((slip) => slip.id === row.challanId)), worth, goods: slips.reduce((sum, slip) => sum + worth(slip), 0), state: tripState(load), stops: new Set(slips.map((slip) => slip.customerId)).size, href: `/dashboard/transport/trip/${load.id}` };
  });
  type Trip = (typeof trips)[number];
  const total = trips.reduce((sum, trip) => ({ cost: sum.cost + trip.cost, kg: sum.kg + trip.kg, goods: sum.goods + trip.goods }), { cost: 0, kg: 0, goods: 0 });
  // Cost per kg is worked out only on trips where everything has a weight, here and in every table.
  const weighed = trips.filter((trip) => trip.weighed);
  const weighedKg = weighed.reduce((sum, trip) => sum + trip.kg, 0);

  const group = (keyOf: (trip: Trip) => { key: string; label: string }) => {
    const map = new Map<string, Sum>();
    for (const trip of trips) {
      const { key, label } = keyOf(trip);
      const sum = map.get(key) || empty(label);
      sum.trips.add(trip.load.id); sum.stops += trip.stops; sum.kg += trip.kg; sum.goods += trip.goods; sum.cost += trip.cost;
      if (trip.weighed) { sum.weighed.kg += trip.kg; sum.weighed.cost += trip.cost; }
      if (trip.cost) { sum.freight += paise(trip.load.freightCost); sum.loading += paise(trip.load.loadingCost); sum.other += paise(trip.load.otherCost); }
      map.set(key, sum);
    }
    return map;
  };
  const byTransporter = group((trip) => ({ key: trip.payee.key, label: trip.payee.name }));
  for (const event of events) {
    const slip = eventSlipById.get(event.entityId);
    if (!slip) continue;
    const who = payee(slip.load || { transportMode: slip.transporterName && slip.transporterName !== 'Store vehicle' ? 'transporter' : 'own_vehicle', transporterName: slip.transporterName });
    const sum = byTransporter.get(who.key) || empty(who.name);
    if (event.action === 'dispatch_challan.failed_delivery') sum.failed += 1; else sum.part += 1;
    byTransporter.set(who.key, sum);
  }
  const byMonth = group((trip) => ({ key: day(trip.load.leftAt).slice(0, 7), label: monthLabel(day(trip.load.leftAt).slice(0, 7)) }));
  const byArea = new Map<string, Sum>();
  for (const trip of trips) for (const slip of trip.slips) {
    const label = clean(slip.customer?.city) || 'Area not written';
    const sum = byArea.get(label.toLowerCase()) || empty(label);
    sum.trips.add(trip.load.id); sum.stops += 1; sum.kg += n(slip.weightKg); sum.goods += trip.worth(slip); sum.cost += paise(slip.freightShare);
    if (trip.weighed) { sum.weighed.kg += n(slip.weightKg); sum.weighed.cost += paise(slip.freightShare); }
    byArea.set(label.toLowerCase(), sum);
  }
  const sumRow = (key: string, sum: Sum) => ({
    id: key, name: sum.label, trips: sum.trips.size, stops: sum.stops, kg: kgText(sum.kg), freight: sum.freight / 100, loading: sum.loading / 100, other: sum.other / 100, cost: sum.cost / 100, perTrip: per(sum.cost, sum.trips.size),
    perKg: sum.weighed.kg > 0 ? Math.round(sum.weighed.cost / sum.weighed.kg) / 100 : null, goods: sum.goods / 100, share: sum.goods > 0 ? sum.cost / sum.goods : null, failed: sum.failed, part: sum.part,
  });
  const costly = (map: Map<string, Sum>) => Array.from(map, ([key, sum]) => sumRow(key, sum)).sort((a, b) => b.cost - a.cost || b.trips - a.trips);

  const overdue = async () => {
    const [open, limit] = await Promise.all([
      prisma.dispatchLoad.findMany({ where: { transportMode: { not: 'self_pickup' }, leftAt: { not: null }, returnedAt: null }, include: { challans: { include: { customer: { select: { name: true } } } } }, orderBy: { leftAt: 'asc' } }) as Promise<any[]>, ewayLimitPaise(prisma),
    ]);
    const rows: any[] = [];
    for (const load of open) {
      const away = -daysUntil(load.leftAt)!;
      const about = { number: load.loadNumber, vehicle: masters.vehicleOf(load)?.displayNumber || load.vehicleNumber, who: payee(load).name, since: day(load.leftAt), days: away, href: `/dashboard/transport/trip/${load.id}` };
      if (away >= LATE_DAYS) rows.push({ id: `late:${load.id}`, what: 'Vehicle not back', ...about });
      for (const slip of load.challans) {
        if (slip.status === 'dispatched' && away >= 1) rows.push({ id: `slip:${slip.id}`, what: `Signed slip not in: ${slip.customer?.name || 'Customer'}`, ...about, number: slip.challanNumber });
        const reading = ewayReading(slip, 0, limit);
        if (slip.status === 'dispatched' && reading.state === 'expired') rows.push({ id: `eway:${slip.id}`, what: reading.text, ...about, number: slip.challanNumber, since: day(slip.ewayValidTill), days: -daysUntil(slip.ewayValidTill)! });
      }
    }
    for (const vehicle of masters.vehicles.filter((row) => row.status === 'active')) for (const paper of paperWarnings(vehicle)) {
      rows.push({ id: `paper:${vehicle.id}:${paper.key}`, what: paper.text, number: '', vehicle: vehicle.displayNumber, who: vehicle.own ? 'Our vehicles' : masters.transporters.find((row) => row.id === vehicle.transporterId)?.name || '', since: day(paper.till), days: Math.max(0, -daysUntil(paper.till)!), href: '/dashboard/transport?tab=fleet' });
    }
    return rows.sort((a, b) => b.days - a.days);
  };
  const overdueRows = await overdue();

  /** An order's charge counts once, in the period its first goods left; its cost counts where each trip is. */
  const charged = async () => {
    const byOrder = new Map<string, { cost: number; trips: Set<string>; customer: string }>();
    for (const trip of trips) for (const slip of trip.slips) {
      const row = byOrder.get(slip.salesOrderId || '') || { cost: 0, trips: new Set<string>(), customer: slip.customer?.name || 'Customer' };
      row.cost += paise(slip.freightShare); row.trips.add(trip.load.id);
      byOrder.set(slip.salesOrderId || '', row);
    }
    const orderIds = Array.from(byOrder.keys()).filter(Boolean);
    const [orders, first]: any[][] = await Promise.all([
      prisma.salesOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, orderNumber: true, chargesTotal: true, status: true } }),
      prisma.dispatchChallan.groupBy({ by: ['salesOrderId'], where: { salesOrderId: { in: orderIds }, dispatchedAt: { not: null } }, _min: { dispatchedAt: true } } as any) as any,
    ]);
    const firstOf = new Map(first.map((row) => [row.salesOrderId, row._min.dispatchedAt as Date]));
    const orderById = new Map(orders.map((row) => [row.id, row]));
    return Array.from(byOrder, ([id, row]) => {
      const order = orderById.get(id);
      const started = firstOf.get(id);
      const here = Boolean(order) && (!started || started >= range.from);
      const charge = here ? paise(order.chargesTotal) : 0;
      return { id: id || 'none', order: order?.orderNumber || 'No order', customer: row.customer, trips: row.trips.size, charged: charge / 100, cost: row.cost / 100, difference: (charge - row.cost) / 100, note: order && !here && n(order.chargesTotal) > 0 ? 'Charged in an earlier period' : '', href: id ? `/dashboard/orders/${id}?tab=money` : '' };
    }).filter((row) => row.charged || row.cost).sort((a, b) => a.difference - b.difference);
  };
  const capacity = trips.filter((trip) => trip.vehicle?.capacityKg && trip.kg > 0).map((trip) => ({
    id: trip.load.id, date: day(trip.load.leftAt), trip: trip.load.loadNumber, vehicle: trip.vehicle.displayNumber, type: trip.vehicle.vehicleType, kg: trip.kg, about: trip.load.weightEstimated ? 'About' : 'Written', capacity: trip.vehicle.capacityKg, used: trip.kg / trip.vehicle.capacityKg,
    result: trip.kg > trip.vehicle.capacityKg ? 'Over the limit' : trip.kg < trip.vehicle.capacityKg / 2 ? 'Less than half full' : 'Fine', href: trip.href,
  })).sort((a, b) => b.used - a.used);
  const failedRows = events.flatMap((event) => {
    const slip = eventSlipById.get(event.entityId);
    if (!slip) return [];
    const who = payee(slip.load || { transportMode: slip.transporterName && slip.transporterName !== 'Store vehicle' ? 'transporter' : 'own_vehicle', transporterName: slip.transporterName });
    return [{ id: event.id, date: day(event.createdAt), what: event.action === 'dispatch_challan.failed_delivery' ? 'Failed' : 'Part delivered', slip: slip.challanNumber, customer: slip.customer?.name || '', area: clean(slip.customer?.city), who: who.name, vehicle: slip.vehicleNumber || '', reason: event.metadata?.reason || '', href: slip.load ? `/dashboard/transport/trip/${slip.load.id}` : slip.salesOrderId ? `/dashboard/orders/${slip.salesOrderId}` : '' }];
  });

  const owed = dues.reduce((sum, row) => sum + row.due, 0);
  const tabs = [
    { id: 'trips', label: 'Trips', count: trips.length }, { id: 'transporters', label: 'By transporter', count: byTransporter.size }, { id: 'areas', label: 'By area', count: byArea.size }, { id: 'months', label: 'By month', count: byMonth.size },
    { id: 'charged', label: 'Charged against cost' }, { id: 'capacity', label: 'Load against capacity', count: capacity.length }, { id: 'overdue', label: 'Late or unsigned', count: overdueRows.length }, { id: 'failed', label: 'Failed and part deliveries', count: failedRows.length }, { id: 'dues', label: 'Still to pay', count: dues.length },
  ];
  const tab = tabs.some((row) => row.id === filters.tab) ? filters.tab! : 'trips';
  const inr = (key: string, label: string) => ({ key, label, kind: 'inr' }); const num = (key: string, label: string) => ({ key, label, kind: 'num' });
  const costColumns = [num('trips', 'Trips'), num('kg', 'Weight kg'), inr('cost', 'Total cost ₹'), inr('perTrip', 'Per trip ₹'), num('perKg', 'Per kg ₹'), inr('goods', 'Goods sent ₹'), { key: 'share', label: 'Cost as part of goods', kind: 'pct', d: 1 }];
  const paid = tab === 'trips' ? await paidFor(prisma, 'load', trips.map((trip) => trip.load.id)) : new Map<string, number>();
  const tables: Record<string, () => Promise<any> | any> = {
    trips: () => ({
      title: 'Trips', exportName: 'transport-trips', empty: 'No vehicle left in this period.',
      columns: [{ key: 'date', label: 'Left on', kind: 'date' }, { key: 'trip', label: 'Trip', mono: true }, { key: 'vehicle', label: 'Vehicle' }, { key: 'who', label: 'Transporter' }, { key: 'areas', label: 'Areas' }, num('stops', 'Stops'), num('kg', 'Weight kg'), { key: 'terms', label: 'Who pays' }, inr('freight', 'Freight ₹'), inr('loading', 'Loading ₹'), inr('other', 'Other ₹'), inr('cost', 'Total cost ₹'), inr('due', 'Still to pay ₹'), inr('goods', 'Goods ₹'), { key: 'share', label: 'Cost as part of goods', kind: 'pct', d: 1 }, { key: 'state', label: 'Now' }],
      rows: trips.map((trip) => ({
        id: trip.load.id, date: day(trip.load.leftAt), trip: trip.load.loadNumber, vehicle: trip.vehicle?.displayNumber || trip.load.vehicleNumber || '', who: trip.payee.name, areas: Array.from(new Set(trip.slips.map((slip) => clean(slip.customer?.city)).filter(Boolean))).join(', '), stops: trip.stops, kg: trip.kg || null,
        terms: TERMS[trip.load.freightTerms], freight: trip.cost ? n(trip.load.freightCost) : 0, loading: trip.cost ? n(trip.load.loadingCost) : 0, other: trip.cost ? n(trip.load.otherCost) : 0, cost: trip.cost / 100, due: Math.max(0, trip.cost - (paid.get(trip.load.id) || 0)) / 100, goods: trip.goods / 100, share: trip.goods > 0 ? trip.cost / trip.goods : null, state: STATE[trip.state], href: trip.href,
      })),
    }),
    transporters: () => ({ title: 'By transporter', exportName: 'transport-by-transporter', empty: 'No vehicle left in this period.', columns: [{ key: 'name', label: 'Transporter' }, ...costColumns.slice(0, 2), inr('freight', 'Freight ₹'), inr('loading', 'Loading ₹'), inr('other', 'Other ₹'), ...costColumns.slice(2), num('failed', 'Failed deliveries'), num('part', 'Part deliveries')], rows: costly(byTransporter) }),
    areas: () => ({ title: 'By area', exportName: 'transport-by-area', empty: 'No vehicle left in this period.', columns: [{ key: 'name', label: 'Area' }, num('stops', 'Slips'), ...costColumns], rows: costly(byArea) }),
    months: () => ({ title: 'By month', exportName: 'transport-by-month', empty: 'No vehicle left in this period.', columns: [{ key: 'name', label: 'Month' }, ...costColumns], rows: Array.from(byMonth.keys()).sort().reverse().map((key) => sumRow(key, byMonth.get(key)!)) }),
    charged: async () => ({ title: 'Freight charged to customers against what it cost', exportName: 'transport-charged', empty: 'No freight was charged or paid in this period.', columns: [{ key: 'order', label: 'Order', mono: true }, { key: 'customer', label: 'Customer' }, num('trips', 'Trips'), inr('charged', 'Charged ₹'), inr('cost', 'Cost ₹'), inr('difference', 'Difference ₹'), { key: 'note', label: 'Note' }], rows: await charged() }),
    capacity: () => ({ title: 'Load against capacity', exportName: 'transport-capacity', empty: 'No trip in this period has both a weight and a vehicle with its capacity saved.', columns: [{ key: 'date', label: 'Left on', kind: 'date' }, { key: 'trip', label: 'Trip', mono: true }, { key: 'vehicle', label: 'Vehicle' }, { key: 'type', label: 'Type' }, num('kg', 'Weight kg'), { key: 'about', label: 'Weight is' }, num('capacity', 'May carry kg'), { key: 'used', label: 'Filled', kind: 'pct' }, { key: 'result', label: 'Result' }], rows: capacity }),
    overdue: () => ({ title: 'Late or unsigned, as things stand now', exportName: 'transport-overdue', empty: 'Nothing is late. Every slip, vehicle and paper is in order.', columns: [{ key: 'what', label: 'What' }, { key: 'number', label: 'Trip or slip', mono: true }, { key: 'vehicle', label: 'Vehicle' }, { key: 'who', label: 'Transporter' }, { key: 'since', label: 'Date', kind: 'date' }, num('days', 'Days')], rows: overdueRows }),
    failed: () => ({ title: 'Failed and part deliveries', exportName: 'transport-failed', empty: 'Every delivery in this period went through.', columns: [{ key: 'date', label: 'Date', kind: 'date' }, { key: 'what', label: 'What happened' }, { key: 'slip', label: 'Slip', mono: true }, { key: 'customer', label: 'Customer' }, { key: 'area', label: 'Area' }, { key: 'who', label: 'Transporter' }, { key: 'vehicle', label: 'Vehicle' }, { key: 'reason', label: 'Reason' }], rows: failedRows }),
    dues: () => ({ title: 'Freight still to pay, as things stand now', exportName: 'transport-still-to-pay', empty: 'Nothing is owed for freight.', columns: [{ key: 'who', label: 'Transporter' }, { key: 'number', label: 'Trip or receipt', mono: true }, { key: 'date', label: 'Date', kind: 'date' }, { key: 'age', label: 'Age' }, num('days', 'Days'), { key: 'vehicle', label: 'Vehicle' }, inr('cost', 'Cost ₹'), inr('paid', 'Paid ₹'), inr('due', 'Still to pay ₹')], rows: dues.map((row) => ({ id: `${row.forType}:${row.forId}`, who: row.payeeName, number: row.number, date: day(row.date), age: ageOf(row.days).label, days: row.days, vehicle: row.vehicleNumber, cost: row.cost / 100, paid: row.paid / 100, due: row.due / 100, href: '/dashboard/transport?tab=pay' })) }),
  };
  const chart = (title: string, rows: Array<{ label: string; v: number }>) => (rows.length > 1 ? [{ key: tab, type: 'hbar', span: 'full', title, sub: 'Freight, loading and other cost', kind: 'inr', rowH: 34, rows: rows.slice(0, 10) }] : []);
  const table = await tables[tab]();
  return {
    kpis: [
      { key: 'trips', label: 'Trips', value: trips.length, format: 'num', sub: range.label },
      { key: 'cost', label: 'Transport cost', value: total.cost / 100, format: 'inr', sub: trips.length ? `₹${Math.round(total.cost / 100 / trips.length).toLocaleString('en-IN')} a trip` : '' },
      { key: 'perKg', label: 'Cost per kg', value: weighedKg > 0 ? `₹${(weighed.reduce((sum, trip) => sum + trip.cost, 0) / 100 / weighedKg).toFixed(2)}` : 'No weight yet', format: 'text', sub: weighed.length < trips.length ? `On ${weighed.length} of ${trips.length} trips` : '' },
      { key: 'share', label: 'Cost as part of goods sent', value: total.goods > 0 ? total.cost / total.goods : null, format: 'pct1', sub: '' },
      { key: 'due', label: 'Freight still to pay', value: owed / 100, format: 'inr', sub: 'Now, for all time', href: '/dashboard/transport?tab=pay' },
    ],
    charts: tab === 'transporters' ? chart('Cost by transporter', table.rows.map((row: any) => ({ label: row.name, v: row.cost }))) : tab === 'areas' ? chart('Cost by area', table.rows.map((row: any) => ({ label: row.name, v: row.cost })))
      : tab === 'dues' ? chart('Still to pay, by age', AGES.map((age) => ({ label: age.label, v: dues.filter((row) => ageOf(row.days).key === age.key).reduce((sum, row) => sum + row.due, 0) / 100 }))).map((item) => ({ ...item, sub: 'From the day the vehicle left or the goods came' })) : [],
    tabs, tab, table,
  };
}
