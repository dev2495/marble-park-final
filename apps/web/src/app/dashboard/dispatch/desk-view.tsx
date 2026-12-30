"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useApolloClient, useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { AlertTriangle, Check, CheckCircle2, Download, PackageOpen, Search, SlidersHorizontal, Truck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Pager } from "@/components/ui/pager";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryErrorBanner } from "@/components/query-state";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { useBusyAction } from "@/hooks/use-busy-action";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useIsDispatch } from "@/hooks/use-view-role";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useLocalDraft } from "@/hooks/use-local-draft";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { DraftBanner } from "@/components/draft-banner";
import { cn } from "@/lib/utils";
import { gql } from "@/lib/gql";
import { DESK, DESK_LIST, MAKE_LOAD, MARK_LEFT, STAGES, TRANSPORT_CHOICES, errorText, plural, slipsUrl, tripHref, tripSheetUrl, type Stage } from "./desk-parts";
import { EMPTY_TRANSPORT, loadOrdersInput, moveStop, papersInput, pickedOrders, reconcile, setQuantity, transportInput, type DeskLine, type DeskOrder, type Picked, type Transport } from "./load-state";
import { LoadPanel } from "./load-panel";
import { BarKey, ReadyOrder } from "./ready-list";
import { DeliveredList, TripsList, WaitingList, type SlipAction } from "./trips-list";
import { CloseSlipsDialog, PartDeliveryDialog, ReasonDialog, SwapDialog, TransportDialog } from "./slip-dialogs";
import { moneyInput, type DoorDraft, type MoneyRule } from "./door-money";

const ME = gql`query DispatchDeskMe { me { id role effectivePermissions } }`;
const REFRESH_MS = 60_000;
const PAGE_SIZE: Record<Stage, number> = { waiting: 25, ready: 12, loading: 12, road: 12, delivered: 20 };

type Filters = { search: string; owner: string; area: string; goods: string; godown: string; days: string; due: string; complete: string; order: string };
const FILTER_KEYS: Array<keyof Filters> = ["search", "owner", "area", "goods", "godown", "days", "due", "complete", "order"];
const DAYS = ["3", "7", "15", "30"];

function readFilters(params: URLSearchParams): Filters {
  return Object.fromEntries(FILTER_KEYS.map((key) => [key, params.get(key) || ""])) as Filters;
}

/** A load that was ticked but not made. The goods are checked against today's stock when it is opened again. */
type Draft = { picked: Picked; transport: Transport; leavesNow: boolean };

type Notice = { text: string; print?: string[]; /** The load behind it: its trip sheet and page. */ loadId?: string; notes?: string[]; warning?: boolean };

/**
 * Dispatch: one page, five stages from left to right. The page address holds the stage and filters, so
 * a view can be shared and links from orders, search and notifications open the right one:
 * ?order=<id>, ?search=<text>, and &action=pick|challan ticks everything ready for that order.
 */
