import { Logger } from '@nestjs/common';
import { Harness, Session, stamp } from '../harness';
import { delivered, paise } from '../money-support';
import { highestNumber } from '../../src/modules/common/sequence';
import { highestQuoteSerial, quoteSerialForYear } from '../../src/modules/quotes/quotes.service';
import { NotificationsWorker } from '../../src/modules/notifications/notifications.worker';
import { customerCreditPositionTx } from '../../src/modules/receivables/credit-position';

/** Findings of the December 2026 audit, stage 4: the same answers, worked out faster. */
describe('audit stage four', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.creditMoney(true); await h.close(); });

  it('takes the highest number in use, past 9999 and past words, and nothing from another year', async () => {
    const w = await h.world(admin, { stock: 20 });
    const prefix = `SO/T${stamp()}/`;
    const find = highestNumber(h.prisma, 'SalesOrder', 'orderNumber');
    expect(await find(prefix)).toEqual([]);
    for (const tail of ['0007', '9999', '10002', 'OLD-20000']) {
      const order = await w.directOrder({ qty: 1 });
      await h.prisma.salesOrder.update({ where: { id: order.id }, data: { orderNumber: `${prefix}${tail}` } });
    }
    expect(await find(prefix)).toEqual([`${prefix}10002`]);
    expect(() => highestNumber(h.prisma, 'SalesOrder"; --', 'orderNumber')).toThrow();
  });

  it('reads the highest quotation number as the name rules do', async () => {
    const rows = await h.prisma.quote.findMany({ select: { quoteNumber: true } });
    for (const year of [2025, 2026, 2027, new Date().getFullYear()]) {
      const byHand = rows.reduce((max, row) => Math.max(max, Number(quoteSerialForYear(row.quoteNumber, year) || 0)), 0);
      expect([year, await highestQuoteSerial(h.prisma, year)]).toEqual([year, byHand]);
    }
  });

  it('goods returned before billing free the credit limit again', async () => {
    await h.creditMoney(true);
    const w = await h.world(admin, { stock: 20 });
    const { order, challan } = await delivered(w, { qty: 4 }) as any;
    const used = async () => paise((await customerCreditPositionTx(h.prisma, w.customer.id)).balance);
    expect(await used()).toBe(paise(order.totalAmount));
    await w.returnGoods({ challanId: challan.id, salesOrderId: order.id, qty: 1, refundMode: 'none' });
    const left = paise((await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id: order.id })).orderMoney.balance);
    expect(left).toBeLessThan(paise(order.totalAmount));
    expect(await used()).toBe(left);
  });

  it('a second pass of the reminders changes nothing, and a changed one is written again', async () => {
    const w = await h.world(admin, { stock: 1 });
    const task = await h.prisma.collectionTask.create({ data: { id: `S4-${stamp()}`, customerId: w.customer.id, ownerId: admin.userId, status: 'open', priority: 'normal', note: 'First note', dueAt: new Date(), createdBy: admin.userId, updatedAt: new Date() } as any });
    const worker = h.app.get(NotificationsWorker, { strict: false });
    const read = () => h.prisma.notification.findFirst({ where: { type: 'work_collection', entityId: task.id }, include: { recipients: { orderBy: { userId: 'asc' } } } } as any) as Promise<any>;
    const until = async (done: (row: any) => boolean) => { let row = await read(); for (let n = 0; n < 6 && !done(row); n += 1) { await worker.tick(); row = await read(); } return row; };
    const first = await until(Boolean);
    expect(first).toMatchObject({ message: 'First note', status: 'open', targetUserId: admin.userId });
    const mine = (row: any) => row.recipients.find((entry: any) => entry.userId === admin.userId);
    expect(mine(first)).toBeTruthy();
    await h.prisma.notificationRecipient.updateMany({ where: { notificationId: first.id, userId: admin.userId }, data: { readAt: new Date() } });
    const again = await until((row) => row.reconciledAt > first.reconciledAt);
    expect(again).toMatchObject({ id: first.id, message: 'First note', createdAt: first.createdAt });
    expect(again.recipients).toHaveLength(first.recipients.length);
    expect(mine(again).readAt).toBeTruthy(); // still read
    await h.prisma.collectionTask.update({ where: { id: task.id }, data: { note: 'Second note', priority: 'high' } });
    const changed = await until((row) => row.message === 'Second note');
    expect(changed).toMatchObject({ id: first.id, message: 'Second note', priority: 'high' });
    expect(mine(changed).readAt).toBeNull(); // more urgent now: unread again
    await h.prisma.collectionTask.update({ where: { id: task.id }, data: { status: 'done' } });
    expect((await until((row) => row.status === 'resolved')).status).toBe('resolved');
  }, 180000);

  it('the stock check counts every item and still finds a wrong one', async () => {
    const check = async () => (await admin.gql(`query { stockReconciliation(take: 5000) }`)).stockReconciliation;
    const w = await h.world(admin, { stock: 5 });
    const before = await check();
    expect(before.summary.productsChecked).toBe(await h.prisma.inventoryBalance.count());
    expect(before.summary.ok + before.summary.mismatched).toBe(before.summary.productsChecked);
    await h.prisma.inventoryBalance.updateMany({ where: { productId: w.product.id }, data: { onHand: 9, available: 9 } });
    const after = await check();
    expect(after.summary.mismatched).toBe(before.summary.mismatched + 1);
    await h.prisma.inventoryBalance.updateMany({ where: { productId: w.product.id }, data: { onHand: 5, available: 5 } });
  }, 120000);

  it('notes a slow statement without its values, and stops one that runs too long', async () => {
    const [{ limit }] = await h.prisma.$queryRawUnsafe<any[]>(`SELECT current_setting('statement_timeout') AS limit`);
    expect(limit).toBe('1min');
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await h.prisma.$queryRawUnsafe(`SELECT pg_sleep(1.1)::text AS s, $1::text AS name`, 'Secret customer');
      const said = warn.mock.calls.map((call) => String(call[0]));
      expect(said.some((line) => /^\d+ ms: SELECT pg_sleep/.test(line))).toBe(true);
      expect(said.join()).not.toContain('Secret customer');
    } finally { warn.mockRestore(); }
  });
});
