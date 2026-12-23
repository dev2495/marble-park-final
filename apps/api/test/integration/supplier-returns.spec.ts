/** Supplier returns: set aside, send, settle. Stock and money checked at every step, and when two people press at once. */
import { spawn } from 'child_process';
import { join } from 'path';
import { Harness, Session, World, stamp } from '../harness';
import { approveCount, createBoxedTile, createCount, expectStockBooksAgree, lotsAt, orderLines } from '../stock-helpers';

let h: Harness; let admin: Session; let keeper: Session; let w: World; let vendor: { id: string; name: string };
beforeAll(async () => {
  h = await Harness.boot(); admin = await h.as('admin'); keeper = await h.as('inventory_manager'); w = await h.world(admin, { stock: 7 });
  vendor = await h.prisma.vendor.create({ data: { id: `v-${stamp()}`, name: `Harness supplier ${stamp()}`, status: 'active', updatedAt: new Date() } as any });
});
afterAll(async () => { await h.close(); });

type Item = { id: string; sku: string; name: string };
const refuse = async (run: Promise<any>) => run.then(() => '', (error) => String(error.message));
const receive = async (p: Item, row: Record<string, any>) => (await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorId: vendor.id, vendorName: vendor.name, locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: p.id, enteredUnitCost: 250.35, rateUom: 'PC', ...row }]) } })).createManualGoodsReceipt;
const stone = async () => (await admin.gql(`mutation($input: StoneItemInput!) { saveStoneItem(input: $input) }`, { input: { name: `Harness back ${stamp()}`, stoneType: 'granite', mrp: 140, rate: 140 } })).saveStoneItem as Item;
/** An item with `quantity` pieces from the supplier, `damaged` of them broken. */
const stocked = async (quantity: number, damaged = 0) => {
  const p = await w.createProduct(); const receipt = await receive(p as any, { receivedQuantity: quantity, ...(damaged ? { damagedQuantity: damaged, damageReason: 'Broken in transit' } : {}) });
  return { p: p as Item, receipt, lot: ((await lotsAt(h, p.id, w.location.id)) as any[])[0] };
};
const aside = async (lines: any[], extra: Record<string, any> = {}, who = keeper) => (await who.gql(`mutation($input: SetAsideInput!) { setAsideForSupplier(input: $input) }`, { input: { vendorId: vendor.id, wants: 'replacement', reason: 'Broken on arrival', idempotencyKey: stamp(), lines: JSON.stringify(lines.map((line) => ({ locationId: w.location.id, takenFrom: 'available', ...line }))), ...extra } })).setAsideForSupplier;
const send = async (id: string, extra: Record<string, any> = {}) => (await keeper.gql(`mutation($input: SendSupplierReturnInput!) { sendSupplierReturn(input: $input) }`, { input: { id, ...extra } })).sendSupplierReturn;
const settle = async (id: string, input: Record<string, any>, who = admin) => (await who.gql(`mutation($input: SettleSupplierReturnInput!) { settleSupplierReturn(input: $input) }`, { input: { id, idempotencyKey: stamp(), ...input, ...(input.replaced ? { replaced: JSON.stringify(input.replaced) } : {}), ...(input.refused ? { refused: JSON.stringify(input.refused) } : {}) } })).settleSupplierReturn;
const cancel = async (id: string) => (await keeper.gql(`mutation($id: ID!) { cancelSupplierReturn(id: $id) }`, { id })).cancelSupplierReturn;
const page = async (who = admin, extra = '') => (await who.gql(`{ supplierReturns(take: 100${extra}) }`)).supplierReturns;
const choices = async (from: string, search: string, who = keeper) => (await who.gql(`query($f: String!, $s: String) { supplierReturnChoices(from: $f, search: $s) }`, { f: from, s: search })).supplierReturnChoices;

