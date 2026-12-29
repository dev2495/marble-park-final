"use client";

import { useState } from "react";
import { useMutation } from "@apollo/client/react";
import { gql } from "@/lib/gql";
import { useQuery } from "@/hooks/use-query";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryErrorBanner } from "@/components/query-state";
import { exactRupees, momentLabel } from "@/lib/payment-reminder";
import { Tag, errorText } from "@/app/dashboard/dispatch/desk-parts";

/** What is chosen while an order is confirmed: '' until Yes or No is pressed. */
export type CommissionDraft = { applicable: "" | "yes" | "no"; percent: string };
export const NEW_COMMISSION: CommissionDraft = { applicable: "", percent: "5" };

const percentIssue = (percent: string) => { const value = Number(percent); return percent.trim() && Number.isFinite(value) && value > 0 && value <= 100 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6 ? "" : "Enter a commission % above 0 and up to 100, with at most two decimals."; };

/** The first thing wrong, or "". Every order of an architect needs an answer. */
export const commissionIssue = (draft: CommissionDraft) => draft.applicable === "" ? "Choose whether architect commission applies, Yes or No." : draft.applicable === "yes" ? percentIssue(draft.percent) : "";
export const commissionInput = (draft: CommissionDraft) => (draft.applicable === "yes" ? { commissionApplicable: true, commissionPercent: Number(draft.percent) } : { commissionApplicable: false });

/** Architect commission, Yes or No, and the percentage. Nothing is chosen beforehand. */
export function CommissionChoice({ architectName, value, onChange, disabled }: { architectName: string; value: CommissionDraft; onChange: (value: CommissionDraft) => void; disabled?: boolean }) {
  return (
    <fieldset disabled={disabled} className="rounded-lg border border-[var(--line)] px-3 py-2.5">
      <legend className="px-1 text-sm font-semibold text-[var(--ink)]">Architect commission applicable?<span aria-hidden="true" className="ml-0.5 text-[var(--danger-fg)]">*</span></legend>
      <p className="mb-2 text-[13px] leading-5 text-[var(--ink-3)]">Architect: {architectName}. It counts on tiles only, before GST.</p>
      <div className="flex flex-wrap items-center gap-2">
        {(["yes", "no"] as const).map((answer) => (
          <label key={answer} className={cn("inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-4 text-sm font-semibold focus-within:ring-2 focus-within:ring-[var(--focus)]", value.applicable === answer ? "border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]" : "border-[var(--line-strong)] text-[var(--ink-2)]")}>
            <input type="radio" name="commission-applicable" checked={value.applicable === answer} onChange={() => onChange({ ...value, applicable: answer })} className="h-4 w-4 accent-[var(--brand-600)]" />{answer === "yes" ? "Yes" : "No"}
          </label>
        ))}
        {value.applicable === "yes" ? (
          <label className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ink-2)]">Commission %
            <Input className="h-11 w-20 text-right tabular-nums" inputMode="decimal" value={value.percent} onChange={(event) => onChange({ ...value, percent: event.target.value })} />
          </label>
        ) : null}
      </div>
    </fieldset>
  );
}

export const PAYOUT: Record<string, { text: string; tone: "plain" | "warning" | "info" | "success" | "danger" }> = {
  pending: { text: "Pending", tone: "warning" }, partial: { text: "Partially paid", tone: "info" }, paid: { text: "Paid", tone: "success" }, overpaid: { text: "Paid too much", tone: "danger" }, none: { text: "Nothing to pay", tone: "plain" }, not_applicable: { text: "No commission", tone: "plain" },
};

const ORDER = gql`query OrderCommission($id: ID!) { orderCommission(salesOrderId: $id) }`;
const ARCHITECTS = gql`query CommissionArchitects { architects(status: "active", take: 300) }`;
const EDIT = gql`mutation EditOrderCommission($input: CommissionEditInput!) { editOrderCommission(input: $input) }`;

/** What a log line changed, in words. */
function changeText(entry: any) {
  const { before, after } = entry; const said: string[] = [];
  const had = before && "commissionAmount" in before;
  const rate = (row: any) => (row.applicable ? `${row.percent}%` : "No commission");
  if (had && before.architectName !== after.architectName) said.push(`architect ${before.architectName} to ${after.architectName}`);
  said.push(had && rate(before) !== rate(after) ? `${rate(before)} to ${rate(after)}` : rate(after));
  if (had && before.eligibleAmount !== after.eligibleAmount) said.push(`tile basic ${exactRupees(before.eligibleAmount)} to ${exactRupees(after.eligibleAmount)}`);
  said.push(had && before.commissionAmount !== after.commissionAmount ? `commission ${exactRupees(before.commissionAmount)} to ${exactRupees(after.commissionAmount)}` : `commission ${exactRupees(after.commissionAmount)}`);
  return said.join(", ");
}

