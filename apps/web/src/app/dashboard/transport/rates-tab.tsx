"use client";

import { useState } from "react";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { IndianRupee, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryErrorBanner } from "@/components/query-state";
import { cn } from "@/lib/utils";
import { CheckRow, Tag, errorText } from "../dispatch/desk-parts";
import { FormFooter, PANEL, Problem, RATES, SAVE_RATE, Saved } from "./parts";

const BASES: Array<[string, string]> = [["trip", "For the whole trip"], ["kg", "Per kg"], ["box", "Per box"], ["stop", "Per stop"]];

export function RatesTab() {
  const { data, error, refetch } = useQuery(RATES, { fetchPolicy: "cache-and-network" });
  const [form, setForm] = useState<{ row: any } | null>(null);
  const [saved, setSaved] = useState("");
  const list = data?.freightRates;
  if (error && !list) return <QueryErrorBanner error={error} onRetry={() => refetch()} />;
  if (!list) return <div role="status" aria-label="Loading rates"><Skeleton className="h-48 w-full rounded-xl" /></div>;
  return (
    <div className="stack-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-[60ch] text-sm leading-relaxed text-[var(--ink-3)]">The rate that fits a load best goes in by itself: transporter, area and kind of vehicle first, then the newest. Staff can change the amount and say why.</p>
        <Button className="h-11" onClick={() => { setSaved(""); setForm({ row: null }); }}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Add rate</Button>
      </div>
      <Saved text={saved} />
      {list.rates.length ? (
        <ul className={cn(PANEL, "divide-y divide-[var(--line)]")}>
          {list.rates.map((row: any) => (
            <li key={row.id} className="grid gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center">
              <p className="text-sm font-semibold text-[var(--ink)] [overflow-wrap:anywhere]">{row.transporterName} {row.active ? null : <Tag>Off</Tag>}</p>
              <p className="text-sm text-[var(--ink-2)]">{row.area || "Any area"}<span className="block text-[13px] text-[var(--ink-3)]">{row.vehicleType || "Any vehicle"}</span></p>
              <p className="text-sm font-semibold tabular-nums text-[var(--ink)]">{row.text}</p>
              <Button variant="outline" className="h-11 justify-self-start" onClick={() => { setSaved(""); setForm({ row }); }}>Change</Button>
            </li>
          ))}
        </ul>
      ) : <div className={PANEL}><EmptyState icon={IndianRupee} title="No rate is saved yet" description="Without one, staff type the freight on each load." /></div>}
      {form ? <RateForm row={form.row} list={list} onClose={() => setForm(null)} onDone={(message) => { setForm(null); setSaved(message); void refetch(); }} /> : null}
    </div>
  );
}

function RateForm({ row, list, onClose, onDone }: { row: any; list: any; onClose: () => void; onDone: (message: string) => void }) {
  const [value, setValue] = useState(() => ({ transporterId: row?.transporterId || "", area: row?.area || "", vehicleType: row?.vehicleType || "", basis: row?.basis || "trip", amount: row ? String(row.amount) : "", minimum: row?.minimum ? String(row.minimum) : "", active: row ? row.active : true }));
  const [error, setError] = useState("");
  const [save, state] = useMutation(SAVE_RATE);
  const set = (patch: Partial<typeof value>) => setValue((now) => ({ ...now, ...patch }));
  const number = (text: string) => Number(text.replace(/[,\s₹]/g, "") || 0);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !state.loading) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="h-fit max-w-lg">
        <form noValidate onSubmit={async (event) => {
          event.preventDefault(); setError("");
          if (!(number(value.amount) > 0)) return setError("Enter the rate in rupees.");
          try { await save({ variables: { input: { id: row?.id, transporterId: value.transporterId || undefined, area: value.area.trim() || undefined, vehicleType: value.vehicleType || undefined, basis: value.basis, amount: number(value.amount), minimum: value.basis === "trip" ? 0 : number(value.minimum), active: value.active } } }); onDone("The rate is saved. New loads use it; loads already made keep theirs."); } catch (caught) { setError(errorText(caught)); }
        }}>
          <DialogHeader><DialogTitle>{row ? "Change rate" : "Add rate"}</DialogTitle><DialogDescription>Leave area or vehicle at &quot;any&quot; for a rate that covers more.</DialogDescription></DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Whose rate" className="sm:col-span-2"><Select className="h-11" value={value.transporterId} onChange={(event) => set({ transporterId: event.target.value })}><option value="">Any transporter</option><option value="own">Our vehicles</option>{list.transporters.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
            <Field label="Area" hint="The customer's city"><Input className="h-11" maxLength={80} list="freight-areas" placeholder="Any area" autoComplete="off" value={value.area} onChange={(event) => set({ area: event.target.value })} /></Field>
            <datalist id="freight-areas">{list.areas.map((name: string) => <option key={name} value={name} />)}</datalist>
            <Field label="Kind of vehicle"><Select className="h-11" value={value.vehicleType} onChange={(event) => set({ vehicleType: event.target.value })}><option value="">Any vehicle</option>{Array.from(new Set([...list.vehicleTypes, value.vehicleType].filter(Boolean))).map((name: any) => <option key={name} value={name}>{name}</option>)}</Select></Field>
            <Field label="Rate is"><Select className="h-11" value={value.basis} onChange={(event) => set({ basis: event.target.value })}>{BASES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></Field>
            <Field label="Amount (₹)" required><Input className="h-11 tabular-nums" inputMode="decimal" value={value.amount} onChange={(event) => set({ amount: event.target.value })} /></Field>
            {value.basis !== "trip" ? <Field label="At least (₹)" hint={value.basis === "box" ? "Tile boxes, and one for each other piece. Stone is not counted." : "The least one trip costs"} className="sm:col-span-2"><Input className="h-11 tabular-nums" inputMode="decimal" value={value.minimum} onChange={(event) => set({ minimum: event.target.value })} /></Field> : null}
            {row ? <div className="sm:col-span-2"><CheckRow checked={value.active} onChange={(active) => set({ active })}>In use. Untick to stop suggesting it.</CheckRow></div> : null}
          </div>
          <div className="mt-4"><Problem text={error} /></div>
          <FormFooter onClose={onClose} busy={state.loading} label="Save rate" />
        </form>
      </DialogContent>
    </Dialog>
  );
}
