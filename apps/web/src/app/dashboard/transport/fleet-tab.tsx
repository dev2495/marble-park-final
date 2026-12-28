"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { Plus, Search, Truck, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryErrorBanner } from "@/components/query-state";
import { cn } from "@/lib/utils";
import { CheckRow, Tag, dayText, errorText, plural } from "../dispatch/desk-parts";
import { FLEET, FormFooter, PANEL, Papers, Problem, SAVE_TRANSPORTER, SAVE_VEHICLE, Saved } from "./parts";

const keyOf = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function FleetTab({ params, go }: { params: URLSearchParams; go: (patch: Record<string, string>) => void }) {
  const { data, error, refetch } = useQuery(FLEET, { fetchPolicy: "cache-and-network" });
  const [text, setText] = useState(params.get("search") || "");
  const [form, setForm] = useState<{ kind: "vehicle" | "transporter"; row: any } | null>(null);
  const [saved, setSaved] = useState("");
  const fleet = data?.transportFleet;
  if (error && !fleet) return <QueryErrorBanner error={error} onRetry={() => refetch()} />;
  if (!fleet) return <div role="status" aria-label="Loading vehicles" className="stack-3"><Skeleton className="h-40 w-full rounded-xl" /><Skeleton className="h-40 w-full rounded-xl" /></div>;
  const term = text.trim().toLowerCase(); const plate = keyOf(term);
  const has = (...values: any[]) => !term || values.some((value) => String(value || "").toLowerCase().includes(term));
  const vehicles = fleet.vehicles.filter((row: any) => has(row.displayNumber, row.driverName, row.transporterName, row.vehicleType) || (plate.length >= 3 && row.number.includes(plate)));
  const transporters = fleet.transporters.filter((row: any) => has(row.name, row.contactPerson, row.city, row.phone));
  const done = (message: string) => { setForm(null); setSaved(message); void refetch(); };
  const trips = (row: any) => (row.trips ? `${plural(row.trips, "trip")}, last ${dayText(row.lastTrip)}` : "No trips yet");
  const cell = "min-w-0 text-sm leading-5 text-[var(--ink-2)] [overflow-wrap:anywhere]";
  return (
    <div className="stack-6">
      <label className="relative block">
        <span className="sr-only">Search vehicles and transporters</span>
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" />
        <Input type="search" className="h-11 pl-10" value={text} placeholder="Vehicle number, driver or transporter" onChange={(event) => { setText(event.target.value); go({ search: event.target.value.trim() }); }} />
      </label>
      <Saved text={saved} />
      <section aria-label="Vehicles" className="stack-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold text-[var(--ink)]">Vehicles</h2><Button className="h-11" onClick={() => { setSaved(""); setForm({ kind: "vehicle", row: null }); }}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Add vehicle</Button></div>
        {vehicles.length ? (
          <ul className={cn(PANEL, "divide-y divide-[var(--line)]")}>
            {vehicles.map((row: any) => (
              <li key={row.id} className="grid gap-x-4 gap-y-1 px-4 py-3 lg:grid-cols-[11rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto] lg:items-center">
                <p className="text-sm font-semibold tracking-wide text-[var(--ink)]">{row.displayNumber} {row.active ? null : <Tag>Off</Tag>}</p>
                <p className={cell}>{row.own ? "Our vehicle" : row.transporterName}<span className="block text-[13px] text-[var(--ink-3)]">{[row.vehicleType, row.capacityKg ? `up to ${row.capacityKg.toLocaleString("en-IN")} kg` : "capacity not written"].join(", ")}</span></p>
                <p className={cell}>{row.driverName || "No usual driver"}<span className="block text-[13px] text-[var(--ink-3)]">{row.driverPhone || ""}</span></p>
                <div className="min-w-0 stack-1"><p className="text-[13px] leading-5 text-[var(--ink-3)]">{row.trips ? <Link className="hover:underline" href={`/dashboard/transport?view=all&vehicle=${row.id}`}>{trips(row)}</Link> : trips(row)}</p><Papers papers={row.active ? row.papers : []} /></div>
                <Button variant="outline" className="h-11 justify-self-start" onClick={() => { setSaved(""); setForm({ kind: "vehicle", row }); }}>Change</Button>
              </li>
            ))}
          </ul>
        ) : <div className={PANEL}><EmptyState compact icon={Truck} title={term ? "No vehicle matches" : "No vehicle is saved yet"} description={term ? "Try another number or name." : "Save a vehicle once, and its driver, transporter and limit fill in on every load."} /></div>}
      </section>
      <section aria-label="Transporters" className="stack-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold text-[var(--ink)]">Transporters</h2><Button className="h-11" onClick={() => { setSaved(""); setForm({ kind: "transporter", row: null }); }}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Add transporter</Button></div>
        {transporters.length ? (
          <ul className={cn(PANEL, "divide-y divide-[var(--line)]")}>
            {transporters.map((row: any) => (
              <li key={row.id} className="grid gap-x-4 gap-y-1 px-4 py-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-center">
                <p className="text-sm font-semibold text-[var(--ink)] [overflow-wrap:anywhere]">{row.name} {row.active ? null : <Tag>Off</Tag>}<span className="block text-[13px] font-normal text-[var(--ink-3)]">{[row.city, row.gstNo && `GSTIN ${row.gstNo}`].filter(Boolean).join(", ")}</span></p>
                <p className={cell}>{row.phone || "No phone"}<span className="block text-[13px] text-[var(--ink-3)]">{row.contactPerson || ""}</span></p>
                <p className="text-[13px] leading-5 text-[var(--ink-3)]">{row.trips ? <Link className="hover:underline" href={`/dashboard/transport?view=all&transporter=${row.id}`}>{trips(row)}</Link> : trips(row)}{row.vehicles ? `, ${plural(row.vehicles, "vehicle")}` : ""}</p>
                <Button variant="outline" className="h-11 justify-self-start" onClick={() => { setSaved(""); setForm({ kind: "transporter", row }); }}>Change</Button>
              </li>
            ))}
          </ul>
        ) : <div className={PANEL}><EmptyState compact icon={Users} title={term ? "No transporter matches" : "No transporter is saved yet"} description={term ? "Try another name." : "Add the ones you use often. What is owed is then listed for each."} /></div>}
      </section>
      {form?.kind === "vehicle" ? <VehicleForm row={form.row} fleet={fleet} onClose={() => setForm(null)} onDone={done} /> : null}
      {form?.kind === "transporter" ? <TransporterForm row={form.row} onClose={() => setForm(null)} onDone={done} /> : null}
    </div>
  );
}

