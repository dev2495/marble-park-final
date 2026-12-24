'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { AlertTriangle, Banknote, CalendarCheck, CalendarClock, ChevronRight, IndianRupee, MessageCircle, Phone, Receipt, Search, Truck, WalletCards } from 'lucide-react';
import { CustomerLink } from '@/components/customers/customer-link';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill, type StatusTone } from '@/components/ui/status-pill';
import { QueryErrorBanner } from '@/components/query-state';
import { NoAccessState, isAccessRefused } from '@/components/no-access-state';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { STAGE_LABEL, dayLabel, daysAgo, exactRupees, indiaToday, rupees } from '@/lib/payment-reminder';
import { PromiseDialog, RecordPaymentDialog, ReminderDialog, type CashTarget } from './cash-money-dialogs';

// Cash orders that still owe money: the working list on the order book ("Payment due") and on
// Customer accounts ("Cash orders due"). Dispatched-but-unpaid comes first, oldest dispatch first.

const CASH_DUE = gql`
  query CashOrdersDueBoard($stage: String, $ownerId: ID, $minDays: Int, $search: String, $take: Int) {
    cashOrdersDue(stage: $stage, ownerId: $ownerId, minDays: $minDays, search: $search, take: $take)
  }
`;

const STAGES: Array<[string, string]> = [
  ['sent', 'Dispatched · payment pending'],
  ['not_dispatched', 'Not dispatched yet'],
  ['delivered', 'Delivered'],
  ['all', 'All due'],
];

function stageTone(stage: string): StatusTone {
  if (stage === 'delivered') return 'success';
  if (stage === 'dispatched' || stage === 'part_dispatched') return 'info';
  return 'neutral';
}

