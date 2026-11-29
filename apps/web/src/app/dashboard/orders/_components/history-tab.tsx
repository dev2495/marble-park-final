'use client';

import { useState } from 'react';
import { Empty } from './tab-parts';
import { dateTimeText } from './order-format';

const GROUPS: Array<[string, string]> = [['all', 'Everything'], ['stock', 'Stock'], ['dispatch', 'Dispatch'], ['supply', 'Supply'], ['money', 'Money'], ['order', 'Order']];

/** One timeline, newest first: who, when, what and how much. */
export function HistoryTab({ detail }: { detail: any }) {
  const [group, setGroup] = useState('all');
  const entries: any[] = (detail.timeline || []).filter((entry: any) => group === 'all' || entry.group === group);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
        {GROUPS.map(([value, label]) => <button key={value} type="button" aria-pressed={group === value} onClick={() => setGroup(value)} className={`min-h-9 rounded-xl px-3 py-1.5 text-xs font-black uppercase tracking-wider ${group === value ? 'bg-[var(--ink)] text-[var(--surface)]' : 'bg-[var(--muted)] text-[var(--ink-3)]'}`}>{label}</button>)}
      </div>
      {entries.length ? <ol className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface)]">{entries.map((entry) => (
        <li key={entry.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[11rem_1fr] sm:gap-4">
          <p className="text-xs font-bold text-[var(--ink-4)]">{dateTimeText(entry.at)}{entry.who ? <span className="block text-[var(--ink-3)]">{entry.who}</span> : null}</p>
          <div className="min-w-0">
            <p className="font-black text-[var(--ink)]">{entry.title}{entry.quantityText ? <span className="ml-2 font-bold text-[var(--brand-700)]">{entry.quantityText}</span> : null}</p>
            <p className="break-words font-semibold text-[var(--ink-3)]">{entry.summary}</p>
          </div>
        </li>
      ))}</ol> : <Empty>Nothing here yet.</Empty>}
    </div>
  );
}
