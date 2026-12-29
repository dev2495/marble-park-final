import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { Harness, Session, stamp, uniquePhone } from '../harness';
import { deliveryPhotoUrl, ownDeliveryPhoto } from '../../src/modules/dispatch/delivery-photos';

const CREATE = `mutation($input: CreateProductInput!) { createProduct(input: $input) { id sku name defaultMrpInclusive } }`;
const UPDATE = `mutation($id: ID!, $input: UpdateProductInput!) { updateProduct(id: $id, input: $input) { id name defaultMrpInclusive floorPriceInclusive } }`;
const EDIT_CUSTOMER = `mutation($id: ID!, $input: UpdateCustomerInput!) { updateCustomer(id: $id, input: $input) { id city } }`;
const DIRECT = `mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`;

/** Findings of the December 2026 audit, stage 2: who may see and change what. */
describe('audit stage two', () => {
  let h: Harness; let admin: Session; let sales: Session; let stock: Session; let office: Session;
  beforeAll(async () => {
    h = await Harness.boot(); admin = await h.as('admin'); sales = await h.as('sales'); stock = await h.as('inventory_manager'); office = await h.as('office_staff');
    await h.creditMoney(true);
  });
  afterAll(async () => { await h.close(); });
  const message = (result: any) => result.errors?.[0]?.message || '';

  describe('selling prices', () => {
    it('lets item staff correct an item but not its price', async () => {
      const w = await h.world(admin, { stock: 0 });
      const now = await h.prisma.product.findUniqueOrThrow({ where: { id: w.product.id } });
      const same = { defaultMrpInclusive: Number(now.defaultMrpInclusive), defaultNrpInclusive: Number(now.defaultNrpInclusive), floorPriceInclusive: Number(now.floorPriceInclusive) };
      const renamed = await stock.gqlRaw(UPDATE, { id: w.product.id, input: { name: 'Corrected name', ...same } });
      expect(renamed.errors).toBeUndefined();
      expect((await h.prisma.product.findUniqueOrThrow({ where: { id: w.product.id } })).mrpVerifiedAt).toEqual(now.mrpVerifiedAt);
      for (const change of [{ defaultMrpInclusive: 1 }, { defaultNrpInclusive: 1 }, { floorPriceInclusive: 1 }]) {
        expect(message(await stock.gqlRaw(UPDATE, { id: w.product.id, input: { ...same, ...change, mrpChangeReason: 'test' } }))).toMatch(/MRP Control Desk right/);
      }
    });

    it('saves a new item of item staff without a price, for the price desk to complete', async () => {
      const mark = stamp(); const input = { sku: `S2-${mark}`, internalCode: `S2-${mark}`, name: `Item ${mark}`, category: 'Faucets', brand: 'Harness', finish: 'Chrome', unit: 'PC', taxClass: 'GST_18' };
      expect(message(await stock.gqlRaw(CREATE, { input: { ...input, defaultMrpInclusive: 100 } }))).toMatch(/MRP Control Desk right/);
      const made = (await stock.gql(CREATE, { input })).createProduct;
      expect(made.defaultMrpInclusive).toBeNull();
      const missing = (await admin.gql(`query($s: String) { productPricingReadinessPage(search: $s, status: "missing") }`, { s: input.sku })).productPricingReadinessPage;
      expect(JSON.stringify(missing)).toContain(input.sku);
      expect(message(await admin.gqlRaw(CREATE, { input: { ...input, sku: `X${mark}`, internalCode: `X${mark}` } }))).toMatch(/MRP is required/);
    });
  });

  describe('the discount limit in Settings', () => {
    const limit = async (value: number) => { await h.prisma.appSetting.updateMany({ data: { approvalDiscountThreshold: value } }); };
    afterEach(() => limit(100));

    it('holds a quote above it until the owner approves, and lets one below it through', async () => {
      const w = await h.world(admin); // sells at about 15.3% below MRP
      await limit(20);
      expect((await h.prisma.quote.findUniqueOrThrow({ where: { id: (await w.createQuote([w.line({ qty: 1 })])).id } })).approvalStatus).toBe('approved');
      await limit(10);
      const quote = await w.createQuote([w.line({ qty: 1 })]);
      const row: any = await h.prisma.quote.findUniqueOrThrow({ where: { id: quote.id } });
      expect(row).toMatchObject({ approvalStatus: 'pending', status: 'pending_approval' });
      expect(row.approval).toMatchObject({ reason: 'discount_above_limit_requires_owner_approval', discountLimitPercent: 10 });
      await expect(w.convertQuote(quote.id)).rejects.toThrow();
      await admin.gql(`mutation($id: ID!) { approveQuote(id: $id) { id } }`, { id: quote.id });
      await w.convertQuote(quote.id);
      expect(await h.prisma.salesOrder.count({ where: { quoteId: quote.id } })).toBe(1);
    });

    it('stops a direct order of office staff, and not one of the owner', async () => {
      const w = await h.world(admin);
      await limit(10);
      const input = () => ({ customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'credit', paymentTerms: 'Net 30', idempotencyKey: `S2-${stamp()}`, lines: JSON.stringify([w.line({ qty: 1 })]) });
      const manager = await h.as('sales_manager');
      expect(message(await manager.gqlRaw(DIRECT, { input: input() }))).toMatch(/above the 10% limit/);
      expect((await admin.gqlRaw(DIRECT, { input: input() })).errors).toBeUndefined();
    });
  });

  it('lets everybody find a customer, and only its own people and managers correct it', async () => {
    const w = await h.world(admin, { stock: 0 });
    const find = async (s: Session) => (await s.gql(`query($q: String) { customers(search: $q) { id canEdit } }`, { q: w.customer.name })).customers[0];
    expect(await find(sales)).toEqual({ id: w.customer.id, canEdit: false });
    expect(await find(admin)).toEqual({ id: w.customer.id, canEdit: true });
    for (const other of [sales, office]) expect(message(await other.gqlRaw(EDIT_CUSTOMER, { id: w.customer.id, input: { city: 'Surat' } }))).toMatch(/belongs to a colleague/);
    const own = (await sales.gql(`mutation($input: CreateCustomerInput!) { createCustomer(input: $input) { id } }`, { input: { name: `Own ${stamp()}`, phone: uniquePhone() } })).createCustomer;
    expect((await sales.gql(EDIT_CUSTOMER, { id: own.id, input: { city: 'Surat' } })).updateCustomer.city).toBe('Surat');
  });

  it('closes lists that every signed-in person could read', async () => {
    const refused = async (s: Session, query: string) => expect(message(await s.gqlRaw(query))).toMatch(/restricted/);
    for (const query of ['{ purchaseOrders }', '{ goodsReceiptNotes }', '{ procurementSummary }', '{ paymentReceipts }', '{ stockLedgerEntries }', '{ stockCountSessions }']) {
      if (query !== '{ paymentReceipts }') await refused(sales, query);
      expect((await admin.gqlRaw(query)).errors).toBeUndefined();
    }
    await refused(await h.as('dispatch_ops'), '{ paymentReceipts }');
    await refused(stock, '{ paymentReceipts }');
    const page = JSON.stringify(await sales.gql('{ purchaseDemandPage(take: 40) }'));
    expect(page).not.toMatch(/"vendorName"|"vendorId"/);
  });

  it('does not let a manager of users make an account with rights they lack', async () => {
    const before = await h.prisma.user.findUniqueOrThrow({ where: { id: sales.userId } });
    await h.prisma.user.update({ where: { id: sales.userId }, data: { permissionOverrides: { 'users.manage': true } } });
    try {
      const make = (role: string) => sales.gqlRaw(`mutation($input: CreateUserInput!) { createUser(input: $input) { id } }`, { input: { name: 'Second me', email: `s${stamp()}@example.com`.toLowerCase(), password: 'Long-enough-1!', role, phone: uniquePhone() } });
      expect(message(await make('dispatch_ops'))).toMatch(/do not have the right/);
      expect((await make('sales')).errors).toBeUndefined();
    } finally {
      await h.prisma.user.update({ where: { id: sales.userId }, data: { permissionOverrides: before.permissionOverrides as any } });
    }
  });

  it('keeps only a fingerprint of a sign-in key', async () => {
    expect(await h.prisma.session.count({ where: { token: sales.token } })).toBe(0);
    expect(await h.prisma.session.count({ where: { token: createHash('sha256').update(sales.token).digest('hex') } })).toBe(1);
  });

  it('counts sign-in tries that arrive together', async () => {
    const email = `nobody-${stamp()}@example.com`.toLowerCase();
    const tries = await Promise.all(Array.from({ length: 14 }, () => h.publicGql(`mutation($input: LoginInput!) { login(input: $input) { token } }`, { input: { email, password: 'wrong' } })));
    const stopped = tries.filter((row) => /Too many/.test(row.errors?.[0]?.message || ''));
    expect(stopped).toHaveLength(4);
    await h.prisma.auditEvent.deleteMany({ where: { action: { in: ['auth.login.failed', 'auth.login.throttled'] }, metadata: { path: ['email'], equals: email } } });
  });

  it('gives another phone typing the same number a visit of its own', async () => {
    const visit = `mutation($input: ShowroomCheckInInput!) { publicShowroomCheckIn(input: $input) }`;
    const mobile = uniquePhone();
    const first = await h.publicGql(visit, { input: { name: 'First Visitor', mobile } });
    expect(first.errors).toBeUndefined();
    const mine = first.data.publicShowroomCheckIn;
    const other = (await h.publicGql(visit, { input: { name: 'Someone Else', mobile, note: 'not yours' } })).data.publicShowroomCheckIn;
    expect(other.name).toBe('Someone Else'); expect(other.visitToken).not.toBe(mine.visitToken);
    // The first phone may still put its own name right.
    expect((await h.publicGql(visit, { input: { name: 'First Visitor Shah', mobile, visitToken: mine.visitToken } })).data.publicShowroomCheckIn).toEqual({ visitToken: mine.visitToken, name: 'First Visitor Shah' });
    const rows = await (h.prisma as any).showroomVisit.findMany({ where: { mobile: { endsWith: mobile.slice(-10) } }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((row: any) => [row.name, row.note])).toEqual([['First Visitor Shah', ''], ['Someone Else', 'not yours']]);
  });

  it('takes only our own uploads as a delivery photo', async () => {
    const name = '01MAWE97P7WE8SEQ272FH285AE.jpg';
    expect(ownDeliveryPhoto(deliveryPhotoUrl(name))).toBe(`/api/document-vault/delivery/${name}`);
    for (const bad of ['javascript:alert(1)', 'https://example.com/a.jpg', '/api/document-vault/delivery/../x.jpg']) expect(() => ownDeliveryPhoto(bad)).toThrow();
  });

  it('writes down who made a customer link, uploaded a photo or downloaded the history', async () => {
    const w = await h.world(admin);
    const quote = await w.createQuote([w.line({ qty: 1 })]);
    await admin.gql(`mutation($id: ID!) { createQuoteShare(quoteId: $id) }`, { id: quote.id }).catch(async () => admin.gql(`mutation($id: ID!) { createQuoteShare(quoteId: $id) { id } }`, { id: quote.id }));
    expect(await h.prisma.auditEvent.count({ where: { action: 'quote.share.create', entityId: quote.id } })).toBe(1);
    const before = await h.prisma.auditEvent.count({ where: { action: 'audit.export' } });
    await admin.gql('{ auditEventsCsv(take: 1) }');
    expect(await h.prisma.auditEvent.count({ where: { action: 'audit.export' } })).toBe(before + 1);
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const saved = (await admin.gql(`mutation($f: String!, $c: String!) { uploadStoredAsset(filename: $f, contentBase64: $c, scope: "delivery-proof") { id result } }`, { f: 'slip.png', c: png })).uploadStoredAsset;
    expect(saved.result.publicUrl).toBe(deliveryPhotoUrl(saved.id));
    expect(await h.prisma.auditEvent.count({ where: { action: 'asset.upload', entityId: saved.id } })).toBe(1);
    const root = process.env.CATALOGUE_IMAGE_STORAGE_DIR || path.resolve(process.cwd(), '../../apps/web/public/catalogue-images');
    fs.rmSync(path.join(root, 'delivery-photos', saved.id), { force: true });
  });
});
