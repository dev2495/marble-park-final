'use client';

import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { StatusPill, type StatusTone } from '@/components/ui/status-pill';
import { Block, Empty, Fact, Pill } from './tab-parts';
import { CashBalanceNote } from './dispatch-checks';
import { dateTimeText, money, qtyText } from './order-format';

const SLIP: Record<string, [string, StatusTone]> = {
  pending: ['Loading', 'warning'], dispatched: ['On the road', 'info'], delivered: ['Delivered', 'success'], failed_delivery: ['Delivery failed', 'danger'], cancelled: ['Cancelled', 'neutral'],
};
const PROOF: Record<string, string> = { signed_challan: 'signed slip', otp: 'OTP', photo: 'photo', signature: 'signature', manual: 'entered by staff' };
const LINK = 'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-[var(--line-strong)] px-3 text-sm font-semibold text-[var(--ink-2)] hover:bg-[var(--bg-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]';

/** The order's dispatch slips with their goods and proof, failed deliveries and returns. */
export function DispatchTab({ detail }: { detail: any }) {
  const { challans = [], returns = [], failedDeliveries = [] } = detail.dispatch || {};
  const orderId = detail.order.id;
  const due = Number(detail.order?.due || 0);
  return (
    <div className="space-y-8">
      {detail.order?.paymentMode === 'cash' && due > 0 && detail.order?.status !== 'cancelled' ? <CashBalanceNote due={due} orderId={orderId} /> : null}
      <Block title="Dispatch slips" hint="Each slip with what is on it and who received it.">
        {challans.length ? <div className="space-y-3">{challans.map((slip: any) => {
          const [label, tone] = SLIP[slip.status] || [slip.status, 'neutral'];
          return (
            <article key={slip.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold tabular-nums text-[var(--ink)]">{slip.challanNumber}</p>
                  <StatusPill tone={tone as StatusTone}>{label}</StatusPill>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a href={slip.pdfUrl} target="_blank" rel="noreferrer" className={LINK}><ExternalLink className="h-4 w-4" aria-hidden="true" />Open slip</a>
                  {detail.canDispatch && slip.status !== 'cancelled' ? <Link href={`/dashboard/dispatch?search=${encodeURIComponent(slip.challanNumber)}`} className={LINK}>See it in Dispatch</Link> : null}
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Fact label="Made" value={dateTimeText(slip.createdAt) || 'Not kept'} />
                <Fact label="Left the godown" value={dateTimeText(slip.dispatchedAt) || 'Not yet'} />
                <Fact label="Delivered" value={dateTimeText(slip.deliveredAt) || 'Not yet'} />
                <Fact label="How it went" value={slip.transportMode === 'self_pickup' ? `Customer pickup${slip.driverName ? `, ${slip.driverName}` : ''}` : [slip.vehicleNumber, slip.driverName, slip.transporterName].filter(Boolean).join(', ') || 'Not entered'} />
              </div>
              <ul className="mt-3 divide-y divide-[var(--line)] border-t border-[var(--line)]">
                {slip.lines.map((row: any) => {
                  // "Not all delivered" splits an item into what the customer kept and what came back.
                  const back = row.status === 'returned';
                  return (
                    <li key={row.id} className="grid gap-1 py-2.5 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
                      <div className="min-w-0">
                        <p className="font-medium text-[var(--ink)] [overflow-wrap:anywhere]">{row.name || row.sku}</p>
                        <p className="text-[13px] text-[var(--ink-3)] [overflow-wrap:anywhere]">{[row.sku, row.lotNumber && `Batch ${row.lotNumber}`].filter(Boolean).join(', ')}</p>
                      </div>
                      <p className="text-[13px] tabular-nums text-[var(--ink-2)]">
                        {qtyText(row.packed, row)}{back ? ' came back to the godown' : row.delivered ? ' delivered' : row.sent ? ' sent' : ' on the slip'}{row.returned && !back ? `, ${qtyText(row.returned, row)} returned later` : ''}
                      </p>
                    </li>
                  );
                })}
              </ul>
              {slip.proof ? (
                <div className="mt-1 rounded-lg bg-[var(--success-bg)] px-3 py-2.5 text-[13px] text-[var(--success-fg)]">
                  Received by {slip.proof.receivedByName || 'the customer'}{slip.proof.receivedByPhone ? ` (${slip.proof.receivedByPhone})` : ''}, {PROOF[slip.proof.proofType] || 'entered by staff'}{slip.proof.capturedAt ? `, ${dateTimeText(slip.proof.capturedAt)}` : ''}
                  {slip.proof.proofUrl ? <> <a href={slip.proof.proofUrl} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-4">Open photo</a></> : null}
                  {slip.proof.notes ? <span className="block">{slip.proof.notes}</span> : null}
                </div>
              ) : null}
            </article>
          );
        })}</div> : <Empty>No slip yet. The dispatch desk makes one when the goods go.</Empty>}
      </Block>

      <Block title="Failed deliveries">
        {failedDeliveries.length ? <ul className="space-y-2">{failedDeliveries.map((row: any) => (
          <li key={`${row.challanId}-${row.at}`} className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm">
            <p className="font-semibold text-[var(--danger-fg)]">{[row.challanNumber || 'Slip', dateTimeText(row.at), row.who].filter(Boolean).join(', ')}</p>
            <p className="mt-0.5 text-[var(--ink-2)]">{row.reason || 'No reason written'}</p>
            {row.status ? <p className="mt-0.5 text-[13px] text-[var(--ink-3)]">Slip now: {(SLIP[row.status] || [String(row.status).replaceAll('_', ' ')])[0]}</p> : null}
          </li>
        ))}</ul> : <Empty>No delivery has failed.</Empty>}
      </Block>

      <Block title="Returns">
        {returns.length ? <div className="space-y-3">{returns.map((row: any) => (
          <article key={row.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-[var(--ink)]">{row.returnNumber}</p>
              <Pill status={row.status} />
            </div>
            <p className="mt-1 text-[13px] text-[var(--ink-3)]">{[row.reason, dateTimeText(row.receivedAt || row.createdAt)].filter(Boolean).join(', ')}</p>
            <ul className="mt-2 text-sm text-[var(--ink-2)]">{row.lines.map((line: any) => <li key={line.id}>{qtyText(line.quantity, line)} of {line.name || line.sku}, {String(line.disposition || '').replaceAll('_', ' ')}</li>)}</ul>
            {row.creditNote ? <p className="mt-2 text-[13px] text-[var(--ink-3)]">Credit note {row.creditNote.creditNoteNumber}, {money(row.creditNote.amount)}</p> : null}
          </article>
        ))}</div> : <Empty>No goods have come back.</Empty>}
      </Block>
    </div>
  );
}
