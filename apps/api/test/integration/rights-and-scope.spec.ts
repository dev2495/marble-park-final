import { Harness, Session } from '../harness';
import { createUser, isRefused, loginAs } from '../money-support';
import { approveCount, cancelChallan, createCount, failDelivery, lotsAt, transfer, transitionTransfer } from '../stock-helpers';

const UPDATE = `mutation($id: ID!, $input: UpdateUserInput!) { updateUser(id: $id, input: $input) { id role permissionOverrides } }`;
const CREATE = `mutation($input: CreateUserInput!) { createUser(input: $input) { id role } }`;
const NONE = 'HT-NOT-A-REAL-ID';
let h: Harness; let admin: Session;
beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
afterAll(async () => { await h.close(); });

describe('a right switched off stays off, whatever the role', () => {

  const person = async (role: string, permissionOverrides: Record<string, boolean> = {}) => {
    const user = await createUser(h, admin, role);
    if (Object.keys(permissionOverrides).length) await admin.gql(UPDATE, { id: user.id, input: { permissionOverrides } });
    return { ...user, session: await loginAs(h, user.email, user.password) };
  };

  // right, a role that normally passes on role alone, a call it protects
  const CASES: Array<[string, string, string, Record<string, any>]> = [
    ['quotes.manage', 'sales', `query { quotePage(take: 1) }`, {}],
    ['quotes.manage', 'office_staff', `mutation($i: CreateSalesOrderInput!) { createSalesOrderFromQuote(input: $i) }`, { i: { quoteId: NONE, paymentMode: 'cash', lines: '[]' } }],
    ['dispatch.manage', 'office_staff', `query { dispatchBoard(tab: "ready") }`, {}],
    ['dispatch.manage', 'sales_manager', `query { dispatchChallans { id } }`, {}],
    ['audit.view', 'admin', `query { auditStats }`, {}],
    ['payments.manage', 'admin', `mutation($id: ID!) { voidSalesInvoice(id: $id, reason: "harness void") }`, { id: NONE }],
    ['inventory.manage', 'owner', `query { stockAlertPolicies(take: 1) }`, {}],
    ['procurement.manage', 'admin', `mutation($id: ID!) { cancelPurchaseOrder(id: $id, reason: "harness cancel") }`, { id: NONE }],
    ['reports.inventory', 'inventory_manager', `query { ownerReport(kind: "movers") }`, {}],
    ['reports.export', 'owner', `mutation { exportOwnerReport(kind: "sales-quotes") }`, {}],
  ];
  it.each(CASES)('%s off for %s closes %s', async (right, role, query, vars) => {
    const on = await person(role);
    expect(isRefused((await on.session.gqlRaw(query, vars)).errors)).toBe(false);
    const off = await person(role, { [right]: false });
    const reply = await off.session.gqlRaw(query, vars);
    expect(reply.errors?.[0]?.message).toMatch(/restricted|access|permission/i);
  });

  it('only that right goes: the same person keeps the rest of their role', async () => {
    const { session } = await person('office_staff', { 'dispatch.manage': false });
    expect((await session.gqlRaw(`query { quotes(take: 1) { id } }`)).errors).toBeUndefined();
    expect((await session.gqlRaw(`query { salesOrders }`)).errors).toBeUndefined();
  });
});

