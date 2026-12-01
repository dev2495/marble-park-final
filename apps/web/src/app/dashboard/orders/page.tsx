'use client';

import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { gql, useApolloClient, useMutation, useQuery } from '@apollo/client';
import { useBusyAction } from '@/hooks/use-busy-action';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Button } from '@/components/ui/button';
import { describeApolloError } from '@/lib/apollo-errors';
import { AlertTriangle, Bookmark, ChevronDown, Download, IndianRupee, PackageCheck, PackageOpen, Plus, Receipt, RefreshCw, RotateCcw, Search, Truck, WalletCards } from 'lucide-react';
import { QueryErrorBanner } from '@/components/query-state';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill, type StatusTone } from '@/components/ui/status-pill';
import { documentParty } from '@marble-park/pricing-contract/document-party';
import { CANCEL_ROLES, CancelOrderDialog } from './_components/cancel-order-dialog';
import { NextStepAction, reserveNowText, type FreeStockRow, type NextStep } from './_components/next-step';
import { money, qtyText } from './_components/order-format';
import { CashDueBoard } from '@/components/cash-orders/cash-due-board';

const CONTROL_TOWER = gql`
  query SalesOrderControlTower($search: String, $fulfillmentStatus: String, $paymentMode: String, $range: String, $brand: String, $category: String, $locationId: String, $promisedRisk: String, $completeness: String, $sort: String, $cursor: String, $take: Float) {
    salesOrderControlTower(search: $search, fulfillmentStatus: $fulfillmentStatus, paymentMode: $paymentMode, range: $range, brand: $brand, category: $category, locationId: $locationId, promisedRisk: $promisedRisk, completeness: $completeness, sort: $sort, cursor: $cursor, take: $take)
  }
`;
const FILTERS = gql`query OrderControlFilters { productCategories productBrands stockLocations(status: "active") }`;
const ME = gql`query OrderBookMe { me { id role } }`;
const NEXT_STEPS = gql`query OrderBookNextSteps($orderIds: [ID!]!) { orderNextSteps(orderIds: $orderIds) }`;
// Waiting lines that could be filled from free stock right now, for the orders on screen (one query).
const FREE_STOCK = gql`query OrderBookFreeStock($salesOrderIds: [ID!], $take: Int) { waitingOrdersWithFreeStock(salesOrderIds: $salesOrderIds, take: $take) }`;
const RERUN = gql`mutation OrderBookRerun($salesOrderId: ID) { rerunStockAllocation(salesOrderId: $salesOrderId) }`;
// Re-running the allocation for every item: owner and admin only (the API checks the right too).
const RERUN_ROLES = ['admin', 'owner'];

