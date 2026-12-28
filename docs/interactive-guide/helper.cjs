// Sets the scene for a guide through the ERP's own addresses, never by writing to the database: customers, orders, receipts, loads.
const API = process.env.GUIDE_API || 'http://localhost:4000/graphql';
const tokens = {};
let count = 0;
const key = () => `guide-${process.pid}-${Date.now()}-${(count += 1)}`;
const day = (shift = 0) => new Date(Date.now() + 330 * 60000 + shift * 86400000).toISOString().slice(0, 10);

async function ask(token, query, variables) {
  const answer = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ query, variables }) }).then((r) => r.json());
  if (answer.errors) throw new Error(`${query.slice(0, 80)}: ${answer.errors.map((e) => e.message).join('; ')}`);
  return answer.data;
}
/** gql('office', query, variables): the first field of the answer, asked as that person. */
async function gql(who, query, variables = {}) {
  tokens[who] ||= (await ask('', 'mutation($input: LoginInput!) { login(input: $input) { token } }', { input: { email: `${who}@marblepark.com`, password: 'password123' } })).login.token;
  return Object.values(await ask(tokens[who], query, variables))[0];
}
const run = (who, name, input, picks = '') => gql(who, `mutation($input: ${name[0].toUpperCase()}${name.slice(1)}Input!) { ${name}(input: $input) ${picks} }`, { input });

const ITEMS = { statuario: 'STAT-GOLD-600X1200-POLISHED', travertine: 'TRAV-BEIGE-600X1200-MATT', calacatta: 'CALA-WHITE-600X1200-POLISHED', granite: 'BLACK-GALAXY-GRANITE', adhesive: 'CHEM-ADH-20', mixer: 'MIX-101', basin: 'BSN-550' };
let products;
async function item(name) {
  products ||= (await Promise.all(['Marble Park Select', 'granite'].map((query) => gql('owner', 'query($query: String!) { globalSearch(query: $query) { products } }', { query })))).flatMap((r) => r.products);
  const found = products.find((p) => p.sku === ITEMS[name]);
  if (!found) throw new Error(`No sample item ${name}`);
  return found;
}
async function customer(name, mobile, city = 'Vapi') {
  const known = (await gql('owner', 'query($search: String) { customers(search: $search) { id name } }', { search: name })).find((c) => c.name === name);
  return known || gql('owner', 'mutation($input: CreateCustomerInput!) { createCustomer(input: $input) { id name } }', { input: { name, phone: mobile, city, address: `Plot 12, ${city}`, state: 'Gujarat' } });
}
/** want: { statuario: 10 } in boxes, pieces, bags or sq ft. */
const lines = (want) => Promise.all(Object.entries(want).map(async ([name, qty]) => {
  const p = await item(name); const box = Number(p.coveragePerPack || 0); const area = name === 'granite' || box > 0;
  return {
    productId: p.id, sku: p.sku, name: p.name, category: p.category, brand: p.brand, finish: p.finish, unit: area && !box ? 'SQFT' : p.unit, qty, area: { mixer: 'Bathroom', basin: 'Bathroom', granite: 'Kitchen' }[name] || 'Hall',
    pricingVersion: 'unified_retail_v1', mrp: p.defaultMrpInclusive, listPrice: p.defaultMrpInclusive, nrpMode: 'FIXED_NRP', nrpInput: p.defaultNrpInclusive, specialMode: 'NONE',
    mrpRateBasis: area ? 'AREA' : 'PIECE', pricingUom: p.priceUom, ...(box ? { coveragePerPack: box, piecesPerPack: p.piecesPerPack, requestedArea: +(qty * box - 0.5).toFixed(2) } : {}), taxRate: 18,
  };
}));
const user = async (login) => (await gql(login, 'query { me { id } }')).id;
async function quote(client, want, more = {}) {
  return gql('sales', 'mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id quoteNumber status } }', { input: { customerId: client.id, ownerId: await user('sales'), title: client.name, lines: JSON.stringify(await lines(want)), ...more } });
}
async function order(client, want, more = {}) {
  return run('owner', 'createDirectSalesOrder', { customerId: client.id, ownerId: await user('sales'), paymentMode: 'cash', paymentTerms: 'Cash on order', idempotencyKey: key(), lines: JSON.stringify(await lines(want)), ...more });
}
const orderLines = async (id) => { const d = await gql('owner', 'query($id: ID!) { salesOrderDetail(id: $id) }', { id }); return d.lines || d.order.lines; };
/** One slip for each order, on one vehicle. */
async function load(orders, more = {}) {
  return run('dispatch', 'makeDispatchLoad', { idempotencyKey: key(), transportMode: 'own_vehicle', vehicleNumber: 'GJ 15 XX 0101', driverName: 'Salim', leavesNow: true, orders, ...more });
}
/** A display piece on the showroom wall with its printed QR label. Gives the code under the QR. */
async function display(name, code, zone) {
  const p = await item(name);
  const place = (await gql('owner', '{ stockLocations }')).find((row) => row.code === 'SHOW');
  const piece = await gql('inventory', 'mutation($input: DisplaySampleInput!) { createDisplaySample(input: $input) }', { input: { productId: p.id, internalCode: code, locationId: place.id, displayZone: zone, condition: 'good' } });
  const job = await gql('inventory', 'mutation($input: InternalLabelJobInput!) { createInternalLabelJob(input: $input) }', { input: { sourceType: 'display_sample', displaySampleId: piece.id, productId: p.id, quantity: 1 } });
  const sheet = await gql('inventory', 'mutation($input: InternalLabelPrintRunInput!) { prepareInternalLabelPrintRun(input: $input) }', { input: { labelJobId: job.id, templateCode: 'thermal_4x2', labelSize: '4x2_in' } });
  await gql('inventory', 'mutation($id: ID!) { confirmInternalLabelPrintRun(id: $id) }', { id: sheet.id });
  return (await gql('inventory', 'query($id: ID!) { internalLabelPrintData(id: $id) }', { id: job.id })).labels[0].labelCode;
}
module.exports = { display, gql, run, item, customer, lines, quote, order, orderLines, load, user, key, day };
