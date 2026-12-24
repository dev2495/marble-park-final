'use client';

import { useCallback, useRef, useState } from 'react';
import type { OperationVariables, TypedDocumentNode } from '@apollo/client';
import { useApolloClient } from '@apollo/client/react';
import { isNetworkFailure } from '@/lib/apollo-errors';

type Answer<Data> = { data?: Data; error?: Error };

/**
 * Load something when a button is pressed or while typing: `const [run, { data, loading, error }] = useLazyQuery(QUERY)`.
 *
 * Apollo 4's own hook cancels a request when the next one starts, so two quick presses would lose the first
 * (a product picked for an order would not be added). Here every call gets its own answer, and the state
 * always shows the newest call. `run` never throws; look at `error` in what it returns.
 */
export function useLazyQuery<Data = any, Variables extends OperationVariables = OperationVariables>(
  query: TypedDocumentNode<Data, Variables>,
  { fetchPolicy = 'network-only' }: { fetchPolicy?: 'network-only' | 'no-cache' } = {},
) {
  const client = useApolloClient();
  const [state, setState] = useState<Answer<Data> & { loading: boolean }>({ loading: false });
  const newest = useRef(0);
  const shownFor = useRef('');

  const run = useCallback(async ({ variables }: { variables?: Variables } = {}): Promise<Answer<Data>> => {
    const turn = ++newest.current;
    const key = JSON.stringify(variables ?? {});
    // Asking again for the same thing keeps what is on screen; asking for something else clears it.
    setState((current) => ({ data: shownFor.current === key ? current.data : undefined, loading: true }));
    let answer: Answer<Data>;
    try {
      const { data, error } = await (client as { query(options: object): Promise<Answer<unknown>> }).query({ query, variables, fetchPolicy });
      answer = { data: data as Data | undefined, error };
    } catch (error) {
      answer = { error: error as Error };
    }
    if (turn === newest.current) {
      // A line that dropped keeps what is on screen for the same question, like useQuery here.
      setState((current) => ({ ...answer, data: answer.data ?? (isNetworkFailure(answer.error) ? current.data : undefined), loading: false }));
      shownFor.current = key;
    }
    return answer;
  }, [client, query, fetchPolicy]);

  return [run, state] as const;
}
