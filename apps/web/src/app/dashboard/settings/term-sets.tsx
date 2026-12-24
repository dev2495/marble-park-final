'use client';

import { Plus, Trash2 } from 'lucide-react';
import { MAX_TERM_SETS, type TermSet } from '@marble-park/pricing-contract/quote-terms';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/** Named terms for different kinds of work, for example stone or freight included. Staff choose one on the quote. */
export function TermSets({ value, onChange, shopTerms }: { value: TermSet[]; onChange: (sets: TermSet[]) => void; shopTerms: string }) {
  const change = (index: number, patch: Partial<TermSet>) => onChange(value.map((set, at) => (at === index ? { ...set, ...patch } : set)));
  return (
    <div className="lg:col-span-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[var(--ink)]">Saved terms to choose on a quote</h3>
          <p className="mt-1 max-w-2xl text-sm text-[var(--ink-4)]">Different work needs different terms, for example granite, or freight included. The terms above are used unless one of these is chosen.</p>
        </div>
        <Button type="button" variant="outline" className="h-11" disabled={value.length >= MAX_TERM_SETS} onClick={() => onChange([...value, { id: `t${Date.now().toString(36)}`, name: '', text: shopTerms }])}><Plus className="mr-2 h-4 w-4" />Add saved terms</Button>
      </div>
      {value.length ? (
        <ul className="mt-3 grid gap-3 lg:grid-cols-2">
          {value.map((set, index) => (
            <li key={set.id} className="rounded-md border border-[var(--line)] p-3">
              <div className="flex items-end gap-2">
                <label className="min-w-0 flex-1 text-xs font-semibold text-[var(--ink-3)]">Name<Input className="mt-1 h-11" value={set.name} maxLength={60} placeholder="e.g. Granite and stone" onChange={(event) => change(index, { name: event.target.value })} /></label>
                <Button type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label={`Remove ${set.name || 'these terms'}`} onClick={() => onChange(value.filter((_, at) => at !== index))}><Trash2 className="h-4 w-4" /></Button>
              </div>
              <label className="mt-3 block text-xs font-semibold text-[var(--ink-3)]">Terms<textarea value={set.text} onChange={(event) => change(index, { text: event.target.value })} className="mt-1 min-h-32 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 py-2 text-sm font-normal leading-6 text-[var(--ink)] outline-hidden focus:border-[var(--brand-400)]" /></label>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-2 text-xs text-[var(--ink-4)]">Press Save settings below to keep changes. Confirmed quotes keep the terms the customer agreed to.</p>
    </div>
  );
}
