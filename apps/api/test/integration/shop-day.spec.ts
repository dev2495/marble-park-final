/**
 * Whole days at the shop, from the first quote to the last rupee. Each person does only their own part,
 * through the same actions the screens use, and stock and money are checked after every step.
 */
import { Harness, Session, World, stamp } from '../harness';
import { approveCount, createCount, expectStockBooksAgree, lotsAt, orderLines } from '../stock-helpers';
import { paise } from '../money-support';
import { SIGNED, Transport, ok, today } from '../transport-helpers';

let h: Harness; let owner: Session; let sales: Session; let manager: Session; let office: Session; let stock: Session; let driver: Session; let t: Transport;
beforeAll(async () => {
  h = await Harness.boot();
  owner = await h.as('owner'); sales = await h.as('sales'); manager = await h.as('sales_manager'); office = await h.as('office_staff'); stock = await h.as('inventory_manager'); driver = await h.as('dispatch_ops');
  t = new Transport(h, driver, owner);
});
afterAll(async () => { await h.close(); });

const money = async (id: string) => (await owner.gql(`query($id: ID!) { orderMoney(salesOrderId: $id) }`, { id })).orderMoney;
const detail = async (id: string, who = owner) => (await who.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id })).salesOrderDetail;
const pay = (who: Session, id: string, amount: number, extra: Record<string, any> = {}) => who.gqlRaw(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: id, amount, paymentMode: 'cash', idempotencyKey: stamp(), ...extra } });
const waiting = async (id: string) => (await office.gql(`query($o: ID) { cashWaiting(salesOrderId: $o) }`, { o: id })).cashWaiting.rows as any[];
const confirm = (who: Session, id: string) => who.gqlRaw(`mutation($id: ID!) { confirmCash(id: $id) }`, { id });
const said = (r: { errors?: any[] }) => String(r.errors?.[0]?.message || '');
/** A customer and a new item, sold by the salesperson who is signed in. */
const shop = async (qty: number, rate = 1000) => { const w = await h.world(owner, { stock: qty, rate, unitCost: 600 }); w.ownerId = sales.userId; return w; };

