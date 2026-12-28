import { LinkError } from '@apollo/client/errors';
import { graphQLErrorsOf, serverErrorsOf } from './server-errors';

export const APOLLO_ERROR_EVENT = 'marble:apollo-error';

export type ApolloDiagnostic = {
  title: string;
  message: string;
  hint: string;
  code?: string;
  requestId?: string;
  operation?: string;
  path?: string;
  field?: string;
  lineKey?: string;
  remediation?: string;
};

/** The request itself failed (offline, timeout, bad gateway), as opposed to the API refusing it or a fault in the page. */
export function isNetworkFailure(error: any): boolean {
  return Boolean(error) && !graphQLErrorsOf(error).length && LinkError.is(error);
}

/** `fromLink`: called by the shared error link, before Apollo has marked the failure as coming from the network. */
export function describeApolloError(error: any, operation?: string, fromLink = false): ApolloDiagnostic {
  const errors = serverErrorsOf(error);
  if (errors.length) {
    const primary = errors[0];
    const codes = errors.map((item) => String(item.extensions?.code || '').toUpperCase()).filter(Boolean);
    const code = codes[0] || 'GRAPHQL_ERROR';
    const message = errors.map((item) => item.message).filter(Boolean).join(' | ');
    const requestId = errors.find((item: any) => item.extensions?.requestId)?.extensions?.requestId;
    const path = primary.path?.join('.') || undefined;
    const field = primary.extensions?.field;
    const lineKey = primary.extensions?.lineKey;
    const remediation = primary.extensions?.remediation;
    if (codes.includes('UNAUTHENTICATED') && operation === 'Login') {
      return {
        title: 'Sign-in failed',
        message,
        hint: 'Check the email and password. If Safari filled an older saved password, replace it or use an administrator-issued one-time reset link.',
        code,
        requestId,
        operation,
        path,
      };
    }
    if (codes.includes('UNAUTHENTICATED')) return { title: 'Session expired', message, hint: 'Sign in again, then retry your last action.', code, requestId, operation, path };
    if (codes.includes('FORBIDDEN')) return { title: 'Permission required', message, hint: 'Ask an owner to grant the required role or permission.', code, requestId, operation, path };
    if (/commercial lines are frozen|order exists.*quote revision/i.test(message)) {
      return { title: 'Commercial terms are locked', message, hint: 'Use Revise quote to change quantity, rate, discount or tax. Document layout and images can still be saved here.', code, requestId, operation, path, field, lineKey, remediation };
    }
    if (codes.some((item: string) => ['BAD_USER_INPUT', 'BAD_REQUEST'].includes(item)) || /required|invalid|unknown|duplicate|cannot|must|exceed|changed|revalidate/i.test(message)) {
      return { title: 'Check the entered information', message, hint: remediation || 'Correct the stated fields and submit again. No confirmed data was changed.', code, requestId, operation, path, field, lineKey, remediation };
    }
    return { title: 'The request could not be completed', message, hint: 'Retry once. If it repeats, give the reference below to the system owner.', code, requestId, operation, path };
  }

  if (fromLink || isNetworkFailure(error)) {
    const requestId = error.response?.headers?.get?.('x-request-id') || undefined;
    return {
      title: 'Cannot reach the server',
      message: error.message || 'The network request failed.',
      hint: 'Check connectivity and retry. Your unconfirmed form data remains on this page.',
      code: String(error.statusCode || 'NETWORK_ERROR'),
      requestId,
      operation,
    };
  }

  return {
    title: 'The request could not be completed',
    message: error?.message || 'An unknown error occurred.',
    hint: 'Review the information and retry.',
    code: 'CLIENT_ERROR',
    operation,
  };
}

export function emitApolloDiagnostic(detail: ApolloDiagnostic) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ApolloDiagnostic>(APOLLO_ERROR_EVENT, { detail }));
}