describe('set aside and cancel', () => {
  it('available goods go on hold so nobody can sell them; damaged stay damaged; cancel puts everything back', async () => {
    const { p, lot } = await stocked(20, 4);
    const before = await expectStockBooksAgree(h, p.id);
    expect(before).toMatchObject({ onHand: 20, damaged: 4, hold: 0, available: 16 });
    const made = await aside([{ lotId: lot.lotId, quantity: 6 }, { lotId: lot.lotId, quantity: 3, takenFrom: 'damaged' }]);
    expect(made).toMatchObject({ status: 'set_aside', vendorName: vendor.name, reason: 'Broken on arrival', quantityText: '9 pc' });
    expect(made.returnNumber).toMatch(/^SR\//);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 20, damaged: 4, hold: 6, available: 10 });
    expect(Number((await h.prisma.supplierReturn.findUniqueOrThrow({ where: { id: made.id } })).expectedAmount)).toBe(2253.15); // 9 x 250.35
    const used = await h.prisma.reasonUse.findFirstOrThrow({ where: { entityType: 'SupplierReturn', entityId: made.id } });
    expect([used.use, used.label, Number(used.quantity), Number(used.amount)]).toEqual(['supplier_return', 'Broken on arrival', 9, 2253.15]);
    // Nothing more than what is left can be set aside again.
    expect(await refuse(aside([{ lotId: lot.lotId, quantity: 11 }]))).toMatch(/only 10 pc is free to take.*held for orders are never taken/);
    expect(await refuse(aside([{ lotId: lot.lotId, quantity: 2, takenFrom: 'damaged' }]))).toMatch(/only 1 pc is damaged and not set aside/);
    expect(await refuse(aside([{ lotId: lot.lotId, quantity: 1, takenFrom: 'hold' }]))).toMatch(/only 0 pc is on hold and not set aside/);
    await cancel(made.id);
    expect(await expectStockBooksAgree(h, p.id)).toEqual(before);
    expect((await cancel(made.id)).status).toBe('cancelled');
    expect(await refuse(send(made.id))).toMatch(/cancelled/);
  });

  it('goods held for an order are never taken', async () => {
    const { p, lot } = await stocked(10);
    const order = await w.directOrder({ lines: [w.line({ qty: 8, productId: p.id, sku: p.sku, name: p.name })] });
    expect((await orderLines(h, order.id))[0].reservedQuantity).toBe(8);
    expect(await refuse(aside([{ lotId: lot.lotId, quantity: 3 }]))).toMatch(/only 2 pc is free/);
    await aside([{ lotId: lot.lotId, quantity: 2 }]);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ reserved: 8, hold: 2, available: 0 });
  });

  it('a stock correction cannot use up goods that are set aside', async () => {
    const { p, lot } = await stocked(10, 5);
    const made = await aside([{ lotId: lot.lotId, quantity: 3 }, { lotId: lot.lotId, quantity: 4, takenFrom: 'damaged' }]);
    const correct = async (type: string, quantity: number) => {
      const request = (await admin.gql(`mutation($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`, { input: { productId: p.id, lotId: lot.lotId, locationId: w.location.id, quantity, type, reason: 'Counted wrong earlier' } })).requestStockAdjustment;
      return refuse(admin.gql(`mutation($id: ID!) { decideStockAdjustment(id: $id, action: "approve") }`, { id: request.id }));
    };
    expect(await correct('hold_release', 1)).toMatch(new RegExp(`3 pc of ${p.sku} is set aside for supplier return ${made.returnNumber}`));
    expect(await correct('scrap_damage', 2)).toMatch(/set aside for supplier return/);
    expect(await correct('scrap_damage', 1)).toBe('');
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 9, damaged: 4, hold: 3 });
    await send(made.id);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 2, damaged: 0, hold: 0, available: 2 });
  });
});

