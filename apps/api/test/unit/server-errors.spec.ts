import { clearAnswer, trySale } from '../../../web/src/app/dashboard/counter/sale-attempt';
import { graphQLErrorsOf, serverErrorsOf, serverMessage } from '../../../web/src/lib/server-errors';

/** The error classes of Apollo Client 4, by shape. */
const refusal = (code: string, message = 'nothing is free') => Object.assign(new Error(message), { name: 'CombinedGraphQLErrors', errors: [{ message, extensions: { code } }] });
const offline = () => new TypeError('Failed to fetch');
const badGateway = (bodyText: string) => Object.assign(new Error('Response not successful: Received status code 502'), { name: 'ServerError', statusCode: 502, bodyText });

describe('what a failed request means on screen', () => {
  it('reads what the API said, and does not take an offline line for an answer', () => {
    expect(graphQLErrorsOf(refusal('BAD_REQUEST'))).toHaveLength(1);
    expect(clearAnswer(refusal('BAD_REQUEST'))).toBe(true);
    expect(clearAnswer(refusal('INTERNAL_SERVER_ERROR'))).toBe(false);
    expect(clearAnswer(offline())).toBe(false);
    expect(clearAnswer(badGateway('<html>'))).toBe(false);
  });

  it('shows the message inside a failed reply, else the plain one', () => {
    expect(serverMessage(badGateway('{"errors":[{"message":"Too many requests"}]}'), 'x')).toBe('Too many requests');
    expect(serverErrorsOf(badGateway('<html>'))).toEqual([]);
    expect(serverMessage(undefined, 'Could not save. Try again.')).toBe('Could not save. Try again.');
  });

  it('a counter sale whose reply is lost, and that cannot be asked about, stays unsure', async () => {
    const attempt = { key: 'k', unsure: false };
    expect(await trySale(attempt, { make: async () => { throw offline(); }, find: async () => { throw offline(); } })).toEqual({ kind: 'lost' });
    expect(attempt.unsure).toBe(true);
    expect(await trySale(attempt, { make: async () => { throw new Error('must not sell again'); }, find: async () => ({ id: 1 }) })).toMatchObject({ kind: 'earlier' });
  });
});
