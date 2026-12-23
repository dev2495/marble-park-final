'use client';

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { areaText } from '@marble-park/pricing-contract/box-quantity';
import { MAX_CUTS, cutLines, cutSqft, cutsSqft, readCuts } from '@marble-park/pricing-contract/stone-cuts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export type CutRow = { length: string | number; width: string | number; unit: 'ft' | 'in'; pieces: string | number; note?: string };
const blank = (unit: 'ft' | 'in'): CutRow => ({ length: '', width: '', unit, pieces: 1, note: '' });

/** The first thing wrong with the sizes, in words, or nothing. */
export function cutsProblem(cuts: unknown): string {
  try { readCuts(cuts); return ''; } catch (error) { return (error as Error).message; }
}
/** The sizes as they print, for a list or a table. Rows still being typed are left out. */
export function cutTexts(cuts: unknown): string[] {
  try { return cutLines(readCuts(cuts)); } catch { return []; }
}

/**
 * The pieces to cut for one stone item. The sq ft of the item follows the sizes while they are typed;
 * it can still be changed after, for example to charge for a wider slab, and the difference is shown.
 */
export function CutSizes({ cuts, sqft, name, disabled, onChange }: { cuts: CutRow[] | undefined; sqft: number; name: string; disabled?: boolean; onChange: (patch: { cuts: CutRow[]; qty?: number }) => void }) {
  const saved = Array.isArray(cuts) ? cuts : [];
  const [unit, setUnit] = useState<'ft' | 'in'>(saved[0]?.unit === 'in' ? 'in' : 'ft');
  const rows = saved.length ? saved : [blank(unit)];
  const total = cutsSqft(rows);
  const save = (next: CutRow[]) => { const area = cutsSqft(next); onChange({ cuts: next, ...(area > 0 ? { qty: area } : {}) }); };
  const patch = (index: number, change: Partial<CutRow>) => save(rows.map((row, at) => (at === index ? { ...row, ...change } : row)));
  const problem = saved.length ? cutsProblem(rows) : '';
  const example = unit === 'in' ? ['126', '25'] : [`10'6"`, `2'1"`];
  return (
    <fieldset disabled={disabled} className="w-full max-w-3xl normal-case tracking-normal">
      <legend className="text-[13px] font-semibold text-[var(--ink)]">Sizes to cut</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-[var(--ink-4)]">The sq ft is worked out. Sizes print on the quote, the order and the slip.</p>
        <label className="inline-flex min-h-11 items-center gap-2 text-[13px] text-[var(--ink-2)]"><input type="checkbox" className="h-5 w-5" checked={unit === 'in'} onChange={(event) => { const next = event.target.checked ? 'in' : 'ft'; setUnit(next); save(rows.map((row) => ({ ...row, unit: next }))); }} />Sizes are in inches</label>
      </div>
      <ol className="space-y-2">
        {rows.map((row, index) => (
          <li key={index} className="grid grid-cols-[1fr_1fr_4.5rem_2.75rem] items-end gap-2 sm:grid-cols-[1fr_1fr_4.5rem_minmax(0,1.4fr)_4.5rem_2.75rem]">
            {([['length', `Length (${unit})`, example[0]], ['width', `Width (${unit})`, example[1]]] as const).map(([key, label, hint]) => (
              <label key={key} className="text-[12px] font-medium text-[var(--ink-3)]">{label}<Input className="mt-1 h-11 text-right tabular-nums" aria-label={`Size ${index + 1} ${key} for ${name}`} value={row[key] ?? ''} placeholder={hint} onChange={(event) => patch(index, { [key]: event.target.value })} /></label>
            ))}
            <label className="text-[12px] font-medium text-[var(--ink-3)]">Pieces<Input className="mt-1 h-11 text-right tabular-nums" aria-label={`Size ${index + 1} pieces for ${name}`} inputMode="numeric" value={row.pieces ?? ''} onChange={(event) => patch(index, { pieces: event.target.value })} /></label>
            <label className="order-last col-span-3 text-[12px] font-medium text-[var(--ink-3)] sm:order-none sm:col-span-1">For<Input className="mt-1 h-11" aria-label={`Size ${index + 1} is for`} maxLength={40} value={row.note ?? ''} placeholder="Platform, skirting" onChange={(event) => patch(index, { note: event.target.value })} /></label>
            <p className="order-last flex h-11 items-center justify-end text-sm font-semibold tabular-nums text-[var(--ink)] sm:order-none">{areaText(cutSqft(row))}</p>
            <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label={`Remove size ${index + 1}`} onClick={() => save(rows.filter((_, at) => at !== index))}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
          </li>
        ))}
      </ol>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" className="min-h-11" disabled={rows.length >= MAX_CUTS} onClick={() => save([...rows, blank(unit)])}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add size</Button>
        <p className="text-sm text-[var(--ink-3)]" aria-live="polite">Total <b className="tabular-nums text-[var(--ink)]">{areaText(total)} sq ft</b></p>
      </div>
      {problem ? <p role="alert" className="text-[13px] font-semibold text-[var(--warning)]">{problem}</p>
        : total > 0 && Math.abs(total - Number(sqft || 0)) > 0.004 ? (
          <p role="status" className="text-[13px] text-[var(--ink-3)]">The item has {areaText(Number(sqft || 0))} sq ft, the sizes add up to {areaText(total)}. <button type="button" className="min-h-11 font-semibold text-[var(--brand-700)] underline" onClick={() => onChange({ cuts: rows, qty: total })}>Use {areaText(total)}</button></p>
        ) : null}
    </fieldset>
  );
}
