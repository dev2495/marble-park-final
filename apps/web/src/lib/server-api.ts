/**
 * Where the web server itself reaches the API. In production the web container is on the inner
 * network only, so it must use the inner address; the public one is for browsers.
 */
export const SERVER_API_URL = process.env.QUOTE_PDF_API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/graphql';

/** True only when the API says this sign-in is still valid. Throws when the API cannot be reached. */
export async function sessionIsLive(sessionToken: string): Promise<boolean> {
  if (!/^[\w.~+/=-]{16,512}$/.test(sessionToken)) return false;
  const response = await fetch(SERVER_API_URL, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
    body: JSON.stringify({ query: 'query PdfSession { sessionStatus { expiresAt } }' }),
  });
  const payload = await response.json();
  return Boolean(payload?.data?.sessionStatus?.expiresAt);
}
