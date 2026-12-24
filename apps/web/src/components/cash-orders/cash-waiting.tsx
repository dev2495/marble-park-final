'use client';

import { useState } from 'react';
import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { Banknote, FileText } from 'lucide-react';
import { CustomerLink } from '@/components/customers/customer-link';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { QueryErrorBanner } from '@/components/query-state';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { describeApolloError } from '@/lib/apollo-errors';
import { dayLabel, exactRupees, modeLabel, momentLabel } from '@/lib/payment-reminder';

// Money that someone entered and nobody has confirmed yet. It is not counted anywhere until a person
// with "Confirm cash received" says it is in hand. The same rows show on Approvals, Customer accounts
// and the order's Money tab.

export const CASH_WAITING = gql`query CashWaiting($salesOrderId: ID, $customerId: ID) { cashWaiting(salesOrderId: $salesOrderId, customerId: $customerId) }`;
const CONFIRM_CASH = gql`mutation ConfirmCash($id: ID!, $keepOnAccount: Boolean) { confirmCash(id: $id, keepOnAccount: $keepOnAccount) }`;
const NOT_RECEIVED = gql`mutation CashNotReceived($id: ID!, $reason: String!) { cashNotReceived(id: $id, reason: $reason) }`;
const WITHDRAW = gql`mutation WithdrawCash($id: ID!) { withdrawCash(id: $id) }`;

type Action = { kind: 'confirm' | 'refuse' | 'withdraw'; row: any };

const word = (row: any) => (row.paymentMode === 'cash' ? 'cash' : row.paymentMode === 'other' ? 'other payment' : `${modeLabel(row.paymentMode)} payment`);

/** What happens to money the order no longer needs, or ''. */
function overText(row: any) {
  if (!(Number(row.overOrder) > 0) || !row.order) return '';
  if (row.orderCancelled) return `${row.order.orderNumber} was cancelled after this was entered. If you confirm it, the money is kept as their advance.`;
  if (row.orderOnCredit) return `${row.order.orderNumber} is a credit order, so no payment is recorded on it. If you confirm it, the money is kept as their advance.`;
  if (!(Number(row.orderBalance) > 0)) return `${row.order.orderNumber} is already paid. If you confirm it, the money is kept as their advance.`;
  return `${row.order.orderNumber} now needs only ${exactRupees(row.orderBalance)}. The other ${exactRupees(row.overOrder)} is kept as their advance.`;
}

