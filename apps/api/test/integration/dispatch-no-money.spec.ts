import * as fs from 'fs';
import * as path from 'path';
import { parse, print, OperationDefinitionNode } from 'graphql';
import { Harness, Session } from '../harness';
import { isRefused } from '../money-support';
import { Transport, ok } from '../transport-helpers';
import { dispatchMayRun } from '../../src/modules/auth/dispatch-view';

/**
 * Every query the web app holds is sent by a Dispatch user with real ids (requirements of 29 Dec 2026).
 * It is either refused, or its reply holds none of the odd amounts and purchase order numbers set up here.
 */
const WEB = path.resolve(__dirname, '../../../web/src');
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : []));

function queries() {
  const out = new Map<string, OperationDefinitionNode>();
  for (const file of files(WEB)) for (const m of fs.readFileSync(file, 'utf8').matchAll(/gql`([^`]*?)`/g)) {
    if (m[1].includes('${')) continue;
    let doc; try { doc = parse(m[1]); } catch { continue; }
    for (const def of doc.definitions) if (def.kind === 'OperationDefinition' && def.operation === 'query') out.set(print(def), def);
  }
  return Array.from(out.values());
}

describe('dispatch never gets money or purchase orders', () => {
  let h: Harness; let admin: Session; let dispatch: Session; let t: Transport;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); dispatch = await h.as('dispatch_ops'); t = new Transport(h, admin); });
  afterAll(async () => { await h.close(); });

  it('what every page sends (menu, sign-in timer) is open to dispatch', () => {
    const closed = ['app/dashboard/layout.tsx', 'components/session-timeout-guard.tsx', 'components/dashboard/dispatch-ops-dashboard.tsx', 'app/dashboard/inward/page.tsx', 'app/dashboard/stock-bookings/page.tsx', 'app/dashboard/dispatch/desk-parts.tsx']
      .flatMap((file) => Array.from(fs.readFileSync(path.join(WEB, file), 'utf8').matchAll(/gql`([^`]*?)`/g)).flatMap((m) => parse(m[1]).definitions as OperationDefinitionNode[]))
      .flatMap((def) => def.selectionSet.selections.map((s: any) => s.name.value as string)).filter((field) => !dispatchMayRun(field));
    expect(closed).toEqual([]);
  });

  it('all queries of the web app, sent by dispatch', async () => {
    // Amounts nobody else uses: 7,133.37 for a piece, 641.19 for the vehicle, 53.71 paid, 4,217.83 bought at.
    const a = await t.ready(3, { rate: 7133.37, unitCost: 4217.83, weightKg: 7 }); const b = await t.ready(2, { rate: 7133.37, unitCost: 4217.83 });
    await admin.gql(`mutation($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`, { input: { salesOrderId: a.order.id, amount: 53.71, paymentMode: 'upi', reference: 'HT-ODD', idempotencyKey: `HT-ODD-${a.order.id}` } });
    const load = await t.load({ orders: [a.entry], freightCost: 641.19 });
    const short = await h.world(admin, { stock: 0, rate: 7133.37 });
    const waiting = await short.directOrder({ qty: 4 });
    const demand = await h.prisma.purchaseDemand.findFirstOrThrow({ where: { sourceOrderId: waiting.id } });
    const po = (await admin.gql(`mutation($input: CreatePurchaseOrderInput!) { createPurchaseOrder(input: $input) }`, { input: { vendorName: 'Zyxwv Secret Supplier', demandIds: [demand.id] } })).createPurchaseOrder;
    const poNumber = (await h.prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).poNumber;
    const slip = load.slips[0].id as string;

    // One total is enough to know an order by; paise and whole rupees, with and without commas.
    const odd = [7133.37, 641.19, 53.71, 4217.83, 713337, 64119, 421783];
    for (const id of [a.order.id, b.order.id, waiting.id]) { const row = await h.prisma.salesOrder.findUniqueOrThrow({ where: { id } }); odd.push(Number(row.totalAmount)); }
    const words = [...odd.map(String), ...odd.map((n) => n.toLocaleString('en-IN')), poNumber, 'Zyxwv', '₹'];

    const every = [load.id, slip, a.order.id, b.order.id, waiting.id, a.line.id, a.w.product.id, short.product.id, a.w.customer.id, po.id];
    const leaks: string[] = []; const failed: string[] = []; const open = new Set<string>(); let refused = 0;
    for (const def of queries()) {
      const fields = def.selectionSet.selections.map((s: any) => s.name.value as string);
      const vars = def.variableDefinitions || [];
      const text = (type: any): string => (type.kind === 'NonNullType' ? text(type.type) : type.kind === 'ListType' ? `[${text(type.type)}]` : type.name.value);
      const build = (id: string | null) => Object.fromEntries(vars.flatMap((v) => {
        const name = v.variable.name.value; const type = text(v.type); const must = v.type.kind === 'NonNullType';
        if (/ids?$/i.test(name) && id) return [[name, type.startsWith('[') ? [id] : id]];
        if (name === 'search') return id ? [] : [[name, '']];
        if (type === 'LoadPreviewInput') return [[name, { orders: [b.entry], transportMode: 'transporter', transporterName: 'Any' }]];
        return must ? [[name, type.startsWith('[') ? [] : type === 'String' || type === 'ID' ? 'x' : type === 'Boolean' ? false : /Int|Float/.test(type) ? 1 : {}]] : [];
      }));
      const takesId = vars.some((v) => /ids?$/i.test(v.variable.name.value));
      const allowed = fields.every(dispatchMayRun);
      let worked = false; let said = '';
      for (const id of takesId ? every : [null]) {
        const r = await dispatch.gqlRaw(print(def), build(id));
        if (!allowed) { if (!isRefused(r.errors) && Object.values(r.data || {}).some((value) => value !== null)) leaks.push(`${fields.join('+')}: not refused`); refused += 1; break; }
        // Times are taken out first: 10:47:53.715Z would read as the ₹53.71 above.
        const reply = JSON.stringify([r.data, r.errors?.map((e: any) => e.message)]).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '');
        const found = words.filter((word) => reply.includes(word));
        if (found.length) leaks.push(`${fields.join('+')} (${id}): ${found.join(', ')}`);
        if (r.errors?.length) said = r.errors[0].message; else worked = true;
      }
      if (allowed) { fields.forEach((f) => open.add(f)); if (!worked) failed.push(`${def.name?.value || fields[0]}: ${said}`); }
    }
    // eslint-disable-next-line no-console
    console.log(`open to dispatch: ${Array.from(open).sort().join(', ')}\nrefused: ${refused}\nnever answered: ${failed.join(' | ')}`);
    expect(leaks).toEqual([]);
    expect(open.size).toBeGreaterThan(20); expect(refused).toBeGreaterThan(100);
    expect(ok(await dispatch.gqlRaw(`query($id: ID!) { transportTrip(id: $id) }`, { id: load.id }), 'transportTrip').id).toBe(load.id);
  }, 300000);
});
