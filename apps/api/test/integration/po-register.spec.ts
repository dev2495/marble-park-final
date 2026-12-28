import { Harness, Session, World, stamp } from '../harness';
import { expectStockBooksAgree } from '../stock-helpers';

/**
 * The PO register and PO page (5 Dec 2026): every tab count equals its list, direct (restock) POs
 * are as findable as order POs, the PO page shows ordered / received / cancelled / still to come
 * per line with every GRN, and a manual GRN with a typed supplier adds that supplier once.
 */
describe('procurement: PO register, PO page, part receipts and manual GRN suppliers', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const page = async (vars: { search?: string; status?: string; kind?: string; skip?: number; take?: number }) =>
    (await admin.gql(`query($search: String, $status: String, $kind: String, $skip: Int, $take: Int) {
      purchaseOrderPage(search: $search, status: $status, kind: $kind, skip: $skip, take: $take)
    }`, vars)).purchaseOrderPage;
  const detail = async (id: string) => (await admin.gql(`query($id: ID!) { purchaseOrderDetail(id: $id) }`, { id })).purchaseOrderDetail;
  const createPo = async (input: Record<string, any>) => (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input })).createPurchaseOrder;
  const receiveRaw = (w: World, purchaseOrderId: string, lines: any[]) => admin.gqlRaw(
    `mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`,
    { input: { purchaseOrderId, locationId: w.location.id, supplierChallan: `CH-${stamp()}`, idempotencyKey: `HT-REG-${stamp()}`, lines: JSON.stringify(lines) } },
  );
  const receive = async (w: World, purchaseOrderId: string, lines: any[]) => {
    const r = await receiveRaw(w, purchaseOrderId, lines);
    if (r.errors?.length) throw new Error(r.errors[0].message);
    return r.data.receivePurchaseOrder;
  };

  it('a restock PO moves waiting → part received → fully received; counts always equal the lists', async () => {
    const w = await h.world(admin, { stock: 0 });
    const po = await createPo({ vendorName: 'Register supplier', lines: JSON.stringify([{ productId: w.product.id, quantity: 6 }]) });
    const search = po.poNumber;

    let view = await page({ search, status: 'waiting' });
    expect(view.counts).toMatchObject({ waiting: 1, partial_received: 0, received: 0, cancelled: 0, all: 1, open: 1 });
    expect(view.total).toBe(view.counts.waiting);
    expect(view.items[0]).toMatchObject({ kind: 'restock', forOrders: [], canReceive: true, ratePending: true, progress: { ordered: 6, received: 0, cancelled: 0, stillToCome: 6 } });
    expect((await page({ search, kind: 'restock' })).total).toBe(1);
    expect((await page({ search, kind: 'order' })).total).toBe(0);

    const line = (await detail(po.id)).lines[0];
    await receive(w, po.id, [{ purchaseOrderLineId: line.id, receivedQuantity: 1 }]);
    view = await page({ search, status: 'partial_received' });
    expect(view.counts).toMatchObject({ waiting: 0, partial_received: 1, received: 0, all: 1 });
    expect(view.items[0].progress).toMatchObject({ received: 1, stillToCome: 5 });

    // More than is still to come is refused, and nothing moves.
    expect((await receiveRaw(w, po.id, [{ purchaseOrderLineId: line.id, receivedQuantity: 6 }])).errors?.[0].message).toMatch(/only 5 is still to come/);

    await receive(w, po.id, [{ purchaseOrderLineId: line.id, receivedQuantity: 5 }]);
    view = await page({ search, status: 'received' });
    expect(view.counts).toMatchObject({ waiting: 0, partial_received: 0, received: 1, open: 0 });
    expect(view.items[0]).toMatchObject({ canReceive: false, etaState: null });

    const full = await detail(po.id);
    expect(full.grns).toHaveLength(2);
    expect(full.grns.map((g: any) => g.lines[0].acceptedQuantity).sort()).toEqual([1, 5]);
    expect(full.grns[0].lines[0].godown).toBeTruthy();
    expect(full.lines[0]).toMatchObject({ stillToCome: 0 });
    expect(full.createdByName).toBeTruthy();
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 6 });
  });

  it('a PO for a waiting order shows the order, filters as "for an order", and its receipt holds the stock for it', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 4 });
    const need = (await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: order.id } }))!;
    const po = await createPo({ vendorName: 'Register supplier', demandIds: [need.id] });
    const row = (await page({ search: po.poNumber, kind: 'order' })).items[0];
    expect(row.kind).toBe('order');
    expect(row.forOrders.map((o: any) => o.id)).toEqual([order.id]);
    expect(row.forOrders[0].customerName).toBe(w.customer.name);

    const line = (await detail(po.id)).lines[0];
    expect(line.forOrder).toMatchObject({ id: order.id });
    await receive(w, po.id, [{ purchaseOrderLineId: line.id, receivedQuantity: 4, enteredUnitCost: 700, rateUom: 'PC' }]);
    const held = await h.prisma.reservation.findMany({ where: { salesOrderId: order.id, status: 'reserved' } });
    expect(held.reduce((t, r) => t + Number(r.quantity), 0)).toBe(4);
    await expectStockBooksAgree(h, w.product.id);
  });

  it('cancelling the rest of a part-received PO keeps what came and shows the cancelled part', async () => {
    const w = await h.world(admin, { stock: 0 });
    const po = await createPo({ vendorName: 'Register supplier', lines: JSON.stringify([{ productId: w.product.id, quantity: 10 }]) });
    const line = (await detail(po.id)).lines[0];
    await receive(w, po.id, [{ purchaseOrderLineId: line.id, receivedQuantity: 4 }]);
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelPurchaseOrder(id: $id, reason: $reason) }`, { id: po.id, reason: 'Supplier out of stock' });

    const view = await page({ search: po.poNumber, status: 'cancelled' });
    expect(view.counts).toMatchObject({ cancelled: 1, open: 0 });
    const full = await detail(po.id);
    expect(full.progress).toMatchObject({ ordered: 10, received: 4, cancelled: 6, stillToCome: 0 });
    expect(full.cancellation.reason).toBe('Supplier out of stock');
    expect(full.history.map((e: any) => e.action)).toContain('purchase_order.cancel');
    expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 4 });
  });

  it('a manual GRN with a typed supplier name adds that supplier once; the same name in any case reuses it', async () => {
    const w = await h.world(admin, { stock: 0 });
    const name = `One-time Tiles ${stamp()}`;
    const grn = (n: string) => admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, {
      input: { vendorName: n, locationId: w.location.id, reason: 'Bought locally', idempotencyKey: `HT-REG-M-${stamp()}`, lines: JSON.stringify([{ productId: w.product.id, receivedQuantity: 2, enteredUnitCost: 500, rateUom: 'PC' }]) },
    });
    const first = (await grn(name)).createManualGoodsReceipt;
    const vendors = await h.prisma.vendor.findMany({ where: { name: { equals: name, mode: 'insensitive' } } });
    expect(vendors).toHaveLength(1);
    expect(vendors[0].status).toBe('active');
    expect(first.vendorId).toBe(vendors[0].id);

    const second = (await grn(name.toUpperCase())).createManualGoodsReceipt;
    expect(second.vendorId).toBe(vendors[0].id);
    expect(await h.prisma.vendor.count({ where: { name: { equals: name, mode: 'insensitive' } } })).toBe(1);
  });

  it('pages a long list: no PO is on two pages and the last page holds the rest', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tag = `PAGE-${stamp()}`;
    for (let i = 0; i < 7; i++) await createPo({ vendorName: 'Register supplier', notes: tag, lines: JSON.stringify([{ productId: w.product.id, quantity: 1 }]) });
    const one = await page({ search: tag, take: 5 });
    const two = await page({ search: tag, take: 5, skip: 5 });
    expect(one).toMatchObject({ total: 7, hasNext: true });
    expect(two.items).toHaveLength(2);
    expect(two.hasNext).toBe(false);
    expect(new Set([...one.items, ...two.items].map((p: any) => p.id)).size).toBe(7);
    expect(one.counts.all).toBe(7);
  });
});
