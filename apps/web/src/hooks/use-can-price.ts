'use client';

import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';

const MY_RIGHTS = gql`query MyPriceRight { me { id effectivePermissions } }`;

/** May this person set or change a selling price (the MRP Control Desk right)? True until known, so a price field does not flicker. */
export function useCanPrice(): boolean {
  const { data } = useQuery(MY_RIGHTS, { fetchPolicy: 'cache-first' });
  return !data?.me || (data.me.effectivePermissions || []).includes('pricing.manage');
}

export const NO_PRICE_RIGHT = 'Someone with the MRP Control Desk right sets the price. You can save the item without it.';
