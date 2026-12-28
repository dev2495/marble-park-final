/** Counting stone: what should be here, cutting wastage and its limit, and its own name in the books. */
import { Harness, Session, World, stamp } from '../harness';
import { approveCount, createCount, expectStockBooksAgree, lotsAt } from '../stock-helpers';

let h: Harness; let admin: Session; let keeper: Session; let w: World;
beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); keeper = await h.as('inventory_manager'); w = await h.world(admin, { stock: 7 }); });
afterAll(async () => { await h.close(); });

type Item = { id: string; sku: string; name: string };
const stone = async () => (await admin.gql(`mutation($input: StoneItemInput!) { saveStoneItem(input: $input) }`, { input: { name: `Harness count ${stamp()}`, stoneType: 'granite', mrp: 140, rate: 140 } })).saveStoneItem as Item;
const receive = async (p: Item, sqft: number) => (await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: p.id, enteredUnitCost: 80, rateUom: 'SQFT', sqft, supplierBatch: 'Block 7' }]) } })).createManualGoodsReceipt;
const lotOf = async (p: Item) => ((await lotsAt(h, p.id, w.location.id)) as any[])[0];
/** Sells `sqft` and delivers it; returns the slip line. */
const sell = async (p: Item, sqft: number) => {
  const order = await w.directOrder({ lines: [{ ...w.line({ qty: sqft, productId: p.id, sku: p.sku, name: p.name, rate: 140 }), category: 'Granite', unit: 'SQFT', mrpRateBasis: 'AREA' }] as any });
  const line = await h.prisma.salesOrderLine.findFirstOrThrow({ where: { salesOrderId: order.id } });
  const slip = (await admin.gql(`mutation($input: MakeDispatchLoadInput!) { makeDispatchLoad(input: $input) }`, { input: { idempotencyKey: stamp(), transportMode: 'own_vehicle', vehicleNumber: 'GJ 05 XX 0101', orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: line.id, quantity: Math.round(sqft * 100) }] }] } })).makeDispatchLoad.slips[0].id;
  await admin.gql(`mutation($ids: [ID!]!, $proof: ConfirmDeliveryInput!) { confirmDeliveries(ids: $ids, proof: $proof) }`, { ids: [slip], proof: { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true } });
  return { order, slip, line: await h.prisma.dispatchLine.findFirstOrThrow({ where: { challanId: slip } }) };
};
const sheet = async (lotId: string) => (await keeper.gql(`query($l: String!, $ids: [String!]) { stoneCountSheet(locationId: $l, lotIds: $ids) }`, { l: w.location.id, ids: [lotId] })).stoneCountSheet;
const count = (p: Item, lotId: string, countedQuantity: number, reason?: string, extra: Record<string, any> = {}) => createCount(keeper, { locationId: w.location.id, lines: [{ productId: p.id, lotId, countedQuantity, ...(reason === undefined ? {} : { reason }), ...extra }] });
const refuse = async (run: Promise<any>) => run.then(() => '', (error) => String(error.message));

