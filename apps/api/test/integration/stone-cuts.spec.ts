/** Sizes to cut go with a stone item from the quote to the order, the dispatch page and the slip. */
import { Harness, Session, World, stamp } from '../harness';
import { orderLines } from '../stock-helpers';
import { Transport } from '../transport-helpers';

let h: Harness; let owner: Session; let w: World; let p: any;
beforeAll(async () => {
  h = await Harness.boot(); owner = await h.as('owner'); w = await h.world(owner, { stock: 7 });
  p = (await owner.gql(`mutation($input: StoneItemInput!) { saveStoneItem(input: $input) }`, { input: { name: `Cut granite ${stamp()}`, stoneType: 'granite', mrp: 290, rate: 260 } })).saveStoneItem;
  await owner.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, { input: { vendorName: 'Quarry', locationId: w.location.id, reason: 'Bought locally', idempotencyKey: stamp(), lines: JSON.stringify([{ productId: p.id, sqft: 400, enteredUnitCost: 120, rateUom: 'SQFT' }]) } });
});
afterAll(async () => { await h.close(); });

const CUTS = [{ length: `10'6"`, width: `2'1"`, unit: 'ft', pieces: 1, note: 'Platform' }, { length: 6, width: 2, unit: 'ft', pieces: 2, note: '' }];
const TEXT = [`Platform: 10'6" x 2'1", 1 pc`, `6' x 2', 2 pc`];
const line = (extra: any = {}) => ({ ...w.line({ qty: 45.88, productId: p.id, sku: p.sku, name: p.name, rate: 260 }), mrp: 290, category: 'Granite', unit: 'SQFT', mrpRateBasis: 'AREA', ...extra });
const quoteRaw = (lines: any[]) => owner.gqlRaw(`mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id quoteNumber lines } }`, { input: { customerId: w.customer.id, ownerId: w.ownerId, title: 'Kitchen', lines: JSON.stringify(lines) } });

it('quote, order, dispatch page and slip all carry the sizes', async () => {
  const quote = (await quoteRaw([line({ cuts: CUTS })])).data.createQuote;
  expect(quote.lines[0]).toMatchObject({ qty: 45.88, cuts: [{ length: 10.5, unit: 'ft', pieces: 1, note: 'Platform' }, { length: 6, width: 2, pieces: 2 }] });
  const order = await w.convertQuote(quote.id, { paymentMode: 'cash' });
  const detail = (await owner.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: order.id })).salesOrderDetail;
  expect(detail.lines[0].cuts).toEqual(TEXT);
  const desk = (await owner.gql(`query($id: String) { dispatchDesk(stage: "ready", salesOrderId: $id) }`, { id: order.id })).dispatchDesk;
  expect(desk.rows[0].lines[0].cuts).toEqual(TEXT);
  const t = new Transport(h, owner); const row = (await orderLines(h, order.id))[0];
  const load = await t.load({ orders: [{ salesOrderId: order.id, lines: [{ salesOrderLineId: row.id, quantity: 4588 }] }] });
  expect((await owner.gql(`query($id: ID!) { dispatchChallan(id: $id) }`, { id: load.slips[0].id })).dispatchChallan.lines[0].cutLines).toEqual(TEXT);
  // The order's own print data.
  const printed: any = (await h.prisma.salesOrderLine.findUniqueOrThrow({ where: { id: row.id } })).metadata; expect(printed.snapshot.cuts).toHaveLength(2);
});

it('a direct order carries them too; other goods never do; half a size is refused with its item', async () => {
  const order = await w.directOrder({ lines: [line({ cuts: CUTS }), { ...w.line({ qty: 1 }), cuts: CUTS }] as any });
  const rows = (await owner.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: order.id })).salesOrderDetail.lines;
  expect(rows.map((row: any) => row.cuts)).toEqual([TEXT, []]);
  expect(String((await quoteRaw([line({ cuts: [{ length: 4, width: '', pieces: 1 }] })])).errors?.[0]?.message)).toMatch(/Cut granite.*Size 1 needs a length and a width/);
});

it('changing only the sizes of a confirmed quote is a new letter: the customer gets a new paper', async () => {
  const quote = (await quoteRaw([line({ cuts: CUTS })])).data.createQuote;
  const update = (lines: any[]) => owner.gql(`mutation($id: ID!, $input: UpdateQuoteInput!) { updateQuote(id: $id, input: $input) { quoteNumber } }`, { id: quote.id, input: { lines: JSON.stringify(lines) } });
  expect((await update(quote.lines)).updateQuote.quoteNumber).toBe(quote.quoteNumber);
  expect((await update([{ ...quote.lines[0], cuts: [CUTS[0]] }])).updateQuote.quoteNumber).not.toBe(quote.quoteNumber);
});
