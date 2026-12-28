/**
 * Bill-to party (plan section 11): a quote, order or invoice made out to another name of the customer
 * (usually their company), with its own GSTIN and state. The customer stays the person.
 */
import * as fs from 'fs';
import * as path from 'path';
import { Harness, Session, World, stamp } from '../harness';
import { createUser, isRefused, loginAs } from '../money-support';

const MUMBAI_CO = { name: 'ABC Interiors Pvt Ltd', gstin: '27ABCDE1234F1Z5', address: 'Office 4, Andheri East', city: 'Mumbai' };
const VAPI_CO = { name: 'Vapi Builders LLP', gstin: '24ABCDE1234F1Z5', address: 'GIDC Phase 2', city: 'Vapi' };
const COMPANY_GSTIN = '24AAAAA0000A1Z5';

describe('bill-to party', () => {
  let h: Harness; let admin: Session;
  let savedSettings: { id: string; gstNumber: string | null; invoiceGstSplitEnabled: boolean } | null = null;

  beforeAll(async () => {
    h = await Harness.boot(); admin = await h.as('admin');
    const settings: any = await h.prisma.appSetting.findFirst({ orderBy: { updatedAt: 'desc' } });
    if (settings) {
      savedSettings = { id: settings.id, gstNumber: settings.gstNumber, invoiceGstSplitEnabled: settings.invoiceGstSplitEnabled };
      // The shop is in Gujarat; the GST split setting is on for these invoices.
      await h.prisma.appSetting.update({ where: { id: settings.id }, data: { gstNumber: COMPANY_GSTIN, invoiceGstSplitEnabled: true } as any });
    }
  });
  afterAll(async () => {
    if (savedSettings) await h.prisma.appSetting.update({ where: { id: savedSettings.id }, data: { gstNumber: savedSettings.gstNumber, invoiceGstSplitEnabled: savedSettings.invoiceGstSplitEnabled } as any });
    await h.close();
  });

  const saveProfile = (s: Session, input: Record<string, any>) => s.gqlRaw(`mutation($input: CustomerBillingProfileInput!) { saveCustomerBillingProfile(input: $input) }`, { input });
  async function profile(w: World, company = MUMBAI_CO, extra: Record<string, any> = {}) {
    const r = await saveProfile(admin, { customerId: w.customer.id, ...company, ...extra });
    expect(r.errors).toBeUndefined();
    return r.data.saveCustomerBillingProfile;
  }
  const billToOf = (p: any) => JSON.stringify({ profileId: p.id, name: p.name, gstin: p.gstin, address: p.address, city: p.city, state: p.state });
  const invoiceView = (id: string) => admin.gql(`query($id: ID!) { salesInvoice(id: $id) }`, { id }).then((d) => d.salesInvoice);

  async function quoteWithBillTo(w: World, billTo: string | null, qty = 2) {
    return (await admin.gql(`mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id quoteNumber leadId billTo } }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, title: `Bill-to ${w.stamp}`, lines: JSON.stringify([w.line({ qty })]), ...(billTo !== null ? { billTo } : {}) },
    })).createQuote;
  }
  async function shipAndInvoice(w: World, orderId: string) {
    const { challan } = await w.ship(orderId);
    return w.invoice(orderId, challan.id);
  }

  it('quote in a company name: the order inherits it, the invoice freezes it, IGST for another state', async () => {
    const w = await h.world(admin, { stock: 10 });
    const p = await profile(w);
    expect(p.state).toBe('Maharashtra');
    expect(p.stateCode).toBe('27');
    const quote = await quoteWithBillTo(w, billToOf(p));
    expect(quote.billTo).toMatchObject({ profileId: p.id, name: MUMBAI_CO.name, gstin: MUMBAI_CO.gstin, stateCode: '27' });
    const order = await w.convertQuote(quote.id);
    expect((await w.order(order.id))!.billTo).toMatchObject({ name: MUMBAI_CO.name, gstin: MUMBAI_CO.gstin });
    const created = await h.prisma.auditEvent.findFirst({ where: { entityType: 'SalesOrder', entityId: order.id, action: 'sales_order.create' } });
    expect(created?.summary).toContain(MUMBAI_CO.name);

    const invoice = await shipAndInvoice(w, order.id);
    const row = await h.prisma.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(row.billTo).toMatchObject({ name: MUMBAI_CO.name, gstin: MUMBAI_CO.gstin, source: 'document', contactName: w.customer.name });
    const view = await invoiceView(invoice.id);
    expect(view.party).toMatchObject({ isOtherName: true, label: `${MUMBAI_CO.name} · ${w.customer.name}` });
    expect(view.gstSplit).toMatchObject({ enabled: true, interState: true, placeOfSupplyCode: '27', cgst: 0, sgst: 0 });
    expect(view.gstSplit.igst).toBeCloseTo(Number(row.taxAmount), 2);
    expect(Number(row.taxAmount)).toBeGreaterThan(0);

    // Renaming the profile or the customer afterwards does not change the issued invoice.
    await profile(w, { ...MUMBAI_CO, name: 'ABC Interiors (renamed) Pvt Ltd' }, { id: p.id });
    await h.prisma.customer.update({ where: { id: w.customer.id }, data: { name: `Renamed ${stamp()}` } });
    const later = await invoiceView(invoice.id);
    expect(later.party.billTo.name).toBe(MUMBAI_CO.name);
    expect(later.billTo.contactName).toBe(w.customer.name);
    expect(later.gstSplit.interState).toBe(true);

    // The statement shows the line as billed in the company name; the receipt reads it too.
    const statement = (await admin.gql(`query($id: ID!) { customerStatement(customerId: $id, take: 5000) }`, { id: w.customer.id })).customerStatement;
    expect(statement.entries.find((entry: any) => entry.sourceId === invoice.id)?.billedAs).toBe(MUMBAI_CO.name);
    const receipt = await w.receipt({ amount: 100, salesInvoiceId: invoice.id });
    const payment = (await admin.gql(`query($id: ID!) { customerPayment(id: $id) }`, { id: receipt.id })).customerPayment;
    expect(payment.party).toMatchObject({ isOtherName: true });
    expect(payment.billTo.name).toBe(MUMBAI_CO.name);
  });

  it('a company GSTIN in the shop state gives CGST + SGST', async () => {
    const w = await h.world(admin, { stock: 10 });
    const p = await profile(w, VAPI_CO);
    const order = (await admin.gql(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'credit', idempotencyKey: `HT-DO-${stamp()}`, lines: JSON.stringify([w.line({ qty: 2 })]), billTo: JSON.stringify({ profileId: p.id }) },
    })).createDirectSalesOrder;
    expect(order.billTo).toMatchObject({ name: VAPI_CO.name, gstin: VAPI_CO.gstin, stateCode: '24' });
    const invoice = await shipAndInvoice(w, order.id);
    const view = await invoiceView(invoice.id);
    expect(view.gstSplit).toMatchObject({ interState: false, placeOfSupplyCode: '24', igst: 0 });
    expect(view.gstSplit.cgst + view.gstSplit.sgst).toBeCloseTo(Number(view.taxAmount), 2);
  });

  it('with no bill-to everything is as before', async () => {
    const w = await h.world(admin, { stock: 10 });
    const quote = await quoteWithBillTo(w, null);
    expect(quote.billTo).toBeNull();
    const order = await w.convertQuote(quote.id);
    expect((await w.order(order.id))!.billTo).toBeNull();
    const invoice = await shipAndInvoice(w, order.id);
    const view = await invoiceView(invoice.id);
    // The invoice still keeps its own copy, of the customer as they are at posting.
    expect(view.billTo).toMatchObject({ name: w.customer.name, source: 'customer' });
    expect(view.party).toMatchObject({ isOtherName: false, label: w.customer.name });
    // Customer with no GSTIN and no state: an over-the-counter sale in the shop's state.
    expect(view.gstSplit).toMatchObject({ interState: false, placeOfSupplyCode: '24', placeOfSupplyAssumed: true });
    const statement = (await admin.gql(`query($id: ID!) { customerStatement(customerId: $id, take: 5000) }`, { id: w.customer.id })).customerStatement;
    expect(statement.entries.every((entry: any) => !entry.billedAs)).toBe(true);
  });

  it('the order bill-to changes before the first invoice only, and not by a sales user', async () => {
    const w = await h.world(admin, { stock: 10 });
    const p = await profile(w);
    const order = await w.directOrder({ qty: 2, paymentMode: 'credit' });
    const set = (s: Session, billTo: string | null) => s.gqlRaw(`mutation($id: ID!, $billTo: String) { setSalesOrderBillTo(salesOrderId: $id, billTo: $billTo) }`, { id: order.id, billTo });

    const salesUser = await createUser(h, admin, 'sales');
    const sales = await loginAs(h, salesUser.email, salesUser.password);
    const refused = await set(sales, billToOf(p));
    expect(isRefused(refused.errors)).toBe(true);

    const changed = await set(admin, billToOf(p));
    expect(changed.errors).toBeUndefined();
    expect(changed.data.setSalesOrderBillTo.billTo).toMatchObject({ name: MUMBAI_CO.name });
    const audit = await h.prisma.auditEvent.findFirst({ where: { entityType: 'SalesOrder', entityId: order.id, action: 'order.bill_to_changed' } });
    expect(audit?.summary).toContain(MUMBAI_CO.name);
    expect((audit?.metadata as any)?.salesOrderId).toBe(order.id);

    const backToCustomer = await set(admin, null);
    expect(backToCustomer.errors).toBeUndefined();
    expect((await w.order(order.id))!.billTo).toBeNull();
    await set(admin, billToOf(p));

    await shipAndInvoice(w, order.id);
    const afterInvoice = await set(admin, null);
    expect(afterInvoice.errors?.[0]?.message).toMatch(/Already invoiced to ABC Interiors Pvt Ltd .*Raise a credit note/);
    expect((await w.order(order.id))!.billTo).toMatchObject({ name: MUMBAI_CO.name });
  });

  it('refuses a billing name of another customer and a bad GSTIN, with the helper message', async () => {
    const w = await h.world(admin, { stock: 5 });
    const other = await h.world(admin, { stock: 0 });
    const theirs = await profile(other);
    const r = await admin.gqlRaw(`mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id } }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, title: 'x', lines: JSON.stringify([w.line({ qty: 1 })]), billTo: billToOf(theirs) },
    });
    expect(r.errors?.[0]?.message).toMatch(/belongs to another customer/);
    const bad = await saveProfile(admin, { customerId: w.customer.id, name: 'Bad GST Co', gstin: '27ABCDE1234' });
    expect(bad.errors?.[0]?.message).toBe('27ABCDE1234 is not a valid GSTIN. It has 15 characters and starts with the 2-digit state code, for example 24ABCDE1234F1Z5.');
    const typed = await admin.gqlRaw(`mutation($input: CreateDirectSalesOrderInput!) { createDirectSalesOrder(input: $input) }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, paymentMode: 'credit', idempotencyKey: `HT-DO-${stamp()}`, lines: JSON.stringify([w.line({ qty: 1 })]), billTo: JSON.stringify({ name: 'Typed Co', gstin: 'XX123' }) },
    });
    expect(typed.errors?.[0]?.message).toMatch(/XX123 is not a valid GSTIN/);
  });

  it('billing names: one default per customer, archived not deleted, listed only when asked', async () => {
    const w = await h.world(admin, { stock: 0 });
    const a = await profile(w, MUMBAI_CO, { isDefault: true });
    const b = await profile(w, VAPI_CO, { isDefault: true });
    const rows = await h.prisma.customerBillingProfile.findMany({ where: { customerId: w.customer.id } });
    expect(rows.filter((row) => row.isDefault).map((row) => row.id)).toEqual([b.id]);
    const archived = await admin.gql(`mutation($id: ID!) { archiveCustomerBillingProfile(id: $id) }`, { id: a.id });
    expect(archived.archiveCustomerBillingProfile.archivedAt).toBeTruthy();
    const list = (await admin.gql(`query($id: ID!) { customerBillingProfiles(customerId: $id) }`, { id: w.customer.id })).customerBillingProfiles;
    expect(list.map((row: any) => row.id)).toEqual([b.id]);
    const all = (await admin.gql(`query($id: ID!) { customerBillingProfiles(customerId: $id, includeArchived: true) }`, { id: w.customer.id })).customerBillingProfiles;
    expect(all).toHaveLength(2);
    expect(await h.prisma.auditEvent.count({ where: { entityType: 'Customer', entityId: w.customer.id, action: { startsWith: 'customer.billing_name' } } })).toBe(3);
  });

  it('a revision keeps the bill-to; the quote refuses a change once ordered; the share link carries it', async () => {
    const w = await h.world(admin, { stock: 10 });
    const p = await profile(w);
    const quote = await quoteWithBillTo(w, billToOf(p));
    const revision = (await admin.gql(`mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id billTo } }`, {
      input: { customerId: w.customer.id, ownerId: w.ownerId, title: 'rev', lines: JSON.stringify([w.line({ qty: 3 })]), supersedesQuoteId: quote.id, leadId: quote.leadId },
    })).createQuote;
    expect(revision.billTo).toMatchObject({ profileId: p.id, name: MUMBAI_CO.name });

    // Back to the customer's own name while the quote can still be edited.
    const cleared = await admin.gql(`mutation($id: ID!, $input: UpdateQuoteInput!) { updateQuote(id: $id, input: $input) { id billTo } }`, { id: revision.id, input: { billTo: null } });
    expect(cleared.updateQuote.billTo).toBeNull();
    const again = await admin.gql(`mutation($id: ID!, $input: UpdateQuoteInput!) { updateQuote(id: $id, input: $input) { id billTo } }`, { id: revision.id, input: { billTo: billToOf(p) } });
    expect(again.updateQuote.billTo).toMatchObject({ name: MUMBAI_CO.name });
    expect(await h.prisma.auditEvent.count({ where: { entityType: 'Quote', entityId: revision.id, action: 'quote.bill_to_changed' } })).toBe(2);

    // The public share link prints the same name and the Settings cover photo as the staff PDF.
    const share = (await admin.gql(`mutation($id: ID!) { createQuoteShare(quoteId: $id) }`, { id: revision.id })).createQuoteShare;
    const token: string = share.token || share.shareToken || (String(share.url || '').split('/').pop() as string);
    const doc = (await h.publicGql(`query($t: String!) { publicQuoteShareDocument(token: $t) }`, { t: token })).data.publicQuoteShareDocument;
    expect(doc.quote.billTo).toMatchObject({ name: MUMBAI_CO.name, gstin: MUMBAI_CO.gstin });
    expect(typeof doc.settings.selectionCoverImage).toBe('string');
    expect(doc.settings.selectionCoverImage.length).toBeGreaterThan(0);

    // An order exists: the bill-to now belongs to the order.
    await w.convertQuote(revision.id);
    const refused = await admin.gqlRaw(`mutation($id: ID!, $input: UpdateQuoteInput!) { updateQuote(id: $id, input: $input) { id } }`, { id: revision.id, input: { billTo: null } });
    expect(refused.errors?.[0]?.message).toMatch(/Change the bill-to on the order/);
  });

  it('searching a billing name finds the customer, their quotes and orders', async () => {
    const w = await h.world(admin, { stock: 10 });
    const unique = `Zebracrest Tiles ${stamp()}`;
    const p = await profile(w, { ...MUMBAI_CO, name: unique });
    const quote = await quoteWithBillTo(w, billToOf(p));
    const order = await w.convertQuote(quote.id);
    const groups = (await admin.gql(`query($q: String!) { searchEverything(query: $q) }`, { q: unique })).searchEverything;
    const items = (key: string) => (groups.find((g: any) => g.key === key)?.items || []);
    expect(items('customers').map((i: any) => i.id)).toContain(w.customer.id);
    expect(items('quotes').map((i: any) => i.id)).toContain(quote.id);
    const orderHit = items('orders').find((i: any) => i.id === order.id);
    expect(orderHit?.href).toBe(`/dashboard/orders/${order.id}`);
    expect(orderHit?.subtitle).toContain(`${unique} · ${w.customer.name}`);
  });

  it('invoices that existed before the migration keep their back-filled copy', async () => {
    const w = await h.world(admin, { stock: 10 });
    const order = await w.directOrder({ qty: 1, paymentMode: 'credit' });
    const invoice = await shipAndInvoice(w, order.id);
    // As an invoice posted before this release: no copy yet. Then the migration's back-fill runs.
    await h.prisma.$executeRawUnsafe(`UPDATE "SalesInvoice" SET "billTo" = NULL WHERE id = $1`, invoice.id);
    const sql = fs.readFileSync(path.resolve(__dirname, '../../prisma/migrations/20261129100000_fulfilment_billto_oneoff/migration.sql'), 'utf8');
    const backfill = sql.slice(sql.indexOf('UPDATE "SalesInvoice" i'));
    await h.prisma.$executeRawUnsafe(backfill);
    const row = await h.prisma.salesInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(row.billTo).toMatchObject({ source: 'customer_at_migration', name: w.customer.name });
    await h.prisma.customer.update({ where: { id: w.customer.id }, data: { name: `After migration ${stamp()}` } });
    const view = await invoiceView(invoice.id);
    expect(view.party.billTo.name).toBe(w.customer.name);
  });
});