describe('send and settle', () => {
  it('stock leaves only when sent, under its own name and not as a sale; new goods come as a normal batch and fill a waiting order', async () => {
    const { p, lot, receipt } = await stocked(12);
    const made = await aside([{ lotId: lot.lotId, quantity: 5 }], { goodsReceiptId: receipt.id });
    expect(made.goodsReceiptNumber).toBe(receipt.grnNumber);
    expect(await refuse(settle(made.id, { replaced: [{ lineId: made.lines[0].id, quantity: 5 }] }))).toMatch(/not sent yet/);
    const sent = await send(made.id, { vehicleNumber: 'gj 05 ab 1', lrNumber: 'LR-77' });
    expect(sent).toMatchObject({ status: 'sent', vehicleNumber: 'GJ 05 AB 1', lrNumber: 'LR-77' });
    await send(made.id); // pressed twice
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 7, hold: 0, available: 7 });
    const ledger = (await admin.gql(`{ stockLedgerEntries(productId: "${p.id}") }`)).stockLedgerEntries;
    expect(ledger.filter((row: any) => row.type === 'supplier_return')).toMatchObject([{ typeName: 'Sent back to supplier', quantity: 5, sourceDocumentNo: made.returnNumber }]);
    const movers = (await admin.gql(`{ ownerReport(kind: "movers", filters: { tab: "low" }) }`)).ownerReport;
    expect(movers.table.rows.find((row: any) => row.id === p.id)?.out30 || 0).toBe(0);
    expect(await refuse(cancel(made.id))).toMatch(/already left/);

    const order = await w.directOrder({ lines: [w.line({ qty: 9, productId: p.id, sku: p.sku, name: p.name })] });
    expect((await orderLines(h, order.id))[0]).toMatchObject({ reservedQuantity: 7, backorderedQuantity: 2 });
    const part = await settle(made.id, { replaced: [{ lineId: made.lines[0].id, quantity: 3, supplierBatch: 'NEW-1' }] });
    expect(part).toMatchObject({ status: 'sent', owed: 500.7 }); // 2 left x 250.35
    expect(part.lines[0]).toMatchObject({ replacedQuantity: 3, leftQuantity: 2 });
    expect((await orderLines(h, order.id))[0]).toMatchObject({ reservedQuantity: 9, backorderedQuantity: 0 });
    const fresh = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: p.id, supplierBatch: 'NEW-1' } });
    expect(Number(fresh.unitCost)).toBe(250.35);
    expect((await h.prisma.goodsReceiptNote.findUniqueOrThrow({ where: { id: fresh.sourceId } })).metadata).toMatchObject({ supplierReturnId: made.id });
    expect(await refuse(settle(made.id, { replaced: [{ lineId: made.lines[0].id, quantity: 3 }] }))).toMatch(/only 2 pc is still with/);
    const done = await settle(made.id, { replaced: [{ lineId: made.lines[0].id, quantity: 2 }] });
    expect(done).toMatchObject({ status: 'settled', outcome: 'replaced', owed: 0 });
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 12, reserved: 9 });
    expect(await refuse(settle(made.id, { money: 10 }))).toMatch(/already settled/);
  });

  it('part new goods, part money, part not accepted: each piece is accounted for once', async () => {
    const { p, lot } = await stocked(20, 6);
    const made = await aside([{ lotId: lot.lotId, quantity: 4 }, { lotId: lot.lotId, quantity: 6, takenFrom: 'damaged' }], { wants: 'money' });
    const good = made.lines.find((line: any) => line.takenFrom === 'available'); const broken = made.lines.find((line: any) => line.takenFrom === 'damaged');
    await send(made.id);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10, damaged: 0, available: 10 });
    const first = await settle(made.id, { replaced: [{ lineId: good.id, quantity: 1 }], refused: [{ lineId: broken.id, quantity: 2, action: 'back' }, { lineId: broken.id, quantity: 1, action: 'write_off' }] });
    expect(first).toMatchObject({ status: 'sent', owed: 1502.1 }); // 3 + 3 left x 250.35
    expect(first.lines.find((line: any) => line.id === broken.id)).toMatchObject({ backQuantity: 2, writtenOffQuantity: 1, leftQuantity: 3 });
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 13, damaged: 2, available: 11 });
    const second = await settle(made.id, { money: 1000 });
    expect(second).toMatchObject({ status: 'sent', settledAmount: 1000, owed: 502.1 });
    const last = await settle(made.id, { money: 450.25, closeRest: true, supplierNote: 'Rest given as discount' });
    expect(last).toMatchObject({ status: 'settled', outcome: 'part', settledAmount: 1450.25, owed: 0, supplierNote: 'Rest given as discount' });
    expect(last.settlements).toHaveLength(3);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 13, damaged: 2 });
  });

  it('money in full settles it; closing with nothing needs a note; refused goods can all come back', async () => {
    const a = await stocked(4); const one = await aside([{ lotId: a.lot.lotId, quantity: 2 }], { wants: 'money' }); await send(one.id);
    expect(await settle(one.id, { money: 500.7 })).toMatchObject({ status: 'settled', outcome: 'money_back' });
    const b = await stocked(4); const two = await aside([{ lotId: b.lot.lotId, quantity: 2 }]); await send(two.id);
    expect(await refuse(settle(two.id, { closeRest: true }))).toMatch(/Write what the supplier said/);
    expect(await settle(two.id, { refused: [{ lineId: two.lines[0].id, quantity: 2, action: 'back' }] })).toMatchObject({ status: 'settled', outcome: 'refused' });
    expect(await expectStockBooksAgree(h, b.p.id)).toMatchObject({ onHand: 4, available: 4, hold: 0 });
  });

  it('stone goes back in sq ft to the hundredth; a tile replacement asks for its shade', async () => {
    const p = await stone(); await receive(p, { sqft: 100.25, enteredUnitCost: 85.5, rateUom: 'SQFT' });
    const [lot] = await lotsAt(h, p.id, w.location.id) as any[];
    const made = await aside([{ lotId: lot.lotId, quantity: 37.35 }]);
    expect(made).toMatchObject({ quantityText: '37.35 sq ft' }); expect(made.lines[0].quantity).toBe(37.35);
    expect(await refuse(aside([{ lotId: lot.lotId, quantity: 1.234 }]))).toMatch(/two decimals/);
    await send(made.id);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 6290 });
    const sheet = (await admin.gql(`{ stoneCountSheet(locationId: "${w.location.id}", lotIds: ["${lot.lotId}"]) }`)).stoneCountSheet;
    expect(sheet.rows[0]).toMatchObject({ received: 100.25, supplier: 37.35, moved: 0, shouldBe: 62.9, used: 0 });
    const done = await settle(made.id, { replaced: [{ lineId: made.lines[0].id, slabs: [{ lengthFt: 9, widthFt: 4 }] }] });
    expect(done.lines[0]).toMatchObject({ replacedQuantity: 36, leftQuantity: 1.35, unitCost: 85.5 });
    expect(done.owed).toBe(115.43); // 1.35 x 85.50 = 115.425
    expect(JSON.stringify(done)).not.toMatch(/3735|"135"/);

    const tile = await createBoxedTile(w, 4); await receive(tile, { boxes: 5, enteredUnitCost: 400, rateUom: 'BOX', shade: 'A1' });
    const [tileLot] = await lotsAt(h, tile.id, w.location.id) as any[];
    const back = await aside([{ lotId: tileLot.lotId, quantity: 8 }], { reason: 'Wrong shade' }); await send(back.id);
    expect(await refuse(settle(back.id, { replaced: [{ lineId: back.lines[0].id, quantity: 8 }] }))).toMatch(/write the shade/);
    await settle(back.id, { replaced: [{ lineId: back.lines[0].id, quantity: 8, shade: 'b2' }] });
    expect(await h.prisma.inventoryLot.count({ where: { productId: tile.id, shade: 'B2' } })).toBe(1);
    await expectStockBooksAgree(h, tile.id);
  });
});

