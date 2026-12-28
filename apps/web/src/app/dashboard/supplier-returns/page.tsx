'use client';

import { useEffect, useState } from 'react';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { Search, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { Pager } from '@/components/ui/pager';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';
import { NoAccessState, isAccessRefused } from '@/components/no-access-state';
import { QueryErrorBanner } from '@/components/query-state';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { cn } from '@/lib/utils';
import { NewReturn, type Start } from './new-return';
import { RETURN_STATUS, ReturnPanel, day, rupees } from './return-panel';

const LIST = gql`query SupplierReturns($status: String, $search: String, $skip: Int, $take: Int) { supplierReturns(status: $status, search: $search, skip: $skip, take: $take) }`;
const TAKE = 30;

export default function SupplierReturnsPage() {
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim(), 250);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState('');
  const [starting, setStarting] = useState<Start | null>(null);
  const [notice, setNotice] = useState('');
  const { data, loading, error, refetch } = useQuery(LIST, { variables: { status: status || undefined, search: term || undefined, skip: (page - 1) * TAKE, take: TAKE }, fetchPolicy: 'cache-and-network' });

  // Notifications open one return; a goods receipt, a customer return and a batch open a new one.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('id')) setSelected(params.get('id') || '');
    const from = params.get('new') || '';
    if (params.get('receipt')) setStarting({ from: 'receipt', receiptId: params.get('receipt') || '' });
    else if (params.get('lot')) setStarting({ from: 'batch', lotId: params.get('lot') || '' });
    else if (from) setStarting({ from: ['damaged', 'receipt', 'customer_return', 'batch'].includes(from) ? from : 'damaged' });
  }, []);
  const open = (id: string) => {
    setSelected(id);
    window.history.replaceState(window.history.state, '', id ? `/dashboard/supplier-returns?id=${id}` : '/dashboard/supplier-returns');
  };
  const closeNew = () => { setStarting(null); window.history.replaceState(window.history.state, '', '/dashboard/supplier-returns'); };

  const list = data?.supplierReturns;
  const items: any[] = list?.items || [];
  const owed: any[] = list?.owed || [];
  const tiles = [
    { key: 'set_aside', label: 'Set aside', note: 'Not for sale', value: list?.counts?.set_aside ?? 0 },
    { key: 'sent', label: 'Sent', note: 'The supplier has them', value: list?.counts?.sent ?? 0 },
    { key: 'settled', label: 'Settled', note: 'New goods or money back', value: list?.counts?.settled ?? 0 },
    { key: 'owed', label: 'Still owed to us', note: owed.length ? `From ${owed.length} ${owed.length === 1 ? 'supplier' : 'suppliers'}` : 'Nothing owed', value: list?.canSeeCost ? rupees(list.counts.owed) : owed.reduce((sum, row) => sum + Number(row.returns || 0), 0) },
  ];
  if (error && isAccessRefused(error) && !data) return <NoAccessState area="supplier returns" pageTitle="Supplier returns" />;
  const filtered = Boolean(status || term);
  return (
    <div className="stack-5 pb-10">
      <PageHeader title="Supplier returns" description="Broken or wrong goods, from the shelf back to the supplier." actions={<Button className="h-11" onClick={() => { setNotice(''); setStarting({ from: 'damaged' }); }}><Undo2 className="mr-2 h-4 w-4" aria-hidden="true" />Send goods back</Button>} />
      {error && data ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {notice ? <p role="status" className="rounded-lg bg-[var(--success-bg)] px-4 py-3 text-sm font-medium text-[var(--success-fg)]">{notice}</p> : null}
      <div role="group" aria-label="Show returns" className="mp-panel grid grid-cols-2 overflow-hidden lg:grid-cols-4">
        {tiles.map((tile) => (
          <button key={tile.key} type="button" aria-pressed={status === tile.key} onClick={() => { setStatus(status === tile.key ? '' : tile.key); setPage(1); }} className={cn('min-w-0 px-4 py-4 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)] sm:px-5', status === tile.key ? 'bg-[var(--brand-50)]' : 'hover:bg-[var(--bg-soft)]')}>
            <span className="block break-words text-xl font-semibold tabular-nums text-[var(--ink)]">{list ? tile.value : '…'}</span><span className="block text-sm font-medium text-[var(--ink-2)]">{tile.label}</span><span className="block text-[13px] text-[var(--ink-4)]">{tile.note}</span>
          </button>
        ))}
      </div>
      {status === 'owed' && owed.length ? <ul className="mp-panel divide-y divide-[var(--line)] px-5 py-1" aria-label="Owed by supplier">{owed.map((row) => <li key={row.vendorId || row.vendorName} className="flex flex-wrap justify-between gap-3 py-2.5 text-sm"><span className="font-medium text-[var(--ink)]">{row.vendorName}</span><span className="tabular-nums text-[var(--ink-3)]">{row.returns} {row.returns === 1 ? 'return' : 'returns'}{row.amount !== undefined ? `, ${rupees(row.amount)}` : ''}</span></li>)}</ul> : null}
      <div className={cn('grid items-start gap-4', selected && 'xl:grid-cols-[minmax(0,1fr)_27rem]')}>
        <section className={cn('mp-panel overflow-hidden', selected && 'hidden xl:block')} aria-label="Returns">
          <div className="flex flex-wrap gap-3 border-b border-[var(--line)] p-4">
            <label className="relative min-w-0 flex-[1_1_16rem]"><span className="sr-only">Search returns</span><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" /><Input className="h-11 pl-10" value={search} placeholder="Return number, supplier or item" onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></label>
            <select aria-label="Which returns" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }} className="h-11 rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]"><option value="">All returns</option><option value="set_aside">Set aside</option><option value="sent">Sent</option><option value="settled">Settled</option><option value="owed">Still owed to us</option><option value="cancelled">Cancelled ({list?.counts?.cancelled ?? 0})</option></select>
          </div>
          {error && !data ? <EmptyState title="Could not load the returns" description="Check your connection and try again." action={<Button variant="outline" onClick={() => refetch()}>Try again</Button>} />
            : loading && !data ? <div className="stack-3 p-4" role="status" aria-label="Loading"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
            : !items.length ? (filtered ? <EmptyState title="No return matches" description="Try another word or show all returns." action={<Button variant="outline" onClick={() => { setSearch(''); setStatus(''); setPage(1); }}>Show all</Button>} /> : <EmptyState title="Nothing has gone back yet" description="When goods arrive broken or wrong, set them aside here so nobody sells them." action={<Button onClick={() => setStarting({ from: 'damaged' })}>Send goods back</Button>} />)
            : (
              <ul>
                {items.map((row) => (
                  <li key={row.id} className="border-b border-[var(--line)] last:border-b-0">
                    <button type="button" aria-current={selected === row.id ? 'true' : undefined} onClick={() => { setNotice(''); open(row.id); }} className={cn('flex w-full flex-wrap items-start gap-x-6 gap-y-2 px-4 py-3.5 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)] sm:px-5', selected === row.id ? 'bg-[var(--brand-50)]' : 'hover:bg-[var(--bg-soft)]')}>
                      <span className="min-w-0 flex-[1_1_13rem]"><span className="block text-[15px] font-semibold text-[var(--ink)]">{row.vendorName}</span><span className="block text-[13px] text-[var(--ink-4)]">{row.returnNumber}, {day(row.createdAt)}</span></span>
                      <span className="min-w-0 flex-[1_1_13rem] text-sm text-[var(--ink-2)]">{row.lines[0]?.name}{row.lines.length > 1 ? ` and ${row.lines.length - 1} more` : ''}, {row.quantityText}<span className="block text-[13px] text-[var(--ink-4)]">{row.reason}</span></span>
                      <span className="text-right"><StatusPill tone={RETURN_STATUS[row.status]?.tone || 'neutral'}>{RETURN_STATUS[row.status]?.label || row.status}</StatusPill>{row.owed ? <span className="mt-1 block text-[13px] tabular-nums text-[var(--ink-3)]">{rupees(row.owed)} owed</span> : null}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          {list && list.total > TAKE ? <Pager className="border-t border-[var(--line)] p-3" page={page} pageSize={TAKE} total={list.total} itemLabel="returns" onPageChange={setPage} /> : null}
        </section>
        {selected ? <ReturnPanel key={selected} id={selected} onClose={() => open('')} onChanged={() => refetch()} /> : null}
      </div>
      {starting ? <NewReturn start={starting} onClose={closeNew} onDone={(saved) => { setStarting(null); setStatus(''); setNotice(`${saved?.returnNumber || 'The return'} is set aside. Send it when the vehicle is here.`); open(saved?.id || ''); void refetch(); }} /> : null}
    </div>
  );
}
