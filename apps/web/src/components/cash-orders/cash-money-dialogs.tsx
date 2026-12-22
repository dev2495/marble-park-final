'use client';

import { useEffect, useMemo, useState } from 'react';
import { gql, useMutation } from '@apollo/client';
import { CalendarCheck, CheckCircle2, FileText, MessageCircle, Receipt } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { describeApolloError } from '@/lib/apollo-errors';
import { PAYMENT_MODES, dayLabel, indiaToday, receiptMessage, reminderMessage, requestKey, rupees, whatsappHref } from '@/lib/payment-reminder';

// The three things staff do on a cash order that still owes money: take a payment, send a
// WhatsApp reminder from their own phone, and note when the customer promised to pay.

export type CashTarget = {
  salesOrderId: string;
  orderNumber: string;
  customer?: { name?: string | null; mobile?: string | null } | null;
  billToLabel?: string | null;
  whatsappNumber?: string | null;
  bill: number;
  received: number;
  credits?: number;
  balance: number;
};

const RECORD_ORDER_PAYMENT = gql`mutation RecordOrderPayment($input: OrderPaymentInput!) { recordOrderPayment(input: $input) }`;
const RECORD_REMINDER = gql`mutation RecordPaymentReminder($input: PaymentReminderInput!) { recordPaymentReminder(input: $input) }`;
const RECORD_PROMISE = gql`mutation RecordPaymentPromise($input: PaymentPromiseInput!) { recordPaymentPromise(input: $input) }`;

function ErrorLine({ text }: { text: string }) {
  return text ? <p role="alert" className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-sm font-semibold text-[var(--danger-fg)]">{text}</p> : null;
}

function MoneyStrip({ target }: { target: CashTarget }) {
  return (
    <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--line)] text-center">
      {[['Bill', target.bill, ''], ['Received', target.received, 'text-[var(--success-fg)]'], ['Balance due', target.balance, 'text-[var(--danger-fg)]']].map(([label, value, tone]) => (
        <div key={String(label)} className="bg-[var(--surface)] px-2 py-2.5">
          <p className="text-[11px] font-black uppercase tracking-[0.1em] text-[var(--ink-4)]">{label}</p>
          <p className={`mt-0.5 text-base font-black tabular-nums ${tone || 'text-[var(--ink)]'}`}>{rupees(value)}</p>
        </div>
      ))}
    </div>
  );
}

