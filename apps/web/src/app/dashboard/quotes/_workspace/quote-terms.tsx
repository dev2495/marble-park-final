'use client';

import { useState } from 'react';
import { termsForCharges, termsInForce, termsIssue, type TermSet } from '@marble-park/pricing-contract/quote-terms';

type Props = {
  /** Text typed for this quote; empty means the shop's terms. */
  own: string;
  onChange: (text: string) => void;
  shopTerms: string;
  /** The shop's terms on the day this quote was confirmed. */
  confirmedTerms?: string;
  sets: TermSet[];
  charges: Array<{ kind: string; label?: string; amount: number }>;
  withoutGst: boolean;
  disabled?: boolean;
};

const link = 'min-h-11 text-[11px] font-semibold text-[var(--brand-700)] hover:underline disabled:opacity-50 xl:min-h-0';

/** The terms exactly as they will print, with saved terms to choose from and a box to change them for this quote. */
export function QuoteTerms({ own, onChange, shopTerms, confirmedTerms = '', sets, charges, withoutGst, disabled }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inForce = termsInForce(own, confirmedTerms, shopTerms);
  const chosen = !own.trim() ? 'shop' : sets.find((set) => set.text.trim() === own.trim())?.id || 'own';
  const issue = termsIssue(inForce, charges);
  const charged = charges.filter((row) => Number(row.amount) > 0).map((row) => (row.label || row.kind).toLowerCase()).join(' and ');
  const gstLines = withoutGst && /\bGST\b/i.test(inForce);
  const open = () => { setDraft(inForce); setEditing(true); };
  /** Takes a whole text: a saved one, the shop's, or the corrected one. */
  const take = (text: string) => { type(text); setDraft(text.trim() || termsInForce('', confirmedTerms, shopTerms)); };
  const choose = (id: string) => (id === 'own' ? open() : take(id === 'shop' ? '' : sets.find((set) => set.id === id)?.text || ''));
  // What is typed the same as the shop's terms is the shop's terms.
  function type(text: string) {
    return onChange(!text.trim() || text.trim() === termsInForce('', confirmedTerms, shopTerms) ? '' : text);
  }

  return (
    <div className="mt-3 border-t border-[var(--line)] pt-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="quote-terms-choice" className="font-semibold text-[var(--ink)]">Terms on the PDF</label>
        {disabled ? null : <button type="button" className={link} aria-expanded={editing} onClick={() => (editing ? setEditing(false) : open())}>{editing ? 'Done' : 'Change'}</button>}
      </div>
      <select id="quote-terms-choice" disabled={disabled} value={chosen} onChange={(event) => choose(event.target.value)} className="mt-1 h-11 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-2 text-xs xl:h-8">
        <option value="shop">{confirmedTerms.trim() && confirmedTerms.trim() !== shopTerms.trim() ? 'Shop terms on the day it was confirmed' : 'Shop terms'}</option>
        {sets.map((set) => <option key={set.id} value={set.id}>{set.name}</option>)}
        <option value="own">Written for this quote</option>
      </select>
      {editing && !disabled ? (
        <>
          <textarea aria-label="Terms for this quote" value={draft} onChange={(event) => { setDraft(event.target.value); type(event.target.value); }} className="mt-2 min-h-44 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] p-2 text-base leading-5 xl:text-xs" />
          <div className="flex flex-wrap gap-x-4">
            {own.trim() ? <button type="button" className={link} onClick={() => take('')}>Use the shop terms again</button> : null}
            <p className="py-1 text-[11px] text-[var(--ink-4)]">Changes only this quote. Shop terms and saved terms are in Settings.</p>
          </div>
        </>
      ) : (
        <p className="mt-2 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md bg-[var(--bg-soft)] p-2 leading-5 text-[var(--ink-3)]">{inForce || 'No terms yet. Write them here or in Settings.'}</p>
      )}
      {issue ? (
        <div role="status" className="mt-2 rounded-md border border-[var(--warning)] bg-[var(--warning-bg)] p-2 text-[var(--ink-2)]">
          {issue === 'extra' ? `This quote charges ${charged}, but the terms say it is extra.` : charged ? `This quote charges ${charged}. The terms say something else is included.` : 'The terms say freight or labour is included, but this quote does not charge it.'}
          {disabled ? null : <button type="button" className={`${link} mt-1 block`} onClick={() => take(termsForCharges(inForce, charges))}>{issue === 'extra' ? 'Say it is included' : charged ? 'Correct the terms' : 'Say it is extra'}</button>}
        </div>
      ) : null}
      {gstLines ? <p className="mt-1 text-[11px] text-[var(--ink-4)]">This quote is without GST, so lines that mention GST are left off the PDF.</p> : null}
    </div>
  );
}
