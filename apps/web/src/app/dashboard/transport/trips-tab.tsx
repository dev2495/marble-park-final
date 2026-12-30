"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { CheckCircle2, Search, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Pager } from "@/components/ui/pager";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { QueryErrorBanner } from "@/components/query-state";
import { useIsDispatch } from "@/hooks/use-view-role";
import { useBusyAction } from "@/hooks/use-busy-action";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { exactRupees } from "@/lib/payment-reminder";
import { Tag, dayText, errorText, plural, tripHref, tripSheetUrl } from "../dispatch/desk-parts";
import { Choices, FLAG_TONE, MARK_BACK, PANEL, Problem, STATE, Saved, TRIPS } from "./parts";

type Props = { params: URLSearchParams; go: (patch: Record<string, string>) => void };
const VIEWS = [["action", "Needs action"], ["loading", "Loading"], ["road", "On the road"], ["back", "Back"], ["all", "All trips"]] as const;
const FLAGS: Array<[string, string, "danger" | "warning" | undefined]> = [
  ["eway_expired", "E-way bill ran out", "danger"], ["failed", "Goods to come back", "danger"], ["late", "Late", "danger"], ["unsigned", "Slip not signed", "warning"], ["eway", "E-way bill to check", "warning"],
  ["no_freight", "Freight not entered", "warning"], ["to_close", "Mark as back", "warning"], ["road", "On the road", undefined],
];
const REFRESH_MS = 60_000;