describe('at the same moment', () => {
  it('the same goods cannot be set aside twice, sent twice or settled twice', async () => {
    const { p, lot } = await stocked(5);
    const both = await Promise.allSettled([aside([{ lotId: lot.lotId, quantity: 4 }]), aside([{ lotId: lot.lotId, quantity: 4 }])]);
    expect(both.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 5, hold: 4, available: 1 });
    const made = (both.find((row) => row.status === 'fulfilled') as any).value;
    await Promise.allSettled([send(made.id), send(made.id)]);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 1, hold: 0 });
    const key = stamp(); const input = { idempotencyKey: key, replaced: [{ lineId: made.lines[0].id, quantity: 2 }] };
    await Promise.allSettled([settle(made.id, input), settle(made.id, input)]);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 3 });
    await settle(made.id, input);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 3 });
  });

  it('one key makes one return; send and cancel together end in one of the two', async () => {
    const { p, lot } = await stocked(6); const idempotencyKey = stamp();
    const [first, second] = await Promise.all([aside([{ lotId: lot.lotId, quantity: 2 }], { idempotencyKey }), aside([{ lotId: lot.lotId, quantity: 2 }], { idempotencyKey })]);
    expect(first.id).toBe(second.id);
    await Promise.allSettled([send(first.id), cancel(first.id)]);
    const status = (await h.prisma.supplierReturn.findUniqueOrThrow({ where: { id: first.id } })).status;
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject(status === 'sent' ? { onHand: 4, hold: 0 } : { onHand: 6, hold: 0 });
  });
});

describe('where a return starts, and who may', () => {
  it('offers damaged stock, a receipt, goods a customer returned for the supplier, or a batch', async () => {
    const { p, lot, receipt } = await stocked(10, 2);
    expect(await choices('damaged', p.sku)).toMatchObject([{ lotId: lot.lotId, damaged: 2, vendorName: vendor.name, goodsReceiptNumber: receipt.grnNumber }]);
    expect((await choices('receipt', receipt.grnNumber)).map((row: any) => row.lotId)).toEqual([lot.lotId]);
    expect((await choices('batch', lot.lot.lotNumber))[0]).toMatchObject({ available: 8, damaged: 2, hold: 0 });
    expect(await choices('customer_return', p.sku)).toEqual([]);
    const order = await w.directOrder({ lines: [w.line({ qty: 3, productId: p.id, sku: p.sku, name: p.name })] });
    await w.deliver((await w.ship(order.id)).challan.id);
    const sentLine = await h.prisma.dispatchLine.findFirstOrThrow({ where: { salesOrderId: order.id } });
    await admin.gql(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: { salesOrderId: order.id, challanId: sentLine.challanId, locationId: w.location.id, reason: 'Broken on arrival', refundMode: 'store_credit', refundAmount: 0, receive: true, idempotencyKey: stamp(), lines: JSON.stringify([{ dispatchLineId: sentLine.id, productId: p.id, sku: p.sku, quantity: 1, disposition: 'supplier_return' }]) } });
    expect(await choices('customer_return', p.sku)).toMatchObject([{ lotId: lot.lotId, hold: 1 }]);
    const made = await aside([{ lotId: lot.lotId, quantity: 1, takenFrom: 'hold' }]);
    expect(await choices('customer_return', p.sku)).toEqual([]);
    await cancel(made.id);
    expect((await choices('customer_return', p.sku))[0].hold).toBe(1);
    await expectStockBooksAgree(h, p.id);
  });

  it('sales and dispatch may not; stock staff do not see cost; the owner sees what is owed per supplier', async () => {
    for (const role of ['sales', 'dispatch_ops']) {
      const other = await h.as(role);
      expect(await refuse(page(other))).toMatch(/restricted|permission|access|allow/i);
    }
    const { lot } = await stocked(3); const made = await aside([{ lotId: lot.lotId, quantity: 2 }]); await send(made.id);
    const seen = JSON.stringify([(await page(keeper)).items.find((row: any) => row.id === made.id), (await page(keeper)).counts, (await page(keeper)).owed, await keeper.gql(`{ supplierReturn(id: "${made.id}") }`), await choices('batch', lot.lot.lotNumber)]);
    expect(seen).not.toMatch(/unitCost|expected|"owed":\d|250\.35|500\.7/);
    const full = await page(admin);
    expect(full.owed.find((row: any) => row.vendorId === vendor.id).amount).toBeGreaterThanOrEqual(500.7);
    expect(full.counts.owed).toBeGreaterThanOrEqual(500.7);
    expect(full.counts.sent).toBeGreaterThan(0);
  });
});