it('a day with a quote, short stock, a purchase, two customers on one vehicle, breakage, door cash, freight and a supplier claim', async () => {
  const w = await shop(6); const other = await h.world(owner, { stock: 5, rate: 500, unitCost: 300 });

  // Sales quotes 10 pc with freight. 10 x 1,000 + 18% + 750.50.
  const quote = (await sales.gql(`mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id status chargesTotal commercialTotal } }`, { input: {
    customerId: w.customer.id, ownerId: sales.userId, title: 'Bathroom fittings', lines: JSON.stringify([w.line({ qty: 10 })]), charges: JSON.stringify([{ kind: 'freight', amount: 750.5 }]) } })).createQuote;
  expect(paise(quote.chargesTotal)).toBe(75050);

  // The customer says yes and gives 5,000 in cash. A salesperson quotes, a manager makes the order; the cash waits for the office.
  const lines = (await sales.gql(`query($id: ID!) { quoteFulfillment(quoteId: $id) }`, { id: quote.id })).quoteFulfillment.lines;
  const a = ok(await manager.gqlRaw(`mutation($input: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $input) }`, { input: {
    quoteId: quote.id, paymentMode: 'cash', advanceAmount: 5000, advancePaymentMode: 'cash', idempotencyKey: stamp(), lines: JSON.stringify([{ quoteLineId: lines[0].id, quantity: 10 }]) } }), 'createSalesOrderFromQuote');
  expect(paise((await money(a.id)).balance)).toBe(1255050);
  const [asked] = await waiting(a.id);
  expect(said(await confirm(sales, asked.id))).not.toBe(''); expect(said(await confirm(manager, asked.id))).not.toBe('');
  expect((await confirm(office, asked.id)).errors).toBeUndefined();
  expect(paise((await money(a.id)).balance)).toBe(755050);

  // Six are held, four are short. Stock staff buy them; we pay the freight on what comes in.
  expect((await orderLines(h, a.id))[0]).toMatchObject({ reservedQuantity: 6, backorderedQuantity: 4 });
  const demand = await h.prisma.purchaseDemand.findFirstOrThrow({ where: { productId: w.product.id } });
  const po = (await stock.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: `Harness supplier ${w.stamp}`, demandIds: [demand.id] } })).createPurchaseOrder;
  const poLine = await h.prisma.purchaseOrderLine.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
  await owner.gql(`mutation($input: ReceivePurchaseOrderInput!) { receivePurchaseOrder(input: $input) }`, { input: { purchaseOrderId: po.id, locationId: w.location.id, idempotencyKey: stamp(),
    lines: JSON.stringify([{ purchaseOrderLineId: poLine.id, receivedQuantity: 4, enteredUnitCost: 600, rateUom: 'PC' }]), freight: { terms: 'we_pay', amount: 300, transporterName: `Harness roadlines ${w.stamp}` } } });
  expect((await orderLines(h, a.id))[0]).toMatchObject({ reservedQuantity: 10, backorderedQuantity: 0 });

  // Dispatch puts both customers on one vehicle.
  const b = await other.directOrder({ qty: 3 }); const bLine = (await orderLines(h, b.id))[0]; const aLine = (await orderLines(h, a.id))[0];
  const load = await t.load({ transporterName: `Harness tempo ${w.stamp}`, transportMode: 'transporter', orders: [
    { salesOrderId: a.id, lines: [{ salesOrderLineId: aLine.id, quantity: 10 }] }, { salesOrderId: b.id, lines: [{ salesOrderLineId: bLine.id, quantity: 3 }] }] });
  // Dispatch enters no amounts; the office puts the freight on the trip.
  expect(said(await t.costs(load.id, { freightCost: 1000 }))).not.toBe('');
  ok(await new Transport(h, owner).costs(load.id, { freightCost: 1000, freightTerms: 'we_pay' }), 'saveTripCosts');
  const slip = (id: string) => load.slips.find((s: any) => s.salesOrderId === id || s.order?.id === id) || {};
  const slips = await h.prisma.dispatchChallan.findMany({ where: { loadId: load.id } }); const of = (id: string) => slips.find((s) => s.salesOrderId === id)!;
  expect(slip).toBeDefined(); expect((await t.shares(load.id)).reduce((x, y) => x + y, 0)).toBe(100000);
  expect((await expectStockBooksAgree(h, w.product.id)).onHand).toBe(0);

  // First door: all taken, and the rest of the bill in cash. Dispatch closes the slip; the office enters the cash.
  ok(await t.deliver([of(a.id).id]), 'confirmDeliveries');
  expect(paise((await money(a.id)).balance)).toBe(755050);
  ok(await pay(office, a.id, 7550.5), 'recordOrderPayment');
  for (const row of await waiting(a.id)) ok(await confirm(office, row.id), 'confirmCash');
  expect(await money(a.id)).toMatchObject({ balance: 0, paymentStatus: 'paid' });

  // Second door: one of three is broken. The customer is still owed one, and it goes the same day.
  const bSlipLine = await h.prisma.dispatchLine.findFirstOrThrow({ where: { challanId: of(b.id).id } });
  ok(await t.part(of(b.id).id, [{ dispatchLineId: bSlipLine.id, cameBackDamaged: 1 }]), 'confirmPartDelivery');
  expect(await expectStockBooksAgree(h, other.product.id)).toMatchObject({ onHand: 3, damaged: 1 });
  ok(await t.back(load.id), 'markTripBack');
  const again = await t.load({ orders: [{ salesOrderId: b.id, lines: [{ salesOrderLineId: bLine.id, quantity: 1 }] }] });
  ok(await t.deliver([again.slips[0].id]), 'confirmDeliveries');
  expect((await orderLines(h, b.id))[0]).toMatchObject({ orderedQuantity: 3, deliveredQuantity: 3 });
  expect((await detail(a.id)).order.status).toBe('delivered');

  // The customer pays by UPI today for yesterday's transfer. Nothing is left on either order.
  ok(await pay(owner, b.id, 1770, { paymentMode: 'upi', reference: 'HT-UTR-1', receivedAt: today(-1) }), 'recordOrderPayment');
  expect(await money(b.id)).toMatchObject({ balance: 0, paymentStatus: 'paid' });

  // Office pays the tempo in two parts and the incoming freight; nothing stays to pay for either.
  const mine = async () => { const d = await new Transport(h, office, owner).dues(w.stamp); return JSON.stringify(d); };
  expect(await mine()).toContain(w.stamp);
  const freight = new Transport(h, office, owner); const receipt = await h.prisma.goodsReceiptNote.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
  expect((await freight.payRaw([{ forType: 'load', forId: load.id, amount: 600 }])).errors).toBeUndefined();
  expect((await freight.payRaw([{ forType: 'load', forId: load.id, amount: 400 }])).errors).toBeUndefined();
  expect(said(await freight.payRaw([{ forType: 'load', forId: load.id, amount: 1 }]))).not.toBe('');
  expect((await freight.payRaw([{ forType: 'receipt', forId: receipt.id, amount: 300 }])).errors).toBeUndefined();
  expect(await mine()).not.toContain(w.stamp);

  // The broken piece is claimed: set aside, sent, a new one comes, and stock is whole again.
  const broken = ((await lotsAt(h, other.product.id, w.location.id)) as any[]).find((lot) => Number(lot.damaged) > 0);
  const back = (await stock.gql(`mutation($input: SetAsideInput!) { setAsideForSupplier(input: $input) }`, { input: { vendorName: 'Harness vendor', wants: 'replacement', reason: 'Broken on arrival', idempotencyKey: stamp(),
    lines: JSON.stringify([{ locationId: w.location.id, lotId: broken.lotId, quantity: 1, takenFrom: 'damaged' }]) } })).setAsideForSupplier;
  await stock.gql(`mutation($input: SendSupplierReturnInput!) { sendSupplierReturn(input: $input) }`, { input: { id: back.id } });
  expect(await expectStockBooksAgree(h, other.product.id)).toMatchObject({ onHand: 1, damaged: 0 });
  const backLine = await h.prisma.supplierReturnLine.findFirstOrThrow({ where: { supplierReturnId: back.id } });
  const done = (await stock.gql(`mutation($input: SettleSupplierReturnInput!) { settleSupplierReturn(input: $input) }`, { input: { id: back.id, idempotencyKey: stamp(), replaced: JSON.stringify([{ lineId: backLine.id, quantity: 1 }]) } })).settleSupplierReturn;
  expect(done.status).toBe('settled');
  expect(await expectStockBooksAgree(h, other.product.id)).toMatchObject({ onHand: 2, damaged: 0, available: 2 });
  await expectStockBooksAgree(h, w.product.id);
});

