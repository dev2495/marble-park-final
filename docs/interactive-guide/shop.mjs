// The sample shop: people, tiles, stone and stock that every guide uses. Run by start.sh on a fresh database.
import { createRequire } from 'node:module';
import path from 'node:path';

const { DATABASE_URL = '', GUIDE_API, GUIDE_REPO } = process.env;
if (!/guide/.test(DATABASE_URL.split('?')[0].split('/').pop() || '')) throw new Error('The database name must hold "guide".');
const { createPrismaClient } = createRequire(import.meta.url)(path.join(GUIDE_REPO, 'scripts/lib/prisma-client.cjs'));
const prisma = createPrismaClient();

let token = '';
export async function gql(query, variables = {}) {
  const answer = await fetch(GUIDE_API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ query, variables }),
  }).then((r) => r.json());
  if (answer.errors) throw new Error(`${query.slice(0, 70)}: ${answer.errors[0].message}`);
  return answer.data;
}

// One name per job, the same in every guide.
const PEOPLE = { sales: 'Rajesh', manager: 'Nisha', office: 'Pooja', inventory: 'Vikram', dispatch: 'Imran', owner: 'Aditya' };
for (const [login, name] of Object.entries(PEOPLE)) await prisma.user.updateMany({ where: { email: `${login}@marblepark.com` }, data: { name, phone: '9825000000' } });

token = (await gql('mutation($input: LoginInput!) { login(input: $input) { token } }', { input: { email: 'owner@marblepark.com', password: 'password123' } })).login.token;
await gql('mutation($input: UpdateSettingsInput!) { updateAppSettings(input: $input) { data } }', { input: {
  companyName: 'Marble Park', companyAddress: 'Sample showroom, Vapi', gstNumber: '', supportPhone: '98250 00000', supportEmail: 'showroom@example.com',
  website: 'www.example.com', approvalDiscountThreshold: 40, documentFooter: '', bankDetails: 'Account name: Marble Park (sample)\nBank: Sample Bank\nAccount no.: 0000 0000 0000',
  defaultTerms: 'Prices are valid for 15 days.\nGoods once cut are not taken back.\nFreight and unloading are extra.',
} });

// Phone numbers nobody has.
const people = await prisma.customer.findMany({ orderBy: { createdAt: 'asc' } });
for (const [n, row] of people.entries()) await prisma.customer.update({ where: { id: row.id }, data: { mobile: `982500001${n}`, email: '' } });
await prisma.architect.updateMany({ data: { phone: '9825000020', email: 'studio@example.com' } });

// The seed's old quote has no checked prices; the guides make their own.
for (const model of ['dispatchJob', 'reservation', 'followUpTask', 'quote']) await prisma[model].deleteMany();

const now = () => new Date().toISOString();
const photo = (name) => `/catalogue-images/manual/${name}.jpg`;
const media = (name) => ({ primary: photo(name), gallery: [photo(name)] });
const rate = (mrp, nrp, floor, uom, basis) => ({ defaultMrpInclusive: mrp, defaultNrpInclusive: nrp, floorPriceInclusive: floor, priceRateBasis: basis, priceUom: uom, mrpSource: 'MANUAL', pricingEffectiveFrom: now() });

const AREA = (0.6 * 1.2) * 10.76391041671;
const size = await prisma.tileSize.upsert({
  where: { name: '600 x 1200 mm' }, update: {},
  create: { id: 'guide-size-600-1200', name: '600 x 1200 mm', code: '600X1200', uom: 'BOX', pcsPerBox: 2, widthMm: 600, heightMm: 1200, areaPerPieceSqM: 0.72, areaPerPieceSqFt: AREA, areaPerBoxSqM: 1.44, areaPerBoxSqFt: AREA * 2, status: 'active', updatedAt: new Date() },
});
const need = async (model, name) => prisma[model].upsert({ where: { name }, update: { status: 'active' }, create: { id: `guide-${name.toLowerCase().replace(/\W+/g, '-')}`, name, status: 'active', updatedAt: new Date() } });
await need('productBrand', 'Marble Park Select');
for (const finish of ['Polished', 'Matt']) await need('productFinish', finish);

// The plain seed tiles have no design or box size, so the sample shop does not show them.
await prisma.product.updateMany({ where: { sku: { startsWith: 'TIL-' } }, data: { status: 'inactive' } });

async function tile(code, name, finish, picture, mrp, nrp, floor) {
  const design = (await gql('mutation($input: TileDesignInput!) { saveTileDesign(input: $input) }', { input: { designCode: code, name, brand: 'Marble Park Select', media: media(picture), status: 'active' } })).saveTileDesign;
  return (await gql('mutation($input: TileVariantInput!) { saveTileVariant(input: $input) { id name } }', { input: {
    tileDesignId: design.id, tileSizeId: size.id, finish, piecesPerPack: 2, purchaseUom: 'BOX', salesUom: 'BOX', allowLoose: false, status: 'active', ...rate(mrp, nrp, floor, 'SQFT', 'AREA'),
  } })).saveTileVariant.id;
}
const statuario = await tile('STAT-GOLD', 'Statuario Gold', 'Polished', 'guide-statuario', 140, 118, 105);
const travertine = await tile('TRAV-BEIGE', 'Travertine Beige', 'Matt', 'guide-travertine', 110, 95, 84);
const granite = (await gql('mutation($input: StoneItemInput!) { saveStoneItem(input: $input) }', { input: {
  name: 'Black Galaxy granite', stoneType: 'granite', colour: 'Black', finish: 'Polished', thicknessMm: 18, mrp: 320, rate: 280, lowestRate: 250, imageUrl: photo('guide-black-granite'), status: 'active',
} })).saveStoneItem.id;

await need('productCategory', 'Chemicals');
await need('productFinish', 'Not applicable');
const adhesive = (await gql('mutation($input: CreateProductInput!) { createProduct(input: $input) { id } }', { input: {
  sku: 'CHEM-ADH-20', name: 'Tile adhesive 20 kg', category: 'Chemicals', brand: 'Marble Park Select', finish: 'Not applicable', dimensions: '20 kg bag', unit: 'BAG',
  taxClass: 'GST_18', description: 'Sample adhesive', media: media('guide-adhesive'), ...rate(620, 560, 500, 'BAG', 'UNIT'),
} })).createProduct.id;

// Enough stock for every guide. Tiles are counted in pieces, stone in sq ft.
const place = await prisma.stockLocation.findFirst({ where: { status: 'active' } })
  || await prisma.stockLocation.create({ data: { id: 'guide-main-godown', code: 'MAIN', name: 'Main godown', type: 'warehouse', status: 'active', updatedAt: new Date() } });
const opening = (await gql('mutation($input: OpeningStockInput!) { createOpeningStockSession(input: $input) }', { input: { locationId: place.id, submit: true, notes: 'Sample shop', lines: JSON.stringify([
  { productId: statuario, quantity: 240, unitCost: 700, attributes: { shade: 'A1' } }, { productId: travertine, quantity: 160, unitCost: 560, attributes: { shade: 'B2' } },
  { productId: granite, quantity: 180, unitCost: 170 }, { productId: adhesive, quantity: 60, unitCost: 380 },
]) } })).createOpeningStockSession;
await gql('mutation($id: ID!) { approveOpeningStockSession(id: $id) }', { id: opening.id });
console.log('sample shop ready:', { statuario, travertine, granite, adhesive, place: place.name });
await prisma.$disconnect();