describe('counting stone', () => {
  it('last count + received + came back - sent = should be here; the wastage has its own name and is no sale', async () => {
    const p = await stone(); await receive(p, 1000); const lot = await lotOf(p);
    const sold = await sell(p, 400.5);
    await admin.gql(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: { salesOrderId: sold.order.id, challanId: sold.slip, locationId: w.location.id, reason: 'Extra quantity left over', refundMode: 'store_credit', refundAmount: 0, receive: true, idempotencyKey: stamp(), lines: JSON.stringify([{ dispatchLineId: sold.line.id, productId: p.id, sku: p.sku, sqft: 20.25, disposition: 'resell' }]) } });
    expect((await sheet(lot.lotId))).toMatchObject({ limit: 5, rows: [{ last: 0, lastAt: null, received: 1000, cameBack: 20.25, sent: 400.5, supplier: 0, moved: 0, shouldBe: 619.75, used: 380.25 }] });

    // 619.75 should be here, 609.75 found: 10 / (380.25 + 10) = 2.6%
    const made = await count(p, lot.lotId, 609.75, 'Cutting wastage');
    expect(made.lines[0]).toMatchObject({ expectedQuantity: 619.75, countedQuantity: 609.75, variance: -10, metadata: { stoneSum: { short: 10, percent: 2.6, needsOwner: false } } });
    // Stock staff count without seeing cost; the books keep 10 x Rs 80.
    expect(made.lines[0]).not.toHaveProperty('varianceValue');
    expect(Number((await h.prisma.stockCountLine.findFirstOrThrow({ where: { stockCountId: made.id } })).varianceValue)).toBe(-800);
    expect((await approveCount(keeper, made.id)).errors).toBeUndefined();
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 60975 });
    const [entry] = await h.prisma.inventoryLotLedgerEntry.findMany({ where: { lotId: lot.lotId, type: 'cutting_wastage' } });
    expect(entry).toMatchObject({ quantity: 1000, onHandDelta: -1000, referenceType: 'StockCountSession', referenceId: made.id });
    const ledger = (await admin.gql(`{ stockLedgerEntries(productId: "${p.id}") }`)).stockLedgerEntries;
    expect(ledger.find((row: any) => row.type === 'cutting_wastage')).toMatchObject({ typeName: 'Cutting wastage', quantity: 10 });

    // The next count starts from this one.
    await sell(p, 9.75);
    expect((await sheet(lot.lotId)).rows[0]).toMatchObject({ last: 609.75, received: 0, cameBack: 0, sent: 9.75, moved: 0, shouldBe: 600, used: 9.75 });

    const report = (await admin.gql(`{ ownerReport(kind: "stone-wastage", filters: { preset: "month" }) }`)).ownerReport;
    // Sent in the period 400.5 + 9.75 - 20.25 = 390; 10 / 400 = 2.5%
    expect(report.table.rows.find((row: any) => row.batch === lot.lot.lotNumber)).toMatchObject({ used: 390, wastage: 10, percent: 0.025, cost: 800, block: 'Block 7', status: 'Within the limit' });
    const seen = (await keeper.gqlRaw(`{ ownerReport(kind: "stone-wastage", filters: { preset: "month" }) }`)).data?.ownerReport;
    if (seen) expect(JSON.stringify(seen)).not.toContain('Value at cost');
    const movers = (await admin.gql(`{ ownerReport(kind: "movers", filters: { tab: "fast" }) }`)).ownerReport.table.rows.find((row: any) => row.id === p.id);
    expect(movers.out30).toBe(390);
  });

  it('above the limit it can be sent, but only the owner or an admin can approve it, whatever the reason', async () => {
    for (const reason of ['Cutting wastage', 'Not found']) {
      const p = await stone(); await receive(p, 200); const lot = await lotOf(p); await sell(p, 90);
      // 110 should be here, 100 found: 10 / (90 + 10) = 10%
      const made = await count(p, lot.lotId, 100, reason);
      expect(made.status).toBe('submitted');
      expect(made.lines[0].metadata.stoneSum).toMatchObject({ percent: 10, limit: 5, needsOwner: true });
      expect((await approveCount(keeper, made.id)).errors?.[0].message).toMatch(/10% is missing and the limit is 5%.*owner or an admin/);
      expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 11000 });
      const owner = await h.as('owner');
      expect((await approveCount(owner, made.id)).errors).toBeUndefined();
      expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10000 });
      expect(await h.prisma.inventoryLotLedgerEntry.count({ where: { lotId: lot.lotId, type: 'cutting_wastage' } })).toBe(reason === 'Cutting wastage' ? 1 : 0);
    }
  });

  it('exactly at the limit needs no owner; the limit comes from Settings', async () => {
    const p = await stone(); await receive(p, 200); const lot = await lotOf(p); await sell(p, 95);
    // 105 should be here, 100 found: 5 / 100 = 5%
    const made = await count(p, lot.lotId, 100, 'Cutting wastage');
    expect(made.lines[0].metadata.stoneSum).toMatchObject({ percent: 5, needsOwner: false });
    const setting = await h.prisma.appSetting.findFirstOrThrow();
    try {
      await h.prisma.appSetting.update({ where: { id: setting.id }, data: { stoneWastageLimit: 4 } });
      expect((await approveCount(keeper, made.id)).errors?.[0].message).toMatch(/limit is 4%/);
    } finally { await h.prisma.appSetting.update({ where: { id: setting.id }, data: { stoneWastageLimit: setting.stoneWastageLimit } }); }
    expect((await approveCount(keeper, made.id)).errors).toBeUndefined();
  });

  it('more than expected is never wastage; slabs can be counted; three decimals are refused', async () => {
    const p = await stone(); await receive(p, 50); const lot = await lotOf(p);
    expect(await refuse(count(p, lot.lotId, 51.5, 'Cutting wastage'))).toMatch(/1.50 sq ft more than expected.*cannot be cutting wastage/);
    expect(await refuse(count(p, lot.lotId, 49.123, 'Not found'))).toMatch(/two decimals/);
    const made = await count(p, lot.lotId, 0, 'Counted wrong earlier', { slabs: [{ lengthFt: 9.5, widthFt: 3 }, { lengthFt: 8, widthFt: 2.75 }] });
    expect(made.lines[0]).toMatchObject({ countedQuantity: 50.5, variance: 0.5 });
    expect((await approveCount(keeper, made.id)).errors).toBeUndefined();
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 5050 });
  });

  it('two people approving at the same moment take the wastage off once', async () => {
    const p = await stone(); await receive(p, 100); const lot = await lotOf(p); await sell(p, 60);
    const made = await count(p, lot.lotId, 38, 'Cutting wastage');
    const both = await Promise.all([approveCount(admin, made.id), approveCount(admin, made.id)]);
    expect(both.map((reply) => reply.errors)).toEqual([undefined, undefined]);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 3800 });
    expect(await h.prisma.inventoryLotLedgerEntry.count({ where: { lotId: lot.lotId, type: 'cutting_wastage' } })).toBe(1);
  });
});

