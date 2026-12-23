'use client';

import { useState } from 'react';
import Link from 'next/link';
import { gql, useQuery } from '@apollo/client';
import { CalendarCheck, CalendarClock, ExternalLink, FileText, MessageCircle, Phone, Receipt, Share2, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';
import { QueryErrorBanner } from '@/components/query-state';
import { PromiseDialog, RecordPaymentDialog, ReminderDialog, type CashTarget } from '@/components/cash-orders/cash-money-dialogs';
import { STAGE_LABEL, dayLabel, daysAgo, indiaToday, modeLabel, receiptMessage, rupees, whatsappHref } from '@/lib/payment-reminder';
import { Block, Empty, Fact, Pill } from './tab-parts';
import { dateText, money, statusLabel } from './order-format';

const ORDER_MONEY = gql`query OrderMoneyTab($id: ID!) { orderMoney(salesOrderId: $id) }`;

const KIND_TONE: Record<string, string> = {
  bill: 'text-[var(--ink)]',
  advance: 'text-[var(--success-fg)]',
  payment: 'text-[var(--success-fg)]',
  credit: 'text-[var(--success-fg)]',
  refund: 'text-[var(--danger-fg)]',
  void: 'text-[var(--ink-5)] line-through',
  note: 'text-[var(--ink-4)]',
};

/** Advance, receipts, invoices, credit notes and what is still due. Cash orders get a ledger and the collect actions. */
export function MoneyTab({ detail, onChanged }: { detail: any; onChanged?: () => void | Promise<unknown> }) {
  const m = detail.money || {};
  const isCash = String(detail.order?.paymentMode || m.paymentMode) === 'cash';
  return (
    <div className="space-y-8">
      {isCash ? <CashLedger orderId={detail.order.id} onChanged={onChanged} /> : (
        <>
          <div className="grid grid-cols-2 gap-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 sm:grid-cols-3 lg:grid-cols-6">
            <Fact label="Order value" value={money(m.orderTotal)} />
            <Fact label="Received" value={money(m.received)} tone="success" />
            <Fact label="Invoiced" value={money(m.invoicedTotal)} />
            <Fact label="Open on invoices" value={money(m.openOnInvoices)} />
            <Fact label="Credit notes" value={money(m.creditNoteTotal)} />
            <Fact label="Balance due" value={money(m.due)} tone={Number(m.due) > 0 ? 'danger' : 'success'} />
          </div>
          {Number(m.extraPaid) > 0 ? <p className="rounded-lg border border-[var(--line)] bg-[var(--bg-soft)] px-4 py-3 text-sm font-semibold text-[var(--ink-2)]">The customer has paid {money(m.extraPaid)} more than this order's bill. It can be refunded or used on another order from the customer account.</p> : null}
          <p className="text-xs font-semibold text-[var(--ink-4)]">{statusLabel(m.paymentMode)} order · {statusLabel(m.paymentStatus)}{m.paymentTerms ? ` · ${m.paymentTerms}` : ''}. Credit orders are billed by invoice and collected on the customer account. {detail.customer?.id && detail.canOpenAccounts ? <Link href={`/dashboard/payments?customerId=${encodeURIComponent(detail.customer.id)}`} className="font-black text-[var(--brand-700)] underline">Open customer account</Link> : null}</p>
          <Block title="Receipts" hint="Payments received for this order.">
            {m.receipts?.length ? <div className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface)]">{m.receipts.map((row: any) => (
              <div key={row.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[1fr_auto] sm:items-center">
                <div className="min-w-0"><p className="font-black text-[var(--ink)]">{row.receiptNumber}</p><p className="text-xs font-semibold text-[var(--ink-4)]">{[dateText(row.receivedAt), statusLabel(row.paymentMode), row.reference, row.backdated ? `Backdated, entered ${dateText(row.backdated.enteredAt)}: ${row.backdated.reason}` : null].filter(Boolean).join(' · ')}</p></div>
                <div className="flex items-center gap-2"><Pill status={row.status} /><p className="font-black tabular-nums text-[var(--ink)]">{money(row.amount)}</p></div>
              </div>
            ))}</div> : <Empty>No money has been received for this order.</Empty>}
          </Block>
        </>
      )}

      <Block title="Invoices" hint={isCash ? 'Made from dispatched goods. Payments are applied to them automatically.' : undefined}>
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

