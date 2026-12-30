/**
 * Cash entered by someone who may not confirm it waits for the office, on every path. While it waits it
 * is not a payment: it never touches money due, statements, reports, receipts or the order's status.
 */
import { Harness, Session, World, stamp } from '../harness';
import { assertLedger, createUser, dashboardKpis, isRefused, loginAs, paise } from '../money-support';
import { loadOrderMoney } from '../../src/modules/receivables/order-money';
import { NotificationsWorker } from '../../src/modules/notifications/notifications.worker';

const PAY = `mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`;
const ACCOUNT = `mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`;
const CONFIRM = `mutation($id: ID!, $keep: Boolean) { confirmCash(id: $id, keepOnAccount: $keep) }`;
const REFUSE = `mutation($id: ID!, $reason: String!) { cashNotReceived(id: $id, reason: $reason) }`;
const WITHDRAW = `mutation($id: ID!) { withdrawCash(id: $id) }`;
const WAITING = `query($order: ID, $customer: ID) { cashWaiting(salesOrderId: $order, customerId: $customer) }`;

describe('cash waits for the office', () => {
  let h: Harness; let admin: Session; let sales: Session; let manager: Session; let office: Session;
  beforeAll(async () => {
    h = await Harness.boot();
    admin = await h.as('admin'); sales = await h.as('sales'); manager = await h.as('sales_manager'); office = await h.as('office_staff');
  });
  afterAll(async () => { await h.close(); });

  const said = (r: { errors?: any[] }) => String(r.errors?.[0]?.message || '');
  const total = async (id: string) => Number((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id } })).totalAmount);
  const orderMoney = async (id: string, s = admin) => (await s.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id })).orderMoney;
  const pay = (s: Session, salesOrderId: string, amount: number, extra: Record<string, any> = {}) => s.gqlRaw(PAY, { input: { salesOrderId, amount, paymentMode: 'cash', idempotencyKey: `HT-CC-${stamp()}`, ...extra } });
  const confirm = (s: Session, id: string, keep?: boolean) => s.gqlRaw(CONFIRM, { id, keep });
  const requests = (where: any) => h.prisma.paymentRequest.findMany({ where, orderBy: { requestedAt: 'asc' } });
  const payments = (salesOrderId: string) => h.prisma.customerPayment.findMany({ where: { salesOrderId }, orderBy: { createdAt: 'asc' } });
  /** A world whose orders belong to the salesperson. */
  const mine = async (stock = 10) => { const w = await h.world(admin, { stock }); w.ownerId = sales.userId; return w; };
  const asSalesWorld = async (qty = 2) => { const w = await mine(); const order = await w.directOrder({ qty }); return { w, order, bill: await total(order.id) }; };

  it('cash from sales waits: nothing counts it until the office confirms, then it counts once, dated then', async () => {
    const { w, order, bill } = await asSalesWorld();
    const before = await dashboardKpis(admin);
    const key = `HT-CC-${stamp()}`;
    const first = await pay(sales, order.id, 500, { idempotencyKey: key });
    expect(first.errors).toBeUndefined();
    const reply = first.data.recordOrderPayment;
    expect(reply.payment).toBeNull();
    expect(reply.request).toMatchObject({ status: 'waiting', amount: 500 });
    const again = await pay(sales, order.id, 500, { idempotencyKey: key }); // a double press
    expect(again.data.recordOrderPayment.request.id).toBe(reply.request.id);
    expect(said(await pay(sales, order.id, 400, { idempotencyKey: key }))).toMatch(/already entered/);

    expect(await payments(order.id)).toHaveLength(0);
    let m = await orderMoney(order.id);
    expect(m).toMatchObject({ received: 0, balance: bill, paymentStatus: 'pending_cash' });
    expect(m.cashWaiting).toEqual([expect.objectContaining({ id: reply.request.id, amount: 500, status: 'waiting' })]);
    expect(Number((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: order.id } })).advanceAmount)).toBe(0);
    expect(await dashboardKpis(admin)).toMatchObject({ currentMonthReceipts: before.currentMonthReceipts });
    expect((await assertLedger(h, admin, w.customer.id)).ledger).toBe(0);
    // More than what is still due, counting what already waits, is refused.
    expect(said(await pay(sales, order.id, bill - 499))).toMatch(/already waiting/);

    const done = await confirm(office, reply.request.id);
    expect(done.errors).toBeUndefined();
    const [receipt] = await payments(order.id);
    expect(Number(receipt.amount)).toBe(500);
    expect(Date.now() - receipt.receivedAt.getTime()).toBeLessThan(60000);
    expect(receipt.createdBy).toBe(office.userId);
    expect(receipt.metadata).toMatchObject({ cashRequest: { requestId: reply.request.id, takenBy: sales.userId } });
    expect(done.data.confirmCash.payment.receiptNumber).toBe(receipt.receiptNumber);
    m = await orderMoney(order.id);
    expect(m).toMatchObject({ received: 500, balance: bill - 500, paymentStatus: 'advance', cashWaiting: [] });
    const row = (await requests({ id: reply.request.id }))[0];
    expect(row).toMatchObject({ status: 'confirmed', paymentId: receipt.id, decidedBy: office.userId });
    expect((await assertLedger(h, admin, w.customer.id)).ledger).toBe(-500);
    // The key pressed again after confirmation gives the same receipt, not a second one.
    expect((await pay(sales, order.id, 500, { idempotencyKey: key })).data.recordOrderPayment.payment.receiptNumber).toBe(receipt.receiptNumber);
    expect(await payments(order.id)).toHaveLength(1);
  });

  it('two people confirming at the same moment make one receipt; nobody confirms their own', async () => {
    const { order } = await asSalesWorld();
    const id = (await pay(sales, order.id, 300)).data.recordOrderPayment.request.id;
    expect(isRefused((await confirm(sales, id)).errors)).toBe(true);
    expect(isRefused((await confirm(manager, id)).errors)).toBe(true);
    const both = await Promise.all([confirm(office, id), confirm(admin, id)]);
    expect(both.filter((r) => !r.errors)).toHaveLength(1);
    expect(said(both.find((r) => r.errors)!)).toMatch(/already confirmed|same moment/);
    expect(await payments(order.id)).toHaveLength(1);

    // A manager who later gets the right still cannot confirm what they entered.
    const staff = await createUser(h, admin, 'sales_manager');
    const s = await loginAs(h, staff.email, staff.password);
    const own = (await pay(s, order.id, 200)).data.recordOrderPayment.request.id;
    await h.prisma.user.update({ where: { id: staff.id }, data: { permissionOverrides: { 'payments.confirm_cash': true } } });
    expect(said(await confirm(s, own))).toMatch(/someone else/i);
    expect(said(await s.gqlRaw(REFUSE, { id: own, reason: 'Entered twice' }))).toMatch(/withdraw/i);
    // With the right, their own next cash counts at once.
    expect((await pay(s, order.id, 100)).data.recordOrderPayment.payment.receiptNumber).toBeTruthy();
    // With it switched off, an office person can no longer confirm.
    const clerk = await createUser(h, admin, 'office_staff');
    await h.prisma.user.update({ where: { id: clerk.id }, data: { permissionOverrides: { 'payments.confirm_cash': false } } });
    const c = await loginAs(h, clerk.email, clerk.password);
    expect(isRefused((await confirm(c, own)).errors)).toBe(true);
    expect((await pay(c, order.id, 50)).data.recordOrderPayment.request.status).toBe('waiting');
  });

  it('the advance on an order waits too: the order is made, the advance is not counted', async () => {
    const w = await mine(20);
    const line = [w.line({ qty: 2 })];
    const direct = (await manager.gql(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, { input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', advanceAmount: 700, idempotencyKey: stamp(), lines: JSON.stringify(line) } })).createDirectSalesOrder;
    const quote = await w.createQuote(line);
    const f = await w.quoteFulfillment(quote.id);
    const input = { quoteId: quote.id, paymentMode: 'cash', advanceAmount: 600, idempotencyKey: stamp(), lines: JSON.stringify([{ quoteLineId: f.lines[0].id, quantity: 2 }]) };
    const fromQuote = (await manager.gql(`mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`, { input })).createSalesOrderFromQuote;
    await manager.gql(`mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`, { input }); // pressed twice
    for (const [order, amount] of [[direct, 700], [fromQuote, 600]] as const) {
      const row = await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: order.id } });
      expect([Number(row.advanceAmount), row.paymentStatus]).toEqual([0, 'pending_cash']);
      expect(order.advanceWaiting).toBe(amount);
      expect(await payments(order.id)).toHaveLength(0);
      const [request, ...more] = await requests({ salesOrderId: order.id });
      expect(more).toHaveLength(0);
      expect(Number(request.amount)).toBe(amount);
      expect((await confirm(office, request.id)).errors).toBeUndefined();
      const m = await orderMoney(order.id);
      expect([m.advance, m.received, m.paymentStatus]).toEqual([amount, amount, 'advance']); // still reads as the advance
    }
    await assertLedger(h, admin, w.customer.id);
    // Someone who can confirm cash: the advance counts at once, as before.
    const now = await w.directOrder({ qty: 1, advance: 100 });
    expect((await payments(now.id)).map((p) => Number(p.amount))).toEqual([100]);
  });

  it('cash on the customer account from a manager waits, and is on the account after it is confirmed', async () => {
    const w = await mine();
    const r = await manager.gqlRaw(ACCOUNT, { input: { customerId: w.customer.id, paymentMode: 'cash', amount: 900, idempotencyKey: stamp() } });
    expect(r.errors).toBeUndefined();
    const id = r.data.recordCustomerPayment.request.id;
    expect(await h.prisma.customerPayment.count({ where: { customerId: w.customer.id } })).toBe(0);
    const account = async () => (await admin.gql(`query($id: ID!) { customerAccount(customerId: $id) }`, { id: w.customer.id })).customerAccount;
    expect((await account()).cashWaiting).toEqual([expect.objectContaining({ id, amount: 900 })]);
    expect((await confirm(office, id)).errors).toBeUndefined();
    expect((await account()).cashWaiting).toEqual([]);
    expect((await assertLedger(h, admin, w.customer.id)).ledger).toBe(-900);
    expect(isRefused((await sales.gqlRaw(ACCOUNT, { input: { customerId: w.customer.id, paymentMode: 'cash', amount: 1, idempotencyKey: stamp() } })).errors)).toBe(true);
    expect(isRefused((await office.gqlRaw(ACCOUNT, { input: { customerId: w.customer.id, paymentMode: 'cash', amount: 1, idempotencyKey: stamp() } })).errors)).toBe(true);
  });

  it('the balance is smaller when the office confirms: said plainly, and the money is never lost', async () => {
    const { w, order, bill } = await asSalesWorld();
    const id = (await pay(sales, order.id, 1000)).data.recordOrderPayment.request.id;
    expect((await pay(admin, order.id, bill - 400, { paymentMode: 'upi', reference: 'UPI-9' })).errors).toBeUndefined();
    const refused = await confirm(office, id);
    expect(said(refused)).toMatch(/needs only ₹400/);
    expect((await requests({ id }))[0].status).toBe('waiting');
    expect((await confirm(office, id, true)).errors).toBeUndefined();
    expect((await orderMoney(order.id)).balance).toBe(0);
    const all = await h.prisma.customerPayment.findMany({ where: { customerId: w.customer.id, paymentMode: 'cash' } });
    expect(all.map((row) => [row.salesOrderId, Number(row.amount)]).sort()).toEqual([[order.id, 400], [null, 600]].sort());
    expect(paise((await assertLedger(h, admin, w.customer.id)).ledger)).toBe(-paise(bill) - 60000);
  });

  it('an order cancelled while cash waits still shows it, and the cash goes to the customer account', async () => {
    const { w, order } = await asSalesWorld();
    const id = (await pay(sales, order.id, 800)).data.recordOrderPayment.request.id;
    await w.cancelOrder(order.id, 'Customer changed mind');
    expect((await orderMoney(order.id)).cashWaiting).toHaveLength(1);
    const row = (await office.gql(WAITING, { order: order.id })).cashWaiting.rows[0];
    expect(row).toMatchObject({ id, orderCancelled: true, canConfirm: true, canWithdraw: false });
    expect(said(await confirm(office, id))).toMatch(/cancelled/);
    expect((await confirm(office, id, true)).errors).toBeUndefined();
    const [kept] = await h.prisma.customerPayment.findMany({ where: { customerId: w.customer.id } });
    expect([kept.salesOrderId, Number(kept.amount), Number(kept.unappliedAmount)]).toEqual([null, 800, 800]);
    await assertLedger(h, admin, w.customer.id);
  });

  it('the person who took the cash is told when it is confirmed, also on another salesperson\'s order', async () => {
    const w = await h.world(admin, { stock: 5 });
    const order = await w.directOrder({ qty: 1 });
    const manager = await h.as('sales_manager'); const office = await h.as('office_staff');
    const made = (await manager.gql(`mutation($i: OrderPaymentInput!) { recordOrderPayment(input: $i) }`, { i: { salesOrderId: order.id, amount: 100, paymentMode: 'cash', idempotencyKey: stamp() } })).recordOrderPayment;
    await office.gql(`mutation($id: ID!) { confirmCash(id: $id) }`, { id: made.request.id });
    const told = await h.prisma.notification.findMany({ where: { entityId: made.request.id, targetUserId: manager.userId } });
    expect(told.map((row) => row.title)).toEqual(['Cash confirmed: ₹100']);
  });

  it('not received needs a reason and tells the salesperson; the person who asked can withdraw', async () => {
    const { order, bill } = await asSalesWorld();
    const id = (await pay(sales, order.id, 250)).data.recordOrderPayment.request.id;
    expect((await office.gqlRaw(REFUSE, { id, reason: '' })).errors?.length).toBeGreaterThan(0);
    expect((await office.gqlRaw(REFUSE, { id, reason: 'Cash was not handed over' })).errors).toBeUndefined();
    expect((await requests({ id }))[0]).toMatchObject({ status: 'not_received', decisionReason: 'Cash was not handed over', paymentId: null });
    expect(await h.prisma.reasonUse.count({ where: { use: 'cash_not_received', entityId: id, reasonCodeId: { not: null } } })).toBe(1);
    const [told] = await h.prisma.notification.findMany({ where: { targetUserId: sales.userId, entityId: id } });
    expect(told.message).toContain('Cash was not handed over');
    expect(said(await confirm(admin, id))).toMatch(/not received/);
    const m = await orderMoney(order.id, sales);
    expect(m.cashWaiting).toEqual([]);
    expect(m.cashNotReceived).toEqual([expect.objectContaining({ id, reason: 'Cash was not handed over' })]);
    expect(m.balance).toBe(bill);

    const other = (await pay(sales, order.id, 260)).data.recordOrderPayment.request.id;
    expect(said(await admin.gqlRaw(WITHDRAW, { id: other }))).toMatch(/person who entered/);
    expect((await sales.gqlRaw(WITHDRAW, { id: other })).errors).toBeUndefined();
    expect(said(await confirm(office, other))).toMatch(/withdrawn/);
    expect(await payments(order.id)).toHaveLength(0);
  });

  it('lists: a salesperson sees their own, the office sees all, and only on their own orders can sales record', async () => {
    const { order } = await asSalesWorld();
    const id = (await pay(sales, order.id, 111)).data.recordOrderPayment.request.id;
    const theirs = await mine(); theirs.ownerId = admin.userId;
    const other = await theirs.directOrder({ qty: 1 });
    expect(isRefused((await pay(sales, other.id, 10)).errors)).toBe(true);
    const waiting = (await pay(manager, other.id, 222)).data.recordOrderPayment.request.id;
    const ids = async (s: Session) => (await s.gql(WAITING)).cashWaiting.rows.map((row: any) => row.id);
    const own = (await sales.gql(WAITING)).cashWaiting;
    expect(own.rows.every((row: any) => row.requestedBy.id === sales.userId)).toBe(true);
    expect(own.rows.find((row: any) => row.id === id)).toMatchObject({ canConfirm: false, canWithdraw: true });
    expect(await ids(sales)).not.toContain(waiting);
    for (const s of [office, admin, manager]) expect(await ids(s)).toEqual(expect.arrayContaining([id, waiting]));
    const all = (await office.gql(WAITING)).cashWaiting.rows;
    expect([...all].sort((a: any, b: any) => a.requestedAt.localeCompare(b.requestedAt)).map((r: any) => r.id)).toEqual(all.map((r: any) => r.id)); // oldest first
    const count = async (s: Session) => (await s.gql(`query { cashWaitingCount }`)).cashWaitingCount;
    expect(await count(sales)).toBe(0);
    expect(await count(office)).toBeGreaterThanOrEqual(2);
    const dispatch = await h.as('dispatch_ops');
    expect(isRefused((await dispatch.gqlRaw(WAITING)).errors)).toBe(true);
    expect(isRefused((await pay(dispatch, order.id, 5)).errors)).toBe(true);
  });

  it('UPI from sales counts at once with a reference; it waits only when the setting is on', async () => {
    const { w, order } = await asSalesWorld();
    expect(said(await pay(sales, order.id, 100, { paymentMode: 'upi' }))).toMatch(/reference/i);
    expect((await pay(sales, order.id, 100, { paymentMode: 'upi', reference: 'U1' })).data.recordOrderPayment.payment.receiptNumber).toBeTruthy();
    const setting = await h.prisma.appSetting.findFirstOrThrow({ orderBy: { updatedAt: 'desc' } });
    await h.prisma.appSetting.update({ where: { id: setting.id }, data: { confirmSalesNonCash: true } });
    try {
      const day = new Date(Date.now() + 330 * 60000 - 3 * 86400000).toISOString().slice(0, 10);
      const waits = (await pay(sales, order.id, 150, { paymentMode: 'upi', reference: 'U2', receivedAt: day })).data.recordOrderPayment;
      expect(waits.request.status).toBe('waiting');
      expect((await pay(manager, order.id, 10, { paymentMode: 'upi', reference: 'U3' })).data.recordOrderPayment.payment).toBeTruthy();
      expect((await confirm(office, waits.request.id)).errors).toBeUndefined();
      const made = await h.prisma.customerPayment.findFirstOrThrow({ where: { reference: 'U2', salesOrderId: order.id } });
      expect(made.receivedAt.toISOString()).toBe(new Date(`${day}T12:00:00+05:30`).toISOString()); // the day the money came, not the day it was confirmed
      expect(made.metadata).toMatchObject({ backdated: { day } });
    } finally { await h.prisma.appSetting.update({ where: { id: setting.id }, data: { confirmSalesNonCash: setting.confirmSalesNonCash } }); }
    await assertLedger(h, admin, w.customer.id);
  });

  it('"other" waits like cash on every path, and "card" needs its slip number: neither is a way round', async () => {
    const { w, order } = await asSalesWorld();
    const mode = { paymentMode: 'other' };
    const day = new Date(Date.now() + 330 * 60000 - 2 * 86400000).toISOString().slice(0, 10);
    const sent = (await pay(sales, order.id, 120, { ...mode, receivedAt: day })).data.recordOrderPayment;
    expect([sent.payment, sent.request?.status]).toEqual([null, 'waiting']);
    const onAccount = (await manager.gqlRaw(ACCOUNT, { input: { customerId: w.customer.id, ...mode, amount: 130, idempotencyKey: stamp() } })).data.recordCustomerPayment;
    expect(onAccount.request?.status).toBe('waiting');
    const line = JSON.stringify([w.line({ qty: 1 })]);
    const DIRECT = `mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`;
    const FROM_QUOTE = `mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`;
    const quote = await w.createQuote([w.line({ qty: 1 })]);
    const picks = JSON.stringify([{ quoteLineId: (await w.quoteFulfillment(quote.id)).lines[0].id, quantity: 1 }]);
    const direct = (extra: any) => manager.gqlRaw(DIRECT, { input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', advanceAmount: 140, idempotencyKey: stamp(), lines: line, ...extra } });
    const fromQuote = (extra: any) => manager.gqlRaw(FROM_QUOTE, { input: { quoteId: quote.id, paymentMode: 'cash', advanceAmount: 150, idempotencyKey: stamp(), lines: picks, ...extra } });
    const account = (extra: any) => admin.gqlRaw(ACCOUNT, { input: { customerId: w.customer.id, paymentMode: 'card', amount: 5, idempotencyKey: stamp(), ...extra } });
    for (const refused of [await pay(sales, order.id, 10, { paymentMode: 'card' }), await account({}), await direct({ advancePaymentMode: 'card' }), await fromQuote({ advancePaymentMode: 'card' })]) expect(said(refused)).toMatch(/card slip number/);
    expect((await direct({ advancePaymentMode: 'other' })).data.createDirectSalesOrder.advanceWaiting).toBe(140);
    expect((await fromQuote({ advancePaymentMode: 'other' })).data.createSalesOrderFromQuote.advanceWaiting).toBe(150);
    expect(await h.prisma.customerPayment.count({ where: { customerId: w.customer.id } })).toBe(0);
    expect((await pay(sales, order.id, 10, { paymentMode: 'card', reference: 'SLIP-1' })).data.recordOrderPayment.payment).toBeTruthy();
    // The form is told the same before the button is pressed.
    const rules = async (s: Session) => (await s.gql(`query { paymentRules }`)).paymentRules.waitingModes;
    expect([await rules(sales), await rules(manager), await rules(office)]).toEqual([['cash', 'other'], ['cash', 'other'], []]);
    // It keeps the day the money came.
    expect((await confirm(office, sent.request.id)).errors).toBeUndefined();
    const made = await h.prisma.customerPayment.findFirstOrThrow({ where: { salesOrderId: order.id, paymentMode: 'other' } });
    expect(made.receivedAt.toISOString()).toBe(new Date(`${day}T12:00:00+05:30`).toISOString());
    // Someone who can confirm records it at once.
    expect((await pay(office, order.id, 10, mode)).data.recordOrderPayment.payment).toBeTruthy();
    await assertLedger(h, admin, w.customer.id);
  });

  it('a cash advance from a manager on a quote, once confirmed, is one advance and sets the right status', async () => {
    const w = await mine(20);
    const order = async (part: number) => {
      const quote = await w.createQuote([w.line({ qty: 2 })]);
      const f = await w.quoteFulfillment(quote.id);
      const amount = Math.round(Number(f.lines[0].grossLineTotal) * part * 100) / 100;
      const made = (await manager.gql(`mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`, { input: { quoteId: quote.id, paymentMode: 'cash', advanceAmount: amount, advancePaymentMode: 'cash', idempotencyKey: stamp(), lines: JSON.stringify([{ quoteLineId: f.lines[0].id, quantity: 2 }]) } })).createSalesOrderFromQuote;
      expect((await loadOrderMoney(h.prisma, [made.id])).get(made.id)).toMatchObject({ advance: 0, received: 0, status: 'not_paid' });
      expect((await confirm(office, (await requests({ salesOrderId: made.id }))[0].id)).errors).toBeUndefined();
      return { id: made.id as string, amount };
    };
    for (const [part, stored, reading] of [[0.5, 'advance', 'part_paid'], [1, 'paid', 'paid']] as const) {
      const { id, amount } = await order(part);
      const bill = await total(id);
      const left = Math.round((bill - amount) * 100) / 100;
      expect((await loadOrderMoney(h.prisma, [id])).get(id)).toMatchObject({ advance: amount, received: amount, balance: left, extraPaid: 0, status: reading });
      const row = await h.prisma.salesOrder.findUniqueOrThrow({ where: { id } });
      expect([Number(row.advanceAmount), row.paymentStatus]).toEqual([amount, stored]);
      expect(await payments(id)).toHaveLength(1);
      expect((await orderMoney(id)).ledger.map((r: any) => r.kind)).toEqual(['bill', 'advance']);
      // Still once after the goods are billed and the advance is used on the invoice.
      const { challan } = await w.ship(id); await w.invoice(id, challan.id);
      expect((await loadOrderMoney(h.prisma, [id])).get(id)).toMatchObject({ advance: amount, received: amount, balance: left });
      expect((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id } })).paymentStatus).toBe(part === 1 ? 'paid' : 'partial');
    }
    await assertLedger(h, admin, w.customer.id);
  });

  it('people who can confirm are told at once, by right and not by role, and it closes when decided', async () => {
    const extra = await createUser(h, admin, 'inventory_manager');
    const off = await createUser(h, admin, 'office_staff');
    await h.prisma.user.update({ where: { id: extra.id }, data: { permissionOverrides: { 'payments.confirm_cash': true } } });
    await h.prisma.user.update({ where: { id: off.id }, data: { permissionOverrides: { 'payments.confirm_cash': false } } });
    const { order } = await asSalesWorld();
    const id = (await pay(sales, order.id, 321)).data.recordOrderPayment.request.id;
    const note = async () => h.prisma.notification.findUniqueOrThrow({ where: { taskKey: `work_cash:${id}` }, include: { recipients: true } });
    let row = await note();
    expect(row).toMatchObject({ category: 'action', status: 'open', targetPermission: 'payments.confirm_cash' });
    const people = row.recipients.map((r) => r.userId);
    expect(people).toEqual(expect.arrayContaining([extra.id, office.userId, admin.userId]));
    for (const id2 of [off.id, sales.userId, manager.userId]) expect(people).not.toContain(id2);
    // The worker keeps the same task and, once it is old, makes it urgent and unread again: the reminder.
    await h.prisma.paymentRequest.update({ where: { id }, data: { requestedAt: new Date(Date.now() - 5 * 3600000) } });
    await h.prisma.notificationRecipient.updateMany({ where: { notificationId: row.id }, data: { readAt: new Date() } });
    const worker = h.app.get(NotificationsWorker, { strict: false });
    for (let n = 0; n < 6 && (row = await note()).priority !== 'high'; n += 1) await worker.tick();
    expect(row.priority).toBe('high');
    expect(row.recipients.every((r) => r.readAt === null)).toBe(true);
    expect((await confirm(office, id)).errors).toBeUndefined();
    expect((await note()).status).toBe('resolved');
    expect(await h.prisma.notification.count({ where: { type: 'payment_received', targetUserId: sales.userId, message: { contains: order.orderNumber } } })).toBe(1);
  });
});
