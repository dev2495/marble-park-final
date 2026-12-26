/**
 * Totals say what the rows say, and people see only what is theirs: a cancelled order is no sale and owes nothing,
 * money paid back is not money received, no payment goes on a cancelled order, and visitors' numbers stay with sales.
 */
import { Harness, Session, stamp, World } from '../harness';
import { delivered, paise } from '../money-support';
import { startOfIndiaMonth } from '../../src/modules/common/india-time';

const TOWER = `query($s: String, $f: String) { salesOrderControlTower(search: $s, fulfillmentStatus: $f, take: 100) }`;

describe('true totals and access', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.creditMoney(true); await h.close(); });

  const said = (reply: { errors?: any[] }) => String(reply.errors?.[0]?.message || '');
  const book = async (w: World, tab?: string) => (await admin.gql(TOWER, { s: w.customer.name, f: tab })).salesOrderControlTower;
  const pay = (w: World, salesOrderId: string, extra: Record<string, any> = {}, who = admin) => who.gqlRaw(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, salesOrderId, amount: 100, paymentMode: 'cash', idempotencyKey: `HT-TT-${stamp()}`, ...extra } });
  const refund = (id: string) => admin.gql(`mutation($id: ID!, $reason: String!) { refundOrderAdvance(paymentId: $id, reason: $reason) }`, { id, reason: 'Paid back in cash' });

  it('the order book: value and balance due leave cancelled orders out and equal the rows', async () => {
    const w = await h.world(admin, { stock: 40 });
    const open = await w.directOrder({ qty: 2, advance: 500 });
    const paid = await w.directOrder({ qty: 1 });
    const gone = await w.directOrder({ qty: 5 });
    await pay(w, paid.id, { amount: Number(paid.totalAmount) });
    await w.cancelOrder(gone.id);
    const all = await book(w);
    expect(all.summary).toMatchObject({ orders: 3, cancelledOrders: 1, totalValue: Number(open.totalAmount) + Number(paid.totalAmount), balanceValue: Number(open.totalAmount) - 500, creditOnlyValue: 0 });
    expect(paise(all.summary.balanceValue)).toBe(all.items.reduce((sum: number, row: any) => sum + paise(row.balanceDue), 0));
    const cancelled = await book(w, 'cancelled');
    expect(cancelled.summary).toMatchObject({ orders: 1, cancelledOrders: 0, totalValue: Number(gone.totalAmount), balanceValue: 0 });
  });

  it('goods returned before billing lower the balance due in the total as they do on the row', async () => {
    const w = await h.world(admin, { stock: 20 });
    const { order, challan } = await delivered(w, { qty: 4 }) as any;
    const before = (await book(w)).summary.balanceValue;
    await w.returnGoods({ challanId: challan.id, salesOrderId: order.id, qty: 1, refundMode: 'none' });
    const after = await book(w);
    expect(after.summary.balanceValue).toBeLessThan(before);
    expect(paise(after.summary.balanceValue)).toBe(after.items.reduce((sum: number, row: any) => sum + paise(row.balanceDue), 0));
  });

  it('a credit order part sent, billed and paid still owes the rest, in the total and on the customer page', async () => {
    const w = await h.world(admin, { stock: 2 });
    const order = await w.directOrder({ qty: 5, paymentMode: 'credit' });
    const { challan } = await w.ship(order.id); await w.deliver(challan.id);
    const invoice = await w.invoice(order.id, challan.id);
    await w.receipt({ amount: Number(invoice.totalAmount), salesInvoiceId: invoice.id });
    expect((await w.order(order.id))!.paymentStatus).toBe('paid');
    const rest = Number(order.totalAmount) - Number(invoice.totalAmount);
    expect(rest).toBeGreaterThan(0);
    for (const on of [true, false]) {
      await h.creditMoney(on);
      const all = await book(w);
      expect([on, all.items[0].balanceDue, all.summary.balanceValue, all.summary.creditOnlyValue]).toEqual([on, rest, rest, 0]);
      expect((await admin.gql(`query($id: ID!) { customerPage(id: $id) }`, { id: w.customer.id })).customerPage.money).toMatchObject({ toPay: rest, orderCount: 1 });
    }
    await h.creditMoney(true);
  });

  it('a cancelled credit order is not counted as a credit order without money', async () => {
    const w = await h.world(admin, { stock: 20 });
    await h.creditMoney(false);
    try {
      const kept = await w.directOrder({ qty: 1, paymentMode: 'credit' });
      const gone = await w.directOrder({ qty: 2, paymentMode: 'credit' });
      await w.cancelOrder(gone.id);
      expect((await book(w)).summary).toMatchObject({ totalValue: Number(kept.totalAmount), balanceValue: 0, creditOnlyValue: Number(kept.totalAmount) });
      expect((await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id: kept.id })).orderMoney).toMatchObject({ tracked: false, balance: 0, ledgerBalance: 0 });
    } finally { await h.creditMoney(true); }
  });

  it('order bookings leave cancelled orders out, and a salesperson gets only their own', async () => {
    const stats = async (who: Session) => (await who.gql(`{ salesOrderStats(range: "this_month") }`)).salesOrderStats;
    const sales = await h.as('sales');
    const w = await h.world(admin, { stock: 20 });
    w.ownerId = admin.userId;
    const [all, mine] = [await stats(admin), await stats(sales)];
    const order = await w.directOrder({ qty: 3 });
    const now = await stats(admin);
    expect(now.totalOrders).toBe(all.totalOrders + 1);
    expect(paise(now.totalValue) - paise(all.totalValue)).toBe(paise(order.totalAmount));
    expect(await stats(sales)).toEqual(mine);
    expect(mine.totalOrders).toBeLessThan(now.totalOrders);
    // An order made a minute before this month began in India belongs to the month before; one made as it began is in.
    const first = startOfIndiaMonth().getTime();
    await h.prisma.salesOrder.update({ where: { id: order.id }, data: { createdAt: new Date(first - 60000) } });
    expect(await stats(admin)).toEqual(all);
    await h.prisma.salesOrder.update({ where: { id: order.id }, data: { createdAt: new Date(first) } });
    expect((await stats(admin)).totalOrders).toBe(all.totalOrders + 1);
    await w.cancelOrder(order.id);
    expect(await stats(admin)).toEqual(all);
  });

  it('no payment goes on a cancelled order, also not one that would wait for the office', async () => {
    const w = await h.world(admin, { stock: 20 });
    const order = await w.directOrder({ qty: 1 });
    await w.cancelOrder(order.id);
    expect(said(await pay(w, order.id))).toMatch(/is cancelled\. Nothing is due on it/);
    // The same through the door for payments that wait (a salesperson's cash).
    const requests: any = h.app.get((await import('../../src/modules/receivables/payment-requests.service')).PaymentRequestsService, { strict: false });
    const sales = await h.as('sales');
    await expect(h.prisma.$transaction((tx: any) => requests.takeTx(tx, { customerId: w.customer.id, salesOrderId: order.id, amount: 100, paymentMode: 'cash', idempotencyKey: `HT-TT-${stamp()}` }, sales.userId))).rejects.toThrow(/is cancelled/);
    // Nor through a bill that was cancelled.
    const billed = await delivered(w, { qty: 1 });
    const bill = await w.invoice(billed.order.id, billed.challan.id);
    await admin.gql(`mutation($id: ID!, $reason: String!) { voidSalesInvoice(id: $id, reason: $reason) }`, { id: bill.id, reason: 'Wrong bill' });
    await expect(h.prisma.$transaction((tx: any) => requests.takeTx(tx, { customerId: w.customer.id, salesInvoiceId: bill.id, amount: 100, paymentMode: 'cash', idempotencyKey: `HT-TT-${stamp()}` }, sales.userId))).rejects.toThrow(/invoice is not open/);
    expect(await h.prisma.customerPayment.count({ where: { customerId: w.customer.id } })).toBe(0);
    expect(await h.prisma.paymentRequest.count({ where: { customerId: w.customer.id } })).toBe(0);
    // Kept on the account it is taken.
    expect((await pay(w, order.id, { salesOrderId: null })).errors).toBeUndefined();
  });

  it('money paid back lowers payments received on the dashboard and in every report', async () => {
    const w = await h.world(admin, { stock: 20 });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const read = async () => {
      const f = { preset: 'custom', from: day, to: day };
      const command = (await admin.gql(`query($f: OwnerReportFilters) { ownerCommandCenter(filters: $f) }`, { f })).ownerCommandCenter;
      const listed = (await admin.gql(`query($f: OwnerReportFilters) { ownerReport(kind: "orders-invoices", filters: $f) }`, { f })).ownerReport;
      const paidOf = (rows: any[]) => paise(rows.find((row) => row.key === 'paid').value);
      const report = async (id: string) => paise((await admin.gql(`query($id: String!, $d: String) { reportingReport(reportId: $id, from: $d, to: $d) }`, { id, d: day })).reportingReport.summary.find((row: any) => row.id === 'collections').current);
      const from = new Date(Date.now() - 86400000).toISOString().slice(0, 10); const to = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const management = paise((await admin.gql(`query($from: String, $to: String) { managementReport(from: $from, to: $to) }`, { from, to })).managementReport.finance.collections);
      return { dashboard: paidOf(command.moreKpis), listed: paidOf(listed.kpis), management, pulse: await report('executive.financial.management.financial.pulse'), ageing: await report('receivables.cash.collections.and.payment.mix') };
    };
    const start = await read();
    const order = await w.directOrder({ qty: 1, advance: 400 });
    const receipt = await h.prisma.customerPayment.findFirstOrThrow({ where: { salesOrderId: order.id } });
    const taken = await read();
    for (const key of Object.keys(start) as Array<keyof typeof start>) expect([key, taken[key] - start[key]]).toEqual([key, 40000]);
    await w.cancelOrder(order.id);
    await refund(receipt.id);
    expect(await read()).toEqual(start);
    expect(start.dashboard).toBe(start.listed);
  });

  it('walk-ins are for the people who serve visitors; dispatch and stock users are refused', async () => {
    const LIST = `{ showroomWalkIns }`;
    for (const role of ['dispatch_ops', 'inventory_manager']) {
      const who = await h.as(role);
      expect((await who.gqlRaw(LIST)).errors?.length).toBeTruthy();
      expect((await who.gqlRaw(`mutation { startWalkInQuote(visitId: "none") }`)).errors?.[0].message).toMatch(/restricted/);
      expect((await who.gqlRaw(`mutation { setWalkInStatus(visitId: "none", status: "closed") }`)).errors?.[0].message).toMatch(/restricted/);
    }
    for (const role of ['sales', 'sales_manager', 'office_staff', 'owner']) expect(Array.isArray((await (await h.as(role)).gql(LIST)).showroomWalkIns)).toBe(true);
  });

  it('a draft return of a credit order without money keeps no refund amount', async () => {
    const w = await h.world(admin, { stock: 20 });
    await h.creditMoney(false);
    try {
      const order = await w.directOrder({ qty: 2, paymentMode: 'credit' });
      const { challan } = await w.ship(order.id); await w.deliver(challan.id);
      const line = await h.prisma.dispatchLine.findFirstOrThrow({ where: { challanId: challan.id } });
      const back = (refundAmount: number) => admin.gqlRaw(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: { salesOrderId: order.id, challanId: challan.id, customerId: w.customer.id, reason: 'Harness return', refundMode: 'refund', refundAmount, receive: false, idempotencyKey: `HT-TT-${stamp()}`, lines: JSON.stringify([{ dispatchLineId: line.id, productId: line.productId, sku: w.product.sku, name: w.product.name, quantity: 1, disposition: 'resell' }]) } });
      expect(said(await back(50))).toMatch(/is a credit order, so nothing is refunded on it/);
      expect((await back(0)).errors).toBeUndefined();
    } finally { await h.creditMoney(true); }
  });

  it('an exported file never runs a name as a formula', async () => {
    const { sheetCell } = await import('../../src/modules/common/sheet-cell');
    expect([sheetCell('=1+1'), sheetCell('@x'), sheetCell(-5), sheetCell('A "b"'), sheetCell(null)]).toEqual([`"'=1+1"`, `"'@x"`, '"-5"', '"A ""b"""', '""']);
  });
});
