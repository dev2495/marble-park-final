/** Correcting a customer's name and number from the Customers page. */
import { Harness, Session, stamp, uniquePhone } from '../harness';

const CREATE = `mutation($input: CreateCustomerInput!) { createCustomer(input: $input) { id name phone } }`;
const UPDATE = `mutation($id: ID!, $input: UpdateCustomerInput!) { updateCustomer(id: $id, input: $input) { id name phone } }`;


describe('customer edit', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });
  const create = async (name: string, phone: string, extra = {}) => (await admin.gql(CREATE, { input: { name, phone, ...extra } })).createCustomer;

  it('changes the name and number, and the audit keeps the old ones', async () => {
    const oldPhone = uniquePhone(); const newPhone = uniquePhone();
    const customer = await create(`Edit ${stamp()}`, oldPhone);
    const { updateCustomer } = await admin.gql(UPDATE, { id: customer.id, input: { name: '  Corrected   Name ', phone: `+91 ${newPhone}` } });
    expect(updateCustomer).toMatchObject({ name: 'Corrected Name', phone: newPhone });
    const event = await h.prisma.auditEvent.findFirst({ where: { entityId: customer.id, action: 'customer.update' } });
    expect(event?.metadata).toMatchObject({ name: { from: customer.name, to: 'Corrected Name' }, mobile: { from: oldPhone, to: newPhone } });
  });

  it("refuses another customer's number and blank values", async () => {
    const taken = uniquePhone(); const own = uniquePhone();
    await create(`Edit owner ${stamp()}`, taken);
    const customer = await create(`Edit other ${stamp()}`, own);
    expect((await admin.gqlRaw(UPDATE, { id: customer.id, input: { phone: taken } })).errors?.[0]?.message).toContain('already belongs to another customer');
    expect((await admin.gqlRaw(UPDATE, { id: customer.id, input: { name: '  ' } })).errors?.[0]?.message).toContain('Enter the customer name');
    expect((await admin.gqlRaw(UPDATE, { id: customer.id, input: { phone: '' } })).errors?.[0]?.message).toContain('Enter the mobile number');
    expect(await h.prisma.customer.findUnique({ where: { id: customer.id } })).toMatchObject({ name: customer.name, mobile: own });
  });

  it('a name can be corrected on a customer that shares a mobile', async () => {
    const phone = uniquePhone();
    await create(`Edit husband ${stamp()}`, phone);
    const wife = await create(`Edit wife ${stamp()}`, phone, { forceCreate: true, overrideReason: 'Husband and wife share a mobile' });
    expect((await admin.gql(UPDATE, { id: wife.id, input: { name: 'Corrected wife' } })).updateCustomer.name).toBe('Corrected wife');
  });
});
