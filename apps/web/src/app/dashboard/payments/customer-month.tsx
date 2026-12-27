'use client';

// The month, customer by customer: opening, ordered, received, returned, closing. Built on the
// server from orders and receipts (customer-months.ts), so it does not need invoices.

import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { useLazyQuery } from '@/hooks/use-lazy-query';
import { useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Pager } from '@/components/ui/pager';
import { QueryErrorBanner, QueryLoading } from '@/components/query-state';
import { indiaToday } from '@/lib/payment-reminder';

const CUSTOMER_MONTHS = gql`
  query CustomerMonthsDesk($month: String, $search: String, $skip: Int, $take: Int) {
    customerMonths(month: $month, search: $search, skip: $skip, take: $take)
  }
`;

const PAGE_SIZE = 50;
const money = (value: number | null | undefined) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(Number(value || 0));
const monthLabel = (month: string) => new Date(`${month}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shift = (month: string, by: number) => { const [year, index] = month.split('-').map(Number); const next = new Date(Date.UTC(year, index - 1 + by, 1)); return next.toISOString().slice(0, 7); };

/** What the customer owes; money held for them reads as an advance, never as a minus figure. */
function Balance({ value, strong = false }: { value: number; strong?: boolean }) {
  const amount = Number(value || 0);
  if (amount < 0) return <span className={`text-[var(--success-fg)] ${strong ? 'font-bold' : ''}`}>{money(-amount)} <span className="text-xs font-semibold">advance</span></span>;
  return <span className={strong ? 'font-bold text-[var(--ink)]' : ''}>{money(amount)}</span>;
}

export function CustomerMonth({ search, onOpen }: { search: string; onOpen: (customer: any) => void }) {
  const current = indiaToday().slice(0, 7);
  const [month, setMonth] = useState(current);
  const [page, setPage] = useState({ key: '', number: 1 });
  const key = `${month}|${search}`;
  const pageNumber = page.key === key ? page.number : 1; // a new month or search starts at page 1
  const { data, loading, error, refetch } = useQuery(CUSTOMER_MONTHS, { variables: { month, search: search || null, skip: (pageNumber - 1) * PAGE_SIZE, take: PAGE_SIZE }, fetchPolicy: 'cache-and-network' });
  const [loadAll, exportState] = useLazyQuery(CUSTOMER_MONTHS, { fetchPolicy: 'network-only' });
  const [exportError, setExportError] = useState<Error | null>(null);
  const view = data?.customerMonths;
  const rows: any[] = view?.rows || [];
  const totals = view?.totals || {};

  async function download() {
    setExportError(null);
    try {
      const result = await loadAll({ variables: { month, search: search || null, skip: 0, take: 5000 } });
      if (result.error) throw result.error;
      const all = result.data?.customerMonths;
      // A name that starts like a formula is kept as plain text when Excel opens the file.
      const cell = (value: unknown) => { const text = String(value ?? ''); return `"${(typeof value === 'string' && /^\s*[=+\-@]|^[\t\r\n]/.test(text) ? `\'${text}` : text).replaceAll('"', '""')}"`; };
      const lines = [
        ['Customer', 'Mobile', 'City', 'Opening balance', 'Orders', 'Ordered', 'Received', 'Returned', 'Closing balance'],
        ...(all?.rows || []).map((row: any) => [row.customer.name, row.customer.mobile, row.customer.city, row.opening, row.orders, row.ordered, row.received, row.returned, row.closing]),
        ['Total', '', '', all?.totals.opening, all?.totals.orders, all?.totals.ordered, all?.totals.received, all?.totals.returned, all?.totals.closing],
      ];
      const url = URL.createObjectURL(new Blob([`\ufeff${lines.map((line) => line.map(cell).join(',')).join('\r\n')}`], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a'); link.href = url; link.download = `marble-park-customers-${month}.csv`; link.click();
      URL.revokeObjectURL(url);
    } catch (reason) { setExportError(reason instanceof Error ? reason : new Error('The file could not be made. Try again.')); }
  }

  return <section className="stack-4" aria-label="Customers by month">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setMonth(shift(month, -1))} aria-label="Previous month"><ChevronLeft className="h-4 w-4" aria-hidden="true" /></Button>
        <label className="sr-only" htmlFor="customer-month">Month</label>
        <input id="customer-month" type="month" value={month} max={current} onChange={(event) => { if (/^\d{4}-\d{2}$/.test(event.target.value) && event.target.value <= current) setMonth(event.target.value); }} className="h-10 rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-semibold text-[var(--ink)] dark:[color-scheme:dark]" />
        <Button type="button" variant="outline" size="sm" disabled={month >= current} onClick={() => setMonth(shift(month, 1))} aria-label="Next month"><ChevronRight className="h-4 w-4" aria-hidden="true" /></Button>
      </div>
      <Button type="button" variant="outline" onClick={download} disabled={exportState.loading || !rows.length}>{exportState.loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="mr-2 h-4 w-4" aria-hidden="true" />}Download for Excel</Button>
    </div>
    {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
    {exportError ? <QueryErrorBanner error={exportError} onRetry={download} /> : null}
    {loading && !view ? <QueryLoading label="Loading the month..." /> : null}
    {view ? <>
      {view.creditLeftOut ? <p className="text-[13px] text-[var(--ink-3)]">Credit orders are not in these figures. See <Link href="/dashboard/reports/credit-orders" className="font-semibold text-[var(--brand-700)] underline">Credit orders</Link>.</p> : null}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--line)] lg:grid-cols-4">{[
        ['Ordered', money(totals.ordered), `${Number(totals.orders || 0).toLocaleString('en-IN')} order${totals.orders === 1 ? '' : 's'}, with GST`],
        ['Received', money(totals.received), Number(totals.refunded) > 0 ? `After ${money(totals.refunded)} paid back` : 'All payment modes'],
        ['Customers owe at month end', money(totals.owed), view.isCurrent ? `${money(totals.sentDue)} of it on goods already sent` : 'Includes orders not sent yet'],
        ['Paid ahead at month end', money(totals.held), 'By customers who paid more than all their orders'],
      ].map(([label, value, note]) => <div key={label} className="bg-[var(--surface)] p-4"><p className="text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--ink-3)]">{label}</p><p className="mt-1 text-xl font-bold tabular-nums text-[var(--ink)]">{value}</p><p className="mt-1 text-xs text-[var(--ink-3)]">{note}</p></div>)}</div>

      <div className="overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--surface)]">
        <div className="hidden overflow-x-auto md:block"><table className="mp-table-skin w-full min-w-[820px] text-sm">
          <caption className="sr-only">Customers in {monthLabel(view.month)}</caption>
          <thead className="bg-[var(--bg-soft)] text-left text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--ink-3)]"><tr><th scope="col" className="px-5 py-3">Customer</th>{['Opening', 'Ordered', 'Received', 'Returned', 'Closing'].map((label) => <th key={label} scope="col" className="px-4 py-3 text-right!">{label}</th>)}</tr></thead>
          <tbody className="divide-y divide-[var(--line)]">{rows.map((row) => <tr key={row.customerId}>
            <th scope="row" className="px-5 py-3 text-left font-normal"><button type="button" onClick={() => onOpen(row.customer)} className="min-h-9 text-left font-bold text-[var(--ink)] hover:underline">{row.customer.name}</button><p className="text-xs text-[var(--ink-3)]">{[row.customer.mobile, row.customer.city].filter(Boolean).join(' · ')}</p></th>
            <td className="px-4 py-3 text-right tabular-nums"><Balance value={row.opening} /></td><td className="px-4 py-3 text-right tabular-nums">{row.ordered ? money(row.ordered) : '-'}</td><td className="px-4 py-3 text-right tabular-nums">{row.received ? money(row.received) : '-'}</td><td className="px-4 py-3 text-right tabular-nums">{row.returned ? money(row.returned) : '-'}</td><td className="px-4 py-3 text-right tabular-nums"><Balance value={row.closing} strong /></td>
          </tr>)}</tbody>
          {rows.length ? <tfoot className="border-t border-[var(--line)] bg-[var(--bg-soft)] font-bold"><tr><th scope="row" className="px-5 py-3 text-left">All {Number(view.total).toLocaleString('en-IN')} customers</th><td className="px-4 py-3 text-right tabular-nums"><Balance value={totals.opening} /></td><td className="px-4 py-3 text-right tabular-nums">{money(totals.ordered)}</td><td className="px-4 py-3 text-right tabular-nums">{money(totals.received)}</td><td className="px-4 py-3 text-right tabular-nums">{money(totals.returned)}</td><td className="px-4 py-3 text-right tabular-nums"><Balance value={totals.closing} /></td></tr></tfoot> : null}
        </table></div>
        <ul className="divide-y divide-[var(--line)] md:hidden">{rows.map((row) => <li key={row.customerId}><button type="button" onClick={() => onOpen(row.customer)} className="block w-full p-4 text-left">
          <span className="flex items-start justify-between gap-3"><span className="min-w-0 break-words font-bold text-[var(--ink)]">{row.customer.name}</span><span className="shrink-0 tabular-nums"><Balance value={row.closing} strong /></span></span>
          <span className="mt-1 block text-xs text-[var(--ink-3)]">Opening <Balance value={row.opening} /> · ordered {money(row.ordered)} · received {money(row.received)}{row.returned ? ` · returned ${money(row.returned)}` : ''}</span>
        </button></li>)}</ul>
        {!rows.length ? <p className="px-5 py-12 text-center text-sm text-[var(--ink-3)]">{search ? 'No customer matches this search.' : `No customer owed, ordered or paid anything in ${monthLabel(view.month)}.`}</p> : null}
        <div className="border-t border-[var(--line)] px-5"><Pager page={pageNumber} pageSize={PAGE_SIZE} total={Number(view.total || 0)} onPageChange={(number) => setPage({ key, number })} itemLabel="customers" /></div>
      </div>
      <p className="text-xs text-[var(--ink-3)]">Closing = opening + ordered − received − returned. Orders count at their value today, so changing or cancelling an old order also changes the month it was made in.</p>
    </> : null}
  </section>;
}