function VehicleForm({ row, fleet, onClose, onDone }: { row: any; fleet: any; onClose: () => void; onDone: (message: string) => void }) {
  const [value, setValue] = useState(() => ({
    number: row?.displayNumber || "", owner: row ? (row.own ? "own" : row.transporterId || "") : "own", vehicleType: row?.vehicleType || "Tempo", capacityKg: row?.capacityKg ? String(row.capacityKg) : "", driverName: row?.driverName || "", driverPhone: row?.driverPhone || "",
    insuranceTill: row?.insuranceTill || "", fitnessTill: row?.fitnessTill || "", permitTill: row?.permitTill || "", pollutionTill: row?.pollutionTill || "", notes: row?.notes || "", active: row ? row.active : true,
  }));
  const [error, setError] = useState("");
  const [save, state] = useMutation(SAVE_VEHICLE);
  const set = (patch: Partial<typeof value>) => setValue((now) => ({ ...now, ...patch }));
  const text = (key: "driverName" | "driverPhone" | "notes") => value[key].trim() || undefined;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !state.loading) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="h-fit max-w-xl">
        <form noValidate onSubmit={async (event) => {
          event.preventDefault(); setError("");
          if (!value.number.trim()) return setError("Enter the vehicle number.");
          const { owner, number, capacityKg, vehicleType, active, insuranceTill, fitnessTill, permitTill, pollutionTill } = value;
          try {
            const saved = (await save({ variables: { input: { id: row?.id, number, own: owner === "own", transporterId: owner === "own" ? undefined : owner || undefined, vehicleType, capacityKg: capacityKg.trim() ? Number(capacityKg.replace(/,/g, "")) : null, driverName: text("driverName"), driverPhone: text("driverPhone"), insuranceTill, fitnessTill, permitTill, pollutionTill, notes: text("notes"), active } } })).data.saveVehicle;
            onDone(`${saved.displayNumber} is saved.`);
          } catch (caught) { setError(errorText(caught)); }
        }}>
          <DialogHeader><DialogTitle>{row ? `Change ${row.displayNumber}` : "Add vehicle"}</DialogTitle><DialogDescription>The inbox reminds you 15 days before a paper runs out.</DialogDescription></DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Vehicle number" required><Input className="h-11 uppercase" maxLength={20} autoComplete="off" placeholder="GJ 05 XX 0101" value={value.number} onChange={(event) => set({ number: event.target.value })} /></Field>
            <Field label="Whose vehicle"><Select className="h-11" value={value.owner} onChange={(event) => set({ owner: event.target.value })}><option value="own">Ours</option>{value.owner === "" ? <option value="">Choose</option> : null}{fleet.transporters.filter((item: any) => item.active || item.id === value.owner).map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
            <Field label="Kind of vehicle"><Select className="h-11" value={value.vehicleType} onChange={(event) => set({ vehicleType: event.target.value })}>{fleet.vehicleTypes.map((name: string) => <option key={name} value={name}>{name}</option>)}</Select></Field>
            <Field label="May carry (kg)" hint="A load above this shows a warning"><Input className="h-11 tabular-nums" inputMode="numeric" value={value.capacityKg} onChange={(event) => set({ capacityKg: event.target.value })} /></Field>
            <Field label="Usual driver"><Input className="h-11" maxLength={80} autoComplete="off" value={value.driverName} onChange={(event) => set({ driverName: event.target.value })} /></Field>
            <Field label="Driver phone"><Input className="h-11" maxLength={24} inputMode="tel" autoComplete="off" value={value.driverPhone} onChange={(event) => set({ driverPhone: event.target.value })} /></Field>
            {([["insuranceTill", "Insurance till"], ["fitnessTill", "Fitness till"], ["permitTill", "Permit till"], ["pollutionTill", "Pollution paper till"]] as const).map(([key, label]) => <Field key={key} label={label}><Input type="date" className="h-11 dark:[color-scheme:dark]" value={value[key]} onChange={(event) => set({ [key]: event.target.value })} /></Field>)}
            <Field label="Note" className="sm:col-span-2"><Input className="h-11" maxLength={300} value={value.notes} onChange={(event) => set({ notes: event.target.value })} /></Field>
            {row ? <div className="sm:col-span-2"><CheckRow checked={value.active} onChange={(active) => set({ active })}>In use. Untick to hide it from new loads; its trips stay.</CheckRow></div> : null}
          </div>
          <div className="mt-4"><Problem text={error} /></div>
          <FormFooter onClose={onClose} busy={state.loading} label="Save vehicle" />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TransporterForm({ row, onClose, onDone }: { row: any; onClose: () => void; onDone: (message: string) => void }) {
  const [value, setValue] = useState(() => ({ name: row?.name || "", phone: row?.phone || "", contactPerson: row?.contactPerson || "", city: row?.city || "", gstNo: row?.gstNo || "", notes: row?.notes || "", active: row ? row.active : true }));
  const [error, setError] = useState("");
  const [save, state] = useMutation(SAVE_TRANSPORTER);
  const fields = [["phone", "Phone", 24], ["contactPerson", "Contact person", 80], ["city", "City", 80], ["gstNo", "GSTIN", 20]] as const;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !state.loading) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="h-fit max-w-lg">
        <form noValidate onSubmit={async (event) => {
          event.preventDefault(); setError("");
          if (value.name.trim().length < 2) return setError("Enter the transporter's name.");
          try { const saved = (await save({ variables: { input: { id: row?.id, ...Object.fromEntries(Object.entries(value).map(([key, item]) => [key, typeof item === "string" ? item.trim() || (key === "name" ? "" : undefined) : item])) } } })).data.saveTransporter; onDone(`${saved.name} is saved.`); } catch (caught) { setError(errorText(caught)); }
        }}>
          <DialogHeader><DialogTitle>{row ? `Change ${row.name}` : "Add transporter"}</DialogTitle></DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" required className="sm:col-span-2"><Input className="h-11" maxLength={80} autoComplete="off" value={value.name} onChange={(event) => setValue((now) => ({ ...now, name: event.target.value }))} /></Field>
            {fields.map(([key, label, max]) => <Field key={key} label={label}><Input className={cn("h-11", key === "gstNo" && "uppercase")} maxLength={max} inputMode={key === "phone" ? "tel" : undefined} autoComplete="off" value={value[key]} onChange={(event) => setValue((now) => ({ ...now, [key]: event.target.value }))} /></Field>)}
            <Field label="Note" className="sm:col-span-2"><Input className="h-11" maxLength={300} value={value.notes} onChange={(event) => setValue((now) => ({ ...now, notes: event.target.value }))} /></Field>
            {row ? <div className="sm:col-span-2"><CheckRow checked={value.active} onChange={(active) => setValue((now) => ({ ...now, active }))}>In use. Untick to hide it from new loads; its trips and dues stay.</CheckRow></div> : null}
          </div>
          <div className="mt-4"><Problem text={error} /></div>
          <FormFooter onClose={onClose} busy={state.loading} label="Save transporter" />
        </form>
      </DialogContent>
    </Dialog>
  );
}
