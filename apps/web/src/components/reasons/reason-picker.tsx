'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export const REASON_CHOICES = gql`query ReasonChoices($use: String!) { reasonChoices(use: $use) }`;

type Choice = { id: string; code: string; label: string; needsNote: boolean };
const OTHER = 'other';

/**
 * Pick a reason instead of typing one. The lists live on Master Data > Reasons.
 *
 *   const [reason, setReason] = useState('');
 *   <ReasonPicker use="order_cancel" onChange={setReason} />
 *   <Button disabled={!reason}>Cancel order</Button>
 *
 * `onChange` gives plain words to send as the reason ("Broken on arrival: two corners"), or ''
 * until the choice is complete, so `!reason` is all a form needs to check. The server reads the
 * same words back to the list. To start again (a dialog opened for another record) change `key`.
 * If the list cannot be loaded, it becomes a plain text box so work never stops.
 */
export function ReasonPicker({ use, onChange, label = 'Reason', required = true, suggested, error, disabled, className }: {
  /** One of REASON_USES on the server. */
  use: string;
  onChange: (reason: string) => void;
  label?: string;
  required?: boolean;
  /** Wording to select at the start, if the list has it. */
  suggested?: string;
  error?: string;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  const { data, loading, error: loadError } = useQuery(REASON_CHOICES, { variables: { use }, fetchPolicy: 'cache-and-network', errorPolicy: 'all' });
  const choices: Choice[] = data?.reasonChoices || [];
  const [picked, setPicked] = useState('');
  const [note, setNote] = useState('');
  const started = useRef(false);

  const send = (choiceId: string, text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!choiceId) return onChange('');
    if (choiceId === OTHER) return onChange(clean.length >= 3 ? `Other: ${clean}` : '');
    const choice = choices.find((row) => row.id === choiceId);
    if (!choice || (choice.needsNote && clean.length < 3)) return onChange('');
    return onChange(clean ? `${choice.label}: ${clean}` : choice.label);
  };
  const pick = (choiceId: string) => { setPicked(choiceId); send(choiceId, note); };
  const write = (text: string) => { setNote(text); send(picked, text); };

  useEffect(() => {
    if (started.current || !suggested || !choices.length) return;
    started.current = true;
    const match = choices.find((row) => row.label.toLowerCase() === suggested.toLowerCase());
    if (match) { setPicked(match.id); onChange(match.needsNote ? '' : match.label); }
    // Only when the list first arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choices.length, suggested]);

  const title = <>{label}{required ? <><span aria-hidden="true" className="ml-0.5 text-[var(--danger-fg)]">*</span><span className="sr-only"> (required)</span></> : null}</>;
  const message = error ? <p id={`${id}-error`} role="alert" className="text-[13px] font-medium text-[var(--danger-fg)]">{error}</p> : null;

  if (loadError && !data) {
    return (
      <div className={cn('stack-1.5', className)}>
        <label htmlFor={`${id}-text`} className="mp-field-label">{title}</label>
        <Input id={`${id}-text`} maxLength={300} disabled={disabled} aria-required={required || undefined} onChange={(event) => { const text = event.target.value.trim(); onChange(text.length >= 3 ? `Other: ${text}` : ''); }} />
        <p className="text-[13px] text-[var(--ink-4)]">The list of reasons did not load. Write the reason instead.</p>
        {message}
      </div>
    );
  }

  const chosen = choices.find((row) => row.id === picked);
  const noteNeeded = picked === OTHER || Boolean(chosen?.needsNote);
  const options = [...choices, { id: OTHER, code: '', label: 'Other', needsNote: true }];
  return (
    <fieldset disabled={disabled} className={cn('min-w-0 stack-2', className)} aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="mp-field-label">{title}</legend>
      {loading && !data ? (
        <p role="status" className="text-sm text-[var(--ink-4)]">Loading reasons…</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {options.map((row) => (
            <label
              key={row.id}
              className={cn(
                'relative inline-flex min-h-11 cursor-pointer items-center rounded-lg border px-3.5 text-sm font-medium transition-colors focus-within:ring-2 focus-within:ring-[var(--focus)] focus-within:ring-offset-1',
                picked === row.id ? 'border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]' : 'border-[var(--input-border)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[var(--input-border-hover)]',
              )}
            >
              <input type="radio" name={id} value={row.id} checked={picked === row.id} onChange={() => pick(row.id)} className="absolute inset-0 cursor-pointer opacity-0" />
              {row.label}
            </label>
          ))}
        </div>
      )}
      {picked ? (
        <div className="stack-1.5">
          <label htmlFor={`${id}-note`} className="mp-field-label">{picked === OTHER ? 'Write the reason' : noteNeeded ? 'Add a short note' : 'Note (if needed)'}</label>
          <Input id={`${id}-note`} value={note} maxLength={300} aria-required={noteNeeded || undefined} onChange={(event) => write(event.target.value)} />
        </div>
      ) : null}
      {message}
    </fieldset>
  );
}

export default ReasonPicker;
