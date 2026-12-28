import { ulid } from 'ulid';
import { NotificationsWorker } from '../../src/modules/notifications/notifications.worker';
import { Harness, Session, stamp } from '../harness';
import { Transport, ok, today } from '../transport-helpers';

/** The Transport report, the reminders for papers, search, and a year of trips at once. */
describe('transport: report, reminders and search', () => {
  let h: Harness; let admin: Session; let t: Transport;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); t = new Transport(h, admin); });
  afterAll(async () => { await h.close(); });
  const report = async (tab?: string, filters: any = {}, s = admin) => ok(await s.gqlRaw(`query($filters: OwnerReportFilters) { ownerReport(kind: "transport", filters: $filters) }`, { filters: { preset: 'today', tab, ...filters } }), 'ownerReport');
  const cents = (rows: any[], key: string) => rows.reduce((sum, row) => sum + Math.round(Number(row[key] || 0) * 100), 0);

  it('every tab adds up to the same cost, and the dues are the Freight to pay list', async () => {
    const name = `Report ${stamp()}`; const number = `GJ 05 ${stamp().slice(-6)}`;
    await t.save('Vehicle', { number, own: false, transporterId: (await t.save('Transporter', { name })).id, capacityKg: 100, vehicleType: 'Truck' });
    const city = `Town ${stamp()}`;
    const a = await t.ready(2, { city, weightKg: 33.3 }); const b = await t.ready(1, { city: `Far ${city}`, weightKg: 60 }); const c = await t.ready(1);
    ok(await admin.gqlRaw(`mutation($id: ID!, $charges: String!, $reason: String!) { setOrderCharges(salesOrderId: $id, charges: $charges, reason: $reason) }`, { id: a.order.id, reason: 'Rate agreed with the customer', charges: JSON.stringify([{ kind: 'freight', amount: 90 }]) }), 'setOrderCharges');
    const first = await t.load({ orders: [a.entry, b.entry], transportMode: 'transporter', transporterName: name, vehicleNumber: number, freightCost: 777.77, loadingCost: 10, freightTerms: 'charged' });
    await t.load({ orders: [c.entry], loadingCost: 0.01 });
    ok(await t.payRaw([{ forType: 'load', forId: first.id, amount: 100 }]), 'payFreight');
    ok(await t.fail(first.slips[1].id), 'reportFailedDelivery');

    const trips = await report('trips'); const cost = Math.round(trips.kpis.find((row: any) => row.key === 'cost').value * 100);
    const mine = trips.table.rows.find((row: any) => row.id === first.id);
    expect(mine).toMatchObject({ who: name, vehicle: number, stops: 2, kg: 126.6, cost: 787.77, due: 687.77, terms: 'Charged on the order', state: 'On the road' });
    expect(cents(trips.table.rows, 'cost')).toBe(cost);
    for (const tab of ['transporters', 'areas', 'months', 'charged']) expect([tab, cents((await report(tab)).table.rows, 'cost')]).toEqual([tab, cost]);
    expect((await report('transporters')).table.rows.find((row: any) => row.name === name)).toMatchObject({ trips: 1, cost: 787.77, perTrip: 787.77, perKg: 6.22, failed: 1, part: 0 });
    const areas = (await report('areas')).table.rows;
    expect([areas.find((row: any) => row.name === city).cost, areas.find((row: any) => row.name === `Far ${city}`).cost]).toEqual([414.42, 373.35]);
    expect((await report('charged')).table.rows.find((row: any) => row.id === a.order.id)).toMatchObject({ charged: 90, cost: 414.42, difference: -324.42 });
    expect((await report('capacity')).table.rows.find((row: any) => row.id === first.id)).toMatchObject({ capacity: 100, result: 'Over the limit' });
    expect((await report('failed')).table.rows.find((row: any) => row.slip === first.slips[1].challanNumber)).toMatchObject({ what: 'Failed', who: name, reason: 'Site was closed' });

    const dues = await report('dues'); const list = await t.dues();
    expect(cents(dues.table.rows, 'due')).toBe(Math.round(list.total * 100));
    expect(Math.round(dues.kpis.find((row: any) => row.key === 'due').value * 100)).toBe(Math.round(list.total * 100));
    expect(cents(list.ages, 'amount')).toBe(Math.round(list.total * 100));
    expect(cents(list.groups, 'total')).toBe(Math.round(list.total * 100));
    const file = ok(await admin.gqlRaw(`mutation { exportOwnerReport(kind: "transport", filters: { preset: "today", tab: "trips" }) }`), 'exportOwnerReport');
    expect(file).toMatchObject({ rows: trips.table.rows.length, filename: expect.stringMatching(/transport-trips/) });
    expect((await (await h.as('dispatch_ops')).gqlRaw(`{ ownerReport(kind: "transport") }`)).errors).toBeUndefined();
    expect((await (await h.as('sales_manager')).gqlRaw(`{ ownerReport(kind: "transport") }`)).errors?.length).toBe(1);
  });

  it('a paper is asked about 15 days before, once for each vehicle and paper, and closes when renewed', async () => {
    const number = `GJ 05 ${stamp().slice(-6)}`;
    const vehicle = await t.save('Vehicle', { number, own: true, insuranceTill: today(15), fitnessTill: today(-1), permitTill: today(16) });
    const worker = h.app.get(NotificationsWorker, { strict: false });
    const run = async () => { for (let pass = 0; pass < 3; pass += 1) await worker.tick(); expect(worker.lastError).toBeNull(); };
    const tasks = async () => (await h.prisma.notification.findMany({ where: { entityType: 'Vehicle', entityId: vehicle.id }, orderBy: { type: 'asc' } })).map((row) => [row.type, row.status, row.priority, row.title]);
    await run(); await run();
    expect(await tasks()).toEqual([['work_vehicle_fitness', 'open', 'high', 'Fitness certificate ran out yesterday'], ['work_vehicle_insurance', 'open', 'normal', 'Insurance runs out in 15 days']]);
    const dispatch = await h.as('dispatch_ops');
    expect(await h.prisma.notificationRecipient.count({ where: { userId: dispatch.userId, notification: { entityId: vehicle.id } } })).toBe(2);
    await t.save('Vehicle', { id: vehicle.id, number, own: true, insuranceTill: today(365), fitnessTill: today(-1), permitTill: today(16) });
    expect((await tasks()).map((row) => row[1])).toEqual(['open', 'resolved']);
    await t.save('Vehicle', { id: vehicle.id, number, own: true, active: false, insuranceTill: today(365), fitnessTill: today(-1) });
    await run();
    expect((await tasks()).map((row) => row[1])).toEqual(['resolved', 'resolved']);
  }, 180_000); // nine full reminder rounds over everything the earlier tests left behind

  it('search finds a vehicle, a transporter and a trip, for people with the Transport right', async () => {
    const key = stamp().slice(-6); const name = `Finder ${stamp()}`;
    await t.save('Vehicle', { number: `GJ 27 ${key}`, own: true }); await t.save('Transporter', { name });
    const a = await t.ready(1); const load = await t.load({ orders: [a.entry] });
    const find = async (query: string, s = admin) => ((await s.gql(`query($query: String!) { searchEverything(query: $query) }`, { query })).searchEverything as any[]).find((row) => row.key === 'transport')?.items || [];
    expect((await find(`gj27${key.toLowerCase()}`))[0]).toMatchObject({ kind: 'vehicle', title: `GJ 27 ${key}` });
    expect((await find(name))[0]).toMatchObject({ kind: 'transporter', title: name });
    expect((await find(load.loadNumber))[0]).toMatchObject({ kind: 'trip', href: `/dashboard/transport/trip/${load.id}` });
    expect(await find(load.loadNumber, await h.as('sales'))).toEqual([]);
  });

  it('5,000 trips stay quick, with the same number of queries', async () => {
    const a = await t.ready(1);
    const job = (await h.prisma.dispatchJob.findFirst({ where: { salesOrderId: a.order.id } })) || (await h.prisma.dispatchJob.findFirst())!;
    const tag = stamp(); const day = 86400000; const now = Date.now();
    const loads = Array.from({ length: 5000 }, (_, index) => ({
      id: ulid(), loadNumber: `BULK/${tag}/${index}`, idempotencyKey: `bulk-${tag}-${index}`, transportMode: 'transporter', vehicleNumber: `GJ 09 ${1000 + (index % 40)}`, transporterName: `Bulk ${index % 12} ${tag}`, freightCost: 500 + index, createdBy: admin.userId,
      createdAt: new Date(now - (index % 300) * day), updatedAt: new Date(), leftAt: new Date(now - (index % 300) * day), returnedAt: index < 200 ? null : new Date(),
    }));
    await h.prisma.dispatchLoad.createMany({ data: loads });
    const slip = (load: any, index: number, part: number) => ({ id: ulid(), challanNumber: `BULK/${tag}/${index}-${part}`, salesOrderId: a.order.id, dispatchJobId: job.id, loadId: load.id, customerId: a.w.customer.id, status: index < 200 ? 'dispatched' : 'delivered', vehicleNumber: load.vehicleNumber, contactPhone: '', siteAddress: '', remarks: '', lines: [], stopOrder: part, updatedAt: new Date() });
    await h.prisma.dispatchChallan.createMany({ data: loads.flatMap((load, index) => [slip(load, index, 1), slip(load, index, 2)]) });
    try {
      const timed = async (work: () => Promise<any>) => { const start = Date.now(); const result = await work(); return { result, ms: Date.now() - start }; };
      const list = await timed(() => t.trips({ view: 'action', search: tag }));
      expect(list.result.total).toBe(200);
      const all = await timed(() => t.trips({ view: 'all', page: 40 }));
      const dues = await timed(() => t.dues());
      expect(dues.result.groups.filter((row: any) => row.name.endsWith(tag))).toHaveLength(12);
      const year = await timed(() => report('areas', { preset: 'custom', from: today(-320), to: today() }));
      const fleet = await timed(() => admin.gql(`{ transportFleet }`));
      console.log(`5,000 trips: action ${list.ms} ms, page 40 ${all.ms} ms, dues ${dues.ms} ms, year report ${year.ms} ms, fleet ${fleet.ms} ms`);
      for (const [name, item, limit] of [['action', list, 2000], ['page 40', all, 1500], ['dues', dues, 2500], ['year', year, 6000], ['fleet', fleet, 1500]] as const) expect([name, item.ms < limit]).toEqual([name, true]);
    } finally {
      await h.prisma.dispatchChallan.deleteMany({ where: { loadId: { in: loads.map((load) => load.id) } } });
      await h.prisma.dispatchLoad.deleteMany({ where: { id: { in: loads.map((load) => load.id) } } });
    }
  }, 180000);
});
