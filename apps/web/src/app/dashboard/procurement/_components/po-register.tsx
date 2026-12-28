"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useQuery } from "@/hooks/use-query";
import { AlertTriangle, CalendarClock, CheckCircle2, ClipboardList, PackageCheck, Search, Truck, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Pager } from "@/components/ui/pager";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { QueryErrorBanner } from "@/components/query-state";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { PO_REGISTER, money, poStatus, progressText, shortDate } from "./po-shared";

const PAGE_SIZE = 20;
const TABS = [
  { id: "waiting", label: "Waiting for goods", sub: "Nothing in yet", icon: Truck },
  { id: "partial_received", label: "Part received", sub: "Some still to come", icon: PackageCheck },
  { id: "received", label: "Fully received", sub: "All goods in", icon: CheckCircle2 },
  { id: "cancelled", label: "Cancelled", sub: "Stopped", icon: XCircle },
  { id: "all", label: "All POs", sub: "Every PO", icon: ClipboardList },
] as const;
const KINDS = [["all", "All types"], ["order", "For a customer order"], ["restock", "Restock (direct)"]] as const;
const SORTS = [["newest", "Newest first"], ["oldest", "Oldest first"], ["eta_asc", "ETA soonest"], ["vendor_asc", "Supplier A–Z"], ["po_asc", "PO number"]] as const;

/**
 * Every purchase order in one register (5 Dec 2026). Each tab's count is exactly the rows it lists,
 * for the same search and type, so the numbers always agree.
 */
