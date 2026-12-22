import { rejectLongQuery } from '../../src/modules/common/query-size';

/** A very long query text is refused before it is read; uploads in the variables are not. */
const send = (req: any) => {
  let status = 0; let passed = false;
  const res = { status(code: number) { status = code; return this; }, json() { return this; } };
  rejectLongQuery(req, res, () => { passed = true; });
  return { status, passed };
};
describe('query text size', () => {
  it('refuses long text in a body, a batch or the address', () => {
    const query = `{${'\n'.repeat(30000)}a}`;
    for (const req of [{ body: { query } }, { body: [{ query: '{a}' }, { query }] }, { query: { query } }]) expect(send(req)).toEqual({ status: 413, passed: false });
  });
  it('lets ordinary requests and large uploads through', () => {
    for (const req of [{ body: { query: '{a}', variables: { contentBase64: 'x'.repeat(5_000_000) } } }, { body: undefined }, { query: {} }]) expect(send(req).passed).toBe(true);
  });
});
