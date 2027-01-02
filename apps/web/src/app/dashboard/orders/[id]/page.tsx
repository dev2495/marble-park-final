'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { ArrowLeft, Download, FileText, Phone } from 'lucide-react';
import { QueryErrorBanner } from '@/components/query-state';
import { NoAccessState, isAccessRefused } from '@/components/no-access-state';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { CustomerLink } from '@/components/customers/customer-link';
import { StatusPill, type StatusTone } from '@/components/ui/status-pill';
import { useBusyAction } from '@/hooks/use-busy-action';
import { describeApolloError } from '@/lib/apollo-errors';
import { tabKeys } from '@/lib/tab-keys';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { CommissionPanel } from '@/components/accounts/order-commission';
import { Block } from '../_components/tab-parts';
import { CANCEL_ROLES, CancelOrderDialog } from '../_components/cancel-order-dialog';
import { DispatchTab } from '../_components/dispatch-tab';
import { HistoryTab } from '../_components/history-tab';
import { MoneyTab } from '../_components/money-tab';
import { NextStepAction, reserveNowText, type FreeStockRow } from '../_components/next-step';
import { HeaderActions, LineActions } from '../_components/order-actions';
import { dateText, money, qtyOrDash, qtyText, statusLabel } from '../_components/order-format';
import { SupplyTab } from '../_components/supply-tab';

const DETAIL = gql`query SalesOrderDetail($id: ID!) { salesOrderDetail(id: $id) }`;
const ME = gql`query OrderPageMe { me { id role effectivePermissions } }`;
const FREE_STOCK = gql`query OrderFreeStock($salesOrderId: ID) { waitingOrdersWithFreeStock(salesOrderId: $salesOrderId) }`;
const RERUN = gql`mutation ReserveForOrder($salesOrderId: ID) { rerunStockAllocation(salesOrderId: $salesOrderId) }`;

const TABS: Array<[string, string]> = [['dispatch', 'Dispatch'], ['supply', 'Supply'], ['money', 'Money'], ['history', 'History']];

function orderTone(status: string): StatusTone {
  const value = String(status || '').toLowerCase();
  if (value === 'cancelled') return 'danger';
  if (value === 'delivered' || value === 'dispatched') return 'success';
  if (value === 'pending_inward') return 'warning';
  if (['partial_dispatch', 'partial_ready', 'ready_to_pick'].includes(value)) return 'info';
  return 'neutral';
}

/** "Reserved 40 Box of SKU for this order. 20 Box went to SO/2026/0044, which was ahead in the queue." */
function describeFill(result: any, orderId: string, orderNumber: string) {
  const filled: any[] = Array.isArray(result?.filled) ? result.filled : [];
  if (!filled.length) return 'Nothing could be reserved right now. No free stock matches what this order is waiting for.';
  const text = (row: any) => `${Number(Number(row.quantity || 0).toFixed(2)).toLocaleString('en-IN')} ${String(row.unit || '').toLowerCase() === 'box' ? 'Box' : String(row.unit || 'pc').toLowerCase()} of ${row.sku}`;
  const mine = filled.filter((row) => row.salesOrderId === orderId);
  const others = filled.filter((row) => row.salesOrderId !== orderId);
  return [
    mine.length ? `Reserved ${mine.map(text).join(', ')} for ${orderNumber}.` : `Nothing was reserved for ${orderNumber}.`,
    others.length ? `${others.map((row) => `${text(row)} went to ${row.orderNumber}`).join('; ')}, which is earlier in the queue.` : '',
  ].filter(Boolean).join(' ');
}

