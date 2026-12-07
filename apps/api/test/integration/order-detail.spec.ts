import { Harness, Session } from '../harness';
import { createBoxedTile, tileLine } from '../stock-helpers';

/**
 * The order page and its next-step button: one read of an order in each line's own unit,
 * the lot it is held in, picks, challans, money and the history; the right next step in
 * every state; per-unit totals on the order book; the dispatch register's "part ready".
 */
const DETAIL = `query($id: ID!) { salesOrderDetail(id: $id) }`;
const STEPS = `query($ids: [ID!]!) { orderNextSteps(orderIds: $ids) }`;
const TOWER = `query($search: String, $status: String) { salesOrderControlTower(search: $search, fulfillmentStatus: $status, take: 25) }`;
const REGISTER = `query($search: String, $status: String) { reservedDispatchLines(search: $search, status: $status, take: 50) }`;

describe('order page: detail, next steps, units and part ready', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  const detail = async (s: Session, id: string) => (await s.gql(DETAIL, { id })).salesOrderDetail;
  const step = async (s: Session, id: string) => (await s.gql(STEPS, { ids: [id] })).orderNextSteps[0];

  it('a boxed tile reads in boxes from order to delivery, and every state gets the right next step', async () => {
    const w = await h.world(admin, { stock: 0 });
    const tile = await createBoxedTile(w, 10, 55);
    await w.receiveGoods({ qty: 630, productId: tile.id, unitCost: 30 });
    // 100 boxes ordered, 63 boxes on the shelf: 63 held, 37 waiting.
    const order = await w.directOrder({ lines: [tileLine(w, tile, 100, 55)], advance: 0, paymentMode: 'credit' });

    let d = await detail(admin, order.id);
    expect(d.order).toMatchObject({ id: order.id, orderNumber: order.orderNumber, status: expect.any(String), pdfUrl: `/api/pdf/order/${order.id}` });
    expect(d.customer.id).toBe(w.customer.id);
    expect(d.party.label).toContain(w.customer.name);
    expect(d.lines).toHaveLength(1);
    const line = d.lines[0];
    expect(line).toMatchObject({ sku: tile.sku, unit: 'BOX', unitLabel: 'Box', piecesPerUnit: 10, piecesPerBox: 10, soldBy: 'BOX', ordered: 100, ready: 63, picked: 0, sent: 0, delivered: 0, returned: 0, waiting: 37 });
    expect(line.holds).toHaveLength(1);
    expect(line.holds[0]).toMatchObject({ quantity: 63, pieces: 630, locationName: w.location.name });
    expect(line.holds[0].lotNumber).toEqual(expect.any(String));
    expect(line.waitingText).toBe('no purchase order yet');
    expect(d.fulfilmentStatus).toBe('partial_ready');
    expect(d.quantities.text).toMatchObject({ ordered: '100 Box', ready: '63 Box', waiting: '37 Box' });

    // History: who, when, what; the reservation is in the lot ledger with its lot and location.
    const reserved = d.timeline.find((entry: any) => entry.group === 'stock' && /^Reserved/.test(entry.title));
    expect(reserved).toBeTruthy();
    expect(reserved.summary).toContain('63 Box');
    expect(reserved.summary).toContain(line.holds[0].lotNumber);
    expect(d.timeline.some((entry: any) => entry.title === 'Order created')).toBe(true);
    const times = d.timeline.map((entry: any) => entry.at);
    expect([...times].sort().reverse()).toEqual(times);

    // Next step 1: pick what is held. Waiting text rides along; admin can buy but there is stock to pick first.
    let next = await step(admin, order.id);
    expect(next).toMatchObject({ salesOrderId: order.id, action: 'pick', label: 'Pick 63 Box', tone: 'primary' });
    expect(next.href).toBe(`/dashboard/dispatch?order=${order.id}&action=pick`);
    expect(next.waitingText).toBe('Waiting: no purchase order yet');

    // Order book: boxes are not added to other units; the status is "part ready".
    const tower = (await admin.gql(TOWER, { search: order.orderNumber })).salesOrderControlTower;
    const row = tower.items.find((item: any) => item.id === order.id);
    expect(row.fulfillmentStatus).toBe('partial_ready');
    expect(row.quantityText).toMatchObject({ ordered: '100 Box', ready: '63 Box', waiting: '37 Box', leftToDispatch: '100 Box' });
    expect(row.quantitiesByUnit.ready).toEqual([{ unit: 'Box', quantity: 63 }]);
    expect(row.lines[0]).toMatchObject({ unitLabel: 'Box', readyQuantity: 63, waitingText: 'no purchase order yet' });
    expect(tower.summary.byUnit.pendingInward.find((u: any) => u.unit === 'Box').quantity).toBeGreaterThanOrEqual(37);
    expect(tower.summary.unitText.pendingInward).toContain('Box');
    expect(tower.summary.statusCounts.partial_ready).toBeGreaterThanOrEqual(1);
    const partialFilter = (await admin.gql(TOWER, { search: order.orderNumber, status: 'partial_ready' })).salesOrderControlTower;
    expect(partialFilter.items.map((item: any) => item.id)).toContain(order.id);

    // Dispatch register: 63 can go now, 37 wait. That is "part ready", not "pending inward".
    const register = (await admin.gql(REGISTER, { search: order.orderNumber })).reservedDispatchLines;
    expect(register.items).toHaveLength(1);
    expect(register.items[0]).toMatchObject({ status: 'partial_ready', nextAction: 'Pick what is ready', readyToPick: 63, backorderedQuantity: 37 });
    const byId = (await admin.gql(REGISTER, { search: order.id })).reservedDispatchLines;
    expect(byId.items.map((item: any) => item.salesOrderId)).toEqual([order.id]);
    const partialRows = (await admin.gql(REGISTER, { search: order.orderNumber, status: 'partial_ready' })).reservedDispatchLines;
    expect(partialRows.items.map((item: any) => item.salesOrderId)).toContain(order.id);
    const pendingRows = (await admin.gql(REGISTER, { search: order.orderNumber, status: 'pending_inward' })).reservedDispatchLines;
    expect(pendingRows.items).toHaveLength(0);

    // Picked and packed, not on a challan: make challan.
    const pick = await w.pick(order.id);
    next = await step(admin, order.id);
    expect(next).toMatchObject({ action: 'challan', label: 'Make challan', href: `/dashboard/dispatch?order=${order.id}&action=challan` });
    d = await detail(admin, order.id);
    expect(d.lines[0]).toMatchObject({ ready: 0, picked: 63, toChallan: 63 });
    expect(d.dispatch.picks[0]).toMatchObject({ id: pick.id, status: 'completed' });
    expect(d.dispatch.picks[0].lines[0]).toMatchObject({ requested: 63, picked: 63, packed: 63, unitLabel: 'Box' });

    // On a challan that has not left.
    const challan = await w.challan(order.id, pick.id);
    next = await step(admin, order.id);
    expect(next).toMatchObject({ action: 'send_challan', label: 'Send challan' });

    // Out for delivery: confirm delivery.
    await w.dispatch(challan.id);
    next = await step(admin, order.id);
    expect(next).toMatchObject({ action: 'deliver', label: 'Confirm delivery', href: `/dashboard/dispatch?order=${order.id}` });
    d = await detail(admin, order.id);
    expect(d.lines[0]).toMatchObject({ sent: 63, delivered: 0, picked: 0, ready: 0, waiting: 37 });
    expect(d.dispatch.challans).toHaveLength(1);
    expect(d.dispatch.challans[0]).toMatchObject({ id: challan.id, status: 'dispatched', pdfUrl: `/api/pdf/dispatch/${challan.id}` });
    expect(d.dispatch.challans[0].lines[0]).toMatchObject({ sku: tile.sku, sent: 63, unitLabel: 'Box', lotNumber: line.holds[0].lotNumber });
    expect(d.timeline.some((entry: any) => entry.group === 'stock' && entry.title === 'Sent' && entry.summary.includes('63 Box'))).toBe(true);
    expect(d.timeline.some((entry: any) => entry.group === 'dispatch' && /Pick list created|Challan created/.test(entry.title))).toBe(true);

    // Delivered, 37 Box still waiting and no PO: a buyer is told to raise one, anyone else just sees the wait.
    await w.deliver(challan.id);
    next = await step(admin, order.id);
    expect(next).toMatchObject({ action: 'raise_po', label: 'Raise PO', tone: 'warning' });
    expect(next.href).toContain(`/dashboard/procurement`);
    expect(next.href).toContain(encodeURIComponent(order.orderNumber));
    d = await detail(admin, order.id);
    expect(d.lines[0]).toMatchObject({ delivered: 63, waiting: 37 });
    expect(d.dispatch.challans[0].proof).toMatchObject({ receivedByName: 'Harness recipient' });
    const manager = await h.as('sales_manager');
    const managerStep = await step(manager, order.id);
    expect(['raise_po', 'waiting']).toContain(managerStep.action);
    const dispatchOps = await h.as('dispatch_ops');
    expect(await step(dispatchOps, order.id)).toMatchObject({ action: 'waiting', label: null, href: null, waitingText: 'Waiting: no purchase order yet' });
  });

  it('a waiting line names its purchase order and ETA, and the next step is only the wait', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 4 });
    const demand = await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: order.id } });
    expect(demand).toBeTruthy();
    const po = await h.prisma.purchaseOrder.create({
      data: { id: `po-${w.stamp}`, poNumber: `PO/TEST/${w.stamp}`, vendorName: 'Harness vendor', status: 'ordered', expectedDate: new Date('2030-12-02T06:00:00Z'), createdBy: admin.userId, updatedAt: new Date() },
    });
    await h.prisma.purchaseOrderLine.create({
      data: { id: `pol-${w.stamp}`, purchaseOrderId: po.id, purchaseDemandId: demand!.id, productId: w.product.id, sku: w.product.sku, name: w.product.name, category: 'Faucets', brand: 'Harness', orderedQuantity: 4, status: 'ordered', updatedAt: new Date() },
    });
    await h.prisma.purchaseDemand.update({ where: { id: demand!.id }, data: { status: 'ordered', orderedQuantity: 4 } });

    const d = await detail(admin, order.id);
    expect(d.lines[0]).toMatchObject({ ordered: 4, ready: 0, waiting: 4, unitLabel: 'pc' });
    expect(d.lines[0].waitingText).toBe(`${po.poNumber}, ETA 2 Dec`);
    expect(d.lines[0].waitingOn[0]).toMatchObject({ onPo: true, poNumber: po.poNumber, quantity: 4 });
    expect(d.supply.demands[0]).toMatchObject({ sku: w.product.sku, status: 'ordered', quantity: 4, ordered: 4, received: 0 });
    expect(d.supply.demands[0].purchaseOrders[0]).toMatchObject({ poNumber: po.poNumber, ordered: 4, received: 0, poOtherLinesOpen: 0 });

    // Admin can buy, but everything waiting is already on a PO: no button, only the wait.
    expect(await step(admin, order.id)).toMatchObject({ action: 'waiting', label: null, href: null, waitingText: `Waiting: ${po.poNumber}, ETA 2 Dec` });

    const tower = (await admin.gql(TOWER, { search: order.orderNumber })).salesOrderControlTower;
    expect(tower.items.find((item: any) => item.id === order.id).lines[0].waitingText).toBe(`${po.poNumber}, ETA 2 Dec`);
    const register = (await admin.gql(REGISTER, { search: order.orderNumber })).reservedDispatchLines;
    expect(register.items[0]).toMatchObject({ status: 'pending_inward', nextAction: 'Receive or convert PO' });
  });

  it('a received PO line reads as received although another order\'s line keeps the PO partial', async () => {
    // PO/2026/0132 (Dec 2026): this order's line was all in, but the card showed the whole PO's "partial received".
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 4 });
    const demand = await h.prisma.purchaseDemand.findFirst({ where: { sourceOrderId: order.id } });
    const po = await h.prisma.purchaseOrder.create({
      data: { id: `po2-${w.stamp}`, poNumber: `PO/TEST2/${w.stamp}`, vendorName: 'Harness vendor', status: 'partial_received', createdBy: admin.userId, updatedAt: new Date() },
    });
    await h.prisma.purchaseOrderLine.create({
      data: { id: `pol2a-${w.stamp}`, purchaseOrderId: po.id, purchaseDemandId: demand!.id, productId: w.product.id, sku: w.product.sku, name: w.product.name, category: 'Faucets', brand: 'Harness', orderedQuantity: 4, receivedQuantity: 4, status: 'received', updatedAt: new Date() },
    });
    await h.prisma.purchaseOrderLine.create({
      data: { id: `pol2b-${w.stamp}`, purchaseOrderId: po.id, sku: 'OTHER-ORDER-SKU', name: 'Another order\'s goods', category: 'Faucets', brand: 'Harness', orderedQuantity: 32, status: 'ordered', updatedAt: new Date() },
    });
    const d = await detail(admin, order.id);
    expect(d.supply.demands[0].purchaseOrders[0]).toMatchObject({ poNumber: po.poNumber, lineStatus: 'received', poStatus: 'partial_received', poOtherLinesOpen: 1, ordered: 4, received: 4 });
  });

  it('a piece item reads in pieces, money shows the advance and the balance, and a collected balance ends the next steps', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 2, advance: 500, paymentMode: 'cash' });
    let d = await detail(admin, order.id);
    expect(d.lines[0]).toMatchObject({ unitLabel: 'pc', ordered: 2, ready: 2, waiting: 0, piecesPerUnit: 1, soldBy: null });
    expect(d.quantities.text.ready).toBe('2 pc');
    expect(d.money).toMatchObject({ advanceAmount: 500, orderTotal: Number(order.totalAmount) });
    expect(d.money.receipts.length).toBeGreaterThanOrEqual(1);
    expect(d.money.due).toBeCloseTo(Number(order.totalAmount) - 500, 1);
    expect(d.order.due).toBeCloseTo(d.money.due, 5);

    const { challan } = await w.ship(order.id);
    await w.deliver(challan.id);
    // Delivered with money due on a cash order: collect it on the order's Money tab.
    let next = await step(admin, order.id);
    expect(next.action).toBe('collect');
    expect(next.label).toMatch(/^Collect ₹/);
    expect(next.href).toBe(`/dashboard/orders/${order.id}?tab=money`);
    const invoice = await w.invoice(order.id, challan.id);
    expect(invoice.id).toBeTruthy();
    await w.receipt({ amount: Number(order.totalAmount), salesOrderId: order.id });
    d = await detail(admin, order.id);
    expect(d.money.invoices).toHaveLength(1);
    expect(d.money.invoices[0].invoiceNumber).toBe(invoice.invoiceNumber);
    expect(d.timeline.some((entry: any) => entry.group === 'money' && entry.title === 'Invoice issued')).toBe(true);
    next = await step(admin, order.id);
    expect(next.action).toBe('done');
  });

  it('a cancelled order has no next step, a returned order counts the return, and the history says who cancelled', async () => {
    const w = await h.world(admin, { stock: 5 });
    const cancelled = await w.directOrder({ qty: 1 });
    await w.cancelOrder(cancelled.id, 'Customer changed mind');
    const d = await detail(admin, cancelled.id);
    expect(d.order.status).toBe('cancelled');
    expect(d.canCancel).toBe(false);
    expect(d.lines[0].ready).toBe(0);
    expect(await step(admin, cancelled.id)).toMatchObject({ action: 'cancelled', href: null });
    const cancel = d.timeline.find((entry: any) => entry.title === 'Order cancelled');
    expect(cancel).toBeTruthy();
    expect(cancel.who).toBeTruthy();
    expect(d.timeline.some((entry: any) => entry.group === 'stock' && entry.title === 'Released')).toBe(true);

    const shipped = await w.directOrder({ qty: 2 });
    const { challan } = await w.ship(shipped.id);
    await w.deliver(challan.id);
    await w.returnGoods({ challanId: challan.id, salesOrderId: shipped.id, qty: 1 });
    const back = await detail(admin, shipped.id);
    expect(back.lines[0]).toMatchObject({ sent: 2, delivered: 2, returned: 1 });
    expect(back.dispatch.returns).toHaveLength(1);
    expect(back.dispatch.returns[0].lines[0]).toMatchObject({ quantity: 1, sku: w.product.sku });
    expect(back.timeline.some((entry: any) => entry.title === 'Goods returned')).toBe(true);
  });

  it('a failed delivery is listed with its reason', async () => {
    const w = await h.world(admin, { stock: 3 });
    const order = await w.directOrder({ qty: 1 });
    const { challan } = await w.ship(order.id);
    await admin.gql(`mutation($id: ID!, $reason: String!) { reportFailedDelivery(id: $id, reason: $reason) }`, { id: challan.id, reason: 'Site was locked, nobody to receive' });
    const d = await detail(admin, order.id);
    expect(d.dispatch.challans[0].status).toBe('failed_delivery');
    expect(d.lines[0].failedOut).toBe(1);
    expect(d.dispatch.failedDeliveries).toHaveLength(1);
    expect(d.dispatch.failedDeliveries[0]).toMatchObject({ challanId: challan.id, status: 'failed_delivery', reason: 'Site was locked, nobody to receive' });
    expect(d.dispatch.failedDeliveries[0].who).toBeTruthy();
    expect(await step(admin, order.id)).toMatchObject({ action: 'resend', label: 'Fix failed delivery' });
    const failure = d.timeline.find((entry: any) => entry.title === 'Delivery failed');
    expect(failure).toBeTruthy();
  });

  it('the history shows an unknown audit action by its own summary, and the bill-to label comes from the order', async () => {
    const w = await h.world(admin, { stock: 3 });
    const order = await w.directOrder({ qty: 1 });
    await h.prisma.auditEvent.create({
      data: { id: `audit-${w.stamp}`, actorUserId: admin.userId, action: 'order.something_new', entityType: 'SalesOrder', entityId: order.id, summary: 'Someone did something new to this order', metadata: { salesOrderId: order.id, quantity: 3, unit: 'Box', sku: w.product.sku } },
    });
    await h.prisma.salesOrder.update({ where: { id: order.id }, data: { billTo: { name: 'ABC Interiors Pvt Ltd', gstin: null, address: 'Vapi', city: 'Vapi', state: 'Gujarat', stateCode: '24', profileId: null } } });
    const d = await detail(admin, order.id);
    const entry = d.timeline.find((row: any) => row.id.startsWith('audit:') && row.summary === 'Someone did something new to this order');
    expect(entry).toBeTruthy();
    expect(entry.title).toBe('Order something new');
    expect(entry.who).toBeTruthy();
    expect(entry.quantityText).toBe(`3 Box · ${w.product.sku}`);
    expect(d.party.label).toContain('ABC Interiors Pvt Ltd');
    expect(d.party.isOtherName).toBe(true);
  });

  it('a sales user sees their own order and not another owner\'s; unknown orders are not found', async () => {
    const sales = await h.as('sales');
    const other = await h.prisma.user.findFirst({ where: { role: 'sales', active: true, id: { not: sales.userId } } });
    expect(other).toBeTruthy();
    const w = await h.world(admin, { stock: 4 });
    w.ownerId = sales.userId;
    const own = await w.directOrder({ qty: 1 });
    w.ownerId = other!.id;
    const theirs = await w.directOrder({ qty: 1 });

    const mine = await sales.gql(DETAIL, { id: own.id });
    expect(mine.salesOrderDetail.order.id).toBe(own.id);
    const refused = await sales.gqlRaw(DETAIL, { id: theirs.id });
    expect(refused.errors?.[0]?.message).toMatch(/restricted/i);
    expect(refused.data?.salesOrderDetail ?? null).toBeNull();
    // The next-step list leaves out what this user may not read.
    const steps = (await sales.gql(STEPS, { ids: [own.id, theirs.id] })).orderNextSteps;
    expect(steps.map((row: any) => row.salesOrderId)).toEqual([own.id]);

    const missing = await admin.gqlRaw(DETAIL, { id: 'no-such-order' });
    expect(missing.errors?.[0]?.message).toMatch(/not found/i);
    const anonymous = await h.publicGql(DETAIL, { id: own.id });
    expect(anonymous.errors?.length).toBeGreaterThan(0);
  });
});
