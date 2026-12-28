'use client';

import Link from 'next/link';
import { IndianRupee } from 'lucide-react';

const rupees = (value: unknown) => `₹${Math.round(Number(value || 0)).toLocaleString('en-IN')}`;

/**
 * "Cash order. ₹X still to pay": information only. Goods may go on a slip and leave without full
 * payment; the order then shows under Payment due until it is paid.
 */
export function CashBalanceNote({ due, orderId, className = '' }: { due: number; orderId?: string | null; className?: string }) {
  if (!(due > 0)) return null;
  return (
    <p role="note" className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-2.5 text-sm text-[var(--warning-fg)] ${className}`}>
      <IndianRupee className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Cash order. <b className="tabular-nums">{rupees(due)} still to pay</b>. The goods can go, and the rest is collected after.</span>
      {orderId ? <Link href={`/dashboard/orders/${orderId}?tab=money`} className="font-semibold underline underline-offset-4">See the money</Link> : null}
    </p>
  );
}
