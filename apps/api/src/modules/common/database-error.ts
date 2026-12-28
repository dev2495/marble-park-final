// What staff see when the database refuses a save. Raw Prisma text never reaches the screen.

export const CONCURRENT_SAVE_MESSAGE = 'This was already saved, or it already exists. Refresh the page and check before trying again.';
export const DATABASE_ERROR_MESSAGE = 'The system could not finish this. Refresh the page to see what was saved before trying again; if it happens again, send the reference below to support.';

/** P2002 (duplicate key): a double tap, two people at once, or a record that already exists. */
export function databaseErrorReply(dbCode?: string | null): { message: string; code: string } {
  return dbCode === 'P2002'
    ? { message: CONCURRENT_SAVE_MESSAGE, code: 'CONFLICT' }
    : { message: DATABASE_ERROR_MESSAGE, code: 'INTERNAL_SERVER_ERROR' };
}
