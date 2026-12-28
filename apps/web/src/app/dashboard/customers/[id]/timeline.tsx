'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { gql } from '@/lib/gql';
import { useApolloClient } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { History } from 'lucide-react';
import { QueryErrorBanner } from '@/components/query-state';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { describeApolloError } from '@/lib/apollo-errors';
import { exactRupees, modeLabel, momentLabel } from '@/lib/payment-reminder';
import { cn, statusLabel } from '@/lib/utils';

const TIMELINE = gql`query CustomerTimeline($id: ID!, $kinds: [String!], $before: String) { customerTimeline(id: $id, kinds: $kinds, before: $before, take: 30) }`;

const FILTERS: Array<[string, string]> = [['', 'Everything'], ['quotes', 'Quotes'], ['orders', 'Orders'], ['goods', 'Goods sent'], ['returns', 'Came back'], ['payments', 'Payments'], ['reminders', 'Reminders'], ['notes', 'Notes']];

const TITLES: Record<string, string> = {
  quote: 'Quote made', quote_sent: 'Quote sent', order: 'Order placed', counter_sale: 'Counter sale', order_cancelled: 'Order cancelled',
  sent: 'Goods sent', delivered: 'Goods delivered', collected: 'Goods collected', return: 'Goods came back',
  payment: 'Payment received', advance: 'Advance received', advance_used: 'Advance used', payment_cancelled: 'Payment cancelled', refund: 'Money given back', payment_waiting: 'Waiting for the office', payment_not_received: 'Not received by the office',
  reminder: 'Payment reminder', promise: 'Promise to pay', follow_up: 'Follow-up set', collection: 'Collection follow-up', follow_up_done: 'Follow-up done', salesperson_changed: 'Salesperson changed',
};
/** Quotes that ended without an order, or wait for a price, say so. */
const TELL_STATUS = ['lost', 'expired', 'cancelled', 'pending_approval', 'incomplete_pricing', 'draft'];

type Row = { key: string; kind: string; event: string; at: string; id: string; number: string; amount: number | null; orderId: string | null; orderNumber: string | null; status: string; text: string; who: string | null };

function amountText(row: Row) {
  if (row.amount === null) return '';
  return exactRupees(row.amount);
}

function Numbers({ row }: { row: Row }) {
  const link = 'font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline';
  const parts: React.ReactNode[] = [];
  if (row.kind === 'quotes') parts.push(<Link key="q" href={`/dashboard/quotes/${row.id}`} className={link}>{row.number}</Link>);
  else if (row.number && row.kind !== 'orders') parts.push(<span key="n">{row.number}</span>);
  if (row.orderId && row.orderNumber) parts.push(<Link key="o" href={`/dashboard/orders/${row.orderId}`} className={link}>{row.orderNumber}</Link>);
  if (row.kind === 'payments' && row.status) parts.push(<span key="m">{modeLabel(row.status)}</span>);
  if (row.kind === 'quotes' && TELL_STATUS.includes(row.status)) parts.push(<span key="s">{statusLabel(row.status)}</span>);
  return <>{parts.map((part, index) => <span key={index}>{index ? ', ' : ''}{part}</span>)}</>;
}

