'use client';

import { useEffect, useMemo, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { CalendarCheck, CheckCircle2, Clock, FileText, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { describeApolloError } from '@/lib/apollo-errors';
import { dayLabel, exactRupees, indiaToday, receiptMessage, reminderMessage, requestKey, rupees, whatsappHref } from '@/lib/payment-reminder';
import { PaymentFields, emptyPayment, paymentButton, paymentInput, paymentIssue, paymentOutcome, paymentWaits, usePaymentRules, type PaymentDraft } from './payment-fields';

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
  /** Freight, loading and unloading inside the bill. */
  chargesTotal?: number;
  /** Entered but not confirmed by the office yet. */
  cashWaiting?: number;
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
          <p className="text-[13px] font-medium text-[var(--ink-4)]">{label}</p>
          <p className={`mt-0.5 text-base font-bold tabular-nums ${tone || 'text-[var(--ink)]'}`}>{rupees(value)}</p>
        </div>
      ))}
    </div>
  );
}

/** Record a payment against the order. Prefilled with the balance; one key per opened form. */
export function RecordPaymentDialog({ target, onClose, onDone }: { target: CashTarget | null; onClose: () => void; onDone: (result: any) => void | Promise<void> }) {
  const [draft, setDraft] = useState<PaymentDraft>(emptyPayment());
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [done, setDone] = useState<any>(null);
  const [record, state] = useMutation(RECORD_ORDER_PAYMENT);
  const rules = usePaymentRules();
  // Money already with the office is still shown as due, but should not be entered a second time.
  const waiting = Number(target?.cashWaiting || 0);

  useEffect(() => {
    if (!target) return;
    setDraft(emptyPayment(Math.max(0, Math.round((Number(target.balance || 0) - Number(target.cashWaiting || 0)) * 100) / 100) || ''));
    setNotes(''); setError(''); setDone(null);
    setKey(requestKey(`order-pay:${target.salesOrderId}`));
  }, [target]);

  const value = Number(draft.amount || 0);
  const tooMuch = target ? value > Number(target.balance) + 0.001 : false;
  const left = target ? Math.max(0, Math.round((Number(target.balance) - value) * 100) / 100) : 0;
  const waits = paymentWaits(rules, draft.mode);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!target) return;
    const issue = paymentIssue(draft, Number(target.balance));
    setError(issue);
    if (issue) return;
    try {
      const result = (await record({ variables: { input: { salesOrderId: target.salesOrderId, ...paymentInput(draft), notes: notes.trim() || null, idempotencyKey: key } } })).data?.recordOrderPayment;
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
        {target && done && !receipt ? (
          <div className="stack-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><Clock className="h-5 w-5 text-[var(--warning-fg)]" aria-hidden="true" />Sent to the office</DialogTitle>
              <DialogDescription>{exactRupees(done.request?.amount)} for {target.orderNumber} waits until someone in the office confirms it.</DialogDescription>
            </DialogHeader>
            <p className="text-sm text-[var(--ink-2)]">Hand over the money. {target.orderNumber} still shows {rupees(after?.balance || 0)} to pay until then. You will be told when it is confirmed, and the receipt is made at that moment.</p>
            <DialogFooter><Button type="button" className="min-h-11" onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : target && done ? (
          <div className="stack-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><CheckCircle2 className="h-5 w-5 text-[var(--success-fg)]" aria-hidden="true" />Payment recorded</DialogTitle>
              <DialogDescription>Receipt {receipt?.receiptNumber}, {exactRupees(receipt?.amount)} for {target.orderNumber}.</DialogDescription>
            </DialogHeader>
            <div className="rounded-xl bg-[var(--bg-soft)] p-4 text-center">
              <p className="text-sm font-medium text-[var(--ink-3)]">{Number(after?.balance || 0) > 0 ? 'Still to pay' : 'Fully paid'}</p>
              <p className={`mt-1 text-3xl font-bold tabular-nums ${Number(after?.balance || 0) > 0 ? 'text-[var(--danger-fg)]' : 'text-[var(--success-fg)]'}`}>{rupees(after?.balance || 0)}</p>
            </div>
            <DialogFooter className="sm:justify-between">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button asChild variant="outline" className="min-h-11"><a href={`/api/pdf/receipt/${receipt?.id}`} target="_blank" rel="noreferrer"><FileText className="mr-2 h-4 w-4" aria-hidden="true" />Receipt PDF</a></Button>
                <Button asChild variant="outline" className="min-h-11"><a href={whatsappHref(target.whatsappNumber, shareText)} target="_blank" rel="noreferrer"><MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />Send on WhatsApp</a></Button>
              </div>
              <Button type="button" className="min-h-11" onClick={onClose}>Done</Button>
            </DialogFooter>
          </div>
        ) : target ? (
          <form onSubmit={submit} className="stack-4">
            <DialogHeader>
              <DialogTitle>Record a payment</DialogTitle>
              <DialogDescription>{target.billToLabel || target.customer?.name || 'Customer'}, {target.orderNumber}. Still to pay {exactRupees(target.balance)}{waiting > 0 ? `, of which ${exactRupees(waiting)} is waiting for the office` : ''}.</DialogDescription>
            </DialogHeader>
            <PaymentFields value={draft} onChange={setDraft} amountHint={left > 0 ? `${exactRupees(left)} will still be to pay.` : 'This pays the order in full.'} amountError={tooMuch ? `More than what is still to pay (${exactRupees(target.balance)}).` : undefined} />
            <Field label="Note" hint="If needed">
              <Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={500} />
            </Field>
            <p className={`rounded-lg px-3 py-2 text-sm ${waits ? 'bg-[var(--warning-bg)] text-[var(--warning-fg)]' : 'bg-[var(--bg-soft)] text-[var(--ink-3)]'}`}>{paymentOutcome(rules, draft.mode)}</p>
            <ErrorLine text={error} />
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Cancel</Button>
              <Button type="submit" className="h-auto min-h-11 whitespace-normal" loading={state.loading} disabled={tooMuch}>{paymentButton(rules, draft.mode, value)}</Button>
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
  const generated = useMemo(() => target ? reminderMessage({ customerName: target.customer?.name, orderNumber: target.orderNumber, bill: target.bill, chargesTotal: target.chargesTotal, received: target.received, credits: target.credits, balance: target.balance, payBy: payBy || null }) : '', [target, payBy]);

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
          <div className="stack-4">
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
          <form onSubmit={submit} className="stack-4">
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