describe('who may change whom on the Users screen', () => {
  let helper: Session; let helperId: string;
  beforeAll(async () => {
    const user = await createUser(h, admin, 'office_staff');
    await admin.gql(UPDATE, { id: user.id, input: { permissionOverrides: { 'users.manage': true } } });
    helper = await loginAs(h, user.email, user.password); helperId = user.id;
  });
  const refused = async (query: string, vars: any) => {
    const reply = await helper.gqlRaw(query, vars);
    expect(reply.errors?.[0]?.message).toMatch(/owner or admin|your own|you do not have/i);
  };
  const fresh = () => ({ name: 'Harness person', email: `h-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.test`, phone: '', password: 'Harness-pass-12!' });

  it('cannot make themselves owner, or give themselves more rights', async () => {
    await refused(UPDATE, { id: helperId, input: { role: 'owner' } });
    await refused(UPDATE, { id: helperId, input: { role: 'sales_manager' } });
    await refused(UPDATE, { id: helperId, input: { permissionOverrides: { 'users.manage': true, 'payments.manage': true } } });
    const row: any = await h.prisma.user.findUnique({ where: { id: helperId } });
    expect([row.role, row.permissionOverrides]).toEqual(['office_staff', { 'users.manage': true }]);
  });
  it('cannot create or promote an owner or admin', async () => {
    const seller = await createUser(h, admin, 'sales');
    for (const role of ['owner', 'admin']) {
      await refused(CREATE, { input: { ...fresh(), role } });
      await refused(UPDATE, { id: seller.id, input: { role } });
    }
  });
  it('cannot touch an owner or admin: password, email, access, removal', async () => {
    for (const role of ['owner', 'admin']) {
      const boss = await createUser(h, admin, role);
      await refused(UPDATE, { id: boss.id, input: { password: 'Harness-pass-13!' } });
      await refused(UPDATE, { id: boss.id, input: { email: fresh().email } });
      await refused(UPDATE, { id: boss.id, input: { active: false } });
      await refused(`mutation($id: ID!) { deleteUser(id: $id) { id } }`, { id: boss.id });
    }
  });
  it('cannot hand out a right they do not hold, or user management itself', async () => {
    const seller = await createUser(h, admin, 'sales');
    await refused(UPDATE, { id: seller.id, input: { permissionOverrides: { 'pricing.manage': true } } });
    await refused(UPDATE, { id: seller.id, input: { permissionOverrides: { 'users.manage': true } } });
    await refused(CREATE, { input: { ...fresh(), role: 'sales', permissionOverrides: { 'pricing.manage': true } } });
  });
  it('cannot get into an account that can do more: a sales manager, or anyone holding a high-risk right they lack', async () => {
    const manager = await createUser(h, admin, 'sales_manager');
    const priced = await createUser(h, admin, 'sales');
    await admin.gql(UPDATE, { id: priced.id, input: { permissionOverrides: { 'pricing.manage': true } } });
    const seller = await createUser(h, admin, 'sales');
    await refused(CREATE, { input: { ...fresh(), role: 'sales_manager' } });
    await refused(UPDATE, { id: seller.id, input: { role: 'sales_manager' } });
    for (const target of [manager, priced]) {
      await refused(UPDATE, { id: target.id, input: { password: 'Harness-pass-15!' } });
      await refused(UPDATE, { id: target.id, input: { email: fresh().email } });
      await refused(UPDATE, { id: target.id, input: { active: false } });
      await refused(`mutation($id: ID!) { deleteUser(id: $id) { id } }`, { id: target.id });
      await loginAs(h, target.email, target.password); // their own sign-in still works
    }
    await helper.gql(UPDATE, { id: manager.id, input: { name: 'Corrected name' } });
  });
  it('an admin with payments switched off cannot get it back through a new or existing account', async () => {
    const boss = await createUser(h, admin, 'admin');
    await admin.gql(UPDATE, { id: boss.id, input: { permissionOverrides: { 'payments.manage': false } } });
    const limited = await loginAs(h, boss.email, boss.password);
    const manager = await createUser(h, admin, 'sales_manager');
    for (const [query, vars] of [[CREATE, { input: { ...fresh(), role: 'sales_manager' } }], [CREATE, { input: { ...fresh(), role: 'owner' } }], [UPDATE, { id: manager.id, input: { password: 'Harness-pass-16!' } }]] as const) {
      expect((await limited.gqlRaw(query, vars as any)).errors?.[0]?.message).toMatch(/you do not have/i);
    }
  });
  it('still does the ordinary work: add staff, edit them, reset a password, give a right they hold', async () => {
    const made = (await helper.gql(CREATE, { input: { ...fresh(), role: 'sales' } })).createUser;
    await helper.gql(UPDATE, { id: made.id, input: { name: 'Renamed person', password: 'Harness-pass-14!', permissionOverrides: { 'procurement.manage': true } } });
    // The screen sends every field back, changed or not: saving your own name is fine.
    const me: any = await h.prisma.user.findUnique({ where: { id: helperId } });
    await helper.gql(UPDATE, { id: helperId, input: { name: 'Helper', email: me.email, phone: me.phone, role: me.role, active: true, permissionOverrides: me.permissionOverrides } });
  });
  it('an admin still manages owners, but cannot switch back on a right an owner took from them', async () => {
    const boss = await createUser(h, admin, 'owner');
    await admin.gql(UPDATE, { id: boss.id, input: { role: 'admin' } });
    await admin.gql(UPDATE, { id: boss.id, input: { permissionOverrides: { 'pricing.manage': false } } });
    const limited = await loginAs(h, boss.email, boss.password);
    const reply = await limited.gqlRaw(UPDATE, { id: boss.id, input: { permissionOverrides: {} } });
    expect(reply.errors?.[0]?.message).toMatch(/your own|you do not have/i);
  });
  it('the last owner or admin with every right cannot give one up: nobody could switch it back on', async () => {
    const others = await h.prisma.user.findMany({ where: { active: true, role: { in: ['admin', 'owner'] }, id: { not: admin.userId } }, select: { id: true } });
    await h.prisma.user.updateMany({ where: { id: { in: others.map((row) => row.id) } }, data: { active: false } });
    try {
      const reply = await admin.gqlRaw(UPDATE, { id: admin.userId, input: { permissionOverrides: { 'payments.manage': false } } });
      expect(reply.errors?.[0]?.message).toMatch(/last active owner or admin/i);
    } finally {
      await h.prisma.user.updateMany({ where: { id: { in: others.map((row) => row.id) } }, data: { active: true } });
      await h.prisma.user.update({ where: { id: admin.userId }, data: { permissionOverrides: {} } });
    }
  });
});

