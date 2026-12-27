'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { changedFilters, useFilterUrl, type FilterValues } from '@/hooks/use-filter-url';
import { SavedViews } from '@/components/saved-views';
import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useApolloClient, useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { useBusyAction } from '@/hooks/use-busy-action';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { describeApolloError } from '@/lib/apollo-errors';
import { AlertTriangle, ArrowUp, ChevronDown, Download, IndianRupee, PackageCheck, PackageOpen, Plus, Receipt, RefreshCw, Search, Truck, WalletCards, X } from 'lucide-react';
import { QueryErrorBanner } from '@/components/query-state';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { CustomerLink } from '@/components/customers/customer-link';
import { StatusPill, type StatusTone } from '@/components/ui/status-pill';
import { documentParty } from '@marble-park/pricing-contract/document-party';
import { CANCEL_ROLES, CancelOrderDialog } from './_components/cancel-order-dialog';
import { NextStepAction, reserveNowText, type FreeStockRow, type NextStep } from './_components/next-step';
import { dateText, money, qtyText } from './_components/order-format';
import { CashDueBoard } from '@/components/cash-orders/cash-due-board';
import { FilterChips, type ActiveFilter } from '@/components/filter-chips';
import { sheetCell } from '@/lib/csv';
import { tabKeys } from '@/lib/tab-keys';

const CONTROL_TOWER = gql`
  query SalesOrderControlTower($search: String, $fulfillmentStatus: String, $paymentMode: String, $range: String, $brand: String, $category: String, $locationId: String, $promisedRisk: String, $completeness: String, $sort: String, $cursor: String, $take: Float, $pageOnly: Boolean, $dateFrom: String, $dateTo: String, $salesOwnerId: String, $paymentStatus: String) {
    salesOrderControlTower(search: $search, fulfillmentStatus: $fulfillmentStatus, paymentMode: $paymentMode, range: $range, brand: $brand, category: $category, locationId: $locationId, promisedRisk: $promisedRisk, completeness: $completeness, sort: $sort, cursor: $cursor, take: $take, pageOnly: $pageOnly, dateFrom: $dateFrom, dateTo: $dateTo, salesOwnerId: $salesOwnerId, paymentStatus: $paymentStatus)
  }
`;
const FILTERS = gql`query OrderControlFilters { productCategories productBrands stockLocations(status: "active") orderBookOwners }`;
const ME = gql`query OrderBookMe { me { id role } }`;
const NEXT_STEPS = gql`query OrderBookNextSteps($orderIds: [ID!]!) { orderNextSteps(orderIds: $orderIds) }`;
// Waiting lines that could be filled from free stock right now, for the orders on screen (one query).
const FREE_STOCK = gql`query OrderBookFreeStock($salesOrderIds: [ID!], $take: Int) { waitingOrdersWithFreeStock(salesOrderIds: $salesOrderIds, take: $take) }`;
const RERUN = gql`mutation OrderBookRerun($salesOrderId: ID) { rerunStockAllocation(salesOrderId: $salesOrderId) }`;
// Re-running the allocation for every item: owner and admin only (the API checks the right too).
const RERUN_ROLES = ['admin', 'owner'];
// The same roles the server lets create an order.
const CREATE_ROLES = ['admin', 'owner', 'sales_manager', 'office_staff'];

function qty(value: number) {
  return Math.round(Number(value || 0)).toLocaleString('en-IN');
}

const RANGE_LABELS: Record<string, string> = { all: 'All dates', today: 'Today', week: 'Last 7 days', month: 'Last 30 days' };
const PAID_LABELS: Record<string, string> = { paid: 'Cash: fully paid', part_paid: 'Cash: part paid', unpaid: 'Cash: nothing received' };
const PROMISE_LABELS: Record<string, string> = { overdue: 'Promise date passed', due_7: 'Promise due in 7 days', missing: 'No promise date' };
const PRICING_LABELS: Record<string, string> = { unpriced: 'Any pricing gap', missing_mrp: 'MRP not confirmed', missing_nrp: 'NRP missing' };
const SELECT_CLASS = 'h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold';
/** "8 Dec 2026" for a "2026-12-08" date-input value. */
function dateLabel(value: string) {
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Orders asked for per page. Later pages come in as the list is scrolled to its end.
const PAGE_SIZE = 25;

/** When the order was placed, for the Placed column: "4:35 pm" and "Today", "Yesterday" or "12 days ago". */
function placedAge(value: unknown) {
  if (!value) return { time: '', age: '' };
  const date = new Date(value as any);
  if (Number.isNaN(date.getTime())) return { time: '', age: '' };
  const time = date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).replace(/\s?(am|pm)/i, (match) => ` ${match.trim().toLowerCase()}`);
  const day = (at: Date) => at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const days = Math.round((Date.parse(day(new Date())) - Date.parse(day(date))) / 86400000);
  const age = days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : `${days.toLocaleString('en-IN')} days ago`;
  return { time, age };
}

function statusLabel(value: string) {
  return String(value || 'open').replaceAll('_', ' ');
}

function statusTone(value: string): StatusTone {
  const status = String(value || '').toLowerCase();
  if (status === 'cancelled') return 'danger';
  if (status === 'delivered' || status === 'dispatched') return 'success';
  if (status === 'pending_inward') return 'warning';
  if (status === 'partial_dispatch' || status === 'partial_ready' || status === 'ready_to_pick') return 'info';
  return 'neutral';
}

