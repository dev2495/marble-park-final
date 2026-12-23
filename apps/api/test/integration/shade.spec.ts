import { Harness, Session, World, stamp } from '../harness';
import { challanWith, createBoxedTile, createCount, expectStockBooksAgree, tileLine } from '../stock-helpers';

const MANUAL = `mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`;
const RECEIVE = `mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`;
const SET = `mutation($input: LotShadeInput!) { setLotShade(input: $input) }`;
const WARNINGS = `query($id: ID!) { orderBatchWarnings(salesOrderId: $id) }`;

/** Tile shades: asked at receiving, one shade per order line when that is possible, filled in on old stock. */
describe('tile shades', () => {
  let h: Harness; let admin: Session; let w: World;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); w = await h.world(admin, { stock: 0 }); });
  afterAll(async () => { await h.close(); });

  const manual = (rows: any[], s: Session = admin) => s.gqlRaw(MANUAL, {
    input: { vendorName: 'Harness vendor', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: `HT-SH-${stamp()}`, lines: JSON.stringify(rows.map((row) => ({ enteredUnitCost: 30, rateUom: 'PC', ...row }))) },
  });
  const receiveShade = async (productId: string, pieces: number, shade: string) => {
    const done = await manual([{ productId, receivedQuantity: pieces, ...(shade ? { shade } : { shadeNotMarked: true }) }]);
    expect(done.errors).toBeUndefined();
  };
  const purchase = async (lines: any[]) => {
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', ...(Array.isArray(lines) && typeof lines[0] === 'string' ? { demandIds: lines } : { lines: JSON.stringify(lines) }) } })).createPurchaseOrder;
    return { id: po.id as string, lines: await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id }, orderBy: { createdAt: 'asc' } }) };
  };
  const receivePo = (purchaseOrderId: string, rows: any[]) => admin.gqlRaw(RECEIVE, {
    input: { purchaseOrderId, locationId: w.location.id, idempotencyKey: `HT-SHP-${stamp()}`, lines: JSON.stringify(rows) },
  });
  const orderTile = async (tile: any, boxes: number) => (await w.directOrder({ lines: [tileLine(w, tile, boxes)], paymentMode: 'credit' })) as any;
  /** What an order holds: [['A', 30], ...] in the order the batches came in. */
  const holds = async (salesOrderId: string) => {
    const rows = await h.prisma.lotReservation.findMany({ where: { reservation: { salesOrderId }, status: 'reserved', quantity: { gt: 0 } }, include: { lot: true } });
    const byShade = new Map<string, number>();
    for (const row of rows.sort((a, b) => a.lot.lotNumber.localeCompare(b.lot.lotNumber))) byShade.set(row.lot.shade || '', (byShade.get(row.lot.shade || '') || 0) + Number(row.quantity));
    return Array.from(byShade.entries());
  };

  describe('at receiving', () => {
    it('refuses a tile with no answer about the shade, on both ways of receiving, and posts nothing', async () => {
      const tile = await createBoxedTile(w, 10);
      const ask = /write the shade from the box, or choose "No shade on the box"/;
      expect((await manual([{ productId: tile.id, receivedQuantity: 10, shade: '' }])).errors?.[0].message).toMatch(ask);
      expect((await manual([{ productId: tile.id, receivedQuantity: 10, shade: 'A', shadeNotMarked: true }])).errors?.[0].message).toMatch(/not both/);
      const po = await purchase([{ productId: tile.id, orderedQuantity: 20, enteredUnitCost: 40, rateUom: 'PC' }]);
      expect((await receivePo(po.id, [{ purchaseOrderLineId: po.lines[0].id, receivedQuantity: 20, shadeNotMarked: false }])).errors?.[0].message).toMatch(ask);
      expect(await h.prisma.inventoryLot.count({ where: { productId: tile.id } })).toBe(0);
      expect((await h.prisma.purchaseOrderLine.findUnique({ where: { id: po.lines[0].id } }))!.receivedQuantity).toBe(0);
    });

    it('keeps the shade as the box says it, or that the box has none, and asks nothing for other goods', async () => {
      const tile = await createBoxedTile(w, 10);
      const tap = await w.createProduct();
      const done = await manual([
        { productId: tile.id, receivedQuantity: 10, shade: ' sh  12a ', supplierBatch: 'B-7' },
        { productId: tile.id, receivedQuantity: 20, shadeNotMarked: true },
        { productId: tap.id, receivedQuantity: 2, shade: '' },
      ]);
      expect(done.errors).toBeUndefined();
      const lots = await h.prisma.inventoryLot.findMany({ where: { productId: { in: [tile.id, tap.id] } }, orderBy: { lotNumber: 'asc' } });
      expect(lots.map((lot) => [lot.shade, lot.shadeNotMarked, lot.supplierBatch, (lot.attributes as any).shade])).toEqual([
        ['SH 12A', false, 'B-7', 'SH 12A'], [null, true, null, null], [null, false, null, null],
      ]);
    });

    it('takes one purchase line in two shades as two batches: one rate, one total, never more than ordered', async () => {
      const tile = await createBoxedTile(w, 10);
      const po = await purchase([{ productId: tile.id, orderedQuantity: 100 }]);
      const line = po.lines[0].id;
      expect((await receivePo(po.id, [{ purchaseOrderLineId: line, receivedQuantity: 60, shade: 'A' }, { purchaseOrderLineId: line, receivedQuantity: 50, shade: 'B' }])).errors?.[0].message).toMatch(/only 100 is still to come/);
      expect((await receivePo(po.id, [{ purchaseOrderLineId: line, receivedQuantity: 60, shade: 'A', enteredUnitCost: 400, rateUom: 'BOX' }, { purchaseOrderLineId: line, receivedQuantity: 40, shade: 'B', enteredUnitCost: 410, rateUom: 'BOX' }])).errors?.[0].message).toMatch(/two different rates/);
      // The rate is typed once, here on the second row, and is the cost of both batches.
      const done = await receivePo(po.id, [{ purchaseOrderLineId: line, receivedQuantity: 60, shade: 'A' }, { purchaseOrderLineId: line, receivedQuantity: 40, shade: 'B', enteredUnitCost: 400, rateUom: 'BOX' }]);
      expect(done.errors).toBeUndefined();
      const lots = await h.prisma.inventoryLot.findMany({ where: { productId: tile.id }, include: { balances: true }, orderBy: { lotNumber: 'asc' } });
      expect(lots.map((lot) => [lot.shade, Number(lot.unitCost), lot.costStatus, lot.balances[0].onHand])).toEqual([['A', 40, 'complete', 60], ['B', 40, 'complete', 40]]);
      const after = (await h.prisma.purchaseOrderLine.findUnique({ where: { id: line } }))!;
      expect([after.receivedQuantity, after.status, Number(after.enteredUnitCost)]).toEqual([100, 'received', 400]);
      expect(await h.prisma.auditEvent.count({ where: { entityId: line, action: 'purchase_order.rate_capture_on_inward' } })).toBe(1);
      expect((await expectStockBooksAgree(h, tile.id)).onHand).toBe(100);
    });

    it('fills the order the goods were bought for once, after both shades are in: one shade when one covers it', async () => {
      const tile = await createBoxedTile(w, 10);
      const order = await orderTile(tile, 15);
      const demand = (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: order.id } }))!;
      const po = await purchase([demand.id]);
      const line = po.lines[0].id;
      // Neither shade covers 150 pieces: oldest first, and the purchase need counts the receipt once.
      const part = await receivePo(po.id, [{ purchaseOrderLineId: line, receivedQuantity: 50, shade: 'A' }, { purchaseOrderLineId: line, receivedQuantity: 100, shade: 'B' }]);
      expect(part.errors).toBeUndefined();
      expect(await holds(order.id)).toEqual([['A', 50], ['B', 100]]);
      const need = (await h.prisma.purchaseDemand.findUnique({ where: { id: demand.id } }))!;
      expect([need.receivedQuantity, need.status]).toEqual([150, 'allocated']);
      expect((need.metadata as any).lastReceipt).toMatchObject({ acceptedQuantity: 150, toOwnOrder: 150 });

      const second = await createBoxedTile(w, 10);
      const waiting = await orderTile(second, 15);
      expect((await manual([{ productId: second.id, receivedQuantity: 100, shade: 'A' }, { productId: second.id, receivedQuantity: 200, shade: 'B' }])).errors).toBeUndefined();
      expect(await holds(waiting.id)).toEqual([['B', 150]]);
      await expectStockBooksAgree(h, second.id);
    });

    it('asks why pieces came damaged, and keeps the reason with the count', async () => {
      const tile = await createBoxedTile(w, 10);
      const row = { productId: tile.id, receivedQuantity: 20, damagedQuantity: 3, shade: 'A' };
      expect((await manual([{ ...row, damageReason: '' }])).errors?.[0].message).toBe(`${tile.sku}: choose why 3 came damaged.`);
      const grn = (await manual([{ ...row, damageReason: 'Bad packing: corners open' }])).data.createManualGoodsReceipt;
      const line = await h.prisma.goodsReceiptLine.findFirstOrThrow({ where: { goodsReceiptNoteId: grn.id } });
      expect((line.metadata as any).damageReason).toBe('Bad packing: corners open');
      const use = await h.prisma.reasonUse.findFirstOrThrow({ where: { entityId: grn.id, use: 'receipt_damage' } });
      expect([use.label, use.note, Number(use.quantity), use.unit]).toEqual(['Bad packing', 'corners open', 3, 'PC']);
    });
  });

  describe('holding stock for an order', () => {
    it('holds one shade when one covers the order: the oldest that can, else oldest first across shades', async () => {
      const tile = await createBoxedTile(w, 10);
      await receiveShade(tile.id, 100, 'A');
      await receiveShade(tile.id, 200, 'B');
      await receiveShade(tile.id, 300, 'C');
      expect(await holds((await orderTile(tile, 15)).id)).toEqual([['B', 150]]); // A has 10 boxes only
      expect(await holds((await orderTile(tile, 5)).id)).toEqual([['A', 50]]);
      expect(await holds((await orderTile(tile, 33)).id)).toEqual([['A', 50], ['B', 50], ['C', 230]]); // none covers 33
      await expectStockBooksAgree(h, tile.id);
    });

    it('takes one shade from several batches before mixing', async () => {
      const tile = await createBoxedTile(w, 10);
      await receiveShade(tile.id, 60, 'A');
      await receiveShade(tile.id, 60, 'B');
      await receiveShade(tile.id, 60, 'a');
      const order = await orderTile(tile, 10);
      expect(await holds(order.id)).toEqual([['A', 100]]);
      expect((await admin.gql(WARNINGS, { id: order.id })).orderBatchWarnings).toEqual([]);
    });

    it('gives a line that already holds a shade more of the same, even when another shade is older', async () => {
      const tile = await createBoxedTile(w, 10);
      await receiveShade(tile.id, 100, 'A');
      const order = await orderTile(tile, 20);
      expect(await holds(order.id)).toEqual([['A', 100]]);
      expect((await manual([{ productId: tile.id, receivedQuantity: 100, shade: 'B' }, { productId: tile.id, receivedQuantity: 100, shade: 'A' }])).errors).toBeUndefined();
      expect(await holds(order.id)).toEqual([['A', 200]]);
    });

    it('remembers the shade already sent to the customer', async () => {
      const tile = await createBoxedTile(w, 10);
      await receiveShade(tile.id, 100, 'A');
      const order = await orderTile(tile, 20);
      const pick = await w.pick(order.id);
      const challan = await challanWith(w, order.id, { pickListId: pick.id });
      await w.dispatch(challan.id);
      expect(await holds(order.id)).toEqual([]);
      expect((await manual([{ productId: tile.id, receivedQuantity: 100, shade: 'B' }, { productId: tile.id, receivedQuantity: 100, shade: 'A' }])).errors).toBeUndefined();
      expect(await holds(order.id)).toEqual([['A', 100]]);
    });

    it('keeps batches with no shade written as a group of their own', async () => {
      const tile = await createBoxedTile(w, 10);
      await receiveShade(tile.id, 40, '');
      await receiveShade(tile.id, 100, 'A');
      await receiveShade(tile.id, 40, '');
      expect(await holds((await orderTile(tile, 8)).id)).toEqual([['', 80]]);
    });
  });

  it('warns about two shades or an unwritten one on one line, not about two batches of one shade', async () => {
    const tile = await createBoxedTile(w, 10);
    await receiveShade(tile.id, 100, 'A');
    await receiveShade(tile.id, 100, 'B');
    const order = await orderTile(tile, 15);
    const lots = await h.prisma.inventoryLot.findMany({ where: { productId: tile.id }, orderBy: { lotNumber: 'asc' } });
    const text = async () => (await admin.gql(WARNINGS, { id: order.id })).orderBatchWarnings.map((row: any) => row.text);
    expect(await text()).toEqual([`2 batches: ${lots[0].lotNumber} (shade A), ${lots[1].lotNumber} (shade B). Check shades match before sending.`]);
    await h.prisma.inventoryLot.update({ where: { id: lots[1].id }, data: { shade: null } }); // as stock from before today
    expect(await text()).toEqual([`2 batches: ${lots[0].lotNumber} (shade A), ${lots[1].lotNumber} (shade not written). Check shades match before sending.`]);
    await admin.gql(SET, { input: { lotId: lots[1].id, shade: 'a' } });
    expect(await text()).toEqual([]);
  });

  describe('writing the shade on old stock', () => {
    it('saves it with history, says when some was already sent, and moves no stock', async () => {
      const tile = await createBoxedTile(w, 10);
      await receiveShade(tile.id, 100, '');
      const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: tile.id } });
      await h.prisma.inventoryLot.update({ where: { id: lot.id }, data: { shadeNotMarked: false } }); // as stock from before today
      const { setLotShade: first } = await (await h.as('inventory_manager')).gql(SET, { input: { lotId: lot.id, shade: 'k7' } });
      expect(first).toMatchObject({ shade: 'K7', shadeNotMarked: false, alreadySent: 0, message: 'Saved.' });
      expect((await h.prisma.inventoryLot.findUniqueOrThrow({ where: { id: lot.id } }))).toMatchObject({ shade: 'K7', attributes: expect.objectContaining({ shade: 'K7' }) });
      const audit = await h.prisma.auditEvent.findFirstOrThrow({ where: { entityId: lot.id, action: 'inventory_lot.shade_set' } });
      expect(audit.summary).toContain('Shade K7 (was Shade not written)');

      const order = await orderTile(tile, 3);
      const pick = await w.pick(order.id);
      await w.dispatch((await challanWith(w, order.id, { pickListId: pick.id })).id);
      const { setLotShade: later } = await admin.gql(SET, { input: { lotId: lot.id, notMarked: true } });
      expect(later).toMatchObject({ shade: null, shadeNotMarked: true, alreadySent: 30 });
      expect(later.message).toMatch(/30 pc of this batch already went to customers/);
      expect((await expectStockBooksAgree(h, tile.id)).onHand).toBe(70);
    });

    it('is open to people who receive, count or manage stock only, and to tiles only', async () => {
      const tile = await createBoxedTile(w, 10);
      await receiveShade(tile.id, 10, 'A');
      const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: tile.id } });
      expect((await (await h.as('sales')).gqlRaw(SET, { input: { lotId: lot.id, shade: 'B' } })).errors?.[0].message).toMatch(/restricted/i);
      expect((await admin.gqlRaw(SET, { input: { lotId: lot.id } })).errors?.[0].message).toMatch(/write the shade/i);
      await w.receiveGoods({ qty: 1 });
      const tap = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: w.product.id } });
      expect((await admin.gqlRaw(SET, { input: { lotId: tap.id, shade: 'B' } })).errors?.[0].message).toMatch(/not a tile/);
    });
  });

  it('shows the shade on the sticker and when the sticker is scanned', async () => {
    const tile = await createBoxedTile(w, 10);
    await receiveShade(tile.id, 10, 'M4');
    const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: tile.id } });
    const { createInternalLabelJob: job } = await admin.gql(`mutation($input: InternalLabelJobInput!) { createInternalLabelJob(input: $input) }`, { input: { lotId: lot.id, quantity: 1 } });
    const { internalLabelPrintData: print } = await admin.gql(`query($id: ID!) { internalLabelPrintData(id: $id) }`, { id: job.id });
    expect(print.labels[0].payload).toMatchObject({ lotNumber: lot.lotNumber, shade: 'M4' });
    const { scanInternalLabel: scan } = await admin.gql(`mutation($code: String!) { scanInternalLabel(labelCode: $code) }`, { code: print.labels[0].labelCode });
    expect(scan.label.lot.shade).toBe('M4');
  });

  it('asks for a reason on each counted line that differs, and counts it when the count is posted', async () => {
    const tile = await createBoxedTile(w, 10);
    await receiveShade(tile.id, 50, 'A');
    const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: tile.id } });
    const line = { productId: tile.id, lotId: lot.id };
    await expect(createCount(admin, { locationId: w.location.id, lines: [{ ...line, countedQuantity: 47, reason: '' }] })).rejects.toThrow(/the count is 47 and the system says 50\. Choose why/);
    const same = await createCount(admin, { locationId: w.location.id, lines: [{ ...line, countedQuantity: 50, reason: '' }] });
    expect(same.lines[0].reason).toBe('');
    const count = await createCount(admin, { locationId: w.location.id, lines: [{ ...line, countedQuantity: 47, reason: 'Broken in the godown: fell from the rack' }] });
    expect(await h.prisma.reasonUse.count({ where: { entityId: count.id } })).toBe(0);
    await admin.gql(`mutation($id: ID!) { approveStockCountSession(id: $id) }`, { id: count.id });
    const uses = await h.prisma.reasonUse.findMany({ where: { entityId: count.id } });
    expect(uses.map((row) => [row.use, row.label, row.note, Number(row.quantity), row.unit])).toEqual([['stock_count', 'Broken in the godown', 'fell from the rack', 3, 'PC']]);
    expect((await expectStockBooksAgree(h, tile.id)).onHand).toBe(47);
  });
});
