"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useQuery } from "@/hooks/use-query";
import { Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { NoAccessState } from "@/components/no-access-state";
import { QueryErrorBanner } from "@/components/query-state";
import { useIsDispatch } from "@/hooks/use-view-role";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { cn } from "@/lib/utils";
import { tabKeys } from '@/lib/tab-keys';
import { ME } from "./parts";
import { FleetTab } from "./fleet-tab";
import { PayTab } from "./pay-tab";
import { RatesTab } from "./rates-tab";
import { TripsTab } from "./trips-tab";

const TABS = [
  { id: "trips", label: "Trips", rights: ["transport.manage"] }, { id: "pay", label: "Freight to pay", rights: ["transport.manage", "transport.pay"] },
  { id: "fleet", label: "Transporters and vehicles", rights: ["transport.manage"] }, { id: "rates", label: "Rates", rights: ["transport.manage"] },
];

const MONEY_TABS = ["pay", "rates"];

/** Transport: what is out, what is owed for it, and the vehicles. Loads are made on the dispatch desk, not here. */
export default function TransportView() {
  useDocumentTitle("Transport");
  const params = useSearchParams();
  const pathname = usePathname();
  const { data, error, refetch } = useQuery(ME, { fetchPolicy: "cache-first" });
  // Who is signed in is known only in the browser, so the first drawing is the same as the server's.
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const rights: string[] | undefined = mounted ? data?.me?.effectivePermissions : undefined;
  const dispatch = useIsDispatch();
  // Freight and rates are money, which dispatch staff do not see.
  const tabs = TABS.filter((tab) => (!dispatch || !MONEY_TABS.includes(tab.id)) && tab.rights.some((right) => rights?.includes(right)));
  const tab = tabs.find((row) => row.id === params.get("tab")) || tabs[0];
  const go = useCallback((patch: Record<string, string>, fresh = false) => {
    const next = new URLSearchParams(fresh ? "" : window.location.search);
    for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key); }
    const query = next.toString();
    window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
  }, [pathname]);

  // On a phone the tabs scroll sideways: keep the open one in sight.
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const open = row.current?.querySelector<HTMLElement>("[aria-selected=true]");
    if (open && row.current) row.current.scrollTo({ left: open.offsetLeft - row.current.offsetLeft - 16 });
  }, [tab?.id]);

  if (error && !data) return <div className="stack-5"><PageHeader title="Transport" /><QueryErrorBanner error={error} onRetry={() => refetch()} /></div>;
  if (rights && !tabs.length) return <NoAccessState area="transport" pageTitle="Transport" />;
  const props = { params: new URLSearchParams(params.toString()), go };
  return (
    <div className="stack-4 pb-10">
      <PageHeader
        title="Transport"
        description={<span className="hidden sm:inline">{dispatch ? "Vehicles that are out, and the transporters and vehicles we use." : "Vehicles that are out, what they cost, and what is still to pay for them."}</span>}
        actions={rights?.includes("dispatch.manage") ? <Button asChild variant="outline" className="h-11"><Link href="/dashboard/dispatch"><Truck className="mr-2 h-4 w-4" aria-hidden="true" />Make a load</Link></Button> : null}
      />
      {!tab ? <div role="status" aria-label="Loading" className="stack-3"><Skeleton className="h-11 w-full" /><Skeleton className="h-40 w-full rounded-xl" /></div> : (
        <>
          <div ref={row} role="tablist" onKeyDown={tabKeys} aria-label="Transport" className="flex gap-1 overflow-x-auto border-b border-[var(--line)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {tabs.map((row) => (
              <button key={row.id} type="button" role="tab" id={`transport-tab-${row.id}`} aria-selected={row.id === tab.id} aria-controls="transport-panel" onClick={() => go({ tab: row.id === "trips" ? "" : row.id }, true)}
                className={cn("-mb-px min-h-11 whitespace-nowrap border-b-2 px-3 text-sm font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)]", row.id === tab.id ? "border-[var(--brand-600)] text-[var(--brand-700)]" : "border-transparent text-[var(--ink-3)] hover:text-[var(--ink)]")}>{row.label}</button>
            ))}
          </div>
          <div role="tabpanel" id="transport-panel" aria-labelledby={`transport-tab-${tab.id}`}>
            {tab.id === "trips" ? <TripsTab {...props} /> : tab.id === "pay" ? <PayTab {...props} canPay={Boolean(rights?.includes("transport.pay"))} seesTrips={Boolean(rights?.includes("transport.manage"))} /> : tab.id === "fleet" ? <FleetTab {...props} /> : <RatesTab />}
          </div>
        </>
      )}
    </div>
  );
}
