"use client";

import { uploadDeliveryProof } from '@/lib/image-upload';
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { gql, useMutation, useQuery } from "@apollo/client";
import {
  AlertTriangle,
  ArrowDownToLine,
  Camera,
  Check,
  CheckCircle2,
  FileText,
  LayoutGrid,
  ListChecks,
  MapPin,
  Package,
  PackageOpen,
  Pencil,
  Printer,
  RotateCcw,
  Search,
  Truck,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Pager } from "@/components/ui/pager";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { EmptyState } from "@/components/ui/empty-state";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { QueryErrorBanner } from "@/components/query-state";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { useBusyAction } from "@/hooks/use-busy-action";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { cn } from "@/lib/utils";
import { ChallanReasonDialog, TransportDialog, UPDATE_CHALLAN_TRANSPORT, transportFromChallan } from "./challan-actions";

const BOARD = gql`
  query DispatchBoard($tab: String, $search: String, $ownerId: String, $page: Float, $pageSize: Float) {
    dispatchBoard(tab: $tab, search: $search, ownerId: $ownerId, page: $page, pageSize: $pageSize)
  }
`;
const ME = gql`query DispatchBoardMe { me { id role effectivePermissions } }`;
const MAKE_SLIP = gql`mutation MakeDispatchSlip($input: MakeDispatchSlipInput!) { makeDispatchSlip(input: $input) }`;
const SET_STATUS = gql`mutation DispatchBoardStatus($id: ID!, $status: String!) { updateChallanStatus(id: $id, status: $status) { id status } }`;
const CONFIRM_DELIVERY = gql`mutation DispatchBoardDeliver($id: ID!, $input: ConfirmDeliveryInput!) { confirmDelivery(id: $id, input: $input) }`;

type Tab = "ready" | "out" | "delivered";
const PAGE_SIZE: Record<Tab, number> = { ready: 10, out: 10, delivered: 20 };
const REGISTER_ROLES = ["admin", "owner", "sales_manager", "inventory_manager"];

const TABS: Array<{ id: Tab; label: string; sub: string; icon: typeof Package }> = [
  { id: "ready", label: "Ready to dispatch", sub: "Arrived, waiting for a slip", icon: Package },
  { id: "out", label: "Out for delivery", sub: "Waiting for signed challans", icon: Truck },
  { id: "delivered", label: "Delivered", sub: "Done, challans received", icon: CheckCircle2 },
];

function errorText(error: any) {
  const messages = (error?.graphQLErrors || []).map((item: any) => item.message).filter(Boolean);
  return messages.length ? messages.join(" ") : error?.message || "Something went wrong. Try again.";
}

function dayText(value?: string | null, withTime = false) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(date)) / 86400000);
  const time = date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (days === 0) return withTime ? `today ${time}` : "today";
  if (days === 1) return "yesterday";
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

function initials(name?: string | null) {
  return String(name || "?").trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "?";
}

function SalespersonBadge({ name }: { name?: string | null }) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[var(--brand-50)] pl-1 pr-2.5 text-xs font-semibold text-[var(--brand-700)]">
      <span aria-hidden="true" className="grid h-5 w-5 place-items-center rounded-full bg-[var(--brand-700)] text-[10px] font-bold text-white dark:text-[var(--bg)]">{initials(name)}</span>
      Order of {name || "unknown"}
    </span>
  );
}

function Chip({ icon: Icon, tone = "neutral", children }: { icon?: typeof Package; tone?: "neutral" | "info" | "warning" | "success"; children: React.ReactNode }) {
  const tones = {
    neutral: "bg-[var(--bg-soft)] text-[var(--ink-2)]",
    info: "bg-[var(--info-bg)] text-[var(--info-fg)]",
    warning: "bg-[var(--warning-bg)] text-[var(--warning-fg)]",
    success: "bg-[var(--success-bg)] text-[var(--success-fg)]",
  };
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-semibold", tones[tone])}>
      {Icon ? <Icon className="h-3.5 w-3.5" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

const SLIP_STATUS: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: "Loading at godown", tone: "neutral" },
  dispatched: { label: "On the road", tone: "info" },
  failed_delivery: { label: "Delivery failed", tone: "danger" },
  delivered: { label: "Delivered", tone: "success" },
};