/** One order's commission, its payments and its adjustment log. Only for people with the commission right. */
export function CommissionPanel({ salesOrderId, onChanged }: { salesOrderId: string; onChanged?: () => void }) {
  const { data, error, refetch } = useQuery(ORDER, { variables: { id: salesOrderId }, fetchPolicy: "cache-and-network" });
  const [editing, setEditing] = useState(false);
  const row = data?.orderCommission;
  if (error && !row) return <QueryErrorBanner error={error} onRetry={() => refetch()} />;
  if (!row) return <Skeleton className="h-28 w-full rounded-xl" />;
  const now = row.commission;
  const facts: Array<[string, string]> = now ? [["Tile basic", exactRupees(now.eligible)], ["CP and sanitary, left out", exactRupees(now.excluded)], ["Commission", now.applicable ? `${exactRupees(now.earned)} at ${now.percent}%` : "Not applicable"], ["Paid", exactRupees(now.paid)], ["Still to pay", exactRupees(now.balance)]] : [];
  return (
    <div className="stack-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[var(--ink-2)]">{row.architectName ? <>Architect: <b className="font-semibold text-[var(--ink)]">{row.architectName}</b></> : "No architect on this order."} {now ? <Tag tone={PAYOUT[now.payout]?.tone}>{PAYOUT[now.payout]?.text}</Tag> : null}</p>
        {row.cancelled ? null : <Button variant="outline" className="h-11" onClick={() => setEditing(true)}>{now ? "Change commission" : "Add commission"}</Button>}
      </div>
      {now ? <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-3">{facts.map(([label, value]) => <div key={label}><dt className="text-[13px] text-[var(--ink-3)]">{label}</dt><dd className="font-semibold tabular-nums text-[var(--ink)]">{value}</dd></div>)}</dl> : null}
      {row.payments.length ? <div><h3 className="font-semibold text-[var(--ink)]">Payments</h3><ul className="mt-1 stack-1 text-[13px] leading-5 text-[var(--ink-2)]">{row.payments.map((line: any) => <li key={line.id} className={line.status === "cancelled" ? "line-through" : ""}>{exactRupees(line.amount)}, {[line.paymentNumber, line.mode, line.reference].filter(Boolean).join(", ")}, {momentLabel(line.paidOn).split(",")[0]}</li>)}</ul></div> : null}
      {row.log.length ? <div><h3 className="font-semibold text-[var(--ink)]">Adjustment log</h3><ol className="mt-1 stack-2 text-[13px] leading-5 text-[var(--ink-2)]">{row.log.map((entry: any) => <li key={entry.id} className="[overflow-wrap:anywhere]"><span className="first-letter:uppercase inline-block">{changeText(entry)}</span><span className="block text-[var(--ink-3)]">{entry.reason}. {entry.userName}, {momentLabel(entry.at)}</span></li>)}</ol></div> : null}
      {editing ? <EditDialog salesOrderId={salesOrderId} row={row} onClose={() => setEditing(false)} onDone={() => { setEditing(false); void refetch(); onChanged?.(); }} /> : null}
    </div>
  );
}

function EditDialog({ salesOrderId, row, onClose, onDone }: { salesOrderId: string; row: any; onClose: () => void; onDone: () => void }) {
  const now = row.commission;
  const [value, setValue] = useState<CommissionDraft>(now ? { applicable: now.applicable ? "yes" : "no", percent: String(now.applicable ? now.percent : 5) } : NEW_COMMISSION);
  const [architectId, setArchitectId] = useState<string>(row.architectId || "");
  const [reason, setReason] = useState(""); const [error, setError] = useState("");
  const { data } = useQuery(ARCHITECTS, { fetchPolicy: "cache-first" });
  const architects: any[] = data?.architects || [];
  const list = row.architectId && !architects.some((item) => item.id === row.architectId) ? [{ id: row.architectId, name: row.architectName }, ...architects] : architects;
  const [edit, state] = useMutation(EDIT);
  const missing = !architectId ? "Choose the architect." : commissionIssue(value) || (reason.trim().length < 3 ? "Write why it is changed." : "");
  return (
    <ConfirmDialog open onOpenChange={(open) => { if (!open) onClose(); }} title={`Commission on ${row.orderNumber}`} description="The change and its reason are kept in the adjustment log." confirmLabel="Save commission" cancelLabel="Go back" busy={state.loading} confirmDisabled={Boolean(missing)}
      onConfirm={async () => {
        setError("");
        try { await edit({ variables: { input: { salesOrderId, architectId, applicable: value.applicable === "yes", percent: value.applicable === "yes" ? Number(value.percent) : undefined, reason: reason.trim() } } }); onDone(); } catch (caught) { setError(errorText(caught)); }
      }}>
      <div className="stack-3">
        <Field label="Architect" required><Select className="h-11" value={architectId} onChange={(event) => setArchitectId(event.target.value)}><option value="">Choose the architect</option>{list.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
        <CommissionChoice architectName={list.find((item) => item.id === architectId)?.name || "not chosen"} value={value} onChange={setValue} />
        <Field label="Why?" required><Input className="h-11" maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
        {missing ? <p role="status" className="text-[13px] text-[var(--ink-3)]">{missing}</p> : null}
        {error ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-3 py-2.5 font-medium text-[var(--danger-fg)]">{error}</p> : null}
      </div>
    </ConfirmDialog>
  );
}
