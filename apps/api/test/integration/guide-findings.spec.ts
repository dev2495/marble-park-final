import { Harness, Session, stamp, uniquePhone } from '../harness';
import { publicToken } from '../../src/modules/products/public-catalogue.service';

/** The faults found while the user guides were recorded (28 Dec 2026), each through the real API. */
describe('faults found while recording the guides', () => {
  let h: Harness; let admin: Session; let sales: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); sales = await h.as('sales'); });
  afterAll(async () => { await h.close(); });
  const refusal = (r: any) => (r.errors || []).map((e: any) => e.message).join('; ');

  it('a lead with an item that has no quantity is refused and nothing is saved', async () => {
    const w = await h.world(admin, { stock: 1 });
    const second = await w.createProduct();
    const title = `Harness lead ${stamp()}`;
    const rows = (qty: number) => JSON.stringify([
      { productId: w.product.id, sku: w.product.sku, name: w.product.name, category: 'Faucets', qty: 2, price: 100, area: 'Kitchen' },
      { productId: second.id, sku: second.sku, name: second.name, category: 'Faucets', qty, price: 100, area: 'Kitchen' },
    ]);
    const CREATE = `mutation($input: CreateLeadInput!) { createLead(input: $input) { id } }`;
    const input = { customerId: w.customer.id, ownerId: w.ownerId, title };
    const refused = await admin.gqlRaw(CREATE, { input: { ...input, intentRows: rows(0) } });
    expect(refusal(refused)).toContain(`${second.name} (Kitchen)`);
    expect(await h.prisma.lead.count({ where: { title } })).toBe(0);

    const lead = (await admin.gql(CREATE, { input: { ...input, intentRows: rows(3) } })).createLead;
    const intent = (await h.prisma.leadIntent.findFirst({ where: { leadId: lead.id } }))!;
    expect((intent.rows as any[]).map((row) => row.qty)).toEqual([2, 3]);

    // The same on an intent that is changed later: the rows it had stay as they were.
    const worse = (intent.rows as any[]).map((row, index) => (index ? { ...row, qty: 0, quantity: 0 } : row));
    const r = await admin.gqlRaw(`mutation($id: ID!, $input: UpdateIntentInputDto!) { updateIntent(id: $id, input: $input) }`, { id: intent.id, input: { rows: JSON.stringify(worse) } });
    expect(refusal(r)).toContain(second.name);
    expect(((await h.prisma.leadIntent.findUnique({ where: { id: intent.id } }))!.rows as any[]).map((row) => row.qty)).toEqual([2, 3]);
  });

  it('sales staff add an architect while quoting, once per person, and nothing else', async () => {
    const ADD = `mutation($kind: String!, $input: QuickAddMasterInput!) { quickAddMaster(kind: $kind, input: $input) }`;
    const name = `Ar. Harness ${stamp()}`;
    const phone = uniquePhone();
    const first = (await sales.gql(ADD, { kind: 'architect', input: { name, phone } })).quickAddMaster;
    expect((await h.prisma.architect.findUnique({ where: { id: first.id } }))!.name).toBe(name);
    expect((await sales.gql(ADD, { kind: 'architect', input: { name: name.toUpperCase() } })).quickAddMaster.id).toBe(first.id);
    expect((await sales.gql(ADD, { kind: 'architect', input: { name, phone: `+91 ${phone}` } })).quickAddMaster.id).toBe(first.id);
    // Another person with the same name has another mobile.
    expect((await sales.gql(ADD, { kind: 'architect', input: { name, phone: uniquePhone() } })).quickAddMaster.id).not.toBe(first.id);
    for (const kind of ['vendor', 'brand']) expect(refusal(await sales.gqlRaw(ADD, { kind, input: { name: `Harness ${stamp()}` } }))).toMatch(/restricted|permission|not allowed/i);
    const dispatch = await h.as('dispatch_ops');
    expect(refusal(await dispatch.gqlRaw(ADD, { kind: 'architect', input: { name: `Ar. ${stamp()}` } }))).toMatch(/restricted|permission|not allowed/i);
  });

  it('a display piece stands in the showroom, comes out of the godown and goes back there', async () => {
    const w = await h.world(admin, { stock: 0 });
    const godown = await w.createLocation();
    const showroom = await w.createLocation(`Showroom ${stamp()}`);
    await w.receiveGoods({ qty: 5, locationId: godown.id });
    const lot = (await h.prisma.inventoryLot.findFirst({ where: { productId: w.product.id } }))!;
    const free = async () => Number((await h.prisma.inventoryLotBalance.findFirst({ where: { lotId: lot.id, locationId: godown.id } }))!.available);
    const CREATE = `mutation($input: DisplaySampleInput!) { createDisplaySample(input: $input) }`;
    const input = { productId: w.product.id, internalCode: `D-${stamp()}`, locationId: showroom.id, displayZone: 'Wall', sourceLotId: lot.id, issuedQuantity: 1 };
    expect(refusal(await admin.gqlRaw(CREATE, { input }))).toMatch(/place it is taken from/);
    expect(await free()).toBe(5);

    const sample = (await admin.gql(CREATE, { input: { ...input, sourceLocationId: godown.id } })).createDisplaySample;
    expect(sample.locationId).toBe(showroom.id);
    expect(await free()).toBe(4);

    await admin.gql(`mutation($id: ID!, $input: DisplaySampleTransitionInput!) { transitionDisplaySample(id: $id, input: $input) }`, { id: sample.id, input: { action: 'return_to_stock', returnQuantity: 1, reason: 'Design is discontinued' } });
    expect(await free()).toBe(5);
    expect(await h.prisma.inventoryLotBalance.count({ where: { lotId: lot.id, locationId: showroom.id } })).toBe(0);
  });

  it('the customer page of a sticker works without an app address, and never says the finish', async () => {
    const w = await h.world(admin, { stock: 1 });
    const token = publicToken(14);
    await h.prisma.product.update({ where: { id: w.product.id }, data: { publicToken: token, name: `Harness spout ${w.stamp} - Chrome`, description: 'Brass, Chrome, 600 mm' } as any });
    const settings = (await h.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' } }))!;
    const page = async () => (await h.publicGql(`query($t: String!) { publicCatalogueProduct(token: $t) }`, { t: token })).data.publicCatalogueProduct;
    const address = (canonicalAppUrl: string) => h.prisma.appSetting.update({ where: { id: settings.id }, data: { canonicalAppUrl } });
    try {
      await address('erp.example.in/');
      expect((await page()).url).toBe(`https://erp.example.in/p/${token}`);
      await address('not an address');
      const got = await page();
      expect(got.product.name).toBe(`Harness spout ${w.stamp}`);
      expect(got.product.description).toBe('Brass, 600 mm');
      expect(got.product).not.toHaveProperty('finish');
      expect(JSON.stringify(got.product)).not.toMatch(/chrome/i);

      const SAVE = `mutation($input: UpdateSettingsInput!) { updateAppSettings(input: $input) { __typename } }`;
      await address('https://erp.example.in');
      expect(refusal(await admin.gqlRaw(SAVE, { input: { canonicalAppUrl: 'our shop' } }))).toMatch(/web address/);
      await admin.gql(SAVE, { input: { canonicalAppUrl: '' } });
      expect((await h.prisma.appSetting.findUnique({ where: { id: settings.id } }))!.canonicalAppUrl).toBe('https://erp.example.in');
    } finally { await address(settings.canonicalAppUrl); }
  });
});