// Each order sits in exactly one of these tabs (its status pill); "Left to dispatch" is every order
// with anything still to go out, so it overlaps the first four on purpose.
const statusFilters: Array<[string, string, string]> = [
  ['all', 'All orders', 'Every order matching the other filters'],
  ['ready_to_pick', 'Ready to pick', 'Everything still to send is in stock and held for the order'],
  ['partial_ready', 'Part ready', 'Some is held for the order, the rest is waiting for stock'],
  ['pending_inward', 'Pending inward', 'Nothing held yet: waiting for stock to come in'],
  ['partial_dispatch', 'Partially dispatched', 'Some has gone out, some is still to send'],
  ['left_to_dispatch', 'Left to dispatch', 'Anything still to send (the four tabs before, together)'],
  ['dispatched', 'Dispatched', 'Everything has gone out, not all delivered yet'],
  ['delivered', 'Delivered', 'Everything delivered'],
  ['cancelled', 'Cancelled', 'Cancelled orders'],
];

/** Every filter on the order book, as it goes in the page address and in a saved view. */
const ORDER_FILTER_DEFAULTS: FilterValues = {
  search: '', status: 'all', range: 'all', from: '', to: '', payment: '', paid: '', owner: '',
  brand: '', category: '', location: '', promise: '', pricing: '', sort: 'newest',
};

