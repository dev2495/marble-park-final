'use client';

import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { PAYMENT_MODES, exactRupees, indiaToday } from '@/lib/payment-reminder';

// One payment form for every place money is entered: an order, the customer account, the advance on
// a new order and a correction. How they paid comes first, because it decides the rest: cash has no
// date, the others need the day the money came and usually a reference.

export type PaymentRules = { canRecord: boolean; canRecordOnAccount: boolean; canConfirm: boolean; waitingModes: string[]; /** Payments are recorded on credit orders too (Settings). */ creditOrders?: boolean };
export type PaymentDraft = { mode: string; amount: string; reference: string; receivedAt: string };

const PAYMENT_RULES = gql`query PaymentRules { paymentRules }`;

/** What this person's payments do. The server decides again when it is saved. */
export function usePaymentRules(skip = false): PaymentRules | null {
  const { data } = useQuery(PAYMENT_RULES, { fetchPolicy: 'cache-and-network', errorPolicy: 'ignore', skip });
  return data?.paymentRules || null;
}

export function emptyPayment(amount: number | string = ''): PaymentDraft {
  return { mode: 'cash', amount: String(amount), reference: '', receivedAt: indiaToday() };
}

export function paymentWaits(rules: PaymentRules | null, mode: string) {
  return Boolean(rules?.waitingModes?.includes(mode));
}

/** What will happen, in words, before the button is pressed. */
export function paymentOutcome(rules: PaymentRules | null, mode: string) {
  if (paymentWaits(rules, mode)) return 'The office will be asked to confirm. The customer still shows as owing this money until then.';
  if (mode === 'cash') return 'You are confirming you have this cash. It cannot be changed later, only cancelled by an owner.';
  return 'The date, amount and reference can be corrected later. Every change is kept.';
}

export function paymentButton(rules: PaymentRules | null, mode: string, amount: number, what = 'payment') {
  const value = amount > 0 ? ` ${exactRupees(amount)}` : '';
  if (paymentWaits(rules, mode)) return `Send${value} to the office to confirm`;
  return mode === 'cash' ? `I have the cash, save${value}` : `Save ${what}${value}`;
}

/** The first thing wrong with the form, or ''. */
export function paymentIssue(draft: PaymentDraft, max?: number) {
  const info = PAYMENT_MODES.find((row) => row.value === draft.mode);
  const amount = Number(draft.amount || 0);
  if (!(amount > 0)) return 'Enter the amount received.';
  if (max !== undefined && amount > max + 0.001) return `That is more than what is still to pay (${exactRupees(max)}).`;
  if (draft.mode !== 'cash' && (!draft.receivedAt || draft.receivedAt > indiaToday())) return 'Choose the day the money came, up to today.';
  if (info?.needsReference && !draft.reference.trim()) return `Enter the ${(info.referenceLabel || 'reference').replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())}.`;
  return '';
}

/** The fields the server takes, from the form. Cash sends no date: it is dated when it is confirmed. */
export function paymentInput(draft: PaymentDraft) {
  return { paymentMode: draft.mode, amount: Number(draft.amount || 0), reference: draft.reference.trim() || null, receivedAt: draft.mode === 'cash' ? null : draft.receivedAt };
}

export function ModeButtons({ value, onChange, without = [], legend = 'How they paid' }: { value: string; onChange: (mode: string) => void; without?: string[]; legend?: string }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mp-field-label mb-1.5">{legend}</legend>
      <div className="grid grid-cols-2 gap-2 min-[420px]:grid-cols-4">
        {PAYMENT_MODES.filter((row) => !without.includes(row.value)).map((row) => (
          <button key={row.value} type="button" aria-pressed={value === row.value} onClick={() => onChange(row.value)}
            className={cn('min-h-11 rounded-lg border px-2 text-sm font-semibold transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]',
              value === row.value ? 'border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]' : 'border-[var(--input-border)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[var(--input-border-hover)]')}>{row.label}</button>
        ))}
      </div>
    </fieldset>
  );
}