/** Everything that happened with this customer, newest first. */
export function CustomerTimeline({ id, ownOnly, showQuotes, showNotes, refreshKey }: { id: string; ownOnly: boolean; showQuotes: boolean; showNotes: boolean; refreshKey: number }) {
  const client = useApolloClient();
  const [kind, setKind] = useState('');
  const variables = { id, kinds: kind ? [kind] : null, before: null };
  const first = useQuery(TIMELINE, { variables, fetchPolicy: 'cache-and-network' });
  const [more, setMore] = useState<{ rows: Row[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const page = first.data?.customerTimeline;
  const current = useRef(page);
  current.current = page;
  // A new first page (another filter, or read again) starts the list over.
  useEffect(() => { setMore(null); setMoreError(''); }, [page]);
  const { refetch } = first;
  useEffect(() => { if (refreshKey) void refetch().catch(() => undefined); }, [refreshKey, refetch]);
  const rows: Row[] = [...(page?.rows || []), ...(more?.rows || [])];
  const next: string | null = more ? more.next : page?.next || null;

  async function loadMore() {
    const base = page;
    setLoadingMore(true); setMoreError('');
    try {
      const reply = (await client.query({ query: TIMELINE, variables: { ...variables, before: next }, fetchPolicy: 'network-only' })).data?.customerTimeline;
      if (current.current === base) setMore((old) => ({ rows: [...(old?.rows || []), ...(reply?.rows || [])], next: reply?.next || null }));
    } catch (failure) {
      setMoreError(describeApolloError(failure, 'CustomerTimeline').message);
    } finally {
      setLoadingMore(false);
    }
  }

  const filters = FILTERS.filter(([value]) => (value !== 'quotes' || showQuotes) && (value !== 'notes' || showNotes));
  return (
    <section aria-labelledby="timeline-title" className="mp-panel min-w-0 p-4 sm:p-5">
      <h2 id="timeline-title" className="text-lg font-semibold text-[var(--ink)]">What happened</h2>
      <div role="group" aria-label="Show" className="mt-3 flex flex-wrap gap-2">
        {filters.map(([value, label]) => <button key={value || 'all'} type="button" aria-pressed={kind === value} onClick={() => setKind(value)} className={cn('min-h-11 rounded-lg border px-3 text-sm font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)] sm:min-h-9', kind === value ? 'border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]' : 'border-[var(--input-border)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[var(--input-border-hover)]')}>{label}</button>)}
      </div>
      {first.error ? <div className="mt-4"><QueryErrorBanner error={first.error} onRetry={() => first.refetch()} /></div> : null}
      {first.loading && !page ? <div role="status" aria-label="Loading what happened" className="mt-4 stack-3"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div> : null}
      {page && !rows.length ? <EmptyState compact icon={History} title={kind ? 'Nothing of this kind yet' : 'Nothing has happened yet'} description={ownOnly ? 'You see your own quotes and orders here.' : undefined} action={kind ? <Button type="button" variant="outline" className="h-11" onClick={() => setKind('')}>Show everything</Button> : undefined} /> : null}
      {rows.length ? (
        <ol className="mt-3 divide-y divide-[var(--line)]">
          {rows.map((row) => (
            <li key={row.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-0.5 py-3 sm:grid-cols-[8.5rem_minmax(0,1fr)_auto]">
              <time dateTime={row.at} className="col-span-2 text-[13px] leading-6 text-[var(--ink-3)] first-letter:uppercase sm:col-span-1">{momentLabel(row.at)}</time>
              <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
                <p className="leading-6 text-[var(--ink-2)]"><b className="font-semibold text-[var(--ink)]">{row.event === 'sent' && row.status === 'failed_delivery' ? 'Goods sent, delivery failed' : TITLES[row.event] || statusLabel(row.event)}</b>{row.number || row.orderNumber ? <span className="text-[var(--ink-3)]"> <Numbers row={row} /></span> : null}</p>
                {row.text ? <p className="text-[13px] leading-5 text-[var(--ink-3)]">{row.text}</p> : null}
                {row.who ? <p className="text-[13px] leading-5 text-[var(--ink-4)]">{row.who}</p> : null}
              </div>
              <p className={cn('text-right text-sm font-semibold leading-6 tabular-nums', row.event === 'payment' ? 'text-[var(--success-fg)]' : ['payment_cancelled', 'payment_not_received', 'order_cancelled'].includes(row.event) ? 'text-[var(--ink-4)] line-through' : 'text-[var(--ink)]')}>{amountText(row)}</p>
            </li>
          ))}
        </ol>
      ) : null}
      {moreError ? <p role="alert" className="mt-3 text-sm font-medium text-[var(--danger-fg)]">{moreError}</p> : null}
      {next ? <Button type="button" variant="outline" className="mt-3 h-11 w-full" loading={loadingMore} onClick={() => void loadMore()}>Show older</Button> : null}
    </section>
  );
}
