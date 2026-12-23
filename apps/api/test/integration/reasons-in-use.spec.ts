import { Harness, Session, World, stamp } from '../harness';
import { lotsAt, orderLines, transfer } from '../stock-helpers';

/**
 * Each screen outside dispatch and payments: a reason from the list is accepted however short, an empty one
 * is refused where it is required, the wording is kept where it always was, and one use is counted for the report.
 */
describe('reasons on the other screens', () => {
  let h: Harness; let admin: Session; let w: World;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); w = await h.world(admin, { stock: 50 }); });
  afterAll(async () => { await h.close(); });

  const uses = async (entityId: string, use?: string) => (await h.prisma.reasonUse.findMany({ where: { entityId, ...(use ? { use } : {}) }, orderBy: { createdAt: 'asc' } }))
    .map((row) => [row.use, row.label, row.note, row.quantity == null ? null : Number(row.quantity), row.unit]);
  const refusal = async (query: string, variables: any) => (await admin.gqlRaw(query, variables)).errors?.[0]?.message as string | undefined;
  const audit = (entityId: string, action: string) => h.prisma.auditEvent.findFirstOrThrow({ where: { entityId, action }, orderBy: { createdAt: 'desc' } }) as Promise<any>;
  const money = (value: unknown) => Math.round(Number(value) * 100);

  it('order cancelled: counted once with the order value', async () => {
    const order = await w.directOrder({ qty: 2 });
    expect(await refusal(`mutation($id: ID!, $reason: String!) { cancelSalesOrder(id: $id, reason: $reason) }`, { id: order.id, reason: ' ' })).toBe('Enter why the order is cancelled.');
    await w.cancelOrder(order.id, 'Entered by mistake');
    await w.cancelOrder(order.id, 'Entered by mistake'); // a second press changes nothing and is not counted
    const rows = await h.prisma.reasonUse.findMany({ where: { entityId: order.id } });
    expect(rows).toHaveLength(1);
    expect([rows[0].use, rows[0].label, money(rows[0].amount)]).toEqual(['order_cancel', 'Entered by mistake', money((await w.order(order.id))!.totalAmount)]);
    expect((await audit(order.id, 'sales_order.cancel')).metadata.reason).toBe('Entered by mistake');
  });

  it('quote cancelled, lost, rest closed, and given to another salesperson', async () => {
    const quote = () => w.createQuote([w.line({ qty: 4 })]);
    const cancelled = await quote(); const order = await w.convertQuote(cancelled.id, { picks: { 0: 1 } });
    await w.cancelQuote(cancelled.id, 'Replaced by a new quote');
    expect(await uses(cancelled.id)).toEqual([['quote_cancel', 'Replaced by a new quote', '', null, null]]);
    expect(await uses(order.id)).toEqual([]); // its order went with it: one decision, one count

    const lost = await quote();
    await admin.gql(`mutation($id: ID!, $reason: String!) { markQuoteLost(id: $id, reason: $reason) { id } }`, { id: lost.id, reason: 'Price too high: 8% more than the other shop' });
    expect(await uses(lost.id)).toEqual([['quote_lost', 'Price too high', '8% more than the other shop', null, null]]);
    expect(((await w.quoteRow(lost.id))!.approval as any).lost.reason).toBe('Price too high: 8% more than the other shop');

    const rest = await quote(); await w.convertQuote(rest.id, { picks: { 0: 1 } });
    await admin.gql(`mutation($id: ID!, $reason: String!) { closeQuoteRemainder(quoteId: $id, reason: $reason) { id } }`, { id: rest.id, reason: 'Items not available' });
    expect(await uses(rest.id)).toEqual([['quote_close_rest', 'Items not available', '', 3, 'PC']]);

    const given = await quote();
    const next = (await h.prisma.user.findFirst({ where: { active: true, role: { in: ['sales', 'sales_manager', 'owner', 'admin'] }, id: { not: w.ownerId } } }))!;
    await admin.gql(`mutation($id: ID!, $to: ID!, $reason: String) { reassignQuoteOwner(quoteId: $id, ownerId: $to, reason: $reason) }`, { id: given.id, to: next.id, reason: 'Salesperson on leave' });
    expect(await uses(given.id)).toEqual([['salesperson_change', 'Salesperson on leave', '', null, null]]);
  });

  it('low price refused and approved', async () => {
    const low = async () => { const q = await w.createQuote([w.line({ qty: 1, rate: 100 })]); await h.prisma.quote.update({ where: { id: q.id }, data: { approvalStatus: 'pending', status: 'pending_approval' } }); return q; };
    const refused = await low();
    const REJECT = `mutation($id: ID!, $note: String!) { rejectQuote(id: $id, note: $note) { id } }`;
    expect(await refusal(REJECT, { id: refused.id, note: 'Send it again with changes' })).toMatch(/short note/i);
    await admin.gql(REJECT, { id: refused.id, note: 'Below our cost' });
    expect(await uses(refused.id)).toEqual([['price_refused', 'Below our cost', '', null, null]]);
    const passed = await low();
    await admin.gql(`mutation($id: ID!, $note: String) { approveQuote(id: $id, note: $note) { id approvalStatus } }`, { id: passed.id, note: 'Large order' });
    expect(await uses(passed.id)).toEqual([['price_approved', 'Large order', '', null, null]]);
    const quiet = await low();
    await admin.gql(`mutation($id: ID!) { approveQuote(id: $id) { id } }`, { id: quiet.id });
    expect(await uses(quiet.id)).toEqual([]);
  });

  it('quote request cancelled', async () => {
    const quote = await w.createQuote([w.line({ qty: 1 })]);
    const { createIntent: intent } = await admin.gql(`mutation($input: CreateIntentInputDto!) { createIntent(input: $input) }`, { input: { leadId: quote.leadId, rows: [{ productId: w.product.id, sku: w.product.sku, name: w.product.name, qty: 1 }], notes: 'Harness' } });
    await admin.gql(`mutation($id: ID!, $reason: String) { cancelIntent(id: $id, reason: $reason) }`, { id: intent.id, reason: 'Entered twice' });
    expect(await uses(intent.id)).toEqual([['request_cancel', 'Entered twice', '', null, null]]);
  });

  it('order line reduced and increased, held stock released, moved and taken for a new order', async () => {
    const order = await w.directOrder({ qty: 6 });
    const line = (await orderLines(h, order.id))[0];
    await admin.gql(`mutation($input: IncreaseOrderLineInput!) { increaseOrderLine(input: $input) }`, { input: { salesOrderLineId: line.id, newQuantity: 8, reason: 'Extra for cutting' } });
    await admin.gql(`mutation($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`, { input: { salesOrderLineId: line.id, newQuantity: 5, reason: 'Customer needs less' } });
    await admin.gql(`mutation($input: ReleaseOrderStockInput!) { releaseOrderStock(input: $input) }`, { input: { salesOrderLineId: line.id, quantity: 1, reason: 'Customer has not paid' } });
    expect(await uses(order.id)).toEqual([
      ['line_increase', 'Extra for cutting', '', 2, 'PC'], ['line_reduce', 'Customer needs less', '', 3, 'PC'], ['stock_move', 'Customer has not paid', '', 1, 'PC'],
    ]);
    const amounts = await h.prisma.reasonUse.findMany({ where: { entityId: order.id, use: { in: ['line_increase', 'line_reduce'] } }, orderBy: { createdAt: 'asc' } });
    expect(amounts.map((row) => Number(row.amount) > 0)).toEqual([true, true]);
    const { createDirectSalesOrder: taker } = await admin.gql(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, {
      input: {
        customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'credit', paymentTerms: 'Net 30', idempotencyKey: `HT-RT-${stamp()}`, lines: JSON.stringify([w.line({ qty: 60 })]),
        takeFrom: JSON.stringify([{ fromSalesOrderLineId: line.id, productId: w.product.id, quantity: 2 }]), takeFromReason: 'Other order is urgent',
      },
    });
    expect(taker.id).toBeTruthy();
    expect((await uses(order.id, 'stock_move')).at(-1)).toEqual(['stock_move', 'Other order is urgent', '', 2, 'PC']);
  });

  it('customer return: required, and kept on the return, its stock entry and its credit', async () => {
    const own = await h.world(admin, { stock: 5 });
    const order = await own.directOrder({ qty: 3, paymentMode: 'credit' });
    const { challan } = await own.ship(order.id);
    await own.deliver(challan.id);
    const line = (await h.prisma.dispatchLine.findFirst({ where: { challanId: challan.id } }))!;
    const back = (reason: string) => admin.gqlRaw(`mutation($input: ReturnOrderInput!) { createReturnOrder(input: $input) }`, {
      input: {
        salesOrderId: order.id, challanId: challan.id, customerId: own.customer.id, locationId: own.location.id, reason, refundMode: 'store_credit', refundAmount: 0, receive: true, idempotencyKey: `HT-RR-${stamp()}`,
        lines: JSON.stringify([{ dispatchLineId: line.id, productId: line.productId, sku: own.product.sku, name: own.product.name, quantity: 2, disposition: 'resell' }]),
      },
    });
    expect((await back('')).errors?.[0].message).toBe('Choose why the goods came back.');
    expect(await h.prisma.returnOrder.count({ where: { salesOrderId: order.id } })).toBe(0);
    const done = await back('Extra quantity left over');
    expect(done.errors).toBeUndefined();
    const made = done.data.createReturnOrder;
    expect(made.reason).toBe('Extra quantity left over');
    expect(await uses(made.id)).toEqual([['customer_return', 'Extra quantity left over', '', 2, 'PC']]);
  });

  it('stock correction and damage: counted when approved, by the person who asked; a refusal has its own list', async () => {
    const own = await h.world(admin, { stock: 10 });
    const [lot] = await lotsAt(h, own.product.id, own.location.id);
    const ask = async (type: string, reason: string) => (await admin.gqlRaw(`mutation($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`, { input: { productId: own.product.id, lotId: lot.lotId, locationId: own.location.id, quantity: 2, type, reason } }));
    const decide = (id: string, action: string, reason?: string) => admin.gqlRaw(`mutation($id: ID!, $action: String!, $input: StockAdjustmentDecisionInput) { decideStockAdjustment(id: $id, action: $action, input: $input) }`, { id, action, input: reason === undefined ? undefined : { reason } });
    expect((await ask('damage', 'abc')).errors?.[0].message).toMatch(/clear adjustment reason/i);
    const damage = (await ask('damage', 'Water damage')).data.requestStockAdjustment;
    expect(await uses(damage.id)).toEqual([]);
    await decide(damage.id, 'approve');
    expect(await uses(damage.id)).toEqual([['stock_damage', 'Water damage', '', 2, 'PC']]);
    const wrong = (await ask('increase', 'Counted wrong earlier')).data.requestStockAdjustment;
    expect((await decide(wrong.id, 'reject', '')).errors?.[0].message).toMatch(/reason is required/i);
    await decide(wrong.id, 'reject', 'Count it again');
    expect(await uses(wrong.id)).toEqual([['stock_refused', 'Count it again', '', 2, 'PC']]);
  });

  it('transfer cancelled: a reason is needed now', async () => {
    const own = await h.world(admin, { stock: 10 });
    const other = await own.createLocation();
    const [lot] = await lotsAt(h, own.product.id, own.location.id);
    const moved = await transfer(admin, { from: own.location.id, to: other.id, lotId: lot.lotId, productId: own.product.id, qty: 4 }, []);
    const CANCEL = `mutation($id: ID!, $input: StockTransferTransitionInput) { transitionStockTransfer(id: $id, action: "cancel", input: $input) }`;
    expect(await refusal(CANCEL, { id: moved.id })).toBe('Choose why this transfer is cancelled.');
    await admin.gql(CANCEL, { id: moved.id, input: { reason: 'Vehicle did not go' } });
    expect(await uses(moved.id)).toEqual([['transfer_cancel', 'Vehicle did not go', '', 4, 'PC']]);
    expect(((await h.prisma.stockTransfer.findUnique({ where: { id: moved.id } }))!.metadata as any).cancelReason).toBe('Vehicle did not go');
  });

  it('purchase order cancelled, late rate, goods without an order, receipt corrected', async () => {
    const { createPurchaseOrder: po } = await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Harness supplier', lines: JSON.stringify([{ productId: w.product.id, orderedQuantity: 7 }]) } });
    const line = (await h.prisma.purchaseOrderLine.findFirst({ where: { purchaseOrderId: po.id } }))!;
    await admin.gql(`mutation($input: CompletePurchaseOrderCostsInput!) { completePurchaseOrderCosts(input: $input) }`, { input: { purchaseOrderId: po.id, reason: 'Supplier bill came later', lines: JSON.stringify([{ purchaseOrderLineId: line.id, enteredUnitCost: 500, rateUom: 'PC' }]) } });
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelPurchaseOrder(id: $id, reason: $reason) }`, { id: po.id, reason: 'Supplier cannot deliver' });
    expect(await uses(po.id)).toEqual([['cost_fix', 'Supplier bill came later', '', null, null], ['po_cancel', 'Supplier cannot deliver', '', 7, 'PC']]);

    const { createManualGoodsReceipt: grn } = await admin.gql(`mutation($input: ManualGoodsReceiptInput!) { createManualGoodsReceipt(input: $input) }`, {
      input: { vendorName: 'Harness vendor', locationId: w.location.id, reason: 'Free sample', idempotencyKey: `HT-RG-${stamp()}`, lines: JSON.stringify([{ productId: w.product.id, receivedQuantity: 3, enteredUnitCost: 1, rateUom: 'PC' }]) },
    });
    const CORRECT = `mutation($input: CorrectGoodsReceiptInput!) { correctGoodsReceipt(input: $input) }`;
    const note = (await h.prisma.goodsReceiptNote.findUnique({ where: { id: grn.id } }))!;
    const input = { goodsReceiptNoteId: grn.id, receivedDate: note.receivedDate, supplierBill: 'B-1', expectedUpdatedAt: note.updatedAt };
    expect(await refusal(CORRECT, { input: { ...input, reason: 'oops' } })).toMatch(/at least 8 characters/);
    await admin.gql(CORRECT, { input: { ...input, reason: 'Other: bill number was missing' } });
    expect(await uses(grn.id)).toEqual([['receipt_no_po', 'Free sample', '', 3, 'PC'], ['receipt_correct', 'Other', 'bill number was missing', null, null]]);
    expect(note.notes).toContain('Reason: Free sample');
  });

  it('MRP changed: asked only when the price really changes', async () => {
    const own = await w.createProduct({ rate: 1000 });
    const UPDATE = `mutation($input: ProductPricingCompletionInput!) { completeProductPricing(input: $input) { id } }`;
    expect(await refusal(UPDATE, { input: { productId: own.id, defaultMrpInclusive: 1500, defaultNrpInclusive: 1000 } })).toMatch(/short reason/i);
    await admin.gql(UPDATE, { input: { productId: own.id, defaultMrpInclusive: 1500, defaultNrpInclusive: 1000, mrpChangeReason: 'Tax rate changed' } });
    expect(await uses(own.id)).toEqual([['price_change', 'Tax rate changed', '', 1, 'ITEM']]);
    expect((await h.prisma.productMrpHistory.findFirst({ where: { productId: own.id }, orderBy: { createdAt: 'desc' } }))!.reason).toBe('Tax rate changed');
  });

  it('labels: a first print needs no reason, a reprint, a void and a cancelled run do', async () => {
    const [lot] = await lotsAt(h, w.product.id, w.location.id);
    const { createInternalLabelJob: job } = await admin.gql(`mutation($input: InternalLabelJobInput!) { createInternalLabelJob(input: $input) }`, { input: { lotId: lot.lotId, quantity: 2 } });
    const PREPARE = `mutation($input: InternalLabelPrintRunInput!) { prepareInternalLabelPrintRun(input: $input) }`;
    const input = { labelJobId: job.id, templateCode: 'thermal_4x2', orientation: 'landscape', labelSize: '75x50_mm' };
    const { prepareInternalLabelPrintRun: first } = await admin.gql(PREPARE, { input });
    expect(first.reason).toBe('First print');
    await admin.gql(`mutation($id: ID!) { confirmInternalLabelPrintRun(id: $id) }`, { id: first.id });
    expect(await refusal(PREPARE, { input })).toMatch(/printed before\. Choose why/);
    const { prepareInternalLabelPrintRun: again } = await admin.gql(PREPARE, { input: { ...input, reason: 'Label was damaged' } });
    await admin.gql(`mutation($id: ID!, $reason: String!) { cancelInternalLabelPrintRun(id: $id, reason: $reason) }`, { id: again.id, reason: 'Printer problem' });
    expect(await uses(first.id)).toEqual([]);
    expect(await uses(again.id)).toEqual([['label_print', 'Label was damaged', '', 2, 'LABEL'], ['label_print', 'Printer problem', '', null, null]]);
    const label = (await h.prisma.internalLabelInstance.findFirst({ where: { labelJobId: job.id } }))!;
    await admin.gql(`mutation($id: ID!, $reason: String!) { voidInternalLabel(id: $id, reason: $reason) }`, { id: label.id, reason: 'Wrong label was printed' });
    expect(await uses(label.id)).toEqual([['label_print', 'Wrong label was printed', '', 1, 'LABEL']]);
  });

  it('same-looking customer, sales target, display sample', async () => {
    const phone = `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;
    const CREATE = `mutation($input: CreateCustomerInput!) { createCustomer(input: $input) { id } }`;
    await admin.gql(CREATE, { input: { name: `First ${stamp()}`, phone } });
    expect(await refusal(CREATE, { input: { name: `Second ${stamp()}`, phone, forceCreate: true } })).toMatch(/give a reason/);
    const { createCustomer: second } = await admin.gql(CREATE, { input: { name: `Second ${stamp()}`, phone, forceCreate: true, overrideReason: 'Family shares a phone number' } });
    expect(await uses(second.id)).toEqual([['duplicate_customer', 'Family shares a phone number', '', null, null]]);

    const { saveReportingTarget: target } = await admin.gql(`mutation($input: JSON!) { saveReportingTarget(input: $input) }`, { input: { metricKey: 'collections', month: '2031-01', amount: 1000 } });
    await admin.gql(`mutation($id: ID!, $reason: String!) { voidReportingTarget(id: $id, reason: $reason) }`, { id: target.id, reason: 'Target was changed' });
    expect(await uses(target.id)).toEqual([['target_cancel', 'Target was changed', '', null, null]]);

    const { createDisplaySample: sample } = await admin.gql(`mutation($input: DisplaySampleInput!) { createDisplaySample(input: $input) }`, { input: { productId: w.product.id, internalCode: `D-${stamp()}`, locationId: w.location.id, displayZone: 'Front' } });
    await admin.gql(`mutation($id: ID!, $input: DisplaySampleTransitionInput!) { transitionDisplaySample(id: $id, input: $input) }`, { id: sample.id, input: { action: 'remove', reason: 'Design is discontinued' } });
    expect(await uses(sample.id)).toEqual([['sample_move', 'Design is discontinued', '', null, null]]);
  });
});
