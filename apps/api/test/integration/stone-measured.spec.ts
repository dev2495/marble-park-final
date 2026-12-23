/** Slabs never measure exactly what was ordered: a purchase line of stone can be closed as measured, above or below. */
import { Harness, Session, World, stamp } from '../harness';
import { createBoxedTile, expectDemandsAgree, expectStockBooksAgree, orderLines } from '../stock-helpers';

let h: Harness; let owner: Session; let stock: Session; let w: World;
beforeAll(async () => { h = await Harness.boot(); owner = await h.as('owner'); stock = await h.as('inventory_manager'); w = await h.world(owner, { stock: 7 }); });
afterAll(async () => { await h.close(); });

type Item = { id: string; sku: string; name: string };
const stone = async () => (await owner.gql(`mutation($input: StoneItemInput!) { saveStoneItem(input: $input) }`, { input: { name: `Measured granite ${stamp()}`, stoneType: 'granite', mrp: 290, rate: 260 } })).saveStoneItem as Item;
const buy = async (input: Record<string, any>) => { const po = (await owner.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness quarry', taxRate: 18, ...input } })).createPurchaseOrder; return { po, line: await h.prisma.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } }) }; };
const receive = (po: any, rows: any[], who = stock) => who.gqlRaw(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input: { purchaseOrderId: po.id, locationId: w.location.id, idempotencyKey: stamp(), lines: JSON.stringify(rows) } });
const said = (r: any) => String(r.errors?.[0]?.message || '');
const lineNow = (id: string) => h.prisma.purchaseOrderLine.findUniqueOrThrow({ where: { id } });
const poNow = (id: string) => h.prisma.purchaseOrder.findUniqueOrThrow({ where: { id } });
const orderOf = (p: Item, qty: number) => w.directOrder({ lines: [{ ...w.line({ qty, productId: p.id, sku: p.sku, name: p.name, rate: 260 }), mrp: 290, category: 'Granite', unit: 'SQFT', mrpRateBasis: 'AREA' }] as any });

it('more than ordered: asked first, then all of it is in stock and the purchase order says and costs what was measured', async () => {
  const p = await stone(); const { po, line } = await buy({ lines: JSON.stringify([{ productId: p.id, sqft: 300, enteredUnitCost: 120, rateUom: 'SQFT' }]) });
  expect(said(await receive(po, [{ purchaseOrderLineId: line.id, sqft: 312.4 }]))).toMatch(/312\.40 sq ft entered, 12\.40 sq ft more than the 300\.00 sq ft still to come on PO.*as measured/);
  expect(await h.prisma.goodsReceiptNote.count({ where: { purchaseOrderId: po.id } })).toBe(0);
  expect(said(await receive(po, [{ purchaseOrderLineId: line.id, sqft: 312.4, measured: true }]))).toBe('');
  expect(await lineNow(line.id)).toMatchObject({ orderedQuantity: 31240, receivedQuantity: 31240, status: 'received', metadata: { measured: { orderedFirst: 300, now: 312.4 } } });
  // 312.40 x 120 = 37,488 + 18% = 44,235.84
  const now = await poNow(po.id); expect([now.status, Number(now.taxableValue), Number(now.grandTotal)]).toEqual(['received', 37488, 44235.84]);
  expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 31240, available: 31240 });
  const noted = await h.prisma.auditEvent.findFirstOrThrow({ where: { entityId: po.id, action: 'purchase_order.measured' } });
  expect(noted.summary).toMatch(/measured 12\.40 sq ft more than ordered/);
  expect(noted.metadata).toMatchObject({ before: { ordered: 300 }, after: { ordered: 312.4 }, unit: 'SQFT' });
});

it('less than ordered: the rest may still come, or it is closed as measured with nothing left open', async () => {
  const p = await stone(); const { po, line } = await buy({ lines: JSON.stringify([{ productId: p.id, sqft: 300, enteredUnitCost: 120, rateUom: 'SQFT' }]) });
  expect(said(await receive(po, [{ purchaseOrderLineId: line.id, sqft: 100.5 }]))).toBe('');
  expect(await lineNow(line.id)).toMatchObject({ orderedQuantity: 30000, receivedQuantity: 10050, status: 'partial_received' });
  // Two blocks on one vehicle; either row may say that this is all.
  expect(said(await receive(po, [{ purchaseOrderLineId: line.id, sqft: 90.25, supplierBatch: 'Block 1' }, { purchaseOrderLineId: line.id, sqft: 104.15, supplierBatch: 'Block 2', measured: true }]))).toBe('');
  expect(await lineNow(line.id)).toMatchObject({ orderedQuantity: 29490, receivedQuantity: 29490, status: 'received' });
  expect((await poNow(po.id)).status).toBe('received');
  expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 29490 });
});

it('bought for a customer: more goes to free stock, less goes back to the list to buy, to the hundredth', async () => {
  const p = await stone(); const order = await orderOf(p, 40);
  const demand = await h.prisma.purchaseDemand.findFirstOrThrow({ where: { productId: p.id } });
  const { po, line } = await buy({ demandIds: [demand.id] });
  expect(said(await receive(po, [{ purchaseOrderLineId: line.id, sqft: 38.35, measured: true }], owner))).toBe('');
  expect((await orderLines(h, order.id))[0]).toMatchObject({ reservedQuantity: 38.35, backorderedQuantity: 1.65 });
  const [left] = await expectDemandsAgree(h, { salesOrderId: order.id }); expect(left).toMatchObject({ waiting: 165, coveredByPo: 0, notOnPoNeed: 165 });
  // The 1.65 is bought again and one more slab comes.
  const again = await buy({ demandIds: [demand.id] });
  expect(again.line.orderedQuantity).toBe(165);
  expect(said(await receive(again.po, [{ purchaseOrderLineId: again.line.id, sqft: 27.75, measured: true }], owner))).toBe('');
  expect((await orderLines(h, order.id))[0]).toMatchObject({ reservedQuantity: 40, backorderedQuantity: 0 });
  await expectDemandsAgree(h, { salesOrderId: order.id });
  expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 6610, reserved: 4000, available: 2610 });
});

