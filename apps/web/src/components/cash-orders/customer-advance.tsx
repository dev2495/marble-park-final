'use client';

import { useEffect, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { CheckCircle2, Clock, FileText, MessageCircle, PiggyBank } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { describeApolloError } from '@/lib/apollo-errors';
import { advanceMessage, exactRupees, requestKey, whatsappHref } from '@/lib/payment-reminder';
import { PaymentFields, emptyPayment, paymentButton, paymentInput, paymentIssue, paymentOutcome, paymentWaits, usePaymentRules, type PaymentDraft, type PaymentRules } from './payment-fields';

// A customer's advance: money they leave with the shop before there is an order. Taken here, then counted
// for an order while it is made or later. The same parts on every screen that shows it.

const HELD = gql`query CustomerAdvance($id: ID!) { customerAdvance(customerId: $id) }`;
const TAKE = gql`mutation TakeCustomerAdvance($input: CustomerAdvanceInput!) { takeCustomerAdvance(input: $input) }`;
const USE = gql`mutation UseAdvanceOnOrder($id: ID!, $amount: Float!, $key: String!) { useAdvanceOnOrder(salesOrderId: $id, amount: $amount, idempotencyKey: $key) }`;
const PUT_BACK = gql`mutation PutAdvanceBack($id: ID!, $reason: String!) { putAdvanceBack(paymentId: $id, reason: $reason) }`;

export type AdvanceHeld = { available: number; waiting: number; /** A credit order may use it too (Settings). */ onCredit?: boolean };
const two = (value: number) => Math.round(value * 100) / 100;

function ErrorLine({ text }: { text: string }) {
  return text ? <p role="alert" className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-sm font-medium text-[var(--danger-fg)]">{text}</p> : null;
}

/** What this customer's next order could use now. */
export function useCustomerAdvance(customerId?: string | null) {
  const { data, refetch } = useQuery(HELD, { variables: { id: customerId || '' }, skip: !customerId, fetchPolicy: 'network-only', errorPolicy: 'ignore' });
  return { held: (customerId ? data?.customerAdvance : null) as AdvanceHeld | null, refetch };
}

/**
 * The choice on a new order. Nothing chosen yet means: use it on a cash order, as much as the order takes.
 * `amount` stays null until someone types, so the figure follows the order while lines are added.
 */
export type AdvanceChoice = { customerId: string; on: boolean | null; amount: string | null };
export const noAdvanceChoice: AdvanceChoice = { customerId: '', on: null, amount: null };

export function advanceToUse(choice: AdvanceChoice, customerId: string | null | undefined, held: AdvanceHeld | null, rules: PaymentRules | null, orderTotal: number, paymentMode: string) {
  const own = choice.customerId === customerId ? choice : noAdvanceChoice;
  const most = two(Math.min(Number(held?.available || 0), Math.max(0, orderTotal)));
  // A credit order takes no money here, so the advance waits for a cash order.
  const off = paymentMode === 'credit' && !held?.onCredit;
  const can = !off && Boolean(rules?.canRecord) && Number(held?.available || 0) > 0;
  const on = can && (own.on ?? paymentMode === 'cash');
  const typed = own.amount === null ? most : Number(own.amount || 0);
  const issue = !on || own.amount === null ? '' : !(typed >= 0) ? 'Enter how much of the advance to use.' : typed > Number(held?.available || 0) + 0.001 ? `Only ${exactRupees(held?.available)} is with us.` : typed > orderTotal + 0.001 ? `More than the order total (${exactRupees(orderTotal)}).` : '';
  return { off, can, on, most, amount: on && !issue ? two(typed) : 0, text: own.amount ?? (most > 0 ? String(most) : ''), issue };
}

/** "Advance with us" on a new order: use it or keep it, and how much. */
export function AdvanceHeldField({ held, use, choice, customerId, onChange, disabled }: { held: AdvanceHeld | null; use: ReturnType<typeof advanceToUse>; choice: AdvanceChoice; customerId: string; onChange: (next: AdvanceChoice) => void; disabled?: boolean }) {
  if (!held || use.off || (!(held.available > 0) && !(held.waiting > 0))) return null;
  const own = choice.customerId === customerId ? choice : { ...noAdvanceChoice, customerId };
  const left = two(held.available - use.amount);
  return (
    <fieldset disabled={disabled} className="min-w-0 rounded-lg border border-[var(--success-border)]/40 bg-[var(--success-bg)] p-3 text-sm normal-case tracking-normal">
      <legend className="sr-only">Advance with us</legend>
      {held.available > 0 ? <>
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 text-[var(--ink-2)]"><PiggyBank className="mr-1.5 inline h-4 w-4 text-[var(--success-fg)]" aria-hidden="true" />Advance with us <b className="tabular-nums text-[var(--ink)]">{exactRupees(held.available)}</b></p>
        </div>
        {use.can ? <>
          <label className="mt-1 flex min-h-11 items-center gap-3 font-medium text-[var(--ink)]">
            <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--brand-600)]" checked={use.on} onChange={(event) => onChange({ ...own, on: event.target.checked, amount: null })} />Use it on this order
          </label>
          {use.on ? (
            <Field label="How much of it (₹)" error={use.issue || undefined} hint={use.issue ? undefined : use.most <= 0 ? 'Add items first. It follows the order total.' : left > 0 ? `${exactRupees(left)} stays with us for later.` : 'All of it.'}>
              <Input type="number" inputMode="decimal" min={0} step="0.01" value={use.text} onChange={(event) => onChange({ ...own, on: true, amount: event.target.value })} className="h-11 tabular-nums" />
            </Field>
          ) : <p className="text-[13px] text-[var(--ink-3)]">It stays with us for another order.</p>}
        </> : <p className="mt-1 text-[13px] text-[var(--ink-3)]">Someone who may record payments can use it on the order later.</p>}
      </> : null}
      {held.waiting > 0 ? <p className="mt-1 text-[13px] text-[var(--warning-fg)]"><Clock className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />{exactRupees(held.waiting)} {held.available > 0 ? 'more ' : 'of advance '}waits for the office. It can be used once they confirm it.</p> : null}
    </fieldset>
  );
}