export default function DispatchBoard({ initialSearch = "" }: { initialSearch?: string }) {
  useDocumentTitle("Dispatch");
  const [tab, setTab] = useState<Tab>("ready");
  const [search, setSearch] = useState(initialSearch);
  const [ownerId, setOwnerId] = useState("");
  const [pages, setPages] = useState<Record<Tab, number>>({ ready: 1, out: 1, delivered: 1 });
  const [notice, setNotice] = useState("");
  const [slipFor, setSlipFor] = useState<any | null>(null);
  const [transportFor, setTransportFor] = useState<any | null>(null);
  const [reasonFor, setReasonFor] = useState<{ challan: any; kind: "cancel" | "failed" } | null>(null);
  const [actionError, setActionError] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), 300);
  const busy = useBusyAction();

  useEffect(() => { setPages({ ready: 1, out: 1, delivered: 1 }); }, [debouncedSearch, ownerId]);

  const { data: meData } = useQuery(ME, { fetchPolicy: "cache-first", errorPolicy: "ignore" });
  // The role is known only in the browser: show the register link after mount so server and client HTML match.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  // Making slips and marking deliveries needs the Dispatch right. Others read the board and print slips.
  const canAct = (meData?.me?.effectivePermissions || []).includes("dispatch.manage");
  // The register works with pick lists, so it also needs the Dispatch right.
  const canSeeRegister = mounted && REGISTER_ROLES.includes(String(meData?.me?.role || "")) && canAct;
  const { data, previousData, error, loading, refetch } = useQuery(BOARD, {
    variables: { tab, search: debouncedSearch || undefined, ownerId: ownerId || undefined, page: pages[tab], pageSize: PAGE_SIZE[tab] },
    fetchPolicy: "cache-and-network",
    notifyOnNetworkStatusChange: true,
  });
  const board = (data || previousData)?.dispatchBoard;
  const showingTab: Tab = board?.tab || tab;
  const rows: any[] = board && showingTab === tab ? board.rows || [] : [];
  const counts = board?.counts || { ready: 0, out: 0, delivered: 0 };
  const salespeople: Array<{ id: string; name: string }> = board?.salespeople || [];

  const [makeSlip] = useMutation(MAKE_SLIP);
  const [setStatus] = useMutation(SET_STATUS);
  const [confirmDelivery] = useMutation(CONFIRM_DELIVERY);
  const [updateTransport] = useMutation(UPDATE_CHALLAN_TRANSPORT);

  const done = async (message: string) => {
    setActionError("");
    setNotice(message);
    await refetch();
  };
  const act = (key: string, fn: () => Promise<unknown>) => busy.run(key, async () => {
    setActionError("");
    try { await fn(); } catch (caught) { setActionError(errorText(caught)); }
  });

  if (error && isAccessRefused(error) && !board) return <NoAccessState area="dispatch" pageTitle="Dispatch" />;

  const firstLoad = loading && !board;
  const switching = loading && board && (showingTab !== tab || board.page !== pages[tab]);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <span aria-hidden="true" className="grid h-12 w-12 place-items-center rounded-xl bg-[var(--brand-50)] text-[var(--brand-700)]">
            <Truck className="h-6 w-6" />
          </span>
          <div>
            <h1 className="mp-page-title">Dispatch</h1>
            <p className="mt-0.5 text-sm text-[var(--ink-3)]">What has arrived, whose order it is, and what is out for delivery.</p>
          </div>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <label className="relative block min-w-0 flex-1 sm:w-80 sm:flex-none">
            <span className="sr-only">Search customer, product, order, slip or vehicle</span>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search customer, product, order, slip" className="h-11 pl-10" />
          </label>
          {canSeeRegister ? (
            <Button asChild variant="outline" className="h-11">
              <Link href="/dashboard/dispatch?view=register"><ListChecks className="mr-2 h-4 w-4" aria-hidden="true" />Full register</Link>
            </Button>
          ) : null}
        </div>
      </header>

      <nav aria-label="Dispatch steps" className="grid grid-cols-3 gap-2 sm:gap-2.5">
        {TABS.map(({ id, label, sub, icon: Icon }) => {
          const on = tab === id;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              onClick={() => { setTab(id); setActionError(""); }}
              className={cn(
                "flex min-h-[72px] flex-col items-start justify-between gap-1.5 rounded-2xl border p-3 text-left transition-colors sm:flex-row sm:items-center sm:gap-3 sm:px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                on ? "border-[var(--ink)] bg-[var(--ink)] text-[var(--surface)]" : "border-[var(--line)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--line-strong)]",
              )}
            >
              <span aria-hidden="true" className={cn("hidden h-10 w-10 flex-none place-items-center rounded-xl sm:grid", on ? "bg-white/15" : "bg-[var(--bg-soft)] text-[var(--ink-2)]")}>
                <Icon className="h-5 w-5" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-[13px] font-semibold leading-tight sm:text-[15px]">{label}</span>
                <span className={cn("hidden text-xs sm:block", on ? "opacity-80" : "text-[var(--ink-4)]")}>{sub}</span>
              </span>
              <span className={cn("grid h-7 min-w-7 place-items-center rounded-full px-2 text-sm font-bold tabular-nums sm:h-8 sm:min-w-8 sm:text-[15px]", on ? "bg-[var(--surface)] text-[var(--ink)]" : "bg-[var(--brand-50)] text-[var(--brand-700)]")}>
                {firstLoad ? "…" : Number(counts[id] || 0).toLocaleString("en-IN")}
              </span>
            </button>
          );
        })}
      </nav>

      {salespeople.length ? (
        <div className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0" role="group" aria-label="Salesperson">
          <span className="mr-1 shrink-0 text-xs font-semibold uppercase tracking-wider text-[var(--ink-4)]">Salesperson</span>
          {[{ id: "", name: "Everyone" }, ...salespeople].map((person) => {
            const on = ownerId === person.id;
            return (
              <button
                key={person.id || "all"}
                type="button"
                aria-pressed={on}
                onClick={() => setOwnerId(person.id)}
                className={cn(
                  "inline-flex min-h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-full border py-1 pl-1 pr-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]",
                  on ? "border-[var(--brand-200,#e8b4b0)] bg-[var(--brand-50)] text-[var(--brand-700)]" : "border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)] hover:bg-[var(--bg-soft)]",
                )}
              >
                <span aria-hidden="true" className={cn("grid h-7 w-7 place-items-center rounded-full text-[11px] font-bold", on ? "bg-[var(--brand-700)] text-white dark:text-[var(--bg)]" : "bg-[var(--bg-soft)] text-[var(--ink-3)]")}>
                  {person.id ? initials(person.name) : <LayoutGrid className="h-3.5 w-3.5" />}
                </span>
                {person.name}
              </button>
            );
          })}
        </div>
      ) : null}

      {notice ? (
        <div role="status" className="flex items-center gap-3 rounded-xl border border-[var(--success-border,#a6e3bf)] bg-[var(--success-bg)] px-4 py-3 text-sm font-medium text-[var(--success-fg)]">
          <Check className="h-4 w-4 flex-none" aria-hidden="true" />
          <span className="flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice("")} aria-label="Close message" className="grid h-8 w-8 place-items-center rounded-md hover:bg-black/5">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {actionError ? (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-[var(--danger-border,#f5c2bd)] bg-[var(--danger-bg)] px-4 py-3 text-sm font-medium text-[var(--danger-fg)]">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" />
          <span className="flex-1">{actionError}</span>
          <button type="button" onClick={() => setActionError("")} aria-label="Close message" className="grid h-8 w-8 place-items-center rounded-md hover:bg-black/5">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {error && board ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}

      <section aria-label={TABS.find((item) => item.id === tab)?.label} aria-busy={Boolean(firstLoad || switching)} className={cn("flex flex-col gap-3 transition-opacity", switching && "opacity-60")}>
        {firstLoad || (switching && !rows.length) ? (
          <div className="flex flex-col gap-3" role="status" aria-label="Loading">
            <Skeleton className="h-36 w-full rounded-2xl" />
            <Skeleton className="h-36 w-full rounded-2xl" />
            <Skeleton className="h-36 w-full rounded-2xl" />
          </div>
        ) : error && !board ? (
          <EmptyState icon={AlertTriangle} title="Could not load dispatch" description="Check your connection and try again." action={<Button variant="outline" onClick={() => refetch()}>Try again</Button>} />
        ) : !rows.length ? (
          <EmptyState
            icon={tab === "ready" ? PackageOpen : tab === "out" ? Truck : CheckCircle2}
            title={tab === "ready" ? "Nothing waiting to go out" : tab === "out" ? "Nothing is out for delivery" : "No deliveries yet"}
            description={debouncedSearch || ownerId ? "Try another salesperson or clear the search." : tab === "ready" ? "Orders show here as soon as their goods arrive in the godown." : undefined}
          />
        ) : tab === "ready" ? (
          rows.map((order) => <ReadyCard key={order.salesOrderId} order={order} canAct={canAct} onMakeSlip={() => { setActionError(""); setSlipFor(order); }} />)
        ) : tab === "out" ? (
          rows.map((slip) => (
            <OutCard
              key={slip.id}
              slip={slip}
              canAct={canAct}
              busyKey={busy.busyKey}
              onLeft={() => act(`left-${slip.id}`, async () => { await setStatus({ variables: { id: slip.id, status: "dispatched" } }); await done(`${slip.challanNumber} is on the road.`); })}
              onEditTransport={() => setTransportFor(slip)}
              onCancel={() => setReasonFor({ challan: slip, kind: "cancel" })}
              onFailed={() => setReasonFor({ challan: slip, kind: "failed" })}
              onDeliver={(input) => act(`deliver-${slip.id}`, async () => {
                await confirmDelivery({ variables: { id: slip.id, input: { proofType: "signed_challan", partyChallanSigned: true, driverChallanSigned: true, ...input } } });
                await done(`${slip.challanNumber} delivered. Signed challans from the party and the driver are recorded.`);
              })}
            />
          ))
        ) : (
          <DeliveredTable rows={rows} />
        )}
      </section>

      {board && showingTab === tab && board.total > board.pageSize ? (
        <Pager
          page={board.page}
          pageSize={board.pageSize}
          total={board.total}
          itemLabel={tab === "ready" ? "orders" : "slips"}
          onPageChange={(page) => { setPages((current) => ({ ...current, [tab]: page })); window.scrollTo({ top: 0, behavior: "smooth" }); }}
        />
      ) : null}

      <SlipDialog
        order={slipFor}
        onClose={() => setSlipFor(null)}
        onSubmit={async (values) => {
          const result = await makeSlip({ variables: { input: { salesOrderId: slipFor.salesOrderId, ...values } } });
          const slips = result.data?.makeDispatchSlip?.slips || [];
          setSlipFor(null);
          await done(`${slips.map((slip: any) => slip.challanNumber).join(", ") || "Slip"} made for ${slipFor.customer?.name || "the customer"}. ${values.sendNow ? "It is on the road" : "It is loading at the godown"}: see Out for delivery.`);
        }}
      />
      <TransportDialog
        open={Boolean(transportFor)}
        onOpenChange={(open) => { if (!open) setTransportFor(null); }}
        title={`Transport for ${transportFor?.challanNumber || "this slip"}`}
        confirmLabel="Save transport"
        initial={transportFor ? transportFromChallan(transportFor) : undefined}
        busy={busy.isBusy("transport")}
        onSubmit={(values) => act("transport", async () => {
          await updateTransport({ variables: { id: transportFor.id, input: values } });
          setTransportFor(null);
          await done(`Transport saved for ${transportFor.challanNumber}.`);
        })}
      />
      <ChallanReasonDialog
        challan={reasonFor?.challan || null}
        kind={reasonFor?.kind || "cancel"}
        onClose={() => setReasonFor(null)}
        onDone={() => { void done(reasonFor?.kind === "failed" ? `${reasonFor?.challan?.challanNumber} marked as delivery failed.` : `${reasonFor?.challan?.challanNumber} cancelled.`); }}
      />
    </div>
  );
}