describe('sales see dispatch jobs and returns of their own orders only', () => {

  it('own order: visible. Someone else\'s: not in any list, and refused by id. The dispatch team sees both.', async () => {
    const mine = await createUser(h, admin, 'sales'); const other = await createUser(h, admin, 'sales');
    const me = await loginAs(h, mine.email, mine.password);
    const orders: Record<string, { order: any; job: any; ret: any }> = {};
    for (const [key, ownerId] of [['mine', mine.id], ['other', other.id]] as const) {
      const w = await h.world(admin, { stock: 5 }); w.ownerId = ownerId;
      const order = await w.directOrder({ qty: 3, paymentMode: 'credit' });
      const { challan } = await w.ship(order.id); await w.deliver(challan.id);
      const ret = await w.returnGoods({ challanId: challan.id, salesOrderId: order.id, qty: 1 });
      const open = await w.directOrder({ qty: 1, paymentMode: 'credit' });
      orders[key] = { order: open, job: await h.prisma.dispatchJob.findUnique({ where: { salesOrderId: open.id } }), ret };
    }
    const look = async (s: Session) => {
      const jobs = (await s.gql(`query { dispatchJobs { id } }`)).dispatchJobs.map((row: any) => row.id);
      const queue = (await s.gql(`query { dispatchQueue }`)).dispatchQueue.map((row: any) => row.id);
      const byOrder = (await s.gql(`query($id: ID) { dispatchQueue(salesOrderId: $id) }`, { id: orders.other.order.id })).dispatchQueue.length;
      const returns = (await s.gql(`query { returnOrders(take: 200) }`)).returnOrders.map((row: any) => row.id);
      const searched = (await s.gql(`query($q: String) { returnOrders(search: $q) }`, { q: orders.other.ret.returnNumber })).returnOrders.length;
      return { jobs, queue, byOrder, returns, searched };
    };
    const sales = await look(me);
    expect(sales.jobs).toContain(orders.mine.job.id); expect(sales.jobs).not.toContain(orders.other.job.id);
    expect(sales.queue).toContain(orders.mine.job.id); expect(sales.queue).not.toContain(orders.other.job.id);
    expect(sales.returns).toContain(orders.mine.ret.id); expect(sales.returns).not.toContain(orders.other.ret.id);
    expect([sales.byOrder, sales.searched]).toEqual([0, 0]);
    const JOB = `query($id: ID!) { dispatchJob(id: $id) { id } }`;
    expect((await me.gql(JOB, { id: orders.mine.job.id })).dispatchJob.id).toBe(orders.mine.job.id);
    expect(isRefused((await me.gqlRaw(JOB, { id: orders.other.job.id })).errors)).toBe(true);
    for (const role of ['dispatch_ops', 'office_staff', 'inventory_manager', 'sales_manager', 'owner']) {
      const team = await look(await h.as(role));
      for (const key of ['mine', 'other']) {
        expect(team.jobs).toContain(orders[key].job.id); expect(team.queue).toContain(orders[key].job.id); expect(team.returns).toContain(orders[key].ret.id);
      }
    }
  });
});

