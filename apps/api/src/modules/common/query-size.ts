/** Largest GraphQL query text accepted, in characters. The biggest screen sends about 3,000. */
export const graphqlMaxQueryChars = () => Number(process.env.GRAPHQL_MAX_QUERY_CHARS || 20000);

/**
 * Refuses an oversized query text before the GraphQL reader sees it. Blank lines are not counted
 * by the token limit, yet every error message recounts the lines before it, so a long blank text
 * with many mistakes could hold the API for seconds. Only the query text is measured: uploads
 * travel in the variables and keep their own limits.
 */
export function rejectLongQuery(req: any, res: any, next: () => void) {
  const max = graphqlMaxQueryChars();
  const bodies = Array.isArray(req.body) ? req.body : [req.body];
  const tooLong = [...bodies.map((body: any) => body?.query), req.query?.query].some((query) => typeof query === 'string' && query.length > max);
  if (!tooLong) return next();
  res.status(413).json({ errors: [{ message: 'This request is too long.', extensions: { code: 'QUERY_TOO_LONG' } }] });
}
