'use client';

import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { Block, Empty, Fact, Pill } from './tab-parts';
import { CashBalanceNote } from './dispatch-checks';
import { dateTimeText, money, qtyText } from './order-format';

/** Pick lists, challans with their lines, delivery proof, failed deliveries and returns. */
export function DispatchTab({ detail }: { detail: any }) {
  const { picks = [], challans = [], returns = [], failedDeliveries = [] } = detail.dispatch || {};
  const orderId = detail.order.id;
  const due = Number(detail.order?.due || 0);
  return (
    <div className="space-y-8">
      {detail.order?.paymentMode === 'cash' && due > 0 && detail.order?.status !== 'cancelled' ? <CashBalanceNote due={due} orderId={orderId} /> : null}
      <Block title="Pick lists" hint="What the floor was asked to pick, lot by lot.">
        {picks.length ? <div className="grid gap-3 lg:grid-cols-2">{picks.map((pick: any) => (
          <article key={pick.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-black text-[var(--ink)]">{pick.pickNumber}</p>
              <Pill status={pick.status} />
            </div>
            <p className="mt-1 text-xs font-semibold text-[var(--ink-4)]">{[pick.location?.name, dateTimeText(pick.createdAt)].filter(Boolean).join(' · ')}</p>
            <div className="mt-3 divide-y divide-[var(--line)]">
              {pick.lines.map((row: any) => (
                <div key={row.id} className="grid gap-1 py-2 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
                  <div className="min-w-0">
                    <p className="truncate font-bold text-[var(--ink)]">{row.sku}</p>
                    <p className="text-xs font-semibold text-[var(--ink-4)]">{[row.lotNumber && `Lot ${row.lotNumber}`, row.locationName].filter(Boolean).join(' · ') || row.name}</p>
                  </div>
                  <p className="text-xs font-semibold tabular-nums text-[var(--ink-3)]">Asked {qtyText(row.requested, row)} · picked {qtyText(row.picked, row)} · packed {qtyText(row.packed, row)}</p>
                </div>
              ))}
            </div>
          </article>
        ))}</div> : <Empty>No pick list yet. The warehouse makes one from the dispatch screen.</Empty>}
      </Block>

      <Block title="Challans" hint="Each challan with what is on it and who received it.">
        {challans.length ? <div className="space-y-3">{challans.map((challan: any) => (
          <article key={challan.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-black text-[var(--ink)]">{challan.challanNumber}</p>
                <Pill status={challan.status} />
              </div>
              <div className="flex flex-wrap gap-2 text-xs font-black uppercase tracking-wider">
                <a href={challan.pdfUrl} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[var(--line)] px-2.5"><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />Slip</a>
                {detail.canDispatch ? <Link href={`/dashboard/dispatch?order=${encodeURIComponent(orderId)}`} className="inline-flex min-h-9 items-center rounded-lg border border-[var(--line)] px-2.5">Dispatch screen</Link> : null}
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Fact label="Made" value={dateTimeText(challan.createdAt) || '—'} />
              <Fact label="Left the warehouse" value={dateTimeText(challan.dispatchedAt) || '—'} />
              <Fact label="Delivered" value={dateTimeText(challan.deliveredAt) || '—'} />
              <Fact label="Transport" value={challan.transportMode === 'self_pickup' ? 'Customer pickup' : [challan.vehicleNumber, challan.driverName].filter(Boolean).join(' · ') || '—'} />
            </div>
            <div className="mt-3 divide-y divide-[var(--line)] rounded-lg border border-[var(--line)]">
              {challan.lines.map((row: any) => (
                <div key={row.id} className="grid gap-1 px-3 py-2 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
                  <div className="min-w-0">
                    <p className="truncate font-bold text-[var(--ink)]">{row.sku}</p>
                    <p className="text-xs font-semibold text-[var(--ink-4)]">{[row.lotNumber && `Lot ${row.lotNumber}`, row.name].filter(Boolean).join(' · ')}</p>
                  </div>
                  <p className="text-xs font-semibold tabular-nums text-[var(--ink-3)]">On challan {qtyText(row.packed, row)}{row.sent ? ` · sent ${qtyText(row.sent, row)}` : ''}{row.delivered ? ` · delivered ${qtyText(row.delivered, row)}` : ''}{row.returned ? ` · returned ${qtyText(row.returned, row)}` : ''}</p>
                </div>
              ))}
            </div>
            {challan.proof ? (
              <div className="mt-3 rounded-lg bg-[var(--success-bg)] px-3 py-2 text-xs font-semibold text-[var(--success-fg)]">
                Received by {challan.proof.receivedByName || 'the customer'}{challan.proof.receivedByPhone ? ` (${challan.proof.receivedByPhone})` : ''} · {String(challan.proof.proofType || 'manual').replaceAll('_', ' ')}{challan.proof.capturedAt ? ` · ${dateTimeText(challan.proof.capturedAt)}` : ''}
                {challan.proof.proofUrl ? <> · <a href={challan.proof.proofUrl} target="_blank" rel="noreferrer" className="underline">Open proof</a></> : null}
                {challan.proof.notes ? <span className="block">{challan.proof.notes}</span> : null}
              </div>
            ) : null}
          </article>
        ))}</div> : <Empty>No challan yet.</Empty>}
      </Block>

      <Block title="Failed deliveries">
        {failedDeliveries.length ? <ul className="space-y-2">{failedDeliveries.map((row: any) => (
          <li key={`${row.challanId}-${row.at}`} className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm">
            <p className="font-black text-[var(--danger-fg)]">{row.challanNumber || 'Challan'} · {dateTimeText(row.at)}{row.who ? ` · ${row.who}` : ''}</p>
            <p className="mt-0.5 font-semibold text-[var(--ink-2)]">{row.reason || 'No reason written'}</p>
            {row.status ? <p className="mt-0.5 text-xs font-semibold text-[var(--ink-4)]">Challan now: {String(row.status).replaceAll('_', ' ')}</p> : null}
          </li>
        ))}</ul> : <Empty>No delivery has failed.</Empty>}
      </Block>

      <Block title="Returns">
        {returns.length ? <div className="space-y-3">{returns.map((row: any) => (
          <article key={row.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-black text-[var(--ink)]">{row.returnNumber}</p>
              <Pill status={row.status} />
            </div>
            <p className="mt-1 text-xs font-semibold text-[var(--ink-4)]">{[row.reason, dateTimeText(row.receivedAt || row.createdAt)].filter(Boolean).join(' · ')}</p>
            <ul className="mt-2 text-sm font-semibold text-[var(--ink-2)]">{row.lines.map((line: any) => <li key={line.id}>{qtyText(line.quantity, line)} · {line.sku} · {String(line.disposition || '').replaceAll('_', ' ')}</li>)}</ul>
            {row.creditNote ? <p className="mt-2 text-xs font-bold text-[var(--ink-3)]">Credit note {row.creditNote.creditNoteNumber} · {money(row.creditNote.amount)}</p> : null}
          </article>
        ))}</div> : <Empty>No goods have come back.</Empty>}
      </Block>
    </div>
  );
}
