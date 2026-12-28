import { Harness, Session, stamp } from '../harness';
import { readOptionalReason, readReason, saveReasonUse } from '../../src/modules/reasons/reasons';
import { REASON_USES } from '../../src/modules/reasons/reason-uses';

const MASTER = `query { reasonMaster }`;
const CHOICES = `query($use: String!) { reasonChoices(use: $use) }`;
const SAVE = `mutation($input: SaveReasonCodeInput!) { saveReasonCode(input: $input) }`;
let h: Harness; let admin: Session;
beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
afterAll(async () => { await h.close(); });

const list = async (use: string) => (await admin.gql(CHOICES, { use })).reasonChoices as any[];

describe('the Reasons master', () => {
  it('starts with a list for every place that asks for a reason', async () => {
    const { reasonMaster } = await admin.gql(MASTER);
    expect(reasonMaster.uses.map((row: any) => row.key).sort()).toEqual(REASON_USES.map((row) => row.key).sort());
    for (const info of REASON_USES) {
      const labels = (await h.prisma.reasonCode.findMany({ where: { use: info.key, createdBy: 'system' } })).map((row) => row.label);
      expect([info.key, labels.sort()]).toEqual([info.key, info.start.map((label) => label.replace(/^\*/, '')).sort()]);
    }
  });

  it('everyone signed in can read a list; only people who edit masters can change one', async () => {
    const sales = await h.as('sales');
    expect((await sales.gql(CHOICES, { use: 'customer_return' })).reasonChoices.length).toBeGreaterThan(2);
    expect((await sales.gqlRaw(SAVE, { input: { use: 'customer_return', label: `Try ${stamp()}` } })).errors?.[0].message).toMatch(/restricted/i);
    expect((await sales.gqlRaw(MASTER)).errors?.[0].message).toMatch(/restricted/i);
  });

  it('adds, renames, switches off and never offers a reason that is off', async () => {
    const label = `Reason ${stamp()}`;
    const { saveReasonCode: made } = await admin.gql(SAVE, { input: { use: 'transfer_cancel', label } });
    expect(made.code).toMatch(/^TC\d{2,}$/);
    expect((await list('transfer_cancel')).at(-1).label).toBe(label);
    const { saveReasonCode: off } = await admin.gql(SAVE, { input: { id: made.id, label: `${label} b`, status: 'inactive', expectedUpdatedAt: made.updatedAt } });
    expect(off.code).toBe(made.code);
    expect((await list('transfer_cancel')).some((row) => row.id === made.id)).toBe(false);
    const stale = await admin.gqlRaw(SAVE, { input: { id: made.id, label, expectedUpdatedAt: made.updatedAt } });
    expect(stale.errors?.[0].message).toMatch(/someone else/i);
  });

  it('refuses a repeated reason, a colon and "Other"', async () => {
    const refused = async (label: string) => (await admin.gqlRaw(SAVE, { input: { use: 'order_cancel', label } })).errors?.[0].message;
    expect(await refused('entered BY mistake')).toMatch(/already in this list/i);
    expect(await refused('Late: supplier')).toMatch(/colon/i);
    expect(await refused('Other')).toMatch(/always offered/i);
  });
});

describe('reading a reason sent by a screen', () => {
  it('finds the reason in its own list, with or without a note, whatever the case', async () => {
    const plain = await readReason(h.prisma, 'customer_return', ' broken on  arrival ');
    expect([plain.label, plain.note, plain.text]).toEqual(['Broken on arrival', '', 'Broken on arrival']);
    const noted = await readReason(h.prisma, 'customer_return', 'Broken on arrival: two corners');
    expect([noted.reasonCodeId, noted.text]).toEqual([plain.reasonCodeId, 'Broken on arrival: two corners']);
    // The same words belong to another list there.
    expect((await readReason(h.prisma, 'order_cancel', 'Broken on arrival')).reasonCodeId).toBeNull();
  });

  it('keeps typed words, and refuses an empty or too short one', async () => {
    expect((await readReason(h.prisma, 'order_cancel', 'Site plan changed: new floor')).text).toBe('Site plan changed: new floor');
    expect((await readReason(h.prisma, 'order_cancel', 'Other: roof leaking')).text).toBe('roof leaking');
    await expect(readReason(h.prisma, 'order_cancel', '  ')).rejects.toThrow(/choose a reason/i);
    await expect(readReason(h.prisma, 'order_cancel', 'Other:')).rejects.toThrow(/write the reason/i);
    await expect(readReason(h.prisma, 'stock_adjust', 'abc', { min: 5 })).rejects.toThrow(/at least 5/i);
    expect(await readOptionalReason(h.prisma, 'credit_hold', '')).toBeNull();
  });

  it('asks for the note when the master says so', async () => {
    await expect(readReason(h.prisma, 'price_refused', 'Send it again with changes')).rejects.toThrow(/short note/i);
    expect((await readReason(h.prisma, 'price_refused', 'Send it again with changes: 5% less')).note).toBe('5% less');
  });

  it('counts each use and keeps the wording after a rename', async () => {
    const label = `Count ${stamp()}`; const entityId = stamp();
    const { saveReasonCode: made } = await admin.gql(SAVE, { input: { use: 'sample_move', label } });
    const reason = await readReason(h.prisma, 'sample_move', label);
    await h.prisma.$transaction((tx) => saveReasonUse(tx, reason, { entityType: 'Test', entityId, actorUserId: admin.userId, quantity: 3, unit: 'pc' }));
    await admin.gql(SAVE, { input: { id: made.id, label: `${label} new` } });
    const row = await h.prisma.reasonUse.findFirstOrThrow({ where: { entityId } });
    expect([row.label, Number(row.quantity)]).toEqual([label, 3]);
    const { reasonMaster } = await admin.gql(MASTER);
    const shown = reasonMaster.uses.find((use: any) => use.key === 'sample_move').reasons.find((item: any) => item.id === made.id);
    expect([shown.label, shown.used]).toEqual([`${label} new`, 1]);
  });
});
