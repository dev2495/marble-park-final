/**
 * A customer leaves money with the shop before there is an order. It is in their ledger at once, it can be
 * counted for an order while the order is made or later, and it is one payment everywhere: the ledger, the
 * month, the order and what the shop still holds always agree, to the paisa.
 */
import { Harness, Session, World, stamp } from '../harness';
import { assertLedger, isRefused, paise, returnOk } from '../money-support';

const TAKE = `mutation($input: CustomerAdvanceInput!) { takeCustomerAdvance(input: $input) }`;
const USE = `mutation($id: ID!, $amount: Float!, $key: String!) { useAdvanceOnOrder(salesOrderId: $id, amount: $amount, idempotencyKey: $key) }`;
const BACK = `mutation($id: ID!, $reason: String!) { putAdvanceBack(paymentId: $id, reason: $reason) }`;
const HELD = `query($id: ID!) { customerAdvance(customerId: $id) }`;
const LEDGER = `query($id: ID!, $from: String, $to: String, $skip: Int, $take: Int) { customerLedger(customerId: $id, from: $from, to: $to, skip: $skip, take: $take) }`;
const REFUND = `mutation($id: ID!, $reason: String!, $mode: String, $shown: Float) { refundOrderAdvance(paymentId: $id, reason: $reason, refundMode: $mode, shownAmount: $shown) }`;
const DIRECT = `mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`;

