'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { FileText } from 'lucide-react';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { QueryErrorBanner } from '@/components/query-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Pager } from '@/components/ui/pager';
import { Skeleton } from '@/components/ui/skeleton';
import { dayLabel, exactRupees, modeLabel } from '@/lib/payment-reminder';
import { cn } from '@/lib/utils';

const LEDGER = gql`query CustomerLedger($id: ID!, $from: String, $to: String, $skip: Int, $take: Int) { customerLedger(customerId: $id, from: $from, to: $to, skip: $skip, take: $take) }`;
const PAGE = 50;

/** Above zero the customer owes it; below zero it is their money with us. */
function Balance({ value, strong = false }: { value: number; strong?: boolean }) {
  const advance = Number(value) < 0;
  return <span className={cn('tabular-nums', strong && 'text-lg font-bold', advance ? 'text-[var(--success-fg)]' : Number(value) > 0 ? 'text-[var(--ink)]' : 'text-[var(--ink-3)]')}>{exactRupees(Math.abs(Number(value || 0)))}{advance ? ' advance' : ''}</span>;
}

/** Every order, advance, payment and return of one customer, oldest first, with a running balance. */
export function CustomerLedger({ customerId, refreshKey = 0 }: { customerId: string; refreshKey?: number | string }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const wrong = Boolean(from && to && from > to);
  const { data, loading, error, refetch } = useQuery(LEDGER, { variables: { id: customerId, from: from || null, to: to || null, skip: (page - 1) * PAGE, take: PAGE }, skip: !customerId || wrong, fetchPolicy: 'cache-and-network' });
  const seen = useRef(refreshKey);
  useEffect(() => {
    if (seen.current === refreshKey) return;
    seen.current = refreshKey;
    if (customerId && !wrong) void refetch().catch(() => undefined);
  }, [refreshKey, refetch, customerId, wrong]);
  const ledger = data?.customerLedger;
  const query = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) }).toString();
  const totals = ledger?.totals || {};
  const link = 'font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline';
  const day = (set: (next: string) => void) => (event: React.ChangeEvent<HTMLInputElement>) => { set(event.target.value); setPage(1); };
  return (
    <section aria-label="Ledger" className="mp-panel overflow-hidden">
      <div className="flex flex-wrap items-end justify-between gap-3 p-4 sm:p-5">
        <div className="min-w-0"><h2 className="text-base font-semibold text-[var(--ink)]">Ledger</h2><p className="text-[13px] text-[var(--ink-3)]">Orders, advances, payments and returns, oldest first.</p></div>
        <div className="flex w-full flex-wrap items-end gap-2 sm:w-auto">
          <label className="min-w-0 flex-1 text-[13px] font-medium text-[var(--ink-3)] sm:flex-none">From<Input type="date" className="mt-1 h-11" value={from} max={to || undefined} onChange={day(setFrom)} /></label>
          <label className="min-w-0 flex-1 text-[13px] font-medium text-[var(--ink-3)] sm:flex-none">To<Input type="date" className="mt-1 h-11" value={to} min={from || undefined} onChange={day(setTo)} /></label>
          <Button asChild variant="outline" className="h-11 max-sm:w-full"><a href={`/api/pdf/customer-statement/${customerId}${query ? `?${query}` : ''}`} target="_blank" rel="noreferrer"><FileText className="mr-2 h-4 w-4" aria-hidden="true" />Ledger PDF</a></Button>
        </div>
      </div>
      {wrong ? <p role="alert" className="px-4 pb-4 text-sm font-medium text-[var(--danger-fg)] sm:px-5">The first day is after the last day.</p> : null}
      {error ? <div className="px-4 pb-4 sm:px-5"><QueryErrorBanner error={error} onRetry={() => refetch()} /></div> : null}
      {loading && !ledger && !wrong ? <div role="status" aria-label="Loading the ledger" className="stack-2 px-4 pb-5 sm:px-5"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div> : null}
      {ledger && !wrong ? <>
        <div className="hidden grid-cols-[6rem_minmax(0,1fr)_6.5rem_6.5rem_9rem] gap-3 border-y border-[var(--line)] bg-[var(--bg-soft)] px-5 py-2 text-[13px] font-medium text-[var(--ink-4)] md:grid"><span>Date</span><span>Details</span><span className="text-right">To pay</span><span className="text-right">Received</span><span className="text-right">Balance</span></div>
        <ul className="divide-y divide-[var(--line)] border-t border-[var(--line)] md:border-t-0">
          {from || page > 1 ? <li className="flex justify-between gap-3 bg-[var(--bg-soft)] px-4 py-2.5 text-sm text-[var(--ink-3)] sm:px-5"><span>{page > 1 ? 'Brought forward' : `Before ${dayLabel(from)}`}</span><Balance value={ledger.pageOpeningBalance} /></li> : null}
          {ledger.entries.map((row: any) => (
            <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 px-4 py-3 text-sm sm:px-5 md:grid-cols-[6rem_minmax(0,1fr)_6.5rem_6.5rem_9rem] md:items-start">
              <span className="order-3 text-[13px] text-[var(--ink-4)] md:order-none md:text-sm">{dayLabel(row.at)}</span>
              <div className="order-1 min-w-0 md:order-none">
                <p className="text-[var(--ink)]"><span className="font-semibold">{row.title}</span> {row.kind === 'order' ? <Link href={`/dashboard/orders/${row.orderId}`} className={link}>{row.number}</Link>
                  : row.paymentId ? <a href={`/api/pdf/receipt/${row.paymentId}`} target="_blank" rel="noreferrer" className={link} aria-label={`Receipt ${row.number} as a PDF`}>{row.number}</a> : row.number}</p>
                {row.paymentMode || row.reference || row.billedAs || (row.kind !== 'order' && !row.paymentId && row.orderNumber) ? <p className="text-[13px] text-[var(--ink-3)] [overflow-wrap:anywhere]">{[row.paymentMode ? modeLabel(row.paymentMode) : '', row.reference ? `ref ${row.reference}` : '', row.kind !== 'order' && !row.paymentId ? row.orderNumber : '', row.billedAs ? `billed as ${row.billedAs}` : ''].filter(Boolean).join(', ')}</p> : null}
                {row.uses?.length || Number(row.kept) > 0 ? <ul className="mt-0.5 text-[13px] text-[var(--ink-3)]">
                  {(row.uses || []).map((use: any) => <li key={use.orderId || 'bills'}><span className="tabular-nums">{exactRupees(use.amount)}</span> {use.orderId ? <>for <Link href={`/dashboard/orders/${use.orderId}`} className={link}>{use.orderNumber}</Link></> : 'on invoices'}</li>)}
                  {Number(row.kept) > 0 ? <li className="font-medium text-[var(--success-fg)]"><span className="tabular-nums">{exactRupees(row.kept)}</span> still with us</li> : null}
                </ul> : null}
              </div>
              <span className={cn('order-2 text-right font-semibold tabular-nums text-[var(--ink)] md:order-none', !Number(row.debit) && 'max-md:hidden')}>{Number(row.debit) ? exactRupees(row.debit) : ''}</span>
              <span className={cn('order-2 text-right font-semibold tabular-nums text-[var(--success-fg)] md:order-none', !Number(row.credit) && 'max-md:hidden')}>{Number(row.credit) ? <><span className="md:hidden">− </span>{exactRupees(row.credit)}</> : ''}</span>
              <span className="order-4 text-right text-[13px] md:order-none md:text-sm"><span className="sr-only">Balance </span><Balance value={row.balance} /></span>
            </li>
          ))}
          {!ledger.entries.length ? <li className="px-4 py-8 text-center text-sm text-[var(--ink-3)] sm:px-5">{from || to ? 'Nothing in these dates.' : 'No orders or payments yet.'}</li> : null}
        </ul>
        <div className="border-t border-[var(--line)] bg-[var(--bg-soft)] px-4 py-3 sm:px-5">
          <div className="flex items-baseline justify-between gap-3"><span className="font-semibold text-[var(--ink)]">{Number(ledger.closingBalance) < 0 ? 'Their money with us' : Number(ledger.closingBalance) > 0 ? 'To pay on all orders' : 'All settled'}</span><Balance value={ledger.closingBalance} strong /></div>
          <p className="mt-0.5 text-[13px] text-[var(--ink-3)]">Orders {exactRupees(totals.ordered)}, received {exactRupees(totals.received)}{Number(totals.returned) > 0 ? `, returned ${exactRupees(totals.returned)}` : ''}{Number(totals.paidBack) > 0 ? `, paid back ${exactRupees(totals.paidBack)}` : ''}.{!to && Number(ledger.returnCredit) > 0 ? ` ${exactRupees(ledger.returnCredit)} of it is for returned goods and comes off their next bill.` : ''}{!to && Number(ledger.closingBalance) > 0 && Number(ledger.advance?.available) > 0 ? ` ${exactRupees(ledger.advance.available)} of advance is already taken off.` : ''}{Number(ledger.creditOrders?.count) > 0 ? ` ${ledger.creditOrders.count} credit order${ledger.creditOrders.count === 1 ? '' : 's'} of ${exactRupees(ledger.creditOrders.value)} ${ledger.creditOrders.count === 1 ? 'is' : 'are'} not counted here.` : ''}{Number(ledger.advance?.waiting) > 0 ? ` ${exactRupees(ledger.advance.waiting)} of advance waits for the office and is not in here yet.` : ''}</p>
        </div>
        {ledger.total > PAGE ? <div className="border-t border-[var(--line)] px-4 sm:px-5"><Pager page={page} pageSize={PAGE} total={ledger.total} onPageChange={setPage} itemLabel="entries" /></div> : null}
      </> : null}
    </section>
  );
}
