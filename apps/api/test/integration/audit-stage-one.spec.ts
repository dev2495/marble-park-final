import { Harness, Session, World, stamp } from '../harness';
import { tileLine } from '../stock-helpers';

const SAVE_TILE = `mutation($input: TileVariantInput!) { saveTileVariant(input: $input) { id sku unit purchaseUom salesUom piecesPerPack } }`;
const ORDER = `mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`;

/** Findings of the December 2026 audit, stage 1: each of these failed before the fix. */
describe('audit stage one', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  describe('a tile counted by the box or by the piece', () => {
    const makeTile = async (uom: string) => {
      const mark = stamp(); const updatedAt = new Date();
      const design = await h.prisma.tileDesign.create({ data: { id: `D${mark}`, designCode: `D${mark}`, name: `Design ${mark}`, brand: 'Harness', updatedAt } });
      const size = await h.prisma.tileSize.create({ data: { id: `Z${mark}`, name: `600x600 ${mark}`, code: `Z${mark}`, uom, pcsPerBox: 10, updatedAt } });
      await h.prisma.productFinish.upsert({ where: { name: 'Glossy' }, update: { status: 'active' }, create: { id: `F${mark}`, name: 'Glossy', updatedAt } });
      const input = { tileDesignId: design.id, tileSizeId: size.id, finish: 'Glossy', piecesPerPack: 10, defaultMrpInclusive: 590, defaultNrpInclusive: 500, floorPriceInclusive: 400, priceRateBasis: 'PIECE', priceUom: 'PC', mrpSource: 'MANUAL' };
      const tile = (await admin.gql(SAVE_TILE, { input: { ...input, purchaseUom: uom, salesUom: uom } })).saveTileVariant;
      return { tile, edit: (change: any) => admin.gqlRaw(SAVE_TILE, { input: { ...input, id: tile.id, purchaseUom: uom, salesUom: uom, ...change } }) };
    };
    const order = (w: World, tile: any, qty: number, unit: string) => admin.gqlRaw(ORDER, { input: {
      customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'credit', paymentTerms: 'Net 30', idempotencyKey: `HT-AU-${stamp()}`,
      lines: JSON.stringify([{ ...tileLine(w, { ...tile, name: 'Tile' }, qty), unit, inventoryUom: unit }]),
    } });

    it.each([['BOX', 'PC', 2], ['PC', 'BOX', 20]])('changes from %s to %s in every place, and an order then holds the right pieces', async (from, to, held) => {
      const w = await h.world(admin, { stock: 0 });
      const { tile, edit } = await makeTile(from);
      const changed = await edit({ purchaseUom: to, salesUom: to });
      expect(changed.errors).toBeUndefined();
      expect(changed.data.saveTileVariant).toMatchObject({ unit: to, purchaseUom: to });
      await w.receiveGoods({ qty: 100, productId: tile.id });
      expect((await order(w, tile, 2, to)).errors).toBeUndefined();
      expect((await w.balance(tile.id)).reserved).toBe(held);
    });

    it('stays as it is once the tile has stock or orders; other edits still save', async () => {
      const w = await h.world(admin, { stock: 0 });
      const { tile, edit } = await makeTile('BOX');
      await w.receiveGoods({ qty: 100, productId: tile.id });
      expect((await edit({ purchaseUom: 'PC', salesUom: 'PC' })).errors?.[0].message).toMatch(/already has stock/);
      expect((await order(w, tile, 2, 'BOX')).errors).toBeUndefined();
      expect((await edit({ purchaseUom: 'PC', salesUom: 'PC' })).errors?.[0].message).toMatch(/already has orders/);
      expect((await edit({ piecesPerPack: 8 })).errors?.[0].message).toMatch(/open order line/);
      expect((await edit({ hsnCode: '6907' })).errors).toBeUndefined();
    });

    it('orders a quoted tile whose stock is kept in boxes too, counting boxes', async () => {
      const w = await h.world(admin, { stock: 0 });
      const { tile } = await makeTile('BOX');
      await h.prisma.product.update({ where: { id: tile.id }, data: { baseUom: 'BOX' } }); // as an Excel import with a Base UOM of BOX left it
      const quote = await w.createQuote([{ ...tileLine(w, { ...tile, name: 'Tile' }, 2), unit: 'BOX', inventoryUom: 'BOX' } as any]);
      const sales = await w.convertQuote(quote.id);
      expect(await h.prisma.salesOrderLine.findMany({ where: { salesOrderId: sales.id }, select: { unit: true, orderedQuantity: true } })).toEqual([{ unit: 'BOX', orderedQuantity: 2 }]);
      expect((await w.reservations(sales.id)).reduce((sum, row) => sum + Number(row.quantity), 0)).toBe(2);
      expect((await order(w, tile, 2, 'BOX')).errors).toBeUndefined();
      await h.prisma.product.update({ where: { id: tile.id }, data: { purchaseUom: 'PC' } });
      expect((await order(w, tile, 2, 'PC')).errors?.[0].message).toMatch(/counted by the box in Product Master/);
    });

    it('refuses an order line counted another way than the stock', async () => {
      const w = await h.world(admin, { stock: 0 });
      const { tile } = await makeTile('BOX');
      await w.receiveGoods({ qty: 100, productId: tile.id });
      await h.prisma.product.update({ where: { id: tile.id }, data: { purchaseUom: 'PC' } }); // as an old edit left it
      expect((await order(w, tile, 2, 'PC')).errors?.[0].message).toMatch(/counted by the box in Product Master/);
      expect((await w.balance(tile.id)).reserved).toBe(0);
    });
  });

  it('checks every item for stock control, not the latest ones only', async () => {
    const w = await h.world(admin);
    await h.prisma.$executeRawUnsafe(`UPDATE "InventoryBalance" SET "onHand" = 999, "updatedAt" = '2020-01-01' WHERE "productId" = '${w.product.id}'`);
    try {
      for (let index = 0; index < 3; index += 1) await w.createProduct();
      const { summary, rows } = (await admin.gql(`query { stockReconciliation(take: 2) }`)).stockReconciliation;
      expect(summary.productsChecked).toBe(await h.prisma.inventoryBalance.count());
      expect(summary.critical).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(2);
      const all = (await admin.gql(`query { stockReconciliation }`)).stockReconciliation;
      expect(all.rows.map((row: any) => row.productId)).toContain(w.product.id);
    } finally {
      await h.prisma.inventoryBalance.update({ where: { productId: w.product.id }, data: { onHand: 10 } });
    }
  });

  it('keeps a colleague\'s customer selection closed to other sales staff', async () => {
    const w = await h.world(admin); const sales = await h.as('sales'); const manager = await h.as('sales_manager'); const office = await h.as('office_staff');
    const quote = await w.createQuote([w.line({ qty: 1 })]);
    await h.prisma.lead.update({ where: { id: quote.leadId! }, data: { ownerId: manager.userId } });
    const id = (await manager.gql(`mutation($input: CreateIntentInputDto!) { createIntent(input: $input) }`, { input: { leadId: quote.leadId, submit: true, rows: [{ productId: w.product.id, sku: w.product.sku, name: w.product.name, qty: 1 }] } })).createIntent.id;
    const open = `query($id: ID!) { intent(id: $id) }`; const ask = `mutation($id: ID!) { requestIntentChanges(id: $id) }`;
    expect((await sales.gqlRaw(open, { id })).errors?.[0].message).toMatch(/belongs to a colleague/);
    expect((await office.gqlRaw(open, { id })).errors).toBeUndefined();
    await manager.gql(`mutation($id: ID!) { pickUpIntent(id: $id) }`, { id });
    expect((await sales.gqlRaw(ask, { id })).errors?.[0].message).toMatch(/belongs to a colleague/);
    expect((await office.gqlRaw(`mutation($id: ID!) { releaseIntent(id: $id, force: true) }`, { id })).errors?.[0].message).toMatch(/Only the locker or a manager/);
    // Once the lead is theirs, the selection is too; the message names the person.
    await h.prisma.lead.update({ where: { id: quote.leadId! }, data: { ownerId: sales.userId } });
    expect((await sales.gqlRaw(open, { id })).errors).toBeUndefined();
    expect((await sales.gqlRaw(ask, { id })).errors).toBeUndefined();
    const note = await h.prisma.notification.findFirst({ where: { type: 'intent_edit_requested', entityId: id } });
    expect(note?.message).not.toContain(sales.userId);
  });

  it('bills and takes back one line in three parts, to the paisa', async () => {
    await h.creditMoney(true);
    const w = await h.world(admin, { stock: 1, rate: 100.03 });
    const order = await w.directOrder({ paymentMode: 'cash', lines: [{ ...w.line({ qty: 3 }), listPrice: 100.03, specialRate: 100.03 }] });
    const slips: string[] = [];
    for (let part = 0; part < 3; part += 1) {
      if (part) await w.receiveGoods({ qty: 1 });
      const pick = await w.pick(order.id); const slip = await w.challan(order.id, pick.id);
      await w.dispatch(slip.id); await w.deliver(slip.id); await w.invoice(order.id, slip.id); slips.push(slip.id);
    }
    const total = async (rows: Promise<any[]>, field: string) => Math.round((await rows).reduce((sum, row) => sum + Number(row[field]) * 100, 0)) / 100;
    const [line] = await h.prisma.salesOrderLine.findMany({ where: { salesOrderId: order.id } });
    expect(await total(h.prisma.salesInvoice.findMany({ where: { salesOrderId: order.id } }), 'totalAmount')).toBe(Number(line.grossLineTotal));
    expect(await total(h.prisma.salesInvoice.findMany({ where: { salesOrderId: order.id } }), 'taxAmount')).toBe(Number(line.taxAmount));
    for (const challanId of slips) await w.returnGoods({ challanId, salesOrderId: order.id, qty: 1 });
    expect(await total(h.prisma.returnLine.findMany({ where: { salesOrderLineId: line.id } }), 'grossLineTotal')).toBe(Number(line.grossLineTotal));
  });

  it('shares freight again once a late supplier rate is known', async () => {
    const w = await h.world(admin, { stock: 0 }); const other = await w.createProduct();
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', lines: JSON.stringify([
      { productId: w.product.id, orderedQuantity: 1, enteredUnitCost: 900, rateUom: 'PC' }, { productId: other.id, orderedQuantity: 1 }]) } })).createPurchaseOrder;
    const lines = await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    await admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input: { purchaseOrderId: po.id, locationId: w.location.id, idempotencyKey: `HT-FR-${stamp()}`, freight: { terms: 'we_pay', amount: 100, transporterName: 'Harness roads' }, lines: JSON.stringify(lines.map((line) => ({ purchaseOrderLineId: line.id, receivedQuantity: 1 }))) } });
    const shares = async () => Object.fromEntries((await h.prisma.inventoryLot.findMany({ where: { productId: { in: [w.product.id, other.id] } } })).map((lot) => [lot.productId, Number(lot.freightUnitCost)]));
    expect(await shares()).toEqual({ [w.product.id]: 50, [other.id]: 50 });
    const late = lines.find((line) => line.productId === other.id)!;
    await admin.gql(`mutation($input: CompletePurchaseOrderCostsInput!) { completePurchaseOrderCosts(input: $input) }`, { input: { purchaseOrderId: po.id, reason: 'Rate came with the bill', lines: JSON.stringify([{ purchaseOrderLineId: late.id, enteredUnitCost: 100, rateUom: 'PC' }]) } });
    expect(await shares()).toEqual({ [w.product.id]: 90, [other.id]: 10 });
  });
});
