/** Ordering more of a line on an existing order (22 Dec 2026), instead of cancelling and making it again. */
import { Harness, Session, World, stamp } from '../harness';
import { expectDemandsAgree, expectStockBooksAgree, orderLines } from '../stock-helpers';
import { syncSalesOrderLinesForQuoteTx } from '../../src/modules/common/stock-posting';

const INCREASE = `mutation($input: IncreaseOrderLineInput!) { increaseOrderLine(input: $input) }`;
const REDUCE = `mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`;

describe('increase an order line', () => {
  let h: Harness; let admin: Session; let manager: Session; let sales: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); manager = await h.as('sales_manager'); sales = await h.as('sales'); });
  afterAll(async () => { await h.close(); });

  const lineOf = async (orderId: string) => (await orderLines(h, orderId))[0];
  const demandsOf = (orderId: string) => h.prisma.purchaseDemand.findMany({ where: { sourceOrderId: orderId }, orderBy: { createdAt: 'asc' } });
  const change = (s: Session, mutation: string, salesOrderLineId: string, newQuantity: number, extra: any = {}) => s.gqlRaw(mutation, { input: { salesOrderLineId, newQuantity, reason: 'Customer measured again', ...extra } });
  async function increase(orderId: string, to: number) {
    const r = await change(manager, INCREASE, (await lineOf(orderId)).id, to);
    if (r.errors?.length) throw new Error(r.errors[0].message);
    return r.data.increaseOrderLine;
  }
  async function buy(demandId: string) {
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', demandIds: [demandId] } })).createPurchaseOrder;
    return { id: po.id as string, line: (await h.prisma.purchaseOrderLine.findMany({ where: { purchaseOrderId: po.id } }))[0] };
  }
  const receive = (w: World, po: any, quantity: number) => admin.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, {
    input: { purchaseOrderId: po.id, locationId: w.location.id, idempotencyKey: `HT-IN-${stamp()}`, lines: JSON.stringify([{ purchaseOrderLineId: po.line.id, receivedQuantity: quantity, enteredUnitCost: 700, rateUom: 'PC' }]) },
  });

  it('holds free stock first, the rest waits with a purchase need; same rate; a double click counts once', async () => {
    const w = await h.world(admin, { stock: 8 });
    const order = await w.directOrder({ qty: 5 });
    const before = await lineOf(order.id);
    const key = `HT-INC-${stamp()}`;
    const first = await change(manager, INCREASE, before.id, 12, { idempotencyKey: key });
    expect(first.errors).toBeUndefined();
    const again = await change(manager, INCREASE, before.id, 12, { idempotencyKey: key });
    expect(again.data.increaseOrderLine).toMatchObject({ repeated: true, toQuantity: 12 });
    const line = await lineOf(order.id);
    expect(line).toMatchObject({ orderedQuantity: 12, reservedQuantity: 8, backorderedQuantity: 4 });
    expect(Number(line.grossLineTotal)).toBeCloseTo(Number(before.grossLineTotal) * 12 / 5, 1);
    const row = (await w.order(order.id))!;
    expect(Number(row.totalAmount)).toBe(Number(line.grossLineTotal));
    expect((row.lines as any[])[0].qty).toBe(12);
    expect((await demandsOf(order.id)).map((d) => [d.status, d.quantity])).toEqual([['open', 4]]);
    await expectDemandsAgree(h, { salesOrderId: order.id });
    await expectStockBooksAgree(h, w.product.id);
    expect(await h.prisma.notification.count({ where: { entityId: order.id, title: 'Order line increased', targetRole: 'owner' } })).toBe(1);
  });

  it('a line already on a PO: only the extra is still to order, and receipts fill the whole line', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 10 });
    const [need] = await demandsOf(order.id);
    const po = await buy(need.id);
    expect(await increase(order.id, 16)).toMatchObject({ toOrderText: expect.stringContaining('6'), onPurchaseOrderText: '' });
    const demands = await demandsOf(order.id);
    expect(demands.map((d) => [d.status, d.quantity, d.orderedQuantity])).toEqual([['open', 16, 10]]);
    await expectDemandsAgree(h, { salesOrderId: order.id });
    const po2 = await buy(need.id);
    expect(po2.line.orderedQuantity).toBe(6);
    await receive(w, po, 10); await receive(w, po2, 6);
    expect(await lineOf(order.id)).toMatchObject({ orderedQuantity: 16, reservedQuantity: 16, backorderedQuantity: 0 });
    await expectStockBooksAgree(h, w.product.id);
  });

  it('reduced and increased again: the goods on the PO are used, nothing is bought twice', async () => {
    const w = await h.world(admin, { stock: 0 });
    const order = await w.directOrder({ qty: 10 });
    await buy((await demandsOf(order.id))[0].id);
    await change(manager, REDUCE, (await lineOf(order.id)).id, 6);
    expect(await increase(order.id, 12)).toMatchObject({ onPurchaseOrderText: expect.stringContaining('4'), toOrderText: expect.stringContaining('2') });
    expect((await demandsOf(order.id)).map((d) => [d.status, d.quantity, d.orderedQuantity])).toEqual([['open', 12, 10]]);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('the waiting part was dropped by a reduce but is still on its PO: increasing takes it back', async () => {
    const w = await h.world(admin, { stock: 4 });
    const order = await w.directOrder({ qty: 10 });
    await buy((await demandsOf(order.id))[0].id);
    await change(manager, REDUCE, (await lineOf(order.id)).id, 4);
    expect(await increase(order.id, 10)).toMatchObject({ onPurchaseOrderText: expect.stringContaining('6'), toOrderText: '' });
    expect(await lineOf(order.id)).toMatchObject({ orderedQuantity: 10, reservedQuantity: 4, backorderedQuantity: 6 });
    expect((await demandsOf(order.id)).map((d) => [d.status, d.quantity, d.orderedQuantity])).toEqual([['ordered', 6, 6]]);
    await expectDemandsAgree(h, { salesOrderId: order.id });
  });

  it('a quote order: a quote sync keeps the change, and reducing back offers nothing extra', async () => {
    const w = await h.world(admin, { stock: 20 });
    const quote = await w.createQuote([w.line({ qty: 5 })]);
    const order = await w.convertQuote(quote.id);
    await increase(order.id, 9);
    await h.prisma.$transaction((tx) => syncSalesOrderLinesForQuoteTx(tx, quote.id));
    expect(await lineOf(order.id)).toMatchObject({ orderedQuantity: 9, reservedQuantity: 9 });
    expect((await w.quoteFulfillment(quote.id)).lines[0].remaining).toBe(0);
    await change(manager, REDUCE, (await lineOf(order.id)).id, 5);
    expect((await w.quoteFulfillment(quote.id)).lines[0]).toMatchObject({ ordered: 5, remaining: 0 });
    await change(manager, REDUCE, (await lineOf(order.id)).id, 3);
    expect((await w.quoteFulfillment(quote.id)).lines[0]).toMatchObject({ ordered: 3, remaining: 2 });
  });

  it('money: a paid cash order has a balance again', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 2 });
    const total = Number((await w.order(order.id))!.totalAmount);
    await admin.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: order.id, amount: total, paymentMode: 'cash', idempotencyKey: `HT-IP-${stamp()}` } });
    expect((await w.order(order.id))!.paymentStatus).toBe('paid');
    await increase(order.id, 3);
    const money = (await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id: order.id })).orderMoney;
    expect(Number(money.balance)).toBeCloseTo(total / 2, 1);
    expect((await w.order(order.id))!.paymentStatus).not.toBe('paid');
  });

  it('part sent and billed: the extra is billed at the same rate, and the invoices add up to the order', async () => {
    const w = await h.world(admin, { stock: 3 });
    const order = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    const { challan } = await w.ship(order.id);
    const one = await w.invoice(order.id, challan.id);
    await w.receiveGoods({ qty: 10 });
    await increase(order.id, 8);
    const second = await w.ship(order.id);
    const two = await w.invoice(order.id, second.challan.id);
    const rows = await h.prisma.salesInvoice.findMany({ where: { id: { in: [one.id, two.id] } } });
    const billed = rows.reduce((sum, row) => sum + Number(row.totalAmount), 0);
    expect(billed).toBeCloseTo(Number((await w.order(order.id))!.totalAmount), 1);
    // Everything has left now.
    expect((await change(manager, INCREASE, (await lineOf(order.id)).id, 9)).errors?.[0]?.message).toMatch(/already left/);
  });

  it('is refused: over the credit limit, not more than now, a fraction, no reason, a salesperson, a cancelled order; nothing changes', async () => {
    const w = await h.world(admin, { stock: 20 });
    const order = await w.directOrder({ qty: 2, paymentMode: 'credit' });
    const line = await lineOf(order.id);
    const total = Number((await w.order(order.id))!.totalAmount);
    await admin.gql(`mutation($id: ID!, $input: CustomerCreditProfileInput!) { updateCustomerCreditProfile(customerId: $id, input: $input) }`, { id: w.customer.id, input: { creditLimit: Math.ceil(total * 1.6) } });
    expect((await change(manager, INCREASE, line.id, 4)).errors?.[0]?.message).toMatch(/Credit limit exceeded/);
    expect((await change(manager, INCREASE, line.id, 2)).errors?.[0]?.message).toMatch(/more than the ordered 2/);
    expect((await change(manager, INCREASE, line.id, 2.5)).errors?.[0]?.message).toMatch(/whole numbers/);
    expect((await change(manager, INCREASE, line.id, 3, { reason: ' ' })).errors?.[0]?.message).toMatch(/Enter why/);
    expect((await change(sales, INCREASE, line.id, 3)).errors?.length).toBeGreaterThan(0);
    expect(await lineOf(order.id)).toMatchObject({ orderedQuantity: 2, reservedQuantity: 2 });
    expect(Number((await w.order(order.id))!.totalAmount)).toBe(total);
    expect((await change(manager, INCREASE, line.id, 3)).errors).toBeUndefined();
    await w.cancelOrder(order.id);
    expect((await change(manager, INCREASE, line.id, 5)).errors?.[0]?.message).toMatch(/cancelled/);
    await expectStockBooksAgree(h, w.product.id);
  });
});
