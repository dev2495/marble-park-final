'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useFilterUrl, type FilterValues } from '@/hooks/use-filter-url';
import { SavedViews } from '@/components/saved-views';
import { CustomerLink } from '@/components/customers/customer-link';
import { maskedMobile } from '@/lib/customer-display';
import { documentParty } from '@marble-park/pricing-contract/document-party';
import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { ArrowDownAZ, Bath, CalendarClock, Download, Eye, FileSpreadsheet, Layers3, Search, Send, ShieldCheck, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { QueryErrorBanner } from '@/components/query-state';
import { useBusyAction } from '@/hooks/use-busy-action';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill, type StatusTone } from '@/components/ui/status-pill';
import { canSendQuote } from './_workspace/can-send';

const QUOTE_REGISTER = gql`
  query QuoteRegister(
    $search: String, $customerSearch: String, $ownerSearch: String, $ownerId: String,
    $architectId: String, $status: String, $quoteType: String, $dateFrom: DateTime, $dateTo: DateTime,
    $sort: String, $skip: Float, $take: Float
  ) {
    quotePage(search: $search, customerSearch: $customerSearch, ownerSearch: $ownerSearch, ownerId: $ownerId, architectId: $architectId, status: $status, quoteType: $quoteType, dateFrom: $dateFrom, dateTo: $dateTo, sort: $sort, skip: $skip, take: $take)
    architects(status: "active", take: 200)
  }
`;

const SEND_QUOTE = gql`mutation SendQuote($id: ID!) { sendQuote(id: $id) { id status sentAt } }`;

function money(value: number) {
  return `₹${Math.round(Number(value || 0)).toLocaleString('en-IN')}`;
}

function statusTone(status?: string): StatusTone {
  if (status === 'confirmed' || status === 'won') return 'success';
  if (status === 'sent') return 'info';
  if (status === 'lost' || status === 'expired' || status === 'cancelled') return 'danger';
  if (status === 'incomplete_pricing' || status === 'pending_approval') return 'warning';
  return 'neutral';
}

function dateValue(value?: string) {
  return value ? new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
}

const QUOTE_FILTER_DEFAULTS: FilterValues = { search: '', status: 'all', type: 'all', architect: 'all', customer: '', owner: '', from: '', to: '', sort: 'newest' };

// Every status a quote can have, each a tab (an empty tab stays hidden unless chosen; Draft, Sent, Confirmed and Lost always show).
const QUOTE_TABS: Array<[string, string]> = [
  ['all', 'All'], ['incomplete_pricing', 'Incomplete pricing'], ['draft', 'Draft'], ['pending_approval', 'Pending approval'],
  ['approved', 'Approved'], ['sent', 'Sent'], ['customer_followup', 'Follow-up'], ['partially_ordered', 'Part ordered'],
  ['confirmed', 'Confirmed'], ['won', 'Won'], ['closed', 'Closed'], ['lost', 'Lost'], ['expired', 'Expired'],
  ['superseded', 'Revised'], ['cancelled', 'Cancelled'],
];

