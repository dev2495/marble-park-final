/** The only user fields that may leave the server with another record (a lead's owner, a quote's salesperson). */
export const PUBLIC_USER_SELECT = { id: true, name: true, email: true, role: true, phone: true, active: true } as const;

/** Sign-in secrets. They never belong in any reply, whoever is asking. */
const SECRET_KEYS = ['passwordHash'];

/**
 * Last check before a reply leaves the API: removes sign-in secrets anywhere inside it and
 * returns how many it found. Most replies are free-form JSON, so a query that loads a whole
 * user record would otherwise send it as it is (this happened with lead owners, Dec 2026).
 */
export function stripSecrets(value: unknown, seen: WeakSet<object> = new WeakSet()): number {
  if (!value || typeof value !== 'object' || value instanceof Date || Buffer.isBuffer(value)) return 0;
  if (seen.has(value)) return 0;
  seen.add(value);
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + stripSecrets(item, seen), 0);
  let removed = 0;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (SECRET_KEYS.includes(key)) { delete record[key]; removed += 1; } else removed += stripSecrets(record[key], seen);
  }
  return removed;
}
