"use client";

import Link from "next/link";
import { useState } from "react";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { ArrowDown, ArrowLeft, ArrowUp, MessageCircle, Printer, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { QueryErrorBanner } from "@/components/query-state";
import { useIsDispatch } from "@/hooks/use-view-role";
import { useBusyAction } from "@/hooks/use-busy-action";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { exactRupees, momentLabel } from "@/lib/payment-reminder";
import { driverWhatsapp, tripMessage } from "@/lib/trip-share";
import { cn } from "@/lib/utils";
import { OrderLink, Tag, dayText, errorText, plural, slipsUrl, tripSheetUrl } from "../../../dispatch/desk-parts";
import { MissingWeight, Warn } from "../../../dispatch/load-panel";
import { FLAG_TONE, MARK_BACK, ME, PANEL, Problem, SET_STOPS, STATE, Saved, TERMS_TEXT, TRIP, dateText } from "../../parts";
import { CostsDialog, PapersDialog } from "./trip-dialogs";

const SLIP: Record<string, { text: string; tone: "plain" | "info" | "success" | "danger" }> = { pending: { text: "Loading", tone: "plain" }, dispatched: { text: "On the road", tone: "info" }, delivered: { text: "Delivered", tone: "success" }, failed_delivery: { text: "Delivery failed", tone: "danger" }, cancelled: { text: "Cancelled", tone: "plain" } };

/** One trip: its stops, papers, costs and history, and the one thing to do next. */
export default function TripView({ id }: { id: string }) {
  const { data, error, refetch } = useQuery(TRIP, { variables: { id }, fetchPolicy: "cache-and-network" });
  const { data: me } = useQuery(ME, { fetchPolicy: "cache-first", errorPolicy: "ignore" });
  const trip = data?.transportTrip;
  /** Freight and money to collect are not for dispatch staff. */
  const seesMoney = !useIsDispatch();
  useDocumentTitle(trip ? `${trip.vehicleNumber || ""} ${trip.loadNumber}`.trim() : "Trip");
  const [dialog, setDialog] = useState<"costs" | "papers" | null>(null);
  const [saved, setSaved] = useState(""); const [problem, setProblem] = useState("");
  const [history, setHistory] = useState(false);
  const busy = useBusyAction();
  const [markBack] = useMutation(MARK_BACK); const [setStops] = useMutation(SET_STOPS);
  const back = <Link href="/dashboard/transport" className="inline-flex min-h-11 items-center gap-2 rounded-sm text-sm font-medium text-[var(--ink-3)] hover:text-[var(--ink)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]"><ArrowLeft className="h-4 w-4" aria-hidden="true" />All trips</Link>;
  if (error && !trip) {
    if (isAccessRefused(error)) return <NoAccessState area="trips" pageTitle="Trip" />;
    return <div className="stack-4">{back}{/not found/i.test(errorText(error)) ? <div className={PANEL}><EmptyState icon={Truck} title="This trip was not found" description="It may have another number. Search for the vehicle or the load." action={<Button asChild variant="outline" className="h-11"><Link href="/dashboard/transport?view=all">See all trips</Link></Button>} /></div> : <QueryErrorBanner error={error} onRetry={() => refetch()} />}</div>;
  }
  if (!trip) return <div role="status" aria-label="Loading trip" className="stack-4">{back}<Skeleton className="h-16 w-full rounded-xl" /><Skeleton className="h-64 w-full rounded-xl" /></div>;

  const canClose = (me?.me?.effectivePermissions || []).includes("dispatch.manage");
  const act = (key: string, work: () => Promise<string>) => busy.run(key, async () => {
    setSaved(""); setProblem("");
    try { setSaved(await work()); await refetch(); } catch (caught) { setProblem(errorText(caught)); await refetch(); }
  });
  const live = trip.stopsList.filter((stop: any) => stop.slips.some((slip: any) => slip.status !== "cancelled"));
  const move = (customerId: string, by: 1 | -1) => act(`stop-${customerId}`, async () => {
    const order = live.map((stop: any) => stop.customerId); const at = order.indexOf(customerId);
    [order[at], order[at + by]] = [order[at + by], order[at]];
    await setStops({ variables: { id: trip.id, customerIds: order } });
    return "The stops are in the new order. Print the trip sheet again.";
  });
  const slips = trip.stopsList.flatMap((stop: any) => stop.slips.filter((slip: any) => slip.status !== "cancelled").map((slip: any) => ({ ...slip, customerName: stop.customerName })));
  const desk = `/dashboard/dispatch?stage=${trip.state === "loading" ? "loading" : "road"}&search=${encodeURIComponent(trip.loadNumber)}`;
  const flags = trip.flags.filter((flag: any) => flag.key !== "road" && flag.key !== "to_close" && (seesMoney || flag.key !== "no_freight"));
  const done = (message: string) => { setDialog(null); setSaved(message); setProblem(""); void refetch(); };
  const toCollect = live.reduce((sum: number, stop: any) => sum + (stop.collect || 0), 0);
  const due = seesMoney ? Math.max(0, Math.round((trip.cost - trip.paid) * 100) / 100) : 0;
  const share = tripMessage({ ...trip, stops: live });
  const facts: Array<[string, React.ReactNode]> = [
    ["Driver", [trip.driverName, trip.driverPhone].filter(Boolean).join(", ") || "Not written"], [trip.mode === "transporter" ? "Transporter" : "Vehicle is", trip.mode === "transporter" ? trip.transporterName : "Ours"],
    ["Weight", <>{trip.weightText || "Not known"}{trip.capacityKg ? `${trip.weightText ? " of" : ", may carry"} ${trip.capacityKg.toLocaleString("en-IN")} kg` : ""}</>], [trip.returnedAt ? "Came back" : trip.leftAt ? "Left" : "Made", dayText(trip.returnedAt || trip.leftAt || trip.madeAt, true)],
  ];
  return (
    <div className="stack-4 pb-10">
      {back}
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-x-3 gap-y-1">{trip.vehicleNumber || trip.loadNumber}<Tag tone={STATE[trip.state].tone}>{STATE[trip.state].text}</Tag></span>}
        description={`${trip.loadNumber}, ${plural(live.length, "stop")}, ${plural(slips.length, "slip")}`}
        actions={slips.length ? (
          <>
            <Button asChild variant="outline" className="h-11"><a href={tripSheetUrl(trip.id)} target="_blank" rel="noreferrer"><Printer className="mr-2 h-4 w-4" aria-hidden="true" />Print trip sheet</a></Button>
            <Button asChild variant="outline" className="h-11"><a href={driverWhatsapp(trip.driverPhone, share)} target="_blank" rel="noreferrer"><MessageCircle className="mr-2 h-4 w-4" aria-hidden="true" />Share on WhatsApp</a></Button>
          </>
        ) : null}
      />
      <Saved text={saved} /><Problem text={problem} />
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}

      {trip.state === "to_close" || trip.state === "road" || trip.state === "loading" ? (
        <section aria-label="Next step" className={cn(PANEL, "flex flex-wrap items-center justify-between gap-x-6 gap-y-3 p-4")}>
          <p className="min-w-0 flex-[1_1_16rem] text-sm leading-6 text-[var(--ink-2)]">
            <b className="block text-base font-semibold text-[var(--ink)]">{trip.state === "to_close" ? "Is the vehicle back?" : trip.state === "loading" ? "Loading" : "Close the slips as they come back"}</b>
            {trip.state === "to_close" ? "Every slip is closed. Marking the vehicle as back closes the trip." : trip.state === "loading" ? "Mark the vehicle as left on the dispatch desk." : `${trip.backProblem}.`}
          </p>
          {trip.state === "to_close" ? <Button className="h-11" loading={busy.isBusy("back")} disabled={!trip.canMarkBack} onClick={() => void act("back", async () => { await markBack({ variables: { id: trip.id } }); return "The vehicle is back and the trip is closed."; })}>Vehicle came back</Button>
            : <Button asChild variant={canClose ? "default" : "outline"} className="h-11"><Link href={desk}>{canClose ? (trip.state === "loading" ? "Open on the dispatch desk" : "Close slips on the desk") : "See it on the dispatch desk"}</Link></Button>}
        </section>
      ) : null}
      {flags.length || trip.papers.length || trip.overKg > 0 ? (
        <div className="flex flex-wrap gap-1.5" aria-label="To check">{flags.map((flag: any) => <Tag key={flag.key + flag.text} tone={FLAG_TONE[flag.key]}>{flag.text}</Tag>)}{trip.overKg > 0 ? <Tag tone="warning">{trip.overKg.toLocaleString("en-IN")} kg more than it may carry</Tag> : null}{trip.papers.map((paper: any) => <Tag key={paper.text} tone={paper.expired ? "danger" : "warning"}>{paper.text}</Tag>)}</div>
      ) : null}

      <dl className={cn(PANEL, "grid grid-cols-2 gap-x-6 gap-y-3 p-4 lg:grid-cols-4")}>
        {facts.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-[13px] text-[var(--ink-3)]">{label}</dt><dd className="text-sm font-semibold leading-5 text-[var(--ink)] [overflow-wrap:anywhere] first-letter:uppercase">{value}</dd></div>)}
      </dl>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-start">
        <section aria-label="Stops" className={PANEL}>
          <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <h2 className="text-lg font-semibold text-[var(--ink)]">Stops{seesMoney && toCollect > 0 ? <span className="block text-[13px] font-normal text-[var(--ink-3)]">{exactRupees(toCollect)} to collect in all</span> : null}</h2>
            {slips.length ? <Button variant="outline" className="h-11" onClick={() => { setSaved(""); setDialog("papers"); }}>LR and e-way bill</Button> : null}
          </header>
          <ol>
            {trip.stopsList.map((stop: any) => {
              const at = live.findIndex((row: any) => row.customerId === stop.customerId);
              return (
                <li key={stop.customerId} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3 border-t border-[var(--line)] px-4 py-4">
                  <span className="grid h-7 w-7 place-items-center rounded-full bg-[var(--ink)] text-[13px] font-bold text-[var(--surface)]">{at >= 0 ? <><span className="sr-only">Stop </span>{at + 1}</> : <span aria-label="Cancelled">x</span>}</span>
                  <div className="min-w-0 stack-3">
                    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                      <div className="min-w-0 flex-[1_1_12rem]">
                        <h3 className="text-base font-semibold leading-6 text-[var(--ink)] [overflow-wrap:anywhere]">{stop.customerName}</h3>
                        <p className="text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{[stop.phone, stop.address, stop.area].filter(Boolean).join(", ") || "No phone or address"}</p>
                      </div>
                      {trip.canReorder && live.length > 1 && at >= 0 ? (
                        <div className="-mr-2 flex">{([[-1, "earlier", ArrowUp], [1, "later", ArrowDown]] as const).map(([by, word, Icon]) => <button key={word} type="button" aria-label={`Visit ${stop.customerName} ${word}`} disabled={busy.isBusy() || (by < 0 ? at === 0 : at === live.length - 1)} onClick={() => void move(stop.customerId, by)} className="grid h-11 w-11 place-items-center rounded-md text-[var(--ink-3)] hover:bg-[var(--bg-soft)] hover:text-[var(--ink)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)] disabled:opacity-35"><Icon className="h-4 w-4" aria-hidden="true" /></button>)}</div>
                      ) : null}
                    </div>
                    {stop.slips.map((slip: any) => (
                      <div key={slip.id} className={cn("stack-1.5 border-l-2 border-[var(--line-strong)] pl-3", slip.status === "cancelled" && "opacity-60")}>
                        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-[var(--ink-2)]"><a href={slipsUrl([slip.id])} target="_blank" rel="noreferrer" className="font-semibold tabular-nums text-[var(--ink)] hover:underline">{slip.challanNumber}</a><OrderLink id={slip.salesOrderId} number={slip.orderNumber} /><Tag tone={SLIP[slip.status]?.tone}>{SLIP[slip.status]?.text || slip.status}</Tag>{slip.collect > 0 ? <Tag tone="warning">Collect {exactRupees(slip.collect)}</Tag> : null}{slip.waiting > 0 ? <Tag>{exactRupees(slip.waiting)} already waits for the office</Tag> : null}{slip.ewayText ? <Tag tone={slip.ewayUrgent ? "danger" : "warning"}>{slip.ewayText}</Tag> : null}</p>
                        <ul className="text-[13px] leading-5 text-[var(--ink-2)]">{slip.items.map((item: any, index: number) => <li key={index} className="[overflow-wrap:anywhere]">{item.name}, <span className="tabular-nums">{item.text}</span>{item.shade ? ` (${item.shade})` : ""}<span className="text-[var(--ink-3)]">{item.weightText ? `, ${item.weightText}` : ", weight not counted"}</span>{item.backText ? <span className="font-medium text-[var(--warning-fg)]">, {item.backText}</span> : null}</li>)}</ul>
                        <p className="text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{[slip.lrNumber ? `LR ${slip.lrNumber}` : "LR not written", slip.ewayBillNumber ? `e-way bill ${slip.ewayBillNumber}${slip.ewayValidTill ? `, valid till ${dateText(slip.ewayValidTill)}` : ""}` : "", trip.cost > 0 ? `${exactRupees(slip.freightShare)} of the trip's cost` : ""].filter(Boolean).join(", ")}</p>
                      </div>
                    ))}
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        <div className="stack-4">
          {seesMoney ? <section aria-label="Freight and costs" className={cn(PANEL, "p-4")}>
            <div className="flex items-center justify-between gap-2"><h2 className="text-lg font-semibold text-[var(--ink)]">Freight and costs</h2><Button variant="outline" className="h-11" onClick={() => { setSaved(""); setDialog("costs"); }}>{trip.cost ? "Change" : "Enter"}</Button></div>
            <p className="mt-1 text-[13px] leading-5 text-[var(--ink-3)]">{TERMS_TEXT[trip.freightTerms]}{trip.rateUsed?.text ? `. Rate when made: ${trip.rateUsed.text}${trip.rateUsed.reason ? `. Changed: ${trip.rateUsed.reason}` : ""}` : ""}</p>
            {trip.freightTerms === "customer_pays" ? null : (
              <dl className="mt-3 stack-1.5 text-sm">
                {([["Freight", trip.freightCost], ["Loading", trip.loadingCost], [trip.otherCostReason ? `Other: ${trip.otherCostReason}` : "Other", trip.otherCost]] as Array<[string, number]>).map(([label, amount]) => <div key={label} className="flex justify-between gap-4"><dt className="min-w-0 text-[var(--ink-3)] [overflow-wrap:anywhere]">{label}</dt><dd className="tabular-nums text-[var(--ink)]">{exactRupees(amount)}</dd></div>)}
                <div className="flex justify-between gap-4 border-t border-[var(--line)] pt-1.5 font-semibold text-[var(--ink)]"><dt>Total</dt><dd className="tabular-nums">{exactRupees(trip.cost)}</dd></div>
                {trip.paid ? <div className="flex justify-between gap-4"><dt className="text-[var(--ink-3)]">Paid</dt><dd className="tabular-nums text-[var(--success-fg)]">{exactRupees(trip.paid)}</dd></div> : null}
                {due > 0 ? <div className="flex justify-between gap-4 font-semibold"><dt className="text-[var(--ink)]">{trip.leftAt || trip.state === "cancelled" ? "Still to pay" : "To pay once it has left"}</dt><dd className="tabular-nums text-[var(--warning-fg)]">{exactRupees(due)}</dd></div> : null}
              </dl>
            )}
            {trip.cost > 0 ? <p className="mt-2 text-[13px] leading-5 text-[var(--ink-3)]">Shared over the slips by {trip.sharedBy === "weight" ? "weight" : "the value of their goods"}.</p> : null}
            {due > 0 && trip.leftAt ? <Button asChild variant="link" className="mt-1 h-11 px-0"><Link href={`/dashboard/transport?tab=pay&search=${encodeURIComponent(trip.loadNumber)}`}>Open in Freight to pay</Link></Button> : null}
            {trip.payments.length ? <ul className="mt-2 stack-1 border-t border-[var(--line)] pt-2 text-[13px] leading-5 text-[var(--ink-3)]">{trip.payments.map((row: any) => <li key={row.id} className={row.status === "cancelled" ? "line-through" : ""}>{exactRupees(row.amount)} on {dateText(row.paidOn)}, {row.paymentNumber}{row.billNumber ? `, bill ${row.billNumber}` : ""}</li>)}</ul> : null}
          </section> : null}
          {seesMoney && trip.collected && (trip.collected.received || trip.collected.waiting || trip.collected.notReceived) ? (
            <section aria-label="Money collected" className={cn(PANEL, "stack-1 p-4 text-sm")}>
              <h2 className="text-lg font-semibold text-[var(--ink)]">Money collected</h2>
              {trip.collected.received ? <p className="text-[var(--ink-2)]">{exactRupees(trip.collected.received)} recorded as paid</p> : null}
              {trip.collected.waiting ? <p className="text-[var(--warning-fg)]">{exactRupees(trip.collected.waiting)} waits for the office to confirm</p> : null}
              {trip.collected.notReceived ? <p className="text-[var(--danger-fg)]">{exactRupees(trip.collected.notReceived)} was not received by the office</p> : null}
            </section>
          ) : null}
          {trip.notWeighedItems.length ? (
            <section aria-label="Items without a weight" className={cn(PANEL, "stack-1 p-4")}>
              <h2 className="text-lg font-semibold text-[var(--ink)]">Not in the weight</h2>
              {Array.from(new Map(trip.notWeighedItems.map((item: any) => [item.productId || item.name, item])).values()).map((item: any) => (item.productId ? <MissingWeight key={item.productId} item={item} onSaved={() => { setSaved("The weight is saved, and this trip is weighed again."); void refetch(); }} /> : <p key={item.name} className="text-[13px] leading-5 text-[var(--ink-3)]">{item.name}: bought for one order, so it has no weight.</p>))}
            </section>
          ) : null}
          {!trip.vehicleSaved && trip.vehicleNumber ? <Warn>{trip.vehicleNumber} is not a saved vehicle, so its limit and papers are not checked. <Link href="/dashboard/transport?tab=fleet" className="underline underline-offset-2">Save it</Link></Warn> : null}
          <section aria-label="History" className={cn(PANEL, "p-4")}>
            <h2 className="text-lg font-semibold text-[var(--ink)]">History</h2>
            <ol className="mt-2 stack-2.5">{trip.history.slice(0, history ? 200 : 6).map((row: any) => <li key={row.id} className="text-[13px] leading-5 text-[var(--ink-2)] [overflow-wrap:anywhere]">{row.text}<span className="block text-[var(--ink-3)]">{momentLabel(row.at)}, {row.who}</span></li>)}</ol>
            {trip.history.length > 6 ? <Button variant="link" className="h-11 px-0" onClick={() => setHistory(!history)}>{history ? "Show less" : `Show all ${trip.history.length}`}</Button> : null}
          </section>
        </div>
      </div>
      {dialog === "costs" ? <CostsDialog trip={trip} onClose={() => setDialog(null)} onDone={done} /> : null}
      {dialog === "papers" ? <PapersDialog slips={slips} onClose={() => setDialog(null)} onDone={done} /> : null}
    </div>
  );
}