/** What is left to pay on a new order, once an advance is used or money is taken now. */
export function PaymentSummary({ total, used, now, waits }: { total: number; used: number; now: number; waits: boolean }) {
  if (!(used > 0) && !(now > 0)) return null;
  const left = Math.max(0, two(total - used - now));
  const over = Math.max(0, two(used + now - total));
  const line = (label: string, value: string, strong = false) => <div className={`flex justify-between gap-3 ${strong ? 'mt-1 border-t border-[var(--line)] pt-1.5 text-base font-semibold text-[var(--ink)]' : 'text-[var(--ink-3)]'}`}><dt>{label}</dt><dd className="tabular-nums">{value}</dd></div>;
  return <dl aria-live="polite" className="rounded-lg bg-[var(--bg-soft)] px-3 py-2 text-sm normal-case tracking-normal">
    {line('Order total', exactRupees(total))}
    {used > 0 ? line('Advance used', `− ${exactRupees(used)}`) : null}
    {now > 0 ? line(waits ? 'Taken now, to be confirmed' : 'Taken now', `− ${exactRupees(now)}`) : null}
    {over > 0 ? line('More than the order needs', exactRupees(over), true) : line(left > 0 ? 'Left to pay' : 'Paid in full', exactRupees(left), true)}
  </dl>;
}

type Owing = { id: string; orderNumber: string; balance: number };