describe('each person is offered only what they can do', () => {
  it('a lead handed to someone else does not show them the earlier salesperson\'s order, delivery or return', async () => {
    const first = await createUser(h, admin, 'sales'); const next = await createUser(h, admin, 'sales');
    const w = await h.world(admin, { stock: 5 }); w.ownerId = first.id;
    const quote = await w.createQuote([w.line({ qty: 2 })]); const order = await w.convertQuote(quote.id);
    const { challan } = await w.ship(order.id); await w.deliver(challan.id); await w.returnGoods({ challanId: challan.id, salesOrderId: order.id, qty: 1 });
    const leadId = (await w.quoteRow(quote.id) as any).leadId;
    const kinds = async (s: Session) => (await s.gql(`query($id: ID!) { leadTimeline(id: $id) }`, { id: leadId })).leadTimeline.entries.map((row: any) => row.kind);
    const FULL = ['order', 'dispatch_job', 'challan', 'return_order'];
    expect(await kinds(await loginAs(h, first.email, first.password))).toEqual(expect.arrayContaining(FULL));
    await h.prisma.lead.update({ where: { id: leadId }, data: { ownerId: next.id } });
    const seen = await kinds(await loginAs(h, next.email, next.password));
    for (const kind of FULL) expect(seen).not.toContain(kind);
    expect(await kinds(admin)).toEqual(expect.arrayContaining(FULL));
  });

  it('switching quotes off leaves the Approvals page working for an owner; purchase orders off leaves Pending inward', async () => {
    const boss = await createUser(h, admin, 'admin');
    await admin.gql(UPDATE, { id: boss.id, input: { permissionOverrides: { 'quotes.manage': false, 'procurement.manage': false } } });
    const s = await loginAs(h, boss.email, boss.password);
    expect((await s.gqlRaw(`query { quotePage(status: "pending_approval", take: 5) }`)).errors).toBeUndefined();
    expect(isRefused((await s.gqlRaw(`query { quotePage(take: 5) }`)).errors)).toBe(true);
    expect((await s.gqlRaw(`query { purchaseDemandPage(take: 5) }`)).errors).toBeUndefined();
    expect(isRefused((await s.gqlRaw(`mutation($id: ID!) { cancelSalesOrder(id: $id, reason: "harness cancel", cancelPurchaseOrderIds: ["x"]) }`, { id: NONE })).errors)).toBe(true);
  });

  it('office staff and sales managers without the Dispatch right are not sent to a page that refuses them', async () => {
    const w = await h.world(admin, { stock: 3 }); const order = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    for (const role of ['office_staff', 'sales_manager']) {
      const s = await h.as(role);
      expect((await s.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: order.id })).salesOrderDetail).toMatchObject({ canDispatch: false, nextStep: { href: null, label: 'With the dispatch team' } });
    }
  });

  it('sales see where their order stands, without links to pages they cannot open', async () => {
    const mine = await createUser(h, admin, 'sales'); const me = await loginAs(h, mine.email, mine.password);
    const w = await h.world(admin, { stock: 3 }); w.ownerId = mine.id;
    const order = await w.directOrder({ qty: 2, paymentMode: 'credit' });
    const detail = async (s: Session) => (await s.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: order.id })).salesOrderDetail;
    expect((await detail(me)).nextStep).toMatchObject({ action: 'pick', label: 'With the dispatch team', href: null });
    expect((await detail(admin)).nextStep.href).toContain('/dashboard/dispatch');
    expect((await (await h.as('dispatch_ops')).gqlRaw(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: order.id })).errors?.length).toBe(1);
    const { challan } = await w.ship(order.id);
    expect((await detail(me)).nextStep).toMatchObject({ action: 'deliver', label: 'Out for delivery', href: null });
    await w.deliver(challan.id);
    const seller = await detail(me);
    expect(seller).toMatchObject({ canDispatch: false, canOpenAccounts: false });
    expect(seller.nextStep).toMatchObject({ action: 'collect', href: `/dashboard/orders/${order.id}?tab=money` });
    expect((await detail(admin)).nextStep.href).toContain('/dashboard/payments?customerId=');
    const list = (await me.gql(`query($ids: [ID!]!) { orderNextSteps(orderIds: $ids) }`, { ids: [order.id] })).orderNextSteps[0];
    expect(list.href).toBe(seller.nextStep.href);
  });

  it('shared look-ups keep working when a right is off: sales people, vendors, architects', async () => {
    const user = await createUser(h, admin, 'office_staff');
    await admin.gql(UPDATE, { id: user.id, input: { permissionOverrides: { 'quotes.manage': false, 'procurement.manage': false, 'dispatch.manage': false } } });
    const s = await loginAs(h, user.email, user.password);
    for (const query of [`query { salesAssignees }`, `query { vendors(take: 1) }`, `query { architects(take: 1) }`, `query { cashOrderBalances(salesOrderIds: []) }`]) expect((await s.gqlRaw(query)).errors).toBeUndefined();
  });
});

