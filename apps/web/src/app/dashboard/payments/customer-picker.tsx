'use client';

import { useState } from 'react';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { ChevronRight, Search, UserRound } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { QueryErrorBanner } from '@/components/query-state';
import { useDebouncedValue } from '@/hooks/use-debounced-value';

// "Record payment" from the top of Customer accounts: first choose who paid. A receipt is
// never posted to a customer the person did not pick.

const PICK_CUSTOMERS = gql`query PaymentCustomerPicker($search: String, $take: Float) { customers(search: $search, take: $take) { id name mobile city } }`;

export function CustomerPicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (customer: { id: string; name: string; mobile?: string | null; city?: string | null }) => void }) {
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search.trim(), 250);
  const { data, loading, error, refetch } = useQuery(PICK_CUSTOMERS, { variables: { search: debounced, take: 20 }, skip: !open || debounced.length < 2, fetchPolicy: 'cache-and-network' });
  const rows: any[] = data?.customers || [];
  const close = () => { setSearch(''); onClose(); };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent showClose className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Who paid?</DialogTitle>
          <DialogDescription>Find the customer by name, mobile or city. Then choose the order or invoice the money is for.</DialogDescription>
        </DialogHeader>
        <label className="relative block">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-4)]" aria-hidden="true" />
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Customer name, mobile or city" aria-label="Find customer" className="h-11 pl-9" data-autofocus autoFocus />
        </label>
        <div className="mt-3 max-h-[22rem] overflow-auto rounded-lg border border-[var(--line)]">
          {debounced.length < 2 ? <p className="p-6 text-center text-sm text-[var(--ink-4)]">Type at least 2 letters or digits.</p> : null}
          {error ? <div className="p-3"><QueryErrorBanner error={error} onRetry={() => refetch()} /></div> : null}
          {debounced.length >= 2 && loading && !data ? <div role="status" aria-label="Finding customers" className="stack-2 p-3"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div> : null}
          {debounced.length >= 2 && data && !rows.length ? <p className="p-6 text-center text-sm text-[var(--ink-4)]">No customer matches “{debounced}”.</p> : null}
          <ul className="divide-y divide-[var(--line)]">
            {rows.map((row) => (
              <li key={row.id}>
                <button type="button" onClick={() => { setSearch(''); onPick(row); }} className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-[var(--bg-soft)]">
                  <UserRound className="h-4 w-4 shrink-0 text-[var(--brand-700)]" aria-hidden="true" />
                  <span className="min-w-0 flex-1"><span className="block truncate font-bold text-[var(--ink)]">{row.name}</span><span className="block truncate text-xs text-[var(--ink-4)]">{[row.mobile, row.city].filter(Boolean).join(' · ') || 'No mobile on file'}</span></span>
                  <ChevronRight className="h-4 w-4 text-[var(--ink-4)]" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}
