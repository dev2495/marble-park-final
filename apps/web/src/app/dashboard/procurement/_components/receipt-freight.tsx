"use client";

import { useId, useState } from "react";
import { gql } from "@/lib/gql";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { exactRupees } from "@/lib/payment-reminder";
import { gqlErrorMessage } from "./gql-error";
import { Field } from "./grn-lines";

const TRANSPORTERS = gql`query TransportChoices { transportChoices }`;
const CORRECT = gql`mutation CorrectReceiptFreight($id: ID!, $freight: GoodsReceiptFreightInput!, $reason: String!) { correctReceiptFreight(id: $id, freight: $freight, reason: $reason) }`;

/** Freight on goods coming in. What we pay joins Freight to pay, and is kept beside the buying cost of the batches. */
export type FreightDraft = { terms: "supplier_pays" | "we_pay" | "in_bill"; amount: string; transporterName: string; lrNumber: string; vehicleNumber: string };
export const NO_FREIGHT: FreightDraft = { terms: "supplier_pays", amount: "", transporterName: "", lrNumber: "", vehicleNumber: "" };
const TERMS: Record<FreightDraft["terms"], string> = { supplier_pays: "Supplier pays", we_pay: "We pay", in_bill: "Already in the supplier's bill" };
const amountOf = (draft: FreightDraft) => Number(draft.amount.replace(/[,\s₹]/g, "") || 0);

export function freightIssue(draft: FreightDraft): string {
  const amount = amountOf(draft);
  return draft.terms !== "supplier_pays" && (!Number.isFinite(amount) || amount < 0) ? "Freight: enter an amount in rupees." : "";
}
/** An empty amount is left out: on a new receipt that is none, on a posted one the amount stays as it is. */
export function freightInput(draft: FreightDraft) {
  const text = (value: string) => value.trim() || undefined;
  return { terms: draft.terms, amount: draft.terms === "supplier_pays" || !draft.amount.trim() ? undefined : amountOf(draft), transporterName: text(draft.transporterName), lrNumber: text(draft.lrNumber), vehicleNumber: text(draft.vehicleNumber) };
}

export function FreightFields({ value, onChange, amountHidden }: { value: FreightDraft; onChange: (value: FreightDraft) => void; /** An amount is entered that this person may not see, so they may not change it either. */ amountHidden?: boolean }) {
  const listId = useId();
  const { data } = useQuery(TRANSPORTERS, { fetchPolicy: "cache-first", errorPolicy: "ignore" });
  const set = (patch: Partial<FreightDraft>) => onChange({ ...value, ...patch });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="Freight on these goods"><Select value={value.terms} onChange={(event) => set({ terms: event.target.value as FreightDraft["terms"], ...(event.target.value === "supplier_pays" ? { amount: "" } : {}) })}>{Object.entries(TERMS).map(([key, label]) => <option key={key} value={key} disabled={amountHidden && key !== value.terms}>{label}</option>)}</Select></Field>
      {amountHidden ? <p className="self-center text-[13px] leading-5 text-[var(--ink-3)]">An amount is entered and stays as it is. Only the owner or an admin can change it.</p> : value.terms !== "supplier_pays" ? <Field label={value.terms === "we_pay" ? "Freight we pay (₹)" : "Freight in the bill (₹)"}><Input inputMode="decimal" autoComplete="off" value={value.amount} onChange={(event) => set({ amount: event.target.value })} placeholder={value.terms === "we_pay" ? "Add later if unknown" : "If it is not in the item rates"} /></Field> : null}
      <Field label="Transporter"><Input list={listId} maxLength={80} autoComplete="off" value={value.transporterName} onChange={(event) => set({ transporterName: event.target.value })} placeholder={value.terms === "we_pay" ? "Empty if it was our vehicle" : "Optional"} /></Field>
      <datalist id={listId}>{(data?.transportChoices?.transporters || []).map((row: any) => <option key={row.id} value={row.name} />)}</datalist>
      <Field label="LR number"><Input maxLength={40} autoComplete="off" value={value.lrNumber} onChange={(event) => set({ lrNumber: event.target.value })} placeholder="Optional" /></Field>
      <Field label="Vehicle number"><Input maxLength={20} autoComplete="off" className="uppercase" value={value.vehicleNumber} onChange={(event) => set({ vehicleNumber: event.target.value })} placeholder="Optional" /></Field>
    </div>
  );
}

