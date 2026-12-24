'use client';

import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';

// Read-only "Held for" list on an inventory row: which orders hold this item's stock that is not
// on a pick list yet. Moving it is done on the order page (Move stock to another order).

const HOLDERS = gql`query InventoryHeldFor($productId: ID!) { orderStockHolders(productId: $productId) }`;

export function HeldForList({ productId }: { productId?: string | null }) {
  const { data, loading } = useQuery(HOLDERS, { variables: { productId }, skip: !productId, errorPolicy: 'ignore', fetchPolicy: 'cache-and-network' });
  const rows: any[] = data?.orderStockHolders || [];
  if (!productId || (!loading && !rows.length)) return null;
  return (
    <div className="mt-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3">
      <p className="text-[11px] font-black uppercase tracking-[0.12em] text-[var(--ink-5)]">Held for (not picked yet)</p>
      {loading && !rows.length ? <p className="mt-1 text-xs text-[var(--ink-4)]">Loading…</p> : null}
      <ul className="mt-1 divide-y divide-[var(--line)]">
        {rows.map((row) => (
          <li key={row.salesOrderLineId} className="flex flex-wrap items-baseline justify-between gap-2 py-1.5 text-xs">
            <span className="min-w-0">
              <Link href={`/dashboard/orders/${row.salesOrderId}`} className="font-black text-[var(--brand-700)] hover:underline">{row.orderNumber}</Link>
              <span className="font-semibold text-[var(--ink-3)]"> · {row.label}{row.promiseText ? ` · promise ${row.promiseText}` : ''}</span>
            </span>
            <span className="font-black tabular-nums text-[var(--ink)]">{row.quantityText}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
