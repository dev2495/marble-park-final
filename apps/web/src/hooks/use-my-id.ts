'use client';

import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';

const MY_ID = gql`query MyId { me { id } }`;

/** The signed-in person's id, or '' until known. Drafts carry it, so two people sharing a computer never see each other's. */
export function useMyId(): string {
  const { data } = useQuery(MY_ID, { fetchPolicy: 'cache-first' });
  return data?.me?.id || '';
}