/** Take money from a customer before there is an order. */
export function TakeAdvanceDialog({ customer, owing = [], open, onClose, onDone, onForOrder }: {
  customer: { id: string; name: string; whatsapp?: string | null } | null; owing?: Owing[]; open: boolean; onClose: () => void; onDone: (result: any) => void | Promise<unknown>;
  /** The money is for an order that already waits for payment. */
  onForOrder?: (order: Owing) => void;
}) {
  const [draft, setDraft] = useState<PaymentDraft>(emptyPayment());
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [done, setDone] = useState<any>(null);
  const [take, state] = useMutation(TAKE);
  const rules = usePaymentRules();
  const customerId = customer?.id;
  useEffect(() => {
    if (!open || !customerId) return;
    setDraft(emptyPayment()); setNotes(''); setError(''); setDone(null); setKey(requestKey(`advance:${customerId}`));
  }, [open, customerId]);
  if (!customer) return null;
  const waits = paymentWaits(rules, draft.mode);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const issue = paymentIssue(draft);
    setError(issue);
    if (issue) return;
    try {
      const result = (await take({ variables: { input: { customerId: customer!.id, ...paymentInput(draft), notes: notes.trim() || null, idempotencyKey: key } } })).data?.takeCustomerAdvance;
      setDone(result);
      await onDone(result);
    } catch (failure) { setError(describeApolloError(failure, 'TakeCustomerAdvance').message); }
  }

  const receipt = done?.payment;
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }} dismissOnOverlay={false}>
      <DialogContent showClose className="max-w-lg">
        {done && !receipt ? (
          <div className="stack-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><Clock className="h-5 w-5 text-[var(--warning-fg)]" aria-hidden="true" />Sent to the office</DialogTitle>
              <DialogDescription>{exactRupees(done.request?.amount)} from {customer.name} waits until someone in the office confirms it.</DialogDescription>
            </DialogHeader>
            <p className="text-sm text-[var(--ink-2)]">Hand over the money. It is added to the customer&apos;s ledger, and can be used on an order, once it is confirmed. You will be told.</p>
            <DialogFooter><Button type="button" className="min-h-11" onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : done ? (
          <div className="stack-4">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><CheckCircle2 className="h-5 w-5 text-[var(--success-fg)]" aria-hidden="true" />Advance saved</DialogTitle>
              <DialogDescription>Receipt {receipt.receiptNumber}, {exactRupees(receipt.amount)} from {customer.name}. It is on their account now.</DialogDescription>
            </DialogHeader>
            <div className="rounded-xl bg-[var(--success-bg)] p-4 text-center">
              <p className="text-sm font-medium text-[var(--ink-3)]">Advance with us</p>
              <p className="mt-1 text-3xl font-bold tabular-nums text-[var(--success-fg)]">{exactRupees(done.available)}</p>
              <p className="mt-1 text-[13px] text-[var(--ink-3)]">It is offered when their next order is made.</p>
            </div>
            <DialogFooter className="sm:justify-between">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button asChild variant="outline" className="min-h-11"><a href={`/api/pdf/receipt/${receipt.id}`} target="_blank" rel="noreferrer"><FileText className="mr-2 h-4 w-4" aria-hidden="true" />Receipt PDF</a></Button>
                <Button asChild variant="outline" className="min-h-11"><a href={whatsappHref(customer.whatsapp, advanceMessage({ customerName: customer.name, receiptNumber: receipt.receiptNumber, amount: receipt.amount, mode: receipt.paymentMode, reference: receipt.reference, receivedAt: receipt.receivedAt, held: done.available }))} target="_blank" rel="noreferrer"><MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />Send on WhatsApp</a></Button>
              </div>
              <Button type="button" className="min-h-11" onClick={onClose}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} className="stack-4">
            <DialogHeader>
              <DialogTitle>Take an advance</DialogTitle>
              <DialogDescription>From {customer.name}, before there is an order.{rules && !rules.creditOrders ? ' Money for a credit order is not entered here.' : ''}</DialogDescription>
            </DialogHeader>
            {owing.length ? (
              <div className="rounded-lg border border-[var(--warning-border)]/40 bg-[var(--warning-bg)] px-3 py-2 text-sm">
                <p className="text-[var(--warning-fg)]">They still have to pay on {owing.length === 1 ? 'this order' : `${owing.length} orders`}. Is this money for {owing.length === 1 ? 'it' : 'one of them'}?</p>
                <ul className="mt-1.5 flex flex-wrap gap-2">{owing.slice(0, 3).map((row) => <li key={row.id}>{onForOrder ? <Button type="button" variant="outline" className="h-11 bg-[var(--surface)]" onClick={() => onForOrder(row)}>{row.orderNumber}, {exactRupees(row.balance)}</Button> : <span className="font-medium text-[var(--ink)]">{row.orderNumber}, {exactRupees(row.balance)}</span>}</li>)}</ul>
              </div>
            ) : null}
            <PaymentFields value={draft} onChange={(next) => { setDraft(next); setError(''); }} />
            <Field label="Note" hint="If needed, for example what it is for"><Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={500} /></Field>
            <p className={`rounded-lg px-3 py-2 text-sm ${waits ? 'bg-[var(--warning-bg)] text-[var(--warning-fg)]' : 'bg-[var(--bg-soft)] text-[var(--ink-3)]'}`}>{waits ? 'The office will be asked to confirm. It is not in the customer\'s ledger until then.' : paymentOutcome(rules, draft.mode)}</p>
            <ErrorLine text={error} />
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Cancel</Button>
              <Button type="submit" className="h-auto min-h-11 whitespace-normal" loading={state.loading}>{paymentButton(rules, draft.mode, Number(draft.amount || 0), 'advance')}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export type UseTarget = { salesOrderId: string; orderNumber: string; balance: number; waiting?: number };

/** Count the customer's advance for an order that is already made. */
export function UseAdvanceDialog({ target, held, onClose, onDone }: { target: UseTarget | null; held: AdvanceHeld | null; onClose: () => void; onDone: (message: string) => void | Promise<unknown> }) {
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState('');
  const [countAdvance, state] = useMutation(USE);
  const needs = target ? Math.max(0, two(target.balance - Number(target.waiting || 0))) : 0;
  const most = two(Math.min(needs, Number(held?.available || 0)));
  useEffect(() => {
    if (!target) return;
    setAmount(most > 0 ? String(most) : ''); setError(''); setKey(requestKey(`use-advance:${target.salesOrderId}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target]);
  if (!target) return null;
  const value = Number(amount || 0);
  const left = Math.max(0, two(target.balance - value));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!(value > 0) || value > most + 0.001) { setError(`Enter an amount up to ${exactRupees(most)}.`); return; }
    setError('');
    try {
      const after = (await countAdvance({ variables: { id: target!.salesOrderId, amount: two(value), key } })).data?.useAdvanceOnOrder;
      await onDone(`${exactRupees(value)} of the advance is counted for ${target!.orderNumber}. ${Number(after?.balance) > 0 ? `${exactRupees(after.balance)} is left to pay.` : 'The order is paid in full.'}`);
      onClose();
    } catch (failure) { setError(describeApolloError(failure, 'UseAdvanceOnOrder').message); }
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent showClose className="max-w-md">
        <form onSubmit={submit} className="stack-4">
          <DialogHeader>
            <DialogTitle>Use the advance on {target.orderNumber}</DialogTitle>
            <DialogDescription>{exactRupees(held?.available)} is with us. The order still needs {exactRupees(needs)}{Number(target.waiting) > 0 ? `, besides ${exactRupees(target.waiting)} waiting for the office` : ''}.</DialogDescription>
          </DialogHeader>
          <Field label="How much to use (₹)" required hint={value > 0 && value <= most + 0.001 ? (left > 0 ? `${exactRupees(left)} will be left to pay.` : 'This pays the order in full.') : `Up to ${exactRupees(most)}.`}>
            <Input type="number" inputMode="decimal" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} className="h-11 text-lg font-semibold tabular-nums" data-autofocus />
          </Field>
          <ErrorLine text={error} />
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Cancel</Button>
            <Button type="submit" className="min-h-11" loading={state.loading}>Use {value > 0 ? exactRupees(value) : 'it'} on this order</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Take an advance off an order again, when it was used on the wrong one. */
export function PutBackDialog({ row, orderNumber, onClose, onDone }: { row: { paymentId: string; amount: number } | null; orderNumber: string; onClose: () => void; onDone: (message: string) => void | Promise<unknown> }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [putBack, state] = useMutation(PUT_BACK);
  useEffect(() => { if (row) { setReason(''); setError(''); } }, [row]);
  if (!row) return null;
  const submit = async () => {
    if (!reason || state.loading) return;
    try {
      await putBack({ variables: { id: row.paymentId, reason } });
      await onDone(`${exactRupees(row.amount)} is back with the customer's advance. ${orderNumber} needs it again.`);
      onClose();
    } catch (failure) { setError(describeApolloError(failure, 'PutAdvanceBack').message); }
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent showClose className="max-w-md">
        <div className="stack-4">
          <DialogHeader>
            <DialogTitle>Take {exactRupees(row.amount)} off {orderNumber}?</DialogTitle>
            <DialogDescription>The money stays with us as the customer&apos;s advance, to use on another order. {orderNumber} will need it again.</DialogDescription>
          </DialogHeader>
          <ReasonPicker use="money_move" onChange={setReason} />
          <ErrorLine text={error} />
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Keep it on the order</Button>
            <Button type="button" className="min-h-11" loading={state.loading} disabled={!reason} onClick={submit}>Put it back</Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
