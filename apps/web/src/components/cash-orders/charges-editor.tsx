'use client';

import { useId } from 'react';
import { Plus, X } from 'lucide-react';
import { CHARGE_KINDS, readCharges, type Charge, type ChargeKind } from '@marble-park/pricing-contract/charges';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { exactRupees } from '@/lib/payment-reminder';

// Freight, loading and unloading the customer pays, on a quote or an order. Typed with GST in them.
// Rows stay as text while someone types; readChargeRows() gives what is saved.

export type ChargeRow = { kind: ChargeKind; label: string; amount: string };

export function chargeRows(charges: unknown): ChargeRow[] {
  return (Array.isArray(charges) ? (charges as Charge[]) : []).map((row) => ({ kind: row.kind, label: row.label || '', amount: String(row.amount ?? '') }));
}

/** The charges to save, their total, and the first problem with what was typed. Uses the server's own rule. */
export function readChargeRows(rows: ChargeRow[]): { charges: Charge[]; total: number; issue: string } {
  try {
    return { ...readCharges(rows), issue: '' };
  } catch (error) {
    return { charges: [], total: 0, issue: (error as Error).message };
  }
}

export function ChargesEditor({ rows, onChange, disabled, className }: { rows: ChargeRow[]; onChange: (rows: ChargeRow[]) => void; disabled?: boolean; className?: string }) {
  const id = useId();
  const { issue } = readChargeRows(rows);
  const set = (index: number, patch: Partial<ChargeRow>) => onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const free = CHARGE_KINDS.filter((item) => item.kind === 'other' || !rows.some((row) => row.kind === item.kind));
  return (
    <fieldset disabled={disabled} className={cn('min-w-0 stack-2', className)}>
      <legend className="mp-field-label">Freight and other charges</legend>
      {rows.map((row, index) => {
        const name = row.kind === 'other' ? row.label || 'Other charge' : CHARGE_KINDS.find((item) => item.kind === row.kind)?.label || row.label;
        return (
          <div key={`${row.kind}-${index}`} className="flex items-center gap-2">
            {row.kind === 'other'
              ? <Input aria-label="What the charge is for" value={row.label} maxLength={60} placeholder="What it is for" onChange={(event) => set(index, { label: event.target.value })} className="h-11 min-w-0 flex-1" />
              : <label htmlFor={`${id}-${index}`} className="min-w-0 flex-1 text-sm font-medium text-[var(--ink-2)]">{name}</label>}
            <Input id={`${id}-${index}`} aria-label={`${name} amount in rupees`} type="number" inputMode="decimal" min={0} max={1000000} step="0.01" value={row.amount} placeholder="₹" onChange={(event) => set(index, { amount: event.target.value })} className="h-11 w-28 shrink-0 text-right tabular-nums" />
            <button type="button" onClick={() => onChange(rows.filter((_, i) => i !== index))} aria-label={`Remove ${name}`} className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-[var(--ink-4)] hover:bg-[var(--bg-soft)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]"><X className="h-4 w-4" aria-hidden="true" /></button>
          </div>
        );
      })}
      {!disabled && rows.length < 10 ? <div className="flex flex-wrap gap-2">
        {free.map((item) => <button key={item.kind} type="button" onClick={() => onChange([...rows, { kind: item.kind, label: '', amount: '' }])} className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-[var(--input-border)] px-3 text-sm font-medium text-[var(--ink-2)] hover:border-[var(--input-border-hover)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]"><Plus className="h-3.5 w-3.5" aria-hidden="true" />{item.label}</button>)}
      </div> : null}
      {rows.length ? <p className="text-[13px] text-[var(--ink-4)]">Type amounts with GST already in them. Discounts do not change them.</p> : null}
      {issue ? <p role="alert" className="text-[13px] font-medium text-[var(--danger-fg)]">{issue}</p> : null}
    </fieldset>
  );
}

/** The saved charges, one per line, for totals. */
export function ChargeLines({ charges, className }: { charges: unknown; className?: string }) {
  const rows = Array.isArray(charges) ? (charges as Charge[]) : [];
  return <>{rows.map((row, index) => <div key={index} className={cn('flex justify-between gap-3 text-sm', className)}><span className="min-w-0 break-words text-[var(--ink-3)]">{row.label}</span><span className="tabular-nums text-[var(--ink)]">{exactRupees(row.amount)}</span></div>)}</>;
}