describe('the return note', () => {
  it('prints what goes back in plain units, with prices only for someone who may see buying cost', async () => {
    const p = await stone();
    await receive(p, { sqft: 100, rateUom: 'SQFT', enteredUnitCost: 85.5 });
    const lot = ((await lotsAt(h, p.id, w.location.id)) as any[])[0];
    const made = await aside([{ lotId: lot.lotId, quantity: 12.35 }]);
    await send(made.id, { vehicleNumber: 'GJ 05 XX 0101' });
    const [row, forKeeper] = [admin, keeper].map((who) => who.gql(`query($id: ID!) { supplierReturn(id: $id) }`, { id: made.id }));
    expect((await row).supplierReturn.lines[0]).toMatchObject({ quantityText: '12.35 sq ft', quantity: 12.35, value: 1055.93 });
    expect((await forKeeper).supplierReturn.lines[0].value).toBeUndefined();
    if (!(h as any).app.getHttpServer().listening) await (h as any).app.listen(0, '127.0.0.1');
    const root = join(__dirname, '../../../..');
    const print = (token: string) => new Promise<{ head: string; error: string; name: string }>((done) => {
      const run = spawn(process.execPath, [join(root, 'scripts/render-supplier-return-pdf.cjs'), made.id, 'http://127.0.0.1:1/x', `http://127.0.0.1:${(h as any).app.getHttpServer().address().port}/graphql`], { cwd: join(root, 'apps/web'), env: { ...process.env, PDF_SESSION_TOKEN: token } });
      const out: Buffer[] = []; let error = '';
      run.stdout.on('data', (part) => out.push(part)); run.stderr.on('data', (part) => { error += part; });
      run.on('close', () => { const pdf = Buffer.concat(out); done({ head: pdf.subarray(0, 4).toString(), error, name: error }); });
    });
    for (const who of [admin, keeper]) {
      const note = await print((who as any).token);
      expect(note.head).toBe('%PDF');
      expect(note.name).toContain(made.returnNumber);
    }
    // No sign-in, no note.
    expect((await print('')).error).toMatch(/Login required/i);
  }, 120000);
});

