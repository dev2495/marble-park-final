import { graphQLErrorsOf } from './server-errors';

type SessionErrorCandidate = { message?: string; statusCode?: number };

const AUTHENTICATION_MESSAGE = /session expired|invalid session|not authenticated|authentication required|login required|account is disabled or missing/i;

export function isSessionAuthenticationError(error: unknown) {
  const candidate = error as SessionErrorCandidate | null;
  if (!candidate) return false;
  if (candidate.statusCode === 401) return true;
  return graphQLErrorsOf(candidate).some((entry) => {
    const code = String(entry.extensions?.code || '').toUpperCase();
    return code === 'UNAUTHENTICATED' || AUTHENTICATION_MESSAGE.test(entry.message || '');
  }) || AUTHENTICATION_MESSAGE.test(candidate.message || '');
}
