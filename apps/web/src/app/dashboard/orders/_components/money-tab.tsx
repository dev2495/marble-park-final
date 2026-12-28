'use client';

import { useState } from 'react';
import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { CalendarCheck, CalendarClock, ExternalLink, FileText, MessageCircle, Phone, Receipt, Share2, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';
import { QueryErrorBanner } from '@/components/query-state';
import { PromiseDialog, RecordPaymentDialog, ReminderDialog, type CashTarget } from '@/components/cash-orders/cash-money-dialogs';
import { PutBackDialog, UseAdvanceDialog, type UseTarget } from '@/components/cash-orders/customer-advance';
import { CashWaitingBlock } from '@/components/cash-orders/cash-waiting';
import { CorrectPaymentDialog, PaymentHistory } from '@/components/cash-orders/correct-payment';
import { STAGE_LABEL, dayLabel, daysAgo, exactRupees, indiaToday, momentLabel, modeLabel, receiptMessage, rupees, whatsappHref } from '@/lib/payment-reminder';
import { Block, Empty, Fact, Pill } from './tab-parts';
import { OrderCharges } from './order-charges';
import { OrderMargin } from './order-margin';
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

/** Charges, payments, what waits for the office, invoices, credit notes and what is still to pay. */
export function MoneyTab({ detail, onChanged }: { detail: any; onChanged?: () => void | Promise<unknown> }) {
  const m = detail.money || {};
  const isCash = String(detail.order?.paymentMode || m.paymentMode) === 'cash';
  // Marked Credit and followed for dispatch. Freight stays, as it is part of the order's value.
  if (m.tracked === false) return (
    <div className="stack-8">
      <OrderCharges detail={detail} onChanged={onChanged} />
      <section aria-label="On credit" className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5">
        <p className="text-sm font-medium text-[var(--ink-3)]">On credit</p>
        <p className="mt-1 text-3xl font-black tabular-nums text-[var(--ink)]">{rupees(m.orderTotal)}</p>
        <p className="mt-2 text-sm text-[var(--ink-3)]">{m.paymentTerms ? `Terms: ${m.paymentTerms}. ` : ''}Payments are not recorded on credit orders. They are followed for dispatch and listed under <Link href="/dashboard/reports/credit-orders" className="font-semibold text-[var(--brand-700)] underline">Credit orders</Link>.</p>
      </section>
      {m.seesMargin ? <OrderMargin margin={m.margin} /> : null}
    </div>
  );
  return (
    <div className="stack-8">
      <OrderCharges detail={detail} onChanged={onChanged} />
      <OrderPayments orderId={detail.order.id} isCash={isCash} canOpenAccounts={Boolean(detail.canOpenAccounts)} onChanged={onChanged} />
      {isCash ? null : (
        <>
          <div className="grid grid-cols-2 gap-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 sm:grid-cols-3">
            <Fact label="Invoiced" value={money(m.invoicedTotal)} />
            <Fact label="Open on invoices" value={money(m.openOnInvoices)} />
            <Fact label="Credit notes" value={money(m.creditNoteTotal)} />
          </div>
          <p className="text-sm text-[var(--ink-4)]">{m.paymentTerms ? `Terms: ${m.paymentTerms}. ` : ''}Payments for this order can be entered here or on the customer account. {detail.customer?.id && detail.canOpenAccounts ? <Link href={`/dashboard/payments?customerId=${encodeURIComponent(detail.customer.id)}`} className="font-black text-[var(--brand-700)] underline">Open customer account</Link> : null}</p>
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

      {m.seesMargin ? <OrderMargin margin={m.margin} /> : null}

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

/** What waits for the office on this order: shown on its own, because it is not counted yet. */
function WaitingMoney({ money: om, onChanged }: { money: any; onChanged: () => Promise<void> }) {
  const rows: any[] = om.cashWaiting || [];
  const refused: any[] = om.cashNotReceived || [];
  return (
    <>
      <CashWaitingBlock rows={rows} showOrder={false} onChanged={onChanged} note={`${om.status === 'cancelled' ? 'This order is cancelled, but this money was entered for it. ' : ''}Not counted yet: it is not in what was received or in the balance.`} />
      {refused.length ? <ul className="rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-2" aria-label="Money the office did not receive">
        {refused.map((row) => <li key={row.id} className="py-1.5 text-sm text-[var(--ink-3)]"><b className="font-semibold text-[var(--danger-fg)]">{exactRupees(row.amount)} was not received.</b> Entered by {row.requestedBy?.name || 'a colleague'} {momentLabel(row.requestedAt)}. {row.reason}{row.decidedBy?.name ? ` (${row.decidedBy.name})` : ''}</li>)}
      </ul> : null}
    </>
  );
}

/** The order's money: the big balance, the actions, what waits, and a ledger that adds up to the balance. */
function OrderPayments({ orderId, isCash, canOpenAccounts, onChanged }: { orderId: string; isCash: boolean; canOpenAccounts: boolean; onChanged?: () => void | Promise<unknown> }) {
  const [correcting, setCorrecting] = useState<any>(null);
  const { data, loading, error, refetch } = useQuery(ORDER_MONEY, { variables: { id: orderId }, fetchPolicy: 'cache-and-network' });
  const [paying, setPaying] = useState<CashTarget | null>(null);
  const [reminding, setReminding] = useState<CashTarget | null>(null);
  const [promising, setPromising] = useState<CashTarget | null>(null);
  const [using, setUsing] = useState<UseTarget | null>(null);
  const [puttingBack, setPuttingBack] = useState<any>(null);
  const [notice, setNotice] = useState('');
  const om = data?.orderMoney;

  if (!om) {
    return <div className="stack-3">
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {loading && !data ? <div role="status" aria-label="Loading money"><Skeleton className="h-40 w-full" /></div> : null}
    </div>;
  }

  const target: CashTarget = { salesOrderId: om.salesOrderId, orderNumber: om.orderNumber, customer: om.customer, billToLabel: om.billToLabel, whatsappNumber: om.whatsappNumber, bill: om.bill, received: om.received, credits: om.credits, balance: om.balance, chargesTotal: om.chargesTotal, cashWaiting: (om.cashWaiting || []).reduce((sum: number, row: any) => sum + Number(row.amount || 0), 0) };
  const due = Number(om.balance) > 0;
  const advance = om.advanceHeld;
  const canUseAdvance = Number(advance?.available) > 0 && Number(om.balance) > Number(target.cashWaiting || 0);
  const cancelled = om.status === 'cancelled';
  const refresh = async () => { await Promise.all([refetch(), onChanged?.()]); };
  const promiseLate = om.promise?.promisedOn && om.promise.promisedOn < indiaToday();
  const statusWord = cancelled ? 'Cancelled' : !due ? 'Paid in full' : Number(om.received) > 0 ? 'Part paid' : 'Not paid yet';
  const ledger: any[] = om.ledger || [];

  return (
    <div className="stack-6">
      {notice ? <div role="status" className="flex items-start justify-between gap-3 rounded-r4 border border-[var(--line)] bg-[var(--success-bg)] px-4 py-3 text-sm font-semibold text-[var(--success-fg)]"><span>{notice}</span><button type="button" className="min-h-8 shrink-0 text-xs underline" onClick={() => setNotice('')}>Close</button></div> : null}
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}

      <section className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]" aria-label="Payment position">
        <div className="grid gap-5 p-5 lg:grid-cols-[1fr_auto] lg:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-[var(--ink-3)]">{isCash ? 'Cash order' : 'Credit order'}, still to pay</p>
              <StatusPill tone={cancelled ? 'neutral' : due ? (Number(om.received) > 0 ? 'warning' : 'danger') : 'success'}>{statusWord}</StatusPill>
              {om.stage && om.stage !== 'not_dispatched' ? <StatusPill tone="info">{STAGE_LABEL[om.stage]}{om.firstDispatchedAt ? ` ${daysAgo(om.firstDispatchedAt)}` : ''}</StatusPill> : null}
            </div>
            <p className={`mt-1 text-4xl font-black tabular-nums sm:text-5xl ${due ? 'text-[var(--danger-fg)]' : 'text-[var(--success-fg)]'}`}>{rupees(om.balance)}</p>
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm font-semibold text-[var(--ink-3)]">
              <span>Bill <b className="tabular-nums text-[var(--ink)]">{rupees(om.bill)}</b>{Number(om.chargesTotal) > 0 ? ` with ${rupees(om.chargesTotal)} freight and loading` : ''}</span>
              <span>Received <b className="tabular-nums text-[var(--success-fg)]">{rupees(om.received)}</b></span>
              {Number(om.returnedBeforeInvoice) > 0 ? <span>Returned before invoice <b className="tabular-nums text-[var(--ink)]">{rupees(om.returnedBeforeInvoice)}</b> (order {rupees(om.orderTotal)})</span> : null}
              {Number(om.credits) ? <span>Returns / credit <b className="tabular-nums text-[var(--ink)]">{rupees(om.credits)}</b></span> : null}
              {Number(om.extraPaid) > 0 ? <span>Extra paid <b className="tabular-nums text-[var(--ink)]">{rupees(om.extraPaid)}</b> {canOpenAccounts && om.customer?.id ? <Link href={`/dashboard/payments?customerId=${encodeURIComponent(om.customer.id)}`} className="font-black text-[var(--brand-700)] underline">Refund or use on another order</Link> : '(ask a manager to refund it or use it on another order)'}</span> : null}
            </div>
            {due && isCash ? <div className="mt-3 stack-1 text-[13px] font-medium">
              <p className="text-[var(--ink-4)]"><MessageCircle className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{om.lastReminder ? `Last reminded ${daysAgo(om.lastReminder.at)}${om.lastReminder.by ? ` by ${om.lastReminder.by}` : ''}${om.reminderCount > 1 ? ` · ${om.reminderCount} reminders` : ''}${om.lastReminder.payBy ? ` · asked to pay by ${dayLabel(om.lastReminder.payBy)}` : ''}` : 'No reminder sent yet'}</p>
              {om.promise?.promisedOn ? <p className={promiseLate ? 'font-bold text-[var(--danger-fg)]' : 'text-[var(--success-fg)]'}><CalendarCheck className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{promiseLate ? 'Promise missed: ' : 'Customer promised to pay on '}{dayLabel(om.promise.promisedOn)}{om.promise.note ? ` · ${om.promise.note}` : ''}{om.promise.by ? ` (noted by ${om.promise.by})` : ''}</p> : null}
            </div> : null}
          </div>
          {due && !cancelled ? (
            <div className="flex flex-col gap-2 sm:flex-row lg:flex-col lg:items-stretch">
              {om.canRecordPayment ? <Button size="lg" onClick={() => setPaying(target)}><Receipt className="mr-2 h-5 w-5" aria-hidden="true" />Record payment</Button> : <p className="max-w-xs text-sm text-[var(--ink-4)]">You cannot record payments. Ask the office.</p>}
              {isCash && om.canRemind ? <Button size="lg" variant="outline" onClick={() => setReminding(target)} className="text-[#1f8f4e]"><MessageCircle className="mr-2 h-5 w-5" aria-hidden="true" />Send reminder</Button> : null}
              <div className="flex gap-2">
                {om.customer?.mobile ? <Button variant="outline" asChild className="flex-1"><a href={`tel:${om.customer.mobile}`}><Phone className="mr-2 h-4 w-4" aria-hidden="true" />Call</a></Button> : null}
                {isCash && om.canRemind ? <Button variant="outline" onClick={() => setPromising(target)} className="flex-1"><CalendarClock className="mr-2 h-4 w-4" aria-hidden="true" />Promise</Button> : null}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {due && canUseAdvance ? (
        <section aria-label="Advance with us" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--success-border)]/40 bg-[var(--success-bg)] px-4 py-3">
          <p className="min-w-0 text-sm text-[var(--ink-2)]">{om.customer?.name || 'The customer'} has <b className="tabular-nums text-[var(--ink)]">{exactRupees(advance.available)}</b> of advance with us that this order can use.</p>
          <Button type="button" className="h-11 max-sm:w-full" onClick={() => setUsing({ salesOrderId: om.salesOrderId, orderNumber: om.orderNumber, balance: Number(om.balance), waiting: target.cashWaiting })}>Use advance</Button>
        </section>
      ) : null}

      <WaitingMoney money={om} onChanged={refresh} />

      <Block title="Ledger" hint="Every rupee for this order, oldest first. The last balance is what is still to pay.">
        {ledger.length ? (
          <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]">
            <div className="hidden grid-cols-[7rem_1fr_8rem_8rem_auto] gap-3 border-b border-[var(--line)] bg-[var(--muted)] px-4 py-2.5 text-[13px] font-medium text-[var(--ink-4)] md:grid">
              <span>Date</span><span>Details</span><span className="text-right">Amount</span><span className="text-right">Balance</span><span className="w-24" />
            </div>
            <ul className="divide-y divide-[var(--line)]">
              {ledger.map((row: any) => {
                const sign = row.effect > 0 ? '+' : row.effect < 0 ? '−' : '';
                const shareText = row.receiptNumber && row.kind !== 'void' ? receiptMessage({ customerName: om.customer?.name, orderNumber: om.orderNumber, receiptNumber: row.receiptNumber, amount: row.amount, mode: row.paymentMode, reference: row.reference, receivedAt: row.at, balance: Number(om.balance) }) : '';
                return (
                  <li key={row.id} className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 px-4 py-3 text-sm md:grid-cols-[7rem_1fr_8rem_8rem_auto] md:items-center">
                    <span className="order-2 text-[13px] font-medium text-[var(--ink-4)] md:order-none">{dayLabel(row.at)}</span>
                    <div className="order-1 col-span-2 min-w-0 md:order-none md:col-span-1">
                      <p className={`font-black ${row.kind === 'void' ? 'text-[var(--ink-4)]' : 'text-[var(--ink)]'}`}>{row.title}</p>
                      <p className="break-words text-[13px] text-[var(--ink-4)]">{[row.detail, row.paymentMode ? modeLabel(row.paymentMode) : null, row.reference ? `Ref ${row.reference}` : null, row.by ? `by ${row.by}` : null].filter(Boolean).join(' · ')}</p>
                      {row.changes?.length ? <div className="mt-2"><PaymentHistory changes={row.changes} /></div> : null}
                    </div>
                    <span className={`order-3 text-right font-black tabular-nums md:order-none ${KIND_TONE[row.kind] || ''}`}>{row.kind === 'bill' ? rupees(row.amount) : row.kind === 'note' ? '' : `${sign}${rupees(row.amount)}`}</span>
                    <span className="order-4 hidden text-right font-bold tabular-nums text-[var(--ink-3)] md:block">{rupees(row.balance)}</span>
                    <span className="order-5 col-span-2 flex flex-wrap justify-end gap-1 md:col-span-1 md:w-24">
                      {row.correctable ? <button type="button" onClick={() => setCorrecting(row)} className="min-h-11 w-full rounded-lg border border-[var(--line)] px-2 text-[13px] font-semibold text-[var(--ink-2)] hover:bg-[var(--bg-soft)]" aria-label={`Correct payment ${row.receiptNumber}`}>Correct</button> : null}
                      {row.canPutBack ? <button type="button" onClick={() => setPuttingBack(row)} className="min-h-11 w-full rounded-lg border border-[var(--line)] px-2 text-[13px] font-semibold text-[var(--ink-2)] hover:bg-[var(--bg-soft)]" aria-label={`Take ${exactRupees(row.amount)} of advance off this order`}>Put back</button> : null}
                      {row.paymentId ? <a href={`/api/pdf/receipt/${row.paymentId}`} target="_blank" rel="noreferrer" title="Receipt PDF" aria-label={`Receipt PDF ${row.receiptNumber}`} className="grid h-11 w-11 place-items-center rounded-lg border border-[var(--line)] text-[var(--ink-3)] hover:bg-[var(--bg-soft)]"><FileText className="h-4 w-4" aria-hidden="true" /></a> : null}
                      {shareText ? <a href={whatsappHref(om.whatsappNumber, shareText)} target="_blank" rel="noreferrer" title="Share receipt on WhatsApp" aria-label={`Share receipt ${row.receiptNumber} on WhatsApp`} className="grid h-11 w-11 place-items-center rounded-lg border border-[var(--line)] text-[#1f8f4e] hover:bg-[var(--bg-soft)]"><Share2 className="h-4 w-4" aria-hidden="true" /></a> : null}
                    </span>
                  </li>
                );
              })}
              <li className="grid grid-cols-[1fr_auto] gap-3 bg-[var(--bg-soft)] px-4 py-3 md:grid-cols-[7rem_1fr_8rem_8rem_auto]">
                <span className="hidden md:block" />
                <span className="font-semibold text-[var(--ink-2)]"><Wallet className="mr-1.5 inline h-4 w-4" aria-hidden="true" />{due ? 'Still to pay' : 'Balance'}</span>
                <span className="hidden md:block" />
                <span className={`text-right text-lg font-black tabular-nums ${due ? 'text-[var(--danger-fg)]' : 'text-[var(--success-fg)]'}`}>{rupees(om.balance)}</span>
                <span className="hidden md:block md:w-24" />
              </li>
            </ul>
          </div>
        ) : <Empty>Nothing recorded yet.</Empty>}
      </Block>

      <RecordPaymentDialog target={paying} onClose={() => setPaying(null)} onDone={async (result) => { setNotice(!result?.payment ? `${exactRupees(result?.request?.amount)} was sent to the office to confirm.` : `Receipt ${result.payment.receiptNumber} saved. ${Number(result?.order?.balance || 0) > 0 ? `${rupees(result.order.balance)} still due.` : 'The order is fully paid.'}`); await refresh(); }} />
      <UseAdvanceDialog target={using} held={advance} onClose={() => setUsing(null)} onDone={async (message) => { setNotice(message); await refresh(); }} />
      <PutBackDialog row={puttingBack} orderNumber={om.orderNumber} onClose={() => setPuttingBack(null)} onDone={async (message) => { setNotice(message); await refresh(); }} />
      <CorrectPaymentDialog payment={correcting?.correctable || null} changes={correcting?.changes} onClose={() => setCorrecting(null)} onDone={async () => { setNotice('Payment corrected. The balance follows.'); await refresh(); }} />
      <ReminderDialog target={reminding} onClose={() => setReminding(null)} onDone={async () => { setNotice('Reminder logged on this order.'); await refresh(); }} />
      <PromiseDialog target={promising} onClose={() => setPromising(null)} onDone={async () => { setNotice('Promise to pay saved.'); await refresh(); }} />
    </div>
  );
}