export default function OrdersPage() {
  const [filters, setFilters] = useState<FilterValues>(ORDER_FILTER_DEFAULTS);
  const setFilter = (patch: FilterValues) => setFilters((current) => ({ ...current, ...patch }));
  const { fromAddress, ready: addressRead } = useFilterUrl(filters, ORDER_FILTER_DEFAULTS, setFilters);
  const { search, status: fulfillmentStatus, range, from: dateFrom, to: dateTo, payment: paymentMode, paid: paymentStatus, owner: salesOwnerId, brand, category, location: locationId, promise: promisedRisk, pricing: completeness, sort } = filters;
  // "book" = the whole order book; "due" = cash orders with money still due (Payment due).
  const [view, setView] = useState<'book' | 'due'>('book');
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('view') === 'due') setView('due');
  }, []);
  const chooseView = (next: 'book' | 'due') => {
    setView(next);
    const url = new URL(window.location.href);
    if (next === 'due') url.searchParams.set('view', 'due'); else url.searchParams.delete('view');
    window.history.replaceState(null, '', url.toString());
  };
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // Typing waits a moment before asking the server, so each key press is not its own request.
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const towerVariables = useMemo(() => ({ search: debouncedSearch || undefined, fulfillmentStatus, paymentMode: paymentMode || undefined, paymentStatus: paymentStatus || undefined, salesOwnerId: salesOwnerId || undefined, range, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined, brand: brand || undefined, category: category || undefined, locationId: locationId || undefined, promisedRisk: promisedRisk || undefined, completeness: completeness || undefined, sort, take: PAGE_SIZE }), [debouncedSearch, fulfillmentStatus, paymentMode, paymentStatus, salesOwnerId, range, dateFrom, dateTo, brand, category, locationId, promisedRisk, completeness, sort]);
  const { data, loading, error, refetch } = useQuery(CONTROL_TOWER, {
    variables: towerVariables,
    notifyOnNetworkStatusChange: true,
    // Wait until filters from the page address are read, so the first request is the right one.
    skip: view === 'due' || !addressRead,
  });
  const { data: filterData, error: filterError } = useQuery(FILTERS, { skip: view === 'due' });
  const { data: meData } = useQuery(ME);
  const role = String(meData?.me?.role || '');
  const canCancel = CANCEL_ROLES.includes(role);
  const canRerun = RERUN_ROLES.includes(role);
  const busy = useBusyAction();
  const [cancelling, setCancelling] = useState<any>(null);
  const [notice, setNotice] = useState('');
  const [noticeHref, setNoticeHref] = useState('');
  const [confirmingRerun, setConfirmingRerun] = useState(false);
  const [runAllocation] = useMutation(RERUN);
  const apollo = useApolloClient();
  // One next step per order, read from the server for the orders on screen.
  const [steps, setStepsState] = useState<Record<string, NextStep>>({});
  const asked = useRef(new Set<string>());
  const setSteps = (next: Record<string, NextStep> | ((current: Record<string, NextStep>) => Record<string, NextStep>)) => {
    // Clearing the steps (after an action) lets every order on screen ask again.
    if (typeof next === 'object' && !Object.keys(next).length) asked.current.clear();
    setStepsState(next);
  };
  // Page one (with the totals) comes from the query above. Later pages are asked for directly, rows only,
  // each after the cursor of the page before it, and kept here. A new page one (filters changed, or a
  // refetch after an action) starts the list again: pages kept for an older page one are not shown.
  const firstPage = view === 'due' ? null : data?.salesOrderControlTower || null;
  const latestFirstPage = useRef<any>(null);
  latestFirstPage.current = firstPage;
  const [more, setMore] = useState<{ base: any; items: any[]; nextCursor: string | null }>({ base: null, items: [], nextCursor: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
  const fetchingMore = useRef(false);
  const moreIsCurrent = Boolean(firstPage) && more.base === firstPage;
  const nextCursor: string | null = moreIsCurrent ? more.nextCursor : (firstPage?.nextCursor || null);
  const items = useMemo<any[]>(() => {
    const rows = [...(firstPage?.items || []), ...(moreIsCurrent ? more.items : [])];
    const seen = new Set<string>();
    return rows.filter((row: any) => (seen.has(row.id) ? false : (seen.add(row.id), true)));
  }, [firstPage, moreIsCurrent, more.items]);
  const loadMore = useCallback(async () => {
    const base = latestFirstPage.current;
    if (!base || !nextCursor || fetchingMore.current) return;
    fetchingMore.current = true; setLoadingMore(true); setMoreError('');
    try {
      const result = await apollo.query({ query: CONTROL_TOWER, variables: { ...towerVariables, cursor: nextCursor, pageOnly: true }, fetchPolicy: 'no-cache' });
      const page = result.data?.salesOrderControlTower || {};
      // Filters changed while this page was on its way: it belongs to the old list, drop it.
      if (latestFirstPage.current !== base) return;
      setMore((current) => {
        const prior = current.base === base ? current.items : [];
        return { base, items: [...prior, ...(page.items || [])], nextCursor: page.nextCursor || null };
      });
    } catch (failure) {
      setMoreError(describeApolloError(failure, 'SalesOrderControlTower').message);
    } finally {
      fetchingMore.current = false; setLoadingMore(false);
    }
  }, [apollo, nextCursor, towerVariables]);
  // The next page loads by itself when the end of the list comes into view; the button stays for keyboards.
  const listEnd = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = listEnd.current;
    if (!node || !nextCursor || moreError || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) void loadMore(); }, { rootMargin: '600px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [nextCursor, moreError, loadMore]);
  const onScreenIds = useMemo(() => Array.from(new Set(items.map((row: any) => String(row.id || '')).filter(Boolean))).sort(), [items]);
  const { data: freeData, refetch: refetchFree } = useQuery(FREE_STOCK, { variables: { salesOrderIds: onScreenIds, take: 200 }, skip: !onScreenIds.length, errorPolicy: 'ignore', fetchPolicy: 'cache-and-network' });
  const freeRows: FreeStockRow[] = Array.isArray(freeData?.waitingOrdersWithFreeStock) ? freeData.waitingOrdersWithFreeStock : [];
  const [reserving, setReserving] = useState('');
  const runFill = (salesOrderId?: string) => busy.run('rerun-allocation', async () => {
    setNotice(''); setNoticeHref(''); setReserving(salesOrderId || '*');
    try {
      const result = (await runAllocation({ variables: { salesOrderId: salesOrderId || undefined } })).data?.rerunStockAllocation;
      const filled: any[] = Array.isArray(result?.filled) ? result.filled : [];
      const part = (row: any) => `${Number(Number(row.quantity || 0).toFixed(2)).toLocaleString('en-IN')} ${String(row.unit || '').toLowerCase() === 'box' ? 'Box' : String(row.unit || 'pc').toLowerCase()} of ${row.sku} for ${row.orderNumber}`;
      setNotice(filled.length
        ? `Stock allocation re-run: reserved ${filled.slice(0, 8).map(part).join('; ')}${filled.length > 8 ? ` and ${filled.length - 8} more` : ''}. ${Number(result?.checkedProducts || 0)} item${Number(result?.checkedProducts || 0) === 1 ? '' : 's'} checked.`
        : `Stock allocation re-run: nothing could be reserved right now. ${Number(result?.checkedProducts || 0)} item${Number(result?.checkedProducts || 0) === 1 ? '' : 's'} checked.`);
      setSteps({});
      await Promise.all([refetch(), refetchFree().catch(() => undefined)]);
    } catch (failure) {
      setNotice(describeApolloError(failure, 'OrderBookRerun').message);
    } finally {
      setReserving(''); setConfirmingRerun(false);
    }
  });
  const tower = firstPage || { items: [], summary: {}, total: 0 };

  // Next steps for the orders on screen that were not asked for yet (the API takes up to 100 at a time).
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const missing: string[] = items.map((row: any) => row.id).filter((orderId: string) => orderId && !asked.current.has(orderId));
    if (!missing.length) return;
    missing.forEach((orderId) => asked.current.add(orderId));
    (async () => {
      for (let index = 0; index < missing.length; index += 100) {
        try {
          const result = await apollo.query({ query: NEXT_STEPS, variables: { orderIds: missing.slice(index, index + 100) }, fetchPolicy: 'network-only' });
          if (!mounted.current) return;
          const rows: NextStep[] = result.data?.orderNextSteps || [];
          setStepsState((current) => ({ ...current, ...Object.fromEntries(rows.map((row) => [row.salesOrderId, row])) }));
        } catch {
          // Ask again the next time these orders are on screen.
          missing.slice(index).forEach((orderId) => asked.current.delete(orderId));
          return;
        }
      }
    })();
  }, [items, apollo]);

  const summary = tower.summary || {};
  const brands: string[] = [...(filterData?.productBrands || [])].filter(Boolean).sort();
  const categories: string[] = [...(filterData?.productCategories || [])].filter(Boolean).sort();
  const locations: any[] = (filterData?.stockLocations || []).filter((row: any) => row.code !== 'IN-TRANSIT');
  // A filter change asks for a new page one; the pages kept for the old one stop showing by themselves.
  const resetPage = (next: () => void) => { setMoreError(''); next(); };
  const owners: any[] = Array.isArray(filterData?.orderBookOwners) ? filterData.orderBookOwners : [];
  const clearAll = () => { setMoreError(''); setFilters({ ...ORDER_FILTER_DEFAULTS }); };
  const pick = (patch: FilterValues) => resetPage(() => setFilter(patch));
  const statusName = (value: string) => statusFilters.find(([key]) => key === value)?.[1] || value;
  const activeFilters: ActiveFilter[] = [
    search ? { key: 'search', label: `Search: ${search}`, onRemove: () => pick({ search: '' }) } : null,
    fulfillmentStatus !== 'all' ? { key: 'status', label: statusName(fulfillmentStatus), onRemove: () => pick({ status: 'all' }) } : null,
    range !== 'all' ? { key: 'range', label: RANGE_LABELS[range] || range, onRemove: () => pick({ range: 'all' }) } : null,
    dateFrom || dateTo ? { key: 'dates', label: `Placed ${dateFrom ? `from ${dateLabel(dateFrom)}` : ''}${dateFrom && dateTo ? ' ' : ''}${dateTo ? `to ${dateLabel(dateTo)}` : ''}`, onRemove: () => pick({ from: '', to: '' }) } : null,
    paymentMode ? { key: 'payment', label: paymentMode === 'cash' ? 'Cash orders' : 'Credit orders', onRemove: () => pick({ payment: '', paid: '' }) } : null,
    paymentStatus ? { key: 'paid', label: PAID_LABELS[paymentStatus] || paymentStatus, onRemove: () => pick({ paid: '' }) } : null,
    salesOwnerId ? { key: 'owner', label: `Salesperson: ${owners.find((row) => row.id === salesOwnerId)?.name || 'selected'}`, onRemove: () => pick({ owner: '' }) } : null,
    brand ? { key: 'brand', label: `Brand: ${brand}`, onRemove: () => pick({ brand: '' }) } : null,
    category ? { key: 'category', label: `Category: ${category}`, onRemove: () => pick({ category: '' }) } : null,
    locationId ? { key: 'location', label: `Location: ${locations.find((row) => row.id === locationId)?.name || 'selected'}`, onRemove: () => pick({ location: '' }) } : null,
    promisedRisk ? { key: 'promise', label: PROMISE_LABELS[promisedRisk] || promisedRisk, onRemove: () => pick({ promise: '' }) } : null,
    completeness ? { key: 'pricing', label: PRICING_LABELS[completeness] || completeness, onRemove: () => pick({ pricing: '' }) } : null,
  ].filter(Boolean) as ActiveFilter[];
  const tabCount = (key: string) => {
    const counts = summary.statusCounts || {};
    return counts[key] === undefined ? null : Number(counts[key] || 0);
  };
  // CSV of every order matching the filters (not only the rows loaded), read page by page, rows only.
  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    let rows: any[] = [];
    try {
      let after: string | null = null;
      do {
        const result: any = await apollo.query({ query: CONTROL_TOWER, variables: { ...towerVariables, take: 100, cursor: after || undefined, pageOnly: true }, fetchPolicy: 'no-cache' });
        const page = result.data?.salesOrderControlTower || {};
        rows = rows.concat(page.items || []);
        after = page.nextCursor || null;
      } while (after && rows.length < 5000);
    } catch (failure) {
      setNotice(`The CSV could not be made: ${describeApolloError(failure, 'SalesOrderControlTower').message}`);
      setExporting(false);
      return;
    }
    setExporting(false);
    const csv = [['Order','Placed on','Customer','Salesperson','Status','Payment','Payment status','Total','Received','Due','Promise date','Left to dispatch','Waiting for stock'], ...rows.map((row: any) => [row.orderNumber,dateText(row.createdAt),documentParty(row, row.customer).label,row.owner?.name || '',statusLabel(row.fulfillmentStatus),row.paymentMode,row.moneyTracked === false ? '' : statusLabel(row.paymentStatus),row.totalAmount,row.moneyTracked === false ? '' : row.receivedAmount ?? row.advanceAmount,row.moneyTracked === false ? '' : row.balanceDue ?? '',row.promisedDate ? dateText(row.promisedDate) : '',row.quantityText?.leftToDispatch,row.quantityText?.waiting])].map((line) => line.map(sheetCell).join(',')).join('\n');
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); link.download = `marble-park-orders-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(link.href);
  };

  return (
    <div className="stack-6 pb-10">
      {error || filterError ? <QueryErrorBanner error={(error || filterError)!} onRetry={() => refetch()} /> : null}
      {notice ? <div role="status" className="flex items-start justify-between gap-3 rounded-r4 border border-[var(--line)] bg-[var(--success-bg)] px-4 py-3 text-sm font-semibold text-[var(--success)]"><span>{notice}{noticeHref ? <> <a href={noticeHref} className="underline">Open customer account</a></> : null}</span><button type="button" onClick={() => { setNotice(''); setNoticeHref(''); }} className="text-xs underline">Close</button></div> : null}
      <CancelOrderDialog
        order={cancelling}
        onClose={() => setCancelling(null)}
        onDone={async (result) => {
          setNotice(result.notice); setNoticeHref(result.href);
          setSteps({});
          await refetch();
        }}
      />
      <ConfirmDialog
        open={confirmingRerun}
        onOpenChange={setConfirmingRerun}
        title="Re-run stock allocation?"
        description="Checks every item that has orders waiting and reserves any free stock to them, the order the goods were bought for first, then orders owed stock, then the earliest promise date. Stock already reserved is not moved."
        confirmLabel="Re-run allocation"
        cancelLabel="Not now"
        busy={busy.isBusy('rerun-allocation')}
        onConfirm={() => runFill()}
      />
      <section className="mp-page-header">
        <div className="contents">
          <div className="min-w-0">
            <p className="mp-eyebrow">Orders</p>
            <h1 className="mp-page-title">Orders, stock and what is left to send</h1>
            <p className="mp-page-sub">See what is ready, what has been sent and what is still waiting for stock.</p>
          </div>
          <div className="mp-page-actions text-xs font-semibold text-[var(--ink-4)]">
            {CREATE_ROLES.includes(role) ? <Button asChild><Link href="/dashboard/orders/new"><Plus className="mr-2 h-4 w-4"/>Direct order</Link></Button> : null}
            {canRerun ? <Button type="button" variant="outline" disabled={busy.isBusy()} loading={reserving === '*'} onClick={() => setConfirmingRerun(true)}><RefreshCw className="mr-2 h-4 w-4" />Re-run stock allocation</Button> : null}
            {view === 'book' ? <span className="rounded-full bg-[var(--brand-50)] px-3 py-2">{Number(tower.total || 0).toLocaleString('en-IN')} matching orders</span> : null}
            <span className="rounded-full bg-emerald-50 px-3 py-2 text-emerald-800">Live stock lifecycle</span>
          </div>
        </div>
      </section>

      <div className="flex gap-1 border-b border-[var(--line)]" role="tablist" onKeyDown={tabKeys} aria-label="Order book view">
        {([['book', 'Order book'], ['due', 'Payment due · cash orders']] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => chooseView(key)} className={`min-h-11 shrink-0 border-b-2 px-4 py-2 text-sm font-bold transition ${view === key ? 'border-[var(--brand-700)] text-[var(--brand-700)]' : 'border-transparent text-[var(--ink-4)] hover:text-[var(--ink)]'}`}>{key === 'due' ? <WalletCards className="mr-1.5 inline h-4 w-4" aria-hidden="true" /> : null}{label}</button>)}
      </div>

      {view === 'due' ? <CashDueBoard variant="orders" /> : <>
      <section className="mp-card stack-3 rounded-r5 border border-[var(--line)] p-3 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="relative min-w-[16rem] flex-1">
            <Search className="absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[var(--ink-5)]" aria-hidden="true" />
            <input type="search" value={search} onChange={(event) => pick({ search: event.target.value })} placeholder="Search order or quote no., customer, mobile, GSTIN, SKU or brand" aria-label="Search orders" className="h-12 w-full rounded-2xl border border-[var(--line)] bg-[var(--surface)] pl-12 pr-10 text-sm font-semibold text-[var(--ink)] outline-hidden focus:border-[var(--brand-500)] focus:ring-4 focus:ring-[var(--ring)]" />
            {search ? <button type="button" onClick={() => pick({ search: '' })} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-1 text-[var(--ink-4)] hover:bg-[var(--muted)]"><X className="h-4 w-4" /></button> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {Object.entries(RANGE_LABELS).map(([value, label]) => <button key={value} type="button" aria-pressed={range === value} onClick={() => pick({ range: value })} className={`rounded-xl px-3 py-2 text-xs font-black uppercase tracking-wider ${range === value ? 'bg-[var(--ink)] text-[var(--surface)]' : 'bg-[var(--muted)] text-[var(--ink-3)]'}`}>{label}</button>)}
            <span className="mx-1 hidden h-8 w-px bg-[var(--line)] sm:block" />
            {[['', 'All payment'], ['cash', 'Cash'], ['credit', 'Credit']].map(([value, label]) => <button key={label} type="button" aria-pressed={paymentMode === value} onClick={() => pick({ payment: value, ...(value === 'credit' ? { paid: '' } : {}) })} className={`rounded-xl px-3 py-2 text-xs font-black uppercase tracking-wider ${paymentMode === value ? 'bg-[var(--brand-600)] text-white' : 'bg-[var(--muted)] text-[var(--ink-3)]'}`}>{label}</button>)}
          </div>
        </div>
        <div className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-6">
          <label className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-xs font-black uppercase tracking-wider text-[var(--ink-4)]">From<input type="date" value={dateFrom} max={dateTo || undefined} onChange={(event) => pick({ from: event.target.value })} aria-label="Placed on or after" className="h-11 min-w-0 flex-1 bg-transparent text-sm font-bold normal-case tracking-normal text-[var(--ink)] outline-hidden" /></label>
          <label className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-xs font-black uppercase tracking-wider text-[var(--ink-4)]">To<input type="date" value={dateTo} min={dateFrom || undefined} onChange={(event) => pick({ to: event.target.value })} aria-label="Placed on or before" className="h-11 min-w-0 flex-1 bg-transparent text-sm font-bold normal-case tracking-normal text-[var(--ink)] outline-hidden" /></label>
          {owners.length ? <select value={salesOwnerId} onChange={(event) => pick({ owner: event.target.value })} aria-label="Filter orders by salesperson" className={SELECT_CLASS}><option value="">All salespeople</option>{owners.map((row) => <option key={row.id} value={row.id}>{row.name}{row.active === false ? ' (inactive)' : ''} · {row.orders}</option>)}</select> : null}
          {paymentMode !== 'credit' ? <select value={paymentStatus} onChange={(event) => pick({ paid: event.target.value, ...(event.target.value ? { payment: 'cash' } : {}) })} aria-label="Filter cash orders by money received" className={SELECT_CLASS}><option value="">Any money received</option>{Object.entries(PAID_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select> : null}
          <select value={brand} onChange={(event) => pick({ brand: event.target.value })} aria-label="Filter orders by brand" className={SELECT_CLASS}><option value="">All brands</option>{brands.map((value) => <option key={value}>{value}</option>)}</select>
          <select value={category} onChange={(event) => pick({ category: event.target.value })} aria-label="Filter orders by category" className={SELECT_CLASS}><option value="">All categories</option>{categories.map((value) => <option key={value}>{value}</option>)}</select>
          <select value={locationId} onChange={(event) => pick({ location: event.target.value })} aria-label="Filter orders by stock location" className={SELECT_CLASS}><option value="">All locations</option>{locations.map((row) => <option key={row.id} value={row.id}>{row.name || row.code}</option>)}</select>
          <select value={promisedRisk} onChange={(event) => pick({ promise: event.target.value })} aria-label="Filter promise risk" className={SELECT_CLASS}><option value="">All promise dates</option>{Object.entries(PROMISE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <select value={completeness} onChange={(event) => pick({ pricing: event.target.value })} aria-label="Filter commercial completeness" className={SELECT_CLASS}><option value="">All pricing</option>{Object.entries(PRICING_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <select value={sort} onChange={(event) => pick({ sort: event.target.value })} aria-label="Sort orders" className={SELECT_CLASS}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="promise">Promise date, soonest first</option><option value="value_desc">Value, high to low</option><option value="value_asc">Value, low to high</option></select>
          <SavedViews page="orders" filters={filters} defaults={ORDER_FILTER_DEFAULTS} onApply={(next) => { setMoreError(''); setFilters(next); }} applyDefault={addressRead && !fromAddress} />
          <button type="button" title="Download every order matching these filters" onClick={() => void exportCsv()} disabled={exporting} aria-busy={exporting || undefined} className="inline-flex h-11 min-w-0 items-center justify-center rounded-xl border border-[var(--line)] text-xs font-black uppercase disabled:opacity-50"><Download className="mr-1 h-4 w-4" />{exporting ? 'Preparing CSV…' : 'CSV'}</button>
        </div>
        <FilterChips filters={activeFilters} onClearAll={clearAll} resultText={firstPage ? `${Number(tower.total || 0).toLocaleString('en-IN')} matching order${Number(tower.total || 0) === 1 ? '' : 's'}` : undefined} />
      </section>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-8">
        {[
          [Receipt, 'Order book', qty(summary.orders), 'orders', ''],
          [IndianRupee, 'Total value', money(summary.totalValue), Number(summary.cancelledOrders) > 0 ? `without ${summary.cancelledOrders} cancelled` : 'commercial', ''],
          [WalletCards, 'Balance due', money(summary.balanceValue), Number(summary.creditOnlyValue) > 0 ? 'without credit orders' : 'after payments', ''],
          [PackageCheck, 'Ready to pick', summary.unitText?.readyToPick ?? qty(summary.readyToPickQty), 'in each unit', 'ready_to_pick'],
          [Truck, 'Left to dispatch', summary.unitText?.leftToDispatch ?? qty(summary.leftToDispatchQty), 'in each unit', 'left_to_dispatch'],
          [PackageOpen, 'Pending inward', summary.unitText?.pendingInward ?? qty(summary.pendingInwardQty), 'in each unit', 'pending_inward'],
          [AlertTriangle, 'Promise risk', qty(Number(summary.overdueOrders || 0) + Number(summary.dueSoonOrders || 0)), 'overdue / due soon', 'promise'],
          [AlertTriangle, 'Pricing gaps', qty(summary.unpricedOrders), 'orders', 'unpriced'],
        ].map(([Icon, label, value, caption, action]: any) => <button type="button" onClick={() => action === 'promise' ? pick({ promise: 'overdue' }) : action === 'unpriced' ? pick({ pricing: 'unpriced' }) : action ? pick({ status: action }) : undefined} key={label} className="mp-card rounded-r5 border border-[var(--line)] p-4 text-left shadow-xs transition hover:border-[var(--brand-300)]"><Icon className="h-5 w-5 text-[var(--brand-600)]" /><p className="mt-4 break-words text-xl font-black leading-tight text-[var(--ink)]">{loading && !items.length ? '...' : value}</p><p className="mt-1 text-xs font-black uppercase tracking-[0.14em] text-[var(--ink-4)]">{label}</p><p className="mt-1 text-xs font-semibold text-[var(--ink-5)]">{caption}</p></button>)}
      </section>

      <section className="mp-card rounded-r5 border border-[var(--line)] p-3 shadow-xs">
        <div className="flex items-center gap-2 overflow-x-auto pb-2 custom-scrollbar">
          {statusFilters.map(([value, label, hint]) => { const count = tabCount(value); return <button key={value} type="button" title={hint} aria-pressed={fulfillmentStatus === value} onClick={() => pick({ status: value })} className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-black uppercase tracking-wider ${fulfillmentStatus === value ? 'bg-[var(--ink)] text-[var(--surface)]' : 'bg-[var(--muted)] text-[var(--ink-3)]'}`}>{label}{count !== null ? <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${fulfillmentStatus === value ? 'bg-[var(--surface)]/20' : 'bg-[var(--surface)] text-[var(--ink-4)]'}`}>{count.toLocaleString('en-IN')}</span> : null}</button>; })}
        </div>
      </section>

      <section className="overflow-hidden rounded-r5 border border-[var(--line)] bg-[var(--surface)] shadow-md-soft">
        <div className="hidden grid-cols-[1.1fr_0.55fr_1fr_1fr_0.8fr_1fr] gap-4 border-b border-[var(--line)] bg-[var(--muted)] px-5 py-4 text-xs font-black uppercase tracking-[0.16em] text-[var(--ink-4)] lg:grid">
          <div>Order / customer</div><div>Placed on</div><div>Fulfilment</div><div>Payment</div><div className="text-right">Value</div><div>Documents</div>
        </div>
        <div className="divide-y divide-[var(--line)]">
          {loading && !items.length ? <div role="status" aria-label="Loading orders" className="stack-3 p-5"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div> : null}
          {!loading && !error && !items.length ? <EmptyState icon={Receipt} title="No orders match this view" description="Change the search or status filter to see another part of the order book." /> : null}
          {items.map((order: any) => {
            const quantities = order.quantities || {};
            const docs = order.documents || {};
            const orderPdf = docs.salesOrderPdf?.url || docs.salesOrderPdfUrl || `/api/pdf/order/${order.id}`;
            const texts = order.quantityText || {};
            const orderLines: any[] = order.lines || [];
            const linesReady = orderLines.filter((line: any) => Number(line.readyQuantity || 0) > 0).length;
            const linesDone = orderLines.filter((line: any) => Number(line.dispatchedQuantity || 0) >= Number(line.orderedQuantity || 0) && Number(line.orderedQuantity || 0) > 0).length;
            const reserveText = reserveNowText(freeRows, order.id);
            const placed = placedAge(order.createdAt);
            return <article key={order.id} className="p-5 [content-visibility:auto] [contain-intrinsic-size:auto_220px]">
              <div className="grid gap-5 lg:grid-cols-[1.1fr_0.55fr_1fr_1fr_0.8fr_1fr] lg:items-center">
              <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Link href={`/dashboard/orders/${order.id}`} className="text-lg font-black text-[var(--ink)] hover:underline">{order.orderNumber}</Link><StatusPill tone={statusTone(order.fulfillmentStatus)} className="capitalize">{statusLabel(order.fulfillmentStatus)}</StatusPill></div>{order.quoteId ? <Link href={`/dashboard/quotes/${order.quoteId}`} className="block truncate py-1 text-xs font-bold text-[var(--brand-700)] hover:underline">Quote {order.quoteNumber || order.quoteId}</Link> : <p className="mt-1 text-xs font-bold text-[var(--brand-700)]">Direct sales order</p>}<p className="mt-2 truncate text-sm font-black text-[var(--ink)]"><CustomerLink id={order.customer?.id} name={documentParty(order, order.customer).label} /></p><p className="text-xs font-semibold text-[var(--ink-4)]">{order.owner?.name || 'Sales user'} · {order.lines?.length || 0} line(s)</p></div>
              <div className="text-xs font-bold text-[var(--ink-4)]"><p className="text-xs font-black uppercase tracking-wider text-[var(--ink-5)] lg:hidden">Placed on</p><p className="text-sm font-black text-[var(--ink)]"><time dateTime={order.createdAt ? new Date(order.createdAt).toISOString() : undefined}>{dateText(order.createdAt) || 'Not recorded'}</time></p>{placed.time ? <p className="mt-0.5">{placed.time} · {placed.age}</p> : null}</div>
              <div className="stack-2 text-xs font-bold text-[var(--ink-3)]"><div className="flex justify-between gap-3"><span>Ready</span><span className="text-right text-emerald-700">{texts.ready || '0'}</span></div><div className="flex justify-between gap-3"><span>Waiting</span><span className="text-right text-amber-800">{texts.waiting || '0'}</span></div><div className="flex justify-between gap-3"><span>Left to dispatch</span><span className="text-right text-[var(--brand-700)]">{texts.leftToDispatch || '0'}</span></div><div className="h-1.5 overflow-hidden rounded-full bg-[var(--muted)]"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${orderLines.length ? Math.min(100, (linesDone / orderLines.length) * 100) : 0}%` }} /></div><p className="text-xs uppercase tracking-wider text-[var(--ink-5)]">{texts.dispatched || '0'} of {texts.ordered || '0'} sent · {linesReady} of {orderLines.length} line{orderLines.length === 1 ? '' : 's'} ready</p></div>
              <div><span className={`inline-flex rounded-full px-3 py-1.5 text-xs font-black uppercase tracking-wider ${order.paymentMode === 'cash' ? 'bg-emerald-50 text-emerald-800' : 'bg-blue-50 text-blue-800'}`}>{order.moneyTracked === false ? 'On credit' : order.fulfillmentStatus === 'cancelled' ? statusLabel(order.paymentMode) : `${statusLabel(order.paymentMode)} · ${statusLabel(order.paymentStatus)}`}</span>{order.moneyTracked === false ? null : <p className="mt-2 text-xs font-bold text-[var(--ink-4)]">Received {money(order.receivedAmount ?? order.advanceAmount)}</p>}<p className="mt-1 text-xs font-bold text-[var(--ink-4)]">{order.paymentTerms || 'Terms not recorded'}</p></div>
              <div className="text-left lg:text-right"><p className="text-xl font-black text-[var(--ink)]">{money(order.totalAmount)}</p>{order.moneyTracked === false ? null : <p className={`mt-1 text-xs font-semibold ${Number(order.balanceDue ?? 0) > 0 && order.paymentMode === 'cash' ? 'font-black text-[var(--danger-fg)]' : 'text-[var(--ink-4)]'}`}>Due {money(order.balanceDue ?? Math.max(0, Number(order.totalAmount || 0) - Number(order.advanceAmount || 0)))}</p>}<p className="mt-1 text-xs font-bold uppercase tracking-wider text-[var(--ink-5)]">{order.promisedDate ? `Promise ${new Date(order.promisedDate).toLocaleDateString('en-IN')}` : 'No promise date'}</p></div>
              <div className="flex flex-col items-start gap-2"><NextStepAction step={steps[order.id]} reserve={reserveText ? { text: reserveText, busy: reserving === order.id, disabled: busy.isBusy(), onClick: () => runFill(order.id) } : null} /><div className="flex flex-wrap gap-2"><Link href={`/dashboard/orders/${order.id}`} className="inline-flex min-h-9 items-center rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-black uppercase">Open order</Link><a href={orderPdf} target="_blank" rel="noreferrer" className="inline-flex items-center rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-black uppercase"><Download className="mr-1.5 h-3.5 w-3.5" /> PDF</a><button type="button" aria-expanded={Boolean(expanded[order.id])} onClick={() => setExpanded((current) => ({ ...current, [order.id]: !current[order.id] }))} className="inline-flex items-center rounded-xl bg-[var(--muted)] px-3 py-2 text-xs font-black uppercase">Details<ChevronDown className={`ml-1 h-4 w-4 ${expanded[order.id] ? 'rotate-180' : ''}`} /></button>{canCancel && order.status !== 'cancelled' && Number(quantities.dispatched || 0) <= Number(quantities.returned || 0) ? <button type="button" disabled={busy.isBusy()} onClick={() => setCancelling(order)} className="inline-flex min-h-9 items-center rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-black uppercase text-[var(--danger)] disabled:opacity-50">Cancel order</button> : null}</div></div>
              </div>
              {expanded[order.id] ? <div className="mt-4 grid gap-2 border-t border-[var(--line)] pt-4 md:grid-cols-2 xl:grid-cols-3">{(order.lines || []).map((line: any) => <div key={line.id} className="rounded-xl bg-[var(--muted)] p-3"><div className="flex justify-between gap-3"><p className="truncate text-xs font-black">{line.sku} · {line.name}</p><span className="text-xs font-black uppercase text-[var(--ink-4)]">{statusLabel(line.status)}</span></div><p className="mt-2 text-xs font-semibold text-[var(--ink-4)]">MRP {line.mrpInclusive == null ? 'missing' : money(line.mrpInclusive)} · NRP {line.nrpInclusive == null ? 'missing' : money(line.nrpInclusive)} · Special {money(line.specialRateInclusive)}</p><p className="mt-1 text-xs font-semibold text-[var(--ink-3)]">{qtyText(line.orderedQuantity, line)} ordered · Ready {qtyText(line.readyQuantity, line)} · Waiting {qtyText(line.backorderedQuantity, line)}{Number(line.backorderedQuantity || 0) > 0 && line.waitingText ? ` (${line.waitingText})` : ''} · Sent {qtyText(line.dispatchedQuantity, line)}</p><p className="mt-1 text-xs font-bold uppercase text-[var(--ink-5)]">{qtyText(line.remainingQuantity, line)} left · {line.mrpConfirmedAt ? 'MRP confirmed' : 'MRP confirmation missing'}</p></div>)}</div> : null}
            </article>;
          })}
        </div>
        {items.length ? <div ref={listEnd} className="flex flex-wrap items-center justify-center gap-3 border-t border-[var(--line)] p-4 text-center">
          <p className="text-xs font-bold text-[var(--ink-4)]" aria-live="polite">Showing {items.length.toLocaleString('en-IN')} of {Number(tower.total || items.length).toLocaleString('en-IN')} orders{!nextCursor ? ' · end of the list' : ''}</p>
          {nextCursor ? <button type="button" disabled={loadingMore} aria-busy={loadingMore || undefined} onClick={() => { setMoreError(''); void loadMore(); }} className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-2 text-xs font-black uppercase tracking-wider text-[var(--brand-700)] disabled:opacity-50">{loadingMore ? 'Loading more orders...' : moreError ? 'Try again' : 'Load more orders'}</button> : null}
          {items.length > PAGE_SIZE ? <button type="button" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} className="inline-flex min-h-11 items-center rounded-xl px-3 py-2 text-xs font-black uppercase tracking-wider text-[var(--ink-3)]"><ArrowUp className="mr-1.5 h-4 w-4" aria-hidden="true" />Back to top</button> : null}
          {moreError ? <p role="alert" className="basis-full text-xs font-semibold text-[var(--danger-fg)]">More orders could not be loaded: {moreError}</p> : null}
        </div> : null}
      </section>
      </>}
    </div>
  );
}
