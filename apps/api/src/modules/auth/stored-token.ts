import { createHash } from 'crypto';

/** The database keeps only this fingerprint of a sign-in or reset key, so a leaked copy of it opens no account. */
export function storedToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
