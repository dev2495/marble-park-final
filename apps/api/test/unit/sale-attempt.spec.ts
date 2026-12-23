import { trySale, type Attempt } from '../../../web/src/app/dashboard/counter/sale-attempt';

/** A server that keeps one sale per key and refuses the key with other contents, over a line that can drop. */
function shop() {
  const saved = new Map<string, { id: number; contents: string }>();
  const line = { dropReply: false, down: false };
  const server = (contents: string) => ({
    find: async (key: string) => { if (line.down) throw { networkError: new Error('offline') }; return saved.get(key) || null; },
    make: async (key: string) => {
      if (line.down) throw { networkError: new Error('offline') };
      const old = saved.get(key);
      if (old && old.contents !== contents) throw { graphQLErrors: [{ message: 'already saved', extensions: { code: 'COUNTER_SALE_SAVED' } }] };
      if (contents === 'bad') throw { graphQLErrors: [{ message: 'nothing is free', extensions: { code: 'BAD_REQUEST' } }] };
      const sale = old || { id: saved.size + 1, contents };
      saved.set(key, sale);
      if (line.dropReply) throw { networkError: new Error('dropped') };
      return sale;
    },
  });
  return { saved, line, server };
}

describe('a counter sale over a bad connection', () => {
  const attempt = (): Attempt => ({ key: 'k1', unsure: false });

  it('reply lost after saving: the saved sale is found and shown', async () => {
    const s = shop(); s.line.dropReply = true;
    expect(await trySale(attempt(), s.server('2 taps'))).toMatchObject({ kind: 'earlier', sale: { contents: '2 taps' } });
    expect(s.saved.size).toBe(1);
  });

  it('line down right after saving, then something is changed and pressed again: still one sale, and it is the first', async () => {
    const s = shop(); const a = attempt();
    await s.server('2 taps').make(a.key); // saved, but the seller never hears of it
    s.line.down = true;
    expect(await trySale(a, s.server('2 taps'))).toEqual({ kind: 'lost' });
    expect(await trySale(a, s.server('3 taps'))).toEqual({ kind: 'lost' });
    s.line.down = false;
    expect(await trySale(a, s.server('3 taps'))).toMatchObject({ kind: 'earlier', sale: { contents: '2 taps' } });
    expect(s.saved.size).toBe(1);
  });

  it('nothing was saved: pressing again sells once', async () => {
    const s = shop(); const a = attempt(); s.line.down = true;
    expect(await trySale(a, s.server('2 taps'))).toEqual({ kind: 'lost' });
    s.line.down = false;
    expect(await trySale(a, s.server('3 taps'))).toMatchObject({ kind: 'sold', sale: { contents: '3 taps' } });
    expect(s.saved.size).toBe(1);
  });

  it('the first press reaches the server only after it was asked about: the key still allows one sale', async () => {
    const s = shop(); const a = { ...attempt(), unsure: true };
    const slow = s.server('3 taps'); const make = slow.make;
    slow.make = async (key) => { await s.server('2 taps').make(key); return make(key); };
    expect(await trySale(a, slow)).toMatchObject({ kind: 'earlier', sale: { contents: '2 taps' } });
    expect(s.saved.size).toBe(1);
  });

  it('an error inside the server is checked before it is believed', async () => {
    const s = shop(); const a = attempt(); const broken = s.server('2 taps');
    broken.make = async () => { throw { graphQLErrors: [{ message: 'could not finish', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] }; };
    expect(await trySale(a, broken)).toMatchObject({ kind: 'refused' });
    s.line.down = true; broken.find = s.server('').find;
    expect(await trySale(a, broken)).toEqual({ kind: 'lost' });
    expect(a.unsure).toBe(true);
  });

  it('a clear refusal is shown as it is, and the corrected sale goes through', async () => {
    const s = shop(); const a = attempt();
    expect(await trySale(a, s.server('bad'))).toMatchObject({ kind: 'refused' });
    expect(a.unsure).toBe(false);
    expect(await trySale(a, s.server('2 taps'))).toMatchObject({ kind: 'sold' });
  });
});