function ReadyCard({ order, canAct, onMakeSlip }: { order: any; canAct: boolean; onMakeSlip: () => void }) {
  const place = [order.customer?.city, order.customer?.siteAddress].filter(Boolean)[0];
  return (
    <article className="mp-panel flex flex-col gap-4 rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-[var(--ink)]">{order.customer?.name || "Customer"}</h2>
            <SalespersonBadge name={order.salesperson?.name} />
            {order.deliverComplete ? <Chip icon={AlertTriangle} tone="warning">Deliver complete only</Chip> : null}
          </div>
          <p className="flex flex-wrap items-center gap-x-1.5 text-[13px] text-[var(--ink-3)]">
            {place ? <><MapPin className="h-3.5 w-3.5" aria-hidden="true" /><span>{place}</span><span aria-hidden="true">·</span></> : null}
            <Link href={`/dashboard/orders/${order.salesOrderId}`} className="font-medium text-[var(--brand-700)] hover:underline">{order.orderNumber}</Link>
          </p>
        </div>
        {canAct ? <Button onClick={onMakeSlip} className="h-11 px-5">
          <FileText className="mr-2 h-4 w-4" aria-hidden="true" />
          Make dispatch slip
        </Button> : null}
      </div>
      <ul className="overflow-hidden rounded-xl border border-[var(--line)]">
        {order.lines.map((line: any) => (
          <li key={line.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--line)] bg-[var(--bg-soft)]/60 px-3.5 py-3 last:border-b-0">
            <span aria-hidden="true" className="grid h-9 w-9 flex-none place-items-center rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--ink-3)]">
              <LayoutGrid className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-[1_1_220px]">
              <p className="truncate text-[15px] font-semibold text-[var(--ink)]">{line.name}</p>
              <p className="truncate text-xs text-[var(--ink-4)]">{[line.finish, line.brand, line.specialOrder ? "Special order" : null].filter(Boolean).join(" · ") || line.sku}</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {line.arrivedAt ? <Chip icon={ArrowDownToLine} tone="info">Arrived {dayText(line.arrivedAt, true)}</Chip> : null}
              {line.places?.length ? <Chip icon={MapPin}>{line.places.join(", ")}</Chip> : null}
              {line.stillToCome ? <Chip tone="warning">Part · {line.stillToCome}</Chip> : null}
            </div>
            <span className="ml-auto min-w-24 text-right text-xl font-bold tabular-nums text-[var(--ink)]">{line.quantityText}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}

function OutCard({
  slip, canAct, busyKey, onLeft, onEditTransport, onCancel, onFailed, onDeliver,
}: {
  slip: any;
  canAct: boolean;
  busyKey: string | null;
  onLeft: () => void;
  onEditTransport: () => void;
  onCancel: () => void;
  onFailed: () => void;
  onDeliver: (input: { proofUrl?: string }) => void;
}) {
  const [party, setParty] = useState(false);
  const [driver, setDriver] = useState(false);
  const [photoUrl, setPhotoUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const status = SLIP_STATUS[slip.status] || SLIP_STATUS.dispatched;
  const driverText = [slip.driverName, slip.driverPhone].filter(Boolean).join(" · ");
  const items = (slip.items || []).map((item: any) => `${item.name} · ${item.quantityText}`).join(", ");
  const deliverBusy = busyKey === `deliver-${slip.id}`;

  const upload = async (file?: File) => {
    if (!file) return;
    setUploading(true);
    setUploadError("");
    try {
      setPhotoUrl(await uploadDeliveryProof(file));
    } catch (caught: any) {
      setUploadError(caught?.message || "Photo upload failed");
    } finally {
      setUploading(false);
    }
  };

  return (
    <article className="mp-panel flex flex-col gap-4 rounded-2xl p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13px] font-bold tabular-nums text-[var(--brand-700)]">{slip.challanNumber}</span>
            <StatusPill tone={status.tone}>{status.label}</StatusPill>
            <span className="text-xs text-[var(--ink-4)]">Made {dayText(slip.createdAt, true)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold text-[var(--ink)]">{slip.customer?.name || "Customer"}</h2>
            <SalespersonBadge name={slip.salesperson?.name} />
          </div>
          <p className="text-[13px] text-[var(--ink-3)]">{items}</p>
          <p className="flex flex-wrap items-center gap-1.5 text-[13px] text-[var(--ink-3)]">
            <Truck className="h-3.5 w-3.5" aria-hidden="true" />
            {slip.transportMode === "self_pickup" ? (
              <span className="font-semibold text-[var(--ink)]">Customer pickup</span>
            ) : (
              <span className="font-semibold tracking-wide text-[var(--ink)]">{slip.vehicleNumber || "No vehicle"}</span>
            )}
            <span>· {driverText || "No driver details"}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="h-11">
            <a href={`/api/pdf/dispatch/${slip.id}`} target="_blank" rel="noreferrer"><Printer className="mr-2 h-4 w-4" aria-hidden="true" />Print slip</a>
          </Button>
          {canAct && slip.status === "pending" ? (
            <>
              <Button variant="ghost" className="h-11" onClick={onEditTransport}><Pencil className="mr-2 h-4 w-4" aria-hidden="true" />Transport</Button>
              <Button variant="ghost" className="h-11" onClick={onCancel}>Cancel slip</Button>
              <Button variant="dark" className="h-11" loading={busyKey === `left-${slip.id}`} disabled={Boolean(busyKey)} onClick={onLeft}>
                <Truck className="mr-2 h-4 w-4" aria-hidden="true" />Tempo has left
              </Button>
            </>
          ) : null}
          {canAct && slip.status === "failed_delivery" ? (
            <>
              <Button variant="ghost" className="h-11" onClick={onCancel}>Goods back, cancel</Button>
              <Button variant="dark" className="h-11" loading={busyKey === `left-${slip.id}`} disabled={Boolean(busyKey)} onClick={onLeft}>
                <RotateCcw className="mr-2 h-4 w-4" aria-hidden="true" />Send again
              </Button>
            </>
          ) : null}
          {canAct && slip.status === "dispatched" ? <Button variant="ghost" className="h-11" onClick={onFailed}>Delivery failed</Button> : null}
        </div>
      </div>
      {canAct && slip.status === "dispatched" ? (
        <fieldset className="flex flex-wrap items-center gap-2 border-t border-dashed border-[var(--line)] pt-4">
          <legend className="sr-only">Signed challan collected back</legend>
          <span className="mr-1 text-[13px] font-semibold text-[var(--ink-2)]">Signed challan back from:</span>
          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--line-strong)] bg-[var(--surface)] px-3.5 text-sm font-medium text-[var(--ink-2)] has-[:checked]:border-[var(--success-border,#86d1a6)] has-[:checked]:bg-[var(--success-bg)] has-[:checked]:text-[var(--success-fg)]">
            <input type="checkbox" className="h-[18px] w-[18px] accent-[var(--success-solid,#166534)]" checked={party} onChange={(event) => setParty(event.target.checked)} />
            Party
          </label>
          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--line-strong)] bg-[var(--surface)] px-3.5 text-sm font-medium text-[var(--ink-2)] has-[:checked]:border-[var(--success-border,#86d1a6)] has-[:checked]:bg-[var(--success-bg)] has-[:checked]:text-[var(--success-fg)]">
            <input type="checkbox" className="h-[18px] w-[18px] accent-[var(--success-solid,#166534)]" checked={driver} onChange={(event) => setDriver(event.target.checked)} />
            Driver / transporter
          </label>
          <label className={cn("flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border border-dashed border-[var(--line-strong)] px-3.5 text-sm font-medium text-[var(--ink-3)] hover:bg-[var(--bg-soft)]", photoUrl && "border-solid text-[var(--success-fg)]")}>
            <Camera className="h-4 w-4" aria-hidden="true" />
            {uploading ? "Uploading…" : photoUrl ? "Photo added" : "Photo (optional)"}
            <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={uploading} onChange={(event) => upload(event.target.files?.[0])} />
          </label>
          {uploadError ? <span role="alert" className="text-xs text-[var(--danger-fg)]">{uploadError}</span> : null}
          <span className="flex-1" />
          <Button
            variant="success"
            className="h-11 px-5"
            disabled={!party || !driver || uploading || Boolean(busyKey)}
            loading={deliverBusy}
            onClick={() => onDeliver(photoUrl ? { proofUrl: photoUrl } : {})}
          >
            <Check className="mr-2 h-4 w-4" aria-hidden="true" />
            Mark delivered
          </Button>
        </fieldset>
      ) : null}
    </article>
  );
}

function DeliveredTable({ rows }: { rows: any[] }) {
  return (
    <div className="mp-panel overflow-hidden rounded-2xl">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] border-collapse text-sm">
          <caption className="sr-only">Delivered slips</caption>
          <thead>
            <tr className="bg-[var(--bg-soft)] text-left text-xs font-semibold uppercase tracking-wider text-[var(--ink-4)]">
              <th scope="col" className="px-4 py-3">Slip</th>
              <th scope="col" className="px-4 py-3">Customer</th>
              <th scope="col" className="px-4 py-3">Items</th>
              <th scope="col" className="px-4 py-3">Salesperson</th>
              <th scope="col" className="px-4 py-3">Vehicle</th>
              <th scope="col" className="px-4 py-3">Delivered</th>
              <th scope="col" className="whitespace-nowrap px-4 py-3">Challans back</th>
              <th scope="col" className="px-4 py-3"><span className="sr-only">Slip PDF</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const signed = row.proof?.proofType === "signed_challan";
              return (
                <tr key={row.id} className="border-t border-[var(--line)] align-middle">
                  <td className="whitespace-nowrap px-4 py-3 font-semibold tabular-nums text-[var(--brand-700)]">{row.challanNumber}</td>
                  <td className="max-w-[220px] px-4 py-3">
                    <p className="font-medium text-[var(--ink)] [overflow-wrap:anywhere]">{row.customer?.name || "Customer"}</p>
                    {row.orderNumber ? <Link href={`/dashboard/orders/${row.salesOrderId}`} className="text-xs text-[var(--ink-4)] hover:underline">{row.orderNumber}</Link> : null}
                  </td>
                  <td className="max-w-[240px] px-4 py-3 text-[var(--ink-3)] [overflow-wrap:anywhere]">{(row.items || []).map((item: any) => `${item.name} · ${item.quantityText}`).join(", ")}</td>
                  <td className="px-4 py-3">{row.salesperson?.name ? <Chip>{row.salesperson.name}</Chip> : "—"}</td>
                  <td className="whitespace-nowrap px-4 py-3 tracking-wide text-[var(--ink-3)]">{row.transportMode === "self_pickup" ? "Pickup" : row.vehicleNumber || "—"}</td>
                  <td className="px-4 py-3"><Chip icon={Check} tone="success">{dayText(row.deliveredAt) || "—"}</Chip></td>
                  <td className="px-4 py-3">
                    {signed ? (
                      <span className="flex flex-wrap gap-1">
                        <Chip tone={row.proof.partyChallanSigned ? "success" : "neutral"}>Party</Chip>
                        <Chip tone={row.proof.driverChallanSigned ? "success" : "neutral"}>Driver</Chip>
                        {row.proof.proofUrl ? <a href={row.proof.proofUrl} target="_blank" rel="noreferrer" className="inline-flex h-6 items-center gap-1 text-xs font-semibold text-[var(--brand-700)] hover:underline"><Camera className="h-3.5 w-3.5" aria-hidden="true" />Photo</a> : null}
                      </span>
                    ) : (
                      <span className="block min-w-[120px] text-xs text-[var(--ink-4)]">{row.proof?.receivedByName ? `Received by ${row.proof.receivedByName}` : "Older record"}</span>
                    )}
                  </td>
                  <td className="px-2 py-1 text-right">
                    <a href={`/api/pdf/dispatch/${row.id}`} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap px-2 text-sm font-semibold text-[var(--brand-700)] hover:underline">
                      <FileText className="h-4 w-4" aria-hidden="true" />View slip
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SlipDialog({ order, onClose, onSubmit }: {
  order: any | null;
  onClose: () => void;
  onSubmit: (values: { vehicleNo: string; driverName?: string; driverPhone?: string; sendNow: boolean }) => Promise<void>;
}) {
  const [vehicleNo, setVehicleNo] = useState("");
  const [driverName, setDriverName] = useState("");
  const [driverPhone, setDriverPhone] = useState("");
  const [sendNow, setSendNow] = useState(true);
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState("");
  useEffect(() => {
    if (order) { setVehicleNo(""); setDriverName(""); setDriverPhone(""); setSendNow(true); setTouched(false); setServerError(""); }
  }, [order]);

  const errors = useMemo(() => {
    const out: Record<string, string> = {};
    const vehicle = vehicleNo.trim().toUpperCase();
    if (!vehicle) out.vehicleNo = "Enter the vehicle number";
    else if (!/^[A-Z0-9][A-Z0-9 -]{3,19}$/.test(vehicle)) out.vehicleNo = "Letters, numbers, spaces and dashes only, for example GJ 15 AT 4412";
    if (driverName.trim() && driverName.trim().length < 2) out.driverName = "Enter the full name, or leave it empty";
    const digits = driverPhone.replace(/\D/g, "");
    if (driverPhone.trim() && (digits.length < 10 || digits.length > 13 || /^0+$/.test(digits))) out.driverPhone = "Enter a 10 digit number, or leave it empty";
    return out;
  }, [vehicleNo, driverName, driverPhone]);

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    setTouched(true);
    if (Object.keys(errors).length || saving) return;
    setSaving(true);
    setServerError("");
    try {
      await onSubmit({ vehicleNo: vehicleNo.trim().toUpperCase(), driverName: driverName.trim() || undefined, driverPhone: driverPhone.trim() || undefined, sendNow });
    } catch (caught) {
      setServerError(errorText(caught));
    } finally {
      setSaving(false);
    }
  };

  const items = (order?.lines || []).map((line: any) => `${line.name} · ${line.quantityText}`).join(", ");
  return (
    <Dialog open={Boolean(order)} onOpenChange={(open) => { if (!open && !saving) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="max-w-lg">
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Make dispatch slip</DialogTitle>
            <DialogDescription>{order?.customer?.name} · {order?.orderNumber}</DialogDescription>
          </DialogHeader>
          <div className="rounded-xl bg-[var(--bg-soft)] px-3.5 py-2.5 text-[13px] text-[var(--ink-2)]">
            <span className="font-semibold">Goes on the slip: </span>{items}
          </div>
          <Field label="Vehicle number" required error={touched ? errors.vehicleNo : undefined}>
            <Input value={vehicleNo} maxLength={20} placeholder="GJ 15 AT 4412" autoCapitalize="characters" data-autofocus className="h-11 uppercase tracking-wide" onChange={(event) => setVehicleNo(event.target.value)} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Driver name" hint="Optional" error={touched ? errors.driverName : undefined}>
              <Input value={driverName} maxLength={80} className="h-11" onChange={(event) => setDriverName(event.target.value)} />
            </Field>
            <Field label="Driver phone" hint="Optional" error={touched ? errors.driverPhone : undefined}>
              <Input value={driverPhone} maxLength={24} inputMode="tel" className="h-11" onChange={(event) => setDriverPhone(event.target.value)} />
            </Field>
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border border-[var(--line)] px-3.5 text-sm font-medium text-[var(--ink-2)]">
            <input type="checkbox" className="h-[18px] w-[18px] accent-[var(--brand-700)]" checked={sendNow} onChange={(event) => setSendNow(event.target.checked)} />
            The tempo leaves the godown now
          </label>
          {serverError ? (
            <p role="alert" className="flex items-start gap-2 rounded-lg bg-[var(--danger-bg)] px-3 py-2 text-sm text-[var(--danger-fg)]">
              <AlertTriangle className="mt-0.5 h-4 w-4 flex-none" aria-hidden="true" />{serverError}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" className="h-11 px-5" loading={saving}>
              <FileText className="mr-2 h-4 w-4" aria-hidden="true" />Make slip
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
