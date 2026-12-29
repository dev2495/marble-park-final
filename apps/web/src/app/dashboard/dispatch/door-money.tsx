"use client";

import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { paymentWaits, usePaymentRules, type PaymentRules } from "@/components/cash-orders/payment-fields";
import { PAYMENT_MODES, exactRupees } from "@/lib/payment-reminder";
import { CheckRow } from "./desk-parts";

/** Money the driver brings back with a signed slip, typed when the slip is closed. */
export type DoorDraft = { amount: string; mode: string; reference: string; keep: boolean };
export const NO_MONEY: DoorDraft = { amount: "", mode: "cash", reference: "", keep: false };

/** "yes": counts by the rule for payments. "waits": dispatch staff may hand it in, and the office confirms it. "no": may not enter money. */
export type MoneyRule = "yes" | "waits" | "no";

const value = (draft?: DoorDraft) => Number(String(draft?.amount || "").replace(/[,\s₹]/g, "") || 0);
const over = (draft: DoorDraft, due: number) => Math.round((value(draft) - Math.max(0, due)) * 100) / 100;

/** The first thing wrong with what was typed, or "". */
export function moneyIssue(draft: DoorDraft | undefined, due: number, name: string): string {
  if (!draft || !draft.amount.trim()) return "";
  const amount = value(draft);
  if (!Number.isFinite(amount) || amount < 0) return `${name}: enter the money collected as an amount.`;
  if (!amount) return "";
  const mode = PAYMENT_MODES.find((row) => row.value === draft.mode);
  if (mode?.needsReference && !draft.reference.trim()) return `${name}: enter the ${mode.referenceLabel || "reference"}.`;
  if (over(draft, due) > 0 && !draft.keep) return `${name}: check the amount, or tick what happens to the extra money.`;
  return "";
}

export function moneyInput(forId: string, draft: DoorDraft | undefined) {
  if (!draft || !(value(draft) > 0)) return undefined;
  return { forId, amount: value(draft), paymentMode: draft.mode, reference: draft.reference.trim() || undefined, keepOnAccount: draft.keep || undefined };
}

/** What happened to the money, for the message after saving. */
export function moneySaid(drafts: DoorDraft[], rule: MoneyRule, rules: PaymentRules | null): string {
  const typed = drafts.filter((draft) => value(draft) > 0);
  if (!typed.length) return "";
  const waits = typed.filter((draft) => rule === "waits" || paymentWaits(rules, draft.mode));
  const sum = (rows: DoorDraft[]) => rows.reduce((total, draft) => total + value(draft), 0);
  const counted = sum(typed) - sum(waits);
  return [counted > 0 ? `${exactRupees(counted)} is recorded as paid.` : "", waits.length ? `${exactRupees(sum(waits))} waits for the office to confirm.` : ""].filter(Boolean).join(" ");
}

type DoorMoneyProps = { draft?: DoorDraft; /** Still to pay on the order. */ due: number; /** Already handed in, and waiting for the office. */ waits?: number; who: string; rule: MoneyRule; onChange: (draft: DoorDraft) => void };

/** Nothing at all for those who may not enter money: they do not even ask for the payment rules. */
export function DoorMoney(props: DoorMoneyProps) {
  return props.rule === "no" ? null : <DoorMoneyFields {...props} />;
}

function DoorMoneyFields({ draft = NO_MONEY, due, waits = 0, who, rule, onChange }: DoorMoneyProps) {
  const rules = usePaymentRules();
  const mode = PAYMENT_MODES.find((row) => row.value === draft.mode);
  const amount = value(draft);
  const extra = over(draft, due);
  const set = (patch: Partial<DoorDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="stack-3">
      <div className="grid gap-3 min-[420px]:grid-cols-2">
        <Field label="Money collected (₹)" hint={`${due > 0 ? `${exactRupees(due)} is still to pay` : "Nothing is to pay on this order"}${waits > 0 ? `. ${exactRupees(waits)} waits for the office` : ""}`}>
          <Input className="h-11 tabular-nums" inputMode="decimal" autoComplete="off" placeholder="Leave empty if none" aria-label={`Money collected from ${who}, in rupees`} value={draft.amount} onChange={(event) => set({ amount: event.target.value })} />
        </Field>
        {amount > 0 ? (
          <Field label="How they paid">
            <Select className="h-11" value={draft.mode} onChange={(event) => set({ mode: event.target.value })}>{PAYMENT_MODES.map((row) => <option key={row.value} value={row.value}>{row.label}</option>)}</Select>
          </Field>
        ) : null}
        {amount > 0 && draft.mode !== "cash" ? (
          <Field label={mode?.referenceLabel || "Reference"} required={Boolean(mode?.needsReference)} className="min-[420px]:col-span-2"><Input className="h-11" maxLength={120} autoComplete="off" value={draft.reference} onChange={(event) => set({ reference: event.target.value })} /></Field>
        ) : null}
      </div>
      {amount > 0 && extra > 0 ? <CheckRow checked={draft.keep} onChange={(keep) => set({ keep })}>{exactRupees(extra)} more than the order needs goes to the customer&apos;s account</CheckRow> : null}
      {amount > 0 ? <p className="text-[13px] leading-5 text-[var(--ink-3)]">{rule === "waits" || paymentWaits(rules, draft.mode) ? "It counts once the office confirms it has the money." : "It counts as paid when you save."}</p> : null}
    </div>
  );
}
