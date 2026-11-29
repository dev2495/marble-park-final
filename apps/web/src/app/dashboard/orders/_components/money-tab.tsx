'use client';

import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { Block, Empty, Fact, Pill } from './tab-parts';
import { dateText, money, statusLabel } from './order-format';

/** Advance, receipts, invoices, credit notes and what is still due. */
export function MoneyTab({ detail }: { detail: any }) {
  const m = detail.money || {};
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 gap-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 sm:grid-cols-3 lg:grid-cols-6">
        <Fact label="Order value" value={money(m.orderTotal)} />
        <Fact label="Received" value={money(m.received)} tone="success" />
        <Fact label="Invoiced" value={money(m.invoicedTotal)} />
        <Fact label="Open on invoices" value={money(m.openOnInvoices)} />
        <Fact label="Credit notes" value={money(m.creditNoteTotal)} />
        <Fact label="Balance due" value={money(m.due)} tone={Number(m.due) > 0 ? 'danger' : 'success'} />
      </div>
      <p className="text-xs font-semibold text-[var(--ink-4)]">{statusLabel(m.paymentMode)} order · {statusLabel(m.paymentStatus)}{m.paymentTerms ? ` · ${m.paymentTerms}` : ''}. {detail.customer?.id ? <Link href={`/dashboard/payments?customerId=${encodeURIComponent(detail.customer.id)}`} className="font-black text-[var(--brand-700)] underline">Open customer account</Link> : null}</p>

      <Block title="Receipts" hint="Advance and payments received for this order.">
        {m.receipts?.length ? <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface)]">{m.receipts.map((row: any) => (
          <div key={row.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
            <div className="min-w-0"><p className="font-black text-[var(--ink)]">{row.receiptNumber}</p><p className="text-xs font-semibold text-[var(--ink-4)]">{[dateText(row.receivedAt), statusLabel(row.paymentMode), row.reference].filter(Boolean).join(' · ')}</p></div>
            <div className="flex items-center gap-2"><Pill status={row.status} /><p className="font-black tabular-nums text-[var(--ink)]">{money(row.amount)}</p></div>
          </div>
        ))}</div> : <Empty>No money has been received for this order.</Empty>}
      </Block>

      <Block title="Invoices">
        {m.invoices?.length ? <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface)]">{m.invoices.map((row: any) => (
          <div key={row.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
            <div className="min-w-0"><p className="font-black text-[var(--ink)]">{row.invoiceNumber}</p><p className="text-xs font-semibold text-[var(--ink-4)]">Issued {dateText(row.issueDate)}{row.dueDate ? ` · due ${dateText(row.dueDate)}` : ''}</p></div>
            <div className="flex items-center gap-2"><Pill status={row.status} /><p className="font-black tabular-nums text-[var(--ink)]">{money(row.totalAmount)}</p><p className="text-xs font-semibold text-[var(--ink-4)]">open {money(row.openAmount)}</p>
              <a href={`/api/pdf/invoice/${row.id}`} target="_blank" rel="noreferrer" aria-label={`Open invoice ${row.invoiceNumber}`} className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--line)]"><ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /></a></div>
          </div>
        ))}</div> : <Empty>No invoice yet. An invoice is made from goods that have been dispatched.</Empty>}
      </Block>

      <Block title="Credit notes">
        {m.creditNotes?.length ? <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface)]">{m.creditNotes.map((row: any) => (
          <div key={row.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
            <div className="min-w-0"><p className="font-black text-[var(--ink)]">{row.creditNoteNumber}</p><p className="text-xs font-semibold text-[var(--ink-4)]">{dateText(row.issuedAt)} · {statusLabel(row.refundMode)}</p></div>
            <div className="flex items-center gap-2"><Pill status={row.status} /><p className="font-black tabular-nums text-[var(--ink)]">{money(row.amount)}</p></div>
          </div>
        ))}</div> : <Empty>No credit note.</Empty>}
      </Block>
    </div>
  );
}
