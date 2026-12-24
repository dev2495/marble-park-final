'use client';

import { useEffect, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { describeApolloError } from '@/lib/apollo-errors';
import { dayLabel, exactRupees, modeLabel, momentLabel } from '@/lib/payment-reminder';
import { PaymentFields, paymentInput, paymentIssue, type PaymentDraft } from './payment-fields';

const CORRECT_PAYMENT = gql`mutation CorrectPayment($id: ID!, $input: CorrectPaymentInput!, $reason: String!, $expectedUpdatedAt: String!) { correctPayment(id: $id, input: $input, reason: $reason, expectedUpdatedAt: $expectedUpdatedAt) }`;

export type CorrectablePayment = { id: string; receiptNumber: string; amount: number; paymentMode: string; reference?: string | null; notes?: string | null; receivedAt: string; updatedAt: string };

const indiaDay = (value: string) => new Date(new Date(value).getTime() + 330 * 60000).toISOString().slice(0, 10);

/** Fix the date, amount, type or reference of a payment that is not cash. The receipt number stays. */
export function CorrectPaymentDialog({ payment, changes, onClose, onDone }: { payment: CorrectablePayment | null; changes?: any[]; onClose: () => void; onDone: () => void | Promise<unknown> }) {
  const [draft, setDraft] = useState<PaymentDraft>({ mode: 'upi', amount: '', reference: '', receivedAt: '' });
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [correct, state] = useMutation(CORRECT_PAYMENT);
  useEffect(() => {
    if (!payment) return;
    setDraft({ mode: payment.paymentMode, amount: String(Number(payment.amount)), reference: payment.reference || '', receivedAt: indiaDay(payment.receivedAt) });
    setNotes(payment.notes || ''); setReason(''); setError('');
  }, [payment]);
  const issue = paymentIssue(draft);
  const changed = Boolean(payment) && (draft.mode !== payment!.paymentMode || Number(draft.amount) !== Number(payment!.amount) || draft.reference.trim() !== (payment!.reference || '') || draft.receivedAt !== indiaDay(payment!.receivedAt) || notes.trim() !== (payment!.notes || '').trim());

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!payment) return;
    if (issue) { setError(issue); return; }
    setError('');
    try {
      await correct({ variables: { id: payment.id, reason, expectedUpdatedAt: payment.updatedAt, input: { ...paymentInput(draft), notes: notes.trim() } } });
      onClose();
      await onDone();
    } catch (failure) {
      setError(describeApolloError(failure, 'CorrectPayment').message);
    }
  }

  return (
    <Dialog open={Boolean(payment)} onOpenChange={(open) => { if (!open) onClose(); }} dismissOnOverlay={false}>
      <DialogContent showClose className="max-w-lg">
        {payment ? <form onSubmit={submit} className="stack-4">
          <DialogHeader>
            <DialogTitle>Correct payment {payment.receiptNumber}</DialogTitle>
            <DialogDescription>The receipt keeps its number. What it was before, who changed it and why are kept.</DialogDescription>
          </DialogHeader>
          <PaymentFields value={draft} onChange={setDraft} without={payment.paymentMode === 'other' ? ['cash'] : ['cash', 'other']} />
          <Field label="Note"><Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={500} /></Field>
          <ReasonPicker key={payment.id} use="payment_correct" label="Why is it corrected" onChange={setReason} />
          {changes?.length ? <PaymentHistory changes={changes} /> : null}
          {error ? <p role="alert" className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Keep as it is</Button>
            <Button type="submit" className="min-h-11" loading={state.loading} disabled={!changed || !reason}>Save correction</Button>
          </DialogFooter>
        </form> : null}
      </DialogContent>
    </Dialog>
  );
}

function changeText(change: any) {
  const show: Record<string, (value: any) => string> = { amount: exactRupees, receivedAt: dayLabel, paymentMode: modeLabel, reference: (value) => value || 'none' };
  const labels: Record<string, string> = { amount: 'Amount', receivedAt: 'Date', paymentMode: 'Paid by', reference: 'Reference' };
  const parts = Object.keys(labels).filter((key) => (change.before?.[key] ?? null) !== (change.after?.[key] ?? null)).map((key) => `${labels[key]}: ${show[key](change.before?.[key])} to ${show[key](change.after?.[key])}`);
  if ((change.before?.notes || '') !== (change.after?.notes || '')) parts.push('Note changed');
  return parts.join('. ');
}

/** Every correction of one payment, newest first. */
export function PaymentHistory({ changes }: { changes: any[] }) {
  return (
    <details className="rounded-lg bg-[var(--bg-soft)] px-3 py-1">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-[var(--ink-2)]">Corrected {changes.length === 1 ? 'once' : `${changes.length} times`}, last by {changes[0]?.changedBy || 'a colleague'}</summary>
      <ul className="stack-2 pb-3">
        {changes.map((change) => <li key={change.id} className="text-sm text-[var(--ink-3)]"><p className="font-medium text-[var(--ink-2)]">{changeText(change)}</p><p>{change.changedBy || 'A colleague'}, {momentLabel(change.changedAt)}. {change.reason}</p></li>)}
      </ul>
    </details>
  );
}
