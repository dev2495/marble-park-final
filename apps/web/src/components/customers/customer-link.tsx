'use client';

import Link from 'next/link';
import { useIsDispatch } from '@/hooks/use-view-role';
import { cn } from '@/lib/utils';

/** The shared record of nameless counter sales. It is not a person, so its name is not a link. */
const WALK_IN_ID = 'walk-in-customer';

/** A customer's name that opens their page. Plain text when there is no one to open, and for dispatch staff, whose screens have no customer accounts. */
export function CustomerLink({ id, name, className }: { id?: string | null; name?: React.ReactNode; className?: string }) {
  const dispatch = useIsDispatch();
  if (!id || id === WALK_IN_ID || dispatch) return <span className={className}>{name || 'Customer'}</span>;
  return <Link href={`/dashboard/customers/${id}`} className={cn('rounded-sm underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]', className)}>{name || 'Customer'}</Link>;
}