describe('replacements are not purchases', () => {
  const figures = async () => {
    const report = (await admin.gql(`{ ownerReport(kind: "orders-invoices") }`)).ownerReport;
    const bought = (await admin.gql(`{ managementReport }`)).managementReport.procurement;
    const desk = (await admin.gql(`{ procurementSummary }`)).procurementSummary;
    return {
      value: report.kpis.find((row: any) => row.key === 'grn').value, receipts: Number(/(\d+) GRN/.exec(report.kpis.find((row: any) => row.key === 'grn').sub)![1]),
      received: bought.receivedQuantity, damaged: bought.damagedReceivedQuantity, sqft: bought.stone.receivedQuantity, replaced: bought.replacedQuantity, replacedSqft: bought.stone.replacedQuantity,
      todayReceipts: desk.receiptsToday, todayUnits: desk.acceptedUnitsToday, todaySqft: desk.receivedSqftToday, papers: desk.documentExceptionsToday, todayReplacements: desk.replacementReceiptsToday,
    };
  };
  const change = (from: any, to: any) => Object.fromEntries(Object.keys(to).map((key) => [key, Math.round((to[key] - from[key]) * 100) / 100]));

  const bySource = async (name: string) => Number((await admin.gql(`{ ownerReport(kind: "stock-value", filters: { tab: "source" }) }`)).ownerReport.table.rows.find((row: any) => row.name === name)?.units || 0);

  it('buy 10, send 4 back, get 4 new ones: 10 bought, 10 in stock at their full value', async () => {
    const start = await figures();
    const { p, lot } = await stocked(10);
    const bought = await figures();
    expect(change(start, bought)).toEqual({ value: 2503.5, receipts: 1, received: 10, damaged: 0, sqft: 0, replaced: 0, replacedSqft: 0, todayReceipts: 1, todayUnits: 10, todaySqft: 0, papers: 1, todayReplacements: 0 });
    const sources = [await bySource('Manual GRN'), await bySource('Replaced by supplier')];
    const made = await aside([{ lotId: lot.lotId, quantity: 4 }]); await send(made.id);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 6 });
    await settle(made.id, { replaced: [{ lineId: made.lines[0].id, quantity: 4 }] });
    expect(change(bought, await figures())).toEqual({ value: 0, receipts: 0, received: 0, damaged: 0, sqft: 0, replaced: 4, replacedSqft: 0, todayReceipts: 0, todayUnits: 0, todaySqft: 0, papers: 0, todayReplacements: 1 });
    expect([await bySource('Manual GRN'), await bySource('Replaced by supplier')]).toEqual([sources[0] - 4, sources[1] + 4]);
    // The goods themselves are real: counted, valued, and listed as a receipt.
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10, available: 10 });
    const lots: any[] = await lotsAt(h, p.id, w.location.id);
    const costs = await h.prisma.inventoryLot.findMany({ where: { productId: p.id }, select: { id: true, unitCost: true } });
    expect(Math.round(lots.reduce((sum, row) => sum + row.onHand * Number(costs.find((cost) => cost.id === row.lotId)!.unitCost), 0) * 100)).toBe(250350);
    const listed = (await admin.gql(`query($s: String) { goodsReceiptPage(search: $s) }`, { s: p.sku })).goodsReceiptPage;
    expect(listed.items.map((row: any) => row.metadata?.returnNumber || '').sort()).toEqual(['', made.returnNumber]);
  });

  it('stone the same way, in sq ft', async () => {
    const p = await stone(); await receive(p, { sqft: 100, rateUom: 'SQFT', enteredUnitCost: 85.5 });
    const lot = ((await lotsAt(h, p.id, w.location.id)) as any[])[0]; const bought = await figures();
    const made = await aside([{ lotId: lot.lotId, quantity: 12.35 }]); await send(made.id);
    await settle(made.id, { replaced: [{ lineId: made.lines[0].id, quantity: 12.35 }] });
    expect(change(bought, await figures())).toMatchObject({ value: 0, received: 0, sqft: 0, replaced: 0, replacedSqft: 12.35, todayUnits: 0, todaySqft: 0, todayReplacements: 1 });
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10000 });
  });
});

