import { ApolloClient, ApolloLink, HttpLink, InMemoryCache, ServerError } from '@apollo/client';
import { ErrorLink } from '@apollo/client/link/error';
import { RetryLink } from '@apollo/client/link/retry';
import { describeApolloError, emitApolloDiagnostic } from './apollo-errors';
import { graphQLErrorsOf } from './server-errors';

// Apollo 4 wants the default error handling (set at the bottom) named in the types too.
declare module '@apollo/client' {
  export namespace ApolloClient {
    export namespace DeclareDefaultOptions {
      interface WatchQuery { errorPolicy: 'all' }
      interface Query { errorPolicy: 'none' }
      interface Mutate { errorPolicy: 'none' }
    }
  }
}

const httpLink = new HttpLink({
  uri: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/graphql',
  credentials: 'include',
});

// Surface GraphQL/network errors centrally and bounce the user to /login on 401-style
// "Unauthorized" / "session expired" responses rather than rendering a broken page.
const errorLink = new ErrorLink(({ error, operation }) => {
  const operationName = operation?.operationName || 'GraphQLOperation';
  const graphQLErrors = graphQLErrorsOf(error);
  if (graphQLErrors.length) {
    for (const err of graphQLErrors) {
      const code = (err.extensions?.code || '').toString().toUpperCase();
      const message = err.message || 'GraphQL error';
      // eslint-disable-next-line no-console
      console.error(`[GraphQL error] ${operationName}: ${message} (code=${code})`);
      const isAuthError =
        code === 'UNAUTHENTICATED' ||
        /session expired|invalid session|not authenticated|authentication required|login required|account is disabled or missing/i.test(message);
      if (isAuthError && typeof window !== 'undefined') {
        if (!window.location.pathname.startsWith('/login')) {
          localStorage.removeItem('user');
          localStorage.removeItem('role_override');
          localStorage.setItem('mp_session_event', JSON.stringify({ type: 'logout', at: Date.now() }));
          const redirect = encodeURIComponent(`${window.location.pathname}${window.location.search}`);
          window.location.assign(`/login?reason=session&redirect=${redirect}`);
        }
      }
    }
  } else {
    // eslint-disable-next-line no-console
    console.error(`[Network error] ${operation?.operationName || ''}:`, error.message);
  }
  emitApolloDiagnostic(describeApolloError(error, operationName, true));
});

// Retry transient network failures (not GraphQL errors) with bounded backoff.
const retryLink = new RetryLink({
  delay: { initial: 300, max: 3000, jitter: true },
  attempts: {
    max: 3,
    retryIf: (error, _operation) => {
      if (!error) return false;
      // Retry true network failures, not GraphQL/validation errors.
      const message = String(error?.message || '').toLowerCase();
      if (message.includes('failed to fetch')) return true;
      if (message.includes('networkerror')) return true;
      if (ServerError.is(error) && [502, 503, 504].includes(error.statusCode)) return true;
      return false;
    },
  },
});

export const apolloClient = new ApolloClient({
  link: ApolloLink.from([errorLink, retryLink, httpLink]),
  cache: new InMemoryCache(),
  defaultOptions: {
    watchQuery: {
      fetchPolicy: 'cache-first',
      nextFetchPolicy: 'cache-first',
      errorPolicy: 'all',
      notifyOnNetworkStatusChange: false,
    },
    query: {
      fetchPolicy: 'cache-first',
      // Asking directly (client.query) must throw when there is no proper answer. With 'all', Apollo 4 hands
      // back "no data" even when the server could not be reached: a counter sale whose reply was lost would
      // look as if it was never saved, and a paged CSV would come out short without a word.
      errorPolicy: 'none',
    },
    mutate: {
      // A mutation must reject when the API rejects it. This guarantees every
      // save/import action reaches its local catch state and the global error
      // diagnostic instead of resolving with partial or missing data.
      errorPolicy: 'none',
    },
  },
});
