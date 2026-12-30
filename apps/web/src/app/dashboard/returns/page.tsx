'use client';
import { statusLabel } from '@/lib/utils';

import { useMemo, useState, useEffect, useRef } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { AlertTriangle, CheckCircle2, PackageCheck, RotateCcw, Search, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { isStone, sqftText, stockNumber } from '@/lib/stone';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { QueryErrorBanner, QueryLoading } from '@/components/query-state';
import { NoAccessState, isAccessRefused } from '@/components/no-access-state';
import { useIsDispatch } from '@/hooks/use-view-role';
import { useBusyAction } from '@/hooks/use-busy-action';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { StatusPill } from '@/components/ui/status-pill';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { exactRupees } from '@/lib/payment-reminder';

const DATA = gql`
  query ReturnsPage($search: String, $receive: Boolean!) {
    returnableDispatchLines(search: $search, take: 120) @include(if: $receive)
    returnOrders(take: 60, search: $search)
    stockLocations(status: "active") @include(if: $receive)
  }
`;

const VIEWER = gql`query ReturnsViewer { me { id effectivePermissions } }`;

const CREATE = gql`
  mutation CreateReturnOrder($input: ReturnOrderInput!) {
    createReturnOrder(input: $input)
  }
`;

const money = exactRupees;

export default function ReturnsPage() {
  const [search, setSearch] = useState('');
  // Global search links here with ?search=… so the page opens on that record.
  useEffect(() => { const value = new URLSearchParams(window.location.search).get('search'); if (value) setSearch(value); }, []);
  const [selectedLineId, setSelectedLineId] = useState('');
  const [qty, setQty] = useState('1');
  const [reason, setReason] = useState('');
  const [disposition, setDisposition] = useState('inspect');
  const [locationId, setLocationId] = useState('');
  const [refundMode, setRefundMode] = useState('none');
  const [refundAmount, setRefundAmount] = useState('');
  const [returnKey, setReturnKey] = useState(() => crypto.randomUUID());
  const searchText = useDebouncedValue(search.trim(), 300);
  // Taking goods back needs the Returns right. Anyone else on this page sees what came back.
  const { data: viewer, error: viewerError, refetch: refetchViewer } = useQuery(VIEWER);
  const canReceive = (viewer?.me?.effectivePermissions || []).includes('returns.manage');
  const canSendBack = (viewer?.me?.effectivePermissions || []).includes('supplier_returns.manage');
  const { data, loading: listLoading, error: listError, refetch } = useQuery(DATA, { skip: !viewer?.me, variables: { search: searchText || undefined, receive: canReceive }, fetchPolicy: 'cache-and-network' });
  const error = listError || viewerError;
  const loading = listLoading || (!viewer?.me && !viewerError);
  const [create, createState] = useMutation(CREATE, {
    onCompleted: () => {
      setSelectedLineId(''); setQty('1'); setReason(''); setDisposition('inspect'); setRefundMode('none'); setRefundAmount(''); setReturnKey(crypto.randomUUID()); refetch();
    },
  });

  const lines = useMemo<any[]>(() => data?.returnableDispatchLines || [], [data?.returnableDispatchLines]);
  const returns = useMemo<any[]>(() => data?.returnOrders || [], [data?.returnOrders]);
  const locations = useMemo<any[]>(() => (data?.stockLocations || []).filter((row: any) => row.code !== 'IN-TRANSIT'), [data?.stockLocations]);
  const defaultLocationId = locations.find((row: any) => row.defaultStockScope)?.id || locations[0]?.id || '';
  const selected = lines.find((row) => row.id === selectedLineId) || null;
  // A walk-in has no account to keep money on.
  const walkIn = selected?.challan?.customerId === 'walk-in-customer';
  useEffect(() => { if (walkIn) setRefundMode((mode) => (mode === 'refund' ? mode : 'none')); }, [walkIn]);
  const formPanelRef = useRef<HTMLDivElement>(null);
  const { isBusy, run } = useBusyAction();
  useUnsavedChanges(Boolean(selected && (reason || refundMode !== 'none')), 'A return is half filled in. Leave without saving?');
  // On a small screen the return form sits below the list, so bring it into view when a line is tapped.
  const revealForm = () => window.setTimeout(() => { formPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); formPanelRef.current?.querySelector<HTMLElement>('input, select')?.focus({ preventScroll: true }); }, 60);
  // Dispatch takes the goods back; the office decides about the money.
  const seesMoney = !useIsDispatch();
  const receiveLocationId = locationId || defaultLocationId;

  const submit = () => run('create-return', async () => { await submitInner(); });
  const submitInner = async () => {
    const quantity = Number(qty || 0);
    if (!selected || quantity <= 0 || quantity > Number(selected.returnableQuantity || 0) || !receiveLocationId) return;
    await create({ variables: { input: {
      salesOrderId: selected.salesOrderId,
      challanId: selected.challanId,
      customerId: selected.challan?.customerId,
      locationId: receiveLocationId,
      reason,
      refundMode: refundMode === 'none' ? undefined : refundMode,
      refundAmount: refundMode === 'none' ? 0 : Number(refundAmount || 0),
      receive: true,
      idempotencyKey: returnKey,
      lines: JSON.stringify([{ dispatchLineId: selected.id, productId: selected.productId, sku: selected.sku, name: selected.name, ...(isStone(selected) ? { sqft: quantity } : { quantity }), disposition }]),
      metadata: { source: 'delivered_challan_return', challanNumber: selected.challan?.challanNumber },
    } } });
  };

  // The menu shows this page to some roles whose rights do not cover returns: say so calmly.
  if (error && isAccessRefused(error) && !data) return <NoAccessState area="returns" pageTitle="Returns" />;

  return <div className="stack-5 pb-10">
    <header className="mp-page-header">
      <div><p className="mp-eyebrow">Returns</p><h1 className="mp-page-title">Returns from delivered slips</h1><p className="mp-page-sub">{canReceive ? 'Choose the delivered line, enter how much came back and its condition. The goods go back to the lot they came from.' : 'Goods customers have sent back.'}</p></div>
      <div className={`grid gap-2 text-center ${canReceive ? 'grid-cols-2' : 'grid-cols-1'}`}>{canReceive ? <div className="rounded-md border border-[var(--line)] bg-[var(--surface)] px-4 py-3"><p className="text-xl font-semibold tabular-nums text-[var(--ink)]">{loading && !data ? '…' : lines.length}</p><p className="text-xs text-[var(--ink-4)]">Returnable lines</p></div> : null}<div className="rounded-md border border-[var(--line)] bg-[var(--surface)] px-4 py-3"><p className="text-xl font-semibold tabular-nums text-[var(--ink)]">{loading && !data ? '…' : returns.length}</p><p className="text-xs text-[var(--ink-4)]">Recent returns</p></div></div>
    </header>
    {error ? <QueryErrorBanner error={error} onRetry={() => (viewer?.me ? refetch() : refetchViewer())} /> : null}
    {!viewer?.me && !viewerError ? <QueryLoading label="Loading returns..."/> : null}
    {createState.error ? <QueryErrorBanner error={createState.error} /> : null}
    <section className={`grid gap-4 ${canReceive ? 'xl:grid-cols-[1.1fr_0.9fr]' : ''}`}>
      <div className="mp-panel overflow-hidden">
        <div className="border-b border-[var(--line)] p-4"><div className="flex h-10 items-center rounded-md border border-[var(--line)] bg-[var(--bg-soft)] px-3"><Search className="mr-2 h-4 w-4 text-[var(--ink-4)]"/><input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search returns by order, slip, customer, mobile, SKU or return number" placeholder="Order, slip, customer, mobile, SKU or return no." className="w-full bg-transparent text-sm outline-hidden"/></div></div>
        {!canReceive ? null : <>
        {loading && !lines.length ? <div className="p-5"><QueryLoading label="Loading delivered items..."/></div> : null}
        <div className="max-h-[38rem] divide-y divide-[var(--line)] overflow-y-auto">{lines.map((line: any) => <button key={line.id} type="button" onClick={() => { setSelectedLineId(line.id); setReason(''); setQty('1'); revealForm(); }} className={`grid w-full gap-3 p-4 text-left sm:grid-cols-[1fr_auto] ${selectedLineId === line.id ? 'bg-[var(--brand-50)]' : 'hover:bg-[var(--bg-soft)]'}`}><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="font-semibold text-[var(--ink)]">{line.sku}</span><span className="rounded bg-[var(--bg-soft)] px-2 py-1 text-xs text-[var(--ink-4)]">{line.lot?.lotNumber}</span></div><p className="mt-1 truncate text-sm text-[var(--ink-3)]">{line.name}</p><p className="mt-2 text-xs text-[var(--ink-4)]">{line.challan?.challanNumber} · {line.salesOrder?.orderNumber} · {line.challan?.customer?.name}</p></div><div className="text-left sm:text-right"><p className="text-xl font-semibold tabular-nums text-[var(--ink)]">{stockNumber(line.returnableQuantity, line)}</p><p className="text-xs text-[var(--ink-4)]">{isStone(line) ? 'sq ft returnable' : 'returnable'}</p><p className="mt-2 text-xs text-[var(--ink-4)]">{line.location?.code}</p></div></button>)}</div>
        {!loading && !error && !lines.length ? <div className="grid min-h-56 place-items-center p-6 text-center"><div><CheckCircle2 className="mx-auto h-8 w-8 text-emerald-700"/><p className="mt-3 font-semibold text-[var(--ink)]">No delivered quantity is awaiting return</p></div></div> : null}
        </>}
      </div>
      <div className="stack-4">
        {!canReceive ? null : <div ref={formPanelRef} className="mp-panel scroll-mt-20 p-4"><div className="flex items-center gap-2"><RotateCcw className="h-5 w-5 text-[var(--brand-700)]"/><h2 className="text-lg font-semibold text-[var(--ink)]">Receive return</h2></div>{selected ? <div className="mt-4 stack-3"><div className="rounded-md border border-[var(--line)] bg-[var(--bg-soft)] p-3"><p className="font-semibold text-[var(--ink)]">{selected.sku} · {selected.name}</p><p className="mt-1 text-xs text-[var(--ink-4)]">Source {selected.challan?.challanNumber} · lot {selected.lot?.lotNumber} · maximum {isStone(selected) ? sqftText(selected.returnableQuantity) : selected.returnableQuantity}</p></div><div className="grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-[var(--ink-4)]">{isStone(selected) ? 'Sq ft' : 'Quantity'}<Input className="mt-1" type="number" min={isStone(selected) ? 0.01 : 1} step={isStone(selected) ? 0.01 : 1} max={selected.returnableQuantity} value={qty} onChange={(event) => setQty(event.target.value)} placeholder="Enter qty" data-needs-value/></label><label className="text-xs font-semibold text-[var(--ink-4)]">Receive at<select value={receiveLocationId} onChange={(event) => setLocationId(event.target.value)} className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm">{locations.map((row: any) => <option key={row.id} value={row.id}>{row.code} · {row.name}</option>)}</select></label></div><label className="block text-xs font-semibold text-[var(--ink-4)]">Inspection outcome<select value={disposition} onChange={(event) => setDisposition(event.target.value)} className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"><option value="inspect">Hold for inspection</option><option value="resell">Return to available stock</option><option value="damaged">Damaged stock</option><option value="supplier_return">Return to supplier hold</option><option value="scrap">Scrap / write-off queue</option></select></label>{seesMoney ? <div className="grid gap-3 sm:grid-cols-2"><label className="text-xs font-semibold text-[var(--ink-4)]">Financial action<select value={refundMode} onChange={(event) => setRefundMode(event.target.value)} className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"><option value="none">No refund now</option>{walkIn ? null : <option value="store_credit">Store credit</option>}<option value="refund">Cash refund paid now</option>{walkIn ? null : <option value="order_adjustment">Adjust customer balance</option>}</select></label>{refundMode !== 'none' ? <label className="text-xs font-semibold text-[var(--ink-4)]">Amount<Input className="mt-1" type="number" min={0} value={refundAmount} onChange={(event) => setRefundAmount(event.target.value)} placeholder="Enter amount ₹" data-needs-value/></label> : null}</div> : null}<ReasonPicker key={`${selected.id}:${returnKey}`} use="customer_return" label="Why did it come back?" onChange={setReason} /><div className="flex items-center justify-between gap-3"><p className="text-xs text-[var(--ink-4)]">{!seesMoney ? 'This takes the goods back into the godown. The office settles the money.' : refundMode === 'none' ? 'Stock only. If the item is not invoiced yet, the invoice leaves the returned quantity out.' : refundMode === 'refund' ? `Cash ${money(Number(refundAmount || 0))} goes out of the cash drawer now.` : `Credit ${money(Number(refundAmount || 0))} first reduces the invoice these goods were billed on; anything left stays as customer credit.`}</p><Button onClick={submit} disabled={createState.loading || isBusy('create-return') || !reason || Number(qty || 0) <= 0 || Number(qty || 0) > Number(selected.returnableQuantity || 0)}><PackageCheck className="mr-2 h-4 w-4"/>Post received return</Button></div></div> : <div className="grid min-h-64 place-items-center text-center"><div><ShieldCheck className="mx-auto h-8 w-8 text-[var(--ink-5)]"/><p className="mt-3 font-semibold text-[var(--ink)]">Select a delivered line</p><p className="mt-1 text-sm text-[var(--ink-4)]">Lot and quantity controls will load here.</p></div></div>}</div>}
        <div className="mp-panel overflow-hidden"><div className="border-b border-[var(--line)] p-4"><h2 className="text-lg font-semibold text-[var(--ink)]">Recent return register</h2></div><div tabIndex={0} role="region" aria-label="Recent returns" className={`${canReceive ? 'max-h-72' : 'max-h-[70vh]'} divide-y divide-[var(--line)] overflow-y-auto`}>{returns.map((row: any) => <div key={row.id} className="p-3"><div className="flex items-start justify-between gap-3"><div><p className="font-semibold text-[var(--ink)]">{row.returnNumber}</p><p className="mt-1 text-xs text-[var(--ink-4)]">{row.reason}</p></div><StatusPill tone={row.status === 'received' ? 'success' : 'warning'}>{statusLabel(row.status)}</StatusPill></div>{seesMoney && Number(row.refundAmount || 0) > 0 ? <p className="mt-2 text-xs font-semibold text-[var(--ink-3)]">{row.refundMode?.replace('_', ' ')} · {money(row.refundAmount)}</p> : null}{(row.lines || []).map((line: any) => <p key={line.id} className="mt-1 text-xs text-[var(--ink-4)]">{line.sku} · {isStone(line) ? sqftText(line.quantity) : line.quantity} · {String(line.disposition || '').replaceAll('_', ' ')}</p>)}{canSendBack && (row.lines || []).some((line: any) => line.disposition === 'supplier_return') ? <Link href="/dashboard/supplier-returns?new=customer_return" className="mt-1 inline-flex min-h-11 items-center text-[13px] font-semibold text-[var(--brand-700)] underline-offset-2 hover:underline">Send to the supplier</Link> : null}</div>)}</div></div>
      </div>
    </section>
    {selected && Number(qty || 0) > Number(selected.returnableQuantity || 0) ? <div className="flex items-center gap-2 text-sm font-semibold text-red-700"><AlertTriangle className="h-4 w-4"/>Quantity exceeds the delivered balance.</div> : null}
  </div>;
}
