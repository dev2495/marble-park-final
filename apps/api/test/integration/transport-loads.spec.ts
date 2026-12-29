import { Harness, Session, stamp } from '../harness';
import { Transport, message, ok, today, withRight } from '../transport-helpers';

/** Transport (plan of 23 Dec 2026, section 11): masters, rates, weight, terms, shares, stops and papers of a load. */
describe('transport: masters and loads', () => {
  let h: Harness; let admin: Session; let dispatch: Session; let t: Transport;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); dispatch = await h.as('dispatch_ops'); t = new Transport(h, admin); });
  afterAll(async () => { await setLimit(50000); await h.close(); });
  const setLimit = async (ewayReminderValue: number) => { const row = await h.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' } }); if (row) await h.prisma.appSetting.update({ where: { id: row.id }, data: { ewayReminderValue } }); };
  const plate = () => `GJ 05 ${stamp().slice(-6)}`;
  const reasons = (entityId: string, use: string) => h.prisma.reasonUse.findMany({ where: { entityId, use } });

  it('a vehicle is one record however its number is typed, and a transporter however its name is', async () => {
    const number = plate();
    const vehicle = await t.save('Vehicle', { number: number.toLowerCase(), own: true, capacityKg: 900, insuranceTill: today(200) });
    expect(vehicle).toMatchObject({ number: number.replace(/ /g, ''), displayNumber: number, own: true, transporterId: null });
    expect(message(await t.saveRaw('Vehicle', { number: number.replace(/ /g, '-'), own: true }))).toMatch(/already saved/);
    const name = `Roadlines ${stamp()}`;
    const transporter = await t.save('Transporter', { name, phone: '9876500000', city: 'Surat' });
    expect(message(await t.saveRaw('Transporter', { name: `  ${name.toUpperCase()} ` }))).toMatch(/already saved/);
    expect(message(await t.saveRaw('Vehicle', { number: plate(), own: false }))).toMatch(/whose vehicle/);
    expect(message(await t.saveRaw('Vehicle', { number: plate(), own: true, insuranceTill: '2026-02-31' }))).toMatch(/enter a date/);

    // Changing keeps what it was; a master is switched off, never deleted.
    await t.save('Transporter', { id: transporter.id, name, city: 'Navsari', active: false });
    const event = (await h.prisma.auditEvent.findFirst({ where: { entityId: transporter.id, action: 'transporter.update' } }))!;
    expect(event.metadata).toMatchObject({ before: { city: 'Surat', phone: '9876500000' }, after: { city: 'Navsari', status: 'inactive' } });
    const choices = ok(await dispatch.gqlRaw(`{ transportChoices }`), 'transportChoices');
    expect(choices.transporters.some((row: any) => row.id === transporter.id)).toBe(false);
    expect(choices.vehicles.find((row: any) => row.vehicleNumber === number)).toMatchObject({ saved: true, own: true, capacityKg: 900 });
  });

  it('an unknown vehicle still works, is saved when asked, and older loads and slips are matched by number and name', async () => {
    const number = plate(); const name = `Carrier ${stamp()}`;
    const one = await t.ready(2);
    const first = await t.load({ orders: [one.entry], transportMode: 'transporter', vehicleNumber: number, transporterName: name });
    expect(await t.row(first.id)).toMatchObject({ vehicleId: null, transporterId: null, vehicleNumber: number, transporterName: name });
    const two = await t.ready(2);
    const second = await t.load({ orders: [two.entry], transportMode: 'transporter', vehicleNumber: number.replace(/ /g, ''), transporterName: name.toUpperCase(), driverName: 'Driver Two', driverPhone: '9876501234', vehicleType: 'Truck', saveVehicle: true });
    const vehicle = (await h.prisma.vehicle.findUnique({ where: { number: number.replace(/ /g, '') } }))!;
    expect(vehicle).toMatchObject({ own: false, vehicleType: 'Truck', driverName: 'Driver Two', driverPhone: '9876501234' });
    expect(await t.row(second.id)).toMatchObject({ vehicleId: vehicle.id, transporterId: vehicle.transporterId });
    // The first load keeps its text and is still found under the saved records.
    expect(await t.row(first.id)).toMatchObject({ vehicleId: null, vehicleNumber: number });
    expect((await t.trips({ view: 'all', transporterId: vehicle.transporterId! })).rows.map((row: any) => row.id).sort()).toEqual([first.id, second.id].sort());
    expect((await t.trips({ view: 'all', vehicleId: vehicle.id })).total).toBe(2);
    expect((await t.trips({ view: 'all', search: number.replace(/ /g, '').toLowerCase() })).total).toBe(2);
    // A slip from before loads, with other spacing.
    const old = await t.ready(1);
    const { challan } = await old.w.ship(old.order.id);
    await h.prisma.dispatchChallan.update({ where: { id: challan.id }, data: { vehicleNumber: number.replace(/ /g, '-'), transporterName: name } });
    const fleet = ok(await admin.gqlRaw(`{ transportFleet }`), 'transportFleet');
    expect(fleet.vehicles.find((row: any) => row.id === vehicle.id).trips).toBe(3);
    expect(fleet.transporters.find((row: any) => row.id === vehicle.transporterId).trips).toBe(3);
  });

  it('suggests the most specific rate, keeps it on the load, and asks why another amount was paid', async () => {
    const city = `Area ${stamp()}`;
    const transporter = await t.save('Transporter', { name: `Rates ${stamp()}` });
    await t.save('FreightRate', { area: city, basis: 'trip', amount: 900 });
    const exact = await t.save('FreightRate', { transporterId: transporter.id, area: city, basis: 'kg', amount: 2.5, minimum: 200 });
    const a = await t.ready(4, { city, weightKg: 30.5 }); // 122 kg
    const input = { orders: [a.entry], transportMode: 'transporter', transporterName: transporter.name, vehicleNumber: plate(), leavesNow: false };
    const look = async (s: Session) => ok(await s.gqlRaw(`query($input: LoadPreviewInput!) { dispatchLoadPreview(input: $input) }`, { input: { transportMode: 'transporter', transporterName: transporter.name, orders: [a.entry] } }), 'dispatchLoadPreview');
    expect(await look(admin)).toMatchObject({ weightKg: 122, about: false, boxes: 4, stops: 1, notWeighed: [], rate: { rateId: exact.id, suggested: 305 } });
    // Dispatch plans by weight and boxes; the rate is not sent.
    const plain = await look(dispatch);
    expect(plain).toMatchObject({ weightKg: 122, boxes: 4, stops: 1 });
    expect(JSON.stringify(plain)).not.toMatch(/305|suggested/);

    expect(message(await t.loadRaw({ ...input, freightCost: 400 }))).toMatch(/saved rate comes to ₹305.*choose why/);
    expect(await h.prisma.dispatchChallan.count({ where: { salesOrderId: a.order.id } })).toBe(0); // refused whole
    const load = await t.load({ ...input, freightCost: 400, freightReason: 'Longer distance' });
    const row = await t.row(load.id);
    expect(row.rateSnapshot).toMatchObject({ rateId: exact.id, basis: 'kg', amount: 2.5, minimum: 200, suggested: 305, reason: 'Longer distance' });
    expect(await reasons(load.id, 'freight_change')).toHaveLength(1);

    // Later the rate changes; the load keeps the one it was made with.
    await t.save('FreightRate', { id: exact.id, transporterId: transporter.id, area: city, basis: 'kg', amount: 9, minimum: 0 });
    expect((await t.row(load.id)).rateSnapshot).toMatchObject({ amount: 2.5, suggested: 305 });
    // The suggested amount needs no reason, and a load without a rate just takes the amount.
    const b = await t.ready(1, { city: `Elsewhere ${stamp()}` });
    expect((await t.row((await t.load({ ...input, orders: [b.entry], freightCost: 640 })).id)).rateSnapshot).toBeNull();
  });

  it('shares add up to the paisa, by weight when every item has one, else by value', async () => {
    const a = await t.ready(3, { weightKg: 10.333 }); const b = await t.ready(7, { weightKg: 3.111 }); const c = await t.ready(1, { weightKg: 0.007 });
    const load = await t.load({ orders: [a.entry, b.entry, c.entry], leavesNow: false, freightCost: 1000.01, loadingCost: 33.33, otherCost: 0.67, otherCostReason: 'Toll or parking' });
    // 31.00, 21.78 and 0.01 of 52.79 kg share 1034.01: 607.2042, 426.6099 and 0.1959. The two paise left go to the largest remainders.
    expect(await t.shares(load.id)).toEqual([60720, 42661, 20]);
    expect((await t.shares(load.id)).reduce((sum, part) => sum + part, 0)).toBe(103401);
    const row = await t.row(load.id);
    // 30.999 + 21.777 + 0.007 = 52.783 kg: the whole load is rounded once.
    expect([Number(row.weightKg), row.weightEstimated, (row.metadata as any).sharedBy, row.otherCostReason]).toEqual([52.78, false, 'weight', 'Toll or parking']);
    expect(await reasons(load.id, 'trip_cost')).toMatchObject([{ label: 'Toll or parking' }]);

    // One item nobody can weigh: it is named, and the cost goes by value of the goods instead.
    const d = await t.ready(1, { rate: 1000 }); const e = await t.ready(2, { rate: 1000, weightKg: 4 });
    const mixed = await t.load({ orders: [d.entry, e.entry], leavesNow: false, freightCost: 100 });
    expect(await t.shares(mixed.id)).toEqual([3333, 6667]);
    expect(((await t.row(mixed.id)).metadata as any).notWeighed).toMatchObject([{ productId: d.w.product.id }]);
    expect((await t.trip(mixed.id)).notWeighed).toEqual([d.w.product.name]);
    // Its weight is written: the load is weighed again and shared by weight.
    ok(await dispatch.gqlRaw(`mutation($id: ID!, $kg: Float) { setItemWeight(productId: $id, weightKg: $kg) }`, { id: d.w.product.id, kg: 24 }), 'setItemWeight');
    expect(await t.shares(mixed.id)).toEqual([7500, 2500]);
  });

  it('another amount, other terms or a cancelled slip lays the cost out again', async () => {
    const [a, b, c] = [await t.ready(1, { weightKg: 1 }), await t.ready(1, { weightKg: 1 }), await t.ready(1, { weightKg: 1 })];
    const load = await t.load({ orders: [a.entry, b.entry, c.entry], leavesNow: false, freightCost: 100 });
    expect(await t.shares(load.id)).toEqual([3334, 3333, 3333]);
    ok(await t.costs(load.id, { freightCost: 200, loadingCost: 1 }), 'saveTripCosts');
    expect(await t.shares(load.id)).toEqual([6700, 6700, 6700]);
    ok(await t.cancel(load.slips[1].id), 'cancelChallan');
    expect(await t.shares(load.id)).toEqual([10050, 0, 10050]);

    // The customer pays the transporter: nothing of it is ours.
    expect(message(await t.costs(load.id, { freightTerms: 'customer_pays', freightCost: 200 }))).toMatch(/customer pays the transporter/);
    ok(await t.costs(load.id, { freightTerms: 'customer_pays' }), 'saveTripCosts');
    expect(await t.shares(load.id)).toEqual([0, 0, 0]);
    expect(await t.row(load.id)).toMatchObject({ freightTerms: 'customer_pays' });
    ok(await t.costs(load.id, { freightTerms: 'charged', freightCost: 50.05 }), 'saveTripCosts');
    expect(await t.shares(load.id)).toEqual([2503, 0, 2502]);
    expect(message(await t.costs(load.id, { otherCost: 40 }))).toMatch(/what the other cost is for/);

    // Every slip cancelled before leaving: the trip costs nothing.
    ok(await t.cancel(load.slips[0].id), 'cancelChallan'); ok(await t.cancel(load.slips[2].id), 'cancelChallan');
    expect(Number((await t.row(load.id)).freightCost)).toBe(0);
    expect((await h.prisma.auditEvent.findMany({ where: { entityId: load.id }, orderBy: { createdAt: 'asc' } })).map((row) => row.action)).toEqual(['dispatch_load.costs', 'dispatch_load.create', 'dispatch_load.costs', 'dispatch_load.costs', 'dispatch_load.costs', 'dispatch_load.cancelled']);
  });

  it('warns, and never stops: overweight, no freight charge on the order, papers of the vehicle', async () => {
    const number = plate();
    await t.save('Vehicle', { number, own: true, capacityKg: 50, permitTill: today(-3) });
    const a = await t.ready(2, { weightKg: 40, charges: [{ kind: 'freight', label: 'Freight', amount: 300 }] }); const b = await t.ready(1, { weightKg: 1 });
    const input = { transportMode: 'own_vehicle', vehicleNumber: number.toLowerCase(), orders: [a.entry, b.entry] };
    const preview = ok(await admin.gqlRaw(`query($input: LoadPreviewInput!) { dispatchLoadPreview(input: $input) }`, { input }), 'dispatchLoadPreview');
    expect(preview).toMatchObject({ weightKg: 81, overKg: 31, noFreightCharge: [b.order.orderNumber], vehicle: { saved: true, capacityKg: 50, papers: ['Permit ran out 3 days ago'] } });
    const load = await t.load({ ...input, freightTerms: 'charged', leavesNow: false });
    expect(await t.trip(load.id)).toMatchObject({ overKg: 31, weightText: '81 kg', papers: [{ expired: true }] });
  });

  it('stops: one for each customer, in the order chosen, changed until the vehicle leaves', async () => {
    const [a, b, c] = [await t.ready(1), await t.ready(1), await t.ready(1)];
    const load = await t.load({ orders: [b.entry, a.entry, c.entry], leavesNow: false });
    const order = async () => (await t.trip(load.id)).stopsList.map((stop: any) => stop.customerId);
    const [A, B, C] = [a.w.customer.id, b.w.customer.id, c.w.customer.id];
    expect(await order()).toEqual([B, A, C]);
    const stops = (customerIds: string[], s = dispatch) => s.gqlRaw(`mutation($id: ID!, $customerIds: [ID!]!) { setTripStops(id: $id, customerIds: $customerIds) }`, { id: load.id, customerIds });
    ok(await stops([C, B, A]), 'setTripStops');
    expect(await order()).toEqual([C, B, A]);
    expect(message(await stops([C, B]))).toMatch(/have changed/);
    ok(await t.left(load.slips.map((slip: any) => slip.id)), 'markSlipsLeft');
    expect(message(await stops([A, B, C]))).toMatch(/final/);

    // The driver's page follows the stops and carries no money at all.
    const sheet = ok(await dispatch.gqlRaw(`query($id: ID!) { tripSheet(id: $id) }`, { id: load.id }), 'tripSheet');
    expect(sheet.stops.map((stop: any) => [stop.number, stop.customerId])).toEqual([[1, C], [2, B], [3, A]]);
    expect(sheet.stops[0]).toMatchObject({ customerName: c.w.customer.name, slips: [{ items: [{ name: c.w.product.name }] }] });
    expect(JSON.stringify(sheet)).not.toMatch(/freight|cost|price|rate|1180|"collect"/i);
  });

  it('LR and e-way bill: the same for all when the load is made, then by slip; the reminder follows the setting', async () => {
    const big = await t.ready(3, { rate: 20000 }); const small = await t.ready(1, { rate: 100 });
    await setLimit(50000);
    const load = await t.load({ orders: [big.entry, small.entry], lrNumber: 'LR-77' });
    const slips = await h.prisma.dispatchChallan.findMany({ where: { loadId: load.id }, orderBy: { challanNumber: 'asc' } });
    expect(slips.map((slip) => slip.lrNumber)).toEqual(['LR-77', 'LR-77']);
    const flags = async () => (await t.trips({ view: 'action', search: load.loadNumber })).rows[0].flags.map((flag: any) => flag.key);
    expect(await flags()).toEqual(['eway', 'road']); // only the slip above the value
    await setLimit(0);
    expect(await flags()).toEqual(['road']);
    await setLimit(50000);
    const papers = (rows: any[]) => dispatch.gqlRaw(`mutation($rows: [SlipPapersInput!]!) { saveSlipPapers(rows: $rows) }`, { rows });
    expect(message(await papers([{ slipId: slips[0].id, ewayBillNumber: '12AB' }]))).toMatch(/12 digits/);
    ok(await papers([{ slipId: slips[0].id, ewayBillNumber: '1234 5678 9012', ewayValidTill: today(3) }]), 'saveSlipPapers');
    expect(await flags()).toEqual(['road']);
    expect((await h.prisma.dispatchChallan.findUnique({ where: { id: slips[0].id } }))).toMatchObject({ ewayBillNumber: '123456789012', lrNumber: 'LR-77' }); // what was not sent stays
    ok(await papers([{ slipId: slips[0].id, ewayValidTill: today(1) }]), 'saveSlipPapers');
    expect(await flags()).toEqual(['eway', 'road']);
    ok(await papers([{ slipId: slips[0].id, ewayValidTill: today(-1) }]), 'saveSlipPapers');
    expect(await flags()).toEqual(['eway_expired', 'road']);
    const desk = ok(await dispatch.gqlRaw(`query($search: String) { dispatchDesk(stage: "road", search: $search) }`, { search: load.loadNumber }), 'dispatchDesk');
    expect(desk.rows[0].slips.map((slip: any) => slip.ewayUrgent)).toEqual([true, false]);
  });

  it('"vehicle came back" waits until every slip is closed or its goods are back', async () => {
    const [a, b] = [await t.ready(1), await t.ready(1)];
    const load = await t.load({ orders: [a.entry, b.entry], leavesNow: false });
    const [one, two] = load.slips.map((slip: any) => slip.id);
    expect(message(await t.back(load.id))).toMatch(/not left/);
    ok(await t.left([one, two]), 'markSlipsLeft');
    ok(await t.deliver([one]), 'confirmDeliveries');
    expect(message(await t.back(load.id))).toMatch(/still to be closed/);
    ok(await t.fail(two), 'reportFailedDelivery');
    expect(message(await t.back(load.id))).toMatch(/not taken back/);
    ok(await t.cancel(two), 'cancelChallan');
    expect((await t.trips({ view: 'action', flag: 'to_close', search: load.loadNumber })).total).toBe(1);
    ok(await new Transport(h, dispatch, admin).back(load.id), 'markTripBack');
    expect(await t.row(load.id)).toMatchObject({ returnedBy: dispatch.userId, returnedAt: expect.any(Date) });
    ok(await t.back(load.id), 'markTripBack'); // pressed twice
    expect(await h.prisma.auditEvent.count({ where: { entityId: load.id, action: 'dispatch_load.back' } })).toBe(1);
    expect((await t.trips({ view: 'action', search: load.loadNumber })).total).toBe(0);
  });

  it('a hired vehicle that left without its freight, or late, is asked about', async () => {
    const a = await t.ready(1);
    const load = await t.load({ orders: [a.entry], transportMode: 'transporter', transporterName: `Late ${stamp()}`, vehicleNumber: plate() });
    const flags = async () => (await t.trips({ view: 'action', search: load.loadNumber })).rows[0]?.flags.map((flag: any) => flag.key);
    expect(await flags()).toEqual(['no_freight', 'road']);
    ok(await t.costs(load.id, { freightCost: 0 }), 'saveTripCosts'); // said to be nothing
    expect(await flags()).toEqual(['road']);
    await h.prisma.dispatchLoad.update({ where: { id: load.id }, data: { leftAt: new Date(Date.now() - 3 * 86400000) } });
    expect(await flags()).toEqual(['late', 'unsigned', 'road']);
  });

  it('rights: sales see nothing of it; dispatch sees and enters no cost; others need the Transport right', async () => {
    const sales = await h.as('sales');
    for (const query of ['{ transportTrips }', '{ transportFleet }', '{ freightRates }', '{ freightDues }', '{ freightPayments }', '{ transportChoices }', '{ ownerReport(kind: "transport") }']) expect((await sales.gqlRaw(query)).errors?.length).toBe(1);
    expect((await sales.gqlRaw(`mutation { saveTransporter(input: { name: "Nope" }) }`)).errors?.length).toBe(1);
    const a = await t.ready(1);
    const load = await t.load({ orders: [a.entry], leavesNow: false, freightCost: 77 });
    const deskTrip = async (s: Session) => ok(await s.gqlRaw(`query($search: String) { dispatchDesk(stage: "loading", search: $search) }`, { search: load.loadNumber }), 'dispatchDesk').rows[0];
    expect((await deskTrip(admin)).freightCost).toBe(77);
    expect(await deskTrip(dispatch)).not.toHaveProperty('freightCost');
    expect(await deskTrip(await h.as('sales_manager'))).not.toHaveProperty('freightCost');
    // The rows sales and stock staff do read never carry it either.
    const quoted = await h.world(admin, { stock: 1 });
    const quote = await quoted.createQuote([quoted.line({ qty: 1 })]);
    const order = await quoted.convertQuote(quote.id);
    await t.load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await h.prisma.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: order.id } })).id, quantity: 1 }] }], freightCost: 55 });
    const timeline = JSON.stringify(await admin.gql(`query($id: ID!) { leadTimeline(id: $id) }`, { id: quote.leadId }));
    expect(timeline).toMatch(/challanNumber/);
    expect(timeline).not.toMatch(/freightShare/);
    expect(JSON.stringify(await (await h.as('sales_manager')).gql(`query($id: ID!) { dispatchChallan(id: $id) }`, { id: load.slips[0].id }))).not.toMatch(/freightShare/);
    await withRight(h, dispatch, 'transport.manage', false, async () => {
      const mine = t.as(dispatch);
      expect(await deskTrip(dispatch)).not.toHaveProperty('freightCost');
      const b = await t.ready(1);
      expect(message(await mine.loadRaw({ orders: [b.entry], freightCost: 10 }))).toMatch(/Dispatch does not enter amounts/);
      expect((await mine.load({ orders: [b.entry], leavesNow: false })).slips).toHaveLength(1);
      expect((await mine.costs(load.id, { freightCost: 1 })).errors?.length).toBe(1);
      expect((await dispatch.gqlRaw(`query($id: ID!) { transportTrip(id: $id) }`, { id: load.id })).errors?.length).toBe(1);
      expect((await dispatch.gqlRaw(`query($id: ID!) { tripSheet(id: $id) }`, { id: load.id })).errors).toBeUndefined();
    });
  });
});
