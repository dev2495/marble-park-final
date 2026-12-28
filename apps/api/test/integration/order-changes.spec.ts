import { Harness, Session, World, stamp } from '../harness';
import { expectStockBooksAgree, orderLines, tileLine } from '../stock-helpers';
import { syncSalesOrderLinesForQuoteTx } from '../../src/modules/common/stock-posting';

/**
 * Order changes after an order is placed (29 Nov release, workstream F): move held stock to another
 * order (the same lots move, the first order is owed), release it to the shelf, reduce or cancel a
 * line (waiting first, then held; money scales), deliver complete only, batch-mix warnings, and
 * "Take N from SO/…" while creating an order. The stock books are checked after every step.
 */
describe('order changes: move, release, reduce, deliver complete', () => {
  let h: Harness; let admin: Session; let owner: Session; let manager: Session; let sales: Session;
  beforeAll(async () => {
    h = await Harness.boot();
    admin = await h.as('admin');
    owner = await h.as('owner');
    manager = await h.as('sales_manager');
    sales = await h.as('sales');
  });
  afterAll(async () => { await h.close(); });

  const sum = (rows: any[]) => rows.reduce((t, r) => t + Number(r.quantity || 0), 0);
  const held = async (orderId: string) => sum(await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, status: 'reserved' } }));
  const waiting = async (orderId: string) => sum(await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, status: 'backordered' } }));
  const lineOf = async (orderId: string) => (await orderLines(h, orderId))[0];

  const MOVE = `mutation($input: MoveOrderStockInput!) { moveOrderStock(input: $input) }`;
  const RELEASE = `mutation($input: ReleaseOrderStockInput!) { releaseOrderStock(input: $input) }`;
  const REDUCE = `mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`;
  const DELIVER_COMPLETE = `mutation($id: ID!, $value: Boolean!, $reason: String) { setOrderDeliverComplete(salesOrderId: $id, value: $value, reason: $reason) }`;

  async function boxOnlyTile(w: World, perBox = 10) {
    const sku = `HT-TILE-${stamp()}`;
    const p = (await w.s.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name } }`, {
      input: {
        sku, internalCode: sku, name: `Harness tile ${sku}`, category: 'Tiles', brand: 'Harness', finish: 'Glossy',
        unit: 'BOX', baseUom: 'PC', purchaseUom: 'BOX', salesUom: 'BOX', piecesPerPack: perBox, allowLoose: false,
        defaultMrpInclusive: 590, defaultNrpInclusive: 500, floorPriceInclusive: 400,
        priceRateBasis: 'PIECE', priceUom: 'PC', mrpSource: 'MANUAL', taxClass: 'GST_18',
      },
    })).createProduct as { id: string; sku: string; name: string };
    return { ...p, piecesPerPack: perBox };
  }

  /** A direct order with an optional promise date, deliver-complete flag and stock taken from other orders. */
  function directOrder(w: World, lines: any[], o: { promisedDate?: Date; deliverComplete?: boolean; takeFrom?: any[]; takeFromReason?: string; key?: string; as?: Session } = {}) {
    return (o.as || admin).gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, {
      input: {
        customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'credit', paymentTerms: 'Net 30', idempotencyKey: o.key || `HT-OC-${stamp()}`,
        lines: JSON.stringify(lines), promisedDate: o.promisedDate, deliverComplete: o.deliverComplete,
        ...(o.takeFrom ? { takeFrom: JSON.stringify(o.takeFrom), takeFromReason: o.takeFromReason } : {}),
      },
    });
  }
  async function order(w: World, lines: any[], o: Parameters<typeof directOrder>[2] = {}) {
    const r = await directOrder(w, lines, o);
    if (r.errors?.length) throw new Error(r.errors.map((e: any) => e.message).join('; '));
    return r.data.createDirectSalesOrder as { id: string; orderNumber: string };
  }

  /** Every reserved row equals its live lot rows; order line counts match its rows (base units / perBox). */
  async function expectHoldsAgree(orderId: string, productId: string, perBox = 1) {
    await expectStockBooksAgree(h, productId);
    const rows = await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, productId }, include: { lotAllocations: true } });
    for (const r of rows.filter((row) => row.status === 'reserved')) {
      expect({ reservation: r.id, lots: sum(r.lotAllocations.filter((a) => a.status === 'reserved')) }).toEqual({ reservation: r.id, lots: r.quantity });
    }
    for (const r of rows.filter((row) => row.status !== 'reserved')) {
      expect(r.lotAllocations.filter((a) => a.status === 'reserved')).toEqual([]);
    }
    const lines = (await orderLines(h, orderId)).filter((l) => l.productId === productId);
    const reservedBase = sum(rows.filter((r) => r.status === 'reserved'));
    const waitingBase = sum(rows.filter((r) => r.status === 'backordered'));
    expect({ reserved: sum(lines.map((l) => ({ quantity: l.reservedQuantity }))), backordered: sum(lines.map((l) => ({ quantity: l.backorderedQuantity }))) })
      .toEqual({ reserved: Math.floor(reservedBase / perBox), backordered: Math.ceil(waitingBase / perBox) });
  }

  async function lotReservedMap(productId: string) {
    const rows = await h.prisma.inventoryLotBalance.findMany({ where: { lot: { productId } } });
    return Object.fromEntries(rows.map((r) => [`${r.lotId}:${r.locationId}`, { onHand: r.onHand, reserved: r.reserved }]));
  }

  it('moves 40 Box from A to B: the same lots move, A waits 40 owed with a demand, B waits less; the next receipt goes to A first', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 250, productId: tile.id, unitCost: 30 });
    await w.receiveGoods({ qty: 250, productId: tile.id, unitCost: 30 });
    const a = await order(w, [tileLine(w, tile, 50)], { promisedDate: new Date(Date.now() + 10 * 86400000) });
    const b = await order(w, [tileLine(w, tile, 60)], { promisedDate: new Date(Date.now() + 86400000) });
    expect(await held(a.id)).toBe(500);
    expect(await waiting(b.id)).toBe(600);
    const lotsBefore = await lotReservedMap(tile.id);
    const aLots = await h.prisma.lotReservation.findMany({ where: { salesOrderLineId: (await lineOf(a.id)).id, status: 'reserved' } });
    const before = await expectStockBooksAgree(h, tile.id);
    const bDemand = (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: b.id } }))!;
    expect(bDemand.quantity).toBe(600);
    // The move dialog lists the orders waiting for this item.
    const waitingFor = (await manager.gql(`query($id: ID!, $ex: ID) { orderLinesWaitingFor(productId: $id, excludeSalesOrderId: $ex) }`, { id: tile.id, ex: a.id })).orderLinesWaitingFor;
    expect(waitingFor).toEqual([expect.objectContaining({ salesOrderId: b.id, waitingQuantity: 60, unit: 'Box' })]);

    const result = (await manager.gql(MOVE, { input: { fromSalesOrderLineId: (await lineOf(a.id)).id, toSalesOrderLineId: (await lineOf(b.id)).id, quantity: 40, reason: 'Counter sale for a site starting today', idempotencyKey: `HT-MV-${stamp()}` } })).moveOrderStock;
    expect(result).toMatchObject({ fromOrderNumber: a.orderNumber, toOrderNumber: b.orderNumber, quantity: 40, unit: 'Box' });

    // On-hand and reserved do not change, per lot too; only who holds it changes.
    expect(await expectStockBooksAgree(h, tile.id)).toEqual(before);
    expect(await lotReservedMap(tile.id)).toEqual(lotsBefore);
    expect(await held(a.id)).toBe(100);
    expect(await held(b.id)).toBe(400);
    expect(await lineOf(a.id)).toMatchObject({ reservedQuantity: 10, backorderedQuantity: 40 });
    expect(await lineOf(b.id)).toMatchObject({ reservedQuantity: 40, backorderedQuantity: 20 });
    // The same lots: everything B holds sits in lots A held.
    const bLots = await h.prisma.lotReservation.findMany({ where: { salesOrderLineId: (await lineOf(b.id)).id, status: 'reserved' } });
    expect(sum(bLots)).toBe(400);
    const aLotKeys = new Set(aLots.map((r) => `${r.lotId}:${r.locationId}`));
    for (const row of bLots) expect(aLotKeys.has(`${row.lotId}:${row.locationId}`)).toBe(true);
    // A waits 40 Box owed, with its own purchase demand; a new reservation id for both rows.
    const owed = await h.prisma.reservation.findMany({ where: { salesOrderId: a.id, status: 'backordered' } });
    expect(owed).toHaveLength(1);
    expect(owed[0]).toMatchObject({ quantity: 400, owed: true });
    expect((owed[0].metadata as any).movedTo).toMatchObject({ orderNumber: b.orderNumber, quantity: 400 });
    expect(await h.prisma.purchaseDemand.findFirst({ where: { sourceReservationId: owed[0].id } })).toMatchObject({ quantity: 400, status: 'open', sourceOrderId: a.id });
    expect(aLots.map((r) => r.reservationId)).not.toContain(result.reservationId);
    // B's demand (not on a PO) shrinks by what it got.
    expect((await h.prisma.purchaseDemand.findUnique({ where: { id: bDemand.id } }))!.quantity).toBe(200);
    // Ledger shows the move out and in.
    const ledger = await h.prisma.inventoryLotLedgerEntry.findMany({ where: { productId: tile.id, type: { in: ['reserve_move_out', 'reserve_move_in'] } } });
    expect(sum(ledger.filter((r) => r.type === 'reserve_move_out'))).toBe(400);
    expect(sum(ledger.filter((r) => r.type === 'reserve_move_in'))).toBe(400);
    // History on both orders and a notice for A's salesperson that the promise is at risk.
    const outAudit = await h.prisma.auditEvent.findFirst({ where: { entityId: a.id, action: 'order.stock_moved_out' } });
    const inAudit = await h.prisma.auditEvent.findFirst({ where: { entityId: b.id, action: 'order.stock_moved_in' } });
    expect(outAudit!.summary).toContain('Counter sale');
    expect(outAudit!.metadata).toMatchObject({ salesOrderId: a.id, sku: tile.sku, quantity: 40, unit: 'Box' });
    expect(inAudit!.metadata).toMatchObject({ salesOrderId: b.id, sku: tile.sku, quantity: 40 });
    const note = await h.prisma.notification.findFirst({ where: { entityId: a.id, title: 'Held stock moved to another order', targetUserId: { not: null } } });
    expect(note!.message).toContain('is now at risk');
    await expectHoldsAgree(a.id, tile.id, 10);
    await expectHoldsAgree(b.id, tile.id, 10);

    // B has the earlier promise date, but A is owed: the next 40 Box go to A first.
    await w.receiveGoods({ qty: 400, productId: tile.id, unitCost: 30 });
    expect(await held(a.id)).toBe(500);
    expect(await waiting(a.id)).toBe(0);
    expect(await waiting(b.id)).toBe(200);
    await expectHoldsAgree(a.id, tile.id, 10);
    await expectHoldsAgree(b.id, tile.id, 10);
  });

  it('refuses to move picked stock, another item, for a sales user and without a reason; a retry moves once', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 500, productId: tile.id, unitCost: 30 });
    const a = await order(w, [tileLine(w, tile, 50)]);
    const b = await order(w, [tileLine(w, tile, 30)]);
    const other = await order(w, [w.line({ qty: 2 })]);
    const from = (await lineOf(a.id)).id;
    const to = (await lineOf(b.id)).id;
    const move = (s: Session, input: any) => s.gqlRaw(MOVE, { input: { fromSalesOrderLineId: from, toSalesOrderLineId: to, quantity: 10, reason: 'Urgent site', ...input } });

    // A pick list for 23 Box of A's 50: only 27 can move.
    await admin.gql(`mutation($input: CreatePickListInput!) { createPickList(input: $input) }`, {
      input: { salesOrderId: a.id, locationId: w.location.id, lines: JSON.stringify((await h.prisma.lotReservation.findMany({ where: { salesOrderLineId: from, status: 'reserved' } })).map((r) => ({ salesOrderLineId: from, lotId: r.lotId, locationId: r.locationId, quantity: 230 }))) },
    });
    const picked = await move(manager, { quantity: 30 });
    expect(picked.errors?.[0]?.message).toMatch(/^27 Box can move\. 23 Box are being loaded \(PK\/.+\)\. Cancel that slip on the Dispatch page first\.$/);
    expect((await move(manager, { toSalesOrderLineId: (await lineOf(other.id)).id })).errors?.[0]?.message).toContain('same item');
    expect((await move(sales, {})).errors?.[0]?.message).toContain('restricted');
    expect((await move(manager, { reason: '   ' })).errors?.[0]?.message).toContain('Enter why');
    await expectHoldsAgree(a.id, tile.id, 10);

    const key = `HT-MV-${stamp()}`;
    const first = await move(owner, { idempotencyKey: key });
    expect(first.errors).toBeUndefined();
    const second = await move(owner, { idempotencyKey: key });
    expect(second.errors).toBeUndefined();
    expect(second.data.moveOrderStock.repeated).toBe(true);
    expect(await held(a.id)).toBe(400);
    expect(await held(b.id)).toBe(100);
    expect(await h.prisma.auditEvent.count({ where: { entityId: b.id, action: 'order.stock_moved_in' } })).toBe(1);
    await expectHoldsAgree(a.id, tile.id, 10);
    await expectHoldsAgree(b.id, tile.id, 10);
  });

  it('release: the stock goes to another waiting order, not back to the same line; the line waits again', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 300, productId: tile.id, unitCost: 30 });
    const a = await order(w, [tileLine(w, tile, 40)]); // holds 30, waits 10
    const b = await order(w, [tileLine(w, tile, 15)]); // waits 15
    expect(await held(a.id)).toBe(300);
    expect(await waiting(a.id)).toBe(100);
    const result = (await owner.gql(RELEASE, { input: { salesOrderLineId: (await lineOf(a.id)).id, quantity: 20, reason: 'Customer site not ready for a month', idempotencyKey: `HT-RL-${stamp()}` } })).releaseOrderStock;
    expect(result.filled).toEqual([expect.objectContaining({ orderNumber: b.orderNumber, quantity: 15 })]);
    expect(result.leftFreeText).toBe('5 Box');
    expect(await held(a.id)).toBe(100);
    expect(await waiting(a.id)).toBe(300);
    expect(await held(b.id)).toBe(150);
    const rows = await h.prisma.reservation.findMany({ where: { salesOrderId: a.id, status: 'backordered' } });
    expect(rows.every((r) => !r.owed)).toBe(true);
    expect((await expectStockBooksAgree(h, tile.id))).toMatchObject({ onHand: 300, reserved: 250, available: 50 });
    expect(await h.prisma.auditEvent.findFirst({ where: { entityId: a.id, action: 'order.stock_released' } })).toBeTruthy();
    await expectHoldsAgree(a.id, tile.id, 10);
    await expectHoldsAgree(b.id, tile.id, 10);
    expect((await owner.gqlRaw(RELEASE, { input: { salesOrderLineId: (await lineOf(a.id)).id, quantity: 20, reason: 'again' } })).errors?.[0]?.message).toContain('Only 10 Box');
  });

  it('reduce 200 → 120 with 63 held and 137 waiting removes waiting first; 0 cancels the line; money and JSON lines follow', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 630, productId: tile.id, unitCost: 30 });
    const tap = await w.createProduct({ rate: 1000 });
    await w.receiveGoods({ qty: 5, productId: tap.id });
    const so = await order(w, [tileLine(w, tile, 200), w.line({ qty: 2, productId: tap.id, sku: tap.sku, name: tap.name })]);
    const tileLineRow = (await orderLines(h, so.id)).find((l) => l.productId === tile.id)!;
    const before = (await w.order(so.id))!;
    const tapTotal = Number((await orderLines(h, so.id)).find((l) => l.productId === tap.id)!.grossLineTotal);
    expect(tileLineRow).toMatchObject({ orderedQuantity: 200, reservedQuantity: 63, backorderedQuantity: 137 });
    const demand = (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: so.id, productId: tile.id } }))!;
    expect(demand.quantity).toBe(1370);

    const r1 = (await manager.gql(REDUCE, { input: { salesOrderLineId: tileLineRow.id, newQuantity: 120, reason: 'Customer measured again', idempotencyKey: `HT-RD-${stamp()}` } })).reduceOrderLine;
    expect(r1).toMatchObject({ fromQuantity: 200, toQuantity: 120, removedWaitingText: '80 Box', releasedHeldText: '' });
    expect(await lineOf(so.id).then(() => orderLines(h, so.id)).then((ls) => ls.find((l) => l.id === tileLineRow.id))).toMatchObject({ orderedQuantity: 120, reservedQuantity: 63, backorderedQuantity: 57 });
    expect(await held(so.id)).toBe(630 + 2);
    expect((await h.prisma.purchaseDemand.findUnique({ where: { id: demand.id } }))!.quantity).toBe(570);
    const oldTileTotal = Number(tileLineRow.grossLineTotal);
    const after1 = (await w.order(so.id))!;
    const jsonTile = (after1.lines as any[]).find((l) => l.productId === tile.id);
    expect(jsonTile.qty).toBe(120);
    expect(Number(jsonTile.grossLineTotal)).toBeCloseTo(oldTileTotal * 0.6, 1);
    const rowTile = (await orderLines(h, so.id)).find((l) => l.id === tileLineRow.id)!;
    expect(Number(rowTile.grossLineTotal)).toBe(Number(jsonTile.grossLineTotal));
    expect(Number(after1.totalAmount)).toBe(Number((Number(jsonTile.grossLineTotal) + tapTotal).toFixed(2)));
    expect(Number(after1.totalAmount)).toBeLessThan(Number(before.totalAmount));
    expect(await h.prisma.auditEvent.findFirst({ where: { entityId: so.id, action: 'order.line_reduced' } })).toBeTruthy();
    await expectHoldsAgree(so.id, tile.id, 10);

    const r2 = (await manager.gql(REDUCE, { input: { salesOrderLineId: tileLineRow.id, newQuantity: 0, reason: 'Customer chose another tile' } })).reduceOrderLine;
    expect(r2).toMatchObject({ cancelled: true, removedWaitingText: '57 Box', releasedHeldText: '63 Box', lastOpenLine: false });
    expect((await orderLines(h, so.id)).find((l) => l.id === tileLineRow.id)).toMatchObject({ orderedQuantity: 0, reservedQuantity: 0, backorderedQuantity: 0, status: 'cancelled' });
    expect((await h.prisma.purchaseDemand.findUnique({ where: { id: demand.id } }))!.status).toBe('cancelled');
    const after2 = (await w.order(so.id))!;
    expect((after2.lines as any[]).some((l) => l.productId === tile.id)).toBe(false);
    expect(Number(after2.totalAmount)).toBe(tapTotal);
    expect(after2.status).not.toBe('cancelled');
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 630, reserved: 0, available: 630 });
    await expectHoldsAgree(so.id, tile.id, 10);
    // The last open line: the order stays, and the user is told to use Cancel order.
    const r3 = (await manager.gql(REDUCE, { input: { salesOrderLineId: (await orderLines(h, so.id)).find((l) => l.productId === tap.id)!.id, newQuantity: 0, reason: 'Nothing left' } })).reduceOrderLine;
    expect(r3.lastOpenLine).toBe(true);
    expect(r3.message).toContain('Use Cancel order');
    expect((await w.order(so.id))!.status).not.toBe('cancelled');
    await expectStockBooksAgree(h, tap.id);
  });

  it('increase on a box-only tile holds whole boxes, waits for the rest, and the piece count stays right', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 45, productId: tile.id, unitCost: 30 });
    const so = await order(w, [tileLine(w, tile, 2)]);
    const line = await lineOf(so.id);
    const result = (await manager.gql(`mutation($input: IncreaseOrderLineInput!) { increaseOrderLine(input: $input) }`, { input: { salesOrderLineId: line.id, newQuantity: 6, reason: 'Balcony added' } })).increaseOrderLine;
    expect(result).toMatchObject({ fromQuantity: 2, toQuantity: 6, heldText: '2 Box', toOrderText: '2 Box' });
    expect(await lineOf(so.id)).toMatchObject({ orderedQuantity: 6, reservedQuantity: 4, backorderedQuantity: 2 });
    expect(await held(so.id)).toBe(40);
    expect(await waiting(so.id)).toBe(20);
    expect((await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: so.id } }))!.quantity).toBe(20);
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 45, reserved: 40, available: 5 });
    await expectHoldsAgree(so.id, tile.id, 10);
  });

  it('reduce on a quote order: a quote sync afterwards does not undo it, and the quote offers the quantity again', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 300, productId: tile.id, unitCost: 30 });
    const quote = await w.createQuote([tileLine(w, tile, 50) as any]);
    const so = await w.convertQuote(quote.id);
    expect((await w.quoteFulfillment(quote.id)).lines[0].remaining).toBe(0);
    const line = await lineOf(so.id);
    expect(line).toMatchObject({ orderedQuantity: 50, reservedQuantity: 30, backorderedQuantity: 20 });
    await manager.gql(REDUCE, { input: { salesOrderLineId: line.id, newQuantity: 25, reason: 'Smaller room' } });
    const reduced = await lineOf(so.id);
    expect(reduced).toMatchObject({ orderedQuantity: 25, reservedQuantity: 25, backorderedQuantity: 0 });
    expect((await w.quoteFulfillment(quote.id)).lines[0]).toMatchObject({ ordered: 25, remaining: 25 });
    await h.prisma.$transaction((tx) => syncSalesOrderLinesForQuoteTx(tx, quote.id));
    const synced = await lineOf(so.id);
    expect(synced).toMatchObject({ orderedQuantity: 25, reservedQuantity: 25, backorderedQuantity: 0 });
    expect(Number(synced.grossLineTotal)).toBe(Number(reduced.grossLineTotal));
    const json = ((await w.order(so.id))!.lines as any[])[0];
    expect(Number(json.grossLineTotal)).toBe(Number(synced.grossLineTotal));
    expect(Number((await w.order(so.id))!.totalAmount)).toBe(Number(synced.grossLineTotal));
    // 50 Box freed (30 held - 25 kept = 5 Box released, the waiting 20 Box dropped).
    expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 300, reserved: 250 });
    await expectHoldsAgree(so.id, tile.id, 10);
  });

  it('reduce is refused below what is sent and after an invoice; a demand on a PO is left with a message', async () => {
    const w = await h.world(admin, { stock: 3 });
    const so = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    const { challan } = await w.ship(so.id);
    const line = await lineOf(so.id);
    expect((await manager.gqlRaw(REDUCE, { input: { salesOrderLineId: line.id, newQuantity: 2, reason: 'Less' } })).errors?.[0]?.message).toContain('already left the warehouse');
    await w.invoice(so.id, challan.id);
    expect((await manager.gqlRaw(REDUCE, { input: { salesOrderLineId: line.id, newQuantity: 4, reason: 'Less' } })).errors?.[0]?.message).toContain('Raise a credit note');
    // Bill-to change from the order page is refused after an invoice (workstream C's API).
    const billTo = await manager.gqlRaw(`mutation($id: ID!, $billTo: String) { setSalesOrderBillTo(salesOrderId: $id, billTo: $billTo) }`, { id: so.id, billTo: JSON.stringify({ name: 'Other Name Pvt Ltd' }) });
    expect(billTo.errors?.[0]?.message).toContain('Already invoiced');

    const w2 = await h.world(admin, { stock: 0 });
    const so2 = await w2.directOrder({ qty: 10, paymentMode: 'credit' });
    const need = (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: so2.id } }))!;
    await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', demandIds: [need.id] } });
    const onPo = (await manager.gql(REDUCE, { input: { salesOrderLineId: (await lineOf(so2.id)).id, newQuantity: 6, reason: 'Customer needs fewer' } })).reduceOrderLine;
    expect(onPo.message).toContain('will arrive as free stock');
    expect(onPo.onPurchaseOrder).toHaveLength(1);
    const after = (await h.prisma.purchaseDemand.findUnique({ where: { id: need.id } }))!;
    expect(after.quantity).toBe(10);
    expect(after.notes).toContain('free stock');
    expect(await waiting(so2.id)).toBe(6);
    await expectHoldsAgree(so2.id, w2.product.id);
  });

  it('deliver complete only: a part challan is refused, an owner override with a reason works, a full challan works', async () => {
    const w = await h.world(admin, { stock: 6 });
    const so = await order(w, [w.line({ qty: 10 })], { deliverComplete: true });
    expect((await w.order(so.id))!.deliverComplete).toBe(true);
    const pick = await w.pick(so.id);
    const job = (await h.prisma.dispatchJob.findUnique({ where: { salesOrderId: so.id } }))!;
    const challan = (s: Session, extra: any = {}) => s.gqlRaw(`mutation($input: CreateChallanInput!) { createChallan(input: $input) { id status batchWarnings } }`, {
      input: { jobId: job.id, salesOrderId: so.id, pickListId: pick.id, driverName: 'Harness driver', driverPhone: '9000000001', vehicleNo: 'GJ-00-HT', packages: 1, ...extra },
    });
    const refused = await challan(admin);
    expect(refused.errors?.[0]?.message).toBe(`${so.orderNumber} is set to deliver complete only. Not ready: ${w.product.sku} 4 pc. An owner can override.`);
    expect((await challan(await h.as('dispatch_ops'), { overrideDeliverComplete: { reason: 'Site asked' } })).errors?.[0]?.message).toContain('Only an owner');
    const ok = await challan(owner, { overrideDeliverComplete: { reason: 'Site needs the first lot today' } });
    expect(ok.errors).toBeUndefined();
    expect(await h.prisma.auditEvent.findFirst({ where: { entityId: so.id, action: 'order.deliver_complete_override' } })).toBeTruthy();
    await expectStockBooksAgree(h, w.product.id);

    const w2 = await h.world(admin, { stock: 5 });
    const full = await order(w2, [w2.line({ qty: 5 })]);
    const set = (await manager.gql(DELIVER_COMPLETE, { id: full.id, value: true, reason: 'One truck to the site' })).setOrderDeliverComplete;
    expect(set).toMatchObject({ deliverComplete: true, changed: true });
    expect(await h.prisma.auditEvent.findFirst({ where: { entityId: full.id, action: 'order.deliver_complete_changed' } })).toBeTruthy();
    expect((await sales.gqlRaw(DELIVER_COMPLETE, { id: full.id, value: false, reason: 'x' })).errors?.[0]?.message).toContain('restricted');
    const pick2 = await w2.pick(full.id);
    const sent = await w2.challan(full.id, pick2.id);
    expect(sent.status).toBe('pending');
  });

  it('warns when one order line carries two batches, on the pick, the challan and the order', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 200, productId: tile.id, unitCost: 30 });
    await w.receiveGoods({ qty: 200, productId: tile.id, unitCost: 30 });
    const lots = await h.prisma.inventoryLot.findMany({ where: { productId: tile.id }, orderBy: { receivedAt: 'asc' } });
    await h.prisma.inventoryLot.update({ where: { id: lots[0].id }, data: { shade: 'A', shadeNotMarked: false } });
    await h.prisma.inventoryLot.update({ where: { id: lots[1].id }, data: { shade: 'B', shadeNotMarked: false } });
    const so = await order(w, [tileLine(w, tile, 30)]);
    const warnings = (await admin.gql(`query($id: ID!) { orderBatchWarnings(salesOrderId: $id) }`, { id: so.id })).orderBatchWarnings;
    expect(warnings).toHaveLength(1);
    expect(warnings[0].text).toBe(`2 batches: ${lots[0].lotNumber} (shade A), ${lots[1].lotNumber} (shade B). Check shades match before sending.`);
    const pick = (await admin.gql(`mutation($input: CreatePickListInput!) { createPickList(input: $input) }`, { input: { salesOrderId: so.id, locationId: w.location.id } })).createPickList;
    expect(pick.batchWarnings).toHaveLength(1);
    const t = (action: string, input: any = {}) => admin.gql(`mutation($id: ID!, $action: String!, $input: PickListTransitionInput) { transitionPickList(id: $id, action: $action, input: $input) }`, { id: pick.id, action, input });
    await t('start');
    await t('pick', { lines: JSON.stringify(pick.lines.map((l: any) => ({ pickLineId: l.id, pickedQuantity: Number(l.requestedQuantity) }))) });
    await t('pack', { lines: JSON.stringify(pick.lines.map((l: any) => ({ pickLineId: l.id, packedQuantity: Number(l.requestedQuantity) }))) });
    await t('complete');
    const job = (await h.prisma.dispatchJob.findUnique({ where: { salesOrderId: so.id } }))!;
    const challan = (await admin.gql(`mutation($input: CreateChallanInput!) { createChallan(input: $input) { id batchWarnings } }`, {
      input: { jobId: job.id, salesOrderId: so.id, pickListId: pick.id, driverName: 'Harness driver', driverPhone: '9000000001', vehicleNo: 'GJ-00-HT', packages: 1, mixedShadeReason: 'Customer saw both and agreed' },
    })).createChallan;
    expect(challan.batchWarnings).toHaveLength(1);
    expect(challan.batchWarnings[0].lotCount).toBe(2);
    await expectStockBooksAgree(h, tile.id);
  });

  it('takeFrom on a direct order: created holding the moved stock, atomically; a failing take creates no order', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 200, productId: tile.id, unitCost: 30 });
    const a = await order(w, [tileLine(w, tile, 20)]);
    const fromLine = (await lineOf(a.id)).id;
    const holders = (await admin.gql(`query($id: ID!) { orderStockHolders(productId: $id) }`, { id: tile.id })).orderStockHolders;
    expect(holders).toEqual([expect.objectContaining({ salesOrderId: a.id, salesOrderLineId: fromLine, quantity: 20, unit: 'Box' })]);
    const positions = (await admin.gql(`query($ids: [ID!]!) { orderStockPositions(productIds: $ids) }`, { ids: [tile.id] })).orderStockPositions;
    expect(positions[0]).toMatchObject({ freeQuantity: 0, holders: [expect.objectContaining({ orderNumber: a.orderNumber })] });

    const key = `HT-OC-${stamp()}`;
    const failed = await directOrder(w, [tileLine(w, tile, 20)], { key, takeFrom: [{ fromSalesOrderLineId: fromLine, productId: tile.id, quantity: 30 }], takeFromReason: 'Urgent counter sale' });
    expect(failed.errors?.[0]?.message).toContain('Only 20 Box');
    expect(await h.prisma.salesOrder.findUnique({ where: { idempotencyKey: key } })).toBeNull();
    const noReason = await directOrder(w, [tileLine(w, tile, 20)], { takeFrom: [{ fromSalesOrderLineId: fromLine, productId: tile.id, quantity: 20 }] });
    expect(noReason.errors?.[0]?.message).toContain('Enter why');
    const office = await h.as('office_staff');
    const noRight = await directOrder(w, [tileLine(w, tile, 20)], { as: office, takeFrom: [{ fromSalesOrderLineId: fromLine, productId: tile.id, quantity: 20 }], takeFromReason: 'x' });
    expect(noRight.errors?.[0]?.message).toContain('restricted');
    await expectHoldsAgree(a.id, tile.id, 10);

    const c = await order(w, [tileLine(w, tile, 20)], { takeFrom: [{ fromSalesOrderLineId: fromLine, productId: tile.id, quantity: 20 }], takeFromReason: 'Urgent counter sale' });
    expect(await held(c.id)).toBe(200);
    expect(await waiting(c.id)).toBe(0);
    expect(await lineOf(c.id)).toMatchObject({ reservedQuantity: 20, backorderedQuantity: 0 });
    expect(await held(a.id)).toBe(0);
    expect(await h.prisma.reservation.findFirst({ where: { salesOrderId: a.id, status: 'backordered' } })).toMatchObject({ quantity: 200, owed: true });
    // The new order has no purchase demand for what it took; the first order does.
    expect(await h.prisma.purchaseDemand.count({ where: { sourceOrderId: c.id, status: { not: 'cancelled' } } })).toBe(0);
    expect(await h.prisma.purchaseDemand.count({ where: { sourceOrderId: a.id, status: 'open' } })).toBe(1);
    expect(await h.prisma.auditEvent.findFirst({ where: { entityId: c.id, action: 'order.stock_moved_in' } })).toBeTruthy();
    await expectHoldsAgree(a.id, tile.id, 10);
    await expectHoldsAgree(c.id, tile.id, 10);
  });

  it('takeFrom on a quote order: the order made from the quote holds the moved stock and the deliver-complete flag', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await boxOnlyTile(w);
    await w.receiveGoods({ qty: 100, productId: tile.id, unitCost: 30 });
    const a = await order(w, [tileLine(w, tile, 10)]);
    const quote = await w.createQuote([tileLine(w, tile, 15) as any]);
    const f = await w.quoteFulfillment(quote.id);
    const so = (await owner.gql(`mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`, {
      input: {
        quoteId: quote.id, paymentMode: 'credit', idempotencyKey: `HT-SO-${stamp()}`, deliverComplete: true,
        lines: JSON.stringify([{ quoteLineId: f.lines[0].id, quantity: 15 }]),
        takeFrom: JSON.stringify([{ fromSalesOrderLineId: (await lineOf(a.id)).id, productId: tile.id, quantity: 6 }]), takeFromReason: 'Project start moved up',
      },
    })).createSalesOrderFromQuote;
    expect((await w.order(so.id))!.deliverComplete).toBe(true);
    expect(await held(so.id)).toBe(60);
    expect(await waiting(so.id)).toBe(90);
    expect(await lineOf(so.id)).toMatchObject({ orderedQuantity: 15, reservedQuantity: 6, backorderedQuantity: 9 });
    expect(await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: so.id, status: 'open' } })).toMatchObject({ quantity: 90 });
    expect(await held(a.id)).toBe(40);
    expect(await waiting(a.id)).toBe(60);
    // Order-time history names the real user.
    expect(await h.prisma.auditEvent.findFirst({ where: { entityId: a.id, action: 'order.stock_reserved' } })).toMatchObject({ actorUserId: admin.userId });
    await expectHoldsAgree(a.id, tile.id, 10);
    await expectHoldsAgree(so.id, tile.id, 10);
  });
});