export function CashWaitingRows({ rows, onChanged, showOrder = true }: { rows: any[]; onChanged: () => void | Promise<unknown>; showOrder?: boolean }) {
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ text: string; receipts: Array<{ id: string; receiptNumber: string }> } | null>(null);
  const [confirmCash, confirming] = useMutation(CONFIRM_CASH);
  const [refuse, refusing] = useMutation(NOT_RECEIVED);
  const [withdraw, withdrawing] = useMutation(WITHDRAW);
  const busy = confirming.loading || refusing.loading || withdrawing.loading;
  const open = (kind: Action['kind'], row: any) => { setReason(''); setError(''); setAction({ kind, row }); };

  async function run() {
    if (!action || busy) return;
    const { kind, row } = action;
    setError('');
    try {
      if (kind === 'confirm') {
        const result = (await confirmCash({ variables: { id: row.id, keepOnAccount: Number(row.overOrder) > 0 } })).data?.confirmCash;
        const receipts = [result?.payment, result?.accountPayment].filter(Boolean);
        setDone({ text: `${exactRupees(row.amount)} from ${row.customer?.name || 'the customer'} is confirmed and counts as paid.`, receipts });
      } else if (kind === 'refuse') {
        await refuse({ variables: { id: row.id, reason } });
        setDone({ text: `${row.requestedBy?.name || 'The person who entered it'} has been told that ${exactRupees(row.amount)} was not received.`, receipts: [] });
      } else {
        await withdraw({ variables: { id: row.id } });
        setDone({ text: `Your entry of ${exactRupees(row.amount)} was withdrawn.`, receipts: [] });
      }
      setAction(null);
      await onChanged();
    } catch (failure) {
      setError(describeApolloError(failure, 'CashWaiting').message);
      // Someone else may have decided it, or the order changed: show how it stands now.
      await onChanged();
    }
  }

  const row = action?.row;
  const amount = row ? exactRupees(row.amount) : '';
  const words = {
    confirm: { title: `Do you have ${amount}?`, text: row?.paymentMode === 'cash' ? 'Count the cash first. The receipt is made now and dated today. It cannot be changed later, only cancelled by an owner.' : `Check that the money has come in. The receipt is made now, dated ${dayLabel(row?.receivedAt)}.`, button: `Yes, confirm ${amount}` },
    refuse: { title: `${amount} was not received?`, text: `${row?.requestedBy?.name || 'The person who entered it'} is told, with your reason. ${row?.order ? 'The customer keeps owing this money.' : 'It is not added to the customer\'s advance.'}`, button: 'Not received' },
    withdraw: { title: `Withdraw your entry of ${amount}?`, text: 'Use this when it was entered by mistake. The office will no longer be asked to confirm it.', button: 'Withdraw entry' },
  }[action?.kind || 'confirm'];

  return (
    <div>
      {done ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 bg-[var(--success-bg)] px-4 py-3 text-sm font-medium text-[var(--success-fg)]">
          <span>{done.text}</span>
          <span className="flex flex-wrap gap-2">
            {done.receipts.map((receipt) => <Button key={receipt.id} asChild size="sm" variant="outline" className="min-h-11"><a href={`/api/pdf/receipt/${receipt.id}`} target="_blank" rel="noreferrer"><FileText className="mr-1.5 h-4 w-4" aria-hidden="true" />Receipt {receipt.receiptNumber}</a></Button>)}
            <Button size="sm" variant="ghost" className="min-h-11" onClick={() => setDone(null)}>Close</Button>
          </span>
        </div>
      ) : null}
      <ul className="divide-y divide-[var(--line)]">
        {rows.map((item) => {
          const over = overText(item);
          return (
            <li key={item.id} className="grid gap-3 px-4 py-4 sm:grid-cols-[1fr_auto] sm:items-center">
              <div className="min-w-0">
                <p className="flex flex-wrap items-baseline gap-x-2 text-base font-semibold text-[var(--ink)]">
                  <span className="tabular-nums">{exactRupees(item.amount)}</span><span className="font-medium text-[var(--ink-3)]">{word(item)}</span>
                  {showOrder ? <span className="min-w-0 break-words">from <CustomerLink id={item.customer?.id} name={item.customer?.name || 'customer'} /></span> : null}
                </p>
                <p className="mt-0.5 text-sm text-[var(--ink-3)]">
                  {showOrder ? (item.order ? <>For <Link href={`/dashboard/orders/${item.order.id}?tab=money`} className="font-semibold text-[var(--brand-700)] hover:underline">{item.order.orderNumber}</Link>. </> : 'An advance, no order yet. ') : null}
                  Taken by {item.requestedBy?.name || 'a colleague'} {momentLabel(item.requestedAt)}.
                  {item.receivedAt ? ` Came on ${dayLabel(item.receivedAt)}.` : ''}{item.reference ? ` Ref ${item.reference}.` : ''}
                </p>
                {item.notes ? <p className="mt-0.5 break-words text-sm text-[var(--ink-4)]">{item.notes}</p> : null}
                {over ? <p className="mt-1.5 rounded-lg bg-[var(--warning-bg)] px-3 py-2 text-sm text-[var(--warning-fg)]">{over}</p> : null}
              </div>
              <div className="flex flex-wrap gap-2 sm:justify-end">
                {item.canConfirm ? <>
                  <Button className="min-h-11" onClick={() => open('confirm', item)}>{item.paymentMode === 'cash' ? 'I have the cash' : 'Money is in'}</Button>
                  <Button variant="outline" className="min-h-11" onClick={() => open('refuse', item)}>Not received</Button>
                </> : item.canWithdraw ? <Button variant="outline" className="min-h-11" onClick={() => open('withdraw', item)}>Withdraw entry</Button>
                  : <p className="text-sm text-[var(--ink-4)]">Waiting for the office</p>}
              </div>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog open={Boolean(action)} onOpenChange={(next) => { if (!next) setAction(null); }} title={words.title} description={words.text} confirmLabel={words.button} cancelLabel="Go back"
        tone={action?.kind === 'confirm' ? 'default' : 'danger'} busy={busy} confirmDisabled={action?.kind === 'refuse' && !reason} onConfirm={run}>
        <div className="stack-3">
          {row && action?.kind === 'confirm' ? <p className="text-sm text-[var(--ink-2)]">From {row.customer?.name || 'the customer'}{row.order ? ` for ${row.order.orderNumber}` : ''}, taken by {row.requestedBy?.name || 'a colleague'}.{overText(row) ? ` ${overText(row)}` : ''}</p> : null}
          {row && action?.kind === 'refuse' ? <ReasonPicker key={row.id} use="cash_not_received" onChange={setReason} /> : null}
          {error ? <p role="alert" className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
        </div>
      </ConfirmDialog>
    </div>
  );
}

/** What waits on one order or one customer, set apart because it is not counted yet. Shows nothing when there is nothing. */
export function CashWaitingBlock({ rows, note, showOrder = true, onChanged }: { rows: any[]; note: string; showOrder?: boolean; onChanged: () => void | Promise<unknown> }) {
  // Once something was here it stays on screen, so "confirmed" and its receipt can be read.
  const [touched, setTouched] = useState(false);
  if (!rows.length && !touched) return null;
  return (
    <section className="overflow-hidden rounded-xl border border-[var(--warning-border)] bg-[var(--surface)]" aria-label="Waiting for the office to confirm">
      {rows.length ? <header className="px-4 pt-3">
        <h3 className="text-base font-semibold text-[var(--ink)]">Waiting for the office to confirm</h3>
        <p className="text-sm text-[var(--ink-3)]">{note}</p>
      </header> : null}
      <CashWaitingRows rows={rows} showOrder={showOrder} onChanged={async () => { setTouched(true); await onChanged(); }} />
    </section>
  );
}

/** The waiting list as a page section. `hideWhenEmpty` for screens where it is only worth showing when there is something to do. */
export function CashWaitingSection({ customerId, hideWhenEmpty = false, onChanged }: { customerId?: string; hideWhenEmpty?: boolean; onChanged?: () => void | Promise<unknown> }) {
  const { data, loading, error, refetch } = useQuery(CASH_WAITING, { variables: { customerId: customerId || null }, fetchPolicy: 'cache-and-network' });
  const list = data?.cashWaiting;
  const rows: any[] = list?.rows || [];
  // Once something was here it stays on screen, so "confirmed" and its receipt can be read.
  const [touched, setTouched] = useState(false);
  if (hideWhenEmpty && !rows.length && !touched && !error) return null;
  return (
    <section className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]" aria-labelledby={`cash-waiting-${customerId || 'all'}`}>
      <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--line)] px-4 py-3">
        <div className="min-w-0">
          <h2 id={`cash-waiting-${customerId || 'all'}`} className="text-lg font-semibold text-[var(--ink)]">Cash waiting to be confirmed</h2>
          <p className="text-sm text-[var(--ink-4)]">{list && !list.canConfirm ? 'Not counted as paid yet. The office or an owner confirms it.' : 'Count the money, then confirm. It counts as paid, and the receipt is made, at that moment.'}</p>
        </div>
        {rows.length ? <p className="text-sm font-semibold tabular-nums text-[var(--ink-2)]">{list.total} waiting, {exactRupees(list.totalAmount)}</p> : null}
      </header>
      {error ? <div className="p-4"><QueryErrorBanner error={error} onRetry={() => refetch()} /></div> : null}
      {loading && !list ? <div role="status" aria-label="Loading cash waiting" className="stack-3 p-4"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div> : null}
      {list && !rows.length && !touched ? <EmptyState icon={Banknote} title="No cash is waiting" description="Cash entered by sales shows here until someone in the office confirms it." /> : null}
      {list && (rows.length || touched) ? <CashWaitingRows rows={rows} onChanged={async () => { setTouched(true); await Promise.all([refetch(), onChanged?.()]); }} /> : null}
      {list && list.total > rows.length ? <p className="border-t border-[var(--line)] px-4 py-3 text-sm text-[var(--ink-4)]">Showing the oldest {rows.length} of {list.total}.</p> : null}
    </section>
  );
}