describe('stock and sales reports count each thing once', () => {
  const unitsOut = async (sku: string, code: string) => {
    const report = (await admin.gql(`query($f: OwnerReportFilters) { ownerReport(kind: "movers", filters: $f) }`, { f: { tab: 'fast' } })).ownerReport;
    return Number(report.table.rows.find((row: any) => row.sku === sku || row.sku === code)?.out30 || 0);
  };

  it('a godown transfer and a count loss are not sales; a delivery is, once, even after a failed attempt', async () => {
    const w = await h.world(admin, { stock: 500 });
    const other = await w.createLocation();
    const [lot] = await lotsAt(h, w.product.id, w.location.id);
    const moved = await transfer(admin, { from: w.location.id, to: other.id, lotId: (lot as any).lotId, productId: w.product.id, qty: 100 });
    await transitionTransfer(admin, moved.id, 'receive');
    const count = await createCount(admin, { locationId: other.id, lines: [{ productId: w.product.id, lotId: (lot as any).lotId, countedQuantity: 95 }] });
    await approveCount(admin, count.id);
    expect(await unitsOut(w.product.sku, w.product.sku)).toBe(0);

    const order = await w.directOrder({ qty: 200, paymentMode: 'credit' });
    const first = await w.ship(order.id);
    expect(await unitsOut(w.product.sku, w.product.sku)).toBe(200);
    await failDelivery(admin, first.challan.id);
    await cancelChallan(admin, first.challan.id); // the goods come back into the godown
    expect(await unitsOut(w.product.sku, w.product.sku)).toBe(0);
  });

  it('goods that came back from a part delivery, good or broken, are not counted as sent', async () => {
    const w = await h.world(admin, { stock: 50 });
    const order = await w.directOrder({ qty: 20, paymentMode: 'credit' });
    const { challan } = await w.ship(order.id);
    expect(await unitsOut(w.product.sku, w.product.sku)).toBe(20);
    const [line] = await h.prisma.dispatchLine.findMany({ where: { challanId: challan.id } });
    await admin.gql(`mutation($id: ID!, $lines: [PartDeliveryLineInput!]!, $proof: ConfirmDeliveryInput!) { confirmPartDelivery(id: $id, lines: $lines, reason: "Broken on the way", proof: $proof) }`, {
      id: challan.id, lines: [{ dispatchLineId: line.id, cameBackGood: 5, cameBackDamaged: 2 }], proof: { proofType: 'signed_challan', partyChallanSigned: true, driverChallanSigned: true },
    });
    expect(await unitsOut(w.product.sku, w.product.sku)).toBe(13);
    const stock = (await h.as('admin').then((s) => s.gql(`query($id: ID!) { salesOrderDetail(id: $id) }`, { id: order.id }))).salesOrderDetail;
    expect(JSON.stringify(stock.timeline)).toMatch(/Came back from the customer/);
  });

  it('"Where the value stands" does not add quotes, orders and invoices together', async () => {
    const w = await h.world(admin, { stock: 5 });
    const read = async () => (await admin.gql(`query { ownerReport(kind: "orders-invoices") }`)).ownerReport.charts.find((chart: any) => chart.key === 'split');
    const before = await read();
    const value = (chart: any) => Object.fromEntries((chart.rows || chart.slices).map((row: any) => [row.label, Number(row.v)]));
    const quote = await w.createQuote([w.line({ qty: 2 })]);
    const order = await w.convertQuote(quote.id);
    const { challan } = await w.ship(order.id); await w.deliver(challan.id);
    await w.invoice(order.id, challan.id);
    const after = await read();
    expect(after.center).toBeUndefined();
    // One sale of 2,360 with GST is 2,360 at every stage: the same money, seen three times, never added up.
    const grown = Object.entries(value(after)).map(([label, v]) => Math.round((v as number) - (value(before)[label] || 0)));
    expect(grown).toEqual([2360, 2360, 2360]);
  });
});
