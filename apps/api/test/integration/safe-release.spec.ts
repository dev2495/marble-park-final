import { Harness, Session } from '../harness';
import { createBoxedTile, failDelivery, orderLines, tileLine } from '../stock-helpers';

/** Private fields never leave the server, and goods sent twice are counted right. */
describe('safe release: private fields and resent deliveries', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });

  it('a lead and the dashboard name the owner but never carry a password hash', async () => {
    const w = await h.world(admin, { stock: 1 });
    const lead = (await admin.gql(`mutation($input: CreateLeadInput!) { createLead(input: $input) { id owner } }`, { input: { customerId: w.customer.id, title: `Lead ${w.stamp}`, ownerId: w.ownerId, source: 'Walk-in' } })).createLead;
    for (const role of ['admin', 'owner', 'sales_manager', 'office_staff']) {
      const s = await h.as(role);
      const replies = [
        await s.gqlRaw(`query($id: ID!) { lead(id: $id) { id owner } }`, { id: lead.id }),
        await s.gqlRaw(`query($id: ID!) { leadTimeline(id: $id) }`, { id: lead.id }),
        await s.gqlRaw(`query { ownerDashboard { recentLeads recentQuotes } }`),
      ];
      if (role === 'admin') replies.forEach((reply) => expect(reply.errors).toBeUndefined());
      const text = JSON.stringify(replies);
      expect(text).not.toMatch(/passwordHash|\$2[aby]\$/);
      expect(replies[0].data?.lead?.owner?.name).toBeTruthy();
    }
    const updated = await admin.gql(`mutation($id: ID!, $input: UpdateLeadInput!) { updateLead(id: $id, input: $input) { id owner } }`, { id: lead.id, input: { notes: 'Checked' } });
    expect(updated.updateLead.owner.name).toBeTruthy();
    expect(JSON.stringify([lead, updated])).not.toMatch(/passwordHash|\$2[aby]\$/);
  });

  it('sales and dispatch never receive a purchase cost', async () => {
    const COST = 737.31;
    const w = await h.world(admin, { stock: 10, unitCost: COST });
    await admin.gql(`mutation($input: StockCountInput!) { createStockCountSession(input: $input) }`, { input: { locationId: w.location.id, notes: 'Cost check', lines: JSON.stringify([{ productId: w.product.id, countedQuantity: 9, reason: 'Counted wrong earlier' }]) } });
    const queries = [
      `query { stockCountSessions(take: 20) }`, `query { goodsReceiptNotes(take: 20) }`, `query { goodsReceiptPage(take: 20) }`,
      `query { stockLocationBalances(productId: "${w.product.id}") }`, `query { stockLedgerEntries(productId: "${w.product.id}") }`, `query { purchaseOrders(take: 20) }`,
      `query { inventoryControlTower(search: "${w.product.sku}") }`, `query { inventoryBalances(productId: "${w.product.id}") { id } }`,
    ];
    const seenByOwner = JSON.stringify(await Promise.all(queries.slice(0, 2).map((q) => admin.gqlRaw(q))));
    expect(seenByOwner).toContain(String(COST)); // the test really holds a cost to hide
    for (const query of queries) expect((await admin.gqlRaw(query)).errors).toBeUndefined(); // every query is a real one
    // Purchase order, pick list, returnable goods and a scanned label for the same costed lot.
    const order = await w.directOrder({ qty: 3, paymentMode: 'credit' });
    const { challan } = await w.ship(order.id); await w.deliver(challan.id);
    const second = await w.directOrder({ qty: 2, paymentMode: 'credit' });
    const po = await h.prisma.purchaseOrder.findFirst({ where: { lines: { some: { unitCost: { gt: 0 } } } }, include: { lines: true } } as any) as any;
    const label = await h.prisma.internalLabelInstance.findFirst({ where: { status: 'active', lotId: { not: null } } });
    const dispatch = await h.as('dispatch_ops');
    const COST_KEYS = /"(unitCost|netUnitCost|enteredUnitCost|enteredRate|varianceValue|poUnitCost|poEnteredRate|normalizedBaseUnitCost|netBaseUnitCost|preDiscountBaseUnitCost)"/;
    const clean = (role: string, what: string, reply: any) => {
      const text = JSON.stringify(reply.data);
      if (/737\.31/.test(text) || COST_KEYS.test(text)) throw new Error(`${role} received a cost from ${what}`);
      return reply;
    };
    // The dispatch team's own steps.
    const pick = clean('dispatch', 'createPickList', await dispatch.gqlRaw(`mutation($input: CreatePickListInput!) { createPickList(input: $input) }`, { input: { salesOrderId: second.id, locationId: w.location.id } }));
    expect(pick.data.createPickList.lines[0].lot.lotNumber).toBeTruthy(); // the lot itself is still there
    clean('dispatch', 'transitionPickList', await dispatch.gqlRaw(`mutation($id: ID!) { transitionPickList(id: $id, action: "start") }`, { id: pick.data.createPickList.id }));
    const more = [
      `query { pickLists(take: 20) }`, `query { reservedDispatchLines(take: 20) }`, `query { returnableDispatchLines(take: 20) }`, `query { dispatchQueue }`, `query { returnOrders(take: 20) }`,
      ...(po ? [`query { purchaseOrder(id: "${po.id}") }`, `query { purchaseOrderDetail(id: "${po.id}") }`, `query { purchaseOrderPage(take: 20) }`] : []),
      ...(label ? [`mutation { scanInternalLabel(labelCode: "${label.labelCode}") }`] : []),
    ];
    for (const query of more) expect((await admin.gqlRaw(query)).errors).toBeUndefined();
    for (const role of ['sales', 'dispatch_ops']) {
      const s = await h.as(role);
      for (const query of [...queries, ...more]) {
        const text = JSON.stringify(clean(role, query, await s.gqlRaw(query)).data);
        // A purchase line's total would give the rate away too.
        if (/purchaseOrder/.test(query) && /"(lineTotal|lineGross|grandTotal|subtotal|taxableValue)"/.test(text)) throw new Error(`${role} received a purchase value from ${query}`);
      }
    }
  });

  it('boxes sent again after a failed delivery are counted once each: 10 failed + 5 sent = 15 out', async () => {
    const w = await h.world(admin, { stock: 1 });
    const p: any = await createBoxedTile(w, 4);
    await w.receiveGoods({ qty: 40, productId: p.id });
    const o = await w.directOrder({ lines: [tileLine(w, p, 20)], paymentMode: 'credit' });
    const sent = async () => (await orderLines(h, o.id))[0].dispatchedQuantity;
    const { challan: first } = await w.ship(o.id);
    expect(await sent()).toBe(10);
    await failDelivery(admin, first.id);
    await w.receiveGoods({ qty: 20, productId: p.id });
    await w.ship(o.id);
    expect(await sent()).toBe(15);
    await w.dispatch(first.id); // the failed one goes out again
    expect(await sent()).toBe(15);
    const out = await h.prisma.dispatchLine.aggregate({ where: { salesOrderId: o.id, status: 'dispatched' }, _sum: { dispatchedQuantity: true } });
    expect(Number(out._sum.dispatchedQuantity) / 4).toBe(15);
  });

  it('a doubling request without a sign-in is refused at once and other people are not held up', async () => {
    const query = `{ ...F0 } ${Array.from({ length: 40 }, (_, i) => `fragment F${i} on Query { ...F${i + 1} ...F${i + 1} }`).join(' ')} fragment F40 on Query { passwordResetByEmailAvailable }`;
    const started = Date.now();
    const reply = await h.publicGql(query);
    expect(reply.errors?.[0]?.message).toMatch(/too much at once/);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
