/**
 * How the shop runs credit orders: a Credit tag, a place in the credit list, and dispatch. No payment, advance
 * or invoice is taken on them and they are in no money figure. Cash orders beside them are not touched, money
 * that was already recorded never drops out, and Settings can turn the tracking on.
 */
import { Harness, Session, World, stamp } from '../harness';
import { createUser, loginAs, paise, returnOk } from '../money-support';

const DIRECT = `mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`;
const LEDGER = `query($id: ID!) { customerLedger(customerId: $id) }`;

describe('credit orders carry no money', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); await h.creditMoney(false); admin = await h.as('admin'); });
  afterEach(async () => { await h.creditMoney(false); });
  afterAll(async () => { await h.creditMoney(true); await h.close(); });

  const said = (reply: { errors?: any[] }) => String(reply.errors?.[0]?.message || '');
  const make = (w: World, qty: number, paymentMode: 'cash' | 'credit', extra: Record<string, any> = {}) => admin.gqlRaw(DIRECT, { input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode, idempotencyKey: `HT-CR-${stamp()}`, lines: JSON.stringify([w.line({ qty })]), ...extra } });
  const order = async (w: World, qty: number, paymentMode: 'cash' | 'credit', extra: Record<string, any> = {}) => { const reply = await make(w, qty, paymentMode, extra); if (reply.errors) throw new Error(said(reply)); return reply.data.createDirectSalesOrder; };
  const money = async (id: string) => (await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id })).orderMoney;
  const advance = async (w: World, amount: number) => (await admin.gql(`mutation($input: CustomerAdvanceInput!) { takeCustomerAdvance(input: $input) }`, { input: { customerId: w.customer.id, amount, paymentMode: 'cash', idempotencyKey: `HT-CA-${stamp()}` } })).takeCustomerAdvance.payment;
  const ledger = async (w: World) => (await admin.gql(LEDGER, { id: w.customer.id })).customerLedger;
  const month = async (w: World) => { const view = (await admin.gql(`query($search: String) { customerMonths(search: $search, take: 5) }`, { search: w.customer.name })).customerMonths; return { view, row: view.rows.find((row: any) => row.customerId === w.customer.id) }; };
  const account = async (w: World) => (await admin.gql(`query($search: String) { receivablesDashboard(search: $search) }`, { search: w.customer.name })).receivablesDashboard.accounts[0];
  const sent = async (w: World, id: string) => { const { challan } = await w.ship(id) as any; await w.deliver(challan.id); return { challan, dispatchLine: await h.prisma.dispatchLine.findFirstOrThrow({ where: { challanId: challan.id } }) }; };

  it('is in no money figure before or after the goods go, while the cash order beside it is', async () => {
    const w = await h.world(admin, { stock: 20 });
    const credit = await order(w, 3, 'credit');
    expect(credit.paymentStatus).toBe('credit');
    const cash = await order(w, 1, 'cash');
    const cashTotal = Number(cash.totalAmount);
    const same = async () => {
      expect(await money(credit.id)).toMatchObject({ tracked: false, balance: 0, received: 0, extraPaid: 0, moneyStatus: 'credit', canRecordPayment: false, canRemind: false, advanceHeld: null });
      const read = await ledger(w);
      expect(read.entries.map((row: any) => row.orderNumber)).toEqual([cash.orderNumber]);
      expect(read).toMatchObject({ closingBalance: cashTotal, totals: { ordered: cashTotal }, creditOrders: { count: 1, value: Number(credit.totalAmount) } });
      expect((await month(w)).row).toMatchObject({ closing: cashTotal, ordered: cashTotal, orders: 1, sentDue: 0 });
      const page = (await admin.gql(`query($id: ID!) { customerPage(id: $id) }`, { id: w.customer.id })).customerPage;
      expect(page.money).toMatchObject({ toPay: cashTotal, orderCount: 1 });
    };
    await same();
    const { challan, dispatchLine } = await sent(w, credit.id);
    await same();
    expect((await account(w))?.sentDue || 0).toBe(0);
    expect((await admin.gql(`query($id: ID!) { dispatchChallan(id: $id) }`, { id: challan.id })).dispatchChallan.stillToPay).toBeUndefined();
    // Nothing left to send and nothing to collect: the order is done.
    expect((await admin.gql(`query($ids: [ID!]!) { orderNextSteps(orderIds: $ids) }`, { ids: [credit.id] })).orderNextSteps[0]).toMatchObject({ action: 'done' });
    // Goods coming back are followed as stock, and do not lower what the customer owes on the cash order.
    await returnOk(w, { dispatchLine, challanId: challan.id, salesOrderId: credit.id, qty: 1, refundMode: 'none' });
    await same();
  });

  it('refuses payments, advances and invoices on it, and says why', async () => {
    const w = await h.world(admin, { stock: 20 });
    const receipt = await advance(w, 500);
    const credit = await order(w, 2, 'credit');
    const no = /is a credit order/;
    expect(said(await admin.gqlRaw(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: credit.id, amount: 10, paymentMode: 'cash', idempotencyKey: `HT-CP-${stamp()}` } }))).toMatch(no);
    expect(said(await admin.gqlRaw(`mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: w.customer.id, salesOrderId: credit.id, amount: 10, paymentMode: 'cash', idempotencyKey: `HT-CP-${stamp()}` } }))).toMatch(no);
    expect(said(await admin.gqlRaw(`mutation($id: ID!, $k: String!) { useAdvanceOnOrder(salesOrderId: $id, amount: 10, idempotencyKey: $k) }`, { id: credit.id, k: `HT-CU-${stamp()}` }))).toMatch(no);
    expect(said(await admin.gqlRaw(`mutation($p: ID!, $o: ID!) { moveReceiptToOrder(paymentId: $p, salesOrderId: $o, reason: "Wrong order") }`, { p: receipt.id, o: credit.id }))).toMatch(no);
    const before = await h.prisma.salesOrder.count({ where: { customerId: w.customer.id } });
    expect(said(await make(w, 1, 'credit', { useAdvance: 100 }))).toMatch(no);
    expect(await h.prisma.salesOrder.count({ where: { customerId: w.customer.id } })).toBe(before);
    const { challan, dispatchLine } = await sent(w, credit.id);
    expect(said(await admin.gqlRaw(`mutation($input: IssueSalesInvoiceInput!) { issueSalesInvoice(input: $input) }`, { input: { salesOrderId: credit.id, dispatchLineIds: [dispatchLine.id], idempotencyKey: `HT-CI-${stamp()}` } }))).toMatch(no);
    expect(challan.id).toBeTruthy();
    const queue = (await admin.gql(`query { invoiceableOrders(take: 300) }`)).invoiceableOrders;
    expect(queue.some((row: any) => row.salesOrderId === credit.id)).toBe(false);
    // The advance is whole and still the customer's.
    expect((await ledger(w))).toMatchObject({ closingBalance: -500, advance: { available: 500, waiting: 0 } });
  });

  it('the advance goes to a cash order, never to the credit one', async () => {
    const w = await h.world(admin, { stock: 20 });
    await advance(w, 700);
    await order(w, 5, 'credit');
    const cash = await order(w, 1, 'cash', { useAdvance: 300 });
    expect(paise((await money(cash.id)).balance)).toBe(paise(cash.totalAmount) - 30000);
    const read = await ledger(w);
    expect(paise(read.closingBalance)).toBe(paise(cash.totalAmount) - 70000);
    expect(paise((await month(w)).row.closing)).toBe(paise(read.closingBalance));
  });

  it('a credit limit cannot fill up, but a stop on new credit still stops it', async () => {
    const w = await h.world(admin, { stock: 20 });
    await h.prisma.customerCreditProfile.create({ data: { id: `HT-CP-${stamp()}`, customerId: w.customer.id, creditLimit: 1, updatedAt: new Date() } });
    await order(w, 2, 'credit');
    await h.prisma.customerCreditProfile.update({ where: { customerId: w.customer.id }, data: { creditHold: true, holdReason: 'Stopped by the owner' } });
    expect(said(await make(w, 1, 'credit'))).toMatch(/Stopped by the owner/);
  });

  it('the credit list shows the order, its value and where the goods are, with no money columns', async () => {
    const w = await h.world(admin, { stock: 20 });
    const credit = await order(w, 2, 'credit');
    const cash = await order(w, 1, 'cash');
    await sent(w, credit.id);
    const report = (await admin.gql(`query($f: OwnerReportFilters) { ownerReport(kind: "credit-orders", filters: $f) }`, { f: { preset: 'all', search: credit.orderNumber, due: 'outstanding' } })).ownerReport;
    expect(report.moneyTracked).toBe(false);
    expect(report.table.rows).toHaveLength(1);
    expect(report.table.rows[0]).toMatchObject({ number: credit.orderNumber, dispatch: 'Delivered', value: Number(credit.totalAmount), sentValue: Number(credit.totalAmount) });
    expect(report.kpis.map((row: any) => row.key)).toEqual(['n', 'value', 'gone', 'left']);
    expect(report.table.columns.map((column: any) => column.key).filter((key: string) => ['invoiced', 'received', 'sentDue', 'outstanding', 'due', 'late'].includes(key))).toEqual([]);
    // The order list: the credit order is in the value, not in what is to pay.
    const tower = (await admin.gql(`query($s: String) { salesOrderControlTower(search: $s) }`, { s: w.customer.name })).salesOrderControlTower;
    const own = tower.items.filter((row: any) => row.customer?.id === w.customer.id);
    expect(own.find((row: any) => row.id === credit.id)).toMatchObject({ moneyTracked: false, balanceDue: 0 });
    expect(own.find((row: any) => row.id === cash.id)).toMatchObject({ moneyTracked: true, balanceDue: Number(cash.totalAmount) });
    expect(tower.summary).toMatchObject({ balanceValue: Number(cash.totalAmount), creditOnlyValue: Number(credit.totalAmount) });
  });

  it('money already recorded on a credit order stays in the books, and Settings turns the tracking on', async () => {
    const w = await h.world(admin, { stock: 20 });
    await h.creditMoney(true);
    const old = await order(w, 2, 'credit');
    const oldTotal = Number(old.totalAmount);
    await admin.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: old.id, amount: 100, paymentMode: 'cash', idempotencyKey: `HT-CP-${stamp()}` } });
    const plain = await order(w, 1, 'credit');
    const plainTotal = Number(plain.totalAmount);
    const on = await ledger(w);
    expect(paise(on.closingBalance)).toBe(paise(oldTotal) + paise(plainTotal) - 10000);
    expect(on.creditOrders).toEqual({ count: 0, value: 0 });
    await h.creditMoney(false);
    const off = await ledger(w);
    expect(paise(off.closingBalance)).toBe(paise(oldTotal) - 10000);
    expect(off.creditOrders).toEqual({ count: 1, value: plainTotal });
    expect(paise((await month(w)).row.closing)).toBe(paise(off.closingBalance));
    expect((await money(old.id))).toMatchObject({ tracked: true, received: 100, canRecordPayment: true });
  });

  it('an order that was in the books stays there: a wrong receipt or invoice is cancelled and made again', async () => {
    const w = await h.world(admin, { stock: 20 });
    await h.creditMoney(true);
    const old = await order(w, 2, 'credit');
    const total = Number(old.totalAmount);
    const pay = (amount: number) => admin.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: old.id, amount, paymentMode: 'cash', idempotencyKey: `HT-CP-${stamp()}` } });
    await pay(100);
    await h.creditMoney(false);
    const receipt = await h.prisma.customerPayment.findFirstOrThrow({ where: { salesOrderId: old.id } });
    await admin.gql(`mutation($id: ID!, $r: String) { voidCustomerPayment(id: $id, reason: $r) }`, { id: receipt.id, r: 'Wrong amount' });
    expect(paise((await ledger(w)).closingBalance)).toBe(paise(total));
    await pay(90);
    expect(paise((await ledger(w)).closingBalance)).toBe(paise(total) - 9000);

    const { dispatchLine } = await sent(w, old.id);
    const invoice = async () => (await admin.gql(`mutation($input: IssueSalesInvoiceInput!) { issueSalesInvoice(input: $input) }`, { input: { salesOrderId: old.id, dispatchLineIds: [dispatchLine.id], idempotencyKey: `HT-CI-${stamp()}` } })).issueSalesInvoice;
    const first = await invoice();
    await admin.gql(`mutation($id: ID!, $r: String!) { voidSalesInvoice(id: $id, reason: $r) }`, { id: first.id, r: 'Wrong name' });
    await invoice();
    expect(paise((await ledger(w)).closingBalance)).toBe(paise(total) - 9000);
    expect(paise((await month(w)).row.closing)).toBe(paise(total) - 9000);
  });

  it('money a driver still brings for one is kept as an advance once they agree, and waits for the office', async () => {
    const w = await h.world(admin, { stock: 20 });
    const keeper = await createUser(h, admin, 'inventory_manager');
    await h.prisma.user.update({ where: { id: keeper.id }, data: { permissionOverrides: { 'dispatch.manage': true } } });
    const godown = await loginAs(h, keeper.email, keeper.password);
    const credit = await order(w, 1, 'credit');
    const { challan } = await w.ship(credit.id) as any;
    const close = (keepOnAccount: boolean) => godown.gqlRaw(`mutation($ids: [ID!]!, $proof: ConfirmDeliveryInput!, $money: [DoorMoneyInput!]) { confirmDeliveries(ids: $ids, proof: $proof, money: $money) }`, { ids: [challan.id], proof: { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true }, money: [{ forId: challan.id, amount: 500, paymentMode: 'cash', keepOnAccount }] });
    expect(said(await close(false))).toMatch(/is a credit order, so no money is asked for on it/);
    expect(said(await close(true))).toBe('');
    expect((await h.prisma.dispatchChallan.findUniqueOrThrow({ where: { id: challan.id } })).status).toBe('delivered');
    expect(await h.prisma.paymentRequest.findFirstOrThrow({ where: { customerId: w.customer.id } })).toMatchObject({ status: 'waiting', salesOrderId: null });
    expect((await ledger(w)).advance).toEqual({ available: 0, waiting: 500 });
  });

  it('cash that waited on a credit order when the tracking went off lands as an advance, with a true note', async () => {
    const w = await h.world(admin, { stock: 20 });
    const sales = await h.as('sales'); w.ownerId = sales.userId;
    await h.creditMoney(true);
    const credit = await order(w, 1, 'credit');
    await sales.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: credit.id, amount: 200, paymentMode: 'cash', idempotencyKey: `HT-CP-${stamp()}` } });
    const request = await h.prisma.paymentRequest.findFirstOrThrow({ where: { salesOrderId: credit.id } });
    await h.creditMoney(false);
    expect(said(await admin.gqlRaw(`mutation($id: ID!) { confirmCash(id: $id) }`, { id: request.id }))).toMatch(/is a credit order/);
    await admin.gql(`mutation($id: ID!, $k: Boolean) { confirmCash(id: $id, keepOnAccount: $k) }`, { id: request.id, k: true });
    const payment = await h.prisma.customerPayment.findFirstOrThrow({ where: { customerId: w.customer.id } });
    expect(payment).toMatchObject({ salesOrderId: null });
    expect(payment.notes).toMatch(/is a credit order/);
    expect((await ledger(w))).toMatchObject({ closingBalance: -200, advance: { available: 200, waiting: 0 } });
  });
});
