'use client';

import { useId, useRef } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { areaText } from '@marble-park/pricing-contract/box-quantity';
import { entrySqft, newSlab, pastedSlabs, slabSqft, type StoneEntry } from '@/lib/stone';

/**
 * How much stone came or was counted: one row for each slab (length and width), or one total in sq ft.
 * Enter in the width box starts the next slab. Several rows copied from Excel can be pasted into any size box.
 */
export function StoneEntryField({ value, onChange, name, missing }: { value: StoneEntry; onChange: (next: StoneEntry) => void; name: string; missing?: boolean }) {
  const id = useId();
  const table = useRef<HTMLDivElement>(null);
  const set = (patch: Partial<StoneEntry>) => onChange({ ...value, ...patch });
  const row = (slabId: string, patch: { length?: string; width?: string }) => set({ slabs: value.slabs.map((slab) => (slab.id === slabId ? { ...slab, ...patch } : slab)) });
  const add = () => {
    const slab = newSlab();
    set({ slabs: [...value.slabs, slab] });
    window.setTimeout(() => table.current?.querySelector<HTMLInputElement>(`[data-slab="${slab.id}"]`)?.focus(), 0);
  };
  const paste = (event: React.ClipboardEvent, slabId: string) => {
    const rows = pastedSlabs(event.clipboardData.getData('text'));
    // One number goes into the box as usual.
    if (!rows.length) return;
    event.preventDefault();
    const at = value.slabs.findIndex((slab) => slab.id === slabId);
    const kept = value.slabs.filter((slab, index) => index !== at || slab.length || slab.width);
    set({ slabs: [...kept.slice(0, at), ...rows, ...kept.slice(at)] });
  };
  const unit = value.inches ? 'in' : 'ft';
  return (
    <div className="space-y-3">
      <fieldset>
        <legend className="mp-field-label">How do you want to enter {name}?</legend>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {([['slabs', 'Slab by slab'], ['total', 'Type total sq ft']] as const).map(([mode, label]) => (
            <label key={mode} className={cn('relative inline-flex min-h-11 cursor-pointer items-center rounded-lg border px-3.5 text-sm font-medium focus-within:ring-2 focus-within:ring-[var(--focus)] focus-within:ring-offset-1', value.mode === mode ? 'border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]' : 'border-[var(--input-border)] bg-[var(--surface)] text-[var(--ink-2)]')}>
              <input type="radio" name={`${id}-mode`} checked={value.mode === mode} onChange={() => set({ mode })} className="absolute inset-0 cursor-pointer opacity-0" />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {value.mode === 'total' ? (
        <label className="block max-w-56 text-[13px] font-medium text-[var(--ink-3)]">Total sq ft
          <Input className="mt-1" type="number" min="0" step="0.01" inputMode="decimal" value={value.total} onChange={(event) => set({ total: event.target.value })} placeholder="For example 210.50" data-needs-value={missing || undefined} />
        </label>
      ) : (
        <div ref={table} className="space-y-2">
          <label className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--ink-2)]"><input type="checkbox" className="h-5 w-5" checked={value.inches} onChange={(event) => set({ inches: event.target.checked })} />Sizes are in inches</label>
          <div className="grid grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,1fr)_4.5rem_2.75rem] items-center gap-2 text-[13px] font-medium text-[var(--ink-4)]" aria-hidden="true"><span /><span>Length ({unit})</span><span>Width ({unit})</span><span className="text-right">Sq ft</span><span /></div>
          <ol className="max-h-80 space-y-2 overflow-y-auto">
            {value.slabs.map((slab, index) => (
              <li key={slab.id} className="grid grid-cols-[1.75rem_minmax(0,1fr)_minmax(0,1fr)_4.5rem_2.75rem] items-center gap-2">
                <span className="text-[13px] tabular-nums text-[var(--ink-4)]">{index + 1}</span>
                <Input data-slab={slab.id} aria-label={`Slab ${index + 1} length in ${value.inches ? 'inches' : 'feet'}`} type="number" min="0" step="any" inputMode="decimal" value={slab.length} onPaste={(event) => paste(event, slab.id)} onChange={(event) => row(slab.id, { length: event.target.value })} data-needs-value={missing || undefined} />
                <Input aria-label={`Slab ${index + 1} width in ${value.inches ? 'inches' : 'feet'}`} type="number" min="0" step="any" inputMode="decimal" value={slab.width} onPaste={(event) => paste(event, slab.id)} onChange={(event) => row(slab.id, { width: event.target.value })} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} data-needs-value={missing || undefined} />
                <span className="text-right text-sm font-medium tabular-nums text-[var(--ink)]">{areaText(slabSqft(slab, value.inches))}</span>
                <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label={`Remove slab ${index + 1}`} disabled={value.slabs.length === 1 && !slab.length && !slab.width} onClick={() => set({ slabs: value.slabs.length === 1 ? [newSlab()] : value.slabs.filter((item) => item.id !== slab.id) })}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={add}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add slab</Button>
            <p className="text-sm text-[var(--ink-3)]" aria-live="polite">{value.slabs.filter((slab) => slabSqft(slab, value.inches) > 0).length} slabs, <b className="tabular-nums text-[var(--ink)]">{areaText(entrySqft(value))} sq ft</b></p>
          </div>
          <p className="text-[13px] leading-5 text-[var(--ink-4)]">Press Enter after the width for the next slab. You can paste two columns from Excel.</p>
        </div>
      )}
    </div>
  );
}
