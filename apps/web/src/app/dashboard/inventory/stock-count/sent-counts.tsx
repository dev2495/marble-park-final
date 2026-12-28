'use client';

import { useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusPill } from '@/components/ui/status-pill';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { useBusyAction } from '@/hooks/use-busy-action';
import { isStone, stockQty } from '@/lib/stone';
import { cn } from '@/lib/utils';
import { StoneSumList, day, signed } from './count-row';
import { serverMessage } from '@/lib/server-errors';

const APPROVE = gql`mutation ApproveStockCountSession($id: ID!) { approveStockCountSession(id: $id) }`;
const REJECT = gql`mutation RejectStockCountSession($id: ID!, $reason: String!) { rejectStockCountSession(id: $id, reason: $reason) }`;

const STATUS: Record<string, { label: string; tone: 'warning' | 'success' | 'neutral' | 'danger' }> = {
  draft: { label: 'Not sent', tone: 'neutral' }, submitted: { label: 'Waiting', tone: 'warning' }, posted: { label: 'Approved', tone: 'success' }, rejected: { label: 'Rejected', tone: 'danger' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};
const KIND: Record<string, string> = { cycle: 'Spot count', monthly: 'Month-end count', year_end: 'Year-end count' };
export const isWaiting = (session: any) => ['draft', 'submitted'].includes(session.status);
const overLimit = (session: any) => (session.lines || []).filter((line: any) => line.metadata?.stoneSum?.needsOwner);

/** Counts already sent: look at the differences, then approve or reject. */
export function SentCounts({ sessions, selectedId, onSelect, isOwner, onChanged }: { sessions: any[]; selectedId: string; onSelect: (id: string) => void; isOwner: boolean; onChanged: () => unknown }) {
  const [status, setStatus] = useState('all');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [approve] = useMutation(APPROVE);
  const [reject] = useMutation(REJECT);
  const busy = useBusyAction();
  const shown = status === 'all' ? sessions : sessions.filter((session) => session.status === status);
  const current = shown.find((session) => session.id === selectedId) || shown.find(isWaiting) || shown[0];
  const over = current ? overLimit(current) : [];
  const different = (current?.lines || []).filter((line: any) => Number(line.variance));
  const run = (key: string, work: () => Promise<unknown>) => busy.run(key, async () => {
    setError('');
    try { await work(); setRejecting(false); setReason(''); await onChanged(); } catch (caught: any) { setError(serverMessage(caught, 'Could not save. Try again.')); }
  });

  if (!sessions.length) return <div className="mp-panel"><EmptyState title="No counts sent yet" description="A count appears here once it is sent for approval." /></div>;
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <section className="mp-panel overflow-hidden" aria-label="Counts">
        <div className="border-b border-[var(--line)] p-3">
          <select aria-label="Show counts" value={status} onChange={(event) => setStatus(event.target.value)} className="h-11 w-full rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]">
            <option value="all">All counts</option>{Object.entries(STATUS).map(([value, row]) => <option key={value} value={value}>{row.label}</option>)}
          </select>
        </div>
        <ul className="max-h-[32rem] overflow-y-auto">
          {shown.map((session) => (
            <li key={session.id} className="border-b border-[var(--line)] last:border-b-0">
              <button type="button" aria-current={current?.id === session.id ? 'true' : undefined} onClick={() => { onSelect(session.id); setError(''); }} className={cn('w-full px-4 py-3 text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)]', current?.id === session.id ? 'bg-[var(--brand-50)]' : 'hover:bg-[var(--bg-soft)]')}>
                <span className="flex items-center justify-between gap-2"><span className="text-[15px] font-semibold text-[var(--ink)]">{session.countNumber}</span><StatusPill tone={STATUS[session.status]?.tone || 'neutral'}>{STATUS[session.status]?.label || session.status}</StatusPill></span>
                <span className="mt-0.5 block text-[13px] text-[var(--ink-4)]">{session.location?.name || 'All godowns'}, {session.lines?.length || 0} {session.lines?.length === 1 ? 'batch' : 'batches'}, {day(session.submittedAt || session.createdAt)}</span>
              </button>
            </li>
          ))}
          {!shown.length ? <li className="px-4 py-8 text-center text-sm text-[var(--ink-4)]">No counts here.</li> : null}
        </ul>
      </section>
      {current ? (
        <section className="mp-panel overflow-hidden" aria-labelledby="count-title">
          <div className="stack-3 border-b border-[var(--line)] px-4 py-4 sm:px-5">
            <div>
              <h2 id="count-title" className="text-lg font-semibold text-[var(--ink)]">{current.countNumber}</h2>
              <p className="text-sm text-[var(--ink-3)]">{KIND[current.countType] || 'Count'}{current.periodKey ? ` for ${current.periodKey}` : ''}, {current.location?.name || 'all godowns'}. {different.length ? `${different.length} of ${current.lines.length} ${different.length === 1 ? 'differs' : 'differ'} from the system.` : 'Everything matches the system.'}</p>
              {current.notes ? <p className="mt-1 text-sm text-[var(--ink-3)]">Note: {current.notes}</p> : null}
              {current.status === 'rejected' && current.metadata?.rejectReason ? <p className="mt-1 text-sm text-[var(--ink-3)]">Rejected: {current.metadata.rejectReason}</p> : null}
              {current.status === 'posted' ? <p className="mt-1 text-sm text-[var(--ink-3)]">Stock was changed to what was counted{current.postedAt ? ` on ${day(current.postedAt)}` : ''}.</p> : null}
            </div>
            {isWaiting(current) && over.length ? <p className="rounded-lg bg-[var(--warning-bg)] px-4 py-3 text-sm font-medium text-[var(--warning-fg)]">{over.length === 1 ? `${over[0].product?.name || over[0].product?.sku} is short by ${over[0].metadata.stoneSum.percent}%` : `${over.length} stone batches are short`}, above the {over[0].metadata.stoneSum.limit}% limit. {isOwner ? 'Check them before you approve.' : 'Only the owner or an admin can approve this count.'}</p> : null}
            {error && !rejecting ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-4 py-3 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
            {isWaiting(current) ? (
              <div className="flex flex-wrap gap-2">
                {!over.length || isOwner ? <Button className="h-11" loading={busy.isBusy('approve')} disabled={Boolean(busy.busyKey)} onClick={() => run('approve', () => approve({ variables: { id: current.id } }))}>{different.length ? `Approve and change ${different.length} ${different.length === 1 ? 'batch' : 'batches'}` : 'Approve count'}</Button> : null}
                <Button className="h-11" variant="outline" disabled={Boolean(busy.busyKey)} onClick={() => { setError(''); setRejecting(true); }}>Reject count</Button>
              </div>
            ) : null}
          </div>
          <ul>
            {(current.lines || []).map((line: any) => {
              const variance = Number(line.variance || 0);
              const sum = line.metadata?.stoneSum;
              return (
                <li key={line.id} className="border-b border-[var(--line)] px-4 py-3 last:border-b-0 sm:px-5">
                  <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
                    <div className="min-w-0 flex-[1_1_14rem]"><p className="text-[15px] font-semibold text-[var(--ink)]">{line.product?.name || line.product?.sku}</p><p className="text-[13px] text-[var(--ink-4)]">{line.product?.internalCode || line.product?.sku}{line.lot?.lotNumber ? `, batch ${line.lot.lotNumber}` : ''}</p></div>
                    <div className="text-sm tabular-nums text-[var(--ink-3)]"><p>System {stockQty(line.expectedQuantity, line.product)}</p><p>Counted <b className="text-[var(--ink)]">{stockQty(line.countedQuantity, line.product)}</b></p></div>
                    <p className={cn('min-w-[8rem] text-sm font-semibold tabular-nums sm:text-right', variance ? 'text-[var(--warning-fg)]' : 'text-[var(--success-fg)]')}>{variance ? signed(variance, line.product) : 'Matches'}</p>
                  </div>
                  {line.reason ? <p className="mt-1 text-[13px] text-[var(--ink-3)]">Reason: {line.reason}</p> : null}
                  {sum && isStone(line.product) ? (
                    <details className="mt-1">
                      <summary className="inline-flex min-h-11 cursor-pointer items-center text-[13px] font-medium text-[var(--brand-700)] underline underline-offset-2">{sum.short ? `${sum.percent}% short of the stone used. See how it adds up` : 'See how it adds up'}</summary>
                      <div className="max-w-sm pb-2"><StoneSumList sum={sum} /></div>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <ConfirmDialog open={rejecting} onOpenChange={(open) => { setRejecting(open); if (!open) { setReason(''); setError(''); } }} title={`Reject ${current?.countNumber || 'this count'}?`} description="Stock does not change. Count the items again if needed." confirmLabel="Reject count" tone="danger" busy={busy.isBusy('reject')} confirmDisabled={!reason} onConfirm={() => run('reject', () => reject({ variables: { id: current.id, reason } }))}>
        <ReasonPicker use="stock_refused" label="Why is it rejected?" error={error || undefined} onChange={setReason} />
      </ConfirmDialog>
    </div>
  );
}