export default function DispatchDesk() {
  useDocumentTitle("Dispatch");
  const params = useSearchParams();
  const pathname = usePathname();
  const client = useApolloClient();
  const wide = useMediaQuery("(min-width: 1280px)");
  const busy = useBusyAction();

  const filters = useMemo(() => readFilters(new URLSearchParams(params.toString())), [params]);
  const stageInUrl = params.get("stage") as Stage | null;
  const stage: Stage = STAGES.some((row) => row.id === stageInUrl) ? stageInUrl! : "ready";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const action = params.get("action");

  const [searchText, setSearchText] = useState(filters.search);
  const [picked, setPicked] = useState<Picked>({});
  const [transport, setTransport] = useState<Transport>(EMPTY_TRANSPORT);
  const [leavesNow, setLeavesNow] = useState(true);
  const [ticked, setTicked] = useState<Record<string, any>>({});
  const [money, setMoney] = useState<Record<string, DoorDraft>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  // The message sits at the top, and the load is often finished far down a long list.
  useEffect(() => { if (notice) window.scrollTo({ top: 0, behavior: "smooth" }); }, [notice]);
  const [problem, setProblem] = useState("");
  const [loadError, setLoadError] = useState("");
  const [sheet, setSheet] = useState<"load" | "filters" | null>(null);
  const [dialog, setDialog] = useState<any>(null);
  const [exporting, setExporting] = useState(false);

  /** Writes to the address without a history step; an empty value takes the key out. */
  const go = useCallback((patch: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key); }
    const query = next.toString();
    written.current = query;
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  }, [pathname]);

  // A link opened this view (not the person choosing here): show the stage where the thing is.
  const written = useRef<string | null>(null);
  const seek = useRef(false);
  const query = params.toString();
  useEffect(() => {
    if (written.current === query) return;
    written.current = query;
    seek.current = !stageInUrl && Boolean(filters.order || filters.search);
    setSearchText(filters.search);
    // The old register page is part of this one now.
    if (new URLSearchParams(query).has("view")) go({ view: "" });
    // Runs when the address changes from outside this page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const typed = useDebouncedValue(searchText.trim(), 300);
  useEffect(() => { if (typed !== filters.search && typed === searchText.trim()) go({ search: typed, page: "" }); }, [typed]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data: meData } = useQuery(ME, { fetchPolicy: "cache-first", errorPolicy: "ignore" });
  // Who is signed in is known only in the browser, so the first drawing is the same as the server's.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const canAct = mounted && (meData?.me?.effectivePermissions || []).includes("dispatch.manage");
  const isOwner = mounted && ["owner", "admin"].includes(String(meData?.me?.role || ""));

  const filterVariables = useMemo(() => ({
    search: filters.search || undefined, ownerId: filters.owner || undefined, area: filters.area || undefined, goods: filters.goods || undefined, locationId: filters.godown || undefined,
    waitingDays: Number(filters.days) || undefined, moneyDue: filters.due === "yes" || undefined, completeOnly: filters.complete === "yes" || undefined, salesOrderId: filters.order || undefined,
  }), [filters]);
  const { data, previousData, error, loading, refetch } = useQuery(DESK, {
    variables: { ...filterVariables, stage, page, pageSize: PAGE_SIZE[stage] }, fetchPolicy: "cache-and-network", notifyOnNetworkStatusChange: true, pollInterval: REFRESH_MS,
  });
  const desk = (data || previousData)?.dispatchDesk;
  const current = desk?.stage === stage;
  const rows: any[] = current ? desk.rows : [];
  const counts: Record<Stage, number> | undefined = desk?.counts;
  const choices = desk?.choices || { salespeople: [], areas: [], goods: [], godowns: [] };
  const rules = { canAct, isOwner, ownerOnlyMix: Boolean(desk?.rules?.mixedShadeOwnerOnly) };
  const dispatch = useIsDispatch();
  const seesCost = Boolean(desk?.rules?.seesCost) && !dispatch;
  const seesTrips = Boolean(desk?.rules?.seesTrips);
  const moneyRule: MoneyRule = canAct && !dispatch ? desk?.rules?.money || "no" : "no";

  // ---- what is ticked stays true: checked again every minute and after each save, whatever the filters show
  const orders = pickedOrders(picked);
  const pickedIds = Object.keys(picked).sort();
  const pickedKey = pickedIds.join(",");
  const pickedNow = useRef(picked);
  pickedNow.current = picked;
  const checkPicked = useCallback(async () => {
    const ids = pickedKey ? pickedKey.split(",") : [];
    if (!ids.length) return false;
    try {
      const fresh = await client.query({ query: DESK, variables: { stage: "ready", orderIds: ids, pageSize: 50 }, fetchPolicy: "network-only", errorPolicy: "none" });
      const result = reconcile(pickedNow.current, fresh.data.dispatchDesk.rows, ids);
      setPicked(result.picked);
      if (result.changes.length) setNotice({ text: "The goods changed while you were choosing. Check the load, then make the slips.", notes: result.changes, warning: true });
      return result.changes.length > 0;
    } catch { return false; /* The save itself checks again and says what is wrong. */ }
  }, [client, pickedKey]);
  useEffect(() => {
    if (!pickedKey) return;
    const timer = window.setInterval(() => { if (!document.hidden) void checkPicked(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [checkPicked, pickedKey]);

  // ---- saved on this device, for this person. Money taken at the door is never kept: it is counted when the goods go.
  const myId = String(meData?.me?.id || "");
  const draftValue = useMemo<Draft>(() => ({ picked, transport, leavesNow }), [picked, transport, leavesNow]);
  const draft = useLocalDraft<Draft>(`dispatch:${myId}`, draftValue, { enabled: Boolean(myId && canAct && orders.length) });
  useUnsavedChanges(orders.length > 0, draft.restored ? "The slips for this load are not made yet. Leave and lose what you ticked?" : "The slips for this load are not made yet. What you ticked stays saved on this device.");
  const checkNow = useRef(false);
  const restore = () => {
    if (!draft.restored) return;
    const saved = draft.restored;
    checkNow.current = true;
    setPicked((now) => ({ ...saved.picked, ...now }));
    setTransport((now) => (JSON.stringify(now) === JSON.stringify(EMPTY_TRANSPORT) ? { ...EMPTY_TRANSPORT, ...saved.transport } : now));
    setLeavesNow(saved.leavesNow);
    draft.dismissRestored();
  };
  useEffect(() => { if (checkNow.current && pickedKey) { checkNow.current = false; void checkPicked(); } }, [checkPicked, pickedKey]);

  // ---- links
  const fresh = Boolean(data) && !loading && current;
  useEffect(() => {
    if (!fresh || !counts) return;
    if (seek.current) {
      seek.current = false;
      if (!counts[stage]) {
        const found = (["ready", "loading", "road", "waiting", "delivered"] as Stage[]).find((id) => counts[id] > 0);
        if (found && found !== stage) { go({ stage: found }); return; }
      }
    }
    if (action && canAct) {
      const order = stage === "ready" ? rows.find((row) => row.salesOrderId === filters.order) : null;
      if (order) setPicked((now) => (now[order.salesOrderId] ? now : order.lines.reduce((next: Picked, line: DeskLine) => setQuantity(next, order, line, line.ready.quantity, null), now)));
      go({ action: "" });
    }
  }, [fresh, counts, stage, action, canAct]); // eslint-disable-line react-hooks/exhaustive-deps

  const showStage = (id: Stage) => { setTicked({}); setProblem(""); go({ stage: id === "ready" ? "" : id, page: "" }); };
  const setFilter = (patch: Partial<Filters>) => go({ ...patch, page: "" });

  // ---- actions
  const [makeLoad] = useMutation(MAKE_LOAD, { refetchQueries: [TRANSPORT_CHOICES] });
  const [markLeft] = useMutation(MARK_LEFT);

  const done = async (message: Notice) => {
    setDialog(null); setProblem(""); setTicked({});
    setNotice(message);
    await Promise.all([refetch(), checkPicked()]);
  };
  const act = (key: string, work: () => Promise<Notice>) => busy.run(key, async () => {
    setProblem("");
    try { await done(await work()); } catch (caught) { setProblem(errorText(caught)); void refetch(); }
  });

  // One key per load as it stands: pressing twice, or again after a lost connection, cannot make two sets.
  const key = useRef({ content: "", value: "" });
  const make = () => {
    const orders = loadOrdersInput(picked);
    const taken = transport.mode === "self_pickup" && leavesNow ? orders.map((row) => moneyInput(row.salesOrderId, money[row.salesOrderId])).filter(Boolean) : [];
    const input = { ...transportInput(transport, seesCost), ...papersInput(transport), leavesNow, orders, ...(taken.length ? { money: taken } : {}) };
    const content = JSON.stringify(input);
    if (key.current.content !== content) key.current = { content, value: `load-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}` };
    // Opened now, while the browser still counts it as the person's own click, and filled when the slips exist.
    const paper = window.open("", "_blank");
    paper?.document.write("<title>Dispatch slips</title><p style='font:16px system-ui;padding:24px'>Making the slips…</p>");
    void busy.run("make", async () => {
      setLoadError("");
      try {
        const load = (await makeLoad({ variables: { input: { ...input, idempotencyKey: key.current.value } } })).data.makeDispatchLoad;
        const ids = load.slips.map((slip: any) => slip.id);
        if (paper) paper.location.href = slipsUrl(ids);
        const pickup = transport.mode === "self_pickup";
        if (!draft.restored) draft.clear();
        setPicked({}); setTransport(EMPTY_TRANSPORT); setLeavesNow(true); setSheet(null); setMoney({});
        key.current = { content: "", value: "" };
        setNotice({
          text: `${plural(ids.length, "slip")} made: ${load.slips.map((slip: any) => slip.challanNumber).join(", ")}. ${!leavesNow ? `Find ${ids.length > 1 ? "them" : "it"} under Loading.` : pickup ? "The goods are handed over." : "The vehicle is on the road."}`,
          print: ids, loadId: pickup ? undefined : load.id,
          notes: load.unsureShades.length ? [`Part of ${load.unsureShades.join(", ")} has no shade marked. Check that the boxes match.`] : undefined,
        });
        showStage(!leavesNow ? "loading" : pickup ? "delivered" : "road");
        await refetch();
      } catch (caught) {
        paper?.close();
        const [changed] = await Promise.all([checkPicked(), refetch()]);
        // The load already shows what is left, so the notice says it; else the reason stays by the button.
        setLoadError(changed ? "" : errorText(caught));
      }
    });
  };

  const tick = (slips: any[], on: boolean) => setTicked((now) => {
    const next = { ...now };
    for (const slip of slips) { if (on) next[slip.id] = slip; else delete next[slip.id]; }
    return next;
  });
  const onSlip = (kind: SlipAction, slips: any[], trip: any) => {
    const names = slips.map((slip) => slip.challanNumber).join(", ");
    if (kind === "left") return void act(`left-${trip.key}`, async () => { await markLeft({ variables: { ids: slips.map((slip) => slip.id) } }); return { text: `${trip.vehicleNumber || "The vehicle"} is on the road with ${plural(slips.length, "slip")}.` }; });
    if (kind === "again") return void act(`again-${slips[0].id}`, async () => { await markLeft({ variables: { ids: slips.map((slip) => slip.id) } }); return { text: `${names} is on the road again.` }; });
    setProblem("");
    setDialog({ kind, slips, trip });
  };

  const download = async () => {
    setExporting(true); setProblem("");
    try {
      const file = (await client.query({ query: DESK_LIST, variables: { ...filterVariables, stage }, fetchPolicy: "network-only", errorPolicy: "none" })).data.dispatchDeskList;
      // A cell that starts like a formula is kept as text in Excel.
      const cell = (value: unknown) => { const text = String(value ?? ""); return `"${(/^\s*[=+\-@]|^[\t\r\n]/.test(text) && typeof value !== "number" ? `'${text}` : text).replace(/"/g, '""')}"`; };
      const csv = [file.columns, ...file.rows].map((row: unknown[]) => row.map(cell).join(",")).join("\r\n");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
      link.download = `dispatch-${stage}-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch (caught) { setProblem(`The list was not downloaded. ${errorText(caught)}`); } finally { setExporting(false); }
  };

  if (error && isAccessRefused(error) && !desk) return <NoAccessState area="dispatch" pageTitle="Dispatch" />;

  const firstLoad = loading && !desk;
  const waitingForStage = Boolean(desk) && !current && !error;
  const activeCount = FILTER_KEYS.filter((name) => name !== "search" && name !== "order" && filters[name] && (stage === "ready" || !["godown", "complete"].includes(name)) && !(name === "days" && stage === "delivered")).length;
  const anyFilter = FILTER_KEYS.some((name) => filters[name]);
  const clearAll = () => { setSearchText(""); go(Object.fromEntries([...FILTER_KEYS, "page"].map((name) => [name, ""]))); };
  const tickedSlips = Object.values(ticked);
  const itemCount = orders.reduce((sum, entry) => sum + Object.keys(entry.lines).length, 0);
  const loadPanel = (pinned: boolean) => (
    <LoadPanel
      pinned={pinned}
      picked={picked} transport={transport} leavesNow={leavesNow} busy={busy.isBusy("make")} error={loadError}
      seesCost={seesCost} moneyRule={moneyRule} money={money} onMoney={(id, draft) => setMoney((now) => ({ ...now, [id]: draft }))}
      onTransport={setTransport} onLeavesNow={setLeavesNow} onMake={make} onMove={(customerId, by) => setPicked((now) => moveStop(now, customerId, by))}
      onRemove={(id) => setPicked((now) => { const next = { ...now }; delete next[id]; return next; })}
    />
  );

  return (
    <div className={cn("stack-4", (orders.length && !wide) || tickedSlips.length ? "pb-32" : "pb-10")}>
      <PageHeader
        title="Dispatch"
        description={<span className="hidden sm:inline">{canAct || !mounted ? "Tick what is going, fill one vehicle, print every slip together." : "What is here to send, what is on the road, and what was delivered."}</span>}
        actions={<Button variant="outline" className="hidden h-11 sm:inline-flex" loading={exporting} disabled={!desk} onClick={() => void download()}><Download className="mr-2 h-4 w-4" aria-hidden="true" />Download list</Button>}
      />

      {draft.restored && canAct ? <DraftBanner what={`A load for ${plural(pickedOrders(draft.restored.picked).length, "order")} was ticked, but its slips were not made.`} savedAt={draft.savedAt} onRestore={restore} onDiscard={draft.clear} /> : null}

      <StageBar stage={stage} counts={counts} onSelect={showStage} />

      {notice ? <NoticeBar notice={notice} seesTrips={seesTrips} onClose={() => setNotice(null)} /> : null}
      {problem ? (
        <div role="alert" className="flex items-start gap-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] py-1.5 pl-4 pr-1.5 text-sm font-medium text-[var(--danger-fg)]">
          <AlertTriangle className="mt-3 h-4 w-4 shrink-0" aria-hidden="true" /><p className="flex-1 py-2.5">{problem}</p><CloseButton onClick={() => setProblem("")} />
        </div>
      ) : null}
      {error && desk ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative block min-w-0 flex-[1_1_12rem] lg:flex-[1_1_9.5rem]">
          <span className="sr-only">Search customer, order, item, slip or vehicle</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" />
          <Input type="search" className="h-11 pl-10" value={searchText} placeholder="Customer, order, item, slip or vehicle" onChange={(event) => setSearchText(event.target.value)} />
        </label>
        <Button variant="outline" className="h-11 lg:hidden" onClick={() => setSheet("filters")}><SlidersHorizontal className="mr-2 h-4 w-4" aria-hidden="true" />Filter{activeCount ? ` (${activeCount})` : ""}</Button>
        <div className="hidden lg:contents"><FilterControls filters={filters} choices={choices} stage={stage} seesMoney={!dispatch} onChange={setFilter} /></div>
        {anyFilter ? <Button variant="link" className="hidden h-11 px-2 lg:inline-flex" onClick={clearAll}>Clear all</Button> : null}
      </div>
      {filters.order ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-[var(--ink-2)]">Showing one order only{rows[0]?.orderNumber || rows[0]?.slips?.[0]?.orderNumber ? `: ${rows[0].orderNumber || rows[0].slips[0].orderNumber}` : ""}.
          <Button variant="link" className="h-11 px-1" onClick={() => setFilter({ order: "" })}>Show every order</Button>
        </p>
      ) : null}

      <div className={cn(stage === "ready" && canAct && "xl:grid xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-start xl:gap-5")}>
        <section aria-label={STAGES.find((row) => row.id === stage)?.label} aria-busy={firstLoad || waitingForStage} className="min-w-0 stack-3">
          {firstLoad || waitingForStage ? (
            <div role="status" aria-label="Loading" className="stack-3"><Skeleton className="h-40 w-full rounded-xl" /><Skeleton className="h-40 w-full rounded-xl" /><Skeleton className="h-40 w-full rounded-xl" /></div>
          ) : error && !desk ? (
            <EmptyState icon={AlertTriangle} title="Dispatch did not load" description="Check the connection and try again." action={<Button variant="outline" className="h-11" onClick={() => refetch()}>Try again</Button>} />
          ) : !rows.length ? (
            <NothingHere stage={stage} filtered={anyFilter} counts={counts} onStage={showStage} onClear={clearAll} />
          ) : (
            <>
              {stage === "ready" ? <BarKey /> : null}
              {stage === "ready" ? rows.map((order: DeskOrder) => (
                <ReadyOrder key={order.salesOrderId} order={order} picked={picked} rules={rules} onChange={(change) => { setLoadError(""); setPicked(change); }} onSwap={(owner, line) => setDialog({ kind: "swap", order: owner, line })} />
              )) : stage === "waiting" ? <WaitingList rows={rows} />
                : stage === "delivered" ? <DeliveredList rows={rows} ticked={ticked} onTick={tick} />
                  : <TripsList stage={stage} trips={rows} ticked={ticked} onTick={tick} onAction={onSlip} canAct={canAct} seesTrips={seesTrips} busyKey={busy.busyKey} />}
              {desk.total > desk.pageSize ? (
                <Pager page={desk.page} pageSize={desk.pageSize} total={desk.total} itemLabel={stage === "ready" ? "orders" : stage === "waiting" ? "items" : stage === "delivered" ? "slips" : "vehicles"}
                  onPageChange={(next) => { go({ page: next > 1 ? String(next) : "" }); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
              ) : null}
              <Button variant="link" className="h-11 px-1 sm:hidden" loading={exporting} onClick={() => void download()}><Download className="mr-2 h-4 w-4" aria-hidden="true" />Download list</Button>
            </>
          )}
        </section>
        {stage === "ready" && canAct ? (
          <SideLoad>{loadPanel(true)}</SideLoad>
        ) : null}
      </div>

      {/* Below 1280 px the load is a bar that opens the same form; on other stages it says goods are still ticked. */}
      {orders.length && canAct && !tickedSlips.length && (!wide || stage !== "ready") ? (
        <BottomBar label="This load">
          <p className="min-w-0 flex-1 text-sm font-semibold">{plural(orders.length, "order")}, {plural(itemCount, "item")} ticked</p>
          <Button className="h-11" onClick={() => { if (wide) showStage("ready"); else setSheet("load"); }}>{wide ? "Back to this load" : "Open this load"}</Button>
        </BottomBar>
      ) : null}
      {tickedSlips.length ? (
        <SlipBar
          stage={stage} slips={tickedSlips} canAct={canAct} busyKey={busy.busyKey} onClear={() => setTicked({})}
          onLeft={() => void act("bulk-left", async () => { await markLeft({ variables: { ids: tickedSlips.map((slip) => slip.id) } }); return { text: `${plural(tickedSlips.length, "slip")} marked as left.` }; })}
          onDeliver={() => { setProblem(""); setDialog({ kind: "deliver", slips: tickedSlips }); }}
        />
      ) : null}

      <Dialog open={sheet === "load"} onOpenChange={(open) => { if (!open && !busy.isBusy("make")) setSheet(null); }} dismissOnOverlay={false}>
        <DialogContent showClose className="h-fit max-w-lg self-end sm:self-center"><DialogHeader><DialogTitle>This load</DialogTitle></DialogHeader>{loadPanel(false)}</DialogContent>
      </Dialog>
      <Dialog open={sheet === "filters"} onOpenChange={(open) => { if (!open) setSheet(null); }}>
        <DialogContent showClose className="h-fit max-w-lg self-end sm:self-center">
          <DialogHeader><DialogTitle>Filter</DialogTitle></DialogHeader>
          <div className="grid gap-3"><FilterControls filters={filters} choices={choices} stage={stage} seesMoney={!dispatch} onChange={setFilter} stacked /></div>
          <DialogFooter>{activeCount ? <Button variant="outline" className="h-11" onClick={clearAll}>Clear all</Button> : null}<Button className="h-11" onClick={() => setSheet(null)}>Show {counts ? plural(counts[stage], stage === "ready" ? "order" : stage === "waiting" ? "item" : "slip") : "list"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      {dialog?.kind === "cancel" || dialog?.kind === "failed" ? <ReasonDialog kind={dialog.kind} slip={dialog.slips[0]} onClose={() => setDialog(null)} onDone={(text) => void done({ text })} /> : null}
      {dialog?.kind === "part" ? <PartDeliveryDialog slip={dialog.slips[0]} moneyRule={moneyRule} onClose={() => setDialog(null)} onDone={(text) => void done({ text })} /> : null}
      {dialog?.kind === "handover" || dialog?.kind === "deliver" ? <CloseSlipsDialog slips={dialog.slips} handover={dialog.kind === "handover"} moneyRule={moneyRule} onClose={() => setDialog(null)} onDone={(text) => void done({ text })} /> : null}
      {dialog?.kind === "transport" ? <TransportDialog trip={dialog.trip} seesCost={seesCost} onClose={() => setDialog(null)} onDone={(text) => void done({ text, print: dialog.slips.map((slip: any) => slip.id) })} /> : null}
      {dialog?.kind === "swap" ? <SwapDialog order={dialog.order} line={dialog.line} picked={picked[dialog.order.salesOrderId]?.lines[dialog.line.id]} onClose={() => setDialog(null)} onDone={(text) => void done({ text })} /> : null}
    </div>
  );
}

/** The load beside the list. It is only as tall as the space left below it, so its last step is always in sight. */
function SideLoad({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    const fit = () => { if (box.current) box.current.style.maxHeight = `${Math.max(340, window.innerHeight - Math.max(80, box.current.getBoundingClientRect().top) - 16)}px`; };
    fit();
    window.addEventListener("scroll", fit, { passive: true });
    window.addEventListener("resize", fit);
    // A message above the list pushes the box down without a scroll or a new window size.
    const watch = new ResizeObserver(fit);
    watch.observe(document.body);
    return () => { window.removeEventListener("scroll", fit); window.removeEventListener("resize", fit); watch.disconnect(); };
  }, []);
  return (
    <aside ref={box} aria-label="This load" className="sticky top-20 hidden flex-col overflow-clip rounded-xl border border-[var(--line-strong)] bg-[var(--surface)] shadow-[var(--sh-md)] xl:flex">
      <h2 className="px-4 pb-3 pt-4 text-lg font-semibold leading-6 text-[var(--ink)]">This load</h2>
      {children}
    </aside>
  );
}

function CloseButton({ onClick }: { onClick: () => void }) {
  return <button type="button" aria-label="Close message" onClick={onClick} className="grid h-11 w-11 shrink-0 place-items-center rounded-md hover:bg-black/5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)] dark:hover:bg-white/10"><X className="h-4 w-4" aria-hidden="true" /></button>;
}

function NoticeBar({ notice, seesTrips, onClose }: { notice: Notice; seesTrips: boolean; onClose: () => void }) {
  return (
    <div role="status" className={cn("flex flex-wrap items-start gap-x-3 rounded-lg border py-1.5 pl-4 pr-1.5 text-sm", notice.warning ? "border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--warning-fg)]" : "border-[var(--success-border)] bg-[var(--success-bg)] text-[var(--success-fg)]")}>
      {notice.warning ? <AlertTriangle className="mt-3 h-4 w-4 shrink-0" aria-hidden="true" /> : <Check className="mt-3 h-4 w-4 shrink-0" aria-hidden="true" />}
      <div className="min-w-0 flex-[1_1_12rem] py-2.5"><p className="font-semibold [overflow-wrap:anywhere]">{notice.text}</p>{notice.notes?.map((note) => <p key={note} className="mt-1 text-[var(--ink-2)]">{note}</p>)}</div>
      {notice.loadId ? <Button asChild variant="outline" className="h-11 shrink-0"><a href={tripSheetUrl(notice.loadId)} target="_blank" rel="noreferrer">Print trip sheet</a></Button> : null}
      {notice.loadId && seesTrips ? <Button asChild variant="link" className="h-11 shrink-0 px-2"><Link href={tripHref(notice.loadId)}>Open the trip</Link></Button> : null}
      {notice.print ? <Button asChild variant="outline" className="h-11 shrink-0"><a href={slipsUrl(notice.print)} target="_blank" rel="noreferrer">{notice.print.length > 1 ? "Print slips" : "Print slip"}</a></Button> : null}
      <CloseButton onClick={onClose} />
    </div>
  );
}

/** The road from godown to customer: five steps, left to right, each with its count. */
function StageBar({ stage, counts, onSelect }: { stage: Stage; counts?: Record<Stage, number>; onSelect: (stage: Stage) => void }) {
  const active = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = row.current; const button = active.current;
    if (box && button && box.scrollWidth > box.clientWidth) box.scrollTo({ left: button.offsetLeft - 16, behavior: "smooth" });
  }, [stage]);
  return (
    <div ref={row} role="group" aria-label="Where the goods are" className="relative flex snap-x overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface)] [scrollbar-width:none] md:grid md:grid-cols-5 [&::-webkit-scrollbar]:hidden">
      {STAGES.map((item) => {
        const on = item.id === stage;
        return (
          <button key={item.id} ref={on ? active : undefined} type="button" aria-pressed={on} onClick={() => onSelect(item.id)}
            className={cn("relative flex min-w-[8.75rem] snap-start flex-col items-start border-r border-[var(--line)] px-4 pb-3.5 pt-3 text-left last:border-r-0 focus-visible:z-10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)] md:min-w-0", on ? "bg-[var(--brand-50)]" : "hover:bg-[var(--bg-soft)]")}>
            <span className={cn("block text-[22px] font-bold leading-7 tabular-nums", on ? "text-[var(--brand-700)]" : "text-[var(--ink)]")}>{counts ? counts[item.id].toLocaleString("en-IN") : <span className="text-[var(--ink-5)]">…</span>}</span>
            <span className={cn("block text-sm font-semibold leading-5", on ? "text-[var(--brand-700)]" : "text-[var(--ink-2)]")}>{item.label}</span>
            <span className="hidden text-[13px] leading-[1.35] text-[var(--ink-3)] sm:block">{item.sub}</span>
            {on ? <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[3px] bg-[var(--brand-600)]" /> : null}
          </button>
        );
      })}
    </div>
  );
}

function FilterControls({ filters, choices, stage, seesMoney, onChange, stacked }: { filters: Filters; choices: any; stage: Stage; seesMoney: boolean; onChange: (patch: Partial<Filters>) => void; stacked?: boolean }) {
  const pick = (name: keyof Filters, label: string, every: string, options: Array<[string, string]>) => {
    const select = (
      <Select aria-label={stacked ? undefined : label} id={stacked ? `filter-${name}` : undefined} className={cn("h-11", !stacked && "w-auto max-w-[9.75rem]", filters[name] && "border-[var(--brand-600)] font-semibold")} value={filters[name]} onChange={(event) => onChange({ [name]: event.target.value })}>
        <option value="">{every}</option>
        {filters[name] && !options.some(([value]) => value === filters[name]) ? <option value={filters[name]}>{filters[name]}</option> : null}
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </Select>
    );
    return stacked ? <div key={name} className="stack-1.5"><label htmlFor={`filter-${name}`} className="mp-field-label">{label}</label>{select}</div> : <span key={name}>{select}</span>;
  };
  const chip = (name: "due" | "complete", label: string) => (
    <button key={name} type="button" aria-pressed={filters[name] === "yes"} onClick={() => onChange({ [name]: filters[name] === "yes" ? "" : "yes" })}
      className={cn("min-h-11 rounded-full border px-4 text-sm font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]", filters[name] === "yes" ? "border-[var(--brand-600)] bg-[var(--brand-50)] font-semibold text-[var(--brand-700)]" : "border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[var(--input-border-hover)]")}>{label}</button>
  );
  const since = stage === "ready" ? "Here" : stage === "waiting" ? "Waiting" : "Made";
  return (
    <>
      {pick("owner", "Salesperson", "All salespeople", choices.salespeople.map((row: any) => [row.id, row.name]))}
      {pick("area", "Area", "All areas", choices.areas.map((name: string) => [name, name]))}
      {pick("goods", "Goods", "All goods", choices.goods.map((name: string) => [name, name]))}
      {stage === "ready" && choices.godowns.length > 1 ? pick("godown", "Godown", "All godowns", choices.godowns.map((row: any) => [row.id, row.name])) : null}
      {stage !== "delivered" ? pick("days", "How long", "Any time", DAYS.map((days) => [days, `${since} ${days}+ days`])) : null}
      <div className="flex flex-wrap gap-2">
        {seesMoney ? chip("due", "Money due") : null}
        {stage === "ready" ? chip("complete", "Complete orders") : null}
      </div>
    </>
  );
}

function NothingHere({ stage, filtered, counts, onStage, onClear }: { stage: Stage; filtered: boolean; counts?: Record<Stage, number>; onStage: (stage: Stage) => void; onClear: () => void }) {
  const elsewhere = filtered && counts ? STAGES.filter((row) => row.id !== stage && counts[row.id] > 0) : [];
  const text: Record<Stage, [string, string]> = {
    waiting: ["Nothing is waiting for goods", "Everything ordered is here or already sent."],
    ready: ["Nothing is ready to send", "Orders show here as soon as their goods reach the godown."],
    loading: ["Nothing is loading", "Make a slip under Ready to send. It stays here until the vehicle leaves."],
    road: ["Nothing is on the road", "Slips show here once their vehicle has left."],
    delivered: ["No deliveries yet", "Slips show here once the signed copy is back."],
  };
  const icon = stage === "delivered" ? CheckCircle2 : stage === "ready" || stage === "waiting" ? PackageOpen : Truck;
  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)]">
      <EmptyState icon={icon} title={filtered ? "Nothing here matches" : text[stage][0]} description={filtered ? (elsewhere.length ? "The same search and filters find:" : "Clear a filter to see more.") : text[stage][1]}
        action={filtered ? (
          <>
            {elsewhere.map((row) => <Button key={row.id} variant="outline" className="h-11" onClick={() => onStage(row.id)}>{counts![row.id].toLocaleString("en-IN")} under {row.label}</Button>)}
            <Button variant="link" className="h-11" onClick={onClear}>Clear search and filters</Button>
          </>
        ) : stage !== "ready" ? <Button variant="outline" className="h-11" onClick={() => onStage("ready")}>Go to Ready to send</Button> : null} />
    </div>
  );
}

function BottomBar({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div role="region" aria-label={label} className="pointer-events-auto mx-auto flex max-w-full flex-wrap sm:w-fit items-center gap-x-4 gap-y-1 rounded-xl bg-[var(--ink)] py-2 pl-4 pr-2 text-[var(--surface)] sm:pl-5 shadow-[var(--sh-xl)]">{children}</div>
    </div>
  );
}

function SlipBar({ stage, slips, canAct, busyKey, onClear, onLeft, onDeliver }: { stage: Stage; slips: any[]; canAct: boolean; busyKey: string | null; onClear: () => void; onLeft: () => void; onDeliver: () => void }) {
  const failed = slips.some((slip) => slip.status === "failed_delivery");
  const pickup = slips.some((slip) => slip.pickup);
  const light = "text-[var(--surface)] hover:bg-white/10 hover:text-[var(--surface)] dark:hover:bg-black/10";
  return (
    <BottomBar label="Ticked slips">
      <p className="text-sm font-semibold" aria-live="polite">{plural(slips.length, "slip")} ticked</p>
      <Button asChild variant="ghost" className={cn("h-11", light)}><a href={slipsUrl(slips.map((slip) => slip.id))} target="_blank" rel="noreferrer">Print</a></Button>
      <button type="button" aria-label="Untick all" onClick={onClear} className={cn("ml-auto grid h-11 w-11 place-items-center sm:order-last sm:ml-0 rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--surface)]", light)}><X className="h-4 w-4" aria-hidden="true" /></button>
      {canAct && stage === "loading" ? (pickup ? <span className="text-[13px]">Use Handed over for a pickup.</span> : <Button className="h-11 w-full sm:w-auto" loading={busyKey === "bulk-left"} disabled={Boolean(busyKey)} onClick={onLeft}>Vehicle has left</Button>) : null}
      {canAct && stage === "road" ? (failed ? <span className="max-w-[16rem] text-[13px]">One of these failed. Send it again before marking it delivered.</span> : <Button variant="success" className="h-11 w-full sm:w-auto" disabled={Boolean(busyKey)} onClick={onDeliver}>Mark delivered</Button>) : null}
    </BottomBar>
  );
}
