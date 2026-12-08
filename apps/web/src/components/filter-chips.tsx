'use client';

import { X } from 'lucide-react';

export type ActiveFilter = { key: string; label: string; onRemove: () => void };

/**
 * The filters in force, one chip each, so it is always clear why a list shows what it shows.
 * Each chip removes its own filter; "Clear all" removes them together.
 */
export function FilterChips({ filters, onClearAll, resultText }: { filters: ActiveFilter[]; onClearAll: () => void; resultText?: string }) {
  if (!filters.length) return resultText ? <p className="text-xs font-bold text-[var(--ink-4)]" aria-live="polite">{resultText}</p> : null;
  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Filters in use">
      {resultText ? <span className="text-xs font-bold text-[var(--ink-4)]" aria-live="polite">{resultText}</span> : null}
      {filters.map((filter) => (
        <button key={filter.key} type="button" onClick={filter.onRemove} className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--brand-50)] px-3 py-1 text-xs font-bold text-[var(--brand-800)] hover:border-[var(--brand-300)]" aria-label={`Remove filter: ${filter.label}`}>
          {filter.label}<X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      ))}
      <button type="button" onClick={onClearAll} className="min-h-8 rounded-full px-2 py-1 text-xs font-black uppercase tracking-wider text-[var(--ink-3)] underline-offset-2 hover:underline">Clear all</button>
    </div>
  );
}
