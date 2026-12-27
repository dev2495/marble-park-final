'use client';

import { ProductChoice } from '@/components/product-choice';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import {
  AlertTriangle, ArrowRight, Ban, BadgeCheck, CalendarCheck, Check, CheckCircle2,
  ClipboardCheck, History, Scale, Search, ShieldCheck, Truck, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { QueryErrorBanner, QueryLoading } from '@/components/query-state';
import { StockControlWorkspace } from '@/components/inventory/stock-control-workspace';
import { cn, statusLabel } from '@/lib/utils';
import { REASON_CHOICES, ReasonPicker } from '@/components/reasons/reason-picker';
import { isStone, splitText, sqftText } from '@/lib/stone';

const DATA = gql`query InventoryControlDesk($recordId: String) {
  inventoryControlTower(take: 1)
  stockReconciliation(take: 50)
  stockAdjustmentRequests(take: 100, recordId: $recordId)
  inventoryPeriodCloses(take: 50)
  stockCountSessions(take: 50)
  openingStockSessions(take: 30)
  stockTransfers(take: 100)
  inventoryLots(status: "active", take: 200)
  me { id role effectivePermissions }
}`;
const REQUEST = gql`mutation RequestAdjustment($input: StockAdjustmentRequestInput!) { requestStockAdjustment(input: $input) }`;
const DECIDE = gql`mutation DecideAdjustment($id: ID!, $action: String!, $input: StockAdjustmentDecisionInput) { decideStockAdjustment(id: $id, action: $action, input: $input) }`;
const CLOSE = gql`mutation ClosePeriod($input: InventoryPeriodCloseInput!) { closeInventoryPeriod(input: $input) }`;
const REOPEN = gql`mutation ReopenPeriod($id: ID!, $reason: String!) { reopenInventoryPeriod(id: $id, reason: $reason) }`;

type Desk = 'board' | 'adjustments' | 'close';

const DESKS: Array<{ id: Desk; label: string; caption: string; icon: any }> = [
  { id: 'board', label: 'Control board', caption: 'Priorities and exceptions', icon: ShieldCheck },
  { id: 'adjustments', label: 'Adjustments', caption: 'Request, approve and audit', icon: Scale },
  { id: 'close', label: 'Period close', caption: 'Validate and lock', icon: CalendarCheck },
];

const statusTone = (status: string) => status === 'posted' || status === 'closed' || status === 'approved'
  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
  : status === 'rejected' || status === 'cancelled'
    ? 'bg-slate-100 text-slate-700 border-slate-200'
    : 'bg-amber-50 text-amber-800 border-amber-200';

export default function InventoryControlPage() {
  const now = new Date();
  const [desk, setDesk] = useState<Desk>('board');
  const [recordId, setRecordId] = useState('');
  useEffect(() => { const id = new URLSearchParams(window.location.search).get('recordId') || ''; setRecordId(id); if (id) setDesk('adjustments'); }, []);
  const [lotId, setLotId] = useState('');
  const [lotSearch, setLotSearch] = useState('');
  const [requestStatus, setRequestStatus] = useState('pending');
  const [rejectingId, setRejectingId] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [adjustment, setAdjustment] = useState({ type: 'increase', quantity: '1', reason: '' });
  // Only ended periods can close: default to last month; years offered are the ended April to March years.
  const lastMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const lastClosableMonth = `${lastMonthDate.getFullYear()}-${String(lastMonthDate.getMonth() + 1).padStart(2, '0')}`;
  const currentFyStart = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const closableYears = [1, 2, 3].map((back) => `${currentFyStart - back}-${String((currentFyStart - back + 1) % 100).padStart(2, '0')}`);
  const [period, setPeriodState] = useState({ periodType: 'monthly', periodKey: lastClosableMonth, countSessionId: '', effectiveAt: now.toISOString().slice(0, 10), notes: '' });
  const setPeriod = (next: typeof period) => setPeriodState(next.periodType !== period.periodType ? { ...next, periodKey: next.periodType === 'monthly' ? lastClosableMonth : closableYears[0] } : next);
  const reasonUse = ['damage', 'scrap_damage', 'damage_release'].includes(adjustment.type) ? 'stock_damage' : 'stock_adjust';
  const [reopenRow, setReopenRow] = useState<any>(null);
  const [reopenReason, setReopenReason] = useState('');
  const { data, loading, error, refetch } = useQuery(DATA, { variables: { recordId: recordId || undefined }, fetchPolicy: 'cache-and-network' });
  const isOwner = ['owner', 'admin'].includes(data?.me?.role);
  const wastageLabel: string = (useQuery(REASON_CHOICES, { variables: { use: 'stock_count' }, errorPolicy: 'all' }).data?.reasonChoices || []).find((row: any) => row.id === 'reason-ct01')?.label || '';
  const canSendBack = (data?.me?.effectivePermissions || []).includes('supplier_returns.manage');
  const [request, requestState] = useMutation(REQUEST, { onCompleted: () => { setAdjustment({ type: 'increase', quantity: '1', reason: '' }); setLotId(''); refetch(); } });
  const [decide, decideState] = useMutation(DECIDE, { onCompleted: () => { setRejectingId(''); setRejectReason(''); refetch(); } });
  const [close, closeState] = useMutation(CLOSE, { onCompleted: () => { setPeriodState((current) => ({ ...current, countSessionId: '', notes: '' })); refetch(); } });
  const [reopen, reopenState] = useMutation(REOPEN, { onCompleted: () => refetch() });

  const requests = useMemo<any[]>(() => data?.stockAdjustmentRequests || [], [data?.stockAdjustmentRequests]);
  const closes = useMemo<any[]>(() => data?.inventoryPeriodCloses || [], [data?.inventoryPeriodCloses]);
  const counts = useMemo<any[]>(() => data?.stockCountSessions || [], [data?.stockCountSessions]);
  const openings = useMemo<any[]>(() => data?.openingStockSessions || [], [data?.openingStockSessions]);
  const transfers = useMemo<any[]>(() => data?.stockTransfers || [], [data?.stockTransfers]);
  const lots = useMemo<any[]>(() => data?.inventoryLots || [], [data?.inventoryLots]);
  const tower = data?.inventoryControlTower?.summary || {};
  const reconciliation = data?.stockReconciliation?.summary || {};
  const reconciliationRows = useMemo<any[]>(() => data?.stockReconciliation?.rows || [], [data?.stockReconciliation?.rows]);
  const pendingRequests = useMemo(() => requests.filter((row) => row.status === 'pending'), [requests]);
  const openCounts = useMemo(() => counts.filter((row) => !['posted', 'cancelled'].includes(row.status)), [counts]);
  const openTransfers = useMemo(() => transfers.filter((row) => ['submitted', 'approved', 'in_transit'].includes(row.status)), [transfers]);
  const pendingOpenings = useMemo(() => openings.filter((row) => row.status !== 'posted'), [openings]);
  const selectedLot = lots.find((lot: any) => lot.id === lotId);
  // Stone cut away has its own reason, the one a count offers, so it reaches the wastage report.
  const canBeWastage = Boolean(wastageLabel) && adjustment.type === 'decrease' && isStone(selectedLot?.product);
  const isWastage = canBeWastage && adjustment.reason === wastageLabel;
  const visibleLots = useMemo(() => {
    // Every typed word must be on the lot, in any order: "onyx carving".
    const words = lotSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return lots.filter((lot: any) => { const text = [lot.lotNumber, lot.supplierBatch, lot.product?.sku, lot.product?.internalCode, lot.product?.name, lot.product?.brand, lot.product?.finish, lot.product?.dimensions, lot.goodsReceiptLines?.[0]?.goodsReceiptNote?.grnNumber].filter(Boolean).join(' ').toLowerCase(); return words.every((word) => text.includes(word)); }).slice(0, 24);
  }, [lotSearch, lots]);
  const shownRequests = requestStatus === 'all' ? requests : requests.filter((row) => row.status === requestStatus);
  const eligibleCounts = counts.filter((count) => count.status === 'posted' && count.countType === period.periodType && (!period.periodKey || count.periodKey === period.periodKey));
  const selectedCount = counts.find((count) => count.id === period.countSessionId);
  const closeChecks = [
    { label: 'Matching physical count posted', complete: Boolean(selectedCount), detail: selectedCount ? `${selectedCount.countNumber} · variance ${selectedCount.totalVariance || 0}` : 'Select the posted count for this exact period.' },
    { label: 'Transfers cleared', complete: openTransfers.length === 0, detail: openTransfers.length ? `${openTransfers.length} transfer(s) still submitted, approved or in transit.` : 'No stock is in an unfinished transfer.' },
    { label: 'Reconciliation clear', complete: Boolean(reconciliation.productsChecked) && Number(reconciliation.critical || 0) === 0, detail: !reconciliation.productsChecked ? 'Stock has not been checked yet.' : Number(reconciliation.critical || 0) ? `${reconciliation.critical} critical stock mismatch(es) require review.` : `${Number(reconciliation.productsChecked || 0).toLocaleString('en-IN')} products reconcile.` },
    { label: 'Close note recorded', complete: period.notes.trim().length >= 8, detail: period.notes.trim().length >= 8 ? 'Review evidence is documented.' : 'Describe what was checked before locking the period.' },
  ];
  const closeReady = closeChecks.every((check) => check.complete);

  async function submitAdjustment() {
    const balance = selectedLot?.balances?.find((row: any) => Number(row.onHand) > 0) || selectedLot?.balances?.[0];
    if (!selectedLot || !balance) return;
    await request({ variables: { input: { productId: selectedLot.productId, lotId: selectedLot.id, locationId: balance.locationId, quantity: Number(adjustment.quantity), type: adjustment.type, reason: adjustment.reason } } });
  }

  const runbook = [
    { label: 'Count the stock', detail: openCounts.length ? `${openCounts.length} count session(s) awaiting posting` : 'No submitted count is waiting', href: '/dashboard/inventory/stock-count', action: 'Open count desk', state: openCounts.length ? 'attention' : 'ready', icon: ClipboardCheck },
    { label: 'Resolve balance exceptions', detail: Number(reconciliation.critical || 0) ? `${reconciliation.critical} critical · ${reconciliation.warnings || 0} warning` : `${Number(reconciliation.productsChecked || 0).toLocaleString('en-IN')} products aligned`, href: '/dashboard/inventory/reconciliation', action: 'Investigate', state: Number(reconciliation.critical || 0) ? 'blocked' : 'ready', icon: BadgeCheck },
    { label: 'Decide stock corrections', detail: pendingRequests.length ? `${pendingRequests.length} request(s) need an owner decision` : 'No adjustment approval is waiting', href: '#adjustments', action: 'Review requests', state: pendingRequests.length ? 'attention' : 'ready', icon: Scale, desk: 'adjustments' as Desk },
    { label: 'Finish stock in transit', detail: openTransfers.length ? `${openTransfers.length} open transfer(s)` : 'No unfinished transfer', href: '/dashboard/inventory/transfers', action: 'Open transfers', state: openTransfers.length ? 'attention' : 'ready', icon: Truck },
    { label: 'Close the reviewed period', detail: closes[0] ? `Latest close ${closes[0].periodKey}` : 'No inventory period has been closed', href: '#close', action: 'Open close desk', state: closes[0] ? 'ready' : 'attention', icon: CalendarCheck, desk: 'close' as Desk },
  ];

  return <StockControlWorkspace
    title="Stock control"
    description="One operating desk for physical counts, investigated variances, approved corrections, trace evidence and period lock. Start with exceptions; open forms only when action is required."
    action={<Button asChild><Link href="/dashboard/inventory/stock-count"><ClipboardCheck className="mr-2 h-4 w-4"/>Start physical count</Link></Button>}
    metrics={[
      { label: 'Control status', value: !reconciliation.productsChecked ? 'Checking' : Number(reconciliation.critical || 0) ? 'Blocked' : pendingRequests.length || openTransfers.length ? 'Work due' : 'Ready', note: Number(reconciliation.critical || 0) ? `${reconciliation.critical} critical reconciliation mismatch(es)` : reconciliation.productsChecked ? `No critical mismatch in ${Number(reconciliation.productsChecked).toLocaleString('en-IN')} items` : 'Stock check still running', tone: Number(reconciliation.critical || 0) ? 'danger' : pendingRequests.length || openTransfers.length ? 'warning' : 'success' },
      { label: 'On hand', value: Number(tower.total || 0).toLocaleString('en-IN'), note: `${Number(tower.stone?.onHand || 0) ? `and ${sqftText(tower.stone.onHand)} of stone · ` : ''}${Number(tower.available || 0).toLocaleString('en-IN')} available · ${Number(tower.reserved || 0).toLocaleString('en-IN')} reserved` },
      { label: 'Restricted stock', value: (Number(tower.hold || 0) + Number(tower.damaged || 0)).toLocaleString('en-IN'), note: `${Number(tower.hold || 0).toLocaleString('en-IN')} hold · ${Number(tower.damaged || 0).toLocaleString('en-IN')} damaged${Number(tower.stone?.hold || 0) + Number(tower.stone?.damaged || 0) ? ` · stone ${sqftText(Number(tower.stone.hold || 0) + Number(tower.stone.damaged || 0))}` : ''}`, tone: Number(tower.hold || 0) + Number(tower.damaged || 0) ? 'warning' : 'success' },
      { label: 'Open control work', value: openCounts.length + pendingRequests.length + pendingOpenings.length, note: `${openCounts.length} counts · ${pendingRequests.length} corrections · ${pendingOpenings.length} openings`, tone: openCounts.length + pendingRequests.length + pendingOpenings.length ? 'warning' : 'success' },
      { label: 'Movement blockers', value: openTransfers.length, note: openTransfers.length ? 'Must finish before period close' : 'No unfinished stock transfer', tone: openTransfers.length ? 'danger' : 'success' },
    ]}
  >
    {[error, requestState.error, decideState.error, closeState.error].filter(Boolean).map((item: any, index) => <QueryErrorBanner key={index} error={item}/>) }
    <ConfirmDialog
      open={Boolean(reopenRow)}
      onOpenChange={(open) => { if (!open) { setReopenRow(null); setReopenReason(''); } }}
      title={`Reopen ${reopenRow?.periodKey || 'this period'}?`}
      description="Stock postings dated in this period will be allowed again until it is closed again. Only the owner or an admin can do this, and it is recorded."
      confirmLabel="Reopen period"
      tone="danger"
      busy={reopenState.loading}
      confirmDisabled={!reopenReason}
      onConfirm={async () => {
        try {
          await reopen({ variables: { id: reopenRow.id, reason: reopenReason } });
          setReopenRow(null);
          setReopenReason('');
        } catch { /* shown below */ }
      }}
    >
      <ReasonPicker key={reopenRow?.id} use="period_reopen" label="Why is it opened again?" error={reopenState.error?.message} onChange={setReopenReason} />
    </ConfirmDialog>
    {loading && !data ? <QueryLoading label="Building the live control board..."/> : null}

    <div className="grid gap-2 rounded-r4 border border-[var(--line)] bg-[var(--surface)] p-2 shadow-sm-soft sm:grid-cols-3">
      {DESKS.map((item) => { const Icon = item.icon; const active = desk === item.id; return <button key={item.id} type="button" onClick={() => setDesk(item.id)} className={cn('flex min-h-16 items-center gap-3 rounded-r3 border px-4 text-left transition-all', active ? 'border-[var(--brand-700)] bg-[var(--brand-700)] text-white shadow-xs' : 'border-transparent hover:border-[var(--line)] hover:bg-[var(--bg-soft)]')}><span className={cn('grid h-9 w-9 place-items-center rounded-r2', active ? 'bg-white/14' : 'bg-[var(--brand-50)] text-[var(--brand-700)]')}><Icon className="h-4 w-4"/></span><span><span className="block text-sm font-black">{item.label}</span><span className={cn('mt-0.5 block text-xs', active ? 'text-white/70' : 'text-[var(--ink-4)]')}>{item.caption}</span></span></button>; })}
    </div>

    {desk === 'board' ? <section className="grid gap-5 xl:grid-cols-[1.35fr_0.65fr]">
      <div className="mp-panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--line)] p-5"><div><p className="text-[11px] font-black uppercase tracking-[0.16em] text-[var(--brand-700)]">Today’s control runbook</p><h2 className="mt-1 text-xl font-black text-[var(--ink)]">Do these in order</h2></div><span className="rounded-full border border-[var(--line)] bg-[var(--bg-soft)] px-3 py-1 text-xs font-bold text-[var(--ink-3)]">{runbook.filter((row) => row.state !== 'ready').length} action(s) due</span></div>
        <div className="divide-y divide-[var(--line)]">{runbook.map((row, index) => { const Icon = row.icon; return <div key={row.label} className="grid gap-3 p-4 sm:grid-cols-[2.5rem_1fr_auto] sm:items-center"><span className={cn('grid h-9 w-9 place-items-center rounded-full text-sm font-black', row.state === 'blocked' ? 'bg-red-100 text-red-800' : row.state === 'attention' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800')}>{row.state === 'ready' ? <Check className="h-4 w-4"/> : index + 1}</span><div><p className="flex items-center gap-2 font-black text-[var(--ink)]"><Icon className="h-4 w-4 text-[var(--ink-4)]"/>{row.label}</p><p className="mt-1 text-sm text-[var(--ink-4)]">{row.detail}</p></div>{row.desk ? <Button size="sm" variant="outline" onClick={() => setDesk(row.desk!)}>{row.action}<ArrowRight className="ml-2 h-3.5 w-3.5"/></Button> : <Button asChild size="sm" variant="outline"><Link href={row.href}>{row.action}<ArrowRight className="ml-2 h-3.5 w-3.5"/></Link></Button>}</div>; })}</div>
      </div>
      <aside className="mp-panel overflow-hidden">
        <div className="border-b border-[var(--line)] p-5"><p className="text-[11px] font-black uppercase tracking-[0.16em] text-red-700">Exception inbox</p><h2 className="mt-1 text-xl font-black text-[var(--ink)]">Resolve before promises</h2></div>
        <div className="divide-y divide-[var(--line)]">
          {reconciliationRows.filter((row) => row.status !== 'ok').slice(0, 4).map((row) => <Link key={row.productId} href={`/dashboard/inventory/ledger?productId=${row.productId}`} className="group block p-4 hover:bg-[var(--bg-soft)]"><div className="flex items-start gap-3"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-r2 bg-red-50 text-red-700"><AlertTriangle className="h-4 w-4"/></span><span className="min-w-0"><span className="block truncate text-sm font-black text-[var(--ink)]">{row.sku} · {row.name}</span><span className="mt-1 block text-xs leading-5 text-[var(--ink-4)]">{row.issues?.[0]?.message || 'Stock sources do not align.'}</span><span className="mt-2 inline-flex items-center text-xs font-bold text-[var(--brand-700)]">Trace ledger <ArrowRight className="ml-1 h-3 w-3"/></span></span></div></Link>)}
          {!reconciliationRows.some((row) => row.status !== 'ok') && !pendingRequests.length && !openTransfers.length ? <div className="p-7 text-center"><CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600"/><p className="mt-3 font-black text-[var(--ink)]">No blocking exception</p><p className="mt-1 text-sm text-[var(--ink-4)]">Counts, transfers and balances have no current action in this desk.</p></div> : null}
          {pendingRequests.slice(0, 2).map((row) => <button key={row.id} type="button" onClick={() => setDesk('adjustments')} className="block w-full p-4 text-left hover:bg-[var(--bg-soft)]"><p className="text-sm font-black text-[var(--ink)]">Approval · {row.product?.internalCode || row.product?.sku}</p><p className="mt-1 text-xs text-[var(--ink-4)]">{row.type.replaceAll('_', ' ')} {isStone(row.product) ? sqftText(row.quantity) : row.quantity} · {row.lot?.lotNumber}</p></button>)}
        </div>
      </aside>
    </section> : null}

    {desk === 'adjustments' ? <section className="grid gap-5 xl:grid-cols-[0.85fr_1.15fr]">
      <div className="mp-panel overflow-hidden">
        <div className="border-b border-[var(--line)] p-5"><p className="text-[11px] font-black uppercase tracking-[0.16em] text-[var(--brand-700)]">Stock correction</p><h2 className="mt-1 text-xl font-black text-[var(--ink)]">1. Select the exact physical lot</h2><p className="mt-1 text-sm text-[var(--ink-4)]">Search by SKU, item, lot, batch or GRN. A correction never targets a generic product total.</p></div>
        <div className="border-b border-[var(--line)] p-4"><label className="flex h-11 items-center rounded-r2 border border-[var(--line)] bg-[var(--surface)] px-3"><Search className="mr-2 h-4 w-4 text-[var(--ink-4)]"/><input aria-label="SKU, item, lot, supplier batch or GRN" value={lotSearch} onChange={(event) => setLotSearch(event.target.value)} placeholder="SKU, item, lot, supplier batch or GRN" className="w-full bg-transparent text-sm outline-hidden"/></label></div>
        <div className="max-h-72 overflow-y-auto divide-y divide-[var(--line)] custom-scrollbar">{visibleLots.map((lot) => { const balance = lot.balances?.[0]; const selected = lot.id === lotId; return <button key={lot.id} type="button" onClick={() => { setLotId(lot.id); setAdjustment((current) => ({ ...current, reason: '' })); }} className={cn('w-full p-4 text-left transition-colors', selected ? 'bg-[var(--brand-50)]' : 'hover:bg-[var(--bg-soft)]')}><div className="flex items-start justify-between gap-3"><ProductChoice product={lot.product}><span className="mt-0.5 block text-[13px] font-medium leading-5 text-[var(--ink-2)] [overflow-wrap:anywhere]">Lot {lot.lotNumber} · {balance?.location?.code || 'No location'} · GRN {lot.goodsReceiptLines?.[0]?.goodsReceiptNote?.grnNumber || 'opening/manual'}</span></ProductChoice><span className="shrink-0 text-right text-sm font-black text-[var(--ink)]">{isStone(lot.product) ? sqftText(balance?.onHand) : Number(balance?.onHand || 0).toLocaleString('en-IN')}<span className="block text-xs font-semibold text-[var(--ink-4)]">on hand</span></span></div></button>; })}{!visibleLots.length ? <p className="p-8 text-center text-sm text-[var(--ink-4)]">No active lot matches this search.</p> : null}</div>
        <div className="border-t border-[var(--line)] bg-[var(--bg-soft)] p-5"><h3 className="font-black text-[var(--ink)]">2. Describe the correction</h3>{selectedLot ? <div className="mt-3 rounded-r3 border border-[var(--line)] bg-[var(--surface)] p-3"><p className="text-sm font-black text-[var(--ink)]">{selectedLot.product?.internalCode || selectedLot.product?.sku}</p><p className="mt-1 text-xs text-[var(--ink-4)]">{selectedLot.lotNumber} · {selectedLot.balances?.[0]?.location?.name} · available {isStone(selectedLot.product) ? sqftText(selectedLot.balances?.[0]?.available) : selectedLot.balances?.[0]?.available || 0}</p>{canSendBack ? <Link href={`/dashboard/supplier-returns?lot=${selectedLot.id}`} className="inline-flex min-h-11 items-center text-[13px] font-semibold text-[var(--brand-700)] underline underline-offset-2">Send back to supplier</Link> : null}</div> : <p className="mt-2 text-sm text-[var(--ink-4)]">Choose a lot above to unlock the request.</p>}<div className="mt-3 grid gap-3 sm:grid-cols-[1fr_8rem]"><label className="text-xs font-bold text-[var(--ink-4)]">Adjustment type<select value={adjustment.type} onChange={(event) => setAdjustment({ ...adjustment, type: event.target.value, reason: '' })} className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"><option value="increase">Increase on hand</option><option value="decrease">Decrease available</option><option value="damage">Mark damaged</option><option value="damage_release">Release damaged</option><option value="hold">Place on hold</option><option value="hold_release">Release hold</option><option value="scrap_damage">Scrap damaged</option></select></label><label className="text-xs font-bold text-[var(--ink-4)]">{isStone(selectedLot?.product) ? 'Sq ft' : 'Quantity'}<Input className="mt-1" type="number" min={isStone(selectedLot?.product) ? 0.01 : 1} step={isStone(selectedLot?.product) ? 0.01 : 1} value={adjustment.quantity} onChange={(event) => setAdjustment({ ...adjustment, quantity: event.target.value })} placeholder="Enter qty" data-needs-value/></label></div>{canBeWastage ? <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-[var(--ink-2)]"><input type="checkbox" className="h-5 w-5 accent-[var(--brand-600)]" checked={isWastage} onChange={(event) => setAdjustment((current) => ({ ...current, reason: event.target.checked ? wastageLabel : '' }))} />{wastageLabel}</label> : null}{isWastage ? null : <ReasonPicker key={`${reasonUse}:${lotId}`} className="mt-3" use={reasonUse} onChange={(reason) => setAdjustment((current) => ({ ...current, reason }))} />}<Button className="mt-3 w-full" disabled={requestState.loading || !lotId || !adjustment.reason} onClick={submitAdjustment}><ClipboardCheck className="mr-2 h-4 w-4"/>Submit for independent approval</Button></div>
      </div>
      <div className="mp-panel overflow-hidden">
        <div className="flex flex-col justify-between gap-3 border-b border-[var(--line)] p-5 sm:flex-row sm:items-end"><div><p className="text-[11px] font-black uppercase tracking-[0.16em] text-[var(--brand-700)]">Decision register</p><h2 className="mt-1 text-xl font-black text-[var(--ink)]">Pending work and full audit trail</h2></div><select aria-label="Show requests" value={requestStatus} onChange={(event) => setRequestStatus(event.target.value)} className="h-10 rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="pending">Pending approval</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="all">All decisions</option></select></div>
        <div className="divide-y divide-[var(--line)]">{shownRequests.map((row) => <div key={row.id} className="p-4"><div className="grid gap-3 md:grid-cols-[1fr_auto] md:items-start"><div><div className="flex flex-wrap items-center gap-2"><p className="font-black text-[var(--ink)]">{row.product?.internalCode || row.product?.sku} · {row.lot?.lotNumber}</p><span className={cn('rounded-full border px-2.5 py-1 text-xs font-black uppercase tracking-wider', statusTone(row.status))}>{statusLabel(row.status)}</span></div><p className="mt-1 text-sm text-[var(--ink-3)]">{row.type.replaceAll('_', ' ')} · <b>{isStone(row.product) ? sqftText(row.quantity) : `${row.quantity} units`}</b> · {row.location?.code}</p><p className="mt-1 text-xs leading-5 text-[var(--ink-4)]">{row.reason}</p>{row.stoneSum?.needsOwner ? <p className="mt-1 text-[13px] font-medium text-[var(--warning-fg)]">{row.stoneSum.percent}% of the stone used since the last count is missing{row.stoneSum.lost ? `, with ${sqftText(row.stoneSum.lost)} already lost` : ''}. The limit is {row.stoneSum.limit}%. {isOwner ? 'Check it before you approve.' : 'Only the owner or an admin can approve it.'}</p> : null}</div>{row.status === 'pending' ? <div className="flex gap-2">{row.stoneSum?.needsOwner && !isOwner ? null : <Button size="sm" disabled={decideState.loading} onClick={() => decide({ variables: { id: row.id, action: 'approve' } })}><Check className="mr-1.5 h-4 w-4"/>Approve</Button>}<Button size="sm" variant="outline" onClick={() => { setRejectingId(rejectingId === row.id ? '' : row.id); setRejectReason(''); }}><X className="mr-1.5 h-4 w-4"/>Reject</Button></div> : <p className="text-xs font-semibold text-[var(--ink-4)]">Decided {row.decidedAt ? new Date(row.decidedAt).toLocaleString('en-IN') : '—'}</p>}</div>{rejectingId === row.id ? <div className="mt-3 stack-3 rounded-r3 border border-[var(--line)] bg-[var(--bg-soft)] p-3"><ReasonPicker use="stock_refused" label="Why is it refused?" onChange={setRejectReason} /><Button variant="destructive" disabled={!rejectReason || decideState.loading} onClick={() => decide({ variables: { id: row.id, action: 'reject', input: { reason: rejectReason } } })}>Confirm rejection</Button></div> : null}</div>)}{!shownRequests.length ? <div className="p-10 text-center"><CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600"/><p className="mt-3 font-black text-[var(--ink)]">No {requestStatus === 'all' ? '' : requestStatus} adjustment request</p><p className="mt-1 text-sm text-[var(--ink-4)]">The register will retain every submitted and decided request.</p></div> : null}</div>
      </div>
    </section> : null}

    {desk === 'close' ? <section className="grid gap-5 xl:grid-cols-[0.85fr_1.15fr]">
      <div className="mp-panel overflow-hidden">
        <div className="border-b border-[var(--line)] p-5"><p className="text-[11px] font-black uppercase tracking-[0.16em] text-[var(--brand-700)]">Close assistant</p><h2 className="mt-1 text-xl font-black text-[var(--ink)]">Lock only a proven period</h2><p className="mt-1 text-sm leading-6 text-[var(--ink-4)]">A close needs the matching posted count and no unfinished transfer. This desk also surfaces reconciliation risk before the irreversible lock.</p></div>
        <div className="stack-4 p-5"><div className="grid gap-3 sm:grid-cols-2"><label className="text-xs font-bold text-[var(--ink-4)]">Period type<select value={period.periodType} onChange={(event) => setPeriod({ ...period, periodType: event.target.value, countSessionId: '' })} className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3"><option value="monthly">Monthly</option><option value="year_end">Year end</option></select></label><label className="text-xs font-bold text-[var(--ink-4)]">{period.periodType === 'monthly' ? 'Month' : 'Financial year'}{period.periodType === 'monthly' ? <Input className="mt-1" type="month" max={lastClosableMonth} value={period.periodKey} onChange={(event) => setPeriod({ ...period, periodKey: event.target.value, countSessionId: '' })}/> : <select value={period.periodKey} onChange={(event) => setPeriod({ ...period, periodKey: event.target.value, countSessionId: '' })} className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3">{closableYears.map((key) => <option key={key} value={key}>{key} (April to March)</option>)}</select>}</label></div><p className="text-xs text-[var(--ink-4)]">Only a period that has ended can be closed. The snapshot is the stock on its last day.</p><label className="block text-xs font-bold text-[var(--ink-4)]">Posted physical count<select value={period.countSessionId} onChange={(event) => setPeriod({ ...period, countSessionId: event.target.value })} className="mt-1 h-11 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"><option value="">Select exact period count</option>{eligibleCounts.map((count) => <option key={count.id} value={count.id}>{count.countNumber} · {count.periodKey} · variance {count.totalVariance || 0}</option>)}</select></label>{!eligibleCounts.length ? <Link href="/dashboard/inventory/stock-count" className="flex items-center justify-between rounded-r3 border border-amber-200 bg-amber-50 p-3 text-sm font-bold text-amber-900"><span>No posted {period.periodType.replace('_', '-')} count matches {period.periodKey || 'this period'}.</span><span className="inline-flex items-center">Create count <ArrowRight className="ml-1 h-3.5 w-3.5"/></span></Link> : null}<label className="block text-xs font-bold text-[var(--ink-4)]">Review evidence / close note<Input className="mt-1" value={period.notes} onChange={(event) => setPeriod({ ...period, notes: event.target.value })} placeholder="Count reviewed, transfers cleared, exceptions resolved"/></label></div>
        <div className="border-t border-[var(--line)] bg-[var(--bg-soft)] p-5"><Button className="w-full" disabled={closeState.loading || !closeReady} onClick={() => close({ variables: { input: { periodType: period.periodType, periodKey: period.periodKey, countSessionId: period.countSessionId || undefined, notes: period.notes } } })}><Ban className="mr-2 h-4 w-4"/>Close and lock {period.periodKey || 'period'}</Button><p className="mt-2 text-center text-xs text-[var(--ink-4)]">Closing prevents stock postings dated inside this period. It does not delete or rewrite ledger history.</p></div>
      </div>
      <div className="stack-5"><div className="mp-panel overflow-hidden"><div className="border-b border-[var(--line)] p-5"><p className="text-[11px] font-black uppercase tracking-[0.16em] text-[var(--brand-700)]">Release gate</p><h2 className="mt-1 text-xl font-black text-[var(--ink)]">Four checks before lock</h2></div><div className="divide-y divide-[var(--line)]">{closeChecks.map((check) => <div key={check.label} className="flex items-start gap-3 p-4"><span className={cn('mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full', check.complete ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800')}>{check.complete ? <Check className="h-4 w-4"/> : <AlertTriangle className="h-4 w-4"/>}</span><div><p className="font-black text-[var(--ink)]">{check.label}</p><p className="mt-1 text-sm text-[var(--ink-4)]">{check.detail}</p></div></div>)}</div></div>
        <div className="mp-panel overflow-hidden"><div className="flex items-center justify-between border-b border-[var(--line)] p-5"><div><p className="text-[11px] font-black uppercase tracking-[0.16em] text-[var(--brand-700)]">Closed period register</p><h2 className="mt-1 text-xl font-black text-[var(--ink)]">Snapshot history</h2></div><History className="h-5 w-5 text-[var(--ink-4)]"/></div><div className="divide-y divide-[var(--line)]">{closes.slice(0, 8).map((row) => <div key={row.id} className="grid gap-2 p-4 sm:grid-cols-[1fr_auto_auto] sm:items-center"><div><p className="font-black text-[var(--ink)]">{row.closeNumber} · {row.periodKey}</p><p className="mt-1 text-xs text-[var(--ink-4)]">{row.periodType.replace('_', ' ')} · {row.status === 'reopened' ? 'Reopened' : row.closedAt ? `Closed ${new Date(row.closedAt).toLocaleDateString('en-IN')}` : row.status}</p>{row.status === 'closed' ? <button type="button" onClick={() => setReopenRow(row)} className="mt-1 min-h-9 text-xs font-black text-[var(--brand-700)] underline">Reopen</button> : null}</div><p className="text-sm font-bold tabular-nums text-[var(--ink-3)]">{splitText(row.totalQuantity, row.metadata?.stoneSqft)}</p><p className="text-sm font-black tabular-nums text-[var(--ink)]">₹{Number(row.totalValue || 0).toLocaleString('en-IN')}</p></div>)}{!closes.length ? <p className="p-8 text-center text-sm text-[var(--ink-4)]">No period has been closed yet.</p> : null}</div></div>
      </div>
    </section> : null}
  </StockControlWorkspace>;
}
