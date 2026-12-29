"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { AlertTriangle, ArrowDown, ArrowUp, X } from "lucide-react";
import { weightText } from "@marble-park/pricing-contract/item-weight";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { exactRupees } from "@/lib/payment-reminder";
import { cn } from "@/lib/utils";
import {
  TERMS, batchesFor, freightDiffers, leavesPartBehind, loadOrdersInput, mixedItems, pickedOrders, quantityText, rupeeAmount, stopNumbers, transportErrors,
  type FreightTerms, type LoadMode, type Picked, type SavedRate, type Transport,
} from "./load-state";
import { CheckRow, LOAD_PREVIEW, SET_WEIGHT, TRANSPORT_CHOICES, errorText, plural, rupees } from "./desk-parts";
import { DoorMoney, moneyIssue, type DoorDraft, type MoneyRule } from "./door-money";

const MODES: Array<[LoadMode, string]> = [["own_vehicle", "Our vehicle"], ["transporter", "Transporter"], ["self_pickup", "Pickup"]];
const numberKey = (text: string) => text.toUpperCase().replace(/[^A-Z0-9]/g, "");
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What the server says about the load as it stands: weight, saved rate and reminders. */
export type LoadPreview = {
  weightKg: number | null; about: boolean; notWeighed: Array<{ productId: string; name: string }>; notCounted: string[]; boxes: number; stops: number; rate: (NonNullable<SavedRate> & { rateId: string }) | null;
  vehicle: { saved: boolean; active: boolean; vehicleNumber: string; vehicleType: string; capacityKg: number | null; papers: string[] } | null; transporterSaved: boolean; overKg: number; eway: Array<{ salesOrderId: string; customerName: string }>; noFreightCharge: string[];
};