describe('cost, holds and limits', () => {
  it('uses the cost of the batch when it was added after the goods were set aside', async () => {
    const p = await w.createProduct() as any;
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: vendor.name, lines: JSON.stringify([{ productId: p.id, orderedQuantity: 10 }]) } })).createPurchaseOrder;
    const poLine = await h.prisma.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
    await admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input: { purchaseOrderId: po.id, idempotencyKey: stamp(), locationId: w.location.id, lines: JSON.stringify([{ purchaseOrderLineId: poLine.id, receivedQuantity: 10 }]) } });
    const lot = ((await lotsAt(h, p.id, w.location.id)) as any[])[0];
    const made = await aside([{ lotId: lot.lotId, quantity: 4 }]); await send(made.id);
    expect((await admin.gql(`{ supplierReturn(id: "${made.id}") }`)).supplierReturn).toMatchObject({ owed: 0, expected: 0, costMissing: true });
    await admin.gql(`mutation($input: CompletePurchaseOrderCostsInput!) { completePurchaseOrderCosts(input: $input) }`, { input: { purchaseOrderId: po.id, reason: 'Supplier bill came later', lines: JSON.stringify([{ purchaseOrderLineId: poLine.id, enteredUnitCost: 250.35, rateUom: 'PC' }]) } });
    expect((await admin.gql(`{ supplierReturn(id: "${made.id}") }`)).supplierReturn).toMatchObject({ owed: 1001.4, expected: 1001.4, costMissing: false, lines: [{ unitCost: 250.35, value: 1001.4 }] });
    expect(JSON.stringify((await keeper.gql(`{ supplierReturn(id: "${made.id}") }`)).supplierReturn)).not.toMatch(/250.35|1001.4/);
    expect((await page()).items.find((row: any) => row.id === made.id).owed).toBe(1001.4);
    await settle(made.id, { replaced: [{ lineId: made.lines[0].id, quantity: 4 }] });
    const fresh = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: p.id, id: { not: lot.lotId } } });
    expect([Number(fresh.unitCost), fresh.costStatus]).toEqual([250.35, 'complete']);
    expect(Number((await h.prisma.goodsReceiptLine.findFirstOrThrow({ where: { lotId: fresh.id } })).unitCost)).toBe(250.35);
  });

  it('goods set aside stay held when a godown counts in stock again, and no correction there takes them', async () => {
    const name = `Back room ${stamp()}`; const code = `Z${stamp()}`.slice(0, 12);
    const place = (await admin.gql(`mutation($input: StockLocationInput!) { createStockLocation(input: $input) }`, { input: { name, code, type: 'warehouse', status: 'active' } })).createStockLocation;
    const flag = (on: boolean) => admin.gql(`mutation($id: ID!, $input: StockLocationInput!) { updateStockLocation(id: $id, input: $input) }`, { id: place.id, input: { name, code, type: 'warehouse', status: 'active', metadata: { excludeFromAvailableStock: on } } });
    const p = await w.createProduct() as any; await w.receiveGoods({ qty: 10, locationId: place.id, productId: p.id });
    const lot = ((await lotsAt(h, p.id, place.id)) as any[])[0];
    await flag(true);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10, hold: 10, available: 0 });
    const made = await aside([{ lotId: lot.lotId, quantity: 4, takenFrom: 'hold', locationId: place.id }]);
    const request = (await admin.gql(`mutation($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`, { input: { productId: p.id, lotId: lot.lotId, locationId: place.id, quantity: 7, type: 'decrease', reason: 'Counted wrong earlier' } })).requestStockAdjustment;
    expect(await refuse(admin.gql(`mutation($id: ID!) { decideStockAdjustment(id: $id, action: "approve") }`, { id: request.id }))).toContain(made.returnNumber);
    await flag(false);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10, hold: 4, available: 6 });
    // Nothing left to protect once the return is cancelled: the rest of the godown's hold comes off too.
    await cancel(made.id);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10, hold: 0, available: 10 });
    await flag(true); const again = await aside([{ lotId: lot.lotId, quantity: 4, takenFrom: 'hold', locationId: place.id }]); await flag(false); await send(again.id);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 6, hold: 0, available: 6 });
    // The hold of goods that left is not released from other goods later.
    const request2 = (await admin.gql(`mutation($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`, { input: { productId: p.id, lotId: lot.lotId, locationId: place.id, quantity: 2, type: 'hold', reason: 'Counted wrong earlier' } })).requestStockAdjustment;
    await admin.gql(`mutation($id: ID!) { decideStockAdjustment(id: $id, action: "approve") }`, { id: request2.id });
    await cancel((await aside([{ lotId: lot.lotId, quantity: 1, takenFrom: 'hold', locationId: place.id }])).id);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 6, hold: 2, available: 4 });
  });

  it('goods not accepted come back the way the godown stands now; a hold of their own stays', async () => {
    const name = `Side room ${stamp()}`; const code = `S${stamp()}`.slice(0, 12);
    const place = (await admin.gql(`mutation($input: StockLocationInput!) { createStockLocation(input: $input) }`, { input: { name, code, type: 'warehouse', status: 'active' } })).createStockLocation;
    const flag = (on: boolean) => admin.gql(`mutation($id: ID!, $input: StockLocationInput!) { updateStockLocation(id: $id, input: $input) }`, { id: place.id, input: { name, code, type: 'warehouse', status: 'active', metadata: { excludeFromAvailableStock: on } } });
    const goods = async () => { const p = await w.createProduct() as any; await w.receiveGoods({ qty: 10, locationId: place.id, productId: p.id }); return { p, lotId: ((await lotsAt(h, p.id, place.id)) as any[])[0].lotId as string }; };
    const away = async (lotId: string) => { const made = await aside([{ lotId, quantity: 4, takenFrom: 'hold', locationId: place.id }]); return { id: made.id as string, back: (quantity: number) => settle(made.id, { refused: [{ lineId: made.lines[0].id, quantity, action: 'back' }] }) }; };
    const one = await goods(); const two = await goods(); const three = await goods();
    const correct = async (type: string, quantity: number) => { const request = (await admin.gql(`mutation($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`, { input: { productId: three.p.id, lotId: three.lotId, locationId: place.id, quantity, type, reason: 'Counted wrong earlier' } })).requestStockAdjustment; await admin.gql(`mutation($id: ID!) { decideStockAdjustment(id: $id, action: "approve") }`, { id: request.id }); };
    await correct('hold', 4); const held = await away(three.lotId); await send(held.id); await held.back(4);
    expect(await expectStockBooksAgree(h, three.p.id)).toMatchObject({ onHand: 10, hold: 4, available: 6 });

    await flag(true);
    const first = await away(one.lotId); const second = await away(two.lotId); await send(second.id);
    // Back while the godown is still kept out of stock: held with everything else there, and freed with it.
    await second.back(3);
    expect(await expectStockBooksAgree(h, two.p.id)).toMatchObject({ onHand: 9, hold: 9, available: 0 });
    await flag(false); await send(first.id); await first.back(1); await first.back(3); await second.back(1);
    expect(await expectStockBooksAgree(h, one.p.id)).toMatchObject({ onHand: 10, hold: 0, available: 10 });
    expect(await expectStockBooksAgree(h, two.p.id)).toMatchObject({ onHand: 10, hold: 0, available: 10 });
    expect(await expectStockBooksAgree(h, three.p.id)).toMatchObject({ onHand: 10, hold: 4, available: 6 });
    await flag(true); await flag(false);
    expect(await expectStockBooksAgree(h, one.p.id)).toMatchObject({ hold: 0, available: 10 });
    expect(await expectStockBooksAgree(h, three.p.id)).toMatchObject({ hold: 4, available: 6 });
  });

  it('a replacement that came before the cost follows the old batch, from the PO or by hand', async () => {
    for (const way of ['po', 'batch']) {
      const p = await w.createProduct() as any;
      const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: vendor.name, lines: JSON.stringify([{ productId: p.id, orderedQuantity: 10 }]) } })).createPurchaseOrder;
      const poLine = await h.prisma.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
      await admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input: { purchaseOrderId: po.id, idempotencyKey: stamp(), locationId: w.location.id, lines: JSON.stringify([{ purchaseOrderLineId: poLine.id, receivedQuantity: 10 }]) } });
      const old = ((await lotsAt(h, p.id, w.location.id)) as any[])[0].lotId as string;
      const replace = async (lotId: string, known: string[]) => { const made = await aside([{ lotId, quantity: 4 }]); await send(made.id); await settle(made.id, { replaced: [{ lineId: made.lines[0].id, quantity: 4 }] }); return h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: p.id, id: { notIn: known } } }); };
      const first = await replace(old, [old]); const second = await replace(first.id, [old, first.id]);
      expect([Number(first.unitCost), first.costStatus, Number(second.unitCost)]).toEqual([0, 'pending', 0]);
      if (way === 'po') await admin.gql(`mutation($input: CompletePurchaseOrderCostsInput!) { completePurchaseOrderCosts(input: $input) }`, { input: { purchaseOrderId: po.id, reason: 'Supplier bill came later', lines: JSON.stringify([{ purchaseOrderLineId: poLine.id, enteredUnitCost: 250.35, rateUom: 'PC' }]) } });
      else await admin.gql(`mutation($id: ID!) { correctMissingInventoryLotCost(id: $id, unitCost: 250.35, reason: "Supplier bill came later") }`, { id: old });
      for (const lot of await h.prisma.inventoryLot.findMany({ where: { productId: p.id } })) {
        expect([Number(lot.unitCost), lot.costStatus]).toEqual([250.35, 'complete']);
        if (lot.id !== old) expect(await h.prisma.goodsReceiptLine.findFirstOrThrow({ where: { lotId: lot.id } }).then((row) => [Number(row.unitCost), row.costStatus])).toEqual([250.35, 'complete']);
      }
    }
  });

  it('a count below what is set aside names the return', async () => {
    const { p, lot } = await stocked(10, 5);
    const made = await aside([{ lotId: lot.lotId, quantity: 3 }, { lotId: lot.lotId, quantity: 4, takenFrom: 'damaged' }]);
    const session = await createCount(admin, { locationId: w.location.id, lines: [{ productId: p.id, lotId: lot.lotId, countedQuantity: 5, reason: 'Not found' }] });
    const said = (await approveCount(admin, session.id)).errors?.[0].message;
    expect(said).toContain(made.returnNumber); expect(said).toMatch(/set aside/);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10, damaged: 5, hold: 3 });
  });

  it('refuses money far above what the goods cost, and takes a little more than cost for the tax', async () => {
    const { lot } = await stocked(10); // 4 x 250.35 = 1,001.40
    const made = await aside([{ lotId: lot.lotId, quantity: 4 }], { wants: 'money' }); await send(made.id);
    expect(await refuse(settle(made.id, { money: 10014 }))).toMatch(/far more than/);
    expect((await settle(made.id, { money: 500 })).status).toBe('sent');
    expect(await refuse(settle(made.id, { money: 1600 }))).toMatch(/far more than/); // 2,100 in all
    expect(await settle(made.id, { money: 681.65 })).toMatchObject({ status: 'settled', settledAmount: 1181.65 }); // cost and 18% tax
  });
});