describe('a stock correction is no way round the limit', () => {
  const ask = async (p: Item, lotId: string, type: string, quantity: number, reason = 'Counted wrong earlier') => (await keeper.gql(`mutation($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`, { input: { productId: p.id, lotId, locationId: w.location.id, quantity, type, reason } })).requestStockAdjustment;
  const approve = async (who: Session, id: string) => (await who.gqlRaw(`mutation($id: ID!) { decideStockAdjustment(id: $id, action: "approve") }`, { id })).errors?.[0].message || '';
  const correct = async (p: Item, lotId: string, type: string, quantity: number, reason?: string, who = keeper) => approve(who, (await ask(p, lotId, type, quantity, reason)).id);
  /** 200 sq ft received and 90 sent: 110 should be here. */
  const batch = async () => { const p = await stone(); await receive(p, 200); await sell(p, 90); return { p, lot: await lotOf(p) }; };

  it('above the limit only the owner or an admin can approve, whatever the reason; wastage goes to the wastage report', async () => {
    for (const reason of ['Cutting wastage', 'Other: cutting wastage', 'Counted wrong earlier']) {
      const { p, lot } = await batch();
      const request = await ask(p, lot.lotId, 'decrease', 10, reason);
      // 10 / (90 + 10) = 10%, as in a count
      expect(await approve(keeper, request.id)).toMatch(/10% is missing and the limit is 5%.*owner or an admin/);
      expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 11000 });
      const waiting = (await keeper.gql(`{ stockAdjustmentRequests(recordId: "${request.id}") }`)).stockAdjustmentRequests[0];
      expect(waiting).toMatchObject({ quantity: 10, stoneSum: { percent: 10, limit: 5, needsOwner: true } });
      expect(await approve(admin, request.id)).toBe('');
      expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10000 });
      const wastage = /wastage/i.test(reason);
      const entry = await h.prisma.inventoryLotLedgerEntry.findFirstOrThrow({ where: { lotId: lot.lotId, referenceId: request.id } });
      expect(entry.type).toBe(wastage ? 'cutting_wastage' : 'adjustment_decrease');
      const report = (await admin.gql(`{ ownerReport(kind: "stone-wastage", filters: { preset: "month" }) }`)).ownerReport;
      const row = report.table.rows.find((item: any) => item.batch === lot.lot.lotNumber);
      if (wastage) expect(row).toMatchObject({ used: 90, wastage: 10, percent: 0.1, status: 'Over the limit', count: entry.sourceDocumentNo });
      else expect(row).toBeUndefined();
    }
  });

  it('small corrections add up, with each other and with a count', async () => {
    const { p, lot } = await batch();
    expect(await correct(p, lot.lotId, 'decrease', 2, 'Cutting wastage')).toBe(''); // 2 / 92 = 2.2%
    expect(await correct(p, lot.lotId, 'decrease', 2)).toBe(''); // 4 / 94 = 4.3%
    expect(await correct(p, lot.lotId, 'decrease', 2, 'Cutting wastage')).toMatch(/6.3% is missing/); // 6 / 96
    // 106 should be here, 104 found: 2 now and 4 earlier
    const made = await count(p, lot.lotId, 104, 'Cutting wastage');
    expect(made.lines[0].metadata.stoneSum).toMatchObject({ short: 2, lost: 4, percent: 6.3, needsOwner: true });
    expect((await approveCount(keeper, made.id)).errors?.[0].message).toMatch(/6.3% is missing/);
    // Stone found again is put back, so it is no longer missing.
    expect(await correct(p, lot.lotId, 'increase', 3)).toBe('');
    expect(await correct(p, lot.lotId, 'decrease', 2)).toBe(''); // 1 + 2 = 3 of 93
    // What the owner approved is settled: it does not count against the next small one.
    expect(await correct(p, lot.lotId, 'decrease', 50, 'Not found', admin)).toBe('');
    expect(await correct(p, lot.lotId, 'decrease', 1)).toBe('');
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 5600 });
  });

  it('two small ones approved at the same moment cannot pass together', async () => {
    const { p, lot } = await batch();
    const [one, two] = [await ask(p, lot.lotId, 'decrease', 4), await ask(p, lot.lotId, 'decrease', 4)];
    const replies = await Promise.all([approve(keeper, one.id), approve(keeper, two.id)]);
    expect(replies.filter((text) => text === '')).toHaveLength(1);
    expect(replies.find(Boolean)).toMatch(/8.2% is missing/);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10600 });
  });

  it('the same for stone marked damaged and scrapped, or held and released first', async () => {
    const { p, lot } = await batch();
    expect(await correct(p, lot.lotId, 'damage', 10, 'Water damage')).toBe('');
    expect(await correct(p, lot.lotId, 'scrap_damage', 10, 'Water damage')).toMatch(/10% is missing/);
    expect(await correct(p, lot.lotId, 'hold', 20)).toBe('');
    expect(await correct(p, lot.lotId, 'hold_release', 20)).toBe('');
    expect(await correct(p, lot.lotId, 'decrease', 20)).toMatch(/18.2% is missing/);
    expect(await correct(p, lot.lotId, 'scrap_damage', 4, 'Water damage')).toBe('');
    expect(await correct(p, lot.lotId, 'decrease', 4)).toMatch(/8.2% is missing/);
    expect(await correct(p, lot.lotId, 'scrap_damage', 6, 'Water damage', admin)).toBe('');
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10000, damaged: 0, hold: 0 });
  });

  it('items counted in pieces are corrected as before', async () => {
    const p = (await w.createProduct()) as any;
    await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: p.id, enteredUnitCost: 80, rateUom: 'PC', receivedQuantity: 10 }]) } });
    const lot = await lotOf(p);
    expect(await correct(p, lot.lotId, 'decrease', 10, 'Cutting wastage')).toBe('');
    expect(await h.prisma.inventoryLotLedgerEntry.count({ where: { lotId: lot.lotId, type: 'adjustment_decrease' } })).toBe(1);
  });
});

