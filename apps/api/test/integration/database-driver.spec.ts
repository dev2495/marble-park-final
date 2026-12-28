import { Harness } from '../harness';
import { withSerializableRetry } from '../../src/modules/common/serializable-retry';

/**
 * Stock and money columns are Floats. What is saved and read must stay the tidy figure (0.3, not
 * 0.30000000000000004), or "paid in full" and "nothing left to deliver" fail by a hair.
 */
/** Prisma 7 talks to Postgres through another driver; see create-prisma-client.ts. */
describe('the database driver behaves as the app was written for', () => {
  let h: Harness;
  beforeAll(async () => { h = await Harness.boot(); });
  afterAll(async () => { await h.close(); });

  it('a figure with a long tail is saved, read and added up without it, inside a transaction and outside', async () => {
    const lead = await h.prisma.lead.findFirstOrThrow({ select: { id: true, expectedValue: true } });
    const where = { id: lead.id };
    const stored = async (db: any) => (await db.$queryRaw`SELECT "expectedValue"::text AS text FROM "Lead" WHERE id = ${lead.id}`)[0].text;
    const check = async (db: any) => {
      await db.lead.update({ where, data: { expectedValue: 0.1 + 0.2 } });
      expect(await stored(db)).toBe('0.3');
      // Added up by the database itself, which does keep the tail; reading it must not show it.
      await db.lead.update({ where, data: { expectedValue: 0.1 } });
      await db.lead.update({ where, data: { expectedValue: { increment: 0.2 } } });
      expect((await db.lead.findUnique({ where })).expectedValue).toBe(0.3);
      expect((await db.lead.aggregate({ where, _sum: { expectedValue: true } }))._sum.expectedValue).toBe(0.3);
      await db.lead.update({ where, data: { expectedValue: 1234567.89 } });
      expect(await stored(db)).toBe('1234567.89');
    };
    try {
      await check(h.prisma);
      await h.prisma.$transaction((tx) => check(tx));
    } finally {
      await h.prisma.lead.update({ where, data: { expectedValue: lead.expectedValue } });
    }
  });

  it('two saves that collide only when they finish: the database says so with the known code, and the retry saves both', async () => {
    const [a, b] = await h.prisma.lead.findMany({ take: 2, select: { id: true, expectedValue: true } });
    const collide = async (save: (mine: string, work: (tx: any) => Promise<void>) => Promise<unknown>) => {
      let started = 0; let open!: () => void; const bothRead = new Promise<void>((resolve) => { open = resolve; });
      const one = (mine: string) => save(mine, async (tx) => {
        await tx.lead.aggregate({ where: { id: { in: [a.id, b.id] } }, _sum: { expectedValue: true } });
        started += 1; if (started >= 2) open();
        await bothRead;
        await tx.lead.update({ where: { id: mine }, data: { expectedValue: { increment: 0 } } });
      });
      return Promise.allSettled([one(a.id), one(b.id)]);
    };
    const options = { isolationLevel: 'Serializable' as const, timeout: 30000, maxWait: 15000 };
    const plain = await collide((_mine, work) => h.prisma.$transaction(work, options));
    const refused = plain.filter((result) => result.status === 'rejected') as PromiseRejectedResult[];
    expect(refused).toHaveLength(1);
    expect(refused[0].reason.code).toBe('P2034');
    const retried = await collide((_mine, work) => withSerializableRetry(() => h.prisma.$transaction(work, options)));
    expect(retried.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
  });
});
