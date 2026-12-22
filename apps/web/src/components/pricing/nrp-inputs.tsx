'use client';

import { cn } from '@/lib/utils';

const blank = (value: unknown) => value === '' || value == null || Number(value) === 0;
const trim = (value: number) => String(Math.round(value * 100) / 100);

/**
 * The price of a line: rupees in the price box, always; % off MRP in its own small box beside it.
 * One box used to hold either, behind a ₹/% switch, so a rupee price could be read as a discount.
 * Typing in one box sets the price; the other shows what that comes to.
 */
export function NrpInputs({ line, row, onChange, disabled, inputClassName, percentClassName, id, invalid, describedBy }: {
  line: any;
  row: any;
  onChange: (patch: { nrpMode: 'FIXED_NRP' | 'PERCENT_OFF_MRP'; nrpInput: string }) => void;
  disabled?: boolean;
  inputClassName?: string;
  percentClassName?: string;
  id?: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  const fixed = line.nrpMode === 'FIXED_NRP';
  const typed = blank(line.nrpInput) ? '' : String(line.nrpInput);
  const mrp = Number(row?.mrpInclusive || line.mrpInclusive || 0);
  const nrp = row?.inputRejection ? 0 : Number(row?.nrpInclusive || 0);
  const rupees = fixed ? typed : typed && nrp > 0 ? trim(nrp) : '';
  const off = fixed && typed && mrp > 0 && nrp > 0 ? trim((1 - nrp / mrp) * 100) : '';
  return (
    <div className="flex items-center gap-1">
      <div className="relative min-w-0 flex-1">
        <span aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-[var(--ink-4)]">₹</span>
        <input id={id} type="number" inputMode="decimal" min={0} step="0.01" disabled={disabled} aria-label={`NRP in rupees for ${line.name}`} aria-invalid={(invalid && fixed) || undefined} aria-describedby={describedBy}
          value={rupees} placeholder={!fixed && mrp > 0 ? trim(mrp) : 'NRP'} onChange={(event) => onChange({ nrpMode: 'FIXED_NRP', nrpInput: event.target.value })}
          className={cn(inputClassName, 'pl-5', invalid && fixed && 'border-[var(--warning)] bg-[var(--warning-bg)]')} />
      </div>
      <div className={cn('relative w-[4rem] shrink-0', percentClassName)}>
        <input type="number" inputMode="decimal" min={0} max={100} step="0.01" disabled={disabled} aria-label={`% off MRP for ${line.name}`} title="% off MRP" aria-invalid={(invalid && !fixed) || undefined} aria-describedby={describedBy}
          value={fixed ? '' : typed} placeholder={off || '0'} onChange={(event) => onChange({ nrpMode: 'PERCENT_OFF_MRP', nrpInput: event.target.value })}
          className={cn(inputClassName, 'pl-1 pr-[1.15rem]', invalid && !fixed && 'border-[var(--warning)] bg-[var(--warning-bg)]')} />
        <span aria-hidden="true" className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] font-semibold leading-none text-[var(--ink-4)]">%</span>
      </div>
    </div>
  );
}