export function CashDueBoard({ variant }: { variant: 'orders' | 'collections' }) {
  const [stage, setStage] = useState(variant === 'orders' ? 'sent' : 'all');
  const [ownerId, setOwnerId] = useState('');
  const [minDays, setMinDays] = useState(0);
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search, 250);
  const { data, loading, error, refetch } = useQuery(CASH_DUE, {
    variables: { stage, ownerId: ownerId || null, minDays: minDays || null, search: debounced || null, take: 300 },
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: true,
  });
  const [paying, setPaying] = useState<CashTarget | null>(null);
  const [reminding, setReminding] = useState<CashTarget | null>(null);
  const [promising, setPromising] = useState<CashTarget | null>(null);
  const [notice, setNotice] = useState('');

  const board = data?.cashOrdersDue;
  const rows: any[] = board?.rows || [];
  const totals = board?.totals || {};
  const owners: any[] = board?.owners || [];
  const filtered = stage !== 'all' || ownerId || minDays || debounced;
  const today = indiaToday();
  const target = (row: any): CashTarget => ({ salesOrderId: row.salesOrderId, orderNumber: row.orderNumber, customer: row.customer, billToLabel: row.billToLabel, whatsappNumber: row.whatsappNumber, bill: row.bill, received: row.received, credits: row.credits, balance: row.balance, chargesTotal: row.chargesTotal, cashWaiting: row.cashWaiting });
  const refresh = async () => { await refetch(); };

  const tiles = useMemo(() => [
    { label: 'Total due on cash orders', value: rupees(totals.totalDue), note: `${Number(totals.dueOrders || 0)} order${totals.dueOrders === 1 ? '' : 's'}`, icon: WalletCards, tone: '' },
    { label: 'Dispatched, not paid', value: rupees(totals.dispatchedUnpaid), note: `${Number(totals.dispatchedUnpaidOrders || 0)} order${totals.dispatchedUnpaidOrders === 1 ? '' : 's'} · goods already sent`, icon: Truck, tone: Number(totals.dispatchedUnpaid || 0) > 0 ? 'danger' : '', onClick: () => setStage('sent') },
    { label: 'Collected today', value: rupees(totals.collectedToday), note: 'On cash orders', icon: Banknote, tone: 'success' },
    { label: 'Collected this month', value: rupees(totals.collectedThisMonth), note: 'On cash orders', icon: IndianRupee, tone: '' },
  ], [totals]);

  if (error && !data && isAccessRefused(error)) return <NoAccessState area="cash orders due" />;

  return (
    <section className="stack-4" aria-label="Cash orders with money due">
      {notice ? <div role="status" className="flex items-start justify-between gap-3 rounded-r4 border border-[var(--line)] bg-[var(--success-bg)] px-4 py-3 text-sm font-semibold text-[var(--success-fg)]"><span>{notice}</span><button type="button" className="min-h-8 shrink-0 text-xs underline" onClick={() => setNotice('')}>Close</button></div> : null}
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}

      <div className="grid gap-px overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--line)] sm:grid-cols-2 xl:grid-cols-4">
        {tiles.map((tile) => {
          const body = <>
            <tile.icon className={`h-5 w-5 ${tile.tone === 'danger' ? 'text-[var(--danger-fg)]' : tile.tone === 'success' ? 'text-[var(--success-fg)]' : 'text-[var(--brand-700)]'}`} aria-hidden="true" />
            <p className="mt-3 text-[11px] font-bold uppercase tracking-[0.12em] text-[var(--ink-4)]">{tile.label}</p>
            <p className={`mt-1 text-2xl font-black tabular-nums ${tile.tone === 'danger' ? 'text-[var(--danger-fg)]' : 'text-[var(--ink)]'}`}>{loading && !board ? '…' : tile.value}</p>
            <p className="mt-1 text-xs text-[var(--ink-4)]">{tile.note}</p>
          </>;
          return tile.onClick
            ? <button key={tile.label} type="button" onClick={tile.onClick} className="bg-[var(--surface)] p-4 text-left transition hover:bg-[var(--bg-soft)]">{body}</button>
            : <div key={tile.label} className="bg-[var(--surface)] p-4">{body}</div>;
        })}
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex gap-2 overflow-x-auto" role="group" aria-label="Dispatch stage">
          {STAGES.map(([value, label]) => <button key={value} type="button" aria-pressed={stage === value} onClick={() => setStage(value)} className={`min-h-10 shrink-0 rounded-xl px-3 text-xs font-black uppercase tracking-wider ${stage === value ? 'bg-[var(--ink)] text-[var(--surface)]' : 'bg-[var(--muted)] text-[var(--ink-3)]'}`}>{label}</button>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {owners.length > 1 ? <select aria-label="Salesperson" value={ownerId} onChange={(event) => setOwnerId(event.target.value)} className="h-10 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All salespeople</option>{owners.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select> : null}
          <select aria-label="Days since dispatch" value={minDays} onChange={(event) => setMinDays(Number(event.target.value))} className="h-10 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value={0}>Any days since dispatch</option><option value={3}>3+ days since dispatch</option><option value={7}>7+ days</option><option value={15}>15+ days</option><option value={30}>30+ days</option></select>
          <label className="relative block min-w-[14rem] flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-4)]" aria-hidden="true" /><input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search order, customer or mobile" placeholder="Order, customer or mobile" className="h-10 w-full rounded-xl border border-[var(--line)] bg-[var(--surface)] pl-9 pr-3 text-sm font-semibold outline-hidden focus:border-[var(--brand-500)] focus:ring-4 focus:ring-[var(--ring)]" /></label>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--surface)]">
        <div className="hidden grid-cols-[1.25fr_0.9fr_0.8fr_1fr_auto] gap-4 border-b border-[var(--line)] bg-[var(--bg-soft)] px-5 py-3 text-[11px] font-bold uppercase tracking-[0.1em] text-[var(--ink-4)] lg:grid">
          <span>Order / customer</span><span>Dispatch</span><span className="text-right">Balance due</span><span>Follow-up</span><span className="w-[21rem] text-right">Actions</span>
        </div>
        {loading && !board ? <div role="status" aria-label="Loading cash orders due" className="stack-3 p-5"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div> : null}
        {board && !rows.length ? (
          <EmptyState
            icon={WalletCards}
            title={filtered ? 'No cash orders match this view' : 'No money is due on cash orders'}
            description={filtered ? 'Change the stage, days or search to see other orders.' : 'Every cash order is paid in full. Orders with a balance show up here as soon as they are made.'}
            action={filtered ? <Button variant="outline" onClick={() => { setStage('all'); setOwnerId(''); setMinDays(0); setSearch(''); }}>Show all due</Button> : undefined}
          />
        ) : null}
        <ul className="divide-y divide-[var(--line)]">
          {rows.map((row) => {
            const promiseLate = row.promise?.promisedOn && row.promise.promisedOn < today;
            return (
              <li key={row.salesOrderId} className="grid gap-3 px-5 py-4 lg:grid-cols-[1.25fr_0.9fr_0.8fr_1fr_auto] lg:items-center">
                <div className="min-w-0">
                  <Link href={`/dashboard/orders/${row.salesOrderId}?tab=money`} className="text-base font-black text-[var(--ink)] hover:underline">{row.orderNumber}</Link>
                  <p className="mt-0.5 truncate text-sm font-bold text-[var(--ink-2)]"><CustomerLink id={row.customer?.id} name={row.billToLabel || row.customer?.name} /></p>
                  <p className="text-xs font-semibold text-[var(--ink-4)]">{[row.customer?.mobile, row.customer?.city, row.owner?.name ? `Sales: ${row.owner.name}` : null].filter(Boolean).join(' · ')}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2 lg:block">
                  <StatusPill tone={stageTone(row.stage)}>{STAGE_LABEL[row.stage] || row.stage}</StatusPill>
                  <p className={`text-xs font-bold lg:mt-1 ${Number(row.daysSinceDispatch) >= 7 ? 'text-[var(--danger-fg)]' : 'text-[var(--ink-4)]'}`}>{row.daysSinceDispatch == null ? `Ordered ${dayLabel(row.createdAt)}` : row.daysSinceDispatch === 0 ? 'Sent today' : `Sent ${row.daysSinceDispatch} day${row.daysSinceDispatch === 1 ? '' : 's'} ago`}</p>
                </div>
                <div className="lg:text-right">
                  <p className="text-xl font-black tabular-nums text-[var(--danger-fg)]">{rupees(row.balance)}</p>
                  <p className="text-xs font-semibold tabular-nums text-[var(--ink-4)]">of {rupees(row.bill)} · paid {rupees(row.received)}</p>
                  {Number(row.cashWaiting) > 0 ? <p className="text-[13px] font-semibold tabular-nums text-[var(--warning-fg)]">{exactRupees(row.cashWaiting)} waiting for the office</p> : null}
                </div>
                <div className="stack-0.5 text-xs font-semibold">
                  <p className={row.lastReminder ? 'text-[var(--ink-3)]' : 'text-[var(--ink-5)]'}>{row.lastReminder ? <><MessageCircle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />Reminded {daysAgo(row.lastReminder.at)}{row.lastReminder.by ? ` by ${row.lastReminder.by}` : ''}{row.reminderCount > 1 ? ` · ${row.reminderCount} times` : ''}</> : 'Not reminded yet'}</p>
                  {row.promise?.promisedOn ? <p className={promiseLate ? 'font-bold text-[var(--danger-fg)]' : 'text-[var(--success-fg)]'}><CalendarCheck className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{promiseLate ? 'Promise missed: ' : 'Promised to pay '}{dayLabel(row.promise.promisedOn)}{row.promise.note ? ` · ${row.promise.note}` : ''}</p> : null}
                  {row.lastPaymentAt ? <p className="text-[var(--ink-4)]">Last payment {daysAgo(row.lastPaymentAt)}</p> : null}
                </div>
                <div className="flex flex-wrap items-center gap-2 lg:w-[21rem] lg:flex-nowrap lg:justify-end">
                  {board?.canRecordPayment ? <Button size="sm" onClick={() => setPaying(target(row))}><Receipt className="mr-1.5 h-4 w-4" aria-hidden="true" />Record payment</Button> : null}
                  {board?.canRemind ? <Button size="sm" variant="outline" onClick={() => setReminding(target(row))} aria-label={`WhatsApp reminder for ${row.orderNumber}`} title="WhatsApp reminder" className="text-[#1f8f4e]"><MessageCircle className="h-4 w-4" aria-hidden="true" /></Button> : null}
                  {row.customer?.mobile ? <Button size="sm" variant="outline" asChild><a href={`tel:${row.customer.mobile}`} aria-label={`Call ${row.customer?.name || 'customer'}`} title="Call"><Phone className="h-4 w-4" aria-hidden="true" /></a></Button> : null}
                  {board?.canRemind ? <Button size="sm" variant="outline" onClick={() => setPromising(target(row))} aria-label={`Promise to pay for ${row.orderNumber}`} title="Promise to pay"><CalendarClock className="h-4 w-4" aria-hidden="true" /></Button> : null}
                  <Button size="sm" variant="ghost" asChild><Link href={`/dashboard/orders/${row.salesOrderId}?tab=money`} aria-label={`Open ${row.orderNumber}`} title="Open order"><ChevronRight className="h-4 w-4" aria-hidden="true" /></Link></Button>
                </div>
              </li>
            );
          })}
        </ul>
        {board && Number(board.total) > rows.length ? <p className="border-t border-[var(--line)] px-5 py-3 text-xs font-semibold text-[var(--ink-4)]"><AlertTriangle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />Showing the first {rows.length} of {board.total}. Use search or filters to narrow the list.</p> : null}
      </div>

      <RecordPaymentDialog target={paying} onClose={() => setPaying(null)} onDone={async (result) => { setNotice(!result?.payment ? `${exactRupees(result?.request?.amount)} for ${result?.order?.orderNumber} was sent to the office to confirm.` : `Receipt ${result.payment.receiptNumber} saved for ${result?.order?.orderNumber}. ${Number(result?.order?.balance || 0) > 0 ? `${rupees(result.order.balance)} still due.` : 'Fully paid.'}`); await refresh(); }} />
      <ReminderDialog target={reminding} onClose={() => setReminding(null)} onDone={async () => { setNotice('Reminder logged.'); await refresh(); }} />
      <PromiseDialog target={promising} onClose={() => setPromising(null)} onDone={async () => { setNotice('Promise to pay saved.'); await refresh(); }} />
    </section>
  );
}