it('a stone day: slabs in, sold to the hundredth, collected by the customer, cutting wastage counted', async () => {
  const w = await shop(0); w.ownerId = sales.userId;
  const p = (await owner.gql(`mutation($input: StoneItemInput!) { saveStoneItem(input: $input) }`, { input: { name: `Harness granite ${stamp()}`, stoneType: 'granite', mrp: 236, rate: 200 } })).saveStoneItem;
  const slabs = [[9.5, 3], [9.25, 3], [8, 2.75], [7.33, 2.67]].map(([lengthFt, widthFt]) => ({ lengthFt, widthFt }));
  await stock.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Harness quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: p.id, enteredUnitCost: 120, rateUom: 'SQFT', slabs }]) } });
  expect((await expectStockBooksAgree(h, p.id)).onHand).toBe(9782); // 28.50 + 27.75 + 22.00 + 19.57 sq ft

  const line = { ...w.line({ qty: 37.35, productId: p.id, sku: p.sku, name: p.name, rate: 200 }), category: 'Granite', unit: 'SQFT', mrpRateBasis: 'AREA' };
  const order = ok(await manager.gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, { input: { customerId: w.customer.id, ownerId: sales.userId, paymentMode: 'cash', idempotencyKey: stamp(), lines: JSON.stringify([line]) } }), 'createDirectSalesOrder');
  expect(paise((await money(order.id)).balance)).toBe(881460); // 37.35 x 200 + 18%
  const row = (await orderLines(h, order.id))[0];
  const load = await t.load({ transportMode: 'self_pickup', vehicleNumber: undefined, collectedBy: 'Site person', leavesNow: true, orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: row.id, quantity: 3735 }] }] });
  expect(load.slips).toHaveLength(1);
  expect((await expectStockBooksAgree(h, p.id)).onHand).toBe(6047);
  expect((await orderLines(h, order.id))[0]).toMatchObject({ dispatchedQuantity: 37.35, backorderedQuantity: 0 });

  // 60.47 should be here, 59 is found: 1.47 of 38.82 used is 3.8%, inside the limit.
  const lot = ((await lotsAt(h, p.id, w.location.id)) as any[])[0];
  const count = await createCount(stock, { locationId: w.location.id, lines: [{ productId: p.id, lotId: lot.lotId, countedQuantity: 59, reason: 'Cutting wastage' }] });
  expect(count.lines[0]).toMatchObject({ expectedQuantity: 60.47, variance: -1.47, metadata: { stoneSum: { percent: 3.8, needsOwner: false } } });
  expect((await approveCount(owner, count.id)).errors).toBeUndefined();
  expect((await expectStockBooksAgree(h, p.id)).onHand).toBe(5900);
  // The wastage is ours, never the customer's: the order and its bill are as they were.
  expect(paise((await money(order.id)).balance)).toBe(881460);
});

