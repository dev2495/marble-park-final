"use client";

import Link from "next/link";
import { Camera } from "lucide-react";
import { CustomerLink } from "@/components/customers/customer-link";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { OrderLink, Tag, Tick, dayText, plural, rupees, slipsUrl, tripHref, tripSheetUrl } from "./desk-parts";

export type SlipAction = "cancel" | "failed" | "part" | "again" | "left" | "handover" | "transport";

const goodsText = (slip: any) => (slip.items || []).map((item: any) => `${item.name}, ${item.text}${item.shadeText ? ` (${item.shadeText})` : ""}`);

function Goods({ slip }: { slip: any }) {
  const goods = goodsText(slip);
  return (
    <ul className="text-[13px] leading-5 text-[var(--ink-2)]">
      {goods.slice(0, 5).map((text: string, index: number) => <li key={index} className="[overflow-wrap:anywhere]">{text}</li>)}
      {goods.length > 5 ? <li className="text-[var(--ink-3)]">and {plural(goods.length - 5, "more item")}</li> : null}
    </ul>
  );
}

/** Loading and On the road: slips grouped by the vehicle they are on. */
export function TripsList({ stage, trips, ticked, onTick, onAction, canAct, seesTrips, busyKey }: {
  stage: "loading" | "road"; trips: any[]; ticked: Record<string, any>; onTick: (slips: any[], on: boolean) => void;
  onAction: (action: SlipAction, slips: any[], trip: any) => void; canAct: boolean; /** May open the trip page. */ seesTrips: boolean; busyKey: string | null;
}) {
  return (
    <div className="stack-3">
      {trips.map((trip) => {
        const all = trip.slips.every((slip: any) => ticked[slip.id]);
        const some = trip.slips.some((slip: any) => ticked[slip.id]);
        const title = trip.pickup ? "Customer pickup" : trip.vehicleNumber || "No vehicle number";
        const about = [
          trip.driverName ? (trip.pickup ? `To be collected by ${trip.driverName}` : trip.driverName) : trip.pickup ? "" : "No driver name", trip.driverPhone, trip.transporterName, plural(trip.slips.length, "slip"), trip.weightText,
          stage === "road" && trip.leftAt ? `left ${dayText(trip.leftAt, true)}` : `made ${dayText(trip.madeAt, true)}`,
        ].filter(Boolean).join(", ");
        const leaving = trip.slips.filter((slip: any) => slip.status === "pending");
        return (
          <article key={trip.key} aria-label={title} className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]">
            <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 py-3 pl-1.5 pr-4">
              <div className="flex min-w-0 flex-[1_1_16rem] items-start gap-3">
                <Tick label={`Tick every slip on ${title}`} checked={all} partly={some} onChange={(on) => onTick(trip.slips, on)} />
                <div className="min-w-0 pt-0.5">
                  <h2 className={cn("text-base font-semibold leading-6 text-[var(--ink)]", !trip.pickup && "tracking-wide")}>{title}</h2>
                  <p className="text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{about}</p>
                  {trip.overKg > 0 ? <p className="mt-1"><Tag tone="warning">{trip.overKg.toLocaleString("en-IN")} kg more than it may carry</Tag></p> : null}
                  {trip.otherSlips ? <p className="text-[13px] leading-5 text-[var(--ink-3)]">{plural(trip.otherSlips, "other slip")} of this load {trip.otherSlips === 1 ? "is" : "are"} at another stage.</p> : null}
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pl-14 sm:pl-0">
                <Button asChild variant="outline" className="h-11"><a href={slipsUrl(trip.slips.map((slip: any) => slip.id))} target="_blank" rel="noreferrer">{trip.slips.length > 1 ? "Print all slips" : "Print slip"}</a></Button>
                {trip.loadId && !trip.pickup ? <Button asChild variant="outline" className="h-11"><a href={tripSheetUrl(trip.loadId)} target="_blank" rel="noreferrer">Trip sheet</a></Button> : null}
                {trip.loadId && !trip.pickup && seesTrips ? <Button asChild variant="link" className="h-11 px-2"><Link href={tripHref(trip.loadId)}>Open trip</Link></Button> : null}
                {canAct && stage === "loading" ? (
                  <>
                    <Button variant="outline" className="h-11" disabled={Boolean(trip.otherSlips)} onClick={() => onAction("transport", trip.slips, trip)}>{trip.pickup ? "Change to a vehicle" : "Change vehicle"}</Button>
                    {trip.pickup
                      ? <Button className="h-11" onClick={() => onAction("handover", leaving, trip)}>Handed over</Button>
                      : <Button className="h-11" loading={busyKey === `left-${trip.key}`} disabled={Boolean(busyKey)} onClick={() => onAction("left", leaving, trip)}>Vehicle has left</Button>}
                  </>
                ) : null}
              </div>
            </header>
            <ul>
              {trip.slips.map((slip: any) => (
                <li key={slip.id} className={cn("grid grid-cols-[2.75rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1.5 border-t border-[var(--line)] py-2 pl-1.5 pr-4 md:grid-cols-[2.75rem_minmax(0,1fr)_minmax(0,1.5fr)_auto]", ticked[slip.id] && "bg-[color-mix(in_srgb,var(--brand-50)_45%,var(--surface))]")}>
                  <Tick label={`Tick ${slip.challanNumber} for ${slip.customer?.name || "customer"}`} checked={Boolean(ticked[slip.id])} onChange={(on) => onTick([slip], on)} />
                  <div className="min-w-0 pt-2">
                    <p className="text-sm font-semibold leading-5 text-[var(--ink)] [overflow-wrap:anywhere]"><CustomerLink id={slip.customer?.id} name={slip.customer?.name} /></p>
                    <p className="text-[13px] leading-5 text-[var(--ink-3)]"><span className="tabular-nums">{slip.challanNumber}</span>, <OrderLink id={slip.salesOrderId} number={slip.orderNumber} />{slip.customer?.city ? `, ${slip.customer.city}` : ""}{slip.lrNumber ? `, LR ${slip.lrNumber}` : ""}</p>
                  </div>
                  <div className="col-start-2 min-w-0 stack-1.5 md:col-start-auto md:pt-2">
                    <Goods slip={slip} />
                    <p className="flex flex-wrap gap-1.5">
                      {slip.status === "failed_delivery" ? <Tag tone="danger">Delivery failed{slip.failedReason ? `: ${slip.failedReason}` : ""}</Tag> : null}
                      {slip.ewayText ? <Tag tone={slip.ewayUrgent ? "danger" : "warning"}>{slip.ewayText}</Tag> : null}
                      {slip.collect > 0 ? <Tag tone="warning">Collect {rupees(slip.collect)}</Tag> : null}
                    </p>
                  </div>
                  {canAct ? (
                    <div className="col-start-2 -ml-2 flex flex-wrap items-center md:col-start-auto md:ml-0 md:justify-end">
                      {slip.status === "pending" ? <Button variant="link" className="h-11 px-2" onClick={() => onAction("cancel", [slip], trip)}>Cancel slip</Button> : null}
                      {slip.status === "dispatched" ? (
                        <>
                          {(slip.items || []).every((item: any) => item.dispatchLineId) ? <Button variant="link" className="h-11 px-2" onClick={() => onAction("part", [slip], trip)}>Not all delivered</Button> : null}
                          <Button variant="link" className="h-11 px-2" onClick={() => onAction("failed", [slip], trip)}>Delivery failed</Button>
                        </>
                      ) : null}
                      {slip.status === "failed_delivery" ? (
                        <>
                          <Button variant="outline" className="h-11" loading={busyKey === `again-${slip.id}`} disabled={Boolean(busyKey)} onClick={() => onAction("again", [slip], trip)}>Send again</Button>
                          <Button variant="link" className="h-11 px-3" onClick={() => onAction("cancel", [slip], trip)}>Goods are back</Button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </article>
        );
      })}
    </div>
  );
}

const HEAD = "hidden border-b border-[var(--line-strong)] px-4 py-2.5 text-[13px] font-semibold text-[var(--ink-3)] lg:grid";
const WAIT_COLUMNS = "lg:grid-cols-[8.5rem_minmax(0,1fr)_minmax(0,1.4fr)_9rem_minmax(0,1.2fr)]";

/** Waiting for goods: every item still to come, oldest order first, and what is happening about it. */
export function WaitingList({ rows }: { rows: any[] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]">
      <div className={cn(HEAD, WAIT_COLUMNS, "gap-x-4")} aria-hidden="true"><span>Order</span><span>Customer</span><span>Item</span><span className="text-right">Still to come</span><span>What is happening</span></div>
      <ul className="divide-y divide-[var(--line)]">
        {rows.map((row) => (
          <li key={row.line.id} className={cn("grid gap-x-4 gap-y-1 px-4 py-3 text-sm lg:items-start", WAIT_COLUMNS)}>
            <p className="leading-5"><OrderLink id={row.salesOrderId} number={row.orderNumber} /><span className="block text-[13px] text-[var(--ink-3)]">{dayText(row.placedAt)}</span></p>
            <p className="min-w-0 font-medium leading-5 text-[var(--ink)] [overflow-wrap:anywhere]"><CustomerLink id={row.customer?.id} name={row.customer?.name} /><span className="block text-[13px] font-normal text-[var(--ink-3)]">{[row.area, row.salesperson?.name].filter(Boolean).join(", ")}</span></p>
            <p className="min-w-0 leading-5 text-[var(--ink)] [overflow-wrap:anywhere]">{row.line.name}<span className="block text-[13px] text-[var(--ink-3)]">{[row.line.finish, row.line.brand].filter(Boolean).join(", ") || row.line.sku}</span></p>
            <p className="font-semibold leading-5 tabular-nums text-[var(--ink)] lg:text-right"><span className="font-normal text-[var(--ink-3)] lg:sr-only">Still to come: </span>{row.line.toCome.text}<span className="font-normal text-[13px] text-[var(--ink-3)] lg:block"> of {row.line.ordered.text}</span></p>
            <p className={cn("leading-5", row.supply.ordered ? "text-[var(--ink-2)]" : "font-medium text-[var(--warning-fg)]")}>{row.supply.text}{row.supply.late ? <span className="ml-2"><Tag tone="danger">Late</Tag></span> : null}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

const DONE_COLUMNS = "lg:grid-cols-[2.75rem_8.5rem_minmax(0,1fr)_minmax(0,1.5fr)_7rem_minmax(0,1fr)_5.5rem]";

export function DeliveredList({ rows, ticked, onTick }: { rows: any[]; ticked: Record<string, any>; onTick: (slips: any[], on: boolean) => void }) {
  return (
    <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]">
      <div className={cn(HEAD, DONE_COLUMNS, "gap-x-3 pl-1.5")} aria-hidden="true"><span /><span>Slip</span><span>Customer</span><span>Goods</span><span>Delivered</span><span>Signed slip back</span><span /></div>
      <ul className="divide-y divide-[var(--line)]">
        {rows.map((slip) => {
          const party = slip.proof?.partyChallanSigned, driver = slip.proof?.driverChallanSigned;
          const signed = party && driver ? "Customer and driver" : party ? "Customer" : driver ? "Driver" : "";
          const short = (slip.items || []).filter((item: any) => item.cameBackText);
          return (
            <li key={slip.id} className={cn("grid grid-cols-[2.75rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 py-2 pl-1.5 pr-4 text-sm", DONE_COLUMNS)}>
              <Tick label={`Tick ${slip.challanNumber}`} checked={Boolean(ticked[slip.id])} onChange={(on) => onTick([slip], on)} />
              <p className="pt-2 font-semibold leading-5 tabular-nums text-[var(--ink)]">{slip.challanNumber}<span className="block text-[13px] font-normal text-[var(--ink-3)]">{slip.pickup ? "Pickup" : slip.vehicleNumber || "No vehicle"}</span></p>
              <p className="col-start-2 min-w-0 font-medium leading-5 text-[var(--ink)] [overflow-wrap:anywhere] lg:col-start-auto lg:pt-2"><CustomerLink id={slip.customer?.id} name={slip.customer?.name} /><span className="block text-[13px] font-normal"><OrderLink id={slip.salesOrderId} number={slip.orderNumber} /></span></p>
              <div className="col-start-2 min-w-0 stack-1 lg:col-start-auto lg:pt-2"><Goods slip={slip} />{short.map((item: any) => <p key={item.dispatchLineId || item.name}><Tag tone="warning">{item.name}: {item.cameBackText}</Tag></p>)}</div>
              <p className="col-start-2 leading-5 text-[var(--ink-2)] lg:col-start-auto lg:pt-2 lg:first-letter:uppercase"><span className="text-[var(--ink-3)] lg:hidden">Delivered </span>{dayText(slip.deliveredAt) || "Date not kept"}</p>
              <p className="col-start-2 leading-5 text-[var(--ink-2)] lg:col-start-auto lg:pt-2">{signed ? `${signed}` : slip.proof?.receivedByName ? `Received by ${slip.proof.receivedByName}` : "Older record"}
                {slip.proof?.proofUrl ? <a href={slip.proof.proofUrl} target="_blank" rel="noreferrer" className="ml-2 inline-flex items-center gap-1 font-semibold text-[var(--brand-700)] hover:underline"><Camera className="h-4 w-4" aria-hidden="true" />Photo</a> : null}
              </p>
              <Button asChild variant="link" className="col-start-2 -ml-2 h-11 justify-self-start px-2 lg:col-start-auto lg:ml-0"><a href={slipsUrl([slip.id])} target="_blank" rel="noreferrer">View slip</a></Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
