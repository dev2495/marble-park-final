"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useMutation } from "@apollo/client/react";
import { ArrowRight, Boxes, Check, CheckCircle2, Printer, Search } from "lucide-react";
import { gql } from "@/lib/gql";
import { cn } from "@/lib/utils";
import { tabKeys } from "@/lib/tab-keys";
import { useQuery } from "@/hooks/use-query";
import { useBusyAction } from "@/hooks/use-busy-action";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Pager } from "@/components/ui/pager";
import { Skeleton } from "@/components/ui/skeleton";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { QueryErrorBanner } from "@/components/query-state";
import { indiaToday, momentLabel } from "@/lib/payment-reminder";
import { CheckRow, OrderLink, Tag, Tick, dayText, errorText, plural } from "../dispatch/desk-parts";
import { Choices, PANEL, Problem, Saved } from "../transport/parts";

const LIST = gql`query StockBookings($view: String, $day: String, $search: String, $page: Int) { stockBookings(view: $view, day: $day, search: $search, page: $page) }`;
const ACKNOWLEDGE = gql`mutation AcknowledgeStockBookings($ids: [ID!]!) { acknowledgeStockBookings(ids: $ids) }`;
const STOCK = gql`query FreeAndReserved($search: String, $onlyReserved: Boolean, $page: Int) { freeAndReserved(search: $search, onlyReserved: $onlyReserved, page: $page) }`;
const HOLDERS = gql`query ReservedFor($productId: ID!) { reservedFor(productId: $productId) }`;

const TABS = [{ id: "bookings", label: "Bookings" }, { id: "stock", label: "Free and reserved" }] as const;
type Tab = (typeof TABS)[number]["id"];

/** Daily stock bookings: what orders have reserved in the godown, set aside each evening. Quantities only. */
export default function StockBookingsPage() {
  useDocumentTitle("Stock bookings");
  const pathname = usePathname();
  const [tab, setTab] = useState<Tab>("bookings");
  const [text, setText] = useState("");
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("tab") === "stock") setTab("stock");
    if (params.get("search")) setText(params.get("search")!);
  }, []);
  const search = useDebouncedValue(text.trim(), 300);
  const open = (id: Tab) => { setTab(id); setText(""); window.history.replaceState(null, "", id === "stock" ? `${pathname}?tab=stock` : pathname); };
  return (
    <div className="stack-4 pb-24">
      <PageHeader
        title="Stock bookings" description="Goods in the godown that confirmed orders have booked. Set them aside at 7 PM, then acknowledge them here."
        actions={tab === "bookings" ? <Button asChild variant="outline" className="h-11"><a href={`/api/pdf/reserve-sheet/today${search ? `?search=${encodeURIComponent(search)}` : ""}`} target="_blank" rel="noreferrer"><Printer className="mr-2 h-4 w-4" aria-hidden="true" />Print 7 PM Reserve Sheet</a></Button> : null}
      />
      <div role="tablist" onKeyDown={tabKeys} aria-label="Stock bookings" className="flex gap-1 border-b border-[var(--line)]">
        {TABS.map((row) => (
          <button key={row.id} type="button" role="tab" id={`bookings-tab-${row.id}`} aria-selected={tab === row.id} aria-controls="bookings-panel" onClick={() => open(row.id)}
            className={cn("-mb-px min-h-11 whitespace-nowrap border-b-2 px-3 text-sm font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)]", tab === row.id ? "border-[var(--brand-600)] text-[var(--brand-700)]" : "border-transparent text-[var(--ink-3)] hover:text-[var(--ink)]")}>{row.label}</button>
        ))}
      </div>
      <div role="tabpanel" id="bookings-panel" aria-labelledby={`bookings-tab-${tab}`} className="stack-4">
        <label className="relative block">
          <span className="sr-only">{tab === "bookings" ? "Search item, order, party or salesperson" : "Search item"}</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" />
          <Input type="search" className="h-11 pl-10" value={text} placeholder={tab === "bookings" ? "Item, order, party or salesperson" : "Item, size, finish or brand"} onChange={(event) => setText(event.target.value)} />
        </label>
        {tab === "bookings" ? <Bookings key={search} search={search} /> : <Stock key={search} search={search} />}
      </div>
    </div>
  );
}

const CHANGED: Record<string, string> = { released: "Released", changed: "Changed" };
const isChange = (row: any) => row.change !== "booked";