describe('stone lost by way of a display or a supplier', () => {
  /** 200 sq ft received and 90 sent: 110 should be here. */
  const batch = async () => { const p = await stone(); await receive(p, 200); await sell(p, 90); return { p, lot: await lotOf(p) }; };
  const pieces = async () => {
    const p = (await w.createProduct()) as any;
    await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: p.id, enteredUnitCost: 80, rateUom: 'PC', receivedQuantity: 10 }]) } });
    return { p, lot: await lotOf(p) };
  };
  const display = async (p: Item, lotId: string, issuedQuantity: number) => (await keeper.gql(`mutation($input: DisplaySampleInput!) { createDisplaySample(input: $input) }`, { input: { productId: p.id, internalCode: `D-${stamp()}`, locationId: w.location.id, displayZone: 'Front', sourceLotId: lotId, issuedQuantity } })).createDisplaySample;
  const move = async (who: Session, id: string, action: string, extra: Record<string, any> = {}) => (await who.gqlRaw(`mutation($id: ID!, $input: DisplaySampleTransitionInput!) { transitionDisplaySample(id: $id, input: $input) }`, { id, input: { action, reason: 'Sample is broken', ...extra } })).errors?.[0].message || '';
  const edit = async (who: Session, id: string, input: Record<string, any>) => (await who.gqlRaw(`mutation($id: ID!, $input: UpdateDisplaySampleInput!) { updateDisplaySample(id: $id, input: $input) }`, { id, input })).errors?.[0].message || '';
  const correct = async (who: Session, p: Item, lotId: string, quantity: number) => {
    const request = (await keeper.gql(`mutation($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`, { input: { productId: p.id, lotId, locationId: w.location.id, quantity, type: 'decrease', reason: 'Counted wrong earlier' } })).requestStockAdjustment;
    return (await who.gqlRaw(`mutation($id: ID!) { decideStockAdjustment(id: $id, action: "approve") }`, { id: request.id })).errors?.[0].message || '';
  };
  const sendBack = async (lotId: string, quantity: number) => {
    const made = (await keeper.gql(`mutation($input: SetAsideInput!) { setAsideForSupplier(input: $input) }`, { input: { vendorName: 'Harness quarry', wants: 'money', reason: 'Broken on arrival', idempotencyKey: stamp(), lines: JSON.stringify([{ lotId, locationId: w.location.id, takenFrom: 'available', quantity }]) } })).setAsideForSupplier;
    await keeper.gql(`mutation($input: SendSupplierReturnInput!) { sendSupplierReturn(input: $input) }`, { input: { id: made.id } });
    return { id: made.id as string, line: made.lines[0].id as string };
  };
  const settle = async (who: Session, id: string, input: Record<string, any>) => (await who.gqlRaw(`mutation($input: SettleSupplierReturnInput!) { settleSupplierReturn(input: $input) }`, { input: { id, idempotencyKey: stamp(), ...input, ...(input.refused ? { refused: JSON.stringify(input.refused) } : {}) } })).errors?.[0].message || '';
  const statusOf = async (id: string) => (await h.prisma.supplierReturn.findUniqueOrThrow({ where: { id } })).status;

  it('a display may be made, but above the limit only the owner or an admin may remove it', async () => {
    const { p, lot } = await batch(); const sample = await display(p, lot.lotId, 30);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 8000 });
    // 30 / (90 + 30) = 25%
    const refusal = /25% of the stone used since the last count would be lost and the limit is 5%.*owner or an admin can remove this display/;
    expect(await move(keeper, sample.id, 'remove')).toMatch(refusal);
    expect(await edit(keeper, sample.id, { status: 'removed' })).toMatch(refusal);
    expect(await edit(keeper, sample.id, { displayZone: 'Back' })).toBe('');
    expect((await h.prisma.displaySample.findUniqueOrThrow({ where: { id: sample.id } })).status).toBe('active');
    expect(await move(admin, sample.id, 'remove')).toBe('');
    // What the admin approved is settled.
    expect(await correct(keeper, p, lot.lotId, 2)).toBe('');
    // Taken off the shelf before a count and thrown away after it: nothing was used since, so all of it is lost.
    const later = await display(p, lot.lotId, 5);
    expect((await approveCount(keeper, (await count(p, lot.lotId, 73)).id)).errors).toBeUndefined();
    expect(await move(keeper, later.id, 'remove')).toMatch(/100% of the stone/);
  });

  it('small displays add up with corrections and counts, however they are removed; one put back in stock is not lost', async () => {
    for (const how of ['transition', 'edit']) {
      const { p, lot } = await batch();
      const back = await display(p, lot.lotId, 30);
      expect(await move(keeper, back.id, 'return_to_stock', { returnQuantity: 30 })).toBe('');
      const sample = await display(p, lot.lotId, 2);
      expect(how === 'edit' ? await edit(keeper, sample.id, { status: 'removed' }) : await move(keeper, sample.id, 'remove')).toBe(''); // 2 / 92 = 2.2%
      expect((await sheet(lot.lotId)).rows[0]).toMatchObject({ shouldBe: 108, lost: 2 });
      expect(await correct(keeper, p, lot.lotId, 3)).toMatch(/5.3% is missing/); // 5 / 95
      const made = await count(p, lot.lotId, 105, 'Cutting wastage');
      expect(made.lines[0].metadata.stoneSum).toMatchObject({ short: 3, lost: 2, percent: 5.3, needsOwner: true });
      expect(await correct(keeper, p, lot.lotId, 2)).toBe(''); // 4 / 94
      const second = await display(p, lot.lotId, 2);
      expect(await move(keeper, second.id, 'remove')).toMatch(/6.3% of the stone/); // 6 / 96
    }
  });

  it('writing off or closing what a supplier has needs the owner above the limit; money that covers it does not', async () => {
    const { p, lot } = await batch(); const sent = await sendBack(lot.lotId, 30);
    const refusal = /25% of the stone used since the last count would be lost and the limit is 5%.*owner or an admin can write it off or close this return/;
    expect(await settle(keeper, sent.id, { refused: [{ lineId: sent.line, quantity: 30, action: 'write_off' }] })).toMatch(refusal);
    expect(await settle(keeper, sent.id, { closeRest: true, supplierNote: 'They lost it' })).toMatch(refusal);
    expect(await settle(keeper, sent.id, { closeRest: true, money: 1 })).toMatch(refusal);
    expect(await settle(keeper, sent.id, { closeRest: true, supplierNote: 'They lost it', refused: [{ lineId: sent.line, quantity: 2, action: 'write_off' }] })).toMatch(refusal);
    expect(await statusOf(sent.id)).toBe('sent');
    expect(await settle(admin, sent.id, { closeRest: true, supplierNote: 'They lost it' })).toBe('');
    expect(await correct(keeper, p, lot.lotId, 2)).toBe('');

    const paid = await batch(); const covered = await sendBack(paid.lot.lotId, 30);
    expect(await settle(keeper, covered.id, { money: 2400 })).toBe(''); // 30 x 80
    expect(await statusOf(covered.id)).toBe('settled');
    expect((await sheet(paid.lot.lotId)).rows[0].lost).toBe(0);

    const small = await batch(); const few = await sendBack(small.lot.lotId, 4);
    expect(await settle(keeper, few.id, { refused: [{ lineId: few.line, quantity: 2, action: 'write_off' }] })).toBe(''); // 2 / 92
    expect(await settle(keeper, few.id, { closeRest: true, supplierNote: 'Nothing more' })).toBe(''); // 4 / 94
    expect((await sheet(small.lot.lotId)).rows[0].lost).toBe(4);
    expect(await correct(keeper, small.p, small.lot.lotId, 2)).toMatch(/6.3% is missing/); // 6 / 96
  });

  it('items counted in pieces stay as they were', async () => {
    const one = await pieces(); const sample = await display(one.p, one.lot.lotId, 6);
    expect(await move(keeper, sample.id, 'remove')).toBe('');
    const second = await display(one.p, one.lot.lotId, 2);
    expect(await edit(keeper, second.id, { status: 'removed' })).toBe('');
    const two = await pieces(); const sent = await sendBack(two.lot.lotId, 9);
    expect(await settle(keeper, sent.id, { refused: [{ lineId: sent.line, quantity: 5, action: 'write_off' }] })).toBe('');
    expect(await settle(keeper, sent.id, { closeRest: true, supplierNote: 'Nothing more' })).toBe('');
    expect(await statusOf(sent.id)).toBe('settled');
  });
});

describe('stone on a quote', () => {
  it('goes with tiles and chemicals, not with CP and sanitary', async () => {
    const p = await stone();
    const line = { ...w.line({ qty: 12.5, productId: p.id, sku: p.sku, name: p.name, rate: 140 }), category: 'Granite', unit: 'SQFT', mrpRateBasis: 'AREA' };
    const quote = await w.createQuote([line] as any);
    expect((await h.prisma.quote.findUniqueOrThrow({ where: { id: quote.id } })).quoteType).toBe('tile');
    expect(await refuse(w.createQuote([line, w.line({ qty: 1 })] as any))).toMatch(/granite and other stone/);
  });
});