/** Record a payment against the order. Prefilled with the balance; one key per opened form. */
export function RecordPaymentDialog({ target, onClose, onDone }: { target: CashTarget | null; onClose: () => void; onDone: (result: any) => void | Promise<void> }) {
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState('cash');
  const [reference, setReference] = useState('');
  const [receivedAt, setReceivedAt] = useState(indiaToday());
  const [backdateReason, setBackdateReason] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [done, setDone] = useState<any>(null);
  const [record, state] = useMutation(RECORD_ORDER_PAYMENT);

  useEffect(() => {
    if (!target) return;
    setAmount(String(Math.round(Number(target.balance || 0) * 100) / 100));
    setMode('cash'); setReference(''); setReceivedAt(indiaToday()); setBackdateReason(''); setNotes(''); setError(''); setDone(null);
    setKey(requestKey(`order-pay:${target.salesOrderId}`));
  }, [target]);

  const modeInfo = PAYMENT_MODES.find((row) => row.value === mode);
  const value = Number(amount || 0);
  const tooMuch = target ? value > Number(target.balance) + 0.001 : false;
  const backdated = Boolean(receivedAt) && receivedAt < indiaToday();
  const left = target ? Math.max(0, Math.round((Number(target.balance) - value) * 100) / 100) : 0;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!target) return;
    setError('');
    if (!(value > 0)) { setError('Enter the amount received.'); return; }
    if (tooMuch) { setError(`That is more than the balance due (${rupees(target.balance)}).`); return; }
    if (modeInfo?.needsReference && !reference.trim()) { setError(`Enter the ${modeInfo.referenceLabel?.toLowerCase() || 'reference'}.`); return; }
    if (backdated && backdateReason.trim().length < 3) { setError('Write why this payment is being entered late.'); return; }
    try {
      const result = (await record({ variables: { input: { salesOrderId: target.salesOrderId, amount: value, paymentMode: mode, reference: reference.trim() || null, receivedAt, backdateReason: backdated ? backdateReason.trim() : null, notes: notes.trim() || null, idempotencyKey: key } } })).data?.recordOrderPayment;
      setDone(result);
      await onDone(result);
    } catch (failure) {
      setError(describeApolloError(failure, 'RecordOrderPayment').message);
    }
  }

  const receipt = done?.payment;
  const after = done?.order;
  const shareText = receipt && target ? receiptMessage({ customerName: target.customer?.name, orderNumber: target.orderNumber, receiptNumber: receipt.receiptNumber, amount: receipt.amount, mode: receipt.paymentMode, reference: receipt.reference, receivedAt: receipt.receivedAt, balance: Number(after?.balance || 0) }) : '';

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open) onClose(); }} dismissOnOverlay={false}>
      <DialogContent showClose className="max-w-lg">
        {target && done ? (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><CheckCircle2 className="h-5 w-5 text-[var(--success-fg)]" aria-hidden="true" />Payment recorded</DialogTitle>
              <DialogDescription>Receipt {receipt?.receiptNumber} · {rupees(receipt?.amount)} for {target.orderNumber}.</DialogDescription>
            </DialogHeader>
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg-soft)] p-4 text-center">
              <p className="text-xs font-black uppercase tracking-[0.12em] text-[var(--ink-4)]">{Number(after?.balance || 0) > 0 ? 'Still due' : 'Fully paid'}</p>
              <p className={`mt-1 text-3xl font-black tabular-nums ${Number(after?.balance || 0) > 0 ? 'text-[var(--danger-fg)]' : 'text-[var(--success-fg)]'}`}>{rupees(after?.balance || 0)}</p>
            </div>
            <DialogFooter className="sm:justify-between">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button asChild variant="outline"><a href={`/api/pdf/receipt/${receipt?.id}`} target="_blank" rel="noreferrer"><FileText className="mr-2 h-4 w-4" aria-hidden="true" />Receipt PDF</a></Button>
                <Button asChild variant="outline"><a href={whatsappHref(target.whatsappNumber, shareText)} target="_blank" rel="noreferrer"><MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />Send on WhatsApp</a></Button>
              </div>
              <Button type="button" onClick={onClose}>Done</Button>
            </DialogFooter>
          </div>
        ) : target ? (
          <form onSubmit={submit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Record payment · {target.orderNumber}</DialogTitle>
              <DialogDescription>{target.billToLabel || target.customer?.name || 'Customer'}</DialogDescription>
            </DialogHeader>
            <MoneyStrip target={target} />
            <Field label="Amount received (₹)" required hint={tooMuch ? undefined : left > 0 ? `${rupees(left)} will still be due.` : 'This clears the order.'} error={tooMuch ? `More than the balance due (${rupees(target.balance)}).` : undefined}>
              <Input type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} className="h-12 text-xl font-black tabular-nums" data-autofocus />
            </Field>
            <fieldset>
              <legend className="mb-1.5 text-sm font-semibold text-[var(--ink-2)]">Paid by</legend>
              <div className="grid grid-cols-4 gap-2">
                {PAYMENT_MODES.map((row) => (
                  <button key={row.value} type="button" aria-pressed={mode === row.value} onClick={() => setMode(row.value)} className={`min-h-10 rounded-lg border px-2 text-sm font-bold transition ${mode === row.value ? 'border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]' : 'border-[var(--line)] text-[var(--ink-3)] hover:bg-[var(--bg-soft)]'}`}>{row.label}</button>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={modeInfo?.referenceLabel || 'Reference'} required={Boolean(modeInfo?.needsReference)} hint={modeInfo?.needsReference ? undefined : 'Optional'}>
                <Input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={120} placeholder={modeInfo?.needsReference ? '' : 'Receipt book no., note'} />
              </Field>
              <Field label="Received on">
                <Input type="date" value={receivedAt} max={indiaToday()} onChange={(event) => setReceivedAt(event.target.value)} />
              </Field>
            </div>
            {backdated ? <Field label="Why is it entered late?" required hint="The payment is marked backdated, with today as the day it was entered.">
              <Input value={backdateReason} onChange={(event) => setBackdateReason(event.target.value)} maxLength={300} placeholder="For example: advance paid by UPI before the order was made" />
            </Field> : null}
            <Field label="Note" hint="Optional">
              <Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={500} />
            </Field>
            <ErrorLine text={error} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" loading={state.loading} disabled={tooMuch}><Receipt className="mr-2 h-4 w-4" aria-hidden="true" />Save payment {value > 0 ? rupees(value) : ''}</Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Opens WhatsApp with a prefilled reminder and logs that a reminder was sent. */
export function ReminderDialog({ target, onClose, onDone }: { target: CashTarget | null; onClose: () => void; onDone: (result: any) => void | Promise<void> }) {
  const [payBy, setPayBy] = useState('');
  const [text, setText] = useState('');
  const [edited, setEdited] = useState(false);
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [record, state] = useMutation(RECORD_REMINDER);
  const generated = useMemo(() => target ? reminderMessage({ customerName: target.customer?.name, orderNumber: target.orderNumber, bill: target.bill, received: target.received, credits: target.credits, balance: target.balance, payBy: payBy || null }) : '', [target, payBy]);

  useEffect(() => {
    if (!target) return;
    setPayBy(''); setEdited(false); setError(''); setKey(requestKey(`order-remind:${target.salesOrderId}`));
  }, [target]);
  useEffect(() => { if (!edited) setText(generated); }, [generated, edited]);

  async function send() {
    if (!target) return;
    setError('');
    // Opened in the click itself so the browser does not block it; the log is written next.
    window.open(whatsappHref(target.whatsappNumber, text), '_blank', 'noopener,noreferrer');
    try {
      const result = (await record({ variables: { input: { salesOrderId: target.salesOrderId, channel: 'whatsapp', payBy: payBy || null, idempotencyKey: key } } })).data?.recordPaymentReminder;
      await onDone(result);
      onClose();
    } catch (failure) {
      setError(`WhatsApp was opened, but the reminder could not be logged: ${describeApolloError(failure, 'RecordPaymentReminder').message}`);
    }
  }

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent showClose className="max-w-lg">
        {target ? (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle>Payment reminder · {target.orderNumber}</DialogTitle>
              <DialogDescription>
                {target.whatsappNumber ? <>Opens WhatsApp to <b className="text-[var(--ink-2)]">+{target.whatsappNumber}</b> with this message. You press send.</> : <>No valid mobile number on this customer. WhatsApp will ask whom to send it to.</>}
              </DialogDescription>
            </DialogHeader>
            <MoneyStrip target={target} />
            <Field label="Pay by" hint="Optional. Added to the message.">
              <Input type="date" value={payBy} min={indiaToday()} onChange={(event) => setPayBy(event.target.value)} />
            </Field>
            <Field label="Message" hint={edited ? <button type="button" className="font-bold text-[var(--brand-700)] underline" onClick={() => setEdited(false)}>Reset to the standard message</button> : 'You can change the words before sending.'}>
              <Textarea rows={11} value={text} onChange={(event) => { setText(event.target.value); setEdited(true); }} className="font-[inherit] text-sm" />
            </Field>
            <ErrorLine text={error} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="button" onClick={send} loading={state.loading} disabled={!text.trim()} className="bg-[#1f8f4e] text-white hover:bg-[#187a42]"><MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />Open WhatsApp</Button>
            </DialogFooter>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** "Customer promised to pay on <date>", with a short note. */
export function PromiseDialog({ target, onClose, onDone }: { target: CashTarget | null; onClose: () => void; onDone: (result: any) => void | Promise<void> }) {
  const [promisedOn, setPromisedOn] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [record, state] = useMutation(RECORD_PROMISE);
  useEffect(() => {
    if (!target) return;
    setPromisedOn(''); setNote(''); setError(''); setKey(requestKey(`order-promise:${target.salesOrderId}`));
  }, [target]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!target) return;
    if (!promisedOn) { setError('Choose the date the customer promised to pay.'); return; }
    setError('');
    try {
      const result = (await record({ variables: { input: { salesOrderId: target.salesOrderId, promisedOn, note: note.trim() || null, idempotencyKey: key } } })).data?.recordPaymentPromise;
      await onDone(result);
      onClose();
    } catch (failure) {
      setError(describeApolloError(failure, 'RecordPaymentPromise').message);
    }
  }

  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent showClose className="max-w-md">
        {target ? (
          <form onSubmit={submit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Promise to pay · {target.orderNumber}</DialogTitle>
              <DialogDescription>{rupees(target.balance)} due from {target.billToLabel || target.customer?.name || 'the customer'}.</DialogDescription>
            </DialogHeader>
            <Field label="Customer will pay on" required hint={promisedOn ? dayLabel(promisedOn) : undefined}>
              <Input type="date" value={promisedOn} min={indiaToday()} onChange={(event) => setPromisedOn(event.target.value)} data-autofocus />
            </Field>
            <Field label="Note" hint="Optional. For example: will send cheque with driver.">
              <Textarea rows={2} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
            </Field>
            <ErrorLine text={error} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" loading={state.loading}><CalendarCheck className="mr-2 h-4 w-4" aria-hidden="true" />Save promise</Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