export default function QuotesRegisterPage() {
  const [user, setUser] = useState<any>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState('all');
  const [quoteType, setQuoteType] = useState('all');
  const [architectId, setArchitectId] = useState('all');
  const [search, setSearch] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [ownerSearch, setOwnerSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sort, setSort] = useState('newest');
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Every filter in the page address (a refresh or a copied link keeps them; the header search links
  // here with ?search=) and in saved views.
  const quoteFilters: FilterValues = { search, status, type: quoteType, architect: architectId, customer: customerSearch, owner: ownerSearch, from: dateFrom, to: dateTo, sort };
  const applyQuoteFilters = useCallback((next: FilterValues) => {
    setSearch(next.search || ''); setStatus(next.status || 'all'); setQuoteType(next.type || 'all'); setArchitectId(next.architect || 'all');
    setCustomerSearch(next.customer || ''); setOwnerSearch(next.owner || ''); setDateFrom(next.from || ''); setDateTo(next.to || ''); setSort(next.sort || 'newest'); setPage(0);
    if (next.customer || next.owner || next.from || next.to || (next.architect && next.architect !== 'all') || (next.type && next.type !== 'all')) setFiltersOpen(true);
  }, []);
  const { fromAddress, ready: addressRead } = useFilterUrl(quoteFilters, QUOTE_FILTER_DEFAULTS, applyQuoteFilters);
  const searchText = useDebouncedValue(search.trim(), 300);
  const customerText = useDebouncedValue(customerSearch.trim(), 300);
  const ownerText = useDebouncedValue(ownerSearch.trim(), 300);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);

  useEffect(() => {
    try { setUser(JSON.parse(localStorage.getItem('user') || 'null')); } finally { setReady(true); }
  }, []);

  const ownerId = user?.role === 'sales' ? user.id : undefined;
  const variables = {
    search: searchText || undefined,
    customerSearch: customerText || undefined,
    ownerSearch: ownerText || undefined,
    ownerId,
    architectId: architectId === 'all' ? undefined : architectId,
    status: status === 'all' ? undefined : status,
    quoteType: quoteType === 'all' ? undefined : quoteType,
    dateFrom: dateFrom ? new Date(`${dateFrom}T00:00:00`).toISOString() : undefined,
    dateTo: dateTo ? new Date(`${dateTo}T23:59:59`).toISOString() : undefined,
    sort,
    skip: page * pageSize,
    take: pageSize,
  };
  const { data, loading, error, refetch } = useQuery(QUOTE_REGISTER, { variables, skip: !ready || !addressRead, fetchPolicy: 'cache-and-network' });
  const [sendQuote, { error: sendError }] = useMutation(SEND_QUOTE, { onCompleted: () => refetch() });
  // One send at a time; a second tap while it runs does nothing.
  const busyAction = useBusyAction();
  const result = data?.quotePage || {};
  const quotes = useMemo<any[]>(() => result.rows || [], [result.rows]);
  const architects = useMemo<any[]>(() => data?.architects || [], [data?.architects]);
  const summary = result.statusSummary || {};
  const activeFilters = [search, customerSearch, ownerSearch, architectId !== 'all' ? architectId : '', quoteType !== 'all' ? quoteType : '', dateFrom, dateTo].filter(Boolean).length;
  const resetFilters = () => { setSearch(''); setCustomerSearch(''); setOwnerSearch(''); setArchitectId('all'); setQuoteType('all'); setDateFrom(''); setDateTo(''); setStatus('all'); setSort('newest'); setPage(0); };
  const chooseSort = (next: string) => { setSort(next); setPage(0); };

  return (
    <div className="stack-5 pb-10">
      <section className="mp-page-header">
        <div className="contents">
          <div className="min-w-0 max-w-3xl">
            <p className="mp-eyebrow">Retail commercial desk</p>
            <h1 className="mp-page-title">Quote pipeline, pricing readiness and next action at a glance.</h1>
            <p className="mp-page-sub">These are the same totals as on the quote PDF and the sales order.</p>
          </div>
          <div className="mp-page-actions"><Button asChild><Link href="/dashboard/quotes/new?type=tile"><Layers3 className="mr-2 h-4 w-4" /> Tile quote</Link></Button><Button asChild variant="outline"><Link href="/dashboard/quotes/new?type=cp_sanitary"><Bath className="mr-2 h-4 w-4" /> CP & Sanitary</Link></Button><Button asChild variant="ghost"><Link href="/dashboard/approvals"><ShieldCheck className="mr-2 h-4 w-4" /> Approvals</Link></Button></div>
        </div>
        <div className="grid basis-full gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            ['Filtered quotes', Number(result.total || 0), 'All matching records'],
            ['Live pipeline value', money(result.filteredValue || 0), 'Leaves out revised, lost, expired and cancelled'],
            ['Sent', Number(summary.sent?.count || 0), money(summary.sent?.value || 0)],
            ['Confirmed', Number(summary.confirmed?.count || 0) + Number(summary.partially_ordered?.count || 0), `${money(Number(summary.confirmed?.value || 0) + Number(summary.partially_ordered?.value || 0))} · part ordered included`],
          ].map(([label, value, note]) => <div key={String(label)} className="mp-card rounded-r4 border border-[var(--line)] p-4"><p className="text-2xl font-bold tabular-nums text-[var(--ink)]">{loading && !data ? '…' : value}</p><p className="mt-1 text-xs font-semibold uppercase tracking-[0.12em] text-[var(--brand-700)]">{label}</p><p className="mt-2 text-xs text-[var(--ink-4)]">{note}</p></div>)}
        </div>
      </section>

      <section className="rounded-r5 border border-[#e4e4e7] bg-white p-4 shadow-lg shadow-slate-200/40">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
          <div className="relative min-w-[min(16rem,100%)] flex-1"><Search className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-4)]"/><Input type="search" aria-label="Search quotes" value={search} onChange={(event) => { setSearch(event.target.value); setPage(0); }} placeholder="Search quote number, project, customer, mobile, architect or owner…" className="h-12 pl-11"/></div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => setFiltersOpen((value) => !value)} className="h-12"><SlidersHorizontal className="mr-2 h-4 w-4"/>Filters{activeFilters ? <span className="ml-2 rounded-full bg-[#a52b23] px-2 py-0.5 text-xs text-white">{activeFilters}</span> : null}</Button>
            <select aria-label="Sort quotes" value={sort} onChange={(event) => chooseSort(event.target.value)} className="h-12 rounded-md border border-[#d4d4d8] bg-white px-3 text-sm font-semibold"><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="value_desc">Highest value</option><option value="value_asc">Lowest value</option><option value="validity">Expiring first</option><option value="customer">Customer A–Z</option><option value="owner">Owner A–Z</option></select>
            <SavedViews page="quotes" filters={quoteFilters} defaults={QUOTE_FILTER_DEFAULTS} onApply={applyQuoteFilters} applyDefault={addressRead && !fromAddress} />
            {activeFilters || status !== 'all' || sort !== 'newest' ? <Button type="button" variant="ghost" onClick={resetFilters} className="h-12"><X className="mr-2 h-4 w-4"/>Reset</Button> : null}
          </div>
        </div>
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1 custom-scrollbar">
          {QUOTE_TABS.filter(([item]) => item === 'all' || status === item || Number(summary[item]?.count || 0) > 0 || ['draft', 'sent', 'confirmed', 'lost'].includes(item)).map(([item, label]) => { const count = item === 'all' ? Object.values(summary).reduce((sum: number, row: any) => sum + Number(row?.count || 0), 0) : Number(summary[item]?.count || 0); return <button key={item} type="button" aria-pressed={status === item} onClick={() => { setStatus(item); setPage(0); }} className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-4 py-3 sm:py-2 text-[11px] font-black uppercase tracking-wider transition ${status === item ? 'bg-[#18181b] text-white' : 'bg-[#f4f4f5] text-[#52525b] hover:bg-[#e4e4e7]'}`}>{label}{data ? <span className={`rounded-full px-1.5 text-[10px] ${status === item ? 'bg-white/20' : 'bg-white text-[var(--ink-4)]'}`}>{count.toLocaleString('en-IN')}</span> : null}</button>; })}
        </div>
        {filtersOpen ? <div className="mt-4 grid gap-3 rounded-xl border border-[#e4e4e7] bg-[#fafafa] p-4 md:grid-cols-2 xl:grid-cols-6">
          <label className="stack-1"><span className="text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">Customer contains</span><Input value={customerSearch} onChange={(event) => { setCustomerSearch(event.target.value); setPage(0); }} placeholder="Customer name or mobile"/></label>
          <label className="stack-1"><span className="text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">Owner contains</span><Input value={ownerSearch} onChange={(event) => { setOwnerSearch(event.target.value); setPage(0); }} placeholder="Sales user"/></label>
          <label className="stack-1"><span className="text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">Architect</span><select value={architectId} onChange={(event) => { setArchitectId(event.target.value); setPage(0); }} className="h-10 w-full rounded-md border border-[#d4d4d8] bg-white px-3 text-sm"><option value="all">All architects</option>{architects.map((architect: any) => <option key={architect.id} value={architect.id}>{architect.name}</option>)}</select></label>
          <label className="stack-1"><span className="text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">Quote type</span><select value={quoteType} onChange={(event) => { setQuoteType(event.target.value); setPage(0); }} className="h-10 w-full rounded-md border border-[#d4d4d8] bg-white px-3 text-sm"><option value="all">All quote types</option><option value="tile">Tile & Chemical</option><option value="cp_sanitary">CP & Sanitary</option></select></label>
          <label className="stack-1"><span className="text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">Created from</span><Input type="date" value={dateFrom} onChange={(event) => { setDateFrom(event.target.value); setPage(0); }}/></label>
          <label className="stack-1"><span className="text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">Created to</span><Input type="date" value={dateTo} onChange={(event) => { setDateTo(event.target.value); setPage(0); }}/></label>
        </div> : null}
      </section>

      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {sendError ? <QueryErrorBanner error={sendError} /> : null}

      <section className="overflow-hidden rounded-r5 border border-[#e4e4e7] bg-white shadow-xl shadow-slate-200/45">
        <div className="hidden grid-cols-[1.25fr_1fr_0.9fr_0.72fr_0.85fr_0.72fr_1fr] gap-4 border-b border-[var(--line)] bg-[var(--surface-2)] px-5 py-3 text-xs font-semibold uppercase tracking-[0.06em] text-[var(--ink-4)] lg:grid">
          <button onClick={() => chooseSort(sort === 'quote_asc' ? 'quote_desc' : 'quote_asc')} className="flex items-center gap-1 text-left">Quote <ArrowDownAZ className="h-3 w-3"/></button>
          <button onClick={() => chooseSort('customer')} className="text-left">Customer</button><button onClick={() => chooseSort('architect')} className="text-left">Architect</button><button onClick={() => chooseSort('status')} className="text-left">Status</button><button onClick={() => chooseSort('validity')} className="text-left">Validity</button><button onClick={() => chooseSort(sort === 'value_desc' ? 'value_asc' : 'value_desc')} className="text-right">Value</button><div className="text-right">Actions</div>
        </div>
        <div className="divide-y divide-[#e4e4e7]">
          {loading && !quotes.length ? <div role="status" aria-label="Loading quotes" className="stack-3 p-5"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div> : null}
          {!loading && !error && quotes.length === 0 ? <EmptyState icon={FileSpreadsheet} title="No quotes match these filters" description="Reset the filters or build a new quotation." action={activeFilters || status !== 'all' ? <Button type="button" variant="outline" onClick={resetFilters}>Reset filters</Button> : <Button asChild><Link href="/dashboard/quotes/new">New quote</Link></Button>} /> : null}
          {quotes.map((quote: any) => {
            const commercial = quote.commercial || {};
            const expires = quote.validUntil ? new Date(quote.validUntil) : null;
            const expired = expires ? expires.getTime() < Date.now() && !['confirmed', 'won', 'closed'].includes(quote.status) : false;
            return <article key={quote.id} className="grid gap-4 p-5 transition hover:bg-[#fffaf9] lg:grid-cols-[1.25fr_1fr_0.9fr_0.72fr_0.85fr_0.72fr_1fr] lg:items-center">
              <div><div className="flex flex-wrap items-center gap-2"><Link href={`/dashboard/quotes/${quote.id}`} className="text-lg font-black text-[#18181b] hover:text-[#a52b23]">{quote.quoteNumber}</Link><span className={`inline-flex rounded-full px-2 py-1 text-xs font-black uppercase tracking-wider ${quote.quoteType === 'tile' ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>{quote.quoteType === 'tile' ? 'Tile + Chemical' : 'CP + Sanitary'}</span></div><p className="mt-1 line-clamp-1 text-sm font-semibold text-[#52525b]">{quote.title || quote.projectName || 'Retail quotation'}</p><p className="mt-1 text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">{commercial.itemCount || 0} lines · {commercial.quantity || 0} units · {dateValue(quote.createdAt)}</p></div>
              <div><p className="font-bold text-[#18181b]"><CustomerLink id={quote.customer?.id} name={documentParty(quote, quote.customer).label} /></p><p className="mt-1 line-clamp-1 text-xs font-semibold text-[var(--ink-4)]">{[maskedMobile(quote.customer?.mobile), quote.customer?.city || quote.customer?.siteAddress || 'Site pending'].filter(Boolean).join(' · ')}</p></div>
              <div><p className="font-semibold text-[#18181b]">{quote.architectName || quote.architect?.name || '—'}</p><p className="mt-1 text-xs text-[var(--ink-4)]">{quote.owner?.name || 'Unassigned owner'}</p></div>
              <div><StatusPill tone={statusTone(quote.status)} className="capitalize">{String(quote.status || '').replaceAll('_', ' ')}</StatusPill></div>
              <div><p className={`flex items-center gap-1 text-sm font-bold ${expired ? 'text-red-700' : 'text-[#18181b]'}`}><CalendarClock className="h-4 w-4"/>{dateValue(quote.validUntil)}</p><p className="mt-1 text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">{expired ? 'Expired, review before use' : quote.sentAt ? `Sent ${dateValue(quote.sentAt)}` : 'Not sent'}</p></div>
              <div className="lg:text-right"><p className="text-xl font-black text-[#18181b]">{money(commercial.grandTotal ?? quote.commercialTotal)}</p><p className="mt-1 text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">incl. {money(commercial.taxAmount || 0)} tax</p></div>
              <div className="flex flex-wrap gap-2 lg:justify-end"><Button asChild variant="outline" size="sm"><Link href={`/dashboard/quotes/${quote.id}`}><Eye className="mr-1 h-4 w-4"/>View</Link></Button>{commercial.pricingReady ? <Button asChild variant="outline" size="sm"><a href={`/api/pdf/quote/${quote.id}`} target="_blank" rel="noreferrer"><Download className="mr-1 h-4 w-4"/>PDF</a></Button> : <Button asChild variant="outline" size="sm" className="border-amber-300 bg-amber-50 text-amber-900"><Link href={`/dashboard/quotes/${quote.id}?pdfError=commercial-pricing`}><ShieldCheck className="mr-1 h-4 w-4"/>Fix pricing</Link></Button>}{canSendQuote(quote) ? <Button disabled={(busyAction.isBusy() && !busyAction.isBusy(`send-${quote.id}`)) || !commercial.pricingReady} loading={busyAction.isBusy(`send-${quote.id}`)} onClick={() => { void busyAction.run(`send-${quote.id}`, async () => { await sendQuote({ variables: { id: quote.id } }); }).catch(() => undefined); }} variant="warning" size="sm"><Send className="mr-1 h-4 w-4"/>Send</Button> : null}</div>
            </article>;
          })}
        </div>
      </section>

      <div className="flex flex-col gap-3 rounded-r4 border border-[#e4e4e7] bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs font-semibold text-[#52525b]">Showing {quotes.length ? page * pageSize + 1 : 0}–{Math.min((page + 1) * pageSize, Number(result.total || 0))} of {Number(result.total || 0)} quotes</p>
        <div className="flex flex-wrap items-center gap-2"><label className="flex items-center gap-2 text-xs font-semibold text-[#52525b]">Rows<select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(0); }} className="h-9 rounded-md border border-[#d4d4d8] bg-white px-2"><option value={10}>10</option><option value={25}>25</option><option value={50}>50</option><option value={100}>100</option></select></label><Button variant="outline" disabled={page === 0 || loading} onClick={() => setPage((value) => Math.max(0, value - 1))}>Previous</Button><span className="min-w-20 text-center text-xs font-black">Page {Number(result.page || page + 1)}</span><Button variant="outline" disabled={!result.hasNext || loading} onClick={() => setPage((value) => value + 1)}>Next</Button></div>
      </div>
    </div>
  );
}
