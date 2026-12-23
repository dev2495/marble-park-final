/**
 * Cancelled and made again (22 Dec 2026): goods already on a purchase order for a cancelled order
 * serve the same customer's new order, so they are not bought twice. Also who is told about a
 * cancelled order and about money received, and the shared payment date rule.
 */
import { Harness, Session, World, stamp } from '../harness';
import { expectDemandsAgree, expectStockBooksAgree } from '../stock-helpers';

const CANCEL = `mutation($id: ID!, $reason: String!, $pos: [ID!]) { cancelSalesOrder(id: $id, reason: $reason, cancelPurchaseOrderIds: $pos) }`;

describe('order cancelled and made again', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const demandOf = async (orderId: string) => (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: orderId } }))!;
  const demand = async (id: string) => (await h.prisma.purchaseDemand.findUnique({ where: { id } }))!;
  const cancel = (s: Session, id: string, pos?: string[]) => s.gqlRaw(CANCEL, { id, reason: 'Changes in quantity', pos });
  const buyRaw = (demandIds: string[]) => admin.gqlRaw(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', demandIds } });
  async function buy(demandIds: string[]) {
    const r = await buyRaw(demandIds);
    if (r.errors?.length) throw new Error(r.errors[0].message);
    const po = r.data.createPurchaseOrder;
    return { id: po.id as string, poNumber: po.poNumber as string, lines: await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } }) };
  }
  async function queue(sku: string) {
    return (await admin.gql(`query($search: String) { purchaseDemandPage(search: $search, status: "everything", take: 40) }`, { search: sku })).purchaseDemandPage.items as any[];
  }
  const receive = (w: World, po: any, quantity: number) => admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, {
    input: { purchaseOrderId: po.id, locationId: w.location.id, idempotencyKey: `HT-CR-${stamp()}`, lines: JSON.stringify([{ purchaseOrderLineId: po.lines[0].id, receivedQuantity: quantity, enteredUnitCost: 700, rateUom: 'PC' }]) },
  });
  const held = async (orderId: string) => (await h.prisma.reservation.findMany({ where: { salesOrderId: orderId, status: 'reserved' } })).reduce((t, r) => t + Number(r.quantity), 0);
  const notes = (where: any) => h.prisma.notification.findMany({ where, orderBy: { createdAt: 'asc' } });

  it('the same quantity again: the open PO serves the new order and cannot be bought twice', async () => {
    const w = await h.world(admin, { stock: 0 });
    const first = await w.directOrder({ qty: 16 });
    const need = await demandOf(first.id);
    const po = await buy([need.id]);
    expect((await cancel(admin, first.id)).errors).toBeUndefined();
    const second = await w.directOrder({ qty: 16 });
    const rows = await queue(w.product.sku);
    const next = await demandOf(second.id);
    const row = rows.find((r) => r.id === next.id);
    expect({ status: row.status, toOrder: row.toOrderQuantity, onPo: row.onPoQuantity, parts: row.purchaseOrderParts.map((p: any) => p.poNumber) }).toEqual({ status: 'ordered', toOrder: 0, onPo: 16, parts: [po.poNumber] });
    expect(row.metadata.coveredByIncoming).toEqual([expect.objectContaining({ poNumber: po.poNumber, quantity: 16, fromOrder: first.orderNumber })]);
    expect((await demand(need.id)).status).toBe('cancelled');
    expect((await buyRaw([next.id])).errors?.[0]?.message).toMatch(/already on/);
    await expectDemandsAgree(h, { salesOrderId: second.id });
    // Reading the list again moves nothing more.
    await queue(w.product.sku);
    expect((await demand(next.id)).orderedQuantity).toBe(16);
    await receive(w, po, 16);
    expect(await held(second.id)).toBe(16);
    expect((await demand(next.id)).status).toBe('allocated');
    await expectStockBooksAgree(h, w.product.id);
  });

  it('a stale list cannot buy again: the check also runs when the PO is made', async () => {
    const w = await h.world(admin, { stock: 0 });
    const first = await w.directOrder({ qty: 5 });
    const second = await w.directOrder({ qty: 5 });
    const next = await demandOf(second.id);
    await buy([(await demandOf(first.id)).id]);
    await cancel(admin, first.id);
    expect((await buyRaw([next.id])).errors?.[0]?.message).toMatch(/already on/);
  });

  it('more than before: only the difference is left to order', async () => {
    const w = await h.world(admin, { stock: 0 });
    const first = await w.directOrder({ qty: 10 });
    await buy([(await demandOf(first.id)).id]);
    await cancel(admin, first.id);
    const second = await w.directOrder({ qty: 25 });
    await queue(w.product.sku);
    const next = await demandOf(second.id);
    const po2 = await buy([next.id]);
    expect(po2.lines[0].orderedQuantity).toBe(15);
    await expectDemandsAgree(h, { salesOrderId: second.id });
  });

  it('less than before: nothing to order, the extra arrives as free stock', async () => {
    const w = await h.world(admin, { stock: 0 });
    const first = await w.directOrder({ qty: 40 });
    const po = await buy([(await demandOf(first.id)).id]);
    await cancel(admin, first.id);
    const second = await w.directOrder({ qty: 25 });
    const row = (await queue(w.product.sku)).find((r) => r.sourceOrderId === second.id);
    expect(row.toOrderQuantity).toBe(0);
    await expectDemandsAgree(h, { salesOrderId: second.id });
    await receive(w, po, 40);
    expect(await held(second.id)).toBe(25);
    expect((await w.balance()).available).toBe(15);
    expect((await demandOf(second.id)).status).toBe('allocated');
    await expectStockBooksAgree(h, w.product.id);
  });

  it('cancelling that PO afterwards puts the new order back on the list to buy', async () => {
    const w = await h.world(admin, { stock: 0 });
    const first = await w.directOrder({ qty: 40 });
    const po = await buy([(await demandOf(first.id)).id]);
    await cancel(admin, first.id);
    const second = await w.directOrder({ qty: 25 });
    await queue(w.product.sku);
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelPurchaseOrder(id: $id, reason: $reason) }`, { id: po.id, reason: 'Supplier cannot supply' });
    const row = (await queue(w.product.sku)).find((r) => r.sourceOrderId === second.id);
    expect({ status: row.status, toOrder: row.toOrderQuantity }).toEqual({ status: 'open', toOrder: 25 });
    await expectDemandsAgree(h, { salesOrderId: second.id });
  });

  it("another customer's order is warned, not given the goods", async () => {
    const w = await h.world(admin, { stock: 0 });
    const first = await w.directOrder({ qty: 6 });
    const po = await buy([(await demandOf(first.id)).id]);
    await cancel(admin, first.id);
    const other = await h.world(admin, { stock: 0 });
    const second = await other.directOrder({ lines: [w.line({ qty: 6 })] });
    const row = (await queue(w.product.sku)).find((r) => r.sourceOrderId === second.id);
    expect(row.toOrderQuantity).toBe(6);
    expect(row.spareIncoming).toEqual([expect.objectContaining({ poNumber: po.poNumber, quantity: 6, kind: 'cancelled_order', orderNumber: first.orderNumber, customerName: w.customer.name })]);
  });

  it('the person cancelling can take the items off the PO; other items on it stay', async () => {
    const w = await h.world(admin, { stock: 0 });
    const a = await w.directOrder({ qty: 4 });
    const b = await w.directOrder({ qty: 3 });
    const po = await buy([(await demandOf(a.id)).id, (await demandOf(b.id)).id]);
    const asked = (await admin.gql(`query($id: ID!) { salesOrderOpenPurchaseOrders(id: $id) }`, { id: a.id })).salesOrderOpenPurchaseOrders;
    expect(asked).toEqual([expect.objectContaining({ id: po.id, poNumber: po.poNumber, otherLines: 1, lines: [expect.objectContaining({ quantity: 4 })] })]);
    const done = await cancel(admin, a.id, [po.id]);
    expect(done.errors).toBeUndefined();
    expect(done.data.cancelSalesOrder).toMatchObject({ purchaseOrdersKept: [], purchaseOrdersCancelled: [{ poNumber: po.poNumber, wholePo: false }] });
    expect((await demandOf(a.id)).status).toBe('cancelled');
    expect((await demandOf(b.id)).status).toBe('ordered');
    expect((await h.prisma.purchaseOrder.findUnique({ where: { id: po.id } }))!.status).toBe('ordered');
    // The last items go: the PO is cancelled.
    await cancel(admin, b.id, [po.id]);
    expect((await h.prisma.purchaseOrder.findUnique({ where: { id: po.id } }))!.status).toBe('cancelled');
  });

  it("a purchase order that is not this order's is refused, and nothing is cancelled", async () => {
    const w = await h.world(admin, { stock: 0 });
    const a = await w.directOrder({ qty: 2 }); const b = await w.directOrder({ qty: 2 });
    const po = await buy([(await demandOf(b.id)).id]);
    expect((await cancel(admin, a.id, [po.id])).errors?.[0]?.message).toMatch(/changed or was received/);
    expect((await w.order(a.id))!.status).not.toBe('cancelled');
  });

  it('a cancelled order tells the salesperson, owners, dispatch and, with a PO, purchase; so does a cancelled quote', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 2 });
    const po = await buy([(await demandOf(order.id)).id]);
    await cancel(admin, order.id);
    const told = await notes({ entityId: order.id, title: { startsWith: 'Order cancelled' } });
    expect(told.map((n) => n.targetRole).sort()).toEqual(['dispatch_ops', 'inventory_manager', 'office_staff']);
    expect(told.find((n) => n.targetRole === 'office_staff')!.message).toContain(po.poNumber);
    const main = await notes({ entityId: order.id, title: 'Sales order cancelled' });
    expect(main.filter((n) => n.targetRole === 'owner')).toHaveLength(1);
    const seller = (await h.prisma.user.findUnique({ where: { id: w.ownerId } }))!;
    expect(main.filter((n) => n.targetUserId === w.ownerId)).toHaveLength(seller.role === 'owner' ? 0 : 1);

    const w2 = await h.world(admin, { stock: 5 });
    const quote = await w2.createQuote([w2.line({ qty: 1 })]);
    const fromQuote = await w2.convertQuote(quote.id);
    await w2.cancelQuote(quote.id);
    expect((await notes({ entityId: fromQuote.id, title: 'Sales order cancelled', targetRole: 'owner' }))).toHaveLength(1);
    expect((await notes({ entityId: fromQuote.id, targetRole: { in: ['inventory_manager', 'office_staff'] }, type: 'order_cancelled_purchase' }))).toHaveLength(0);
  });

  it('money received is told once; both payment forms share one date rule', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1 });
    const key = `HT-PN-${stamp()}`;
    const PAY = `mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`;
    const input = { salesOrderId: order.id, amount: 10, paymentMode: 'cash', idempotencyKey: key };
    const paid = await admin.gql(PAY, { input });
    await admin.gql(PAY, { input }); // a double click
    const told = await notes({ entityId: paid.recordOrderPayment.payment.id, type: 'payment_received' });
    expect(told.filter((n) => n.targetRole === 'owner')).toHaveLength(1);
    expect(told[0].message).toContain(order.orderNumber);

    const ACCOUNT = `mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`;
    const account = (extra: any) => admin.gqlRaw(ACCOUNT, { input: { customerId: w.customer.id, paymentMode: 'cash', amount: 5, idempotencyKey: `HT-PA-${stamp()}`, ...extra } });
    expect((await account({ receivedAt: '2099-01-01' })).errors?.[0]?.message).toMatch(/future/);
    expect((await account({ receivedAt: '2026-11-01' })).errors?.[0]?.message).toMatch(/Cash is always dated today/);
    const late = await account({ receivedAt: '2026-11-01', paymentMode: 'upi', reference: 'UPI-LATE' });
    expect(late.errors).toBeUndefined();
    const [note] = await notes({ entityId: late.data.recordCustomerPayment.id, type: 'payment_received' });
    expect(note.message).toContain('Dated 2026-11-01, entered ');
  });
});
