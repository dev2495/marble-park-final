import { Harness, Session, stamp } from '../harness';
import { createBoxedTile, orderLines, tileLine } from '../stock-helpers';
import { Transport, message, ok, today } from '../transport-helpers';

/** What the review of 23 Dec 2026 found: a cancelled order, hidden freight, one sum for the rate, advances, margin, waiting money, dates. */
describe('transport: review findings', () => {
  let h: Harness; let admin: Session; let office: Session; let stock: Session; let t: Transport;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); office = await h.as('office_staff'); stock = await h.as('inventory_manager'); t = new Transport(h, admin); });
  afterAll(async () => { await h.close(); });
  const plate = () => `GJ 05 ${stamp().slice(-6)}`;
  const hired = (name = `Hired ${stamp()}`) => ({ transportMode: 'transporter', transporterName: name, vehicleNumber: plate() });
  const flagsOf = async (load: any) => ((await t.trips({ view: 'action', search: load.loadNumber })).rows[0]?.flags || []).map((flag: any) => flag.text);
  const preview = async (input: any) => ok(await admin.gqlRaw(`query($input: LoadPreviewInput!) { dispatchLoadPreview(input: $input) }`, { input }), 'dispatchLoadPreview');
  const margin = async (id: string) => (await admin.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id })).salesOrderDetail.money.margin;

  describe('an order or a quote is cancelled', () => {
    it('a vehicle that never left has nothing to pay, and a shared load goes to the slips that still go', async () => {
      const name = `Shared ${stamp()}`;
      const a = await t.ready(1, { weightKg: 10 }); const b = await t.ready(1, { weightKg: 10 });
      const shared = await t.load({ orders: [a.entry, b.entry], leavesNow: false, freightCost: 800, ...hired(name) });
      expect(await t.shares(shared.id)).toEqual([40000, 40000]);
      await a.w.cancelOrder(a.order.id);
      expect(await t.shares(shared.id)).toEqual([0, 80000]);
      expect(Number((await t.row(shared.id)).weightKg)).toBe(10);

      const alone = await t.ready(1);
      const load = await t.load({ orders: [alone.entry], leavesNow: false, freightCost: 800, ...hired(name) });
      await alone.w.cancelOrder(alone.order.id);
      expect(Number((await t.row(load.id)).freightCost)).toBe(0);
      expect((await t.dues(load.loadNumber)).total).toBe(0);
      expect(await h.prisma.auditEvent.count({ where: { entityId: load.id, action: 'dispatch_load.cancelled' } })).toBe(1);
    });

    it('two orders of one load cancelled at the same moment: both are done, nobody gets a system error', async () => {
      for (let round = 0; round < 4; round += 1) {
        const a = await t.ready(1); const b = await t.ready(1);
        const load = await t.load({ orders: [a.entry, b.entry], leavesNow: false, freightCost: 800, ...hired() });
        await Promise.all([a.w.cancelOrder(a.order.id), b.w.cancelOrder(b.order.id)]);
        expect((await t.row(load.id)).challans.map((slip) => slip.status)).toEqual(['cancelled', 'cancelled']);
        expect(Number((await t.row(load.id)).freightCost)).toBe(0);
      }
    });

    it('the same through its quote', async () => {
      const w = await h.world(admin, { stock: 1 });
      const quote = await w.createQuote([w.line({ qty: 1 })]); const order = await w.convertQuote(quote.id);
      const load = await t.load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await orderLines(h, order.id))[0].id, quantity: 1 }] }], leavesNow: false, freightCost: 800, ...hired() });
      await w.cancelQuote(quote.id);
      expect((await t.row(load.id)).challans.map((slip) => slip.status)).toEqual(['cancelled']);
      expect(Number((await t.row(load.id)).freightCost)).toBe(0);
      expect((await t.dues(load.loadNumber)).total).toBe(0);
    });
  });

  describe('"Correct freight" on a receipt', () => {
    const receive = async (amount: number | undefined, s = admin) => {
      const w = await h.world(admin, { stock: 0 });
      return ok(await s.gqlRaw(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: {
        vendorName: 'Harness vendor', locationId: w.location.id, reason: 'Harness', idempotencyKey: `HT-G-${stamp()}`, freight: { terms: 'we_pay', amount, transporterName: `Bringer ${stamp()}` }, lines: JSON.stringify([{ productId: w.product.id, receivedQuantity: 4, enteredUnitCost: 100, rateUom: 'PC' }]),
      } }), 'createManualGoodsReceipt').id as string;
    };
    const correct = (s: Session, id: string, freight: any) => s.gqlRaw(`mutation($id: ID!, $freight: GoodsReceiptFreightInput!, $reason: String!) { correctReceiptFreight(id: $id, freight: $freight, reason: $reason) }`, { id, freight, reason: 'Supplier sent another quantity' });
    const saved = (id: string) => h.prisma.goodsReceiptNote.findUniqueOrThrow({ where: { id } });

    it('an amount that is not sent stays, for people who see it and people who do not', async () => {
      const id = await receive(400); const { transporterId } = await saved(id);
      const name = (await h.prisma.transporter.findUniqueOrThrow({ where: { id: transporterId! } })).name;
      for (const [s, lrNumber] of [[admin, 'LR-A'], [office, 'LR-O'], [stock, 'LR-S']] as Array<[Session, string]>) {
        const reply = await correct(s, id, { terms: 'we_pay', transporterName: name, lrNumber });
        expect(message(reply)).toBe('');
        if (s !== admin) expect(JSON.stringify(reply.data)).not.toMatch(/freightCost|400/);
        expect(await saved(id)).toMatchObject({ lrNumber, transporterId }); expect(Number((await saved(id)).freightCost)).toBe(400);
      }
      const lots = await h.prisma.inventoryLot.findMany({ where: { sourceId: id } });
      expect(lots.map((lot) => Number(lot.freightUnitCost))).toEqual([100]);
    });

    it('someone who cannot see the amount may add one that is missing, never change one that is there', async () => {
      const id = await receive(400);
      for (const freight of [{ terms: 'we_pay', amount: 0 }, { terms: 'we_pay', amount: 500 }, { terms: 'supplier_pays' }, { terms: 'in_bill' }]) {
        const reply = message(await correct(stock, id, freight));
        expect(reply).toMatch(/already entered.*owner/); expect(reply).not.toMatch(/400/);
      }
      expect(Number((await saved(id)).freightCost)).toBe(400);
      ok(await correct(admin, id, { terms: 'we_pay', amount: 0 }), 'correctReceiptFreight');
      expect(Number((await saved(id)).freightCost)).toBe(0);

      const later = await receive(undefined, stock);
      ok(await correct(stock, later, { terms: 'we_pay', amount: 250 }), 'correctReceiptFreight');
      expect(Number((await saved(later)).freightCost)).toBe(250);
      const row = (await stock.gql(`{ goodsReceiptPage(take: 50) }`)).goodsReceiptPage.items.find((item: any) => item.id === later);
      expect(row).toMatchObject({ freightEntered: true }); expect(row).not.toHaveProperty('freightCost');
    });
  });

  describe('the suggested freight is what the save asks for', () => {
    it('boxes are counted for each item of the whole load, not for each batch', async () => {
      const city = `Box ${stamp()}`; const own = hired();
      await t.save('FreightRate', { area: city, basis: 'box', amount: 12 });
      const w = await h.world(admin, { stock: 1 }); await h.prisma.customer.update({ where: { id: w.customer.id }, data: { city } });
      const tile = await createBoxedTile(w, 9);
      for (const [boxes, loosePieces] of [[6, 4], [13, 5]]) { // 58 and 122 pieces
        await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness tiles', locationId: w.location.id, reason: 'Harness', idempotencyKey: `HT-G-${stamp()}`, lines: JSON.stringify([{ productId: tile.id, boxes, loosePieces, enteredUnitCost: 40, rateUom: 'PC', shadeNotMarked: true }]) } });
      }
      const order = await w.directOrder({ lines: [tileLine(w, tile, 20)] as any });
      const orders = [{ salesOrderId: order.id, lines: [{ salesOrderLineId: (await orderLines(h, order.id))[0].id, quantity: 180 }] }];
      const seen = await preview({ transportMode: 'transporter', transporterName: own.transporterName, orders });
      expect([seen.boxes, seen.rate.suggested]).toEqual([20, 240]);
      const load = await t.load({ orders, ...own, leavesNow: false, freightCost: 240 });
      expect((await h.prisma.dispatchLine.count({ where: { challanId: load.slips[0].id } }))).toBe(2);
      expect((await t.row(load.id)).rateSnapshot).toMatchObject({ suggested: 240 });
      expect((await t.trip(load.id)).rateNow).toMatchObject({ suggested: 240 });
    });

    it('weight is added up before it is rounded', async () => {
      const city = `Kilo ${stamp()}`; const own = hired();
      await t.save('FreightRate', { area: city, basis: 'kg', amount: 3 });
      const a = await t.ready(1, { city, weightKg: 10.005 }); const b = await t.ready(1, { city, weightKg: 10.005 });
      const orders = [a.entry, b.entry];
      const seen = await preview({ transportMode: 'transporter', transporterName: own.transporterName, orders });
      expect([seen.weightKg, seen.rate.suggested]).toEqual([20.01, 60.03]);
      const load = await t.load({ orders, ...own, freightCost: 60.03 });
      expect(Number((await t.row(load.id)).weightKg)).toBe(20.01);
      expect((await t.trip(load.id)).rateNow).toMatchObject({ suggested: 60.03 });
      // Its weight is fixed once it left; a slip that goes leaves with its own part.
      ok(await t.fail(load.slips[1].id), 'reportFailedDelivery'); ok(await t.cancel(load.slips[1].id), 'cancelChallan');
      expect(Number((await t.row(load.id)).weightKg)).toBe(10.01);
    });

    it('a rate per kg fills nothing in while an item has no weight, and says what is known', async () => {
      const city = `Part ${stamp()}`; const own = hired();
      await t.save('FreightRate', { area: city, basis: 'kg', amount: 3 });
      const a = await t.ready(1, { city, weightKg: 10 }); const b = await t.ready(1, { city });
      const seen = await preview({ transportMode: 'transporter', transporterName: own.transporterName, orders: [a.entry, b.entry] });
      expect(seen.rate).toMatchObject({ suggested: null, known: '₹30 for the 10 kg that is known' });
      const load = await t.load({ orders: [a.entry, b.entry], ...own, leavesNow: false, freightCost: 75 }); // no reason asked
      expect((await t.trip(load.id)).rateNow).toMatchObject({ suggested: null, known: '₹30 for the 10 kg that is known' });
      ok(await admin.gqlRaw(`mutation($id: ID!, $kg: Float) { setItemWeight(productId: $id, weightKg: $kg) }`, { id: b.w.product.id, kg: 5 }), 'setItemWeight');
      expect((await t.trip(load.id)).rateNow).toMatchObject({ suggested: 45, known: null });
    });
  });

  describe('a trip that failed and was cancelled after it left', () => {
    const undo = async (load: any) => { ok(await t.fail(load.slips[0].id), 'reportFailedDelivery'); ok(await t.cancel(load.slips[0].id), 'cancelChallan'); };
    const ASK = 'Cancelled after it left: enter what must still be paid, or zero';

    it('asks what must still be paid, with an advance or without, also once the vehicle is back', async () => {
      for (const advance of [0, 300]) {
        const a = await t.ready(1); const load = await t.load({ orders: [a.entry], ...hired(), freightCost: 800 });
        if (advance) ok(await t.payRaw([{ forType: 'load', forId: load.id, amount: advance }]), 'payFreight');
        await undo(load);
        expect([advance, await flagsOf(load)]).toEqual([advance, expect.arrayContaining([ASK])]);
        ok(await t.back(load.id), 'markTripBack');
        expect([advance, await flagsOf(load)]).toEqual([advance, [ASK]]);
        ok(await t.costs(load.id, { freightCost: advance }), 'saveTripCosts'); // nothing more
        expect([advance, await flagsOf(load)]).toEqual([advance, []]);
      }
    });

    it('when every slip ends cancelled, only the one that travelled carries what was paid', async () => {
      const a = await t.ready(1); const b = await t.ready(1);
      const load = await t.load({ orders: [a.entry, b.entry], leavesNow: false, ...hired(), freightCost: 1000 });
      const [stays, goes] = load.slips;
      ok(await t.cancel(stays.id), 'cancelChallan'); ok(await t.left([goes.id]), 'markSlipsLeft');
      ok(await t.payRaw([{ forType: 'load', forId: load.id, amount: 1000 }]), 'payFreight');
      await undo({ ...load, slips: [goes] });
      const row = await t.row(load.id);
      expect(row.challans.map((slip) => [slip.id === goes.id, Number(slip.freightShare)]).sort()).toEqual([[false, 0], [true, 1000]]);
    });

    it('asks for the loading cost of our own vehicle too, and what is paid stays where it was paid', async () => {
      const a = await t.ready(1); const load = await t.load({ orders: [a.entry], loadingCost: 60, freightCost: 100 });
      ok(await t.payRaw([{ forType: 'load', forId: load.id, amount: 120 }]), 'payFreight');
      await undo(load);
      expect(await t.row(load.id)).toMatchObject({ freightCost: expect.anything() });
      const row = await t.row(load.id); expect([Number(row.freightCost), Number(row.loadingCost)]).toEqual([100, 20]);
      expect(await flagsOf(load)).toContain(ASK);
      ok(await t.costs(load.id, { loadingCost: 60 }), 'saveTripCosts');
      expect(await flagsOf(load)).not.toContain(ASK);
      expect((await t.dues(load.loadNumber)).total).toBe(40);
      const never = await t.ready(1); const early = await t.load({ orders: [never.entry], loadingCost: 60, leavesNow: false });
      ok(await t.cancel(early.slips[0].id), 'cancelChallan');
      expect(await flagsOf(early)).toEqual([]);
    });
  });

  it("an order's margin takes a trip's freight only once those goods have left", async () => {
    const a = await t.ready(4); const part = (quantity: number) => [{ salesOrderId: a.order.id, lines: [{ salesOrderLineId: a.line.id, quantity }] }];
    await t.load({ orders: part(2), freightCost: 100 });
    const waiting = await t.load({ orders: part(2), freightCost: 70, leavesNow: false });
    expect(await margin(a.order.id)).toMatchObject({ goods: 2000, outgoingFreight: 100, partSent: true });
    ok(await t.left([waiting.slips[0].id]), 'markSlipsLeft');
    expect(await margin(a.order.id)).toMatchObject({ goods: 4000, outgoingFreight: 170, partSent: false });
  });

  it('per kg divides only the trips that have a weight', async () => {
    const name = `Perkg ${stamp()}`; const city = `Weigh ${stamp()}`;
    const a = await t.ready(1, { city, weightKg: 50 }); const b = await t.ready(1, { city });
    await t.load({ orders: [a.entry], ...hired(name), freightCost: 100 }); await t.load({ orders: [b.entry], ...hired(name), freightCost: 900 });
    // Half of what is on this one has no weight, so its cost is not divided by the half that has.
    const c = await t.ready(1, { city, weightKg: 1 }); const d = await t.ready(1, { city });
    await t.load({ orders: [c.entry, d.entry], ...hired(name), freightCost: 500 });
    const rows = async (tab: string) => ok(await admin.gqlRaw(`query($filters: OwnerReportFilters) { ownerReport(kind: "transport", filters: $filters) }`, { filters: { preset: 'today', tab } }), 'ownerReport').table.rows;
    expect((await rows('transporters')).find((row: any) => row.name === name)).toMatchObject({ trips: 3, cost: 1500, perKg: 2 });
    expect((await rows('areas')).find((row: any) => row.name === city)).toMatchObject({ cost: 1500, perKg: 2 });
  });

  it('money already waiting for the office is not asked for again on the desk; the trip sheet has no money', async () => {
    const a = await t.ready(1); const b = await t.ready(1); // 1,180 each
    const load = await t.load({ orders: [a.entry, b.entry] });
    const seller = await h.as('sales_manager');
    for (const [row, amount] of [[a, 500], [b, 1180]] as const) await seller.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: row.order.id, amount, paymentMode: 'cash', idempotencyKey: `HT-W-${stamp()}` } });
    const sheet = ok(await admin.gqlRaw(`query($id: ID!) { tripSheet(id: $id) }`, { id: load.id }), 'tripSheet');
    expect(sheet.stops.map((stop: any) => [stop.collect, stop.waiting])).toEqual([[0, 0], [0, 0]]); // the driver's paper has no money
    const desk = ok(await admin.gqlRaw(`query($search: String) { dispatchDesk(stage: "road", search: $search) }`, { search: load.loadNumber }), 'dispatchDesk').rows[0].slips;
    expect(desk.map((slip: any) => [slip.due, slip.collect])).toEqual([[1180, 680], [1180, 0]]);
  });

  it('freight cannot be paid before the load was made or the goods came', async () => {
    const a = await t.ready(1); const load = await t.load({ orders: [a.entry], ...hired(), freightCost: 100 });
    const line = [{ forType: 'load', forId: load.id, amount: 40 }];
    expect(message(await t.payRaw(line, { paidOn: today(-1) }))).toMatch(/was made on .*cannot be before/);
    await h.prisma.dispatchLoad.update({ where: { id: load.id }, data: { createdAt: new Date(Date.now() - 2 * 86400000) } });
    ok(await t.payRaw(line, { paidOn: today(-2) }), 'payFreight'); // an advance, before it left
    expect(message(await t.payRaw(line, { paidOn: today(-3) }))).toMatch(/cannot be before/);
    const w = await h.world(admin, { stock: 0 });
    const receipt = ok(await admin.gqlRaw(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness vendor', locationId: w.location.id, reason: 'Harness', idempotencyKey: `HT-G-${stamp()}`, freight: { terms: 'we_pay', amount: 90, transporterName: `Bringer ${stamp()}` }, lines: JSON.stringify([{ productId: w.product.id, receivedQuantity: 1, enteredUnitCost: 100, rateUom: 'PC' }]) } }), 'createManualGoodsReceipt');
    // The supplier's transporter is often paid where the goods are loaded, days before they come.
    expect(message(await t.payRaw([{ forType: 'receipt', forId: receipt.id, amount: 90 }], { paidOn: today(-61) }))).toMatch(/came on .*more than 60 days before/);
    ok(await t.payRaw([{ forType: 'receipt', forId: receipt.id, amount: 90 }], { paidOn: today(-2) }), 'payFreight');
  });
});
