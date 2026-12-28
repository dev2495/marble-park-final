'use client';

import { useRef } from 'react';
import { useQuery as useApolloQuery } from '@apollo/client/react';
import { isNetworkFailure } from '@/lib/apollo-errors';

/** A tab nobody is looking at does not keep asking the server; it catches up on its next turn. */
const tabHidden = () => typeof document !== 'undefined' && document.hidden;

/**
 * Apollo's useQuery, except that a reload that never reached the server keeps what is on screen, next to the
 * error. Apollo 4 empties the data instead: one dropped line would show "Money due" as zero, or replace an
 * open order by an error box. A refusal by the server still empties it, and so does asking for something else.
 */
export const useQuery = ((query: any, options: any) => {
  const result: any = useApolloQuery(query, options?.pollInterval && !options.skipPollAttempt ? { ...options, skipPollAttempt: tabHidden } : options);
  const key = JSON.stringify(options?.variables ?? {});
  const last = useRef<{ query: any; key: string; data: any } | null>(null);
  if (result.data !== undefined && !result.error) last.current = { query, key, data: result.data };
  const kept = last.current;
  if (result.data === undefined && kept && kept.query === query && kept.key === key && isNetworkFailure(result.error)) {
    return { ...result, data: kept.data };
  }
  return result;
}) as typeof useApolloQuery;