function qty(value: number) {
  return Math.round(Number(value || 0)).toLocaleString('en-IN');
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

const statusFilters = [
  ['all', 'All orders'],
  ['ready_to_pick', 'Ready to pick'],
  ['partial_ready', 'Part ready'],
  ['pending_inward', 'Pending inward'],
  ['partial_dispatch', 'Partially dispatched'],
  ['left_to_dispatch', 'Left to dispatch'],
  ['dispatched', 'Dispatched'],
  ['delivered', 'Delivered'],
];

export default function OrdersPage() {
  const [range, setRange] = useState('all');
  const [paymentMode, setPaymentMode] = useState('');
  const [fulfillmentStatus, setFulfillmentStatus] = useState('all');
  const [search, setSearch] = useState('');
  // "book" = the whole order book; "due" = cash orders with money still due (Payment due).
  const [view, setView] = useState<'book' | 'due'>('book');
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setSearch(params.get('search') || '');
    if (params.get('view') === 'due') setView('due');
  }, []);
  const chooseView = (next: 'book' | 'due') => {
    setView(next);
    const url = new URL(window.location.href);
    if (next === 'due') url.searchParams.set('view', 'due'); else url.searchParams.delete('view');
    window.history.replaceState(null, '', url.toString());
  };
  const [brand, setBrand] = useState('');
  const [category, setCategory] = useState('');
  const [locationId, setLocationId] = useState('');
  const [promisedRisk, setPromisedRisk] = useState('');
  const [completeness, setCompleteness] = useState('');
  const [sort, setSort] = useState('newest');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [cursor, setCursor] = useState('');
  const [items, setItems] = useState<any[]>([]);
  const deferredSearch = useDeferredValue(search);
  const { data, loading, error, refetch, fetchMore } = useQuery(CONTROL_TOWER, {
    variables: { search: deferredSearch || undefined, fulfillmentStatus, paymentMode: paymentMode || undefined, range, brand: brand || undefined, category: category || undefined, locationId: locationId || undefined, promisedRisk: promisedRisk || undefined, completeness: completeness || undefined, sort, take: 25 },
    notifyOnNetworkStatusChange: true,
    skip: view === 'due',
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
      setSteps({}); setCursor(''); setItems([]);
      await Promise.all([refetch(), refetchFree().catch(() => undefined)]);
    } catch (failure) {
      setNotice(describeApolloError(failure, 'OrderBookRerun').message);
    } finally {
      setReserving(''); setConfirmingRerun(false);
    }
  });
  const tower = data?.salesOrderControlTower || { items: [], summary: {}, total: 0 };

  useEffect(() => {
    // The order book query is skipped on the Payment due view: nothing to copy then.
    if (view === 'due' || !data?.salesOrderControlTower) return;
    if (!cursor) setItems(data.salesOrderControlTower.items || []);
  }, [data, cursor, view]);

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
  const resetPage = (next: () => void) => {
    setCursor('');
    setItems([]);
    next();
  };
  const loadMore = async () => {
    if (!tower.nextCursor || loading) return;
    const result = await fetchMore({ variables: { cursor: tower.nextCursor } });
    const nextItems = result.data?.salesOrderControlTower?.items || [];
    setItems((current) => [...current, ...nextItems.filter((row: any) => !current.some((existing) => existing.id === row.id))]);
    setCursor(tower.nextCursor);
  };
  useEffect(() => {
    const saved = localStorage.getItem('mp.orders.view'); if (!saved) return;
    try { const view = JSON.parse(saved); setBrand(view.brand || ''); setCategory(view.category || ''); setLocationId(view.locationId || ''); setPromisedRisk(view.promisedRisk || ''); setCompleteness(view.completeness || ''); setSort(view.sort || 'newest'); } catch { localStorage.removeItem('mp.orders.view'); }
  }, []);
  const saveView = () => localStorage.setItem('mp.orders.view', JSON.stringify({ brand, category, locationId, promisedRisk, completeness, sort }));
  const clearAdvanced = () => { setBrand(''); setCategory(''); setLocationId(''); setPromisedRisk(''); setCompleteness(''); setSort('newest'); setCursor(''); setItems([]); };
  const exportCsv = () => {
    const quote = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const csv = [['Order','Customer','Status','Payment','Total','Advance','Left to dispatch','Waiting for stock'], ...items.map((row: any) => [row.orderNumber,documentParty(row, row.customer).label,row.fulfillmentStatus,row.paymentMode,row.totalAmount,row.advanceAmount,row.quantityText?.leftToDispatch,row.quantityText?.waiting])].map((line) => line.map(quote).join(',')).join('\n');
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); link.download = 'marble-park-order-view.csv'; link.click(); URL.revokeObjectURL(link.href);
  };

  return (
    <div className="space-y-6 pb-10">
      {error || filterError ? <QueryErrorBanner error={(error || filterError)!} onRetry={() => refetch()} /> : null}
      {notice ? <div role="status" className="flex items-start justify-between gap-3 rounded-r4 border border-[var(--line)] bg-[var(--success-bg)] px-4 py-3 text-sm font-semibold text-[var(--success)]"><span>{notice}{noticeHref ? <> <a href={noticeHref} className="underline">Open customer account</a></> : null}</span><button type="button" onClick={() => { setNotice(''); setNoticeHref(''); }} className="text-xs underline">Close</button></div> : null}
      <CancelOrderDialog
        order={cancelling}
        onClose={() => setCancelling(null)}
        onDone={async (result) => {
          setNotice(result.notice); setNoticeHref(result.href);
          setSteps({}); setCursor(''); setItems([]);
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
            <p className="mp-eyebrow">Operations control tower</p>
            <h1 className="mp-page-title">Order book, stock readiness and dispatch balance.</h1>
            <p className="mp-page-sub">Every quantity below is read from SalesOrderLine, reservations and dispatch records. A pending inward line stays visible until receiving creates available stock.</p>
          </div>
          <div className="mp-page-actions text-xs font-semibold text-[var(--ink-4)]">
            <Button asChild><Link href="/dashboard/orders/new"><Plus className="mr-2 h-4 w-4"/>Direct order</Link></Button>
            {canRerun ? <Button type="button" variant="outline" disabled={busy.isBusy()} loading={reserving === '*'} onClick={() => setConfirmingRerun(true)}><RefreshCw className="mr-2 h-4 w-4" />Re-run stock allocation</Button> : null}
            {view === 'book' ? <span className="rounded-full bg-[var(--brand-50)] px-3 py-2">{Number(tower.total || 0).toLocaleString('en-IN')} matching orders</span> : null}
            <span className="rounded-full bg-emerald-50 px-3 py-2 text-emerald-800">Live stock lifecycle</span>
          </div>
        </div>
      </section>

      <div className="flex gap-1 border-b border-[var(--line)]" role="tablist" aria-label="Order book view">
        {([['book', 'Order book'], ['due', 'Payment due · cash orders']] as const).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => chooseView(key)} className={`min-h-11 shrink-0 border-b-2 px-4 py-2 text-sm font-bold transition ${view === key ? 'border-[var(--brand-700)] text-[var(--brand-700)]' : 'border-transparent text-[var(--ink-4)] hover:text-[var(--ink)]'}`}>{key === 'due' ? <WalletCards className="mr-1.5 inline h-4 w-4" aria-hidden="true" /> : null}{label}</button>)}
      </div>

      {view === 'due' ? <CashDueBoard variant="orders" /> : <>
      <section className="mp-card flex flex-col gap-3 rounded-r5 border border-[var(--line)] p-3 shadow-sm lg:flex-row lg:items-center">
        <div className="relative min-w-[16rem] flex-1">
          <Search className="absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[var(--ink-5)]" />
          <input value={search} onChange={(event) => resetPage(() => setSearch(event.target.value))} placeholder="Search order, quote, customer, SKU or brand" aria-label="Search orders" className="h-12 w-full rounded-2xl border border-[var(--line)] bg-[var(--surface)] pl-12 pr-4 text-sm font-semibold text-[var(--ink)] outline-none focus:border-[var(--brand-500)] focus:ring-4 focus:ring-[var(--ring)]" />
        </div>
        <div className="flex flex-wrap gap-2">
          {['all', 'today', 'week', 'month'].map((value) => <button key={value} type="button" aria-pressed={range === value} onClick={() => resetPage(() => setRange(value))} className={`rounded-xl px-3 py-2 text-xs font-black uppercase tracking-wider ${range === value ? 'bg-[var(--ink)] text-[var(--surface)]' : 'bg-[var(--muted)] text-[var(--ink-3)]'}`}>{value}</button>)}
          <span className="mx-1 hidden h-8 w-px bg-[var(--line)] sm:block" />
          {[['', 'All payment'], ['cash', 'Cash'], ['credit', 'Credit']].map(([value, label]) => <button key={label} type="button" aria-pressed={paymentMode === value} onClick={() => resetPage(() => setPaymentMode(value))} className={`rounded-xl px-3 py-2 text-xs font-black uppercase tracking-wider ${paymentMode === value ? 'bg-[var(--brand-600)] text-white' : 'bg-[var(--muted)] text-[var(--ink-3)]'}`}>{label}</button>)}
        </div>
      </section>

      <section className="mp-card grid min-w-0 gap-2 overflow-hidden rounded-r5 border border-[var(--line)] p-3 shadow-sm sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-8">
        <select value={brand} onChange={(event) => resetPage(() => setBrand(event.target.value))} aria-label="Filter orders by brand" className="h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All brands</option>{brands.map((value) => <option key={value}>{value}</option>)}</select>
        <select value={category} onChange={(event) => resetPage(() => setCategory(event.target.value))} aria-label="Filter orders by category" className="h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All categories</option>{categories.map((value) => <option key={value}>{value}</option>)}</select>
        <select value={locationId} onChange={(event) => resetPage(() => setLocationId(event.target.value))} aria-label="Filter orders by stock location" className="h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All locations</option>{locations.map((row) => <option key={row.id} value={row.id}>{row.name || row.code}</option>)}</select>
        <select value={promisedRisk} onChange={(event) => resetPage(() => setPromisedRisk(event.target.value))} aria-label="Filter promise risk" className="h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All promises</option><option value="overdue">Overdue</option><option value="due_7">Due in 7 days</option><option value="missing">Promise missing</option></select>
        <select value={completeness} onChange={(event) => resetPage(() => setCompleteness(event.target.value))} aria-label="Filter commercial completeness" className="h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All commercial data</option><option value="unpriced">Any pricing gap</option><option value="missing_mrp">MRP confirmation missing</option><option value="missing_nrp">NRP missing</option></select>
        <select value={sort} onChange={(event) => resetPage(() => setSort(event.target.value))} aria-label="Sort orders" className="h-11 w-full min-w-0 max-w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="promise">Promise date</option><option value="value_desc">Value high-low</option></select>
        <button type="button" onClick={saveView} className="inline-flex h-11 min-w-0 items-center justify-center rounded-xl border border-[var(--line)] text-xs font-black uppercase"><Bookmark className="mr-2 h-4 w-4" />Save view</button>
        <div className="flex min-w-0 gap-2"><button type="button" title="Export loaded rows" aria-label="Export the loaded orders as CSV" onClick={exportCsv} className="inline-flex h-11 min-w-0 flex-1 items-center justify-center rounded-xl border border-[var(--line)] text-xs font-black uppercase"><Download className="mr-1 h-4 w-4" />CSV</button><button type="button" title="Reset advanced filters" aria-label="Reset advanced filters" onClick={clearAdvanced} className="h-11 w-11 shrink-0 rounded-xl border border-[var(--line)] px-3"><RotateCcw className="h-4 w-4" /></button></div>
      </section>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-8">
        {[
          [Receipt, 'Order book', qty(summary.orders), 'orders', ''],
          [IndianRupee, 'Total value', money(summary.totalValue), 'commercial', ''],
          [WalletCards, 'Balance due', money(summary.balanceValue), 'after advance', ''],
          [PackageCheck, 'Ready to pick', summary.unitText?.readyToPick ?? qty(summary.readyToPickQty), 'in each unit', 'ready_to_pick'],
          [Truck, 'Left to dispatch', summary.unitText?.leftToDispatch ?? qty(summary.leftToDispatchQty), 'in each unit', 'left_to_dispatch'],
          [PackageOpen, 'Pending inward', summary.unitText?.pendingInward ?? qty(summary.pendingInwardQty), 'in each unit', 'pending_inward'],
          [AlertTriangle, 'Promise risk', qty(Number(summary.overdueOrders || 0) + Number(summary.dueSoonOrders || 0)), 'overdue / due soon', 'promise'],
          [AlertTriangle, 'Pricing gaps', qty(summary.unpricedOrders), 'orders', 'unpriced'],
        ].map(([Icon, label, value, caption, action]: any) => <button type="button" onClick={() => action === 'promise' ? resetPage(() => setPromisedRisk('overdue')) : action === 'unpriced' ? resetPage(() => setCompleteness('unpriced')) : action ? resetPage(() => setFulfillmentStatus(action)) : undefined} key={label} className="mp-card rounded-r5 border border-[var(--line)] p-4 text-left shadow-sm transition hover:border-[var(--brand-300)]"><Icon className="h-5 w-5 text-[var(--brand-600)]" /><p className="mt-4 break-words text-xl font-black leading-tight text-[var(--ink)]">{loading && !items.length ? '...' : value}</p><p className="mt-1 text-xs font-black uppercase tracking-[0.14em] text-[var(--ink-4)]">{label}</p><p className="mt-1 text-xs font-semibold text-[var(--ink-5)]">{caption}</p></button>)}
      </section>

      <section className="mp-card rounded-r5 border border-[var(--line)] p-3 shadow-sm">
        <div className="flex items-center gap-2 overflow-x-auto pb-2 custom-scrollbar">
          {statusFilters.map(([value, label]) => <button key={value} type="button" aria-pressed={fulfillmentStatus === value} onClick={() => resetPage(() => setFulfillmentStatus(value))} className={`shrink-0 rounded-xl px-3 py-2 text-xs font-black uppercase tracking-wider ${fulfillmentStatus === value ? 'bg-[var(--ink)] text-[var(--surface)]' : 'bg-[var(--muted)] text-[var(--ink-3)]'}`}>{label}</button>)}
        </div>
      </section>

      <section className="overflow-hidden rounded-r5 border border-[var(--line)] bg-[var(--surface)] shadow-md-soft">
        <div className="hidden grid-cols-[1.1fr_1fr_1fr_0.8fr_1fr] gap-4 border-b border-[var(--line)] bg-[var(--muted)] px-5 py-4 text-xs font-black uppercase tracking-[0.16em] text-[var(--ink-4)] lg:grid">
          <div>Order / customer</div><div>Fulfilment</div><div>Payment</div><div className="text-right">Value</div><div>Documents</div>
        </div>
        <div className="divide-y divide-[var(--line)]">
          {loading && !items.length ? <div role="status" aria-label="Loading orders" className="space-y-3 p-5"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div> : null}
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
            return <article key={order.id} className="p-5">
              <div className="grid gap-5 lg:grid-cols-[1.1fr_1fr_1fr_0.8fr_1fr] lg:items-center">
              <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Link href={`/dashboard/orders/${order.id}`} className="text-lg font-black text-[var(--ink)] hover:underline">{order.orderNumber}</Link><StatusPill tone={statusTone(order.fulfillmentStatus)} className="capitalize">{statusLabel(order.fulfillmentStatus)}</StatusPill></div>{order.quoteId ? <Link href={`/dashboard/quotes/${order.quoteId}`} className="mt-1 block truncate text-xs font-bold text-[var(--brand-700)] hover:underline">Quote {order.quoteNumber || order.quoteId}</Link> : <p className="mt-1 text-xs font-bold text-[var(--brand-700)]">Direct sales order</p>}<p className="mt-2 truncate text-sm font-black text-[var(--ink)]">{documentParty(order, order.customer).label || 'Customer'}</p><p className="text-xs font-semibold text-[var(--ink-4)]">{order.owner?.name || 'Sales user'} · {order.lines?.length || 0} line(s)</p></div>
              <div className="space-y-2 text-xs font-bold text-[var(--ink-3)]"><div className="flex justify-between gap-3"><span>Ready</span><span className="text-right text-emerald-700">{texts.ready || '0'}</span></div><div className="flex justify-between gap-3"><span>Waiting</span><span className="text-right text-amber-800">{texts.waiting || '0'}</span></div><div className="flex justify-between gap-3"><span>Left to dispatch</span><span className="text-right text-[var(--brand-700)]">{texts.leftToDispatch || '0'}</span></div><div className="h-1.5 overflow-hidden rounded-full bg-[var(--muted)]"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${orderLines.length ? Math.min(100, (linesDone / orderLines.length) * 100) : 0}%` }} /></div><p className="text-xs uppercase tracking-wider text-[var(--ink-5)]">{texts.dispatched || '0'} of {texts.ordered || '0'} sent · {linesReady} of {orderLines.length} line{orderLines.length === 1 ? '' : 's'} ready</p></div>
              <div><span className={`inline-flex rounded-full px-3 py-1.5 text-xs font-black uppercase tracking-wider ${order.paymentMode === 'cash' ? 'bg-emerald-50 text-emerald-800' : 'bg-blue-50 text-blue-800'}`}>{order.paymentMode} · {order.paymentStatus}</span><p className="mt-2 text-xs font-bold text-[var(--ink-4)]">Received {money(order.receivedAmount ?? order.advanceAmount)}</p><p className="mt-1 text-xs font-bold text-[var(--ink-4)]">{order.paymentTerms || 'Terms not recorded'}</p></div>
              <div className="text-left lg:text-right"><p className="text-xl font-black text-[var(--ink)]">{money(order.totalAmount)}</p><p className={`mt-1 text-xs font-semibold ${Number(order.balanceDue ?? 0) > 0 && order.paymentMode === 'cash' ? 'font-black text-[var(--danger-fg)]' : 'text-[var(--ink-4)]'}`}>Due {money(order.balanceDue ?? Math.max(0, Number(order.totalAmount || 0) - Number(order.advanceAmount || 0)))}</p><p className="mt-1 text-xs font-bold uppercase tracking-wider text-[var(--ink-5)]">{order.promisedDate ? `Promise ${new Date(order.promisedDate).toLocaleDateString('en-IN')}` : 'No promise date'}</p></div>
              <div className="flex flex-col items-start gap-2"><NextStepAction step={steps[order.id]} reserve={reserveText ? { text: reserveText, busy: reserving === order.id, disabled: busy.isBusy(), onClick: () => runFill(order.id) } : null} /><div className="flex flex-wrap gap-2"><Link href={`/dashboard/orders/${order.id}`} className="inline-flex min-h-9 items-center rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-black uppercase">Open order</Link><a href={orderPdf} target="_blank" rel="noreferrer" className="inline-flex items-center rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-black uppercase"><Download className="mr-1.5 h-3.5 w-3.5" /> PDF</a><button type="button" aria-expanded={Boolean(expanded[order.id])} onClick={() => setExpanded((current) => ({ ...current, [order.id]: !current[order.id] }))} className="inline-flex items-center rounded-xl bg-[var(--muted)] px-3 py-2 text-xs font-black uppercase">Details<ChevronDown className={`ml-1 h-4 w-4 ${expanded[order.id] ? 'rotate-180' : ''}`} /></button>{canCancel && order.status !== 'cancelled' && Number(quantities.dispatched || 0) <= Number(quantities.returned || 0) ? <button type="button" disabled={busy.isBusy()} onClick={() => setCancelling(order)} className="inline-flex min-h-9 items-center rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-black uppercase text-[var(--danger)] disabled:opacity-50">Cancel order</button> : null}</div></div>
              </div>
              {expanded[order.id] ? <div className="mt-4 grid gap-2 border-t border-[var(--line)] pt-4 md:grid-cols-2 xl:grid-cols-3">{(order.lines || []).map((line: any) => <div key={line.id} className="rounded-xl bg-[var(--muted)] p-3"><div className="flex justify-between gap-3"><p className="truncate text-xs font-black">{line.sku} · {line.name}</p><span className="text-xs font-black uppercase text-[var(--ink-4)]">{statusLabel(line.status)}</span></div><p className="mt-2 text-xs font-semibold text-[var(--ink-4)]">MRP {line.mrpInclusive == null ? 'missing' : money(line.mrpInclusive)} · NRP {line.nrpInclusive == null ? 'missing' : money(line.nrpInclusive)} · Special {money(line.specialRateInclusive)}</p><p className="mt-1 text-xs font-semibold text-[var(--ink-3)]">{qtyText(line.orderedQuantity, line)} ordered · Ready {qtyText(line.readyQuantity, line)} · Waiting {qtyText(line.backorderedQuantity, line)}{Number(line.backorderedQuantity || 0) > 0 && line.waitingText ? ` (${line.waitingText})` : ''} · Sent {qtyText(line.dispatchedQuantity, line)}</p><p className="mt-1 text-xs font-bold uppercase text-[var(--ink-5)]">{qtyText(line.remainingQuantity, line)} left · {line.mrpConfirmedAt ? 'MRP confirmed' : 'MRP confirmation missing'}</p></div>)}</div> : null}
            </article>;
          })}
        </div>
        {tower.nextCursor ? <div className="border-t border-[var(--line)] p-4 text-center"><button type="button" disabled={loading} aria-busy={loading || undefined} onClick={loadMore} className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-2 text-xs font-black uppercase tracking-wider text-[var(--brand-700)] disabled:opacity-50">{loading ? 'Loading...' : 'Load more orders'}</button></div> : null}
      </section>
      </>}
    </div>
  );
}
