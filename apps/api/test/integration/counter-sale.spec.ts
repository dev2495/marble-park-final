/** Counter sale: goods paid for and handed over at once. Order, stock, payment and slip are saved together or not at all. */
import { GraphQLSchemaHost } from '@nestjs/graphql';
import { getNamedType, isInputObjectType } from 'graphql';
import { Harness, Session, World, stamp, uniquePhone } from '../harness';
import { createBoxedTile, expectStockBooksAgree } from '../stock-helpers';
import { assertLedger, createUser, isRefused, loginAs, paise } from '../money-support';
import { DispatchLoadService } from '../../src/modules/dispatch/dispatch-load.service';
import { PaymentRequestsService } from '../../src/modules/receivables/payment-requests.service';
import { QuotesService } from '../../src/modules/quotes/quotes.service';
import { ReceivablesService } from '../../src/modules/receivables/receivables.service';
import { WALK_IN_CUSTOMER_ID, namesWalkIn } from '../../src/modules/common/counter-orders';

const MAKE = `mutation($input: CounterSaleInput!) { makeCounterSale(input: $input) }`;
const CANCEL = `mutation($id: ID!, $reason: String!) { cancelCounterSale(id: $id, reason: $reason) }`;
const ITEMS = `query($text: String!) { counterItems(text: $text) }`;
const TODAY = `query { counterSalesToday }`;

let h: Harness; let admin: Session; let office: Session; let manager: Session; let sales: Session; let w: World;
beforeAll(async () => {
  h = await Harness.boot();
  admin = await h.as('admin'); office = await h.as('office_staff'); manager = await h.as('sales_manager'); sales = await h.as('sales');
  w = await h.world(admin, { stock: 40, rate: 1000 });
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => { await h.close(); });

const said = (r: { errors?: any[] }) => String(r.errors?.[0]?.message || '');
type Line = { productId: string; qty: number; rate?: number; batches?: Array<{ lotId: string; qty: number }> };
/** 1 pc at 1,000 + 18% GST = 1,180. */
const input = (lines: Line[], total: number, extra: Record<string, any> = {}) => {
  const { payments, ...rest } = extra;
  return { idempotencyKey: `HT-CS-${stamp()}`, lines: JSON.stringify(lines), total, payments: JSON.stringify(payments || [{ mode: 'cash', amount: total }]), ...rest };
};
const sell = (s: Session, lines: Line[], total: number, extra: Record<string, any> = {}) => s.gqlRaw(MAKE, { input: input(lines, total, extra) });
const sold = async (s: Session, lines: Line[], total: number, extra: Record<string, any> = {}) => { const r = await sell(s, lines, total, extra); if (r.errors) throw new Error(said(r)); return r.data.makeCounterSale; };
const item = async (stock: number, rate = 1000) => { const p = await w.createProduct({ rate }); if (stock) await w.receiveGoods({ productId: p.id, qty: stock }); return p; };
const books = async (productId: string) => ({
  stock: await w.balance(productId), orders: await h.prisma.salesOrder.count(), payments: await h.prisma.customerPayment.count(), requests: await h.prisma.paymentRequest.count(),
  slips: await h.prisma.dispatchChallan.count(), loads: await h.prisma.dispatchLoad.count(), holds: await h.prisma.reservation.count(), ledger: await h.prisma.customerLedgerEntry.count(),
  customers: await h.prisma.customer.count(), leads: await h.prisma.lead.count(), movements: await h.prisma.stockLedgerEntry.count(), returns: await h.prisma.returnOrder.count(),
});
const stone = async (sqft: number) => {
  const p = (await admin.gql(`mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name } }`, { input: {
    sku: `HT-STONE-${stamp()}`, name: 'Harness red granite', category: 'Granite', brand: 'Harness', finish: 'Polished', stoneType: 'granite', thicknessMm: 18,
    defaultMrpInclusive: 140, defaultNrpInclusive: 140, floorPriceInclusive: 100, mrpSource: 'MANUAL', taxClass: 'GST_18' } })).createProduct;
  await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: `HT-SG-${stamp()}`, lines: JSON.stringify([{ productId: p.id, sqft, enteredUnitCost: 85.5, rateUom: 'SQFT' }]) } });
  return p as { id: string; sku: string; name: string };
};
const shadeIn = (productId: string, pieces: number, shade: string) => admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, {
  input: { vendorName: 'Harness vendor', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: `HT-SH-${stamp()}`, lines: JSON.stringify([{ productId, receivedQuantity: pieces, enteredUnitCost: 30, rateUom: 'PC', shade }]) } });

