import { Harness, Session, World, stamp } from '../harness';
import { expectDemandsAgree, expectStockBooksAgree, orderLines } from '../stock-helpers';
import { Transport, message, ok } from '../transport-helpers';

/** Stone on the desk and on a trip: sq ft with two decimals in, the same sq ft out, never hundredths or "pc". */
describe('transport: stone', () => {
  let h: Harness; let admin: Session; let t: Transport; let w: World;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); t = new Transport(h, admin); w = await h.world(admin, { stock: 1 }); });
  afterAll(async () => { await h.close(); });

  const stone = async () => (await admin.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name } }`, { input: {
    sku: `HT-STONE-${stamp()}`, name: `Harness granite ${stamp()}`, category: 'Granite', brand: 'Harness', finish: 'Polished', stoneType: 'granite', thicknessMm: 18,
    defaultMrpInclusive: 140, defaultNrpInclusive: 140, floorPriceInclusive: 100, mrpSource: 'MANUAL', taxClass: 'GST_18',
  } })).createProduct as { id: string; sku: string; name: string };
  const receive = (p: { id: string }, sqft: number, freight?: any) => admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: {
    vendorName: 'Harness quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: `HT-TS-${stamp()}`, lines: JSON.stringify([{ productId: p.id, sqft, enteredUnitCost: 85.5, rateUom: 'SQFT' }]), ...(freight ? { freight } : {}) } });
  const order = (p: { id: string; sku: string; name: string }, qty: number) => w.directOrder({ lines: [{ ...w.line({ qty, productId: p.id, sku: p.sku, name: p.name, rate: 140 }), category: 'Granite', finish: 'Polished', unit: 'SQFT', mrpRateBasis: 'AREA' }] as any });
  const desk = async (stage: string, search: string) => (await admin.gql(`query($stage: String, $search: String) { dispatchDesk(stage: $stage, search: $search) }`, { stage, search })).dispatchDesk.rows;

  it('sent in two parts and part delivered, to the hundredth of a sq ft', async () => {
    const p = await stone(); await receive(p, 40, { terms: 'we_pay', amount: 400 });
    const o = await order(p, 13.45); const [l] = await orderLines(h, o.id);
    const entry = (quantity: number) => ({ salesOrderId: o.id, lines: [{ salesOrderLineId: l.id, quantity }] });

    const item = (await desk('ready', p.sku))[0].lines[0];
    expect(item).toMatchObject({ unit: 'sq ft', step: 100, isStone: true, soldBy: null, ready: { quantity: 1345, text: '13.45 sq ft' }, ordered: { text: '13.45 sq ft' } });
    expect(message(await t.loadRaw({ orders: [entry(1345.5)] }))).not.toBe('');

    const first = await t.load({ orders: [entry(110)], freightCost: 100 });
    ok(await t.left([first.slips[0].id]), 'markSlipsLeft'); ok(await t.deliver([first.slips[0].id]), 'confirmDeliveries');
    // 1.10 x 100 is not a whole number to a computer; the rest must still be exactly 12.35.
    expect((await desk('ready', p.sku))[0].lines[0]).toMatchObject({ sent: { quantity: 110, text: '1.10 sq ft' }, ready: { quantity: 1235, text: '12.35 sq ft' }, toCome: { quantity: 0 } });
    const second = await t.load({ orders: [entry(1235)], freightCost: 200 });
    const slip = second.slips[0].id;

    const trip = await t.trip(second.id);
    expect(trip.stopsList[0].slips[0].items[0]).toMatchObject({ text: '12.35 sq ft' });
    // 12.35 sq ft = 1.14735 sq m x 18 mm x 2.7
    expect(Number((await t.row(second.id)).challans[0].weightKg)).toBeCloseTo(12.35 * 0.09290304 * 18 * 2.7, 1);
    ok(await t.left([slip]), 'markSlipsLeft');
    const [sent] = await h.prisma.dispatchLine.findMany({ where: { challanId: slip } });
    expect((await desk('road', p.sku)).flatMap((row: any) => row.slips || [row])[0].items[0]).toMatchObject({ quantity: 1235, text: '12.35 sq ft', unit: 'sq ft', pieces: '', isStone: true });
    expect(message(await t.part(slip, [{ dispatchLineId: sent.id, cameBackGood: 1230, cameBackDamaged: 6 }]))).toMatch(/only 12\.35 sq ft went out/);
    ok(await t.part(slip, [{ dispatchLineId: sent.id, cameBackGood: 250, cameBackDamaged: 5 }]), 'confirmPartDelivery');

    // 1.10 + 12.35 - 2.55 = 10.90 with the customer; 2.50 held again, 0.05 set aside as broken.
    expect((await orderLines(h, o.id))[0]).toMatchObject({ deliveredQuantity: 10.9, dispatchedQuantity: 10.9 });
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 4000 - 1090 });
    await expectDemandsAgree(h, { salesOrderId: o.id });
    const words = (await desk('delivered', p.sku)).flatMap((row: any) => row.slips || [row]).flatMap((row: any) => row.items).map((row: any) => row.cameBackText).join(' ');
    expect(words).toContain('2.50 sq ft came back, 0.05 sq ft broken');
    const after = (await t.trip(second.id)).stopsList[0].slips[0].items[0];
    expect(after.text).toBe('12.35 sq ft'); expect(after.backText).toContain('2.55 sq ft');

    // 10.90 x 140 = 1,526.00; bought at 85.50 = 931.95; 400 freight on 40 sq ft = 10.00 a sq ft = 109.00; two trips 300.
    const margin = (await admin.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: o.id })).salesOrderDetail.money.margin;
    expect(margin).toMatchObject({ goods: 1526, buying: 931.95, incomingFreight: 109, outgoingFreight: 300, margin: 185.05, partSent: true });
  });

  it('every awkward amount leaves nothing behind: sent in two parts, the order is finished', async () => {
    const p = await stone(); await receive(p, 60);
    for (const [one, two] of [[1.1, 0.07], [4.35, 0.05], [8.2, 12.35], [0.29, 1.12]]) {
      const total = Math.round((one + two) * 100) / 100;
      const o = await order(p, total); const [l] = await orderLines(h, o.id);
      for (const part of [one, two]) {
        const made = await t.loadRaw({ orders: [{ salesOrderId: o.id, lines: [{ salesOrderLineId: l.id, quantity: Math.round(part * 100) }] }], freightCost: 10 });
        expect([one, two, part, message(made)]).toEqual([one, two, part, '']);
        const id = made.data.makeDispatchLoad.slips[0].id;
        ok(await t.left([id]), 'markSlipsLeft'); ok(await t.deliver([id]), 'confirmDeliveries');
      }
      expect([total, (await w.order(o.id))!.status]).toEqual([total, 'delivered']);
      const margin = (await admin.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: o.id })).salesOrderDetail.money.margin;
      expect([total, margin.partSent]).toEqual([total, false]);
    }
    await expectStockBooksAgree(h, p.id);
  });

  it('another batch: exactly what is free there is swapped', async () => {
    const p = await stone(); await receive(p, 9.4);
    const o = await order(p, 9.4); const [l] = await orderLines(h, o.id);
    await receive(p, 5.35);
    const lots = await h.prisma.inventoryLot.findMany({ where: { productId: p.id }, orderBy: { createdAt: 'asc' } });
    const choices = (await admin.gql(`query($id: ID!) { dispatchBatchChoices(salesOrderLineId: $id) }`, { id: l.id })).dispatchBatchChoices;
    expect(choices.find((row: any) => row.lotId === lots[1].id)).toMatchObject({ quantity: 535, text: '5.35 sq ft' });
    const swapped = ok(await admin.gqlRaw(`mutation($input: SwapHeldBatchInput!) { swapHeldBatch(input: $input) }`, { input: { salesOrderLineId: l.id, fromLotId: lots[0].id, toLotId: lots[1].id, locationId: w.location.id, toLocationId: w.location.id, quantity: 535 } }), 'swapHeldBatch');
    expect(swapped.message).toContain('5.35 sq ft');
    expect((await desk('ready', p.sku))[0].lines[0].batches.map((row: any) => [row.lotId, row.text]).sort()).toEqual([[lots[0].id, '4.05 sq ft'], [lots[1].id, '5.35 sq ft']].sort());
    await expectStockBooksAgree(h, p.id);
  });
});
