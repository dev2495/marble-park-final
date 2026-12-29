"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@apollo/client/react";
import { PackageCheck, PackageSearch, Search } from "lucide-react";
import { gql } from "@/lib/gql";
import { useQuery } from "@/hooks/use-query";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { QueryErrorBanner } from "@/components/query-state";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { CheckRow, OrderLink, Tag, dayText, errorText, plural } from "../dispatch/desk-parts";
import { Choices, PANEL, Problem, Saved } from "../transport/parts";

const BOARD = gql`query InwardBoard($search: String) { inwardBoard(search: $search) }`;
const PLACES = gql`query InwardPlaces { stockLocations(status: "active") }`;
const RECORD = gql`mutation RecordInward($input: InwardEntryInput!) { recordInward(input: $input) }`;

/** Goods coming in, by salesperson: what, how much, and whose order it is. No supplier, purchase order or rate. */
export default function InwardPage() {
  useDocumentTitle("Goods coming in");
  const [text, setText] = useState("");
  useEffect(() => { const value = new URLSearchParams(window.location.search).get("search"); if (value) setText(value); }, []);
  const search = useDebouncedValue(text.trim(), 300);
  const [view, setView] = useState<"coming" | "came">("coming");
  const [entry, setEntry] = useState<any>(null);
  const [saved, setSaved] = useState("");
  const { data, previousData, error, refetch } = useQuery(BOARD, { variables: { search: search || undefined }, fetchPolicy: "cache-and-network", pollInterval: 60_000 });
  const board = (data || previousData)?.inwardBoard;

  if (error && !board) return isAccessRefused(error) ? <NoAccessState area="goods coming in" pageTitle="Goods coming in" /> : <div className="stack-5"><PageHeader title="Goods coming in" /><QueryErrorBanner error={error} onRetry={() => refetch()} /></div>;
  return (
    <div className="stack-4 pb-10">
      <PageHeader title="Goods coming in" description="What is still to come from suppliers, and whose order it is for." />
      <Saved text={saved} />
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      <Choices label="Which goods" value={view} onChange={setView} options={[
        { key: "coming", text: "Still to come", count: board?.waiting },
        { key: "came", text: `Came in, last ${board?.cameInDays || 7} days`, count: board?.cameIn?.length },
      ]} />
      <label className="relative block">
        <span className="sr-only">Search item, order, party or salesperson</span>
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" />
        <Input type="search" className="h-11 pl-10" value={text} placeholder="Item, order, party or salesperson" onChange={(event) => setText(event.target.value)} />
      </label>
      {!board ? <div role="status" aria-label="Loading" className="stack-3"><Skeleton className="h-32 w-full rounded-xl" /><Skeleton className="h-32 w-full rounded-xl" /></div>
        : view === "coming" ? (board.groups.length ? board.groups.map((group: any) => (
          <section key={group.key} aria-label={group.salespersonName ? `Orders of ${group.salespersonName}` : "For the godown"} className={PANEL}>
            <header className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-3">
              <h2 className="text-lg font-semibold text-[var(--ink)]">{group.salespersonName || "For the godown"}</h2>
              <p className="text-[13px] text-[var(--ink-3)]">{plural(group.rows.length, "item")}</p>
            </header>
            <ul>{group.rows.map((row: any) => (
              <li key={row.id} className="grid items-center gap-x-5 gap-y-2 border-t border-[var(--line)] px-4 py-3.5 md:grid-cols-[minmax(0,1.6fr)_9rem_minmax(0,1.2fr)_auto]">
                <div className="min-w-0"><p className="font-semibold leading-6 text-[var(--ink)] [overflow-wrap:anywhere]">{row.name}</p><p className="text-[13px] leading-5 text-[var(--ink-3)]">{row.detail}</p></div>
                <p className="text-lg font-semibold leading-6 tabular-nums text-[var(--ink)]">{row.quantityText}{row.cameInText ? <span className="block text-[13px] font-normal text-[var(--ink-3)]">{row.cameInText} came already</span> : null}</p>
                <div className="min-w-0 text-sm leading-5 text-[var(--ink-2)]">
                  {row.order ? <><p className="[overflow-wrap:anywhere]">Order of: <b className="font-semibold text-[var(--ink)]">{group.salespersonName}</b></p><p className="[overflow-wrap:anywhere]"><OrderLink id={row.order.id} number={row.order.orderNumber} />, {row.order.customerName}</p></> : <p>Stock for the godown</p>}
                  <p className="mt-1">{row.late ? <Tag tone="danger">Late, was due {dayText(row.expectedDate)}</Tag> : <span className="text-[13px] text-[var(--ink-3)]">{row.expectedDate ? `Expected ${dayText(row.expectedDate)}` : "No date given"}</span>}</p>
                </div>
                {board.canRecord ? <Button className="h-11 w-full md:w-auto" onClick={() => { setSaved(""); setEntry(row); }}><PackageCheck className="mr-2 h-4 w-4" aria-hidden="true" />It came in</Button> : null}
              </li>
            ))}</ul>
          </section>
        )) : <div className={PANEL}><EmptyState icon={PackageSearch} title={search ? "Nothing matches" : "Nothing is on its way"} description={search ? "Clear the search to see everything." : "Goods show here once the office has ordered them."} /></div>)
          : board.cameIn.length ? (
            <ul className={PANEL}>{board.cameIn.map((row: any) => (
              <li key={row.id} className="grid gap-x-5 gap-y-1 border-t border-[var(--line)] px-4 py-3.5 first:border-t-0 md:grid-cols-[minmax(0,1.6fr)_9rem_minmax(0,1.2fr)_10rem]">
                <div className="min-w-0"><p className="font-semibold leading-6 text-[var(--ink)] [overflow-wrap:anywhere]">{row.name}</p><p className="text-[13px] leading-5 text-[var(--ink-3)]">{[row.detail, row.batchText].filter(Boolean).join(", ")}</p></div>
                <p className="font-semibold tabular-nums text-[var(--ink)]">{row.quantityText}{row.damagedText ? <span className="block text-[13px] text-[var(--danger-fg)]">{row.damagedText} damaged</span> : null}</p>
                <div className="min-w-0 text-sm leading-5 text-[var(--ink-2)]">{row.order ? <><p>Order of: <b className="font-semibold text-[var(--ink)]">{row.salespersonName}</b></p><p className="[overflow-wrap:anywhere]"><OrderLink id={row.order.id} number={row.order.orderNumber} />, {row.order.customerName}</p></> : "Stock for the godown"}</div>
                <p className="text-[13px] leading-5 text-[var(--ink-3)]">{dayText(row.at, true)}{row.by ? <span className="block">by {row.by}</span> : null}</p>
              </li>
            ))}</ul>
          ) : <div className={PANEL}><EmptyState icon={PackageSearch} title={search ? "Nothing matches" : "Nothing came in lately"} description="Goods recorded in the last days show here." /></div>}
      {entry ? <RecordDialog row={entry} onClose={() => setEntry(null)} onDone={(message) => { setEntry(null); setSaved(message); window.scrollTo({ top: 0, behavior: "smooth" }); void refetch(); }} /> : null}
    </div>
  );
}