export default function OrderPage() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id || '');
  const [tab, setTab] = useState('dispatch');
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('tab');
    if (requested && TABS.some(([key]) => key === requested)) setTab(requested);
  }, []);
  const chooseTab = (next: string) => {
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url.toString());
  };

  const { data, loading, error, refetch } = useQuery(DETAIL, { variables: { id }, skip: !id, fetchPolicy: 'cache-and-network' });
  const { data: meData } = useQuery(ME);
  const { data: freeData, refetch: refetchFree } = useQuery(FREE_STOCK, { variables: { salesOrderId: id }, skip: !id, errorPolicy: 'ignore', fetchPolicy: 'cache-and-network' });
  const [runAllocation] = useMutation(RERUN);
  const busy = useBusyAction();
  const [cancelling, setCancelling] = useState<any>(null);
  const [notice, setNotice] = useState<{ text: string; href?: string } | null>(null);
  const [actionError, setActionError] = useState('');

  const detail = data?.salesOrderDetail;
  const me = meData?.me || null;
  const freeRows: FreeStockRow[] = useMemo(() => (Array.isArray(freeData?.waitingOrdersWithFreeStock) ? freeData.waitingOrdersWithFreeStock : []), [freeData]);
  const reload = useCallback(async () => { await Promise.all([refetch(), refetchFree().catch(() => undefined)]); }, [refetch, refetchFree]);

  const reserveNow = () => busy.run('reserve-now', async () => {
    setActionError('');
    try {
      const result = (await runAllocation({ variables: { salesOrderId: id } })).data?.rerunStockAllocation;
      setNotice({ text: describeFill(result, id, detail?.order?.orderNumber || 'this order') });
      await reload();
    } catch (failure) {
      setActionError(describeApolloError(failure, 'ReserveForOrder').message);
    }
  });

  useDocumentTitle(detail?.order?.orderNumber ? `Order ${detail.order.orderNumber}` : null);

  if (error && !data && isAccessRefused(error)) return <NoAccessState area="this order" pageTitle="Order" />;
  if (!detail) {
    return (
      <div className="stack-5 pb-10">
        <Link href="/dashboard/orders" className="inline-flex min-h-10 items-center gap-1.5 text-sm font-bold text-[var(--brand-700)]"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Order book</Link>
        {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
        {loading ? <div role="status" aria-label="Loading order" className="stack-3"><Skeleton className="h-32 w-full" /><Skeleton className="h-48 w-full" /></div> : null}
        {!loading && !error ? <EmptyState icon={FileText} title="Order not found" description="It may have been removed, or the link is wrong." /> : null}
      </div>
    );
  }

  const order = detail.order;
  // A credit order is followed for dispatch only: no received, no balance.
  const onCredit = detail.money?.tracked === false;
  const customer = detail.customer || {};
  const party = detail.party || {};
  const step = detail.nextStep;
  const canCancel = Boolean(detail.canCancel) && CANCEL_ROLES.includes(String(me?.role || ''));
  const reserveText = reserveNowText(freeRows, id);
  const ctx = { detail, me, onChanged: reload, notify: (text: string) => setNotice({ text }) };

  return (
    <div className="stack-6 pb-10">
      <CancelOrderDialog
        order={cancelling}
        onClose={() => setCancelling(null)}
        onDone={async (result) => { setNotice({ text: result.notice, href: result.href }); await reload(); }}
      />
      <Link href="/dashboard/orders" className="inline-flex min-h-10 items-center gap-1.5 text-sm font-bold text-[var(--brand-700)]"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Order book</Link>
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {actionError ? <p role="alert" className="rounded-r4 border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm font-semibold text-[var(--danger-fg)]">{actionError}</p> : null}
      {notice ? <div role="status" className="flex items-start justify-between gap-3 rounded-r4 border border-[var(--line)] bg-[var(--success-bg)] px-4 py-3 text-sm font-semibold text-[var(--success-fg)]"><span>{notice.text}{notice.href ? <> <a href={notice.href} className="underline">Open customer account</a></> : null}</span><button type="button" onClick={() => setNotice(null)} className="min-h-9 shrink-0 text-xs underline">Close</button></div> : null}

      <section className="mp-page-header">
        <div className="contents">
          <div className="min-w-0 stack-3">
            <div className="flex flex-wrap items-center gap-2">
              <p className="mp-eyebrow">Sales order</p>
              <StatusPill tone={orderTone(detail.fulfilmentStatus)} className="capitalize">{statusLabel(detail.fulfilmentStatus)}</StatusPill>
              {order.deliverComplete ? <StatusPill tone="info">Deliver complete only</StatusPill> : null}
            </div>
            <h1 className="mp-page-title break-words">{order.orderNumber}</h1>
            <div className="stack-1 text-sm font-semibold text-[var(--ink-3)]">
              <p className="break-words text-base font-black text-[var(--ink)]"><CustomerLink id={customer.id} name={party.label || customer.name} /></p>
              {party.isOtherName ? <p className="text-xs text-[var(--ink-4)]">Bill to {party.billTo?.name}. Customer {customer.name}.</p> : null}
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ink-4)]">
                {customer.mobile ? <a href={`tel:${customer.mobile}`} className="inline-flex min-h-8 items-center gap-1 font-bold text-[var(--ink-3)]"><Phone className="h-3.5 w-3.5" aria-hidden="true" />{customer.mobile}</a> : null}
                {customer.city ? <span>{customer.city}</span> : null}
                {detail.quote ? <Link href={`/dashboard/quotes/${detail.quote.id}`} className="font-bold text-[var(--brand-700)] hover:underline">Quote {detail.quote.quoteNumber || detail.quote.id}</Link> : <span className="font-bold text-[var(--brand-700)]">Direct sales order</span>}
                {detail.owner?.name ? <span>Sales: {detail.owner.name}</span> : null}
                {order.architectName ? <span>Architect: {order.architectName}</span> : null}
              </p>
            </div>
          </div>
          <div className="mp-page-actions flex-col items-stretch gap-3 sm:items-end">
            <NextStepAction
              step={step}
              reserve={reserveText ? { text: reserveText, busy: busy.isBusy('reserve-now'), onClick: () => reserveNow() } : null}
              className="sm:items-end"
            />
            <div className="flex flex-wrap items-center gap-2 sm:justify-end">
              <a href={order.pdfUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-black uppercase"><Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />PDF</a>
              <HeaderActions {...ctx} />
              {canCancel ? <button type="button" disabled={busy.isBusy()} onClick={() => setCancelling({ id: order.id, orderNumber: order.orderNumber, customerId: order.customerId || customer.id })} className="inline-flex min-h-10 items-center rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-black uppercase text-[var(--danger)] disabled:opacity-50">Cancel order</button> : null}
            </div>
          </div>
        </div>
      </section>

      <section className="mp-card grid grid-cols-2 gap-4 rounded-r5 border border-[var(--line)] p-4 shadow-xs sm:grid-cols-3 lg:grid-cols-6" aria-label="Order summary">
        {[
          ['Status', statusLabel(order.status)],
          ['Promise date', order.promisedDate ? dateText(order.promisedDate) : 'Not set'],
          ['Payment', onCredit ? 'On credit' : `${statusLabel(order.paymentMode)} · ${statusLabel(order.paymentStatus)}`],
          ...(onCredit ? [['Terms', order.paymentTerms || 'Not set']] : [['Received', money(detail.money?.received ?? order.advanceAmount)]]),
          ['Order value', money(order.totalAmount)],
          ...(Number(order.chargesTotal) > 0 ? [['With freight and charges of', money(order.chargesTotal)]] : []),
          ...(onCredit ? [] : [['Balance due', money(order.due)]]),
        ].map(([label, value]) => (
          <div key={label} className="min-w-0">
            <p className="text-[11px] font-black uppercase tracking-[0.12em] text-[var(--ink-5)]">{label}</p>
            <p className={`mt-1 break-words text-sm font-black capitalize tabular-nums ${label === 'Balance due' && Number(order.due) > 0 ? 'text-[var(--danger-fg)]' : 'text-[var(--ink)]'}`}>{value}</p>
          </div>
        ))}
      </section>

      <section aria-label="Order lines" className="overflow-hidden rounded-r5 border border-[var(--line)] bg-[var(--surface)] shadow-xs">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
          <h2 className="text-sm font-black uppercase tracking-[0.12em] text-[var(--ink-3)]">Lines</h2>
          <p className="text-xs font-semibold text-[var(--ink-4)]">Every quantity is in the line's own unit. Ordered {detail.quantities?.text?.ordered || '0'}{detail.quantities?.text?.waiting && detail.quantities.text.waiting !== '0' ? ` · waiting ${detail.quantities.text.waiting}` : ''}</p>
        </div>
        <div className="hidden grid-cols-[1.5fr_0.7fr_1.2fr_0.8fr_0.6fr_0.6fr_0.6fr_1.2fr_1fr] gap-3 border-b border-[var(--line)] bg-[var(--muted)] px-4 py-2.5 text-[11px] font-black uppercase tracking-[0.12em] text-[var(--ink-4)] lg:grid">
          <span>Item</span><span>Ordered</span><span>Ready</span><span>Picked</span><span>Sent</span><span>Delivered</span><span>Returned</span><span>Waiting</span><span>Actions</span>
        </div>
        <div className="divide-y divide-[var(--line)]">
          {(detail.lines || []).map((line: any) => {
            const freeForLine = freeRows.filter((row) => row.salesOrderLineId === line.id && Number(row.canFillQuantity) > 0);
            const cell = 'min-w-0 text-sm font-bold tabular-nums text-[var(--ink)]';
            const caption = 'mb-0.5 block text-[10px] font-black uppercase tracking-[0.12em] text-[var(--ink-5)] lg:hidden';
            return (
              <article key={line.id} className="grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-4 lg:grid-cols-[1.5fr_0.7fr_1.2fr_0.8fr_0.6fr_0.6fr_0.6fr_1.2fr_1fr] lg:items-start lg:gap-3">
                <div className="col-span-2 min-w-0 lg:col-span-1">
                  <p className="break-words font-black text-[var(--ink)]">{line.sku}</p>
                  <p className="break-words text-xs font-semibold text-[var(--ink-4)]">{[line.name, line.area].filter(Boolean).join(' · ')}</p>
                  {line.cuts?.length ? <p className="break-words text-xs text-[var(--ink-3)]">{line.cuts.join('; ')}</p> : null}
                  {line.remark ? <p className="whitespace-pre-line break-words text-xs text-[var(--ink-2)]">Remark: {line.remark}</p> : null}
                  {line.isSpecialOrder ? <StatusPill tone="info" className="mt-1">Special order</StatusPill> : null}
                </div>
                <div className={cell}><span className={caption}>Ordered</span>{qtyText(line.ordered, line)}{line.soldBy === 'BOX' && line.piecesPerBox > 1 ? <span className="block text-xs font-semibold text-[var(--ink-4)]">{Math.round(line.ordered * line.piecesPerBox).toLocaleString('en-IN')} pc</span> : null}</div>
                <div className={cell}>
                  <span className={caption}>Ready</span>
                  <span className={line.ready > 0 ? 'text-[var(--success-fg)]' : ''}>{qtyOrDash(line.ready, line)}</span>
                  {(line.holds || []).map((hold: any) => <span key={`${hold.lotId}-${hold.locationId}`} className="block text-xs font-semibold text-[var(--ink-4)]">{[hold.lotNumber && `Lot ${hold.lotNumber}`, hold.locationName].filter(Boolean).join(' · ')} ({qtyText(hold.quantity, line)})</span>)}
                </div>
                <div className={cell}>
                  <span className={caption}>Picked</span>{qtyOrDash(line.picked, line)}
                  {(line.picks || []).map((pick: any) => <span key={pick.pickLineId} className="block text-xs font-semibold text-[var(--ink-4)]">{pick.pickNumber} · {statusLabel(pick.pickStatus)}</span>)}
                </div>
                <div className={cell}><span className={caption}>Sent</span>{qtyOrDash(line.sent, line)}</div>
                <div className={cell}><span className={caption}>Delivered</span>{qtyOrDash(line.delivered, line)}</div>
                <div className={cell}><span className={caption}>Returned</span>{qtyOrDash(line.returned, line)}</div>
                <div className={cell}>
                  <span className={caption}>Waiting</span>
                  <span className={line.waiting > 0 ? 'text-[var(--warning-fg)]' : ''}>{qtyOrDash(line.waiting, line)}</span>
                  {line.waitingText ? <span className="block text-xs font-semibold text-[var(--ink-4)]">({line.waitingText})</span> : null}
                </div>
                <div className="col-span-2 flex flex-wrap items-center gap-2 lg:col-span-1">
                  {line.toPick > 0 && detail.canDispatch ? <Link href={`/dashboard/dispatch?order=${encodeURIComponent(order.id)}&action=pick`} className="inline-flex min-h-9 items-center rounded-lg border border-[var(--line)] px-2.5 text-xs font-black uppercase">Pick</Link> : null}
                  {freeForLine.length ? <button type="button" onClick={() => reserveNow()} disabled={busy.isBusy()} className="inline-flex min-h-9 items-center rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] px-2.5 text-xs font-black uppercase text-[var(--warning-fg)] disabled:opacity-60">Reserve now</button> : null}
                  <LineActions {...ctx} line={line} />
                </div>
              </article>
            );
          })}
        </div>
      </section>

      <section aria-label="Order details" className="stack-4">
        <div className="flex gap-1 overflow-x-auto border-b border-[var(--line)]" role="tablist" onKeyDown={tabKeys} aria-label="Order details">
          {TABS.map(([key, label]) => <button key={key} id={`order-tab-${key}`} role="tab" type="button" aria-selected={tab === key} aria-controls={`order-panel-${key}`} onClick={() => chooseTab(key)} className={`min-h-11 shrink-0 border-b-2 px-4 py-2 text-sm font-bold transition ${tab === key ? 'border-[var(--brand-700)] text-[var(--brand-700)]' : 'border-transparent text-[var(--ink-4)] hover:text-[var(--ink)]'}`}>{label}{key === 'money' && order.paymentMode === 'cash' && Number(order.due) > 0 ? <span className="ml-1.5 rounded-full bg-[var(--danger-bg)] px-2 py-0.5 text-xs font-black tabular-nums text-[var(--danger-fg)]">{money(order.due)} due</span> : null}</button>)}
        </div>
        <div role="tabpanel" id={`order-panel-${tab}`} aria-labelledby={`order-tab-${tab}`}>
          {tab === 'dispatch' ? <DispatchTab detail={detail} /> : null}
          {tab === 'supply' ? <SupplyTab detail={detail} /> : null}
          {tab === 'money' ? <div className="stack-5"><MoneyTab detail={detail} onChanged={reload} />{(me?.effectivePermissions || []).includes('commission.manage') && order.status !== 'cancelled' ? <Block title="Architect commission" hint="Only management and people with the commission right see this."><div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4"><CommissionPanel salesOrderId={order.id} /></div></Block> : null}</div> : null}
          {tab === 'history' ? <HistoryTab detail={detail} /> : null}
        </div>
      </section>
    </div>
  );
}
