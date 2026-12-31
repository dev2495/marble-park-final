import request = require('supertest');
import { Harness, Session, stamp, uniquePhone } from '../harness';

const LIST = `query($status: String, $search: String) { websiteEnquiries(status: $status, search: $search) }`;
const CONVERT = `mutation($id: ID!) { convertWebsiteEnquiry(id: $id) }`;

describe('website leads: from the form on marblepark.in to a lead', () => {
  let h: Harness; let sales: Session; let office: Session;
  let address = 1;
  beforeAll(async () => {
    h = await Harness.boot();
    (h.app.getHttpAdapter().getInstance() as any).set('trust proxy', 1);
    sales = await h.as('sales'); office = await h.as('office_staff');
  });
  afterAll(async () => { await h.close(); });

  // Each visitor writes from an address of their own, as Caddy reports it.
  const send = (body: any, from = `203.0.113.${address++}`) => request(h.app.getHttpServer()).post('/api/website/enquiry').set('x-forwarded-for', from).send(body);
  const rowsOf = (mobile: string) => h.prisma.websiteEnquiry.findMany({ where: { mobile }, orderBy: { createdAt: 'asc' } });
  const toldAbout = (entityId: string) => h.prisma.notification.findMany({ where: { type: 'website_lead', entityId } });

  it('keeps what the visitor wrote, tells the team and shows it to staff', async () => {
    const mobile = uniquePhone();
    const name = `Web Visitor ${stamp()}`;
    const reply = await send({ name, mobile: `+91 ${mobile.slice(0, 5)} ${mobile.slice(5)}`, needs: ['Tiles & slabs', 'Kitchen', 'Kitchen'], note: ' Two bathrooms\nin Daman ', product: 'Statuario Freddo', prefer: 'whatsapp', page: '/tiles-and-slabs/' });
    expect(reply.status).toBe(200); expect(reply.body).toEqual({ ok: true });
    const [row] = await rowsOf(mobile);
    expect(row).toMatchObject({ name, mobile, needs: ['Tiles & slabs', 'Kitchen'], note: 'Two bathrooms in Daman', product: 'Statuario Freddo', prefer: 'whatsapp', status: 'new', customerId: null, leadId: null });
    expect((await toldAbout(row.id)).map((note) => note.targetRole).sort()).toEqual(['office_staff', 'owner_admin', 'sales', 'sales_manager']);
    const seen = (await sales.gql(LIST, { status: 'new', search: mobile.slice(-6) })).websiteEnquiries;
    expect(seen.rows.map((entry: any) => entry.id)).toEqual([row.id]); expect(seen.counts.new).toBe(1);
    expect(await h.prisma.customer.count({ where: { mobile } })).toBe(0);
  });

  it('says what is wrong with a bad form and saves nothing', async () => {
    const mobile = uniquePhone();
    expect((await send({ name: 'A', mobile })).body.error).toMatch(/name/);
    for (const bad of ['12345', '1234567890', `${mobile}9`, { $gt: '' }, null]) {
      const reply = await send({ name: 'Somebody', mobile: bad });
      expect(reply.status).toBe(400); expect(reply.body.error).toMatch(/10-digit/);
    }
    expect((await send([])).status).toBe(400);
    expect(await rowsOf(mobile)).toHaveLength(0);
  });

  it('takes a second tap as the same enquiry, and tells the team once about one number', async () => {
    const mobile = uniquePhone();
    const body = { name: 'Double Tap', mobile, needs: ['Kitchen'] };
    await send(body); await send({ ...body, prefer: 'whatsapp' });
    expect((await rowsOf(mobile)).map((row) => row.prefer)).toEqual(['whatsapp']);
    await send({ ...body, note: 'Also a chimney' });
    const rows = await rowsOf(mobile);
    expect(rows).toHaveLength(2);
    expect(await toldAbout(rows[0].id)).toHaveLength(4); expect(await toldAbout(rows[1].id)).toHaveLength(0);
  });

  it('puts a robot aside without telling anyone, and slows one address down', async () => {
    const mobile = uniquePhone();
    expect((await send({ name: 'Robot', mobile, hp_ref: 'http://spam' })).body).toEqual({ ok: true });
    const [row] = await rowsOf(mobile);
    expect(row.status).toBe('closed'); expect(await toldAbout(row.id)).toHaveLength(0);
    const from = '198.51.100.7';
    const codes: number[] = [];
    for (let i = 0; i < 8; i += 1) codes.push((await send({ name: 'x', mobile }, from)).status);
    expect(codes).toEqual([400, 400, 400, 400, 400, 400, 429, 429]);
  });

  it('marks who contacted them, and the first person keeps it', async () => {
    const mobile = uniquePhone();
    await send({ name: 'Call Me', mobile });
    const [row] = await rowsOf(mobile);
    const contact = `mutation($id: ID!, $by: String!) { contactWebsiteEnquiry(id: $id, by: $by) }`;
    await sales.gql(contact, { id: row.id, by: 'call' }); await office.gql(contact, { id: row.id, by: 'whatsapp' });
    const [after] = await rowsOf(mobile);
    expect(after).toMatchObject({ status: 'contacted', handledBy: sales.userId }); expect(after.contactedAt).toBeTruthy();
    const status = `mutation($id: ID!, $status: String!) { setWebsiteEnquiryStatus(id: $id, status: $status) }`;
    await sales.gql(status, { id: row.id, status: 'closed' });
    expect((await sales.gql(status, { id: row.id, status: 'new' })).setWebsiteEnquiryStatus.status).toBe('contacted');
    expect((await sales.gqlRaw(status, { id: row.id, status: 'converted' })).errors).toBeTruthy();
  });

  it('makes one customer and one lead, even when two people press together', async () => {
    const mobile = uniquePhone();
    await send({ name: 'Buyer Shah', mobile, city: 'Silvassa', needs: ['Basins & WCs'], note: 'Needs it by Diwali' });
    const [row] = await rowsOf(mobile);
    await Promise.all([sales.gqlRaw(CONVERT, { id: row.id }), office.gqlRaw(CONVERT, { id: row.id })]);
    const [after] = await rowsOf(mobile);
    const customers = await h.prisma.customer.findMany({ where: { mobile } });
    expect(customers).toHaveLength(1); expect(customers[0]).toMatchObject({ name: 'Buyer Shah', city: 'Silvassa' });
    const leads = await h.prisma.lead.findMany({ where: { customerId: customers[0].id } });
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ source: 'Website', stage: 'new', title: 'Buyer Shah: Basins & WCs' }); expect(leads[0].notes).toContain('Needs it by Diwali');
    const story = await h.prisma.activity.findMany({ where: { leadId: leads[0].id } });
    expect(story).toHaveLength(1); expect(story[0].message).toContain('Looking for Basins & WCs. Needs it by Diwali');
    expect(after).toMatchObject({ status: 'converted', leadId: leads[0].id, customerId: customers[0].id });
    expect((await sales.gql(CONVERT, { id: row.id })).convertWebsiteEnquiry).toEqual({ leadId: leads[0].id, created: false });
  });

  it('makes one customer from two enquiries of one person, turned into leads together', async () => {
    const mobile = uniquePhone();
    await send({ name: 'Two Notes', mobile, note: 'Tiles for the hall' }); await send({ name: 'Two Notes', mobile, note: 'And a kitchen sink' });
    const rows = await rowsOf(mobile);
    const made = await Promise.all([sales.gql(CONVERT, { id: rows[0].id }), office.gql(CONVERT, { id: rows[1].id })]);
    expect(new Set(made.map((reply) => reply.convertWebsiteEnquiry.leadId)).size).toBe(2);
    expect(await h.prisma.customer.count({ where: { mobile } })).toBe(1);
    // A salesperson sees whose lead it is, and is offered only their own to open.
    const seen = (await sales.gql(LIST, { status: 'converted', search: mobile })).websiteEnquiries.rows;
    expect(seen.map((row: any) => [row.note, row.canOpenLead])).toEqual([['And a kitchen sink', false], ['Tiles for the hall', true]]);
    expect(seen[0].leadOwner).toBeTruthy();
  });

  it('uses the customer already on file, and does not change their record', async () => {
    const w = await h.world(await h.as('admin'));
    const mobile = uniquePhone();
    await h.prisma.customer.update({ where: { id: w.customer.id }, data: { mobile: `0${mobile}` } });
    const before = await h.prisma.customer.findUnique({ where: { id: w.customer.id } });
    await send({ name: 'Another Name', mobile });
    const [row] = await rowsOf(mobile);
    expect(row.customerId).toBe(w.customer.id);
    const { leadId } = (await sales.gql(CONVERT, { id: row.id })).convertWebsiteEnquiry;
    expect((await h.prisma.lead.findUnique({ where: { id: leadId } }))!.customerId).toBe(w.customer.id);
    expect(await h.prisma.customer.findUnique({ where: { id: w.customer.id } })).toEqual(before);
  });

  it('is closed to people who do not answer enquiries', async () => {
    for (const role of ['dispatch_ops', 'inventory_manager']) expect((await (await h.as(role)).gqlRaw(LIST)).errors).toBeTruthy();
    expect((await h.publicGql(LIST)).errors).toBeTruthy();
  });
});