describe('counter sale', () => {
  it('a walk-in pays cash and takes the goods: order, payment, slip and stock in one step', async () => {
    const p = await item(10);
    const sale = await sold(office, [{ productId: p.id, qty: 3 }], 3540);
    expect(sale).toMatchObject({ total: 3540, customer: { name: 'Walk-in', walkIn: true }, repeated: false, cancelled: false, canCancel: false });
    expect(sale.items).toEqual([expect.objectContaining({ sku: p.sku, quantity: 3, rate: 1000, amount: 3540 })]);
    expect(await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: sale.id } })).toMatchObject({ channel: 'counter', status: 'delivered', paymentStatus: 'paid', paymentMode: 'cash', customerId: WALK_IN_CUSTOMER_ID, ownerId: office.userId });
    expect(await h.prisma.customerPayment.findMany({ where: { salesOrderId: sale.id } })).toEqual([expect.objectContaining({ status: 'posted', paymentMode: 'cash', createdBy: office.userId })]);
    const [slip] = await h.prisma.dispatchChallan.findMany({ where: { salesOrderId: sale.id } });
    expect(slip).toMatchObject({ status: 'delivered', transportMode: 'self_pickup', vehicleNumber: null });
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 7, reserved: 0, available: 7 });
    expect((await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id: sale.id })).orderMoney).toMatchObject({ received: 3540, balance: 0 });
    // Nothing is left to do: no purchase, no dispatch job open, no note to the seller about their own sale.
    expect(await h.prisma.purchaseDemand.count({ where: { sourceOrderId: sale.id } })).toBe(0);
    expect((await h.prisma.dispatchJob.findUniqueOrThrow({ where: { salesOrderId: sale.id } })).status).toBe('delivered');
    expect(await h.prisma.notification.count({ where: { targetUserId: office.userId, entityId: { in: [sale.id, slip.id] } } })).toBe(0);
  });

  it('pressing twice, one after the other or at the same moment, is one sale', async () => {
    const p = await item(10);
    const once = input([{ productId: p.id, qty: 2 }], 2360);
    const both = await Promise.all([office.gqlRaw(MAKE, { input: once }), office.gqlRaw(MAKE, { input: once })]);
    expect(both.map(said)).toEqual(['', '']);
    const again = await office.gql(MAKE, { input: once });
    expect(new Set([...both.map((r) => r.data.makeCounterSale.id), again.makeCounterSale.id]).size).toBe(1);
    expect(again.makeCounterSale.repeated).toBe(true);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 8, reserved: 0 });
    expect(await h.prisma.customerPayment.count({ where: { salesOrderId: again.makeCounterSale.id } })).toBe(1);
    expect(said(await office.gqlRaw(MAKE, { input: { ...once, total: 1180, lines: JSON.stringify([{ productId: p.id, qty: 1 }]), payments: JSON.stringify([{ mode: 'cash', amount: 1180 }]) } }))).toMatch(/already saved as/);
  });

  it.each([
    ['the stock is held', QuotesService, 'createReservationsForSalesOrder'],
    ['the payment is saved', PaymentRequestsService, 'takeTx'],
    ['the slip is made', DispatchLoadService, 'makeDispatchLoad'],
  ])('a failure just after %s leaves nothing at all', async (_when, service, method) => {
    const p = await item(10);
    await sold(office, [{ productId: p.id, qty: 1 }], 1180); // the walk-in record exists from here on
    const before = await books(p.id);
    const target: any = h.app.get(service as any, { strict: false });
    const real = target[method].bind(target);
    const spy = jest.spyOn(target, method).mockImplementation(async (...args: any[]) => { await real(...args); throw new Error('Harness failure'); });
    const r = await sell(office, [{ productId: p.id, qty: 2 }], 2360, { customerMobile: uniquePhone(), customerName: 'Harness new buyer', payments: [{ mode: 'cash', amount: 1000 }, { mode: 'upi', amount: 1360, reference: 'HT-UPI' }] });
    expect(r.errors).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await books(p.id)).toEqual(before);
    await expectStockBooksAgree(h, p.id);
    jest.restoreAllMocks();
    await sold(office, [{ productId: p.id, qty: 2 }], 2360);
  });

  it('two sellers, one last piece: one sale, and the other is told', async () => {
    const p = await item(1);
    const results = await Promise.all([sell(office, [{ productId: p.id, qty: 1 }], 1180), sell(admin, [{ productId: p.id, qty: 1 }], 1180)]);
    expect(results.filter((r) => !r.errors)).toHaveLength(1);
    expect(said(results.find((r) => r.errors)!)).toMatch(/nothing is free to sell/);
    expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 0, reserved: 0 });
  });

  it('sells only what is free, and says who holds the rest', async () => {
    const p = await item(5);
    const other = await w.directOrder({ lines: [w.line({ qty: 4, productId: p.id, sku: p.sku, name: p.name })] });
    const r = await sell(office, [{ productId: p.id, qty: 2 }], 2360);
    expect(said(r)).toContain('only 1 pc is free to sell');
    expect(said(r)).toContain(other.orderNumber);
    expect(await w.balance(p.id)).toMatchObject({ onHand: 5, reserved: 4 });
    // The same item typed on two rows counts together.
    expect(said(await sell(office, [{ productId: p.id, qty: 1 }, { productId: p.id, qty: 1 }], 2360))).toMatch(/only 1 pc is free/);
  });

  describe('money', () => {
    it('part cash and part UPI, to the rupee; anything short, over or without a reference is refused', async () => {
      const p = await item(10);
      const line = [{ productId: p.id, qty: 1 }];
      const split = await sold(office, line, 1180, { payments: [{ mode: 'cash', amount: 500 }, { mode: 'upi', amount: 680, reference: 'HT-UPI-1' }] });
      expect(split.payments.map((row: any) => [row.mode, row.amount])).toEqual([['cash', 500], ['upi', 680]]);
      expect(new Set(split.payments.map((row: any) => row.receiptNumber)).size).toBe(2);
      expect((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: split.id } })).paymentStatus).toBe('paid');
      const before = await books(p.id);
      expect(said(await sell(office, line, 1180, { payments: [{ mode: 'cash', amount: 1179.99 }] }))).toMatch(/paid in full/);
      expect(said(await sell(office, line, 1180, { payments: [{ mode: 'cash', amount: 1000 }, { mode: 'cash', amount: 200 }] }))).toMatch(/add up to ₹1,200/);
      expect(said(await sell(office, line, 1180, { payments: [{ mode: 'upi', amount: 1180 }] }))).toMatch(/payment reference/);
      expect(said(await sell(office, line, 1000))).toMatch(/total is now ₹1,180/);
      expect(await books(p.id)).toEqual(before);
    });

    it('cash is taken only by someone who can confirm it; the refusal names who', async () => {
      const p = await item(10);
      const before = await books(p.id);
      const r = await sell(manager, [{ productId: p.id, qty: 1 }], 1180);
      expect(said(r)).toMatch(/You cannot take cash for a counter sale\. Ask .+ to take the cash/);
      expect(said(await sell(manager, [{ productId: p.id, qty: 1 }], 1180, { payments: [{ mode: 'cash', amount: 500 }, { mode: 'card', amount: 680, reference: '4411' }] }))).toMatch(/cannot take cash/);
      expect(await books(p.id)).toEqual(before);
      const card = await sold(manager, [{ productId: p.id, qty: 1 }], 1180, { payments: [{ mode: 'card', amount: 1180, reference: '4411' }] });
      expect(card.payments).toEqual([expect.objectContaining({ mode: 'card', amount: 1180 })]);
    });

    it('a typed rate is used; below the lowest price only an owner can sell; no GST when chosen', async () => {
      const p = await item(10); // floor 800
      expect((await sold(office, [{ productId: p.id, qty: 1, rate: 900 }], 1062)).total).toBe(1062);
      expect(said(await sell(office, [{ productId: p.id, qty: 1, rate: 700 }], 826))).toMatch(/below the owner floor rate/);
      expect((await sold(admin, [{ productId: p.id, qty: 1, rate: 700 }], 826)).total).toBe(826);
      expect(await sold(office, [{ productId: p.id, qty: 2 }], 2000, { taxMode: 'non_gst' })).toMatchObject({ total: 2000, gst: 0, taxMode: 'non_gst' });
    });
  });

  describe('goods', () => {
    it('12.35 sq ft of stone, exact in stock and money', async () => {
      const p = await stone(100);
      // 12.35 x 140 = 1,729.00 + 18% 311.22 = 2,040.22
      const sale = await sold(office, [{ productId: p.id, qty: 12.35 }], 2040.22);
      expect(sale.items[0]).toMatchObject({ quantity: 12.35, quantityText: '12.35 sq ft', rate: 140 });
      expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 8765, reserved: 0 });
      expect(said(await sell(office, [{ productId: p.id, qty: 1.234 }], 1))).toMatch(/two decimals/);
      expect(said(await sell(office, [{ productId: p.id, qty: 87.66 }], 1))).toMatch(/only 87\.65 sq ft is free.*87\.66 sq ft/);
    });

    it('a boxed tile sells in full boxes; other goods in whole pieces', async () => {
      const tile = await createBoxedTile(w, 4);
      await shadeIn(tile.id, 14, 'A');
      // 2 boxes x 4 pc x 500 = 4,000 + 18% = 4,720
      const sale = await sold(office, [{ productId: tile.id, qty: 2 }], 4720);
      expect(sale.items[0].quantityText).toBe('2 Box');
      expect(await expectStockBooksAgree(h, tile.id)).toMatchObject({ onHand: 6, reserved: 0 });
      expect(said(await sell(office, [{ productId: tile.id, qty: 1.5 }], 1))).toMatch(/whole/);
      expect(said(await sell(office, [{ productId: tile.id, qty: 2 }], 4720))).toMatch(/free to sell/);
    });

    it('one shade when one covers it; two shades need a reason, and it is kept', async () => {
      const tile = await createBoxedTile(w, 10);
      await shadeIn(tile.id, 10, 'A'); await shadeIn(tile.id, 30, 'B');
      const one = await sold(office, [{ productId: tile.id, qty: 2 }], 11800);
      expect(one.items[0].shades).toEqual(['B']);
      const before = await books(tile.id);
      expect(said(await sell(office, [{ productId: tile.id, qty: 2 }], 11800))).toMatch(/two shades would go/);
      expect(await books(tile.id)).toEqual(before);
      const two = await sold(office, [{ productId: tile.id, qty: 2 }], 11800, { mixedShadeReason: 'Customer saw both and agreed' });
      expect(two.items[0].shades.sort()).toEqual(['A', 'B']);
      expect(await h.prisma.reasonUse.count({ where: { use: 'mixed_shades', entityId: two.slips[0].id } })).toBe(1);
    });

    it('a scanned label or a full code gives the one item; a word gives a list with what is free', async () => {
      const p = await item(6);
      const lot = await h.prisma.inventoryLot.findFirstOrThrow({ where: { productId: p.id } });
      const { createInternalLabelJob: job } = await admin.gql(`mutation($input: InternalLabelJobInput!) { createInternalLabelJob(input: $input) }`, { input: { lotId: lot.id, quantity: 1 } });
      const label = await h.prisma.internalLabelInstance.findFirstOrThrow({ where: { labelJobId: job.id } });
      const find = async (text: string) => (await office.gql(ITEMS, { text })).counterItems;
      expect((await find(`MP-LABEL:${label.labelCode}`)).exact).toMatchObject({ id: p.id, free: 6, freeText: '6 pc' });
      expect((await find(p.sku.toLowerCase())).exact).toMatchObject({ id: p.id });
      expect(await find('Harness product')).toMatchObject({ exact: null });
      expect((await find('MP-LABEL:NOT-A-LABEL')).message).toMatch(/not known/);
      expect((await find(`no such thing ${stamp()}`)).message).toMatch(/Nothing matches/);
      expect(JSON.stringify(await find(p.sku))).not.toMatch(/cost/i);
    });
  });

  describe('a scanned batch', () => {
    const lots = (productId: string) => h.prisma.inventoryLot.findMany({ where: { productId }, orderBy: { receivedAt: 'asc' }, include: { balances: true } });
    /** On hand per batch, oldest first; every read also checks that the stock books agree. */
    const onHand = async (productId: string) => { await expectStockBooksAgree(h, productId); return (await lots(productId)).map((lot) => lot.balances.reduce((sum, row) => sum + row.onHand, 0)); };
    const scan = async (lotId: string) => {
      const { createInternalLabelJob: job } = await admin.gql(`mutation($input: InternalLabelJobInput!) { createInternalLabelJob(input: $input) }`, { input: { lotId, quantity: 1 } });
      const label = await h.prisma.internalLabelInstance.findFirstOrThrow({ where: { labelJobId: job.id } });
      return (await office.gql(ITEMS, { text: `MP-LABEL:${label.labelCode}` })).counterItems;
    };
    /** Which batch each slip line took, in base units. */
    const sentFrom = async (salesOrderId: string) => (await h.prisma.dispatchLine.findMany({ where: { salesOrderId }, orderBy: { packedQuantity: 'desc' } })).map((row) => [row.lotId, row.dispatchedQuantity]);
    const twoBatches = async (first = 5, second = 5) => { const p = await item(first); await w.receiveGoods({ productId: p.id, qty: second }); const [old, fresh] = await lots(p.id); return { p, old, fresh }; };

    it('the scan names its batch, and the newer batch in the hand is the one reduced', async () => {
      const { p, old, fresh } = await twoBatches();
      const found = await scan(fresh.id);
      expect(found.exact).toMatchObject({ id: p.id, free: 10, batch: { lotId: fresh.id, number: fresh.lotNumber, text: `Batch ${fresh.lotNumber}`, free: 5, freeText: '5 pc' } });
      const sale = await sold(office, [{ productId: p.id, qty: 2, batches: [{ lotId: fresh.id, qty: 2 }] }], 2360);
      expect(await onHand(p.id)).toEqual([5, 3]);
      expect(await sentFrom(sale.id)).toEqual([[fresh.id, 2]]);
      expect(sale.items[0].batches).toEqual([`Batch ${fresh.lotNumber}`]);
      expect((await h.prisma.lotReservation.findMany({ where: { reservation: { salesOrderId: sale.id } } })).map((row) => [row.lotId, row.quantity, row.status])).toEqual([[fresh.id, 2, 'dispatched']]);
      // Typed goods keep the usual choice, and a search says nothing about a batch.
      expect((await office.gql(ITEMS, { text: p.sku })).counterItems.exact.batch).toBeNull();
      await sold(office, [{ productId: p.id, qty: 1 }], 1180);
      expect(await onHand(p.id)).toEqual([4, 3]);
      // Undone: back into the same batch.
      await admin.gql(CANCEL, { id: sale.id, reason: 'Entered by mistake' });
      expect(await onHand(p.id)).toEqual([4, 5]);
      expect(old.id).not.toBe(fresh.id);
    });

    it('two scanned batches of one item, and some typed, are one line with each batch taken exactly', async () => {
      const { p, old, fresh } = await twoBatches();
      const sale = await sold(office, [{ productId: p.id, qty: 7, batches: [{ lotId: fresh.id, qty: 4 }, { lotId: old.id, qty: 1 }] }], 8260);
      expect(sale.items).toHaveLength(1);
      // 4 from the newer, 1 from the older, and the 2 typed from the oldest that is left.
      expect(await onHand(p.id)).toEqual([2, 1]);
      expect(await sentFrom(sale.id)).toEqual([[fresh.id, 4], [old.id, 3]]);
    });

    it('not enough in the scanned batch: says what it has and who holds the rest; the seller chooses to take the rest elsewhere', async () => {
      const { p, old, fresh } = await twoBatches();
      // Another order holds 5 of the older and 3 of the newer.
      const other = await w.directOrder({ lines: [w.line({ qty: 8, productId: p.id, sku: p.sku, name: p.name })] });
      await w.receiveGoods({ productId: p.id, qty: 6 });
      const last = (await lots(p.id))[2];
      const before = await books(p.id);
      const refusal = said(await sell(office, [{ productId: p.id, qty: 4, batches: [{ lotId: fresh.id, qty: 4 }] }], 4720));
      expect(refusal).toContain(`batch ${fresh.lotNumber} has only 2 pc free, and you entered 4 pc from it`);
      expect(refusal).toContain(`3 pc of it is held for ${other.orderNumber} (3 pc)`);
      expect(refusal).toMatch(/Take the rest from another batch/);
      expect(await books(p.id)).toEqual(before);
      const sale = await sold(office, [{ productId: p.id, qty: 4, batches: [{ lotId: fresh.id, qty: 2 }] }], 4720);
      expect(new Map(await sentFrom(sale.id) as any)).toEqual(new Map([[fresh.id, 2], [last.id, 2]]));
      expect(await onHand(p.id)).toEqual([5, 3, 4]);
      expect(await h.prisma.lotReservation.count({ where: { lotId: old.id, status: 'reserved', salesOrderLine: { salesOrderId: other.id } } })).toBe(1);
    });

    it('a second shade needs a reason; the rest of a scanned batch keeps to its shade when it can', async () => {
      const tile = await createBoxedTile(w, 10);
      await shadeIn(tile.id, 30, 'A'); await shadeIn(tile.id, 10, 'B'); await shadeIn(tile.id, 20, 'B');
      const [a, b] = await lots(tile.id);
      expect((await scan(b.id)).exact.batch).toMatchObject({ text: `Batch ${b.lotNumber}, Shade B`, free: 1, freeText: '1 Box' });
      const before = await books(tile.id);
      const mixed = [{ productId: tile.id, qty: 2, batches: [{ lotId: b.id, qty: 1 }, { lotId: a.id, qty: 1 }] }];
      expect(said(await sell(office, mixed, 11800))).toMatch(/two shades would go/);
      expect(await books(tile.id)).toEqual(before);
      // 1 box scanned and 1 from anywhere: the older shade A could cover it, but B matches what is in the hand.
      const same = await sold(office, [{ productId: tile.id, qty: 2, batches: [{ lotId: b.id, qty: 1 }] }], 11800);
      expect(same.items[0].shades).toEqual(['B']);
      expect(await onHand(tile.id)).toEqual([30, 0, 10]);
      const c = (await lots(tile.id))[2];
      const both = await sold(office, [{ productId: tile.id, qty: 2, batches: [{ lotId: c.id, qty: 1 }, { lotId: a.id, qty: 1 }] }], 11800, { mixedShadeReason: 'For different rooms' });
      expect(both.items[0].shades.sort()).toEqual(['A', 'B']);
      expect(await onHand(tile.id)).toEqual([20, 0, 0]);
      expect(await h.prisma.reasonUse.count({ where: { use: 'mixed_shades', entityId: both.slips[0].id } })).toBe(1);
    });

    it('pressing twice takes the batch once', async () => {
      const { p, fresh } = await twoBatches();
      const once = input([{ productId: p.id, qty: 2, batches: [{ lotId: fresh.id, qty: 2 }] }], 2360);
      const both = await Promise.all([office.gqlRaw(MAKE, { input: once }), office.gqlRaw(MAKE, { input: once })]);
      expect(both.map(said)).toEqual(['', '']);
      expect(both[0].data.makeCounterSale.id).toBe(both[1].data.makeCounterSale.id);
      expect(await onHand(p.id)).toEqual([5, 3]);
    });

    it('12.35 sq ft from the scanned stone batch', async () => {
      const p = await stone(100);
      await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: p.id, sqft: 20.5, enteredUnitCost: 85.5, rateUom: 'SQFT' }]) } });
      const [, fresh] = await lots(p.id);
      expect((await scan(fresh.id)).exact).toMatchObject({ area: true, batch: { free: 20.5, freeText: '20.50 sq ft' } });
      await sold(office, [{ productId: p.id, qty: 12.35, batches: [{ lotId: fresh.id, qty: 12.35 }] }], 2040.22);
      expect(await onHand(p.id)).toEqual([10000, 815]);
      expect(said(await sell(office, [{ productId: p.id, qty: 8.16, batches: [{ lotId: fresh.id, qty: 8.16 }] }], 1))).toMatch(/has only 8\.15 sq ft free, and you entered 8\.16 sq ft/);
    });

    it('a batch of another item, and more from batches than is sold, are refused', async () => {
      const { p } = await twoBatches(); const other = await item(5); const [wrong] = await lots(other.id); const [mine] = await lots(p.id);
      const before = await books(p.id);
      expect(said(await sell(office, [{ productId: p.id, qty: 1, batches: [{ lotId: wrong.id, qty: 1 }] }], 1180))).toMatch(/Scan its label again/);
      expect(said(await sell(office, [{ productId: p.id, qty: 1, batches: [{ lotId: mine.id, qty: 2 }] }], 1180))).toMatch(/add up to more/);
      expect(await books(p.id)).toEqual(before);
    });
  });

  describe('who bought', () => {
    it('a known mobile uses that customer; a new one asks for the name and is then a customer', async () => {
      const p = await item(10);
      const known = await w.createCustomer();
      const phone = (await h.prisma.customer.findUniqueOrThrow({ where: { id: known.id } })).mobile;
      expect((await office.gql(`query($m: String!) { counterCustomer(mobile: $m) }`, { m: `+91 ${phone}` })).counterCustomer).toMatchObject({ id: known.id, name: known.name });
      expect((await sold(office, [{ productId: p.id, qty: 1 }], 1180, { customerMobile: `+91 ${phone}` })).customer).toMatchObject({ id: known.id, walkIn: false });
      const fresh = uniquePhone();
      expect(said(await sell(office, [{ productId: p.id, qty: 1 }], 1180, { customerMobile: fresh }))).toMatch(/new\. Enter the customer name/);
      expect(said(await sell(office, [{ productId: p.id, qty: 1 }], 1180, { customerMobile: '12345' }))).toMatch(/10-digit/);
      const sale = await sold(office, [{ productId: p.id, qty: 1 }], 1180, { customerMobile: fresh, customerName: 'Harness new buyer' });
      expect(await h.prisma.customer.findUniqueOrThrow({ where: { id: sale.customer.id } })).toMatchObject({ name: 'Harness new buyer', mobile: fresh, isWalkIn: false });
      await assertLedger(h, admin, sale.customer.id);
    });

    it('there is one walk-in record, and it stays out of lists, duplicate checks, dues and other orders', async () => {
      const p = await item(10);
      await Promise.all([sold(office, [{ productId: p.id, qty: 1 }], 1180), sold(admin, [{ productId: p.id, qty: 1 }], 1180)]);
      expect(await h.prisma.customer.count({ where: { isWalkIn: true } })).toBe(1);
      expect((await h.prisma.appSetting.findFirstOrThrow()).counterCustomerId).toBe(WALK_IN_CUSTOMER_ID);
      expect(await h.prisma.lead.count({ where: { customerId: WALK_IN_CUSTOMER_ID } })).toBe(1);
      const list = (await admin.gql(`query { customers(search: "Walk-in", take: 100) { id } }`)).customers;
      expect(list.map((row: any) => row.id)).not.toContain(WALK_IN_CUSTOMER_ID);
      expect(JSON.stringify((await admin.gql(`query { customerDuplicateCandidates(name: "Walk-in") }`)).customerDuplicateCandidates)).not.toContain(WALK_IN_CUSTOMER_ID);
      const found = (await admin.gql(`query { searchEverything(query: "Walk-in") }`)).searchEverything;
      expect(found.filter((group: any) => ['customers', 'leads'].includes(group.key)).flatMap((group: any) => group.items.map((row: any) => row.id))).not.toEqual(expect.arrayContaining([WALK_IN_CUSTOMER_ID]));
      const accounts = (await admin.gql(`query { receivablesDashboard(search: "Walk-in", take: 300) }`)).receivablesDashboard.accounts;
      expect(accounts.map((row: any) => row.customerId)).not.toContain(WALK_IN_CUSTOMER_ID);
      expect(said(await admin.gqlRaw(`mutation($id: ID!) { updateCustomer(id: $id, input: { name: "Someone" }) { id } }`, { id: WALK_IN_CUSTOMER_ID }))).toMatch(/Walk-in is for counter sales without a name/);
      const direct = await admin.gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, { input: { customerId: WALK_IN_CUSTOMER_ID, ownerId: w.ownerId, paymentMode: 'credit', lines: JSON.stringify([w.line({ qty: 1 })]) } });
      expect(said(direct)).toMatch(/Walk-in is for counter sales without a name/);
    });

    it('walk-in sales count in the month under Walk-in, and a cancelled one does not', async () => {
      const p = await item(3);
      const month = async () => { const r = (await admin.gql(`query { customerMonths(search: "Walk-in") }`)).customerMonths.rows.find((row: any) => row.customerId === WALK_IN_CUSTOMER_ID); return [r?.orders || 0, paise(r?.ordered), paise(r?.received), paise(r?.closing)]; };
      const [orders, ordered, received, closing] = await month();
      const sale = await sold(office, [{ productId: p.id, qty: 1 }], 1180);
      expect(await month()).toEqual([orders + 1, ordered + 118000, received + 118000, closing]);
      await admin.gql(CANCEL, { id: sale.id, reason: 'Entered by mistake' });
      expect(await month()).toEqual([orders, ordered, received, closing]);
    });
  });

  describe('rights', () => {
    it('office, sales manager, owner and admin sell; sales, dispatch and stock do not until they get the right', async () => {
      const p = await item(10);
      for (const role of ['sales', 'dispatch_ops', 'inventory_manager']) {
        const s = await h.as(role);
        expect(isRefused((await sell(s, [{ productId: p.id, qty: 1 }], 1180)).errors)).toBe(true);
        expect(isRefused((await s.gqlRaw(TODAY)).errors)).toBe(true);
        expect(isRefused((await s.gqlRaw(ITEMS, { text: p.sku })).errors)).toBe(true);
      }
      await sold(await h.as('owner'), [{ productId: p.id, qty: 1 }], 1180);
      const made = await createUser(h, admin, 'sales');
      const allow = (permissionOverrides: Record<string, boolean>) => h.prisma.user.update({ where: { id: made.id }, data: { permissionOverrides } });
      await allow({ 'counter_sale.manage': true });
      const seller = await loginAs(h, made.email, made.password);
      expect(said(await sell(seller, [{ productId: p.id, qty: 1 }], 1180))).toMatch(/cannot take cash/);
      const sale = await sold(seller, [{ productId: p.id, qty: 1 }], 1180, { payments: [{ mode: 'upi', amount: 1180, reference: 'HT-U' }] });
      expect(sale.slips).toHaveLength(1);
      // Their own sales only; and a right switched off beats the role.
      expect((await seller.gql(TODAY)).counterSalesToday).toMatchObject({ everyone: false, count: 1, total: 1180, totals: [{ mode: 'upi', amount: 1180 }] });
      const off = await createUser(h, admin, 'office_staff');
      await h.prisma.user.update({ where: { id: off.id }, data: { permissionOverrides: { 'counter_sale.manage': false } } });
      expect(isRefused((await sell(await loginAs(h, off.email, off.password), [{ productId: p.id, qty: 1 }], 1180)).errors)).toBe(true);
    });

    it('another seller cannot open a sale that is not theirs; an owner sees everyone', async () => {
      const p = await item(3);
      const sale = await sold(office, [{ productId: p.id, qty: 1 }], 1180);
      const open = `query($id: ID!) { counterSale(id: $id) }`;
      expect(said(await manager.gqlRaw(open, { id: sale.id }))).toMatch(/not found/);
      expect((await admin.gql(open, { id: sale.id })).counterSale.canCancel).toBe(true);
      expect((await admin.gql(TODAY)).counterSalesToday).toMatchObject({ everyone: true });
    });
  });

  describe('cancel on the same day', () => {
    it('brings back the goods and the money, cancels the order, and does it once', async () => {
      const p = await item(10); const s = await stone(50);
      const sale = await sold(office, [{ productId: p.id, qty: 2 }, { productId: s.id, qty: 12.35 }], 4400.22, { customerMobile: uniquePhone(), customerName: 'Harness undo', payments: [{ mode: 'cash', amount: 400.22 }, { mode: 'upi', amount: 4000, reference: 'HT-U2' }] });
      expect(said(await office.gqlRaw(CANCEL, { id: sale.id, reason: 'Entered by mistake' }))).toMatch(/Only an owner or admin/);
      expect(said(await admin.gqlRaw(CANCEL, { id: sale.id, reason: '' }))).toMatch(/Choose why/);
      const [a, b] = await Promise.all([admin.gqlRaw(CANCEL, { id: sale.id, reason: 'Entered by mistake' }), admin.gqlRaw(CANCEL, { id: sale.id, reason: 'Entered by mistake' })]);
      expect([said(a), said(b)]).toEqual(['', '']);
      expect(a.data.cancelCounterSale).toMatchObject({ cancelled: true, cancelReason: 'Entered by mistake', canCancel: false });
      expect((await w.order(sale.id))!.status).toBe('cancelled');
      expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 10, reserved: 0, available: 10 });
      expect(await expectStockBooksAgree(h, s.id)).toMatchObject({ onHand: 5000, reserved: 0, available: 5000 });
      expect(await h.prisma.returnOrder.count({ where: { salesOrderId: sale.id } })).toBe(1);
      const paid = await h.prisma.customerPayment.findMany({ where: { salesOrderId: sale.id } });
      expect(paid.map((row) => [Number(row.unappliedAmount), (row.metadata as any).advanceRefund.paymentMode]).sort()).toEqual([[0, 'cash'], [0, 'upi']]);
      const out = await h.prisma.customerLedgerEntry.findMany({ where: { customerId: sale.customer.id, sourceType: 'AdvanceRefund' } });
      expect(out.reduce((sum, row) => sum + paise(row.debit), 0)).toBe(440022);
      expect((await assertLedger(h, admin, sale.customer.id)).ledger).toBe(0);
      const today = (await admin.gql(TODAY)).counterSalesToday.sales.find((row: any) => row.id === sale.id);
      expect(today.payments.every((row: any) => row.amount === row.givenBack)).toBe(true);
    });

    it('a failure while giving the money back undoes the return and the cancel too', async () => {
      const p = await item(4);
      const sale = await sold(office, [{ productId: p.id, qty: 2 }], 2360);
      const before = await books(p.id);
      const target: any = h.app.get(ReceivablesService, { strict: false });
      const real = target.refundOrderAdvance.bind(target);
      jest.spyOn(target, 'refundOrderAdvance').mockImplementation(async (...args: any[]) => { await real(...args); throw new Error('Harness failure'); });
      expect((await admin.gqlRaw(CANCEL, { id: sale.id, reason: 'Entered by mistake' })).errors).toBeTruthy();
      expect(await books(p.id)).toEqual(before);
      expect((await w.order(sale.id))!.status).toBe('delivered');
    });

    it('not on another day, and not after some goods came back: a return is offered instead', async () => {
      const p = await item(6);
      const old = await sold(office, [{ productId: p.id, qty: 1 }], 1180);
      await h.prisma.salesOrder.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 86400000) } });
      expect(said(await admin.gqlRaw(CANCEL, { id: old.id, reason: 'Entered by mistake' }))).toMatch(/not made today\. Record a return/);
      const part = await sold(office, [{ productId: p.id, qty: 2 }], 2360, { customerMobile: uniquePhone(), customerName: 'Harness part return' });
      const line = await h.prisma.dispatchLine.findFirstOrThrow({ where: { salesOrderId: part.id } });
      await admin.gql(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: { salesOrderId: part.id, challanId: part.slips[0].id, locationId: w.location.id, reason: 'Extra quantity left over', refundAmount: 0, receive: true, idempotencyKey: stamp(), lines: JSON.stringify([{ dispatchLineId: line.id, productId: p.id, quantity: 1, disposition: 'resell' }]) } });
      expect(said(await admin.gqlRaw(CANCEL, { id: part.id, reason: 'Entered by mistake' }))).toMatch(/already came back\. Record a return/);
      const plain = await w.directOrder({ qty: 1 });
      expect(said(await admin.gqlRaw(CANCEL, { id: plain.id, reason: 'Entered by mistake' }))).toMatch(/not found/);
    });
  });

  describe('found by a second pair of eyes', () => {
    const WALK_IN = /Walk-in is for counter sales without a name/;
    const WHERE_TO_GO = /Cancel the sale .*or record a return/;
    const money = async (id: string) => (await admin.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id })).orderMoney;
    const upi = (amount: number) => ({ payments: [{ mode: 'upi', amount, reference: 'HT-UPI-R' }] });
    beforeAll(async () => { const p = await item(1); await sold(office, [{ productId: p.id, qty: 1 }], 1180); }); // the walk-in record exists

    it('nothing but a counter sale can be made for the walk-in record, whichever way its id comes in', async () => {
      const lines = JSON.stringify([w.line({ qty: 1 })]);
      const id = WALK_IN_CUSTOMER_ID;
      const tries: Array<[string, string, Record<string, any>]> = [
        ['quote', `mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id } }`, { input: { customerId: id, ownerId: w.ownerId, title: 'x', lines } }],
        ['quote on its lead', `mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id } }`, { input: { customerId: w.customer.id, leadId: 'walk-in-lead', ownerId: w.ownerId, title: 'x', lines } }],
        ['credit order', `mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, { input: { customerId: ` ${id} `, ownerId: w.ownerId, paymentMode: 'credit', lines } }],
        ['credit order, id far in', `mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, { input: { customerId: `${id}${' '.repeat(100)}`, ownerId: w.ownerId, paymentMode: 'credit', lines } }],
        ['billing name, id far in', `mutation($input: CustomerBillingProfileInput!) { saveCustomerBillingProfile(input: $input) }`, { input: { customerId: `${' '.repeat(5000)}${id}`, name: 'Some Firm' } }],
        ['payment on account', `mutation($input: CustomerPaymentInput!) { recordCustomerPayment(input: $input) }`, { input: { customerId: id, paymentMode: 'upi', reference: 'x', amount: 10, idempotencyKey: stamp() } }],
        ['lead', `mutation($input: CreateLeadInput!) { createLead(input: $input) { id } }`, { input: { customerId: id, title: 'x', source: 'Website', ownerId: w.ownerId } }],
        ['billing name', `mutation($input: CustomerBillingProfileInput!) { saveCustomerBillingProfile(input: $input) }`, { input: { customerId: id, name: 'Some Firm' } }],
        ['credit limit', `mutation($id: ID!, $input: CustomerCreditProfileInput!) { updateCustomerCreditProfile(customerId: $id, input: $input) }`, { id, input: { creditLimit: 5000 } }],
        ['collection task', `mutation($input: CollectionTaskInput!) { createCollectionTask(input: $input) }`, { input: { customerId: id, note: 'x' } }],
        ['edit', `mutation($id: ID!) { updateCustomer(id: $id, input: { name: "Someone" }) { id } }`, { id }],
        ['delete', `mutation($id: ID!) { deleteCustomer(id: $id) { id } }`, { id }],
        ['delete its lead', `mutation($id: ID!) { deleteLead(id: $id) { id } }`, { id: 'walk-in-lead' }],
      ];
      for (const [what, query, variables] of tries) expect([what, said(await admin.gqlRaw(query, variables))]).toEqual([what, expect.stringMatching(WALK_IN)]);
      expect(await h.prisma.lead.count({ where: { customerId: id } })).toBe(1);
      expect(await h.prisma.quote.count({ where: { customerId: id } })).toBe(0);
    });

    it('goods of a walk-in still come back on another day, and the money above the bill is refunded, never put on an account', async () => {
      const p = await item(5);
      const sale = await sold(office, [{ productId: p.id, qty: 2 }], 2360, upi(2360));
      await h.prisma.salesOrder.update({ where: { id: sale.id }, data: { createdAt: new Date(Date.now() - 86400000) } });
      const line = await h.prisma.dispatchLine.findFirstOrThrow({ where: { salesOrderId: sale.id } });
      const back = await admin.gqlRaw(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: { salesOrderId: sale.id, challanId: sale.slips[0].id, customerId: WALK_IN_CUSTOMER_ID, locationId: w.location.id, reason: 'Extra quantity left over', refundAmount: 0, receive: true, idempotencyKey: stamp(), lines: JSON.stringify([{ dispatchLineId: line.id, productId: p.id, quantity: 2, disposition: 'resell' }]) } });
      expect(said(back)).toBe('');
      await w.cancelOrder(sale.id, 'Customer changed their mind');
      const id = sale.payments[0].id;
      expect(said(await admin.gqlRaw(`mutation($id: ID!) { moveAdvanceToAccount(paymentId: $id, reason: "Order was cancelled") }`, { id }))).toMatch(/walk-in.*Refund it/i);
      const owing = await w.directOrder({ qty: 1 });
      expect(said(await admin.gqlRaw(`mutation($id: ID!, $order: ID!) { moveReceiptToOrder(paymentId: $id, salesOrderId: $order, reason: "Order was cancelled") }`, { id, order: owing.id }))).toMatch(/walk-in.*Refund it/i);
      expect((await h.prisma.customerPayment.findUniqueOrThrow({ where: { id } })).salesOrderId).toBe(sale.id);
      expect(said(await admin.gqlRaw(`mutation($id: ID!) { refundOrderAdvance(paymentId: $id, reason: "Order was cancelled", refundMode: "upi") }`, { id }))).toBe('');
      expect(Number((await h.prisma.customerPayment.findUniqueOrThrow({ where: { id } })).unappliedAmount)).toBe(0);
    });

    it('a return of an invoiced walk-in sale is paid out in cash or not at all, never kept as credit', async () => {
      const p = await item(5);
      const sale = await sold(office, [{ productId: p.id, qty: 1 }], 1180);
      await w.invoice(sale.id, sale.slips[0].id);
      const line = await h.prisma.dispatchLine.findFirstOrThrow({ where: { salesOrderId: sale.id } });
      const back = (refundMode: string) => admin.gqlRaw(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, { input: { salesOrderId: sale.id, challanId: sale.slips[0].id, customerId: WALK_IN_CUSTOMER_ID, locationId: w.location.id, reason: 'Extra quantity left over', refundMode, refundAmount: 1180, receive: true, idempotencyKey: stamp(), lines: JSON.stringify([{ dispatchLineId: line.id, productId: p.id, sku: p.sku, name: p.name, quantity: 1, disposition: 'resell' }]) } });
      for (const mode of ['store_credit', 'order_adjustment']) expect(said(await back(mode))).toMatch(/walk-in sale.*Cash refund paid now/);
      expect(await h.prisma.creditNote.count({ where: { salesOrderId: sale.id } })).toBe(0);
      expect(said(await back('refund'))).toBe('');
      expect(Number((await h.prisma.creditNote.findFirstOrThrow({ where: { salesOrderId: sale.id } })).unappliedAmount)).toBe(0);
    });

    const cancelPayment = (id: string) => admin.gqlRaw(`mutation($id: ID!) { voidCustomerPayment(id: $id, reason: "Cheque bounced") }`, { id });
    const fixPayment = async (id: string, input: Record<string, any>) => { const row = await h.prisma.customerPayment.findUniqueOrThrow({ where: { id } }); return admin.gqlRaw(`mutation($id: ID!, $input: CorrectPaymentInput!, $at: String!) { correctPayment(id: $id, input: $input, reason: "Reference was wrong", expectedUpdatedAt: $at) }`, { id, at: row.updatedAt.toISOString(), input: { amount: 2360, paymentMode: row.paymentMode, reference: row.reference, ...input } }); };
    const charge = (id: string) => admin.gqlRaw(`mutation($id: ID!, $c: String!) { setOrderCharges(salesOrderId: $id, charges: $c, reason: "Vehicle size changed") }`, { id, c: JSON.stringify([{ kind: 'freight', label: 'Freight', amount: 500 }]) });

    it('a walk-in sale cannot be turned into a due: charges, payment cancelled or made smaller, more ordered', async () => {
      const p = await item(9);
      const sale = await sold(office, [{ productId: p.id, qty: 2 }], 2360, upi(2360));
      // The order page does not offer what would be refused.
      expect((await admin.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: sale.id })).salesOrderDetail.canChangeCharges).toBe(false);
      const id = sale.payments[0].id;
      for (const refused of [await charge(sale.id), await cancelPayment(id), await fixPayment(id, { amount: 2000 })]) expect(said(refused)).toMatch(WHERE_TO_GO);
      const [line] = await h.prisma.salesOrderLine.findMany({ where: { salesOrderId: sale.id } });
      expect(said(await admin.gqlRaw(`mutation($input: IncreaseOrderLineInput!) { increaseOrderLine(input: $input) }`, { input: { salesOrderLineId: line.id, newQuantity: 3, reason: 'Customer needs more', idempotencyKey: stamp() } }))).toMatch(/new order/);
      expect(await money(sale.id)).toMatchObject({ bill: 2360, received: 2360, balance: 0 });
      // A wrong reference can still be put right, and the sale can still be cancelled the same day.
      expect(said(await fixPayment(id, { reference: 'HT-UPI-RIGHT' }))).toBe('');
      await admin.gql(CANCEL, { id: sale.id, reason: 'Entered by mistake' });
      expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 9 });
    });

    it('a named customer whose cheque bounced owes the money everywhere, and pays it later', async () => {
      const p = await item(9);
      const sale = await sold(office, [{ productId: p.id, qty: 2 }], 2360, { customerMobile: uniquePhone(), customerName: 'Harness bounced', payments: [{ mode: 'cheque', amount: 2360, reference: '000123' }] });
      const customer = sale.customer.id;
      expect(said(await charge(sale.id))).toMatch(WHERE_TO_GO); // charges stay closed for everyone
      // Only the people who may cancel any payment, and only with a reason.
      expect(isRefused((await office.gqlRaw(`mutation($id: ID!) { voidCustomerPayment(id: $id, reason: "Cheque bounced") }`, { id: sale.payments[0].id })).errors)).toBe(true);
      expect(said(await admin.gqlRaw(`mutation($id: ID!) { voidCustomerPayment(id: $id) }`, { id: sale.payments[0].id }))).toMatch(/Choose why/);
      expect(said(await cancelPayment(sale.payments[0].id))).toBe('');
      const owes = async () => {
        const [account, due, page] = [
          (await admin.gql(`query($id: ID!) { customerAccount(customerId: $id) }`, { id: customer })).customerAccount.summary.sentDue,
          (await admin.gql(`query($s: String) { cashOrdersDue(search: $s, take: 50) }`, { s: sale.orderNumber })).cashOrdersDue.rows.find((row: any) => row.salesOrderId === sale.id)?.balance || 0,
          (await admin.gql(`query($id: ID!) { customerPage(id: $id) }`, { id: customer })).customerPage.money.toPay,
        ];
        return [account, due, page, (await money(sale.id)).balance];
      };
      expect(await owes()).toEqual([2360, 2360, 2360, 2360]);
      expect(said(await admin.gqlRaw(CANCEL, { id: sale.id, reason: 'Entered by mistake' }))).toMatch(/payment of .+ was cancelled or changed.*record a return.*take the payment on the order/i);
      expect((await admin.gql(`query($id: ID!) { counterSale(id: $id) }`, { id: sale.id })).counterSale).toMatchObject({ canCancel: false, cancelRefusal: expect.stringMatching(/take the payment on the order/i) });
      await office.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: sale.id, amount: 2360, paymentMode: 'cash', idempotencyKey: stamp() } });
      expect(await owes()).toEqual([0, 0, 0, 0]);
      expect((await h.prisma.salesOrder.findUniqueOrThrow({ where: { id: sale.id } })).paymentStatus).toBe('paid');
      await assertLedger(h, admin, customer);
    });

    it('a named customer who paid less than was typed owes the rest', async () => {
      const p = await item(9);
      const sale = await sold(office, [{ productId: p.id, qty: 2 }], 2360, { ...upi(2360), customerMobile: uniquePhone(), customerName: 'Harness short' });
      expect(said(await fixPayment(sale.payments[0].id, { amount: 2000 }))).toBe('');
      expect(await money(sale.id)).toMatchObject({ received: 2000, balance: 360 });
      await assertLedger(h, admin, sale.customer.id);
    });

    it('a walk-in cannot pay by cheque, alone or in part, or by a later correction', async () => {
      const CHEQUE = /^Take a cheque only from a customer whose mobile you have entered\.$/;
      const p = await item(9);
      const before = await books(p.id);
      const line = [{ productId: p.id, qty: 1 }];
      expect(said(await sell(office, line, 1180, { payments: [{ mode: 'cheque', amount: 1180, reference: '000124' }] }))).toMatch(CHEQUE);
      expect(said(await sell(office, line, 1180, { payments: [{ mode: 'cash', amount: 180 }, { mode: 'cheque', amount: 1000, reference: '000124' }] }))).toMatch(CHEQUE);
      expect(await books(p.id)).toEqual(before);
      const sale = await sold(office, [{ productId: p.id, qty: 2 }], 2360, upi(2360));
      expect(said(await fixPayment(sale.payments[0].id, { paymentMode: 'cheque', reference: '000125' }))).toMatch(CHEQUE);
    });

    it('the walk-in guard looks only where ids are, at the same cost for any size of input, and no change hides an id deeper', async () => {
      expect(namesWalkIn({ customerIds: ['a', WALK_IN_CUSTOMER_ID] })).toBe(true);
      const looked: string[] = [];
      const rows = new Proxy([], { get: (_t, key) => { looked.push(String(key)); return undefined; }, ownKeys: () => { looked.push('keys'); return []; } });
      expect(namesWalkIn({ input: { customerId: 'c1', rows, base64: 'A'.repeat(1e6) } })).toBe(false);
      expect(looked).toEqual([]);
      // Every customer or lead id a mutation takes is an argument or a field of an input: where the guard looks.
      const schema = h.app.get(GraphQLSchemaHost, { strict: false }).schema;
      const deep: string[] = [];
      const visit = (type: any, path: string, depth: number) => {
        const named = getNamedType(type);
        if (!isInputObjectType(named) || depth > 5) return;
        for (const field of Object.values(named.getFields())) {
          if (/^(customer|lead)Ids?$/.test(field.name) && depth > 1) deep.push(`${path}.${field.name}`);
          visit(field.type, `${path}.${field.name}`, depth + 1);
        }
      };
      for (const field of Object.values(schema.getMutationType()!.getFields())) for (const arg of field.args) visit(arg.type, `${field.name}.${arg.name}`, 1);
      expect(deep).toEqual([]);
    });

    it('without "Record a payment" the page says so at once, and who can give it; cash is explained before it is chosen', async () => {
      const p = await item(2);
      const made = await createUser(h, admin, 'office_staff');
      await h.prisma.user.update({ where: { id: made.id }, data: { permissionOverrides: { 'payments.record': false } } });
      const s = await loginAs(h, made.email, made.password);
      const today = (await s.gql(TODAY)).counterSalesToday;
      expect(today.blocked).toMatch(/also need the right "Record a payment"\. Ask .+ to switch it on/);
      expect(said(await sell(s, [{ productId: p.id, qty: 1 }], 1180, upi(1180)))).toBe(today.blocked);
      expect((await office.gql(TODAY)).counterSalesToday).toMatchObject({ blocked: null, notMine: [], ask: null });
      expect((await manager.gql(TODAY)).counterSalesToday).toMatchObject({ blocked: null, notMine: expect.arrayContaining(['cash']), ask: expect.any(String) });
    });

    it('the same key with anything different is refused; the key finds the sale it made, for its seller only', async () => {
      const p = await item(9);
      const find = async (s: Session, key: string) => (await s.gql(`query($key: String!) { counterSaleByKey(idempotencyKey: $key) }`, { key })).counterSaleByKey;
      const once = input([{ productId: p.id, qty: 1 }], 1180, upi(1180));
      expect(await find(office, once.idempotencyKey)).toBeNull();
      const { makeCounterSale: sale } = await office.gql(MAKE, { input: once });
      expect((await find(office, once.idempotencyKey)).id).toBe(sale.id);
      expect(await find(manager, once.idempotencyKey)).toBeNull();
      // Every change below keeps the total at 1,180.
      const changes = [
        { payments: JSON.stringify([{ mode: 'upi', amount: 1180, reference: 'ANOTHER' }]) }, { payments: JSON.stringify([{ mode: 'cash', amount: 1180 }]) },
        { customerMobile: uniquePhone(), customerName: 'Someone else' }, { taxMode: 'non_gst', lines: JSON.stringify([{ productId: p.id, qty: 1, rate: 1180 }]) },
        { lines: JSON.stringify([{ productId: p.id, qty: 2, rate: 500 }]) },
      ];
      for (const change of changes) {
        const r = await office.gqlRaw(MAKE, { input: { ...once, ...change } });
        expect(said(r)).toMatch(/already saved as/);
        expect(r.errors?.[0].extensions.code).toBe('COUNTER_SALE_SAVED');
      }
      expect((await office.gql(MAKE, { input: once })).makeCounterSale).toMatchObject({ id: sale.id, repeated: true });
      expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 8 });
    });

    it('a new mobile added on the customer form at the same instant is one customer', async () => {
      const p = await item(2);
      const mobile = uniquePhone();
      let made: any;
      // The customer form holds the number while the sale starts, and saves a moment later.
      const form = h.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `customer-mobile:${mobile}`);
        made = sell(office, [{ productId: p.id, qty: 1 }], 1180, { customerMobile: mobile, customerName: 'From the counter' }).then((r) => r);
        await new Promise((resolve) => setTimeout(resolve, 700));
        return tx.customer.create({ data: { id: `HT-CUST-${stamp()}`, name: 'From the form', mobile, siteAddress: '', city: '', tags: [], updatedAt: new Date() } });
      }, { timeout: 15000 });
      const customer = await form;
      const r = await made;
      expect(said(r)).toBe('');
      expect(r.data.makeCounterSale.customer).toMatchObject({ id: customer.id, name: 'From the form' });
      expect(await h.prisma.customer.count({ where: { mobile } })).toBe(1);
      expect(await expectStockBooksAgree(h, p.id)).toMatchObject({ onHand: 1 });
    });

    it('a rate above the MRP is allowed, as on a direct order', async () => {
      const p = await item(2); // MRP 1,180
      expect((await sold(office, [{ productId: p.id, qty: 1, rate: 1300 }], 1534, upi(1534))).total).toBe(1534);
    });
  });
});