function Bookings({ search }: { search: string }) {
  const [view, setView] = useState<"pending" | "day" | "done">("pending");
  const [day, setDay] = useState(indiaToday);
  const [page, setPage] = useState(1);
  const [ticked, setTicked] = useState<string[]>([]);
  const [saved, setSaved] = useState(""); const [problem, setProblem] = useState("");
  const { data, previousData, loading, error, refetch } = useQuery(LIST, { variables: { view, day: view === "pending" ? undefined : day, search: search || undefined, page }, fetchPolicy: "cache-and-network", pollInterval: 60_000 });
  const [acknowledge] = useMutation(ACKNOWLEDGE);
  const busy = useBusyAction();
  const list = (data || (loading ? previousData : undefined))?.stockBookings;
  if (error && !list) return isAccessRefused(error) ? <NoAccessState area="stock bookings" /> : <QueryErrorBanner error={error} onRetry={() => refetch()} />;
  const pending: any[] = (list?.rows || []).filter((row: any) => row.status === "pending");
  // Only what is still pending on screen counts: a booking that changed meanwhile has a new row.
  const chosen = ticked.filter((id) => pending.some((row) => row.id === id));
  const all = pending.length > 0 && chosen.length === pending.length;
  const show = (next: typeof view) => { setView(next); setPage(1); setTicked([]); setSaved(""); setProblem(""); };
  const save = () => busy.run("acknowledge", async () => {
    setSaved(""); setProblem("");
    try { setSaved((await acknowledge({ variables: { ids: chosen } })).data.acknowledgeStockBookings.message); setTicked([]); setPage(1); } catch (caught) { setProblem(errorText(caught)); }
    await refetch();
  });
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Choices label="Which bookings" value={view} onChange={show} options={[{ key: "pending", text: "Pending", count: list?.waiting, tone: list?.late ? "danger" : undefined }, { key: "day", text: "Booked on a day" }, { key: "done", text: "Acknowledged" }]} />
        {view !== "pending" ? <Input type="date" aria-label={view === "day" ? "Booked on" : "Acknowledged on"} className="h-11 w-[10.5rem] dark:[color-scheme:dark]" max={indiaToday()} value={day} onChange={(event) => { setDay(event.target.value || indiaToday()); setPage(1); }} /> : null}
      </div>
      {list?.late ? <p role="status" className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--danger-fg)]">{plural(list.late, "booking")} from an earlier day {list.late === 1 ? "is" : "are"} not acknowledged yet.</p> : null}
      <Saved text={saved} /><Problem text={problem} />
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {!list ? <div role="status" aria-label="Loading" className="stack-3"><Skeleton className="h-24 w-full rounded-xl" /><Skeleton className="h-24 w-full rounded-xl" /></div>
        : !list.rows.length ? <div className={PANEL}><EmptyState icon={CheckCircle2} title={search ? "Nothing matches" : view === "pending" ? "Nothing is pending" : view === "day" ? "Nothing was booked that day" : "Nothing was acknowledged that day"} description={search ? "Clear the search to see everything." : view === "pending" ? "Every booking is set aside. New ones show here as orders are confirmed." : "Choose another day."} /></div>
          : (
            <section aria-label="Bookings" className={cn(PANEL, "overflow-hidden")}>
              <div className="hidden grid-cols-[2.75rem_7.5rem_minmax(0,1.6fr)_8rem_minmax(0,1.2fr)_9.5rem] gap-x-3 px-2 py-2.5 text-[13px] font-semibold text-[var(--ink-3)] lg:grid" aria-hidden={!list.canAcknowledge || undefined}>
                {list.canAcknowledge && pending.length ? <Tick label="Tick every pending booking on this page" checked={all} partly={chosen.length > 0} onChange={(on) => setTicked(on ? pending.map((row) => row.id) : [])} /> : <span />}
                {["Booked", "Item, size and batch", "Quantity", "Order, party and salesperson", "Status"].map((name) => <span key={name} className="self-center">{name}</span>)}
              </div>
              {list.canAcknowledge && pending.length ? <div className="px-4 pb-2 lg:hidden"><CheckRow checked={all} onChange={(on) => setTicked(on ? pending.map((row) => row.id) : [])}>Tick all on this page</CheckRow></div> : null}
              <ul>{list.rows.map((row: any) => (
                <li key={row.id} className={cn("grid grid-cols-[2.75rem_minmax(0,1fr)] items-start gap-x-3 gap-y-1 border-t border-[var(--line)] px-2 py-3 lg:grid-cols-[2.75rem_7.5rem_minmax(0,1.6fr)_8rem_minmax(0,1.2fr)_9.5rem]", row.late ? "bg-[var(--danger-bg)]" : isChange(row) && row.status === "pending" ? "bg-[var(--warning-bg)]" : "")}>
                  {list.canAcknowledge && row.status === "pending" ? <Tick label={`Tick ${row.itemName} for ${row.orderNumber}`} checked={chosen.includes(row.id)} onChange={(on) => setTicked((now) => (on ? [...now, row.id] : now.filter((id) => id !== row.id)))} /> : <span />}
                  <p className={cn("col-start-2 pt-2.5 text-[13px] leading-5 lg:col-start-auto", row.late ? "font-semibold text-[var(--danger-fg)]" : "text-[var(--ink-3)]")}>{momentLabel(row.at)}{row.late ? <span className="block">Pending since {dayText(row.waitingSince)}</span> : null}</p>
                  <div className="col-start-2 min-w-0 lg:col-start-auto lg:pt-2"><p className="font-semibold leading-6 text-[var(--ink)] [overflow-wrap:anywhere]">{row.itemName}</p><p className="text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{[row.itemDetail, row.batchText].filter(Boolean).join(", ")}</p>{row.remark ? <p className="whitespace-pre-line text-[13px] leading-5 text-[var(--ink-2)] [overflow-wrap:anywhere]">Remark: {row.remark}</p> : null}</div>
                  <p className="col-start-2 text-base font-semibold leading-6 tabular-nums text-[var(--ink)] lg:col-start-auto lg:pt-2">{isChange(row) && row.oldQuantityText ? <span className="flex flex-wrap items-center gap-x-1.5"><s className="font-normal text-[var(--ink-3)]"><span className="sr-only">Was </span>{row.oldQuantityText}</s><ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /><span><span className="sr-only">Now </span>{row.quantityText}</span></span> : row.quantityText}</p>
                  <div className="col-start-2 min-w-0 text-sm leading-5 text-[var(--ink-2)] lg:col-start-auto lg:pt-2.5"><p className="[overflow-wrap:anywhere]"><OrderLink id={row.orderId} number={row.orderNumber} />, {row.customerName}</p><p className="text-[13px] text-[var(--ink-3)]">{row.salespersonName}</p></div>
                  <div className="col-start-2 stack-1 text-[13px] leading-5 text-[var(--ink-3)] lg:col-start-auto lg:pt-2.5">
                    <p className="flex flex-wrap gap-1.5">{isChange(row) ? <Tag tone="warning">{CHANGED[row.change] || "Changed"}</Tag> : null}{row.status === "acknowledged" ? <Tag tone="success">Acknowledged</Tag> : <Tag tone={row.late ? "danger" : "info"}>Pending</Tag>}</p>
                    {row.reason ? <p className="[overflow-wrap:anywhere]">{row.reason}</p> : null}
                    {row.acknowledgedAt ? <p>{row.acknowledgedName}, {momentLabel(row.acknowledgedAt)}</p> : null}
                  </div>
                </li>
              ))}</ul>
            </section>
          )}
      {list && list.rowCount > list.pageSize ? <Pager page={list.page} pageSize={list.pageSize} total={list.rowCount} itemLabel="bookings" onPageChange={(next) => { setPage(next); setTicked([]); window.scrollTo({ top: 0, behavior: "smooth" }); }} /> : null}
      {chosen.length ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div role="region" aria-label="Ticked bookings" className="pointer-events-auto mx-auto flex w-fit max-w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-[var(--ink)] py-2 pl-5 pr-2 text-[var(--surface)] shadow-[var(--sh-xl)]">
            <p className="text-sm font-semibold" aria-live="polite">{plural(chosen.length, "booking")} ticked</p>
            <Button className="h-11" loading={busy.isBusy("acknowledge")} onClick={() => void save()}><Check className="mr-2 h-4 w-4" aria-hidden="true" />Acknowledge</Button>
          </div>
        </div>
      ) : null}
    </>
  );
}

