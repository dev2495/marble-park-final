/**
 * What a failed request means. Apollo throws one of a few error classes; these read them in one place.
 * No imports here, so the plain tests can use it too.
 */
type ServerSaid = { message?: string; path?: Array<string | number>; extensions?: Record<string, any> };

/** Errors the API sent in its own words. Empty when there was no proper answer (offline, timeout, bad gateway). */
export function graphQLErrorsOf(error: any): ServerSaid[] {
  if (error?.name === 'CombinedGraphQLErrors' && Array.isArray(error.errors)) return error.errors;
  return Array.isArray(error?.graphQLErrors) ? error.graphQLErrors : [];
}

/** The same, and also the errors inside a reply with a failure status (for example 400 with a JSON body). */
export function serverErrorsOf(error: any): ServerSaid[] {
  const said = graphQLErrorsOf(error);
  if (said.length || typeof error?.bodyText !== 'string') return said;
  try {
    const body = JSON.parse(error.bodyText);
    return Array.isArray(body?.errors) ? body.errors : [];
  } catch { return []; }
}

/** The message to show for a failure: what the API said, else the error's own message, else `fallback`. */
export function serverMessage(error: any, fallback: string): string {
  return serverErrorsOf(error)[0]?.message || error?.message || fallback;
}