export function TripsTab({ params, go }: Props) {
  const value = (key: string) => params.get(key) || "";
  const view = value("view") || "action";
  const dispatch = useIsDispatch();
  const [text, setText] = useState(value("search"));
  const typed = useDebouncedValue(text.trim(), 300);
  useEffect(() => { if (typed !== value("search")) go({ search: typed, page: "" }); }, [typed]); // eslint-disable-line react-hooks/exhaustive-deps
  const variables = {
    view, flag: view === "action" ? value("flag") || undefined : undefined, search: value("search") || undefined, transporterId: value("transporter") || undefined, vehicleId: value("vehicle") || undefined,
    from: value("from") || undefined, to: value("to") || undefined, page: Number(value("page")) || 1, pageSize: 20,
  };
  const { data, previousData, loading, error, refetch } = useQuery(TRIPS, { variables, fetchPolicy: "cache-and-network", pollInterval: REFRESH_MS });
  const [markBack] = useMutation(MARK_BACK);
  const busy = useBusyAction();
  const [saved, setSaved] = useState(""); const [problem, setProblem] = useState("");
  const list = (data || previousData)?.transportTrips;
  if (error && !list) return isAccessRefused(error) ? <NoAccessState area="trips" /> : <QueryErrorBanner error={error} onRetry={() => refetch()} />;
  const filtered = Boolean(value("search") || value("transporter") || value("vehicle") || value("from") || value("to"));
  const clear = () => { setText(""); go({ search: "", transporter: "", vehicle: "", from: "", to: "", flag: "", page: "" }); };
  const back = (trip: any) => busy.run(trip.id, async () => {
    setSaved(""); setProblem("");
    try { await markBack({ variables: { id: trip.id } }); setSaved(`${trip.vehicleNumber || trip.loadNumber} is back. The trip is closed.`); await refetch(); } catch (caught) { setProblem(errorText(caught)); }
  });
  const pick = (name: string, label: string, every: string, options: any[]) => (
    <Select aria-label={label} className="h-11 w-auto min-w-0 flex-[1_1_9rem] sm:max-w-[13rem] sm:flex-none" value={value(name)} onChange={(event) => go({ [name]: event.target.value, page: "" })}>
      <option value="">{every}</option>{options.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
    </Select>
  );
  const flags = FLAGS.filter(([key]) => !(dispatch && key === "no_freight")).filter(([key]) => list?.flagCounts?.[key] || value("flag") === key);
  return (
    <div className="stack-4">
      <Choices label="Which trips" value={view} options={VIEWS.map(([key, name]) => ({ key: key as string, text: name, count: list?.counts?.[key] }))} onChange={(key) => go({ view: key === "action" ? "" : key, flag: "", page: "" })} />
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative block min-w-0 flex-[1_1_14rem]">
          <span className="sr-only">Search trip, vehicle, driver, customer, LR or e-way bill</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" />
          <Input type="search" className="h-11 pl-10" value={text} placeholder="Trip, vehicle, customer, LR or e-way bill" onChange={(event) => setText(event.target.value)} />
        </label>
        {pick("transporter", "Transporter", "All transporters", list?.choices?.transporters || [])}
        {pick("vehicle", "Vehicle", "All vehicles", list?.choices?.vehicles || [])}
        {view === "all" || view === "back" ? (
          <>
            <Input type="date" aria-label="Made from" className="h-11 dark:[color-scheme:dark] min-w-0 flex-[1_1_9rem] sm:flex-none sm:w-[10.5rem]" value={value("from")} onChange={(event) => go({ from: event.target.value, page: "" })} />
            <Input type="date" aria-label="Made up to" className="h-11 dark:[color-scheme:dark] min-w-0 flex-[1_1_9rem] sm:flex-none sm:w-[10.5rem]" value={value("to")} onChange={(event) => go({ to: event.target.value, page: "" })} />
          </>
        ) : null}
        {filtered ? <Button variant="link" className="h-11 px-2" onClick={clear}>Clear</Button> : null}
      </div>
      {view === "action" && flags.length > 1 ? <Choices label="What needs doing" value={value("flag")} options={[{ key: "", text: "Everything" }, ...flags.map(([key, name, tone]) => ({ key, text: name, count: list?.flagCounts?.[key] || 0, tone }))]} onChange={(key) => go({ flag: key, page: "" })} /> : null}
      <Saved text={saved} /><Problem text={problem} />
      {error && list ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {!list || (loading && list.view !== view) ? <div role="status" aria-label="Loading trips" className="stack-3"><Skeleton className="h-32 w-full rounded-xl" /><Skeleton className="h-32 w-full rounded-xl" /></div>
        : !list.rows.length ? (
          <div className={PANEL}><EmptyState icon={view === "action" ? CheckCircle2 : Truck}
            title={filtered || value("flag") ? "No trip matches" : view === "action" ? "Nothing needs action" : view === "loading" ? "Nothing is loading" : view === "road" ? "No vehicle is out" : "No trips yet"}
            description={filtered ? "Clear the search or a filter to see more." : view === "action" ? "Every vehicle is back, and every slip is in order." : "Trips start on the dispatch desk, when a load is made."}
            action={filtered || value("flag") ? <Button variant="outline" className="h-11" onClick={clear}>Clear search and filters</Button> : <Button asChild variant="outline" className="h-11"><Link href="/dashboard/dispatch">Open the dispatch desk</Link></Button>} /></div>
        ) : (
          <>
            <ul className="stack-3">{list.rows.map((trip: any) => <TripCard key={trip.id} trip={trip} busy={busy.isBusy(trip.id)} onBack={() => void back(trip)} />)}</ul>
            {list.total > list.pageSize ? <Pager page={list.page} pageSize={list.pageSize} total={list.total} itemLabel="trips" onPageChange={(page) => { go({ page: page > 1 ? String(page) : "" }); window.scrollTo({ top: 0, behavior: "smooth" }); }} /> : null}
          </>
        )}
    </div>
  );
}

function TripCard({ trip, busy, onBack }: { trip: any; busy: boolean; onBack: () => void }) {
  // "On the road" and "all slips closed" are said beside the vehicle already.
  const dispatch = useIsDispatch();
  const flags = trip.flags.filter((flag: any) => !(dispatch && flag.key === "no_freight") && flag.key !== "road" && flag.key !== "to_close");
  const when = trip.returnedAt ? `back ${dayText(trip.returnedAt, true)}` : trip.leftAt ? `left ${dayText(trip.leftAt, true)}` : `made ${dayText(trip.madeAt, true)}`;
  return (
    <li className={PANEL}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 p-4">
        <div className="min-w-0 flex-[1_1_18rem] stack-1.5">
          <h2 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-base font-semibold leading-6 text-[var(--ink)]"><Link href={tripHref(trip.id)} className="rounded-sm tracking-wide hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]">{trip.vehicleNumber || trip.loadNumber}</Link><Tag tone={STATE[trip.state].tone}>{STATE[trip.state].text}</Tag></h2>
          <p className="text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{[trip.loadNumber, trip.driverName, trip.mode === "transporter" ? trip.transporterName : "Our vehicle", when, trip.state === "road" && trip.delivered ? `${trip.delivered} of ${trip.slipCount} slips delivered` : ""].filter(Boolean).join(", ")}</p>
          <p className="text-sm leading-5 text-[var(--ink-2)] [overflow-wrap:anywhere]">{plural(trip.stops, "stop")}: {trip.customers.slice(0, 4).join(", ")}{trip.customers.length > 4 ? ` and ${trip.customers.length - 4} more` : ""}</p>
          {flags.length || trip.overKg > 0 ? <p className="flex flex-wrap gap-1.5">{flags.map((flag: any) => <Tag key={flag.key + flag.text} tone={FLAG_TONE[flag.key]}>{flag.text}</Tag>)}{trip.overKg > 0 ? <Tag tone="warning">{trip.overKg.toLocaleString("en-IN")} kg over the limit</Tag> : null}</p> : null}
        </div>
        <dl className="grid shrink-0 grid-cols-2 gap-x-6 text-sm sm:text-right">
          <div><dt className="text-[13px] text-[var(--ink-3)]">Weight</dt><dd className="font-semibold tabular-nums text-[var(--ink)]">{trip.weightText || "Not known"}</dd></div>
          {dispatch ? null : <div><dt className="text-[13px] text-[var(--ink-3)]">Cost</dt><dd className="font-semibold tabular-nums text-[var(--ink)]">{trip.freightTerms === "customer_pays" ? "Customer pays" : trip.cost ? exactRupees(trip.cost) : "None"}</dd></div>}
        </dl>
      </div>
      <div className="flex flex-wrap gap-2 border-t border-[var(--line)] px-4 py-2.5">
        {trip.state === "to_close" ? <Button className="h-11" loading={busy} onClick={onBack}>Vehicle came back</Button> : null}
        <Button asChild variant="outline" className="h-11"><Link href={tripHref(trip.id)}>Open trip</Link></Button>
        {trip.slipCount ? <Button asChild variant="link" className="h-11 px-2"><a href={tripSheetUrl(trip.id)} target="_blank" rel="noreferrer">Trip sheet</a></Button> : null}
        {trip.state === "road" ? <Button asChild variant="link" className="h-11 px-2"><Link href={`/dashboard/dispatch?stage=road&search=${encodeURIComponent(trip.loadNumber)}`}>Close its slips on the desk</Link></Button> : null}
      </div>
    </li>
  );
}