function Stock({ search }: { search: string }) {
  const [page, setPage] = useState(1);
  const [onlyReserved, setOnlyReserved] = useState(false);
  const [holders, setHolders] = useState<any>(null);
  const { data, previousData, error, refetch } = useQuery(STOCK, { variables: { search: search || undefined, onlyReserved, page }, fetchPolicy: "cache-and-network" });
  const list = (data || previousData)?.freeAndReserved;
  if (error && !list) return isAccessRefused(error) ? <NoAccessState area="stock figures" /> : <QueryErrorBanner error={error} onRetry={() => refetch()} />;
  const figure = "text-right tabular-nums";
  return (
    <>
      <Choices label="Which items" value={onlyReserved ? "reserved" : "all"} options={[{ key: "all", text: "Everything in the godown" }, { key: "reserved", text: "Only reserved items" }]} onChange={(key) => { setOnlyReserved(key === "reserved"); setPage(1); }} />
      {!list ? <Skeleton className="h-40 w-full rounded-xl" />
        : !list.rows.length ? <div className={PANEL}><EmptyState icon={Boxes} title={search ? "No item matches" : "Nothing is in the godown"} description={search ? "Clear the search to see everything." : "Items show here once goods come in."} /></div>
          : (
            <div className={cn(PANEL, "overflow-x-auto")} tabIndex={0} role="region" aria-label="Free and reserved stock">
              <table className="w-full min-w-[42rem] text-sm">
                <thead className="text-left text-[13px] text-[var(--ink-3)]"><tr>{["Item", "In the godown", "Free", "Reserved", "Damaged or on hold"].map((name, index) => <th key={name} scope="col" className={cn("px-4 py-3 font-semibold", index && "!text-right")}>{name}</th>)}</tr></thead>
                <tbody>{list.rows.map((row: any) => (
                  <tr key={row.productId} className="border-t border-[var(--line)]">
                    <th scope="row" className="px-4 py-3 text-left font-semibold text-[var(--ink)]">{row.name}<span className="block text-[13px] font-normal text-[var(--ink-3)]">{row.detail}</span></th>
                    <td className={cn(figure, "px-4 font-semibold text-[var(--ink)]")}>{row.inGodownText}</td>
                    <td className={cn(figure, "px-4", row.hasFree ? "text-[var(--success-fg)]" : "text-[var(--ink-3)]")}>{row.freeText}</td>
                    <td className={cn(figure, "px-2")}>{row.hasReserved ? <Button variant="link" className="h-11 px-2 tabular-nums" aria-label={`${row.reservedText} of ${row.name} reserved. See the orders`} onClick={() => setHolders(row)}>{row.reservedText}</Button> : <span className="px-2 text-[var(--ink-3)]">{row.reservedText}</span>}</td>
                    <td className={cn(figure, "px-4 text-[var(--ink-3)]")}>{row.apartText || "None"}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
      {list && list.rowCount > list.pageSize ? <Pager page={list.page} pageSize={list.pageSize} total={list.rowCount} itemLabel="items" onPageChange={(next) => { setPage(next); window.scrollTo({ top: 0, behavior: "smooth" }); }} /> : null}
      {holders ? <HoldersDialog item={holders} onClose={() => setHolders(null)} /> : null}
    </>
  );
}

/** The confirmed orders that hold an item's reserved stock. */
function HoldersDialog({ item, onClose }: { item: any; onClose: () => void }) {
  const { data, error, refetch } = useQuery(HOLDERS, { variables: { productId: item.productId }, fetchPolicy: "network-only" });
  const holders = data?.reservedFor;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent showClose className="h-fit max-w-2xl">
        <DialogHeader><DialogTitle>{item.name}</DialogTitle><DialogDescription>{holders?.reservedText || item.reservedText} reserved for these orders.</DialogDescription></DialogHeader>
        {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : !holders ? <Skeleton className="h-24 w-full rounded-xl" /> : (
          <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)]">{holders.rows.map((row: any) => (
            <li key={row.key} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 py-3">
              <div className="min-w-0 flex-[1_1_14rem] text-sm leading-5"><p className="[overflow-wrap:anywhere]"><OrderLink id={row.orderId} number={row.orderNumber} />{row.orderId ? "" : row.orderNumber}, {row.customerName}</p><p className="text-[13px] text-[var(--ink-3)] [overflow-wrap:anywhere]">{[row.salespersonName, `booked ${dayText(row.bookedAt)}`, row.batchText].filter(Boolean).join(", ")}</p></div>
              <p className="font-semibold tabular-nums text-[var(--ink)]">{row.quantityText}</p>
            </li>
          ))}</ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