/** A cash order's money: the big balance, the actions, and a ledger that adds up to it. */
function CashLedger({ orderId, onChanged }: { orderId: string; onChanged?: () => void | Promise<unknown> }) {
  const { data, loading, error, refetch } = useQuery(ORDER_MONEY, { variables: { id: orderId }, fetchPolicy: 'cache-and-network' });
  const [paying, setPaying] = useState<CashTarget | null>(null);
  const [reminding, setReminding] = useState<CashTarget | null>(null);
  const [promising, setPromising] = useState<CashTarget | null>(null);
  const [notice, setNotice] = useState('');
  const om = data?.orderMoney;

  if (!om) {
    return <div className="space-y-3">
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {loading && !data ? <div role="status" aria-label="Loading money"><Skeleton className="h-40 w-full" /></div> : null}
    </div>;
  }

  const target: CashTarget = { salesOrderId: om.salesOrderId, orderNumber: om.orderNumber, customer: om.customer, billToLabel: om.billToLabel, whatsappNumber: om.whatsappNumber, bill: om.bill, received: om.received, credits: om.credits, balance: om.balance };
  const due = Number(om.balance) > 0;
  const cancelled = om.status === 'cancelled';
  const refresh = async () => { await Promise.all([refetch(), onChanged?.()]); };
  const promiseLate = om.promise?.promisedOn && om.promise.promisedOn < indiaToday();
  const statusWord = cancelled ? 'Cancelled' : !due ? 'Paid in full' : Number(om.received) > 0 ? 'Part paid' : 'Not paid yet';
  const ledger: any[] = om.ledger || [];

  return (
    <div className="space-y-6">
      {notice ? <div role="status" className="flex items-start justify-between gap-3 rounded-r4 border border-[var(--line)] bg-[var(--success-bg)] px-4 py-3 text-sm font-semibold text-[var(--success-fg)]"><span>{notice}</span><button type="button" className="min-h-8 shrink-0 text-xs underline" onClick={() => setNotice('')}>Close</button></div> : null}
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}

      <section className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]" aria-label="Payment position">
        <div className="grid gap-5 p-5 lg:grid-cols-[1fr_auto] lg:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-black uppercase tracking-[0.12em] text-[var(--ink-4)]">Cash order · balance due</p>
              <StatusPill tone={cancelled ? 'neutral' : due ? (Number(om.received) > 0 ? 'warning' : 'danger') : 'success'}>{statusWord}</StatusPill>
              {om.stage && om.stage !== 'not_dispatched' ? <StatusPill tone="info">{STAGE_LABEL[om.stage]}{om.firstDispatchedAt ? ` ${daysAgo(om.firstDispatchedAt)}` : ''}</StatusPill> : null}
            </div>
            <p className={`mt-1 text-4xl font-black tabular-nums sm:text-5xl ${due ? 'text-[var(--danger-fg)]' : 'text-[var(--success-fg)]'}`}>{rupees(om.balance)}</p>
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm font-semibold text-[var(--ink-3)]">
              <span>Bill <b className="tabular-nums text-[var(--ink)]">{rupees(om.bill)}</b></span>
              <span>Received <b className="tabular-nums text-[var(--success-fg)]">{rupees(om.received)}</b></span>
              {Number(om.returnedBeforeInvoice) > 0 ? <span>Returned before invoice <b className="tabular-nums text-[var(--ink)]">{rupees(om.returnedBeforeInvoice)}</b> (order {rupees(om.orderTotal)})</span> : null}
              {Number(om.credits) ? <span>Returns / credit <b className="tabular-nums text-[var(--ink)]">{rupees(om.credits)}</b></span> : null}
              {Number(om.extraPaid) > 0 ? <span>Extra paid <b className="tabular-nums text-[var(--ink)]">{rupees(om.extraPaid)}</b> {om.canRecordPayment && om.customer?.id ? <Link href={`/dashboard/payments?customerId=${encodeURIComponent(om.customer.id)}`} className="font-black text-[var(--brand-700)] underline">Refund or use on another order</Link> : '(ask a manager to refund it or use it on another order)'}</span> : null}
            </div>
            {due ? <div className="mt-3 space-y-1 text-xs font-semibold">
              <p className="text-[var(--ink-4)]"><MessageCircle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{om.lastReminder ? `Last reminded ${daysAgo(om.lastReminder.at)}${om.lastReminder.by ? ` by ${om.lastReminder.by}` : ''}${om.reminderCount > 1 ? ` · ${om.reminderCount} reminders` : ''}${om.lastReminder.payBy ? ` · asked to pay by ${dayLabel(om.lastReminder.payBy)}` : ''}` : 'No reminder sent yet'}</p>
              {om.promise?.promisedOn ? <p className={promiseLate ? 'font-bold text-[var(--danger-fg)]' : 'text-[var(--success-fg)]'}><CalendarCheck className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{promiseLate ? 'Promise missed: ' : 'Customer promised to pay on '}{dayLabel(om.promise.promisedOn)}{om.promise.note ? ` · ${om.promise.note}` : ''}{om.promise.by ? ` (noted by ${om.promise.by})` : ''}</p> : null}
            </div> : null}
          </div>
          {due && !cancelled ? (
            <div className="flex flex-col gap-2 sm:flex-row lg:flex-col lg:items-stretch">
              {om.canRecordPayment ? <Button size="lg" onClick={() => setPaying(target)}><Receipt className="mr-2 h-5 w-5" aria-hidden="true" />Record payment</Button> : <p className="max-w-xs text-xs font-semibold text-[var(--ink-4)]">Ask the cashier or a manager to record payments. You can still send a reminder.</p>}
              {om.canRemind ? <Button size="lg" variant="outline" onClick={() => setReminding(target)} className="text-[#1f8f4e]"><MessageCircle className="mr-2 h-5 w-5" aria-hidden="true" />Send reminder</Button> : null}
              <div className="flex gap-2">
                {om.customer?.mobile ? <Button variant="outline" asChild className="flex-1"><a href={`tel:${om.customer.mobile}`}><Phone className="mr-2 h-4 w-4" aria-hidden="true" />Call</a></Button> : null}
                {om.canRemind ? <Button variant="outline" onClick={() => setPromising(target)} className="flex-1"><CalendarClock className="mr-2 h-4 w-4" aria-hidden="true" />Promise</Button> : null}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <Block title="Ledger" hint="Every rupee for this order, oldest first. The last balance is what is due.">
        {ledger.length ? (
          <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]">
            <div className="hidden grid-cols-[7rem_1fr_8rem_8rem_auto] gap-3 border-b border-[var(--line)] bg-[var(--muted)] px-4 py-2.5 text-[11px] font-black uppercase tracking-[0.12em] text-[var(--ink-4)] md:grid">
              <span>Date</span><span>Details</span><span className="text-right">Amount</span><span className="text-right">Balance</span><span className="w-20" />
            </div>
            <ul className="divide-y divide-[var(--line)]">
              {ledger.map((row: any) => {
                const sign = row.effect > 0 ? '+' : row.effect < 0 ? '−' : '';
                const shareText = row.receiptNumber && row.kind !== 'void' ? receiptMessage({ customerName: om.customer?.name, orderNumber: om.orderNumber, receiptNumber: row.receiptNumber, amount: row.amount, mode: row.paymentMode, reference: row.reference, receivedAt: row.at, balance: Number(om.balance) }) : '';
                return (
                  <li key={row.id} className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 px-4 py-3 text-sm md:grid-cols-[7rem_1fr_8rem_8rem_auto] md:items-center">
                    <span className="order-2 text-xs font-semibold text-[var(--ink-4)] md:order-none">{dayLabel(row.at)}</span>
                    <div className="order-1 col-span-2 min-w-0 md:order-none md:col-span-1">
                      <p className={`font-black ${row.kind === 'void' ? 'text-[var(--ink-4)]' : 'text-[var(--ink)]'}`}>{row.title}</p>
                      <p className="break-words text-xs font-semibold text-[var(--ink-4)]">{[row.detail, row.paymentMode ? modeLabel(row.paymentMode) : null, row.reference ? `Ref ${row.reference}` : null, row.by ? `by ${row.by}` : null].filter(Boolean).join(' · ')}</p>
                    </div>
                    <span className={`order-3 text-right font-black tabular-nums md:order-none ${KIND_TONE[row.kind] || ''}`}>{row.kind === 'bill' ? rupees(row.amount) : row.kind === 'note' ? '' : `${sign}${rupees(row.amount)}`}</span>
                    <span className="order-4 hidden text-right font-bold tabular-nums text-[var(--ink-3)] md:block">{rupees(row.balance)}</span>
                    <span className="order-5 col-span-2 flex justify-end gap-1 md:col-span-1 md:w-20">
                      {row.paymentId ? <a href={`/api/pdf/receipt/${row.paymentId}`} target="_blank" rel="noreferrer" title="Receipt PDF" aria-label={`Receipt PDF ${row.receiptNumber}`} className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--line)] text-[var(--ink-3)] hover:bg-[var(--bg-soft)]"><FileText className="h-4 w-4" aria-hidden="true" /></a> : null}
                      {shareText ? <a href={whatsappHref(om.whatsappNumber, shareText)} target="_blank" rel="noreferrer" title="Share receipt on WhatsApp" aria-label={`Share receipt ${row.receiptNumber} on WhatsApp`} className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--line)] text-[#1f8f4e] hover:bg-[var(--bg-soft)]"><Share2 className="h-4 w-4" aria-hidden="true" /></a> : null}
                    </span>
                  </li>
                );
              })}
              <li className="grid grid-cols-[1fr_auto] gap-3 bg-[var(--bg-soft)] px-4 py-3 md:grid-cols-[7rem_1fr_8rem_8rem_auto]">
                <span className="hidden md:block" />
                <span className="font-black uppercase tracking-[0.08em] text-[var(--ink-3)]"><Wallet className="mr-1.5 inline h-4 w-4" aria-hidden="true" />{due ? 'Balance due' : 'Balance'}</span>
                <span className="hidden md:block" />
                <span className={`text-right text-lg font-black tabular-nums ${due ? 'text-[var(--danger-fg)]' : 'text-[var(--success-fg)]'}`}>{rupees(om.balance)}</span>
                <span className="hidden md:block md:w-20" />
              </li>
            </ul>
          </div>
        ) : <Empty>Nothing recorded yet.</Empty>}
      </Block>

      <RecordPaymentDialog target={paying} onClose={() => setPaying(null)} onDone={async (result) => { setNotice(`Receipt ${result?.payment?.receiptNumber} saved. ${Number(result?.order?.balance || 0) > 0 ? `${rupees(result.order.balance)} still due.` : 'The order is fully paid.'}`); await refresh(); }} />
      <ReminderDialog target={reminding} onClose={() => setReminding(null)} onDone={async () => { setNotice('Reminder logged on this order.'); await refresh(); }} />
      <PromiseDialog target={promising} onClose={() => setPromising(null)} onDone={async () => { setNotice('Promise to pay saved.'); await refresh(); }} />
    </div>
  );
}
