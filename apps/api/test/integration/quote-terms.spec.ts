/** Terms on a quote: the shop's, a saved set or its own, and what was agreed stays when Settings change. */
import { Harness, Session, World } from '../harness';

let h: Harness; let owner: Session; let sales: Session; let w: World; let before: any;
beforeAll(async () => { h = await Harness.boot(); owner = await h.as('owner'); sales = await h.as('sales'); w = await h.world(owner, { stock: 5 }); before = await h.prisma.appSetting.findFirstOrThrow({ orderBy: { updatedAt: 'desc' } }); });
afterAll(async () => { await h.prisma.appSetting.update({ where: { id: before.id }, data: { defaultTerms: before.defaultTerms, quoteTermSets: (before as any).quoteTermSets } as any }); await h.close(); });

const save = (who: Session, input: any) => who.gqlRaw(`mutation($input: UpdateSettingsInput!) { updateAppSettings(input: $input) { data } }`, { input });
const meta = async (id: string): Promise<any> => { const m: any = (await h.prisma.quote.findUniqueOrThrow({ where: { id } })).quoteMeta; return typeof m === 'string' ? JSON.parse(m) : m; };

it('the owner keeps saved terms; everyone who quotes can read them; a wrong list is refused', async () => {
  expect((await save(owner, { quoteTermSets: [{ id: 's', name: 'Granite and stone', text: 'Natural stone varies.' }] })).errors).toBeUndefined();
  const read = (await sales.gql(`{ documentSettings { data } }`)).documentSettings.data;
  expect(read.quoteTermSets).toEqual([{ id: 's', name: 'Granite and stone', text: 'Natural stone varies.' }]);
  expect((await save(owner, { quoteTermSets: [{ name: '', text: 'x' }] })).errors?.[0]?.message).toMatch(/Give each saved terms a name/);
  expect((await save(sales, { quoteTermSets: [] })).errors).toBeDefined();
  // Saving something else leaves them as they are.
  expect((await save(owner, { companyName: before.companyName })).errors).toBeUndefined();
  expect((await sales.gql(`{ documentSettings { data } }`)).documentSettings.data.quoteTermSets).toHaveLength(1);
});

it('a confirmed quote keeps the terms the customer agreed to; a draft follows the shop', async () => {
  await save(owner, { defaultTerms: '1. Old shop terms.' });
  const confirmed = await w.createQuote([w.line({ qty: 1 })]);
  const draft = (await owner.gql(`mutation($input: CreateQuoteInput!) { createQuote(input: $input) { id } }`, { input: { customerId: w.customer.id, ownerId: w.ownerId, title: 'Draft', saveAsDraft: true, lines: JSON.stringify([w.line({ qty: 1 })]) } })).createQuote;
  expect(await meta(confirmed.id)).toMatchObject({ confirmedTerms: '1. Old shop terms.', terms: '' });
  expect((await meta(draft.id)).confirmedTerms).toBeUndefined();
  await save(owner, { defaultTerms: '1. New shop terms.' });
  expect((await meta(confirmed.id)).confirmedTerms).toBe('1. Old shop terms.');
  // The screen saving other print details cannot change what was agreed, and may set terms of its own.
  await owner.gql(`mutation($id: ID!, $input: UpdateQuotePresentationInput!) { updateQuotePresentation(id: $id, input: $input) { id } }`, { id: confirmed.id, input: { quoteMeta: JSON.stringify({ ...(await meta(confirmed.id)), confirmedTerms: 'Forged', terms: 'Own terms for this job.' }) } });
  expect(await meta(confirmed.id)).toMatchObject({ confirmedTerms: '1. Old shop terms.', terms: 'Own terms for this job.' });
});

it('a revision of an ordered quote keeps what was agreed', async () => {
  await save(owner, { defaultTerms: '1. Agreed terms.' });
  const first = await w.createQuote([w.line({ qty: 1 })]);
  await save(owner, { defaultTerms: '1. Later terms.' });
  const second = await w.createQuote([w.line({ qty: 2 })], { supersedes: first.id, leadId: first.leadId });
  expect((await meta(second.id)).confirmedTerms).toBe('1. Agreed terms.');
  expect((await meta((await w.createQuote([w.line({ qty: 1 })])).id)).confirmedTerms).toBe('1. Later terms.');
});