/** How the goods go: used for a new load and to change one that has not left. */
export function TransportFields({ value, onChange, showErrors, preview, seesCost, papers }: {
  value: Transport; onChange: (value: Transport) => void; showErrors: boolean; preview?: LoadPreview | null; /** May see and enter what the vehicle costs. */ seesCost: boolean; /** Ask for LR and e-way details too. */ papers?: boolean;
}) {
  const listId = useId();
  const { data } = useQuery(TRANSPORT_CHOICES, { fetchPolicy: "cache-and-network", errorPolicy: "ignore" });
  const choices = data?.transportChoices;
  const hired = value.mode === "transporter";
  const vehicles: any[] = (choices?.vehicles || []).filter((row: any) => (row.saved ? row.own !== hired : Boolean(row.transporterName) === hired));
  const [more, setMore] = useState(Boolean(value.driverPhone || value.notes || value.lr || value.eway));
  const [costs, setCosts] = useState(Boolean(value.freight || value.loading || value.other || value.terms !== "we_pay"));
  const [extra, setExtra] = useState(false);
  const errors = showErrors ? transportErrors(value, preview?.rate) : {};
  const set = (patch: Partial<Transport>) => onChange({ ...value, ...patch });
  const choose = (vehicleNumber: string) => {
    const known = (choices?.vehicles || []).find((row: any) => numberKey(row.vehicleNumber) === numberKey(vehicleNumber));
    // A vehicle we know brings its driver and transporter with it, in place of those of the vehicle chosen before.
    set({ vehicleNumber, saveVehicle: false, ...(known ? { driverName: known.driverName || value.driverName, driverPhone: known.driverPhone || value.driverPhone, transporterName: hired ? known.transporterName || value.transporterName : value.transporterName, vehicleType: known.vehicleType || value.vehicleType } : {}) });
  };
  const pickup = value.mode === "self_pickup";
  const typed = numberKey(value.vehicleNumber).length >= 6;
  const known = (choices?.vehicles || []).some((row: any) => row.saved && numberKey(row.vehicleNumber) === numberKey(value.vehicleNumber));
  const rate = preview?.rate;
  const differs = freightDiffers(value, rate);
  const showCosts = seesCost && !pickup && (costs || hired || Boolean(rate) || Boolean(errors.freight || errors.loading || errors.other || errors.otherReason || errors.freightReason));
  return (
    <div className="stack-3.5">
      <div role="group" aria-label="How the goods go" className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--bg-soft)] p-1">
        {MODES.map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={value.mode === mode}
            onClick={() => set({ mode })}
            className={cn("min-h-11 rounded-md px-1.5 text-[13px] font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]", value.mode === mode ? "bg-[var(--surface)] text-[var(--ink)] shadow-[var(--sh-sm)]" : "text-[var(--ink-3)] hover:text-[var(--ink)]")}
          >{label}</button>
        ))}
      </div>
      {pickup ? (
        <Field label="Collected by">
          <Input className="h-11" placeholder="Name of the person, if known" value={value.collectedBy} maxLength={80} autoComplete="off" onChange={(event) => set({ collectedBy: event.target.value })} />
        </Field>
      ) : (
        <>
          <div className="stack-2">
            <Field label="Vehicle number" required error={errors.vehicleNumber}>
              <Input className="h-11 uppercase" value={value.vehicleNumber} maxLength={20} list={listId} autoComplete="off" autoCapitalize="characters" placeholder="GJ 05 XX 0101" onChange={(event) => choose(event.target.value)} />
            </Field>
            <datalist id={listId}>{vehicles.map((row) => <option key={row.vehicleNumber} value={row.vehicleNumber}>{[row.driverName, row.transporterName].filter(Boolean).join(", ")}</option>)}</datalist>
            {!value.vehicleNumber && vehicles.length ? (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Vehicles used lately">
                {vehicles.slice(0, 2).map((row) => (
                  <button key={row.vehicleNumber} type="button" onClick={() => choose(row.vehicleNumber)} className="min-h-11 rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-left text-[13px] font-medium leading-4 text-[var(--ink-2)] hover:border-[var(--input-border-hover)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]">
                    {row.vehicleNumber}{row.driverName ? <span className="block text-[var(--ink-4)]">{row.driverName}</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
            {preview?.vehicle?.papers.map((text) => <Warn key={text}>{text}.</Warn>)}
          </div>
          {hired ? (
            <Field label="Transporter" required error={errors.transporterName}>
              <Input className="h-11" value={value.transporterName} maxLength={80} list={`${listId}-transporters`} autoComplete="off" onChange={(event) => set({ transporterName: event.target.value })} />
            </Field>
          ) : null}
          <datalist id={`${listId}-transporters`}>{(choices?.transporters || []).map((row: any) => <option key={row.id} value={row.name} />)}</datalist>
          <Field label="Driver" error={errors.driverName}>
            <Input className="h-11" placeholder="Name, if known" value={value.driverName} maxLength={80} autoComplete="off" onChange={(event) => set({ driverName: event.target.value })} />
          </Field>
          {seesCost && choices && typed && !known ? (
            <div className="stack-1">
              <CheckRow checked={value.saveVehicle} onChange={(saveVehicle) => set({ saveVehicle })}>Save this vehicle for next time</CheckRow>
              {value.saveVehicle || rate || hired ? <Field label="Kind of vehicle"><Select className="h-11" value={value.vehicleType} onChange={(event) => set({ vehicleType: event.target.value })}>{(choices.vehicleTypes || []).map((name: string) => <option key={name} value={name}>{name}</option>)}</Select></Field> : null}
            </div>
          ) : null}
          {showCosts ? (
            <>
              <Field label="Who pays the freight">
                <Select className="h-11" value={value.terms} onChange={(event) => set({ terms: event.target.value as FreightTerms, ...(event.target.value === "customer_pays" ? { freight: "", loading: "", other: "", freightAuto: "" } : {}) })}>{TERMS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select>
              </Field>
              {value.terms === "charged" && preview?.noFreightCharge.length ? <Warn>{preview.noFreightCharge.join(", ")} {preview.noFreightCharge.length === 1 ? "has" : "have"} no freight charge. Add it on the order, or choose &quot;We pay&quot;.</Warn> : null}
              {value.terms === "customer_pays" ? <p className="text-[13px] leading-5 text-[var(--ink-3)]">Nothing is added to what we have to pay.</p> : (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Freight (₹)" error={errors.freight}><Input className="h-11 tabular-nums" value={value.freight} inputMode="decimal" autoComplete="off" onChange={(event) => set({ freight: event.target.value })} /></Field>
                    <Field label="Loading (₹)" error={errors.loading}><Input className="h-11 tabular-nums" value={value.loading} inputMode="decimal" autoComplete="off" onChange={(event) => set({ loading: event.target.value })} /></Field>
                  </div>
                  {rate ? (
                    <p className="text-[13px] leading-5 text-[var(--ink-3)]">Saved rate: {rate.text}{rate.suggested != null ? <>, <b className="tabular-nums text-[var(--ink)]">{exactRupees(rate.suggested)}</b> for this load.</> : rate.known ? `, ${rate.known}. Not everything on this load has a weight, so enter the amount.` : ". The weight is not known, so enter the amount."}
                      {differs ? <Button type="button" variant="link" className="h-11 px-1.5" onClick={() => set({ freight: String(rate.suggested), freightAuto: String(rate.suggested), freightReason: "" })}>Use {exactRupees(rate.suggested)}</Button> : null}
                    </p>
                  ) : null}
                  {differs ? <ReasonPicker use="freight_change" label="Why is the freight different?" error={errors.freightReason} onChange={(freightReason) => set({ freightReason })} /> : null}
                  {!extra && !value.other ? <Button type="button" variant="link" className="h-11 px-0" onClick={() => setExtra(true)}>Add waiting, toll or extra labour</Button> : <Field label="Other cost (₹)" hint="Waiting, toll or extra labour" error={errors.other}><Input className="h-11 tabular-nums" value={value.other} inputMode="decimal" autoComplete="off" onChange={(event) => set({ other: event.target.value })} /></Field>}
                  {rupeeAmount(value.other) > 0 ? <ReasonPicker use="trip_cost" label="What is the other cost for?" suggested={value.otherReason || undefined} error={errors.otherReason} onChange={(otherReason) => set({ otherReason })} /> : null}
                </>
              )}
            </>
          ) : null}
        </>
      )}
      {more || errors.driverPhone || errors.eway ? (
        <>
          <Field label={pickup ? "Phone of the person" : "Driver phone"} error={errors.driverPhone}>
            <Input className="h-11" value={value.driverPhone} maxLength={24} inputMode="tel" autoComplete="off" onChange={(event) => set({ driverPhone: event.target.value })} />
          </Field>
          {papers && !pickup ? (
            <>
              <Field label="LR number" hint="On every slip of this load"><Input className="h-11" value={value.lr} maxLength={40} autoComplete="off" onChange={(event) => set({ lr: event.target.value })} /></Field>
              <Field label="E-way bill number" hint={preview && preview.stops > 1 ? "The same for all. For a different one each, open the trip afterwards." : undefined} error={errors.eway}><Input className="h-11 tabular-nums" value={value.eway} maxLength={20} inputMode="numeric" autoComplete="off" onChange={(event) => set({ eway: event.target.value })} /></Field>
              {value.eway.trim() ? <Field label="E-way bill valid till"><Input type="date" className="h-11 dark:[color-scheme:dark]" value={value.ewayTill} onChange={(event) => set({ ewayTill: event.target.value })} /></Field> : null}
            </>
          ) : null}
          <Field label="Note on the slip"><Input className="h-11" value={value.notes} maxLength={300} onChange={(event) => set({ notes: event.target.value })} /></Field>
        </>
      ) : (
        <div className="flex flex-wrap gap-x-4">
          {seesCost && !pickup && !showCosts ? <Button type="button" variant="link" className="h-11 px-0" onClick={() => setCosts(true)}>Add freight or loading</Button> : null}
          <Button type="button" variant="link" className="h-11 px-0" onClick={() => setMore(true)}>{pickup ? "Add a phone or note" : papers ? "Add phone, LR, e-way bill or note" : "Add a phone or note"}</Button>
        </div>
      )}
    </div>
  );
}

export function Warn({ children }: { children: React.ReactNode }) {
  return <p className="flex items-start gap-2 rounded-lg bg-[var(--warning-bg)] px-3 py-2 text-[13px] font-medium leading-5 text-[var(--warning-fg)]"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span className="min-w-0 [overflow-wrap:anywhere]">{children}</span></p>;
}

/** An item with no weight written and none that can be worked out. Writing it once helps every later load. */
export function MissingWeight({ item, onSaved }: { item: { productId: string; name: string }; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [kg, setKg] = useState("");
  const [error, setError] = useState("");
  const [save, state] = useMutation(SET_WEIGHT);
  if (!open) return <p className="text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{item.name}: weight not counted. <Button type="button" variant="link" className="h-11 px-0" onClick={() => setOpen(true)}>Write its weight</Button></p>;
  const submit = async () => {
    setError("");
    if (!(Number(kg) > 0)) return setError("Enter the weight in kg.");
    try { await save({ variables: { id: item.productId, kg: Number(kg) } }); onSaved(); } catch (caught) { setError(errorText(caught)); }
  };
  return (
    <div className="flex items-end gap-2">
      <Field label={`${item.name}: kg for one`} error={error} className="min-w-0 flex-1">
        <Input className="h-11 tabular-nums" inputMode="decimal" autoComplete="off" value={kg} onChange={(event) => setKg(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void submit(); } }} />
      </Field>
      <Button type="button" variant="outline" className="h-11" loading={state.loading} onClick={() => void submit()}>Save</Button>
    </div>
  );
}

/** Why the load cannot be made yet, in the order staff would fix it. Empty when it can. */
export function loadBlocker(picked: Picked, transport: Transport): string {
  const orders = pickedOrders(picked);
  const shades = orders.find((entry) => mixedItems(entry).length && !entry.mixedShadeReason);
  if (shades) return `Choose what to do about the two shades for ${shades.order.customer?.name || shades.order.orderNumber} first.`;
  const part = orders.find((entry) => leavesPartBehind(entry) && !entry.partSendReason);
  if (part) return `${part.order.customer?.name || part.order.orderNumber} wants everything together. Tick the rest, or an owner gives a reason.`;
  if (transport.mode === "self_pickup" && new Set(orders.map((entry) => entry.order.customer?.id)).size > 1) return "Pickup is for one customer at a time.";
  if (transport.mode !== "self_pickup" && !transport.vehicleNumber.trim()) return "Enter the vehicle number to continue.";
  return "";
}

/** "This load": what is ticked, how it goes, and one button that makes every slip. */
export function LoadPanel({ picked, transport, leavesNow, busy, error, seesCost, moneyRule, money, onMoney, onTransport, onLeavesNow, onRemove, onMove, onMake, pinned }: {
  /** Beside the list: the last step stays in sight while the rest scrolls. */
  pinned?: boolean;
  picked: Picked; transport: Transport; leavesNow: boolean; busy: boolean; error: string;
  seesCost: boolean; moneyRule: MoneyRule; /** What the customer paid at a pickup, by order. */ money: Record<string, DoorDraft>; onMoney: (salesOrderId: string, draft: DoorDraft) => void;
  onTransport: (value: Transport) => void; onLeavesNow: (value: boolean) => void; onRemove: (salesOrderId: string) => void; onMove: (customerId: string, by: 1 | -1) => void; onMake: () => void;
}) {
  const [tried, setTried] = useState(false);
  const orders = pickedOrders(picked);
  const asked = useMemo(() => JSON.stringify({
    transportMode: transport.mode, vehicleNumber: transport.vehicleNumber.trim() || undefined, vehicleType: transport.vehicleType, transporterName: transport.mode === "transporter" ? transport.transporterName.trim() || undefined : undefined,
    orders: loadOrdersInput(picked).map(({ salesOrderId, lines }) => ({ salesOrderId, lines: lines.map(({ salesOrderLineId, quantity }) => ({ salesOrderLineId, quantity })) })),
  }), [picked, transport.mode, transport.vehicleNumber, transport.vehicleType, transport.transporterName]);
  const settled = useDebouncedValue(asked, 350);
  const { data, previousData, refetch } = useQuery(LOAD_PREVIEW, { variables: { input: JSON.parse(settled) }, skip: !orders.length, fetchPolicy: "network-only", errorPolicy: "ignore" });
  const preview: LoadPreview | null = orders.length ? (data || previousData)?.dispatchLoadPreview || null : null;
  // The saved rate goes in by itself, and follows the load, until someone types another amount.
  const suggested: number | null | undefined = data?.dispatchLoadPreview ? data.dispatchLoadPreview.rate?.suggested ?? null : undefined;
  useEffect(() => {
    if (suggested === undefined || transport.terms === "customer_pays" || transport.mode === "self_pickup") return;
    const text = suggested == null ? "" : String(suggested);
    if ((!transport.freight || transport.freight === transport.freightAuto) && transport.freight !== text) onTransport({ ...transport, freight: text, freightAuto: text, freightReason: "" });
    // Only when the rate itself changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggested]);
  if (!orders.length) {
    return (
      <div className="px-6 pb-10 pt-6 text-center">
        <p className="text-base font-semibold text-[var(--ink)]">Tick what is going</p>
        <p className="mt-1 text-sm leading-relaxed text-[var(--ink-3)]">Take full or part quantities, from one customer or several. Each customer gets their own slip.</p>
      </div>
    );
  }
  const due = orders.reduce((sum, entry) => sum + (entry.order.due || 0), 0);
  const blocker = loadBlocker(picked, transport);
  const errors = transportErrors(transport, seesCost ? preview?.rate : null);
  // One slip per order and godown, the same count the server will make.
  const slips = orders.reduce((sum, entry) => sum + Math.max(1, new Set(Object.values(entry.lines).flatMap((row) => godownsOf(row))).size), 0);
  const pickup = transport.mode === "self_pickup";
  const stops = stopNumbers(picked);
  const stopCount = Object.keys(stops).length;
  const customerOf = (entry: (typeof orders)[number]) => String(entry.order.customer?.id || entry.order.salesOrderId);
  const paysNow = pickup && leavesNow && moneyRule !== "no";
  const moneyProblem = paysNow ? orders.filter((entry) => !entry.order.creditOnly).map((entry) => moneyIssue(money[entry.order.salesOrderId], entry.order.due, entry.order.orderNumber)).find(Boolean) || "" : "";
  const weight = preview ? weightText(preview.weightKg, preview.about) : "";
  return (
    <form
      noValidate
      className={pinned ? "flex min-h-0 flex-1 flex-col" : "stack-4"}
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (!blocker && !moneyProblem && !Object.keys(errors).length && !busy) onMake();
      }}
    >
      <div className={cn("stack-4", pinned && "min-h-0 flex-1 overflow-y-auto px-4 pb-4")}>
        <ol className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
          {orders.map((entry, index) => (
            <li key={entry.order.salesOrderId} className="flex items-start gap-2.5 py-2.5">
              <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[var(--ink)] text-[13px] font-bold text-[var(--surface)]"><span className="sr-only">Stop </span>{stops[customerOf(entry)]}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold leading-5 text-[var(--ink)] [overflow-wrap:anywhere]">{entry.order.customer?.name || "Customer"}</p>
                {/* The arrows sit beside the goods, under the cross, so they add no height. */}
                <div className="-mr-[3.375rem] flex items-end gap-1">
                  <ul className="min-w-0 flex-1 text-[13px] leading-5 text-[var(--ink-3)]">
                    {Object.values(entry.lines).slice(0, 6).map((row) => <li key={row.line.id} className="[overflow-wrap:anywhere]">{row.line.name}, <span className="tabular-nums">{quantityText(row.line, row.quantity)}</span></li>)}
                    {Object.keys(entry.lines).length > 6 ? <li>and {plural(Object.keys(entry.lines).length - 6, "more item")}</li> : null}
                  </ul>
                  {stopCount > 1 && !pickup && orders.findIndex((other) => customerOf(other) === customerOf(entry)) === index ? (
                    <div className="-mb-1.5 flex shrink-0">
                      {([[-1, "earlier", ArrowUp], [1, "later", ArrowDown]] as const).map(([by, word, Icon]) => (
                        <button key={word} type="button" disabled={by < 0 ? stops[customerOf(entry)] === 1 : stops[customerOf(entry)] === stopCount} aria-label={`Visit ${entry.order.customer?.name || "this customer"} ${word}`} onClick={() => onMove(customerOf(entry), by)}
                          className="grid h-11 w-11 place-items-center rounded-md text-[var(--ink-3)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:opacity-35"><Icon className="h-4 w-4" aria-hidden="true" /></button>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
              <button type="button" aria-label={`Take ${entry.order.customer?.name || entry.order.orderNumber} off this load`} onClick={() => onRemove(entry.order.salesOrderId)} className="-mr-2 -mt-1.5 grid h-11 w-11 shrink-0 place-items-center rounded-md text-[var(--ink-4)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]"><X className="h-4 w-4" aria-hidden="true" /></button>
            </li>
          ))}
        </ol>
        {preview ? (
          <div className="stack-2" aria-live="polite">
            <p className="text-sm text-[var(--ink-2)]">{weight ? <>Weight <b className="tabular-nums text-[var(--ink)]">{weight}</b>{preview.vehicle?.capacityKg ? ` of ${preview.vehicle.capacityKg.toLocaleString("en-IN")} kg` : ""}</> : "Weight not known"}{stopCount > 1 && !pickup ? `, ${plural(stopCount, "stop")}` : ""}</p>
            {preview.overKg > 0 ? <Warn>{preview.overKg.toLocaleString("en-IN")} kg more than {preview.vehicle?.vehicleNumber} may carry.</Warn> : null}
          </div>
        ) : null}
        <TransportFields value={transport} onChange={onTransport} showErrors={tried} preview={preview} seesCost={seesCost} papers />
        {preview && (preview.notCounted.length || preview.eway.length) ? (
          <div className="stack-2">
            {preview.notWeighed.length && seesCost ? preview.notWeighed.slice(0, 3).map((item) => <MissingWeight key={item.productId} item={item} onSaved={() => void refetch()} />) : preview.notCounted.length ? <p className="text-[13px] leading-5 text-[var(--ink-3)]">Not counted: {preview.notCounted.join(", ")}.</p> : null}
            {preview.eway.length && !transport.eway.trim() ? <Warn>Check if an e-way bill is needed for {preview.eway.map((row) => row.customerName).join(", ")}. You can write its number now or later.</Warn> : null}
          </div>
        ) : null}
        {paysNow ? orders.filter((entry) => !entry.order.creditOnly).map((entry) => (
          <div key={entry.order.salesOrderId} className="border-t border-[var(--line)] pt-3">
            {orders.length > 1 ? <p className="mb-2 text-sm font-semibold text-[var(--ink)]">{entry.order.orderNumber}</p> : null}
            <DoorMoney draft={money[entry.order.salesOrderId]} due={entry.order.due} who={entry.order.orderNumber} rule={moneyRule} onChange={(draft) => onMoney(entry.order.salesOrderId, draft)} />
          </div>
        )) : null}
        {due > 0 ? <p className="text-[13px] leading-5 text-[var(--ink-3)]">Still to pay on {orders.length > 1 ? "these orders" : "this order"}: <b className="tabular-nums text-[var(--ink)]">{rupees(due)}</b></p> : null}
      </div>
      <div className={cn("stack-2", pinned && "border-t border-[var(--line)] px-4 pb-4 pt-2")}>
        <CheckRow checked={leavesNow} onChange={onLeavesNow}>{pickup ? "The goods are handed over now and the customer signs" : "The vehicle leaves now"}</CheckRow>
        {tried && (moneyProblem || Object.keys(errors).length) ? <p role="alert" className="text-[13px] font-medium leading-5 text-[var(--danger-fg)]">{moneyProblem || Object.values(errors)[0]}</p> : null}
        {error ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-3 py-2.5 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
        <Button type="submit" className="h-12 w-full text-[15px]" loading={busy} disabled={Boolean(blocker)}>Make {plural(slips, "slip")} and print</Button>
        {blocker ? <p role="status" className="text-center text-[13px] leading-5 text-[var(--ink-3)]">{blocker}</p> : null}
      </div>
    </form>
  );
}

function godownsOf(row: { line: any; quantity: number; shade: string | null }): string[] {
  return batchesFor(row.line, row.quantity, row.shade).map((batch) => batch.locationId);
}
