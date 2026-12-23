"use client";

import { useId } from "react";
import { Input } from "@/components/ui/input";
import { ReasonPicker } from "@/components/reasons/reason-picker";

export type ShadeAnswer = { shade?: string; shadeNotMarked?: boolean };

/** A tile needs one of the two answers before it can be received. The server asks the same. */
export const shadeAnswered = (row: ShadeAnswer) => Boolean(String(row.shade || "").trim()) || row.shadeNotMarked === true;
export const shadePayload = (row: ShadeAnswer) => (String(row.shade || "").trim() ? { shade: String(row.shade).trim() } : { shadeNotMarked: row.shadeNotMarked === true });

/** The shade written on the box, or "No shade on the box". Choosing one clears the other. */
export function ShadeField({ value, onChange, missing = false, disabled = false }: { value: ShadeAnswer; onChange: (answer: Required<ShadeAnswer>) => void; missing?: boolean; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-[13px] font-medium text-[var(--ink-3)]">Shade<span aria-hidden="true" className="ml-0.5 text-[var(--danger-fg)]">*</span></label>
      <Input
        id={id} className="mt-1" value={value.shade || ""} maxLength={30} disabled={disabled} autoCapitalize="characters" autoComplete="off"
        aria-required="true" aria-invalid={missing || undefined} aria-describedby={missing ? `${id}-missing` : undefined}
        placeholder={value.shadeNotMarked ? "None on the box" : "As on the box"}
        onChange={(event) => onChange({ shade: event.target.value, shadeNotMarked: false })}
      />
      <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-2 text-[13px] text-[var(--ink-3)]">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--brand-600)]" checked={value.shadeNotMarked === true} disabled={disabled} onChange={(event) => onChange({ shade: "", shadeNotMarked: event.target.checked })} />
        No shade on the box
      </label>
      {missing ? <p id={`${id}-missing`} role="alert" className="text-[13px] font-medium text-[var(--danger-fg)]">Write the shade, or tick the box.</p> : null}
    </div>
  );
}

/** Asked only when some pieces came damaged. */
export function DamageReason({ damaged, onChange }: { damaged: unknown; onChange: (reason: string) => void }) {
  return Number(damaged || 0) > 0 ? <ReasonPicker className="mt-3" use="receipt_damage" label="Why were they damaged?" onChange={onChange} /> : null;
}