it('broken slabs are still owed by the supplier; a closed line takes no more; tiles keep to what was ordered', async () => {
  const p = await stone(); const { po, line } = await buy({ lines: JSON.stringify([{ productId: p.id, sqft: 100, enteredUnitCost: 120, rateUom: 'SQFT' }]) });
  expect(said(await receive(po, [{ purchaseOrderLineId: line.id, sqft: 104, damagedQuantity: 12.5, damageReason: 'Broken in transit', measured: true }], owner))).toBe('');
  expect(await lineNow(line.id)).toMatchObject({ orderedQuantity: 10400, receivedQuantity: 9150, status: 'partial_received' });
  expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10400, damaged: 1250 });
  expect(said(await receive(po, [{ purchaseOrderLineId: line.id, sqft: 12.5 }], owner))).toBe('');
  expect(said(await receive(po, [{ purchaseOrderLineId: line.id, sqft: 5, measured: true }], owner))).toMatch(/only 0\.00 sq ft is still to come/);
  const tile = await createBoxedTile(w, 4); const boxed = await buy({ lines: JSON.stringify([{ productId: tile.id, boxes: 10, enteredUnitCost: 400, rateUom: 'BOX' }]) });
  expect(said(await receive(boxed.po, [{ purchaseOrderLineId: boxed.line.id, boxes: 11, shadeNotMarked: true, measured: true }], owner))).toMatch(/Only granite and other stone/);
  expect(said(await receive(boxed.po, [{ purchaseOrderLineId: boxed.line.id, boxes: 11, shadeNotMarked: true }], owner))).toMatch(/still to come/);
});

/** What the buy list still asks for, against what the open purchase orders really bring. */
async function toBuy(orderId: string, productId: string) {
  const waiting = Math.round(Number((await orderLines(h, orderId))[0].backorderedQuantity) * 100);
  const lines = await h.prisma.purchaseOrderLine.findMany({ where: { productId, purchaseOrder: { status: { notIn: ['cancelled'] } } } as any });
  const coming = lines.reduce((sum, row) => sum + Math.max(0, Number(row.orderedQuantity) - Number(row.receivedQuantity) - Number(row.cancelledQuantity)), 0);
  const [demand] = await expectDemandsAgree(h, { salesOrderId: orderId });
  return { asked: demand.notOnPoNeed, really: Math.max(0, waiting - coming) };
}

it('one order bought on several purchase orders: the list to buy agrees with what the others still bring', async () => {
  const scene = async (parts: number[]) => {
    const p = await stone(); const order = await orderOf(p, 100); const demand = await h.prisma.purchaseDemand.findFirstOrThrow({ where: { productId: p.id } });
    const pos: Array<{ po: any; line: any }> = []; for (const sqft of parts) pos.push(await buy({ demandIds: [demand.id], lines: JSON.stringify([{ purchaseDemandId: demand.id, sqft }]) }));
    return { p, order, pos, check: async (left: number) => expect(await toBuy(order.id, p.id)).toEqual({ asked: left, really: left }) };
  };
  const take = async (one: any, row: any) => expect(said(await receive(one.po, [{ purchaseOrderLineId: one.line.id, measured: true, ...row }], owner))).toBe('');
  const a = await scene([40, 30, 30]); await a.check(0);
  await take(a.pos[0], { sqft: 50 }); await a.check(0); await take(a.pos[1], { sqft: 20 }); await a.check(0); await take(a.pos[2], { sqft: 25 }); await a.check(500);
  expect((await orderLines(h, a.order.id))[0]).toMatchObject({ reservedQuantity: 95, backorderedQuantity: 5 });
  const b = await scene([40, 30, 30]); await take(b.pos[0], { sqft: 50 });
  await owner.gql(`mutation($id: ID!, $reason: String!) { cancelPurchaseOrder(id: $id, reason: $reason) }`, { id: b.pos[1].po.id, reason: 'Supplier cannot deliver' }); await b.check(2000);
  const c = await scene([60, 40]); await take(c.pos[0], { sqft: 70 }); await take(c.pos[1], { sqft: 35, damagedQuantity: 10, damageReason: 'Broken in transit' }); await c.check(0);
  for (const one of [a, b, c]) await expectStockBooksAgree(h, one.p.id);
});

it('the same receipt sent twice at one moment is one receipt, and both are told so', async () => {
  const p = await stone(); const { po, line } = await buy({ lines: JSON.stringify([{ productId: p.id, sqft: 100, enteredUnitCost: 120, rateUom: 'SQFT' }]) });
  const input = { purchaseOrderId: po.id, locationId: w.location.id, idempotencyKey: stamp(), lines: JSON.stringify([{ purchaseOrderLineId: line.id, sqft: 103.5, measured: true }]) };
  const send = () => owner.gqlRaw(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input });
  const [one, two] = await Promise.all([send(), send()]);
  expect([said(one), said(two)]).toEqual(['', '']); expect(one.data.receivePurchaseOrder.id).toBe(two.data.receivePurchaseOrder.id);
  expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10350 });
});
