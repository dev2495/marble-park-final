import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ulid } from 'ulid';
import { itemWeight, weightText } from '@marble-park/pricing-contract/item-weight';
import { PrismaService } from '../prisma/prisma.service';
import { withSerializableRetry } from '../common/serializable-retry';
import { SAVE_TRIES } from '../dispatch/save-tries';
import { sellingText } from '../common/backorder-fill';
import { cleanShade, shadeText } from '../common/shade';
import { indiaDateWhere, indiaDayKey } from '../common/india-time';
import { loadOrderMoney } from '../receivables/order-money';
import { waitingByOrder } from '../receivables/payment-requests.service';
import { clean, paise, tripCostPaise, vehicleKey } from './freight-rules';
import { OPEN_SLIP, ewayLimitPaise, ewayReading, readPapers, type PapersInput } from './eway';
import { daysUntil, loadMasters, paperWarnings, type Masters } from './transport-links';
import { loadSlipGoods, paidFor, type SlipGoods } from './trip-costs';
import { rateAboutLoad, saveCostsTx, suggestFreight, type TripCostInput } from './trip-cost-entry';
import { remarksByOrderLine } from '../common/line-remarks';

const num = (value: unknown) => Number(value || 0);
const has = (search: string) => ({ contains: search, mode: 'insensitive' as const });
const CONFLICT = 'Someone else changed this trip at the same moment. Refresh and try again.';
/** A vehicle that left this many India days ago and is not back is late. */
export const LATE_DAYS = 2;

export const TRIP_VIEWS = ['action', 'loading', 'road', 'back', 'all'] as const;
/** What can need someone on a trip, worst first. */
export const TRIP_FLAGS = ['eway_expired', 'failed', 'late', 'unsigned', 'eway', 'no_freight', 'to_close', 'road'] as const;
export type TripFlag = (typeof TRIP_FLAGS)[number];
export type TripArgs = { view?: string; flag?: string; search?: string; transporterId?: string; vehicleId?: string; from?: string; to?: string; page?: number; pageSize?: number };

const LOAD_INCLUDE = {
  challans: {
    orderBy: [{ stopOrder: 'asc' as const }, { challanNumber: 'asc' as const }],
    select: {
      id: true, challanNumber: true, status: true, stopOrder: true, customerId: true, salesOrderId: true, lrNumber: true, ewayBillNumber: true, ewayBillDate: true, ewayValidTill: true, weightKg: true, weightEstimated: true,
      freightShare: true, dispatchedAt: true, deliveredAt: true, siteAddress: true, remarks: true, customer: { select: { id: true, name: true, mobile: true, city: true, siteAddress: true } },
    },
  },
};

/** Where a trip stands, from its slips. */
export function tripState(load: any): 'loading' | 'road' | 'to_close' | 'back' | 'cancelled' {
  const live = load.challans.filter((slip: any) => slip.status !== 'cancelled');
  if (load.returnedAt) return 'back';
  if (!load.leftAt) return live.length ? 'loading' : 'cancelled';
  return live.some((slip: any) => OPEN_SLIP.includes(slip.status)) ? 'road' : 'to_close';
}

/** Freight we should know but nobody has entered: a hired vehicle that has left, or any that left and had every slip cancelled. */
export function freightMissing(load: any): boolean {
  return Boolean(load.leftAt) && (Boolean(load.metadata?.askCost) || load.transportMode === 'transporter' && load.freightTerms !== 'customer_pays' && !(num(load.freightCost) > 0) && !load.metadata?.freightEntered);
}

/** Trips: one vehicle and its stops, from loading until it is back. The dispatch desk makes them; this looks after them. */
@Injectable()
export class TripsService {
  constructor(private prisma: PrismaService) {}

  private saved<T>(work: (tx: any) => Promise<T>): Promise<T> {
    return withSerializableRetry(() => this.prisma.$transaction(work, { isolationLevel: 'Serializable', timeout: 30000 }), SAVE_TRIES, CONFLICT);
  }