describe('customer advances', () => {
  let h: Harness; let admin: Session; let sales: Session; let office: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); sales = await h.as('sales'); office = await h.as('office_staff'); });
  afterAll(async () => { await h.close(); });

  /** Makes the customer one this salesperson works with. */
  const worksWith = (s: Session, w: World) => h.prisma.lead.create({ data: { id: `HT-LD-${stamp()}`, customerId: w.customer.id, ownerId: s.userId, title: 'Advance test', source: 'Test', stage: 'new', expectedValue: 0, lastContactAt: new Date(), nextActionAt: new Date(), notes: '', updatedAt: new Date() } });
  /** Not allowed for this person. */
  const forbidden = (reply: { errors?: any[] }) => isRefused(reply.errors);
  const refused = (reply: { errors?: any[] }) => Boolean(reply.errors?.length);
  const said = (reply: { errors?: any[] }) => String(reply.errors?.[0]?.message || '');
  const take = async (s: Session, w: World, amount: number, extra: Record<string, any> = {}) => (await s.gql(TAKE, { input: { customerId: w.customer.id, amount, paymentMode: 'cash', idempotencyKey: `HT-ADV-${stamp()}`, ...extra } })).takeCustomerAdvance;
  const held = async (w: World, s = admin) => { const { available, waiting } = (await s.gql(HELD, { id: w.customer.id })).customerAdvance; return { available, waiting }; };
  const ledger = async (w: World, args: Record<string, any> = {}) => (await admin.gql(LEDGER, { id: w.customer.id, ...args })).customerLedger;
  const orderMoney = async (id: string, s = admin) => (await s.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id })).orderMoney;
  const direct = (s: Session, w: World, qty: number, extra: Record<string, any> = {}) => s.gqlRaw(DIRECT, { input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'cash', idempotencyKey: `HT-DO-${stamp()}`, lines: JSON.stringify([w.line({ qty })]), ...extra } });
  const use = (s: Session, id: string, amount: number, key = `HT-USE-${stamp()}`) => s.gqlRaw(USE, { id, amount, key });

  /** Every reading of the customer's money agrees. */
  async function agree(w: World) {
    await assertLedger(h, admin, w.customer.id);
    const read = await ledger(w);
    const month = (await admin.gql(`query($search: String) { customerMonths(search: $search, take: 5) }`, { search: w.customer.name })).customerMonths.rows.find((row: any) => row.customerId === w.customer.id);
    expect(paise(read.closingBalance)).toBe(paise(month?.closing));
    const orders = await h.prisma.salesOrder.findMany({ where: { customerId: w.customer.id, status: { not: 'cancelled' } }, select: { id: true } });
    let owed = 0; let extra = 0;
    for (const row of orders) { const money = await orderMoney(row.id); owed += paise(money.balance); extra += paise(money.extraPaid); expect(paise(money.ledgerBalance)).toBe(paise(money.balance) - paise(money.extraPaid)); }
    const now = await held(w);
    expect(paise(now.available) + paise(read.returnCredit)).toBeGreaterThanOrEqual(extra);
    // Credit for returned goods is theirs as well, but comes off a bill, not off an order.
    expect(owed - paise(now.available) - paise(read.returnCredit)).toBe(paise(read.closingBalance));
    let running = paise(read.openingBalance);
    for (const row of read.entries) { running += paise(row.debit) - paise(row.credit); expect(paise(row.balance)).toBe(running); }
    return read;
  }

  it('taken without an order: in the ledger at once, the shop holds it, and a double press saves one', async () => {
    const w = await h.world(admin, { stock: 5 });
    const key = `HT-ADV-${stamp()}`;
    const first = await take(admin, w, 5000.5, { idempotencyKey: key });
    expect(first).toMatchObject({ request: null, available: 5000.5, waiting: 0 });
    expect((await take(admin, w, 5000.5, { idempotencyKey: key })).payment.id).toBe(first.payment.id);
    expect(refused(await admin.gqlRaw(TAKE, { input: { customerId: w.customer.id, amount: 700, paymentMode: 'cash', idempotencyKey: key } }))).toBe(true);
    const read = await agree(w);
    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]).toMatchObject({ kind: 'advance', title: 'Advance received', number: first.payment.receiptNumber, credit: 5000.5, kept: 5000.5, balance: -5000.5 });
    expect(read.closingBalance).toBe(-5000.5);
  });

  it('a UPI advance needs its reference, and a day in the past is kept', async () => {
    const w = await h.world(admin, { stock: 5 });
    expect(said(await admin.gqlRaw(TAKE, { input: { customerId: w.customer.id, amount: 100, paymentMode: 'upi', idempotencyKey: `HT-ADV-${stamp()}` } }))).toMatch(/reference/i);
    const past = new Date(Date.now() - 3 * 86400000 + 330 * 60000).toISOString().slice(0, 10);
    await take(admin, w, 100, { paymentMode: 'upi', reference: 'UPI-77', receivedAt: past });
    const read = await ledger(w);
    expect(read.entries[0]).toMatchObject({ paymentMode: 'upi', reference: 'UPI-77' });
    expect(new Date(new Date(read.entries[0].at).getTime() + 330 * 60000).toISOString().slice(0, 10)).toBe(past);
  });

  it('cash a salesperson takes waits for the office: not in the ledger and not usable until it is confirmed', async () => {
    const w = await h.world(admin, { stock: 5 });
    await worksWith(sales, w);
    const reply = await take(sales, w, 800);
    expect(reply).toMatchObject({ payment: null, request: { status: 'waiting', amount: 800 }, available: 0, waiting: 800 });
    expect((await ledger(w)).entries).toHaveLength(0);
    expect(said(await direct(admin, w, 1, { useAdvance: 800 }))).toMatch(/no advance left/i);
    await office.gql(`mutation($id: ID!) { confirmCash(id: $id) }`, { id: reply.request.id });
    expect(await held(w)).toEqual({ available: 800, waiting: 0 });
    expect((await agree(w)).entries[0]).toMatchObject({ kind: 'advance', credit: 800, kept: 800 });
  });

  it('used while making an order: part of it, with new money beside it; the rest stays with the shop', async () => {
    const w = await h.world(admin, { stock: 10 });
    const receipt = (await take(admin, w, 600)).payment;
    const total = Number((await direct(admin, w, 2, { useAdvance: 250.25, advanceAmount: 100 })).data.createDirectSalesOrder.totalAmount);
    const order = await h.prisma.salesOrder.findFirstOrThrow({ where: { customerId: w.customer.id } });
    expect(order).toMatchObject({ paymentStatus: 'advance' });
    expect(Number(order.advanceAmount)).toBe(350.25);
    const money = await orderMoney(order.id);
    expect(paise(money.balance)).toBe(paise(total) - 35025);
    expect(money.ledger.map((row: any) => row.title)).toEqual(expect.arrayContaining(['Order value', 'Advance received', 'Advance used']));
    expect((await held(w)).available).toBe(349.75);
    const read = await agree(w);
    // One payment on the day it came, with where it went beneath it. Not two.
    const line = read.entries.find((row: any) => row.number === receipt.receiptNumber);
    expect(line).toMatchObject({ credit: 600, kept: 349.75, uses: [{ orderNumber: order.orderNumber, amount: 250.25 }] });
    expect(read.entries.filter((row: any) => row.credit > 0)).toHaveLength(2);
    // The paper the customer holds still says what they paid.
    const paper = (await admin.gql(`query($id: ID!) { customerPayment(id: $id) }`, { id: receipt.id })).customerPayment;
    expect(paper.story).toMatchObject({ isRoot: true, received: 600, kept: 349.75, uses: [{ orderNumber: order.orderNumber, amount: 250.25 }] });
  });

  it('pays an order in full, from several advances, oldest first', async () => {
    const w = await h.world(admin, { stock: 10 });
    const total = Number((await direct(admin, w, 1)).data.createDirectSalesOrder.totalAmount);
    const day = (back: number) => new Date(Date.now() - back * 86400000 + 330 * 60000).toISOString().slice(0, 10);
    const newer = (await take(admin, w, total, { paymentMode: 'upi', reference: 'N', receivedAt: day(1) })).payment;
    const older = (await take(admin, w, 10, { paymentMode: 'upi', reference: 'O', receivedAt: day(5) })).payment;
    const paid = (await direct(admin, w, 1, { useAdvance: total })).data.createDirectSalesOrder;
    expect(paid).toMatchObject({ paymentStatus: 'paid', advanceUsed: total });
    expect((await h.prisma.customerPayment.findUniqueOrThrow({ where: { id: older.id } })).salesOrderId).toBe(paid.id);
    expect(paise((await h.prisma.customerPayment.findUniqueOrThrow({ where: { id: newer.id } })).amount)).toBe(1000);
    expect((await held(w)).available).toBe(10);
    await agree(w);
  });

  it('the same from a quote, and pressing twice makes one order and uses it once', async () => {
    const w = await h.world(admin, { stock: 10 });
    await take(admin, w, 300);
    const quote = await w.createQuote([w.line({ qty: 2 })]);
    await admin.gql(`mutation($id: ID!) { confirmQuote(id: $id) { id } }`, { id: quote.id }).catch(() => null);
    const lines = await h.prisma.quoteLine.findMany({ where: { quoteId: quote.id } });
    const input = { quoteId: quote.id, paymentMode: 'cash', useAdvance: 300, idempotencyKey: `HT-SO-${stamp()}`, lines: JSON.stringify(lines.map((row) => ({ quoteLineId: row.id, quantity: row.quantity }))) };
    const make = () => admin.gql(`mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`, { input });
    const order = (await make()).createSalesOrderFromQuote;
    expect((await make()).createSalesOrderFromQuote.id).toBe(order.id);
    expect((await orderMoney(order.id)).received).toBe(300);
    expect((await held(w)).available).toBe(0);
    await agree(w);
  });

  it('refuses more than there is, and more than the order needs; then no order is left behind', async () => {
    const w = await h.world(admin, { stock: 10 });
    await take(admin, w, 100);
    expect(said(await direct(admin, w, 1, { useAdvance: 100.01 }))).toMatch(/advance is now ₹100/);
    expect(said(await direct(admin, w, 1, { useAdvance: 99999999 }))).toMatch(/more than the order/);
    expect(refused(await direct(admin, w, 1, { useAdvance: -5 }))).toBe(true);
    expect(await h.prisma.salesOrder.count({ where: { customerId: w.customer.id } })).toBe(0);
    expect((await held(w)).available).toBe(100);
  });

  it('two orders at the same moment cannot use the same money twice', async () => {
    const w = await h.world(admin, { stock: 10 });
    await take(admin, w, 400);
    const both = await Promise.all([direct(admin, w, 2, { useAdvance: 400 }), direct(admin, w, 2, { useAdvance: 400 })]);
    expect(both.filter((reply) => !reply.errors?.length)).toHaveLength(1);
    expect((await held(w)).available).toBe(0);
    await agree(w);
  });

  it('used on an order made earlier, by a salesperson on their own order only, once per press', async () => {
    const w = await h.world(admin, { stock: 10 }); w.ownerId = sales.userId;
    const order = (await direct(admin, w, 2)).data.createDirectSalesOrder;
    await take(admin, w, 500);
    expect((await orderMoney(order.id, sales)).advanceHeld).toEqual({ available: 500, waiting: 0 });
    const key = `HT-USE-${stamp()}`;
    expect((await use(sales, order.id, 200, key)).data.useAdvanceOnOrder.received).toBe(200);
    expect((await use(sales, order.id, 200, key)).data.useAdvanceOnOrder.received).toBe(200);
    expect((await held(w)).available).toBe(300);
    const other = await h.world(admin, { stock: 5 });
    const theirs = (await direct(admin, other, 1)).data.createDirectSalesOrder;
    await take(admin, other, 50);
    expect(forbidden(await use(sales, theirs.id, 50))).toBe(true);
    await agree(w);
  });

  it('money waiting for the office on the order leaves less room for the advance', async () => {
    const w = await h.world(admin, { stock: 10 }); w.ownerId = sales.userId;
    const order = (await direct(admin, w, 1)).data.createDirectSalesOrder;
    const total = Number(order.totalAmount);
    await take(admin, w, total);
    await sales.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: order.id, amount: 100, paymentMode: 'cash', idempotencyKey: `HT-P-${stamp()}` } });
    expect(said(await use(admin, order.id, total))).toMatch(/needs only .*waiting for the office/);
    expect((await use(admin, order.id, Math.round((total - 100) * 100) / 100)).errors).toBeUndefined();
    await agree(w);
  });

  it('used on the wrong order: put back, whole or part, and used again', async () => {
    const w = await h.world(admin, { stock: 10 });
    const receipt = (await take(admin, w, 500)).payment;
    const a = (await direct(admin, w, 1, { useAdvance: 120 })).data.createDirectSalesOrder;
    const row = (await orderMoney(a.id)).ledger.find((entry: any) => entry.title === 'Advance used');
    expect(row.canPutBack).toBe(true);
    expect(forbidden(await sales.gqlRaw(BACK, { id: row.paymentId, reason: 'Wrong order' }))).toBe(true);
    await admin.gql(BACK, { id: row.paymentId, reason: 'Wrong order' });
    await admin.gql(BACK, { id: row.paymentId, reason: 'Wrong order' }); // a double press
    // One payment, one paper: the part is back in the receipt the customer was given.
    const advance = (await admin.gql(`query($id: ID!) { customerPage(id: $id) }`, { id: w.customer.id })).customerPage.money.advance;
    expect(advance.receipts).toEqual([expect.objectContaining({ receiptNumber: receipt.receiptNumber, spare: 500 })]);
    expect((await orderMoney(a.id)).ledger.find((entry: any) => entry.paymentId === row.paymentId)).toMatchObject({ title: 'Advance put back', effect: 0 });
    expect((await held(w)).available).toBe(500);
    expect(await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ paymentStatus: 'pending_cash' });
    const read = await agree(w);
    expect(read.entries.filter((entry: any) => entry.credit > 0)).toEqual([expect.objectContaining({ credit: 500, kept: 500, uses: [] })]);
    expect((await use(admin, a.id, 500)).errors).toBeUndefined();
    await agree(w);
    // Money paid for the order itself is not an advance to put back.
    const b = await w.directOrder({ qty: 1, advance: 50 });
    const own = (await orderMoney(b.id)).ledger.find((entry: any) => entry.kind === 'advance');
    expect(own.canPutBack).toBe(false);
    expect(said(await admin.gqlRaw(BACK, { id: own.paymentId, reason: 'Wrong order' }))).toMatch(/not an advance that was used/);
  });

  it('an order that is cancelled gives its advance back for the next one', async () => {
    const w = await h.world(admin, { stock: 10 });
    await take(admin, w, 450);
    const first = (await direct(admin, w, 2, { useAdvance: 450 })).data.createDirectSalesOrder;
    await w.cancelOrder(first.id, 'Customer changed mind');
    expect((await held(w)).available).toBe(450);
    let read = await agree(w);
    expect(read.entries).toEqual([expect.objectContaining({ kind: 'advance', credit: 450, kept: 450, uses: [] })]);
    expect((await direct(admin, w, 2, { useAdvance: 450 })).errors).toBeUndefined();
    read = await agree(w);
    expect(read.closingBalance).toBe(Math.round((Number(first.totalAmount) - 450) * 100) / 100);
  });

  it('paid back when the customer does not buy: owner only, in the ledger as money out, never twice', async () => {
    const w = await h.world(admin, { stock: 5 });
    const receipt = (await take(admin, w, 900)).payment;
    expect(forbidden(await office.gqlRaw(REFUND, { id: receipt.id, reason: 'Not buying', mode: 'upi' }))).toBe(true);
    expect(said(await admin.gqlRaw(REFUND, { id: receipt.id, reason: 'Not buying', shown: 800 }))).toMatch(/amount is now/);
    await admin.gql(REFUND, { id: receipt.id, reason: 'Not buying', mode: 'upi', shown: 900 });
    await admin.gql(REFUND, { id: receipt.id, reason: 'Not buying', mode: 'upi' }); // a double press
    const read = await agree(w);
    expect(read.closingBalance).toBe(0);
    expect(read.entries.map((row: any) => [row.kind, row.debit, row.credit])).toEqual([['advance', 0, 900], ['refund', 900, 0]]);
    expect((await held(w)).available).toBe(0);
    expect(said(await direct(admin, w, 1, { useAdvance: 1 }))).toMatch(/no advance left/i);
  });

  it('a credit order can use it, and an invoice made later takes it once', async () => {
    const w = await h.world(admin, { stock: 10 });
    await take(admin, w, 200);
    const order = (await direct(admin, w, 1, { paymentMode: 'credit', useAdvance: 200 })).data.createDirectSalesOrder;
    expect((await orderMoney(order.id)).received).toBe(200);
    await agree(w);
    const { challan } = await w.ship(order.id) as any;
    await w.invoice(order.id, challan.id);
    const money = await orderMoney(order.id);
    expect(paise(money.balance)).toBe(paise(order.totalAmount) - 20000);
    expect(money.ledger.find((row: any) => row.title === 'Advance used').canPutBack).toBe(false);
    await agree(w);
  });

  it('the ledger by dates: what came before is the opening balance, pages carry on, goods returned come off', async () => {
    const w = await h.world(admin, { stock: 10 });
    const day = (back: number) => new Date(Date.now() - back * 86400000 + 330 * 60000).toISOString().slice(0, 10);
    await take(admin, w, 1000, { paymentMode: 'neft', reference: 'N1', receivedAt: day(40) });
    const order = (await direct(admin, w, 2, { useAdvance: 300 })).data.createDirectSalesOrder;
    const read = await ledger(w, { from: day(1) });
    expect(read).toMatchObject({ openingBalance: -1000, total: 1, totals: { ordered: Number(order.totalAmount), received: 0 } });
    expect(read.closingBalance).toBe((await agree(w)).closingBalance);
    const second = await ledger(w, { skip: 1, take: 1 });
    expect(second).toMatchObject({ pageOpeningBalance: -1000, total: 2 });
    expect(second.entries[0]).toMatchObject({ kind: 'order', number: order.orderNumber });
    expect(refused(await admin.gqlRaw(LEDGER, { id: w.customer.id, from: '2026-02-30' }))).toBe(true);
    expect(refused(await admin.gqlRaw(LEDGER, { id: w.customer.id, from: day(1), to: day(9) }))).toBe(true);
  });

  it('who may see what: a salesperson gets the total, not the ledger; the walk-in has no advance', async () => {
    const w = await h.world(admin, { stock: 5 });
    await take(admin, w, 60);
    // Not a customer of theirs yet: neither the total nor taking money, the same as the customer page.
    expect(forbidden(await sales.gqlRaw(HELD, { id: w.customer.id }))).toBe(true);
    expect(forbidden(await sales.gqlRaw(TAKE, { input: { customerId: w.customer.id, amount: 5, paymentMode: 'cash', idempotencyKey: `HT-ADV-${stamp()}` } }))).toBe(true);
    await worksWith(sales, w);
    expect(await held(w, sales)).toEqual({ available: 60, waiting: 0 });
    expect(forbidden(await sales.gqlRaw(LEDGER, { id: w.customer.id }))).toBe(true);
    expect(refused(await admin.gqlRaw(TAKE, { input: { customerId: 'walk-in-customer', amount: 5, paymentMode: 'cash', idempotencyKey: `HT-ADV-${stamp()}` } }))).toBe(true);
    const dispatch = await h.as('dispatch_ops');
    expect(forbidden(await dispatch.gqlRaw(TAKE, { input: { customerId: w.customer.id, amount: 5, paymentMode: 'cash', idempotencyKey: `HT-ADV-${stamp()}` } }))).toBe(true);
  });

  it('the customer page: what is with the shop, and one line per payment with its use on the order', async () => {
    const w = await h.world(admin, { stock: 10 });
    const receipt = (await take(admin, w, 700)).payment;
    const order = (await direct(admin, w, 1, { useAdvance: 150 })).data.createDirectSalesOrder;
    const page = (await admin.gql(`query($id: ID!) { customerPage(id: $id) }`, { id: w.customer.id })).customerPage;
    expect(page.money.advance).toMatchObject({ available: 550, waiting: 0 });
    expect(page.can).toMatchObject({ takeAdvance: true, refund: true });
    const rows = (await admin.gql(`query($id: ID!) { customerTimeline(id: $id, kinds: ["payments"]) }`, { id: w.customer.id })).customerTimeline.rows;
    expect(rows.map((row: any) => [row.event, row.amount])).toEqual([['advance_used', 150], ['advance', 700]]);
    expect(rows[0].orderNumber).toBe(order.orderNumber);
    expect(rows[1].number).toBe(receipt.receiptNumber);
    // The office takes the money, someone else uses it: each line names who did it.
    const other = await h.as('owner');
    await take(office, w, 90);
    const small = (await direct(admin, w, 1)).data.createDirectSalesOrder;
    expect((await use(other, small.id, 20)).errors).toBeUndefined();
    const names = await h.prisma.user.findMany({ where: { id: { in: [other.userId] } }, select: { name: true } });
    expect((await orderMoney(small.id)).ledger.find((row: any) => row.title === 'Advance used').by).toBe(names[0].name);
  });

  const RECEIPT = `query($id: ID!) { customerPayment(id: $id) }`;

  it('a receipt says where all of the money went, also what was paid back from a part of it', async () => {
    const w = await h.world(admin, { stock: 10 });
    const receipt = (await take(admin, w, 1000)).payment;
    const order = (await direct(admin, w, 1, { useAdvance: 400 })).data.createDirectSalesOrder;
    const part = await h.prisma.customerPayment.findFirstOrThrow({ where: { salesOrderId: order.id } });
    await w.cancelOrder(order.id);
    await admin.gql(REFUND, { id: part.id, reason: 'Customer asked', mode: 'cash', shown: 400 });
    expect((await admin.gql(RECEIPT, { id: receipt.id })).customerPayment.story).toMatchObject({ isRoot: true, received: 1000, uses: [], kept: 600, paidBack: 400 });
    await agree(w);
  });

  it('a salesperson prints the receipt of an advance they took, and never learns of a colleague\'s order from one', async () => {
    const w = await h.world(admin, { stock: 10 });
    await worksWith(sales, w);
    const mine = (await take(sales, w, 2000, { paymentMode: 'upi', reference: 'UPI-9' })).payment;
    expect((await sales.gql(RECEIPT, { id: mine.id })).customerPayment.story).toMatchObject({ received: 2000, kept: 2000 });
    const theirs = (await direct(admin, w, 1, { useAdvance: 500, ownerId: admin.userId })).data.createDirectSalesOrder;
    const own = (await direct(admin, w, 1, { useAdvance: 300, ownerId: sales.userId })).data.createDirectSalesOrder;
    const part = await h.prisma.customerPayment.findFirstOrThrow({ where: { salesOrderId: own.id } });
    const seen = await sales.gql(RECEIPT, { id: part.id });
    expect(seen.customerPayment.story).toBeNull();
    expect(JSON.stringify(seen)).not.toContain(theirs.orderNumber);
    expect((await admin.gql(RECEIPT, { id: mine.id })).customerPayment.story.uses).toHaveLength(2);
  });

  it('credit limit: the part an advance pays is not new credit, and the advance is not counted twice', async () => {
    const w = await h.world(admin, { stock: 20 });
    const one = Number((await direct(admin, w, 1)).data.createDirectSalesOrder.totalAmount);
    await h.prisma.salesOrder.updateMany({ where: { customerId: w.customer.id }, data: { status: 'cancelled' } });
    await h.prisma.customerCreditProfile.create({ data: { id: `HT-CP-${stamp()}`, customerId: w.customer.id, creditLimit: one * 2, updatedAt: new Date() } });
    await take(admin, w, one * 3);
    // Worth four, three of them paid by the advance: one is credit, inside a limit of two.
    expect(refused(await direct(admin, w, 4, { paymentMode: 'credit', useAdvance: one * 3 }))).toBe(false);
    expect(refused(await direct(admin, w, 1, { paymentMode: 'credit' }))).toBe(false);
    expect(said(await direct(admin, w, 1, { paymentMode: 'credit' }))).toMatch(/Credit limit exceeded/);
    await agree(w);
  });

  it('the same press with another amount is refused, and a customer with money here cannot be deleted', async () => {
    const w = await h.world(admin, { stock: 10 });
    await take(admin, w, 900);
    const order = (await direct(admin, w, 1)).data.createDirectSalesOrder;
    const key = `HT-USE-${stamp()}`;
    expect(refused(await use(admin, order.id, 200, key))).toBe(false);
    expect(said(await use(admin, order.id, 300, key))).toMatch(/already used/);
    expect((await orderMoney(order.id)).received).toBe(200);
    const alone = await h.world(admin, { stock: 1 });
    await take(admin, alone, 10);
    expect(said(await admin.gqlRaw(`mutation($id: ID!) { deleteCustomer(id: $id) { id } }`, { id: alone.customer.id }))).toMatch(/has payments/);
  });

  it('credit for returned goods is theirs, and is never called an advance an order can use', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = (await direct(admin, w, 2, { paymentMode: 'credit' })).data.createDirectSalesOrder;
    const total = Number(order.totalAmount);
    await take(admin, w, total + 640);
    expect(refused(await use(admin, order.id, total))).toBe(false);
    const { challan } = await w.ship(order.id) as any;
    await w.deliver(challan.id);
    await w.invoice(order.id, challan.id);
    const dispatchLine = await h.prisma.dispatchLine.findFirstOrThrow({ where: { challanId: challan.id } });
    await returnOk(w, { dispatchLine, challanId: challan.id, salesOrderId: order.id, qty: 1, refundAmount: total / 2 });
    const read = await agree(w);
    expect(read).toMatchObject({ advance: { available: 640, waiting: 0 }, returnCredit: total / 2 });
    expect((await admin.gql(`query($search: String) { receivablesDashboard(search: $search) }`, { search: w.customer.name })).receivablesDashboard.accounts[0].advanceHeld).toBe(640);
  });
});