/** What a posted receipt says about its freight, with a way to correct it. */
export function ReceiptFreight({ grn, canCorrect, onChanged }: { grn: any; canCorrect: boolean; onChanged: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const words = [grn.freightTerms === "supplier_pays" ? "Freight: supplier pays" : `Freight: ${TERMS[grn.freightTerms as FreightDraft["terms"]]?.toLowerCase()}${grn.freightCost !== undefined ? `, ${exactRupees(grn.freightCost)}` : grn.freightEntered ? ", amount entered" : ""}`, grn.transporterName, grn.lrNumber && `LR ${grn.lrNumber}`, grn.vehicleNumber].filter(Boolean).join(", ");
  const past = (Array.isArray(grn.metadata?.corrections) ? grn.metadata.corrections : []).filter((row: any) => row.kind === "freight");
  return (
    <div className="text-[13px] leading-5 text-[var(--ink-3)]">
      <p className="flex flex-wrap items-center gap-x-2">{words}{canCorrect ? <Button type="button" variant="link" className="h-11 px-0" onClick={() => setOpen(true)}>Correct freight</Button> : null}</p>
      {past.map((row: any) => <p key={row.correctedAt}>Freight corrected {new Date(row.correctedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}{row.before?.freightCost !== undefined ? `, ${exactRupees(row.before.freightCost)} to ${exactRupees(row.after.freightCost)}` : ""}: {row.reason}</p>)}
      {open ? <CorrectFreight grn={grn} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onChanged(`Freight on ${grn.grnNumber} is corrected. Stock and buying cost are not changed.`); }} /> : null}
    </div>
  );
}

function CorrectFreight({ grn, onClose, onDone }: { grn: any; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState<FreightDraft>({ terms: grn.freightTerms, amount: Number(grn.freightCost) ? String(Number(grn.freightCost)) : "", transporterName: grn.transporterName || "", lrNumber: grn.lrNumber || "", vehicleNumber: grn.vehicleNumber || "" });
  const [reason, setReason] = useState(""); const [error, setError] = useState("");
  const [correct, state] = useMutation(CORRECT);
  const hidden = grn.freightCost === undefined && grn.freightEntered;
  const cleared = Number(grn.freightCost) > 0 && value.terms !== "supplier_pays" && !value.amount.trim();
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !state.loading) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="h-fit max-w-lg">
        <form noValidate onSubmit={async (event) => {
          event.preventDefault(); const issue = freightIssue(value) || (cleared ? "Write the freight, or 0 if there was none." : "") || (reason ? "" : "Choose why it is corrected."); setError(issue);
          if (issue || state.loading) return;
          try { await correct({ variables: { id: grn.id, freight: freightInput(value), reason } }); onDone(); } catch (caught) { setError(gqlErrorMessage(caught)); }
        }}>
          <DialogHeader><DialogTitle>Correct freight on {grn.grnNumber}</DialogTitle><DialogDescription>It is shared again over the batches of this receipt. Stock and buying cost stay as they are.</DialogDescription></DialogHeader>
          <div className="stack-4"><FreightFields value={value} onChange={setValue} amountHidden={hidden} /><ReasonPicker use="receipt_correct" label="Why is it corrected?" onChange={setReason} />{error ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-3 py-2.5 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}</div>
          <DialogFooter><Button type="button" variant="outline" className="h-11" disabled={state.loading} onClick={onClose}>Go back</Button><Button type="submit" className="h-11" loading={state.loading}>Save freight</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