  private flags(load: any, eway: Map<string, ReturnType<typeof ewayReading>>, now = new Date(), seesMoney = true): Array<{ key: TripFlag; text: string }> {
    const state = tripState(load);
    const out: Array<{ key: TripFlag; text: string }> = [];
    if (state === 'cancelled') return out;
    const slips = load.challans.filter((slip: any) => OPEN_SLIP.includes(slip.status));
    const names = (rows: any[]) => (rows.length === 1 ? rows[0].customer?.name || rows[0].challanNumber : `${rows.length} slips`);
    const away = load.leftAt ? -daysUntil(load.leftAt, now)! : 0;
    const readings = slips.map((slip: any) => ({ slip, eway: eway.get(slip.id) }));
    const expired = readings.filter((row: any) => row.eway?.state === 'expired');
    if (expired.length) out.push({ key: state === 'road' ? 'eway_expired' : 'eway', text: `${expired[0].eway.text} (${names(expired.map((row: any) => row.slip))})` });
    const failed = slips.filter((slip: any) => slip.status === 'failed_delivery');
    if (failed.length) out.push({ key: 'failed', text: `Delivery failed, goods to come back (${names(failed)})` });
    if ((state === 'road' || state === 'to_close') && away >= LATE_DAYS) out.push({ key: 'late', text: `Left ${away} days ago and not back` });
    const unsigned = slips.filter((slip: any) => slip.status === 'dispatched');
    if (state === 'road' && unsigned.length && away >= 1) out.push({ key: 'unsigned', text: `Signed slip not in (${names(unsigned)})` });
    const missing = readings.filter((row: any) => row.eway?.missing);
    if (missing.length) out.push({ key: 'eway', text: `E-way bill number missing (${names(missing.map((row: any) => row.slip))})` });
    const soon = readings.filter((row: any) => row.eway?.state === 'soon');
    if (soon.length) out.push({ key: 'eway', text: `${soon[0].eway.text} (${names(soon.map((row: any) => row.slip))})` });
    if (seesMoney && freightMissing(load)) out.push({ key: 'no_freight', text: load.metadata?.askCost ? 'Cancelled after it left: enter what must still be paid, or zero' : 'Freight not entered' });
    if (state === 'to_close') out.push({ key: 'to_close', text: 'Every slip is closed. Mark the vehicle as back' });
    if (state === 'road') out.push({ key: 'road', text: 'On the road' });
    return out;
  }

  /** E-way readings of the open slips of some loads: a fixed number of queries. */
  private async ewayOf(loads: any[]) {
    const open = loads.flatMap((load) => load.challans.filter((slip: any) => OPEN_SLIP.includes(slip.status)));
    const [limit, goods] = await Promise.all([ewayLimitPaise(this.prisma), loadSlipGoods(this.prisma, open.map((slip) => slip.id))]);
    return new Map(open.map((slip) => [slip.id, ewayReading(slip, goods.get(slip.id)!.reduce((sum, row) => sum + row.value, 0), limit)]));
  }

  private row(load: any, masters: Masters, eway: Map<string, any>, paid: Map<string, number>, seesMoney = true) {
    const vehicle = masters.vehicleOf(load);
    const transporter = load.transportMode === 'transporter' ? masters.transporterOf(load) : null;
    const live = load.challans.filter((slip: any) => slip.status !== 'cancelled');
    const slips = live.length ? live : load.challans;
    const kg = load.weightKg == null ? null : num(load.weightKg);
    const capacityKg = vehicle?.capacityKg || null;
    const cost = tripCostPaise(load);
    return {
      id: load.id, loadNumber: load.loadNumber, state: tripState(load), flags: this.flags(load, eway, undefined, seesMoney), mode: load.transportMode, vehicleId: vehicle?.id || null, vehicleNumber: vehicle?.displayNumber || load.vehicleNumber, vehicleSaved: Boolean(vehicle),
      vehicleType: vehicle?.vehicleType || load.metadata?.vehicleType || null, driverName: load.driverName, driverPhone: load.driverPhone, transporterId: transporter?.id || null, transporterName: load.transportMode === 'transporter' ? transporter?.name || load.transporterName : null,
      madeAt: load.createdAt, leftAt: load.leftAt, returnedAt: load.returnedAt, stops: new Set(slips.map((slip: any) => slip.customerId)).size, slipCount: live.length, delivered: live.filter((slip: any) => slip.status === 'delivered').length,
      customers: Array.from(new Set(slips.map((slip: any) => slip.customer?.name || 'Customer'))), areas: Array.from(new Set(slips.map((slip: any) => clean(slip.customer?.city)).filter(Boolean))),
      weightKg: kg, weightText: weightText(kg, load.weightEstimated), notWeighed: Array.from(new Set((load.metadata?.notWeighed || []).map((row: any) => row.name))), capacityKg, overKg: capacityKg && kg && kg > capacityKg ? Math.round((kg - capacityKg) * 100) / 100 : 0,
      freightTerms: load.freightTerms, freightCost: num(load.freightCost), loadingCost: num(load.loadingCost), otherCost: num(load.otherCost), otherCostReason: load.otherCostReason, cost: cost / 100, paid: (paid.get(load.id) || 0) / 100, askCost: Boolean(load.metadata?.askCost),
    };
  }