export function PoRegister({ initialSearch = "", refreshKey = 0, onReceive }: { initialSearch?: string; refreshKey?: number; onReceive: (po: any) => void }) {
  const [tab, setTab] = useState<string>("waiting");
  const [kind, setKind] = useState("all");
  const [sort, setSort] = useState("newest");
  const [search, setSearch] = useState(initialSearch);
  const [page, setPage] = useState(1);
  useEffect(() => { if (initialSearch) { setSearch(initialSearch); setTab("all"); } }, [initialSearch]);
  const debounced = useDebouncedValue(search, 250);
  const { data, previousData, loading, error, refetch } = useQuery(PO_REGISTER, {
    variables: { search: debounced.trim() || undefined, status: tab, kind: kind === "all" ? undefined : kind, sort, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE },
    fetchPolicy: "cache-and-network",
  });
  useEffect(() => { if (refreshKey) void refetch(); }, [refreshKey, refetch]);
  const result = (data ?? previousData)?.purchaseOrderPage;
  const counts = result?.counts || {};
  const rows: any[] = result?.items || [];
  const canSeeValue = ["owner", "admin"].includes((data ?? previousData)?.me?.role) || ((data ?? previousData)?.me?.effectivePermissions || []).includes("procurement.manage");
  const pick = (next: () => void) => { next(); setPage(1); };

  return (
    <section className="stack-4" aria-label="Purchase orders">
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      <nav aria-label="Purchase order lists" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {TABS.map(({ id, label, sub, icon: Icon }) => {
          const on = tab === id;
          return (
            <button key={id} type="button" aria-pressed={on} onClick={() => pick(() => setTab(id))}
              className={`flex min-h-[64px] items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${on ? "border-[var(--ink)] bg-[var(--ink)] text-[var(--surface)] shadow-xs" : "border-[var(--line)] bg-[var(--surface)] text-[var(--ink)] hover:border-[var(--ink-4)]"}`}>
              <span className={`hidden h-9 w-9 shrink-0 place-items-center rounded-lg xl:grid ${on ? "bg-white/15" : "bg-[var(--bg-soft)] text-[var(--ink-3)]"}`}><Icon className="h-[18px] w-[18px]" aria-hidden="true" /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold leading-tight">{label}</span>
                <span className={`block truncate text-xs ${on ? "opacity-75" : "text-[var(--ink-4)]"}`}>{sub}</span>
              </span>
              <span className={`grid h-7 min-w-7 place-items-center rounded-full px-2 text-sm font-bold tabular-nums ${on ? "bg-[var(--surface)] text-[var(--ink)]" : "bg-[var(--brand-50)] text-[var(--brand-700)]"}`}>
                {result ? Number(counts[id] || 0).toLocaleString("en-IN") : "…"}
              </span>
            </button>
          );
        })}
      </nav>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">Search PO, supplier, item or note</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-4)]" aria-hidden="true" />
          <Input type="search" className="h-11 pl-9" value={search} onChange={(e) => pick(() => setSearch(e.target.value))} placeholder="Search PO number, supplier, item code or name" />
        </label>
        <div role="group" aria-label="PO type" className="flex flex-wrap gap-2">
          {KINDS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={kind === id} onClick={() => pick(() => setKind(id))}
              className={`min-h-10 rounded-full border px-3.5 text-sm font-medium transition ${kind === id ? "border-[var(--brand-200)] bg-[var(--brand-50)] text-[var(--brand-700)]" : "border-[var(--line)] bg-[var(--surface)] text-[var(--ink-3)] hover:bg-[var(--bg-soft)]"}`}>
              {label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-[var(--ink-4)]">
          <span className="sr-only">Sort</span>
          <select value={sort} onChange={(e) => pick(() => setSort(e.target.value))} className="h-10 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]">
            {SORTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
      </div>

      <div className="mp-panel overflow-hidden">
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Purchase orders">
          <table className="w-full min-w-[960px] text-left text-sm">
            <thead className="bg-[var(--bg-soft)] text-xs uppercase tracking-wider text-[var(--ink-4)]">
              <tr>
                <th scope="col" className="px-4 py-3 font-semibold">PO · supplier</th>
                <th scope="col" className="px-3 py-3 font-semibold">For</th>
                <th scope="col" className="px-3 py-3 font-semibold">Received</th>
                <th scope="col" className="px-3 py-3 font-semibold">ETA</th>
                {canSeeValue ? <th scope="col" className="px-3 py-3 font-semibold">Value</th> : null}
                <th scope="col" className="px-4 py-3 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {rows.map((po) => {
                const status = poStatus(po);
                const p = po.progress || {};
                const pct = p.ordered ? Math.min(100, Math.round((Number(p.received || 0) / Number(p.ordered)) * 100)) : 0;
                return (
                  <tr key={po.id} className="align-middle hover:bg-[var(--bg-soft)]/60">
                    <td className="px-4 py-3.5">
                      <Link href={`/dashboard/procurement/po/${po.id}`} className="text-[15px] font-bold text-[var(--brand-700)] underline-offset-4 hover:underline">{po.poNumber}</Link>
                      <p className="mt-0.5 text-xs text-[var(--ink-4)]">{po.vendorName} · {po.lines?.length || 0} item{po.lines?.length === 1 ? "" : "s"} · {shortDate(po.orderedAt || po.createdAt)}</p>
                    </td>
                    <td className="px-3 py-3.5">
                      <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${po.kind === "order" ? "bg-sky-50 text-sky-800 dark:bg-sky-500/15 dark:text-sky-200" : "bg-[var(--bg-soft)] text-[var(--ink-3)]"}`}>{po.kind === "order" ? "For an order" : "Restock"}</span>
                      <p className="mt-1 max-w-[14rem] truncate text-xs text-[var(--ink-4)]">
                        {po.forOrders?.length ? po.forOrders.map((o: any) => `${o.orderNumber} · ${o.customerName}`).join(", ") : "Godown stock"}
                      </p>
                    </td>
                    <td className="min-w-[190px] px-3 py-3.5">
                      <StatusPill tone={status.tone}>{status.label}</StatusPill>
                      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--bg-soft)]" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${pct}% received`}>
                        <div className={`h-full rounded-full ${pct >= 100 ? "bg-emerald-600" : "bg-indigo-600"}`} style={{ width: `${pct}%` }} />
                      </div>
                      <p className="mt-1 text-xs tabular-nums text-[var(--ink-4)]">{progressText(p, "received")} of {progressText(p, "ordered")} in{p.cancelled || p.stone?.cancelled ? ` · ${progressText(p, "cancelled")} cancelled` : ""}</p>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3.5">
                      <span className="text-[var(--ink-2)]">{po.expectedDate ? shortDate(po.expectedDate) : "Not set"}</span>
                      {po.etaState === "late" ? <span className="mt-1 flex w-fit items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-500/15 dark:text-red-200"><AlertTriangle className="h-3 w-3" aria-hidden="true" />Late</span> : null}
                      {po.etaState === "today" ? <span className="mt-1 flex w-fit items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200"><CalendarClock className="h-3 w-3" aria-hidden="true" />Due today</span> : null}
                    </td>
                    {canSeeValue ? (
                      <td className="whitespace-nowrap px-3 py-3.5">
                        {Number(po.grandTotal || 0) > 0 ? <b className="tabular-nums">{money(po.grandTotal)}</b> : null}
                        {po.ratePending ? <span className="mt-1 block w-fit rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">{Number(po.grandTotal || 0) > 0 ? "Some rates pending" : "Rate pending"}</span> : null}
                      </td>
                    ) : null}
                    <td className="whitespace-nowrap px-4 py-3.5 text-right">
                      <div className="inline-flex gap-2">
                        <Button asChild size="sm" variant="outline"><Link href={`/dashboard/procurement/po/${po.id}`}>Open</Link></Button>
                        {po.canReceive ? <Button size="sm" onClick={() => onReceive(po)}>Receive</Button> : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {loading && !result ? (
                <tr><td colSpan={6} className="p-4"><div className="stack-2" aria-busy="true"><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /><Skeleton className="h-14 w-full" /></div></td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {result && !rows.length ? (
          <div className="grid min-h-48 place-items-center p-8 text-center">
            <div>
              <ClipboardList className="mx-auto h-8 w-8 text-[var(--ink-4)]" aria-hidden="true" />
              <p className="mt-2 font-semibold text-[var(--ink)]">No purchase orders here.</p>
              <p className="mt-1 text-sm text-[var(--ink-4)]">{search || kind !== "all" ? "Clear the search or type filter, or pick another tab." : "POs you make will show up here."}</p>
            </div>
          </div>
        ) : null}
        <div className="border-t border-[var(--line)] px-4">
          <Pager page={page} pageSize={PAGE_SIZE} total={Number(result?.total || 0)} onPageChange={setPage} itemLabel="purchase orders" />
        </div>
      </div>
    </section>
  );
}
