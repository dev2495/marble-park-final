import { databaseErrorReply } from '../../src/modules/common/database-error';

describe('database errors shown to staff', () => {
  it('a duplicate key says it was already saved or already exists', () => {
    expect(databaseErrorReply('P2002')).toEqual({ code: 'CONFLICT', message: 'This was already saved, or it already exists. Refresh the page and check before trying again.' });
  });
  it('anything else is the plain "could not finish" message', () => {
    expect(databaseErrorReply('P2025').code).toBe('INTERNAL_SERVER_ERROR');
    expect(databaseErrorReply(undefined).message).toMatch(/could not finish/);
  });
});