const newKey = () => `inward-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
const numberOf = (value: string) => (value.trim() ? Number(value) : 0);

function RecordDialog({ row, onClose, onDone }: { row: any; onClose: () => void; onDone: (message: string) => void }) {
  const [form, setForm] = useState({ boxes: "", pieces: "", sqft: "", damaged: "", shade: "", locationId: "", challanNumber: "", note: "" });
  const [noShade, setNoShade] = useState(false);
  const [measured, setMeasured] = useState(false);
  const [damageReason, setDamageReason] = useState("");
  const [error, setError] = useState("");
  const [key] = useState(newKey);
  const { data } = useQuery(PLACES, { fetchPolicy: "cache-first", errorPolicy: "ignore" });
  const places = useMemo(() => (data?.stockLocations || []).filter((place: any) => place.code !== "IN-TRANSIT"), [data]);
  const [record, state] = useMutation(RECORD);
  const set = (name: keyof typeof form) => (event: { target: { value: string } }) => setForm((now) => ({ ...now, [name]: event.target.value }));
  const boxed = !row.isStone && row.perBox > 1;
  const damaged = numberOf(form.damaged);
  const came = row.isStone ? numberOf(form.sqft) : numberOf(form.boxes) * (boxed ? row.perBox : 1) + numberOf(form.pieces);
  const missing = [form.boxes, form.pieces, form.sqft, form.damaged].some((value) => !Number.isFinite(numberOf(value)) || numberOf(value) < 0) ? "Use numbers only."
    : came <= 0 ? "Enter how much came in."
      : damaged > came ? "More is damaged than came in."
        : damaged > 0 && !damageReason ? "Choose what is wrong with the damaged goods."
          : row.needsShade && !form.shade.trim() && !noShade ? "Write the shade on the box, or tick that none is marked." : "";
  return (
    <ConfirmDialog
      open onOpenChange={(open) => { if (!open) onClose(); }} title={row.name}
      description={`${row.quantityText} still to come${row.order ? `, for ${row.order.orderNumber}, ${row.order.customerName}` : ", for the godown"}.`}
      confirmLabel="Save goods in" cancelLabel="Go back" busy={state.loading} confirmDisabled={Boolean(missing)}
      onConfirm={async () => {
        setError("");
        try {
          const result = await record({ variables: { input: {
            lineId: row.id, ...(row.isStone ? { sqft: numberOf(form.sqft), measured } : { boxes: numberOf(form.boxes), pieces: numberOf(form.pieces) }),
            damaged: damaged || undefined, damageReason: damaged ? damageReason : undefined, shade: form.shade.trim() || undefined, shadeNotMarked: noShade || undefined,
            locationId: form.locationId || undefined, challanNumber: form.challanNumber.trim() || undefined, note: form.note.trim() || undefined, idempotencyKey: key,
          } } });
          onDone(result.data.recordInward.message);
        } catch (caught) { setError(errorText(caught)); }
      }}
    >
      <div className="stack-3">
        <div className="grid gap-3 sm:grid-cols-2">
          {row.isStone ? <Field label="Came in, sq ft" required><Input autoFocus className="h-11 tabular-nums" inputMode="decimal" value={form.sqft} onChange={set("sqft")} /></Field>
            : <Field label={boxed ? "Boxes came in" : `Came in, ${row.unit}`} hint={boxed ? `${row.perBox} pieces in a box` : undefined} required><Input autoFocus className="h-11 tabular-nums" inputMode="numeric" value={form.boxes} onChange={set("boxes")} /></Field>}
          {boxed ? <Field label="Loose pieces, if any"><Input className="h-11 tabular-nums" inputMode="numeric" value={form.pieces} onChange={set("pieces")} /></Field> : null}
          <Field label={row.isStone ? "Of these, damaged sq ft" : "Of these, damaged pieces"}><Input className="h-11 tabular-nums" inputMode={row.isStone ? "decimal" : "numeric"} placeholder="0" value={form.damaged} onChange={set("damaged")} /></Field>
        </div>
        {damaged > 0 ? <ReasonPicker use="receipt_damage" label="What is wrong with them?" onChange={setDamageReason} /> : null}
        {row.isStone ? <CheckRow checked={measured} onChange={setMeasured}>This is all of it, as measured</CheckRow> : null}
        {row.productId ? (
          <>
            <Field label="Shade or batch on the box" required={row.needsShade && !noShade}><Input className="h-11" maxLength={60} disabled={noShade} value={form.shade} onChange={set("shade")} /></Field>
            {row.needsShade ? <CheckRow checked={noShade} onChange={(on) => { setNoShade(on); if (on) setForm((now) => ({ ...now, shade: "" })); }}>No shade is marked on the box</CheckRow> : null}
          </>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {places.length > 1 ? <Field label="Put in"><Select className="h-11" value={form.locationId} onChange={set("locationId")}><option value="">The usual godown</option>{places.filter((place: any) => !place.defaultStockScope).map((place: any) => <option key={place.id} value={place.id}>{place.name}</option>)}</Select></Field> : null}
          <Field label="Challan number, if any"><Input className="h-11" maxLength={60} value={form.challanNumber} onChange={set("challanNumber")} /></Field>
        </div>
        <Field label="Note, if any"><Input className="h-11" maxLength={200} value={form.note} onChange={set("note")} /></Field>
        {missing ? <p role="status" className="text-[13px] text-[var(--ink-3)]">{missing}</p> : null}
        <Problem text={error} />
      </div>
    </ConfirmDialog>
  );
}