  private async searchWhere(search: string) {
    const key = vehicleKey(search);
    const spaced: any[] = key.length >= 4 && /\d/.test(key)
      ? await this.prisma.$queryRaw`SELECT id FROM "DispatchLoad" WHERE regexp_replace(upper(COALESCE("vehicleNumber", '')), '[^A-Z0-9]', '', 'g') LIKE ${`%${key}%`} ORDER BY "createdAt" DESC LIMIT 1000` : [];
    return { OR: [
      { loadNumber: has(search) }, { vehicleNumber: has(search) }, { driverName: has(search) }, { transporterName: has(search) }, { transporter: { is: { name: has(search) } } }, { id: { in: spaced.map((row) => row.id) } },
      { challans: { some: { OR: [{ challanNumber: has(search) }, { lrNumber: has(search) }, { ewayBillNumber: has(search) }, { customer: { is: { name: has(search) } } }, { salesOrder: { is: { orderNumber: has(search) } } }] } } },
    ] };
  }

  /** The Trips tab. Counts are for every trip that matches the search and the master chosen; the list shows one view or one flag of them. */
  async list(input: TripArgs = {}, seesMoney = true) {
    const view = (TRIP_VIEWS as readonly string[]).includes(String(input.view)) ? String(input.view) : 'action';
    const flag = (TRIP_FLAGS as readonly string[]).includes(String(input.flag)) ? String(input.flag) : '';
    const search = clean(input.search).slice(0, 80);
    const pageSize = Math.max(5, Math.min(50, Math.trunc(num(input.pageSize) || 20)));
    const masters = await loadMasters(this.prisma);
    const scope: any[] = [{ transportMode: { not: 'self_pickup' } }];
    if (search) scope.push(await this.searchWhere(search));
    const dates = indiaDateWhere(null, input.from, input.to);
    if (dates) scope.push({ createdAt: dates });
    // A load made before its vehicle or transporter was saved carries only the text.
    if (input.transporterId) {
      const row = masters.transporters.find((item) => item.id === input.transporterId);
      scope.push({ transportMode: 'transporter', OR: [{ transporterId: input.transporterId }, ...(row ? [{ transporterId: null, transporterName: { equals: row.name, mode: 'insensitive' } }] : [])] });
    }
    if (input.vehicleId) {
      const row = masters.vehicles.find((item) => item.id === input.vehicleId);
      const typed: any[] = row ? await this.prisma.$queryRaw`SELECT id FROM "DispatchLoad" WHERE "vehicleId" IS NULL AND regexp_replace(upper(COALESCE("vehicleNumber", '')), '[^A-Z0-9]', '', 'g') = ${row.number}` : [];
      scope.push({ OR: [{ vehicleId: input.vehicleId }, { id: { in: typed.map((item) => item.id) } }] });
    }
    const openWhere = { AND: [...scope, { OR: [
      { returnedAt: null },
      { returnedAt: { not: null }, transportMode: 'transporter', freightTerms: { not: 'customer_pays' }, freightCost: 0 },
      { returnedAt: { not: null }, metadata: { path: ['askCost'], equals: true } },
    ] }] };
    const [open, back, all] = await Promise.all([
      this.prisma.dispatchLoad.findMany({ where: openWhere as any, include: LOAD_INCLUDE, orderBy: [{ leftAt: 'asc' }, { createdAt: 'asc' }] }) as Promise<any[]>,
      this.prisma.dispatchLoad.count({ where: { AND: [...scope, { returnedAt: { not: null } }] } as any }),
      this.prisma.dispatchLoad.count({ where: { AND: scope } as any }),
    ]);
    const eway = await this.ewayOf(open);
    const read = open.map((load) => ({ load, state: tripState(load), flags: this.flags(load, eway, undefined, seesMoney) }));
    const action = read.filter((row) => row.flags.length);
    const flagCounts = Object.fromEntries(TRIP_FLAGS.map((key) => [key, action.filter((row) => row.flags.some((item) => item.key === key)).length]));
    const counts = { action: action.length, loading: read.filter((row) => row.state === 'loading').length, road: read.filter((row) => row.state === 'road').length, back, all };

    let total: number; let slice: any[]; let page = Math.max(1, Math.trunc(num(input.page) || 1));
    if (view === 'back' || view === 'all') {
      total = view === 'back' ? back : all;
      page = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
      slice = await this.prisma.dispatchLoad.findMany({ where: { AND: [...scope, ...(view === 'back' ? [{ returnedAt: { not: null } }] : [])] } as any, include: LOAD_INCLUDE, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * pageSize, take: pageSize });
    } else {
      // Worst first; within one kind the longest away first, as they were read.
      const worst = (row: (typeof read)[number]) => Math.min(...row.flags.map((item) => TRIP_FLAGS.indexOf(item.key)));
      const rows = view === 'action'
        ? action.filter((row) => !flag || row.flags.some((item) => item.key === flag)).sort((a, b) => worst(a) - worst(b))
        : read.filter((row) => row.state === view);
      total = rows.length;
      page = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));
      slice = rows.slice((page - 1) * pageSize, page * pageSize).map((row) => row.load);
    }
    const [sliceEway, paid] = await Promise.all([view === 'back' || view === 'all' ? this.ewayOf(slice) : eway, paidFor(this.prisma, 'load', slice.map((load) => load.id))]);
    return {
      view, flag, counts, flagCounts, total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)), rows: slice.map((load) => this.row(load, masters, sliceEway, paid, seesMoney)),
      choices: { transporters: masters.transporters.map((row) => ({ id: row.id, name: row.name })), vehicles: masters.vehicles.map((row) => ({ id: row.id, name: row.displayNumber })) }, lateDays: LATE_DAYS,
    };
  }

  private async find(id: string) {
    const load: any = await this.prisma.dispatchLoad.findFirst({ where: { OR: [{ id: clean(id) }, { loadNumber: clean(id) }] }, include: { ...LOAD_INCLUDE, vehicle: true } });
    if (!load) throw new NotFoundException('Trip not found.');
    return load;
  }

  /** Stops in order, each with its slips and their goods. Shared by the trip page and the trip sheet; `withMoney` adds what each customer still owes, for the trip page only. */
  private async stops(load: any, goods: Map<string, SlipGoods[]>, eway: Map<string, any>, withCancelled: boolean, withMoney: boolean) {
    const slips = load.challans.filter((slip: any) => withCancelled || slip.status !== 'cancelled');
    const [orders, lines] = await Promise.all([
      this.prisma.salesOrder.findMany({ where: { id: { in: slips.map((slip: any) => slip.salesOrderId).filter(Boolean) } }, select: { id: true, orderNumber: true } }),
      this.prisma.dispatchLine.findMany({ where: { challanId: { in: slips.map((slip: any) => slip.id) } }, select: { id: true, status: true, cameBackGood: true, cameBackDamaged: true, metadata: true, lot: { select: { shade: true, shadeNotMarked: true } } } }) as Promise<any[]>,
    ]);
    const remarks = await remarksByOrderLine(this.prisma, Array.from(goods.values()).flat().map((row) => row.salesOrderLineId));
    const orderIds = withMoney ? orders.map((row) => row.id) : [];
    const [money, waiting] = await Promise.all([loadOrderMoney(this.prisma, orderIds), waitingByOrder(this.prisma, orderIds)]);
    const orderById = new Map(orders.map((row) => [row.id, row]));
    const lineById = new Map(lines.map((row) => [row.id, row]));
    const stops = new Map<string, any>();
    // Two slips of one order (two godowns) are one amount to collect, said once.
    const dueSaid = new Set<string>();
    for (const slip of slips) {
      const stop = stops.get(slip.customerId) || {
        number: stops.size + 1, customerId: slip.customerId, customerName: slip.customer?.name || 'Customer', phone: slip.customer?.mobile || '', area: clean(slip.customer?.city), address: clean(slip.siteAddress || slip.customer?.siteAddress), collect: 0, waiting: 0, slips: [],
      };
      const items = new Map<string, any>();
      for (const row of goods.get(slip.id) || []) {
        const line = lineById.get(row.dispatchLineId);
        const shade = line?.lot && (cleanShade(line.lot.shade) || line.lot.shadeNotMarked) ? shadeText(line.lot) : '';
        const key = `${row.salesOrderLineId || row.dispatchLineId}:${shade}`;
        const item = items.get(key) || { name: row.name, productId: row.productId, product: row.product, shade, remark: remarks.get(String(row.salesOrderLineId)) || '', quantity: 0, back: 0 };
        item.quantity += row.quantity;
        item.back += num(line?.cameBackGood) + num(line?.cameBackDamaged);
        items.set(key, item);
      }
      const words = (item: any, quantity: number) => (item.product ? sellingText(item.product, quantity) : `${quantity}`);
      const due = slip.salesOrderId ? num(money.get(slip.salesOrderId)?.balance) : 0;
      // Money already handed in and waiting for the office is not asked for again.
      const says = withMoney && OPEN_SLIP.includes(slip.status) && due > 0 && !dueSaid.has(slip.salesOrderId);
      const waits = says ? Math.min(due, waiting.get(slip.salesOrderId) || 0) : 0;
      const collect = says ? (paise(due) - paise(waits)) / 100 : 0;
      if (says) { dueSaid.add(slip.salesOrderId); stop.collect = (paise(stop.collect) + paise(collect)) / 100; stop.waiting = (paise(stop.waiting) + paise(waits)) / 100; }
      const reading = eway.get(slip.id);
      stop.slips.push({
        id: slip.id, challanNumber: slip.challanNumber, status: slip.status, salesOrderId: slip.salesOrderId, orderNumber: orderById.get(slip.salesOrderId)?.orderNumber || null, collect, waiting: waits,
        lrNumber: slip.lrNumber || '', ewayBillNumber: slip.ewayBillNumber || '', ewayBillDate: slip.ewayBillDate ? indiaDayKey(new Date(slip.ewayBillDate)) : '', ewayValidTill: slip.ewayValidTill ? indiaDayKey(new Date(slip.ewayValidTill)) : '', ewayText: reading?.text || '', ewayUrgent: reading?.state === 'expired' && slip.status === 'dispatched',
        weightText: weightText(slip.weightKg == null ? null : num(slip.weightKg), slip.weightEstimated), deliveredAt: slip.deliveredAt,
        items: Array.from(items.values()).map((item) => ({ name: item.name, productId: item.productId, shade: item.shade, remark: item.remark, text: words(item, item.quantity), backText: item.back ? `${words(item, item.back)} came back` : '', weightText: this.itemWeightText(item) })),
      });
      stops.set(slip.customerId, stop);
    }
    return Array.from(stops.values());
  }

  private itemWeightText(item: any) {
    const weight = itemWeight(item.product, item.quantity);
    return weightText(weight.kg, weight.about);
  }

  /** One trip with everything on it, for people with the Transport right. */
  async trip(id: string, seesMoney = true) {
    const load = await this.find(id);
    const [masters, eway, paid, goods] = await Promise.all([
      loadMasters(this.prisma), this.ewayOf([load]), paidFor(this.prisma, 'load', [load.id]), loadSlipGoods(this.prisma, load.challans.map((slip: any) => slip.id)),
    ]);
    const row = this.row(load, masters, eway, paid, seesMoney);
    const vehicle = masters.vehicleOf(load);
    const doorKeys = load.challans.flatMap((slip: any) => [`door:${slip.id}`, `door:${slip.id}:account`]);
    const [stops, rate, payments, requests, received, audits] = await Promise.all([
      this.stops(load, goods, eway, true, seesMoney),
      load.freightTerms === 'customer_pays' ? null : rateAboutLoad(this.prisma, load).then((about) => suggestFreight(this.prisma, about)),
      this.prisma.freightPaymentLine.findMany({ where: { forType: 'load', forId: load.id }, include: { payment: true }, orderBy: { payment: { createdAt: 'desc' } } }) as Promise<any[]>,
      this.prisma.paymentRequest.findMany({ where: { idempotencyKey: { in: doorKeys } }, select: { amount: true, status: true } }),
      this.prisma.customerPayment.findMany({ where: { idempotencyKey: { in: doorKeys }, status: 'posted' }, select: { amount: true } }),
      this.prisma.auditEvent.findMany({ where: { OR: [{ entityType: 'DispatchLoad', entityId: load.id }, { entityType: 'DispatchChallan', entityId: { in: load.challans.map((slip: any) => slip.id) } }] }, orderBy: { createdAt: 'desc' }, take: 200 }),
    ]);
    const users = await this.prisma.user.findMany({ where: { id: { in: Array.from(new Set(audits.map((event) => event.actorUserId))) } }, select: { id: true, name: true } });
    const nameOf = new Map(users.map((user) => [user.id, user.name]));
    const shares = new Map(load.challans.map((slip: any) => [slip.id, num(slip.freightShare)]));
    for (const stop of stops) for (const slip of stop.slips) slip.freightShare = shares.get(slip.id);
    const sum = (rows: any[]) => rows.reduce((total, item) => total + paise(item.amount), 0) / 100;
    const problem = this.backProblem(load);
    return {
      ...row, stopsList: stops, notes: load.notes, sharedBy: load.metadata?.sharedBy || null, rateUsed: load.rateSnapshot || null, rateNow: rate, notWeighedItems: load.metadata?.notWeighed || [],
      papers: vehicle ? paperWarnings(vehicle).map((paper) => ({ text: paper.text, expired: paper.expired })) : [], canReorder: !load.leftAt && row.state === 'loading', canMarkBack: !problem, backProblem: problem,
      payments: payments.map((line) => ({ id: line.payment.id, paymentNumber: line.payment.paymentNumber, amount: num(line.amount), paidOn: line.payment.paidOn, status: line.payment.status, billNumber: line.payment.billNumber })),
      collected: { received: sum(received), waiting: sum(requests.filter((item) => item.status === 'waiting')), notReceived: sum(requests.filter((item) => item.status === 'not_received')) },
      history: audits.filter((event) => seesMoney || !/cost|freight|payment/.test(event.action)).map((event) => ({ id: event.id, at: event.createdAt, text: event.summary, who: nameOf.get(event.actorUserId) || 'System' })),
    };
  }

  /** What the driver carries: no price, no freight and no amount to collect. For whoever may dispatch or manage transport. */
  async sheet(id: string) {
    const load = await this.find(id);
    if (load.transportMode === 'self_pickup') throw new BadRequestException('A customer pickup has no trip sheet.');
    const live = load.challans.filter((slip: any) => slip.status !== 'cancelled');
    if (!live.length) throw new BadRequestException('Every slip of this trip is cancelled. There is nothing to print.');
    const [masters, eway, goods] = await Promise.all([loadMasters(this.prisma), this.ewayOf([load]), loadSlipGoods(this.prisma, live.map((slip: any) => slip.id))]);
    const row = this.row(load, masters, eway, new Map());
    return {
      id: load.id, loadNumber: load.loadNumber, vehicleNumber: row.vehicleNumber, vehicleType: row.vehicleType, driverName: load.driverName, driverPhone: load.driverPhone, transporterName: row.transporterName, notes: load.notes,
      madeAt: load.createdAt, leftAt: load.leftAt, weightText: row.weightText, notWeighed: row.notWeighed, slipCount: row.slipCount, stops: await this.stops(load, goods, eway, false, false),
    };
  }

  /** Puts the stops in another order, until the vehicle has left. */
  setStops(id: string, customerIds: string[], actorUserId: string) {
    return this.saved(async (tx) => {
      const load = await tx.dispatchLoad.findUnique({ where: { id: clean(id) }, include: { challans: { where: { status: { not: 'cancelled' } }, include: { customer: { select: { name: true } } } } } });
      if (!load) throw new NotFoundException('Trip not found.');
      if (load.leftAt) throw new BadRequestException('The vehicle has left, so the order of the stops is final.');
      const names = new Map<string, string>(load.challans.map((slip: any) => [slip.customerId, slip.customer?.name || 'Customer']));
      const wanted = Array.from(new Set((customerIds || []).map(clean)));
      if (wanted.length !== names.size || wanted.some((customerId) => !names.has(customerId))) throw new BadRequestException('The stops of this trip have changed. Refresh and try again.');
      for (const [index, customerId] of wanted.entries()) await tx.dispatchChallan.updateMany({ where: { loadId: load.id, customerId }, data: { stopOrder: index + 1 } });
      await tx.dispatchLoad.update({ where: { id: load.id }, data: { updatedAt: new Date() } });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'dispatch_load.stops', entityType: 'DispatchLoad', entityId: load.id, summary: `Stops of ${load.loadNumber}: ${wanted.map((customerId, index) => `${index + 1}. ${names.get(customerId)}`).join(', ')}`.slice(0, 1000), metadata: { customerIds: wanted } } });
      return { id: load.id };
    });
  }

  /** LR and e-way details of one slip or several. They can be filled in, or extended, while the goods are on the way. */
  savePapers(rows: Array<PapersInput & { slipId: string }>, actorUserId: string) {
    if (!rows?.length || rows.length > 60) throw new BadRequestException('Choose between 1 and 60 slips.');
    const read = rows.map((row) => ({ id: clean(row.slipId), data: readPapers(row) }));
    return this.saved(async (tx) => {
      const slips: any[] = await tx.dispatchChallan.findMany({ where: { id: { in: read.map((row) => row.id) } } });
      const byId = new Map(slips.map((slip) => [slip.id, slip]));
      for (const { id, data } of read) {
        const slip = byId.get(id);
        if (!slip) throw new NotFoundException('A slip was not found. Refresh the page.');
        if (slip.status === 'cancelled') throw new BadRequestException(`${slip.challanNumber} is cancelled.`);
        const changed = Object.keys(data).filter((key) => String(slip[key]?.toISOString?.() ?? slip[key] ?? '') !== String(data[key]?.toISOString?.() ?? data[key] ?? ''));
        if (!changed.length) continue;
        const only = (from: any) => Object.fromEntries(changed.map((key) => [key, from[key] ?? null]));
        await tx.dispatchChallan.update({ where: { id }, data: { ...only(data), updatedAt: new Date() } });
        const after = { ...slip, ...data };
        await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'dispatch_challan.papers', entityType: 'DispatchChallan', entityId: id, summary: `${slip.challanNumber}: LR ${after.lrNumber || 'not written'}, e-way bill ${after.ewayBillNumber || 'not written'}${after.ewayValidTill ? ` valid till ${indiaDayKey(new Date(after.ewayValidTill))}` : ''}`, metadata: { before: only(slip), after: only(data) } } });
      }
      return read.map((row) => ({ id: row.id }));
    });
  }

  saveCosts(id: string, input: TripCostInput, actorUserId: string) {
    return this.saved(async (tx) => {
      const load = await tx.dispatchLoad.findUnique({ where: { id: clean(id) }, select: { id: true, transportMode: true } });
      if (!load) throw new NotFoundException('Trip not found.');
      if (load.transportMode === 'self_pickup') throw new BadRequestException('The customer collected these goods, so there is no freight.');
      const row = await saveCostsTx(tx, load.id, input, actorUserId);
      return { id: row.id, cost: tripCostPaise(row) / 100 };
    });
  }

  /** Why the vehicle cannot be marked back yet. Empty when it can. */
  private backProblem(load: any): string {
    if (load.transportMode === 'self_pickup') return 'The customer collected these goods.';
    if (load.returnedAt) return 'The vehicle is already marked back.';
    if (!load.leftAt) return 'The vehicle has not left yet.';
    const open = load.challans.filter((slip: any) => OPEN_SLIP.includes(slip.status));
    const say = (status: string, text: string) => { const rows = open.filter((slip: any) => slip.status === status); return rows.length ? [`${rows.map((slip: any) => slip.challanNumber).join(', ')} ${text}`] : []; };
    return [...say('dispatched', 'still to be closed as delivered, part delivered or failed'), ...say('failed_delivery', 'failed, and its goods are not taken back yet'), ...say('pending', 'not sent')].join('. ');
  }

  markBack(id: string, actorUserId: string) {
    return this.saved(async (tx) => {
      const load = await tx.dispatchLoad.findUnique({ where: { id: clean(id) }, include: { challans: { select: { challanNumber: true, status: true } } } });
      if (!load) throw new NotFoundException('Trip not found.');
      if (load.returnedAt) return { id: load.id, returnedAt: load.returnedAt };
      const problem = this.backProblem(load);
      if (problem) throw new BadRequestException(`${problem}.`.replace('..', '.'));
      const now = new Date();
      await tx.dispatchLoad.update({ where: { id: load.id }, data: { returnedAt: now, returnedBy: actorUserId, updatedAt: now } });
      await tx.auditEvent.create({ data: { id: ulid(), actorUserId, action: 'dispatch_load.back', entityType: 'DispatchLoad', entityId: load.id, summary: `${load.vehicleNumber || 'The vehicle'} came back. ${load.loadNumber} is closed`, metadata: {} } });
      return { id: load.id, returnedAt: now };
    });
  }
}
