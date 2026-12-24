import { graphQLErrorsOf } from '../../../lib/server-errors';

/**
 * One sale has one key from the first press until it is done, whatever is changed in between: the server
 * keeps one sale per key and refuses the key with other contents. So a lost reply can never become two sales.
 */
export type Attempt = { key: string; /** The last press got no clear answer: the sale may be saved. */ unsure: boolean };
export type Outcome<Sale> =
  | { kind: 'sold'; sale: Sale }
  /** Saved by an earlier press; what was changed after it is not in it. */
  | { kind: 'earlier'; sale: Sale }
  | { kind: 'refused'; error: unknown }
  /** No answer from the server, not even to the question. */
  | { kind: 'lost' };

const codes = (error: any): string[] => graphQLErrorsOf(error).map((item) => String(item?.extensions?.code || 'NONE'));

/** The server said no in its own words, so nothing was saved by that press. Anything else is not sure. */
export function clearAnswer(error: any): boolean {
  const said = codes(error);
  return said.length > 0 && !said.includes('INTERNAL_SERVER_ERROR');
}

export async function trySale<Sale>(attempt: Attempt, server: { find: (key: string) => Promise<Sale | null>; make: (key: string) => Promise<Sale> }): Promise<Outcome<Sale>> {
  if (attempt.unsure) {
    try {
      const saved = await server.find(attempt.key);
      if (saved) return { kind: 'earlier', sale: saved };
    } catch { return { kind: 'lost' }; }
  }
  try {
    const sale = await server.make(attempt.key);
    attempt.unsure = false;
    return { kind: 'sold', sale };
  } catch (error) {
    const taken = codes(error).includes('COUNTER_SALE_SAVED');
    if (clearAnswer(error) && !taken) { attempt.unsure = false; return { kind: 'refused', error }; }
    attempt.unsure = true;
    try {
      const saved = await server.find(attempt.key);
      if (saved) return { kind: 'earlier', sale: saved };
      // The server answered with an error and has no such sale: that press is over and saved nothing.
      if (codes(error).length) { attempt.unsure = false; return { kind: 'refused', error }; }
      return { kind: 'lost' };
    } catch { return { kind: 'lost' }; }
  }
}
