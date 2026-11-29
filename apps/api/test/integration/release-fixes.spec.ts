import { Harness, Session, stamp } from '../harness';
import { expectDemandsAgree, expectStockBooksAgree } from '../stock-helpers';

/**
 * Fixes found while checking the 29 Nov release in the browser.
 * - A part fill from stock that did not come on the order's own PO (manual GRN, return, count)
 *   shrinks the purchase demand that is not on a PO yet, so the shop never buys twice.
 * - Reducing a line takes ordinary waiting before owed waiting, so the order keeps its claim on the next stock.
 */
describe('release fixes: purchase demand after a part fill, reduce keeps owed waiting', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const manualGrn = (productId: string, qty: number, locationId: string) => admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, {
    input: {
      vendorName: 'Harness vendor', locationId, reason: 'Release fix test', idempotencyKey: `HT-RF-${stamp()}`,
      lines: JSON.stringify([{ productId, receivedQuantity: qty, enteredUnitCost: 700, rateUom: 'PC' }]),
    },
  });

  it('a part fill from a manual GRN shrinks the open demand to what still waits; a PO from it buys only that', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 5 });
    const need = (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: order.id } }))!;
    expect(need.quantity).toBe(5);

    await manualGrn(w.product.id, 2, w.location.id);
    const after = (await h.prisma.purchaseDemand.findUnique({ where: { id: need.id } }))!;
    expect(after.quantity).toBe(3);
    expect(after.status).toBe('open');
    expect((after.metadata as any).originalQuantity).toBe(5);
    expect((after.metadata as any).allocatedQuantity).toBe(2);

    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', demandIds: [need.id] } })).createPurchaseOrder;
    const poLines = await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } });
    expect(poLines.map((line) => line.orderedQuantity)).toEqual([3]);
    await expectStockBooksAgree(h, w.product.id);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('a demand already on a PO keeps its quantity after a part fill from elsewhere', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 5 });
    const need = (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: order.id } }))!;
    await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', demandIds: [need.id] } });
    await manualGrn(w.product.id, 2, w.location.id);
    const after = (await h.prisma.purchaseDemand.findUnique({ where: { id: need.id } }))!;
    expect(after.quantity).toBe(5);
    await expectStockBooksAgree(h, w.product.id);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('reducing a line removes ordinary waiting before owed waiting', async () => {
    const w = await h.world(admin, { stock: 4 });
    const first = await w.directOrder({ qty: 6 });
    const second = await w.directOrder({ qty: 2 });
    const firstLine = (await h.prisma.salesOrderLine.findFirst({ where: { salesOrderId: first.id } }))!;
    const secondLine = (await h.prisma.salesOrderLine.findFirst({ where: { salesOrderId: second.id } }))!;
    // 4 held + 2 waiting on the first order; moving 2 to the second makes 2 owed.
    await admin.gql(`mutation($input: MoveOrderStockInput!) { moveOrderStock(input: $input) }`, {
      input: { fromSalesOrderLineId: firstLine.id, toSalesOrderLineId: secondLine.id, quantity: 2, reason: 'Counter sale', idempotencyKey: `HT-RF-MV-${stamp()}` },
    });
    const waitingRows = async () => (await h.prisma.reservation.findMany({ where: { salesOrderLineId: firstLine.id, status: 'backordered', quantity: { gt: 0 } } }))
      .map((row) => ({ owed: row.owed, quantity: row.quantity })).sort((a, b) => Number(a.owed) - Number(b.owed));
    expect(await waitingRows()).toEqual([{ owed: false, quantity: 2 }, { owed: true, quantity: 2 }]);

    await admin.gql(`mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`, {
      input: { salesOrderLineId: firstLine.id, newQuantity: 5, reason: 'Customer needs one less', idempotencyKey: `HT-RF-RD-${stamp()}` },
    });
    expect(await waitingRows()).toEqual([{ owed: false, quantity: 1 }, { owed: true, quantity: 2 }]);
    await expectStockBooksAgree(h, w.product.id);
    await expectDemandsAgree(h, { salesOrderId: first.id });
    await expectDemandsAgree(h, { salesOrderId: second.id });
  });
});