it('a day when things go wrong: a payment typed wrong, a vehicle that did not come, a site that was shut, goods returned, an order cancelled', async () => {
  const w = await shop(12);
  const order = await w.directOrder({ qty: 5 }); const line = (await orderLines(h, order.id))[0]; const entry = (quantity: number) => ({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: line.id, quantity }] }] });

  // 5 x 1,180 = 5,900. NEFT typed as 590 instead of 5,900, then corrected on the same receipt.
  ok(await pay(owner, order.id, 590, { paymentMode: 'neft', reference: 'HT-NEFT', receivedAt: today(-2) }), 'recordOrderPayment');
  const receipt = await h.prisma.customerPayment.findFirstOrThrow({ where: { salesOrderId: order.id } });
  const fixed = await owner.gqlRaw(`mutation($id: ID!, $input: CorrectPaymentInput!, $at: String!) { correctPayment(id: $id, input: $input, reason: "Wrong amount typed", expectedUpdatedAt: $at) }`, { id: receipt.id, input: { amount: 5900, paymentMode: 'neft', reference: 'HT-NEFT', receivedAt: today(-2) }, at: receipt.updatedAt.toISOString() });
  expect(said(fixed)).toBe(''); expect(await money(order.id)).toMatchObject({ received: 5900, balance: 0 });

  // The first vehicle does not come, the second finds the site shut, the third delivers. Stock is right each time.
  const first = await t.load({ ...entry(5), leavesNow: false }); ok(await new Transport(h, owner).costs(first.id, { freightCost: 400 }), 'saveTripCosts'); ok(await t.cancel(first.slips[0].id), 'cancelChallan');
  expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 12, reserved: 5 });
  const second = await t.load(entry(5)); expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 7 });
  ok(await t.fail(second.slips[0].id), 'reportFailedDelivery'); expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 7 }); // still on the vehicle
  ok(await t.cancel(second.slips[0].id), 'cancelChallan'); expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 12, reserved: 5 });
  const third = await t.load(entry(5)); ok(await t.deliver([third.slips[0].id]), 'confirmDeliveries');
  expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 7, reserved: 0, available: 7 });

  // Two come back unopened and the money for them is kept on the customer's account.
  await w.returnGoods({ challanId: third.slips[0].id, salesOrderId: order.id, qty: 2 });
  expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 9, available: 9 });
  expect((await money(order.id)).balance).toBeLessThanOrEqual(0);

  // A second order is cancelled before it goes. Its goods are free again and its advance is kept for the customer.
  const late = await w.directOrder({ qty: 4 }); ok(await pay(owner, late.id, 1000, { paymentMode: 'upi', reference: 'HT-UPI' }), 'recordOrderPayment');
  expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ reserved: 4 });
  await w.cancelOrder(late.id, 'Customer changed their mind');
  expect(await expectStockBooksAgree(h, w.product.id)).toMatchObject({ onHand: 9, reserved: 0, available: 9 });
  expect((await h.prisma.customerPayment.findFirstOrThrow({ where: { salesOrderId: late.id } })).status).toBe('posted');
  expect((await detail(late.id)).order.status).toBe('cancelled');
});

it('the money of a salesperson: only their own orders, cash waits, a bank payment does not, and what is not received leaves no trace on the bill', async () => {
  const w = await shop(6);
  const order = ok(await manager.gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, { input: { customerId: w.customer.id, ownerId: sales.userId, paymentMode: 'cash', idempotencyKey: stamp(), lines: JSON.stringify([w.line({ qty: 2 })]) } }), 'createDirectSalesOrder');
  ok(await pay(sales, order.id, 1000), 'recordOrderPayment'); ok(await pay(sales, order.id, 360, { paymentMode: 'upi', reference: 'HT-U' }), 'recordOrderPayment');
  expect(paise((await money(order.id)).balance)).toBe(200000);
  const [cash] = await waiting(order.id);
  ok(await office.gqlRaw(`mutation($id: ID!, $reason: String!) { cashNotReceived(id: $id, reason: $reason) }`, { id: cash.id, reason: 'Money was not handed over' }), 'cashNotReceived');
  expect(await waiting(order.id)).toEqual([]); expect(paise((await money(order.id)).balance)).toBe(200000);
  const someoneElse = await w.directOrder({ lines: [w.line({ qty: 1 })] }); await h.prisma.salesOrder.update({ where: { id: someoneElse.id }, data: { ownerId: owner.userId } });
  expect(said(await pay(sales, someoneElse.id, 100))).not.toBe('');
  expect(SIGNED.proofType).toBe('signed_challan');
});
