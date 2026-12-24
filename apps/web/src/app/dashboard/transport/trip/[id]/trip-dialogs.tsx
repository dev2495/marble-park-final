"use client";

import { useState } from "react";
import { useMutation } from "@apollo/client/react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { exactRupees } from "@/lib/payment-reminder";
import { errorText } from "../../../dispatch/desk-parts";
import { FormFooter, Problem, SAVE_COSTS, SAVE_PAPERS, TERMS_TEXT } from "../../parts";

const amountOf = (text: string) => Number(text.replace(/[,\s₹]/g, "") || 0);
const paise = (value: unknown) => Math.round(Number(value || 0) * 100);
/** An amount nobody touched is left out, so it stays as it is. One that was cleared is zero. */
const sent = (text: string, was: number) => (paise(amountOf(text)) !== paise(was) || (text.trim() !== "" && !was) ? amountOf(text) : undefined);

/** Who pays the freight of a trip, and what it costs. Also after the vehicle left, until it is paid. */
export function CostsDialog({ trip, onClose, onDone }: { trip: any; onClose: () => void; onDone: (message: string) => void }) {
  const [value, setValue] = useState(() => ({ terms: trip.freightTerms as string, freight: trip.freightCost ? String(trip.freightCost) : "", loading: trip.loadingCost ? String(trip.loadingCost) : "", other: trip.otherCost ? String(trip.otherCost) : "" }));
  const [freightReason, setFreightReason] = useState(""); const [otherReason, setOtherReason] = useState(trip.otherCostReason || "");
  const [error, setError] = useState("");
  const [save, state] = useMutation(SAVE_COSTS);
  const set = (patch: Partial<typeof value>) => setValue((now) => ({ ...now, ...patch }));
  const rate = value.terms === "customer_pays" ? null : trip.rateNow;
  const used = trip.rateUsed;
  const changed = paise(amountOf(value.freight)) !== paise(trip.freightCost) || used?.rateId !== rate?.rateId || paise(used?.suggested) !== paise(rate?.suggested);
  const differs = rate?.suggested != null && value.freight.trim() !== "" && paise(amountOf(value.freight)) !== paise(rate.suggested) && (changed || !used?.reason);
  const cleared = value.freight.trim() === "" && trip.freightCost > 0;
  // A cancelled trip is answered with an amount or a zero, not with an empty box.
  const unanswered = trip.askCost && value.freight.trim() === "" && (trip.mode === "transporter" || value.loading.trim() === "");
  const total = value.terms === "customer_pays" ? 0 : (paise(amountOf(value.freight)) + paise(amountOf(value.loading)) + paise(amountOf(value.other))) / 100;
  const issue = [value.freight, value.loading, value.other].some((text) => !Number.isFinite(amountOf(text)) || amountOf(text) < 0) ? "Enter amounts in rupees." : value.terms !== "customer_pays" && (cleared || unanswered) ? (trip.askCost ? "Write what must still be paid as freight, or 0 if nothing." : "Write the freight, or 0 if there is none.") : total < trip.paid ? `${exactRupees(trip.paid)} is already paid, so the cost cannot be less.` : differs && !freightReason ? "Choose why the freight is different from the saved rate." : value.terms !== "customer_pays" && amountOf(value.other) > 0 && !otherReason ? "Choose what the other cost is for." : "";
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !state.loading) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="h-fit max-w-lg">
        <form noValidate onSubmit={async (event) => {
          event.preventDefault(); setError(issue);
          if (issue || state.loading) return;
          const input = value.terms === "customer_pays" ? { freightTerms: value.terms } : {
            freightTerms: value.terms, freightCost: value.freight.trim() ? amountOf(value.freight) : undefined, loadingCost: trip.askCost && value.loading.trim() ? amountOf(value.loading) : sent(value.loading, trip.loadingCost), otherCost: sent(value.other, trip.otherCost), otherCostReason: amountOf(value.other) > 0 ? otherReason : undefined, freightReason: differs ? freightReason : undefined,
          };
          try { await save({ variables: { id: trip.id, input } }); onDone("The cost of this trip is saved and shared over its slips."); } catch (caught) { setError(errorText(caught)); }
        }}>
          <DialogHeader><DialogTitle>Freight and costs</DialogTitle><DialogDescription>{trip.loadNumber}. Amounts have GST in them. Each slip takes its part, by weight when every item has one, else by the value of its goods.</DialogDescription></DialogHeader>
          <div className="stack-4">
            <Field label="Who pays the freight"><Select className="h-11" value={value.terms} onChange={(event) => set({ terms: event.target.value })}>{Object.entries(TERMS_TEXT).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></Field>
            {value.terms === "customer_pays" ? <p className="text-sm text-[var(--ink-3)]">Nothing is added to what we have to pay.</p> : (
              <>
                <div className="grid gap-4 min-[420px]:grid-cols-2">
                  <Field label="Freight (₹)" hint={trip.mode === "transporter" || trip.askCost ? "Write 0 if there is none" : undefined}><Input className="h-11 tabular-nums" inputMode="decimal" autoComplete="off" value={value.freight} onChange={(event) => set({ freight: event.target.value })} /></Field>
                  <Field label="Loading (₹)"><Input className="h-11 tabular-nums" inputMode="decimal" autoComplete="off" value={value.loading} onChange={(event) => set({ loading: event.target.value })} /></Field>
                </div>
                {rate ? <p className="text-[13px] leading-5 text-[var(--ink-3)]">Saved rate: {rate.text}{rate.suggested != null ? <>, <b className="tabular-nums text-[var(--ink)]">{exactRupees(rate.suggested)}</b> for this trip. {paise(amountOf(value.freight)) !== paise(rate.suggested) ? <Button type="button" variant="link" className="h-11 px-1" onClick={() => set({ freight: String(rate.suggested) })}>Use {exactRupees(rate.suggested)}</Button> : null}</> : rate.known ? `, ${rate.known}. Not everything on this trip has a weight, so enter the amount.` : ". The weight is not known, so enter the amount."}</p> : null}
                {differs ? <ReasonPicker use="freight_change" label="Why is the freight different?" onChange={setFreightReason} /> : null}
                <Field label="Other cost (₹)" hint="Waiting, toll or extra labour"><Input className="h-11 tabular-nums" inputMode="decimal" autoComplete="off" value={value.other} onChange={(event) => set({ other: event.target.value })} /></Field>
                {amountOf(value.other) > 0 ? <ReasonPicker use="trip_cost" label="What is the other cost for?" suggested={trip.otherCostReason || undefined} onChange={setOtherReason} /> : null}
                <p className="flex items-baseline justify-between border-t border-[var(--line)] pt-3 text-sm font-semibold text-[var(--ink)]">Total cost<b className="text-lg tabular-nums">{exactRupees(Number.isFinite(total) ? total : 0)}</b></p>
              </>
            )}
            <Problem text={error} />
          </div>
          <FormFooter onClose={onClose} busy={state.loading} label="Save costs" />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** LR and e-way bill, slip by slip, or the first one's for all. */
export function PapersDialog({ slips, onClose, onDone }: { slips: any[]; onClose: () => void; onDone: (message: string) => void }) {
  const [rows, setRows] = useState<Record<string, any>>(() => Object.fromEntries(slips.map((slip) => [slip.id, { lrNumber: slip.lrNumber, ewayBillNumber: slip.ewayBillNumber, ewayBillDate: slip.ewayBillDate, ewayValidTill: slip.ewayValidTill }])));
  const [error, setError] = useState("");
  const [save, state] = useMutation(SAVE_PAPERS);
  const set = (id: string, patch: any) => setRows((now) => ({ ...now, [id]: { ...now[id], ...patch } }));
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !state.loading) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="h-fit max-w-2xl">
        <form noValidate onSubmit={async (event) => {
          event.preventDefault(); setError("");
          try { await save({ variables: { rows: slips.map((slip) => ({ slipId: slip.id, ...Object.fromEntries(Object.entries(rows[slip.id]).filter(([key, text]) => text !== slip[key])) })) } }); onDone("LR and e-way details are saved."); } catch (caught) { setError(errorText(caught)); }
        }}>
          <DialogHeader><DialogTitle>LR and e-way bill</DialogTitle><DialogDescription>Write the numbers from the papers. An e-way bill can be extended while the goods are on the way: change its last day here.</DialogDescription></DialogHeader>
          <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
            {slips.map((slip, index) => (
              <li key={slip.id} className="stack-3 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 text-sm font-semibold text-[var(--ink)] [overflow-wrap:anywhere]">{slip.customerName}<span className="block text-[13px] font-normal text-[var(--ink-3)]">{slip.challanNumber}</span></p>
                  {index === 0 && slips.length > 1 ? <Button type="button" variant="link" className="h-11 px-0" onClick={() => setRows(Object.fromEntries(slips.map((row) => [row.id, { ...rows[slip.id] }])))}>Same for all</Button> : null}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="LR number"><Input className="h-11" maxLength={40} autoComplete="off" value={rows[slip.id].lrNumber} onChange={(event) => set(slip.id, { lrNumber: event.target.value })} /></Field>
                  <Field label="E-way bill number"><Input className="h-11 tabular-nums" maxLength={20} inputMode="numeric" autoComplete="off" value={rows[slip.id].ewayBillNumber} onChange={(event) => set(slip.id, { ewayBillNumber: event.target.value })} /></Field>
                  <Field label="E-way bill date"><Input type="date" className="h-11 dark:[color-scheme:dark]" value={rows[slip.id].ewayBillDate} onChange={(event) => set(slip.id, { ewayBillDate: event.target.value })} /></Field>
                  <Field label="Valid till"><Input type="date" className="h-11 dark:[color-scheme:dark]" value={rows[slip.id].ewayValidTill} onChange={(event) => set(slip.id, { ewayValidTill: event.target.value })} /></Field>
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-4"><Problem text={error} /></div>
          <FormFooter onClose={onClose} busy={state.loading} label="Save" />
        </form>
      </DialogContent>
    </Dialog>
  );
}