export function PaymentFields({ value, onChange, without, amountLabel = 'Amount (₹)', amountHint, amountError, showAmount = true }: {
  value: PaymentDraft; onChange: (next: PaymentDraft) => void; without?: string[]; amountLabel?: string; amountHint?: string; amountError?: string; showAmount?: boolean;
}) {
  const info = PAYMENT_MODES.find((row) => row.value === value.mode);
  const set = (patch: Partial<PaymentDraft>) => onChange({ ...value, ...patch });
  const cash = value.mode === 'cash';
  return (
    <div className="stack-4">
      <ModeButtons value={value.mode} onChange={(mode) => set({ mode })} without={without} />
      <div className="grid gap-4 sm:grid-cols-2">
        {showAmount ? <Field label={amountLabel} required hint={amountHint} error={amountError}>
          <Input type="number" inputMode="decimal" min="0.01" step="0.01" value={value.amount} onChange={(event) => set({ amount: event.target.value })} className="h-11 text-lg font-semibold tabular-nums" data-autofocus />
        </Field> : null}
        {cash
          ? <div className="stack-1.5"><p className="mp-field-label">Date</p><p className="flex min-h-11 items-center text-sm text-[var(--ink-3)]">Today. Cash is always dated today.</p></div>
          : <Field label="Day the money came" required><Input type="date" value={value.receivedAt} max={indiaToday()} onChange={(event) => set({ receivedAt: event.target.value })} className="h-11" /></Field>}
        {cash ? null : <Field label={info?.referenceLabel || 'Reference'} required={Boolean(info?.needsReference)} hint={info?.needsReference ? undefined : 'If there is one'} className="sm:col-span-2">
          <Input value={value.reference} onChange={(event) => set({ reference: event.target.value })} maxLength={120} autoComplete="off" className="h-11" />
        </Field>}
      </div>
    </div>
  );
}

/**
 * An advance typed while an order is being made. Only the amount is asked first; how it was paid, the
 * day and the reference follow once there is an amount, with what will happen to it.
 */
export function AdvanceFields({ value, onChange, rules, max, disabled, label = 'Advance received now (₹)' }: { label?: string; value: PaymentDraft; onChange: (next: PaymentDraft) => void; rules: PaymentRules | null; max: number; disabled?: boolean }) {
  const amount = Number(value.amount || 0);
  if (rules && !rules.canRecord) return <p className="rounded-lg bg-[var(--bg-soft)] px-3 py-2 text-sm text-[var(--ink-3)]">You can make the order without an advance. Someone who may record payments can enter it later.</p>;
  return (
    <fieldset disabled={disabled} className="min-w-0 stack-4">
      <Field label={label} hint="Leave it empty if nothing was paid." error={amount > max + 0.001 ? `More than what is left to pay (${exactRupees(max)}).` : undefined}>
        <Input type="number" inputMode="decimal" min={0} step="0.01" value={value.amount} onChange={(event) => onChange({ ...value, amount: event.target.value })} className="h-11 tabular-nums" />
      </Field>
      {amount > 0 ? <>
        <PaymentFields value={value} onChange={onChange} showAmount={false} />
        <p className={cn('rounded-lg px-3 py-2 text-sm', paymentWaits(rules, value.mode) ? 'bg-[var(--warning-bg)] text-[var(--warning-fg)]' : 'bg-[var(--bg-soft)] text-[var(--ink-3)]')}>{paymentWaits(rules, value.mode) ? 'The order is made now. The office will be asked to confirm this advance, and it counts only after that.' : paymentOutcome(rules, value.mode)}</p>
      </> : null}
    </fieldset>
  );
}

/** The advance as the order mutations take it. */
export function advanceInput(draft: PaymentDraft) {
  const amount = Number(draft.amount || 0);
  return amount > 0
    ? { advanceAmount: amount, advancePaymentMode: draft.mode, advanceReference: draft.reference.trim() || undefined, advanceReceivedAt: draft.mode === 'cash' ? undefined : draft.receivedAt }
    : { advanceAmount: 0 };
}
