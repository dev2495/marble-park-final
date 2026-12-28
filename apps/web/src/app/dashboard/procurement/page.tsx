"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { gql } from "@/lib/gql";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import {
  AlertTriangle,
  ArrowRight,
  Boxes,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDollarSign,
  ClipboardList,
  Download,
  PackageCheck,
  PackagePlus,
  PencilLine,
  Plus,
  Printer,
  Search,
  ShoppingCart,
  Store,
  Truck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QueryErrorBanner } from "@/components/query-state";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useBusyAction } from "@/hooks/use-busy-action";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { ScrollTable } from "@/components/dashboard/scroll-table";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { isStone, splitText, sqftText, tooPrecise } from "@/lib/stone";
import { ProductPicker, LineEditor, Field, enteredBaseQuantity, linePayload, productLine } from "./_components/grn-lines";
import { ReceiptFreight } from "./_components/receipt-freight";
import { ManualGrnDrawer } from "./_components/manual-grn-drawer";
import { PoRegister } from "./_components/po-register";
import { ReceiveDrawer } from "./_components/receive-drawer";
import { exactRupees } from "@/lib/payment-reminder";
import { rateUnitLabel, rateUnitsFor } from "@/lib/rate-units";

const DATA = gql`
  query ProcurementSuite(
    $dSearch: String
    $dStatus: String
    $dSort: String
    $dSkip: Int
    $gSearch: String
    $gSource: String
    $gSort: String
    $gSkip: Int
    $gDateFrom: String
    $gDateTo: String
    $wDemand: Boolean = false
    $wGrn: Boolean = false
    $wRefs: Boolean = false
  ) {
    procurementSummary
    purchaseDemandPage(
      search: $dSearch
      status: $dStatus
      sort: $dSort
      skip: $dSkip
      take: 30
    ) @include(if: $wDemand)
    goodsReceiptPage(
      search: $gSearch
      source: $gSource
      sort: $gSort
      skip: $gSkip
      take: 25
      dateFrom: $gDateFrom
      dateTo: $gDateTo
    ) @include(if: $wGrn)
    vendors(status: "active", take: 250) @include(if: $wRefs)
    stockLocations(status: "active") @include(if: $wRefs)
    me { id role effectivePermissions }
  }
`;
const SEARCH_PRODUCTS = gql`
  query ProcurementProductSearch($query: String!) {
    globalSearch(query: $query) {
      products
    }
  }
`;
const CREATE_PO = gql`
  mutation CreatePo($input: CreatePurchaseOrderInput!) {
    createPurchaseOrder(input: $input)
  }
`;
const CORRECT_GRN = gql`
  mutation CorrectGrn($input: CorrectGoodsReceiptInput!) {
    correctGoodsReceipt(input: $input)
  }
`;

type Tab = "overview" | "demand" | "orders" | "history";
const emptyCommercial = {
  vendorId: "",
  vendorName: "",
  expectedDate: "",
  notes: "",
  discount: "",
  tax: "",
};
function money(value: any) {
  return exactRupees(value);
}
function hasPendingPoRate(po: any) {
  return Boolean((po?.lines || []).some(isPendingPoLineRate));
}
function isPendingPoLineRate(line: any) {
  return !["complete", "captured"].includes(String(line?.costStatus || "")) || Number(line?.unitCost || 0) <= 0 || Number(line?.netUnitCost || 0) <= 0;
}
// Purchase-demand words: whether the ORDER holds the goods (same as Pending inward).
const DEMAND_STATUS_LABEL: Record<string, string> = {
  open: "Not on a PO yet",
  ordered: "On PO, not in yet",
  partial_received: "Goods in, order still waiting",
  allocated: "Held for the order",
  received: "Received as free stock",
  closed: "Closed (delivered)",
  cancelled: "Cancelled",
};
function statusTone(status: string): "success" | "info" | "danger" | "warning" {
  return status === "received" || status === "allocated" || status === "closed"
    ? "success"
    : status === "partial_received"
      ? "info"
      : status === "cancelled"
        ? "danger"
        : "warning";
}
function indiaDate(value: Date | string = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}
function inwardDateIso(value: string) {
  return value ? `${value}T12:00:00+05:30` : undefined;
}

/** A waiting quantity in words: "210.50 sq ft" for stone, the plain number otherwise. */
const demandText = (row: any, quantity: unknown) => (isStone(row?.product) ? sqftText(quantity) : `${Number(quantity || 0)}`);
const demandUnit = (row: any) => (isStone(row?.product) ? "" : ` ${row.unit}`);
/** Pieces in one box; 1 for anything not packed in boxes. */
const demandPerBox = (row: any) => (isStone(row?.product) ? 1 : Number(row?.product?.piecesPerPack || 1));

/** Base units of a demand still to order (on no PO yet). Older API replies: all still to come. */
function demandToOrder(row: any): number {
  if (row?.toOrderQuantity !== undefined && row?.toOrderQuantity !== null) return Math.max(0, Number(row.toOrderQuantity || 0));
  return Math.max(0, Number(row?.quantity || 0) - Number(row?.receivedQuantity || 0));
}

/** A demand may be ticked for a new PO while some of it is still to order. */
function demandSelectable(row: any): boolean {
  if (!["open", "ordered", "partial_received"].includes(row?.status)) return false;
  if (row?.toOrderQuantity !== undefined && row?.toOrderQuantity !== null) return Number(row.toOrderQuantity) > 0;
  return ["open", "partial_received"].includes(row?.status);
}

/** The part quantity to send, or null for "all of it still to order" (the request then carries none). */
function demandPartQuantity(row: any, typed: string | undefined): number | null {
  if (typed === undefined || String(typed).trim() === "") return null;
  const quantity = Number(typed);
  return Number.isFinite(quantity) && quantity !== demandToOrder(row) ? quantity : null;
}

function demandQtyProblem(row: any, typed: string | undefined): string | null {
  if (typed === undefined || String(typed).trim() === "") return null;
  const quantity = Number(typed);
  const max = demandToOrder(row);
  if (isStone(row.product) ? !(quantity > 0) || tooPrecise(quantity) : !Number.isInteger(quantity) || quantity <= 0) return isStone(row.product) ? `${row.sku}: enter sq ft above zero, with at most two decimals.` : `${row.sku}: enter a whole quantity above zero.`;
  if (quantity > max) return `${row.sku}: only ${demandText(row, max)}${demandUnit(row)} is still to order.`;
  const perBox = demandPerBox(row);
  if (perBox > 1 && quantity < max && quantity % perBox !== 0) return `${row.sku}: order whole boxes (${perBox} ${row.unit} per box).`;
  return null;
}

/** "= 7 BOX" beside a piece quantity of a boxed tile. */
function boxesText(row: any, typed: string): string {
  const perBox = demandPerBox(row);
  const quantity = Number(typed);
  if (!(perBox > 1) || !Number.isFinite(quantity) || quantity <= 0) return "";
  const boxes = Math.floor(quantity / perBox);
  const loose = quantity - boxes * perBox;
  return ` · ${boxes} ${row.product?.purchaseUom || "BOX"}${loose ? ` + ${loose} ${row.unit}` : ""}`;
}

/** "100 on PO/2026/0012 · 100 still to order" for a demand that is part on purchase orders. */
function demandPartText(row: any): string {
  const parts = (row?.purchaseOrderParts || []) as any[];
  if (!parts.length || !["open", "ordered", "partial_received"].includes(row?.status)) return "";
  const onPo = parts.map((part: any) => `${demandText(row, part.quantity)} on ${part.poNumber || "a PO"}`).join(" · ");
  const toOrder = demandToOrder(row);
  return toOrder > 0 ? `${onPo} · ${demandText(row, toOrder)} still to order` : onPo;
}

/** Goods for this item already coming that no order is waiting for. A warning before buying more. */
function spareText(row: any): string {
  return ((row?.spareIncoming || []) as any[])
    .map((part) => `${demandText(row, part.quantity)} on ${part.poNumber} (${part.kind === "cancelled_order" ? `${[part.customerName, part.orderNumber].filter(Boolean).join(", ")}, cancelled` : "for stock"})`)
    .join(" · ");
}

/** Goods this order took over from a cancelled order of the same customer. */
function takenOverText(row: any): string {
  if (!["open", "ordered", "partial_received"].includes(row?.status)) return "";
  return ((row?.metadata?.coveredByIncoming || []) as any[])
    .map((part) => `${demandText(row, part.quantity)} from ${part.poNumber}${part.fromOrder ? ` (cancelled ${part.fromOrder})` : ""}`)
    .join(" · ");
}

/** The tab a ?view= asks for. Old links: Receiving now lives in Purchase orders. */
function tabFromView(view: string | null): Tab {
  if (view === "receiving" || view === "purchase-orders") return "orders";
  return view && ["overview", "demand", "orders", "history"].includes(view) ? (view as Tab) : "overview";
}

export default function ProcurementPage() {
  return (
    <Suspense fallback={null}>
      <ProcurementSuitePage />
    </Suspense>
  );
}

function ProcurementSuitePage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const urlView = searchParams.get("view");
  const [tab, setTab] = useState<Tab>(() => tabFromView(urlView));
  const [dSearch, setDSearch] = useState("");
  const [dStatus, setDStatus] = useState("open");
  const [dSort, setDSort] = useState("priority");
  const [dPage, setDPage] = useState(0);
  const [selectedDemand, setSelectedDemand] = useState<string[]>([]);
  const [poSearch, setPoSearch] = useState("");
  const [gSearch, setGSearch] = useState("");
  const [gSource, setGSource] = useState("all");
  const [gSort, setGSort] = useState("newest");
  const [gPage, setGPage] = useState(0);
  const [gDateFrom, setGDateFrom] = useState("");
  const [gDateTo, setGDateTo] = useState("");
  const [commercial, setCommercial] = useState<any>(emptyCommercial);
  const [productSearch, setProductSearch] = useState("");
  const [directLines, setDirectLines] = useState<any[]>([]);
  const [demandCosts, setDemandCosts] = useState<Record<string, string>>({});
  const [demandRateUoms, setDemandRateUoms] = useState<Record<string, string>>({});
  // Part quantity per ticked demand (base units). Empty = all of it still to order, as before.
  const [demandQtys, setDemandQtys] = useState<Record<string, string>>({});
  const [demandRowCache, setDemandRowCache] = useState<Record<string, any>>({});
  const { isBusy, run: runBusy } = useBusyAction();
  const [grnCorrection, setGrnCorrection] = useState<any>(null);
  const [notice, setNotice] = useState("");
  const [noticeLink, setNoticeLink] = useState<{ href: string; label: string } | null>(null);
  const [showComposer, setShowComposer] = useState(false);
  const [receivePoId, setReceivePoId] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [registerKey, setRegisterKey] = useState(0);
  const poComposerRef = useRef<HTMLDivElement>(null);
  const poProductInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const search = new URLSearchParams(window.location.search).get('search') || '';
    setPoSearch(search); setDSearch(search);
    const params = new URLSearchParams(window.location.search);
    if (params.get("receive") === "manual") setManualOpen(true);
    if (params.get("new") === "1") { setTab("orders"); setShowComposer(true); }
  }, []);
  // The sidebar (Purchase orders / Goods received) and the tabs stay in step with ?view=.
  useEffect(() => {
    setTab(tabFromView(urlView));
    // The URL has changed by now: let the sidebar re-read it.
    window.dispatchEvent(new Event("mp-url-change"));
  }, [urlView]);
  useEffect(() => {
    if (tabFromView(urlView) !== tab || (urlView === "receiving" && tab === "orders")) {
      router.replace(`/dashboard/procurement?view=${tab}`, { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);
  const variables = {
    dSearch: useDebouncedValue(dSearch, 250) || undefined,
    dStatus,
    dSort,
    dSkip: dPage * 30,
    gSearch: useDebouncedValue(gSearch, 250) || undefined,
    gSource,
    gSort,
    gSkip: gPage * 25,
    gDateFrom: gDateFrom || undefined,
    gDateTo: gDateTo || undefined,
    // Only load what the open tab shows, so typing in one list does not reload all five.
    wDemand: tab === "demand",
    wGrn: tab === "history",
    wRefs: tab === "demand" || tab === "orders" || tab === "history",
  };
  const { data: liveData, previousData, loading, error, refetch } = useQuery(DATA, {
    variables,
    fetchPolicy: "cache-and-network",
    pollInterval: 120000,
    skipPollAttempt: () => typeof document !== "undefined" && document.hidden,
  });
  const data = liveData ?? previousData;
  const typedProduct = useDebouncedValue(productSearch.trim(), 250);
  const { data: searchData, error: searchError } = useQuery(SEARCH_PRODUCTS, {
    variables: { query: typedProduct },
    skip: typedProduct.length < 2,
    fetchPolicy: "network-only",
  });
  const [createPo, createState] = useMutation(CREATE_PO);
  const [correctGrn, correctState] = useMutation(CORRECT_GRN);
  const demands = useMemo(
    () => data?.purchaseDemandPage?.items || [],
    [data?.purchaseDemandPage?.items],
  );
  const grns = data?.goodsReceiptPage?.items || [];
  const vendors = data?.vendors || [];
  const locations = data?.stockLocations || [];
  const products = searchData?.globalSearch?.products || [];
  const summary = data?.procurementSummary || {};
  // Rows picked on earlier pages stay available, so rates typed there are still sent.
  const chosenDemands = selectedDemand
    .map((id) => demands.find((row: any) => row.id === id) || demandRowCache[id])
    .filter(Boolean);
  useEffect(() => {
    if (!selectedDemand.length || !demands.length) return;
    setDemandRowCache((current) => {
      let changed = false;
      const next = { ...current };
      for (const row of demands as any[]) {
        if (selectedDemand.includes(row.id) && next[row.id] !== row) {
          next[row.id] = row;
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [demands, selectedDemand]);
  useEffect(() => {
    if (commercial.vendorId || !selectedDemand.length) return;
    const selectedRowsOnPage = chosenDemands;
    const preferredVendorIds = selectedRowsOnPage
      .map((row: any) => row.preferredVendorId)
      .filter(Boolean);
    if (
      selectedRowsOnPage.length === selectedDemand.length &&
      preferredVendorIds.length === selectedDemand.length &&
      new Set(preferredVendorIds).size === 1
    ) {
      setCommercial((current: any) => ({
        ...current,
        vendorId: preferredVendorIds[0],
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commercial.vendorId, demands, selectedDemand, demandRowCache]);
  const canCorrectGrn = ["owner", "admin"].includes(data?.me?.role);
  const canViewCost = ["owner", "admin"].includes(data?.me?.role);
  const canEnterPoRate = Boolean(data?.me?.effectivePermissions?.includes("procurement.manage"));
  const actionableDemandIds = demands
    .filter((row: any) => demandSelectable(row))
    .map((row: any) => row.id);
  const directLinesReady =
    directLines.length > 0 &&
    directLines.every((line: any) => enteredBaseQuantity(line) > 0);
  const demandQtyProblems = chosenDemands
    .map((row: any) => demandQtyProblem(row, demandQtys[row.id]))
    .filter(Boolean) as string[];
  const demandLinesReady = selectedDemand.length > 0 && demandQtyProblems.length === 0;
  const poDirty = Boolean(
    selectedDemand.length ||
      directLines.length ||
      Object.keys(demandCosts).length ||
      commercial.vendorId ||
      commercial.notes,
  );
  useUnsavedChanges(poDirty, "You have a purchase order or receipt in progress. Leave without saving?");
  const errors = [
    error,
    searchError,
    createState.error,
    correctState.error,
  ].filter(Boolean);

  function resetPo() {
    setCommercial(emptyCommercial);
    setDirectLines([]);
    setSelectedDemand([]);
    setDemandCosts({});
    setDemandRateUoms({});
    setDemandQtys({});
    setDemandRowCache({});
    setProductSearch("");
  }
  function beginNewPo() {
    setTab("orders");
    setShowComposer(true);
    setNotice("");
    setNoticeLink(null);
    window.setTimeout(() => {
      poComposerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      poProductInputRef.current?.focus({ preventScroll: true });
    }, 80);
  }
  function addProduct(product: any) {
    const base = productLine(product, 'total');
    setDirectLines((rows) =>
      rows.some((x) => x.productId === product.id) ? rows : [...rows, base],
    );
    setProductSearch("");
  }
  async function submitPo(mode: "demand" | "direct") {
    await runBusy("submitPo", () => submitPoInner(mode));
  }
  async function submitPoInner(mode: "demand" | "direct") {
    const lines =
      mode === "demand"
        ? chosenDemands.map((row: any) => ({
            purchaseDemandId: row.id,
            // Only a part smaller than all still to order is sent; empty or full = the whole of it.
            ...(demandPartQuantity(row, demandQtys[row.id]) !== null
              ? { [isStone(row.product) ? "sqft" : "quantity"]: demandPartQuantity(row, demandQtys[row.id]) }
              : {}),
            ...(canEnterPoRate && demandCosts[row.id] !== undefined && demandCosts[row.id] !== "" ? {
              enteredUnitCost: Number(demandCosts[row.id]),
              rateUom: demandRateUoms[row.id] || row.product?.purchaseUom || row.product?.baseUom || row.unit || "PC",
            } : {}),
          }))
        : directLines.map((line: any) => linePayload(line, canEnterPoRate));
    const response = await createPo({
      variables: {
        input: {
          demandIds: mode === "demand" ? selectedDemand : [],
          lines: JSON.stringify(lines),
          vendorId: commercial.vendorId || undefined,
          vendorName:
            commercial.vendorName ||
            vendors.find((v: any) => v.id === commercial.vendorId)?.name ||
            chosenDemands[0]?.vendorName,
          expectedDate: commercial.expectedDate
            ? new Date(commercial.expectedDate).toISOString()
            : undefined,
          notes: commercial.notes || undefined,
          discountPercent:
            commercial.discount === ""
              ? undefined
              : Number(commercial.discount),
          taxRate: commercial.tax === "" ? undefined : Number(commercial.tax),
        },
      },
    });
    const po = response.data?.createPurchaseOrder;
    const pendingRates = Number(po?.metadata?.commercial?.missingLineCount || 0);
    setNotice(`${po?.poNumber || "Purchase order"} made${pendingRates ? `; ${pendingRates} supplier rate${pendingRates === 1 ? "" : "s"} can be added at inward or later` : " with supplier rates"}.`);
    setNoticeLink(po?.id ? { href: `/dashboard/procurement/po/${po.id}`, label: `Open ${po.poNumber}` } : null);
    resetPo();
    setShowComposer(false);
    setTab("orders");
    setRegisterKey((k) => k + 1);
    await refetch();
  }
  function beginGrnCorrection(grn: any) {
    setGrnCorrection({
      id: grn.id,
      grnNumber: grn.grnNumber,
      purchaseOrderId: grn.purchaseOrderId || "",
      vendorId: grn.vendorId || "",
      vendorName: grn.vendorName || "",
      receivedDate: indiaDate(grn.receivedDate),
      supplierChallan: grn.supplierChallan || "",
      supplierBill: grn.supplierBill || "",
      notes: grn.notes || "",
      reason: "",
      expectedUpdatedAt: grn.updatedAt,
    });
  }
  async function submitGrnCorrection() {
    await runBusy("grnCorrection", submitGrnCorrectionInner);
  }
  async function submitGrnCorrectionInner() {
    if (!grnCorrection) return;
    const response = await correctGrn({ variables: { input: {
      goodsReceiptNoteId: grnCorrection.id,
      receivedDate: inwardDateIso(grnCorrection.receivedDate),
      vendorId: grnCorrection.purchaseOrderId ? undefined : grnCorrection.vendorId || undefined,
      vendorName: grnCorrection.purchaseOrderId || grnCorrection.vendorId ? undefined : grnCorrection.vendorName,
      supplierChallan: grnCorrection.supplierChallan,
      supplierBill: grnCorrection.supplierBill,
      notes: grnCorrection.notes,
      reason: grnCorrection.reason,
      expectedUpdatedAt: grnCorrection.expectedUpdatedAt,
    } } });
    setNotice(`${response.data?.correctGoodsReceipt?.grnNumber || grnCorrection.grnNumber} header corrected. The reason and before/after values are in the audit trail; stock quantities were not rewritten.`);
    setGrnCorrection(null);
    await refetch();
  }

  return (
    <div className="stack-5 pb-10">
      {errors.map((item: any, index) => (
        <QueryErrorBanner key={index} error={item} />
      ))}
      <header className="mp-page-header">
        <div className="contents">
          <div className="min-w-0">
            <p className="mp-eyebrow">Procurement</p>
            <h1 className="mp-page-title">Purchase orders and goods received</h1>
            <p className="mp-page-sub">
              What orders need, what is on order with suppliers, and what has come in.
            </p>
          </div>
          <div className="mp-page-actions">
            {canViewCost ? (
              <Button asChild variant="outline">
                <Link href="/dashboard/procurement/cost-readiness">
                  <CircleDollarSign className="mr-2 h-4 w-4" />
                  Add pending rates
                </Link>
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => setManualOpen(true)}>
              <PackagePlus className="mr-2 h-4 w-4" />
              Receive without PO
            </Button>
            <Button onClick={beginNewPo}>
              <Plus className="mr-2 h-4 w-4" />
              New purchase order
            </Button>
          </div>
        </div>
      </header>
      <nav
        className="grid grid-cols-2 gap-1 overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1 shadow-xs sm:grid-cols-4"
        aria-label="Procurement sections"
      >
        {(
          [
            ["overview", "Overview", ClipboardList, undefined],
            ["demand", "To order", ShoppingCart, summary.openDemand],
            ["orders", "Purchase orders", Truck, summary.activePurchaseOrders],
            ["history", "Goods received", PackageCheck, summary.goodsReceiptsTotal],
          ] as any[]
        ).map(([id, label, Icon, count]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            aria-current={tab === id ? "page" : undefined}
            aria-label={count !== undefined ? `${label}, ${Number(count || 0).toLocaleString("en-IN")}` : label}
            className={`relative flex min-h-12 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] font-semibold leading-tight sm:gap-2 sm:px-3 sm:text-sm transition-all duration-200 ${tab === id ? "bg-[var(--brand-700)] text-white shadow-xs" : "text-[var(--ink-3)] hover:bg-[var(--brand-50)] hover:text-[var(--brand-700)]"}`}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="text-center">{label}</span>
            {count !== undefined ? (
              <span
                className={`rounded-full px-1.5 py-0.5 text-xs tabular-nums ${tab === id ? "bg-white/20 text-white" : "bg-[var(--bg-soft)] text-[var(--ink-4)]"}`}
              >
                {Number(count || 0).toLocaleString("en-IN")}
              </span>
            ) : null}
          </button>
        ))}
      </nav>
      {notice ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-semibold text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200"
        >
          <span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />{notice}</span>
          {noticeLink ? <Link href={noticeLink.href} className="underline underline-offset-4">{noticeLink.label}</Link> : null}
        </div>
      ) : null}
      {tab === "history" ? (
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-[#e8cfc5] bg-[#fff8f5] p-4 sm:flex-row sm:items-center">
          <div>
            <p className="text-sm font-bold text-[var(--ink)]">
              Is a received item going onto the showroom floor?
            </p>
            <p className="mt-1 text-xs leading-5 text-[var(--ink-4)]">
              Post the GRN first, then move the exact accepted lot to a
              non-sellable display asset. A free vendor sample uses the direct
              non-stock path.
            </p>
          </div>
          <Button asChild variant="outline" className="shrink-0">
            <Link href="/dashboard/inventory/display-assets">
              <Store className="mr-2 h-4 w-4" />
              Open Display Assets
            </Link>
          </Button>
        </div>
      ) : null}

      {tab === "overview" && loading && !data?.procurementSummary ? (
        <div className="stack-4" aria-busy="true" aria-label="Loading procurement overview">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24 w-full" />)}
          </div>
          <Skeleton className="h-64 w-full" />
        </div>
      ) : null}
      {tab === "overview" && !(loading && !data?.procurementSummary) ? (
        <ProcurementOverview
          summary={summary}
          loading={loading}
          onTab={setTab}
        />
      ) : null}

      {tab === "demand" ? (
        <section className="stack-5">
          <div className="mp-panel overflow-hidden">
            <ListToolbar
              search={dSearch}
              setSearch={(v: string) => {
                setDSearch(v);
                setDPage(0);
              }}
              status={dStatus}
              setStatus={(v: string) => {
                setDStatus(v);
                setDPage(0);
              }}
              sort={dSort}
              setSort={setDSort}
              statuses={[
                ["all", "All waiting on supplier"],
                ["open", "Still to order (all)"],
                ["not_on_po", DEMAND_STATUS_LABEL.open],
                ["part_on_po", "Part on a PO, rest to order"],
                ["ordered", DEMAND_STATUS_LABEL.ordered],
                ["partial_received", DEMAND_STATUS_LABEL.partial_received],
                ["received", DEMAND_STATUS_LABEL.received],
                ["allocated", DEMAND_STATUS_LABEL.allocated],
                ["closed", "Closed (delivered)"],
                ["cancelled", "Cancelled"],
              ]}
              sorts={[
                ["priority", "Priority"],
                ["oldest", "Oldest"],
                ["sku_asc", "SKU A–Z"],
                ["shortage_desc", "Quantity high–low"],
                ["eta_asc", "ETA soonest"],
              ]}
            />
            <div className="flex flex-col gap-3 border-b border-[var(--line)] bg-[linear-gradient(90deg,#fff8f5,#fffdf9)] p-4 lg:flex-row lg:items-center">
              <label className="flex items-center gap-2 text-sm font-semibold text-[var(--ink)]">
                <input
                  type="checkbox"
                  checked={
                    actionableDemandIds.length > 0 &&
                    actionableDemandIds.every((id: string) =>
                      selectedDemand.includes(id),
                    )
                  }
                  onChange={(event) =>
                    setSelectedDemand((current) =>
                      event.target.checked
                        ? Array.from(
                            new Set([...current, ...actionableDemandIds]),
                          )
                        : current.filter(
                            (id) => !actionableDemandIds.includes(id),
                          ),
                    )
                  }
                />
                Select all {actionableDemandIds.length} visible lines
              </label>
              <span className="text-xs font-semibold text-[var(--ink-4)] lg:ml-auto">
                {selectedDemand.length
                  ? `${selectedDemand.length} selected for one PO`
                  : "Select one or many demand lines"}
              </span>
            </div>
            {selectedDemand.length ? (
              <div className="sticky top-[4.5rem] z-10 border-b border-[#edc7bd] bg-[#fff8f5]/95 p-4 shadow-xs backdrop-blur-sm">
                <div className="grid gap-3 lg:grid-cols-[1fr_160px_130px_130px_auto] lg:items-end">
                  <Field label="Supplier for selected lines">
                    <SearchableSelect
                      value={commercial.vendorId}
                      onValueChange={(value) =>
                        setCommercial({
                          ...commercial,
                          vendorId: value,
                          vendorName: "",
                        })
                      }
                      options={vendors.map((vendor: any) => ({
                        value: vendor.id,
                        label: vendor.name,
                        description: [vendor.code, vendor.city].filter(Boolean).join(" · "),
                        keywords: [vendor.code, vendor.phone, vendor.email].filter(Boolean).join(" "),
                      }))}
                      placeholder="Select supplier"
                      searchPlaceholder="Search supplier, code or city"
                    />
                  </Field>
                  <Field label="Expected date">
                    <Input
                      type="date"
                      value={commercial.expectedDate}
                      onChange={(event) =>
                        setCommercial({
                          ...commercial,
                          expectedDate: event.target.value,
                        })
                      }
                    />
                  </Field>
                  <Field label="PO discount %">
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      value={commercial.discount}
                      onChange={(event) =>
                        setCommercial({ ...commercial, discount: event.target.value })
                      }
                      placeholder="0"
                    />
                  </Field>
                  <Field label="GST % (optional)">
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      value={commercial.tax}
                      onChange={(event) =>
                        setCommercial({
                          ...commercial,
                          tax: event.target.value,
                        })
                      }
                      placeholder="0"
                    />
                  </Field>
                  <Button
                    disabled={createState.loading || isBusy("submitPo") || !commercial.vendorId || !demandLinesReady || !canEnterPoRate}
                    onClick={() => submitPo("demand")}
                    className="min-w-44"
                  >
                    {createState.loading
                      ? "Creating…"
                      : `Create PO (${selectedDemand.length})`}
                  </Button>
                </div>
                {!canEnterPoRate ? (
                  <p className="mt-2 text-xs font-semibold text-amber-800">
                    You can look at this page. Making a purchase order needs the right “Purchase orders” on the Users page.
                  </p>
                ) : !commercial.vendorId ? (
                  <p className="mt-2 text-xs font-semibold text-amber-800">
                    Choose the supplier. Supplier rates may be added now or completed later from the delayed-cost queue.
                  </p>
                ) : demandQtyProblems.length ? (
                  <p className="mt-2 text-xs font-semibold text-amber-800">
                    {demandQtyProblems[0]}
                  </p>
                ) : !demandLinesReady ? (
                  <p className="mt-2 text-xs font-semibold text-amber-800">
                    Select at least one valid pending item. Supplier rates remain optional.
                  </p>
                ) : null}
              </div>
            ) : null}
            <ScrollTable label="Purchase demand table">
              <table className="mp-table-skin w-full min-w-[920px] text-left text-sm">
                <thead className="bg-[var(--bg-soft)] text-xs uppercase tracking-wider text-[var(--ink-4)]">
                  <tr>
                    <th className="p-3">Select</th>
                    <th scope="col">SKU / item</th>
                    <th>Customer / order</th>
                    <th>Required</th>
                    <th>Status / ETA</th>
                    {canEnterPoRate ? <th className="pr-4">Supplier rate / UOM</th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {demands.map((row: any) => (
                    <tr key={row.id} className="hover:bg-[var(--bg-soft)]">
                      <td className="p-3">
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.sku}`}
                          disabled={!demandSelectable(row)}
                          checked={selectedDemand.includes(row.id)}
                          onChange={(e) =>
                            setSelectedDemand((ids) =>
                              e.target.checked
                                ? [...ids, row.id]
                                : ids.filter((id) => id !== row.id),
                            )
                          }
                        />
                      </td>
                      <td>
                        <b>{row.sku}</b>
                        <p className="text-xs text-[var(--ink-4)]">
                          {row.name} · {row.brand}
                        </p>
                      </td>
                      <td>
                        {row.customer?.name || "Replenishment"}
                        <p className="text-xs text-[var(--ink-4)]">
                          {row.salesOrder?.orderNumber || row.sourceLineKey}
                        </p>
                        {row.orderCancelled ? (
                          <p className="text-xs font-semibold text-red-800">
                            Order cancelled{row.onPurchaseOrder ? "; goods still coming" : ""}
                          </p>
                        ) : null}
                      </td>
                      <td className="tabular-nums">
                        {demandText(row, row.quantity)}{demandUnit(row)}
                        <p className="text-xs text-[var(--ink-4)]">
                          Received {demandText(row, row.receivedQuantity)}
                          {Number(row.receivedQuantity || 0) > 0 &&
                          Number(row.stillToComeQuantity || 0) > 0 &&
                          ["open", "ordered", "partial_received"].includes(row.status)
                            ? ` · ${demandText(row, row.stillToComeQuantity)} ${row.onPurchaseOrder ? "still to come" : "still to buy"}`
                            : ""}
                        </p>
                        {demandPartText(row) ? (
                          <p className="text-xs font-semibold text-[var(--ink-3)]">
                            {demandPartText(row)}
                          </p>
                        ) : null}
                        {takenOverText(row) ? (
                          <p className="text-xs font-semibold text-emerald-800">
                            Using goods already coming: {takenOverText(row)}
                          </p>
                        ) : null}
                        {spareText(row) ? (
                          <p className="text-xs font-semibold text-amber-800">
                            Check before buying. Already coming: {spareText(row)}
                          </p>
                        ) : null}
                        {selectedDemand.includes(row.id) ? (
                          <div className="mt-1 flex items-center gap-1.5">
                            <Input
                              className="h-8 w-24"
                              type="number"
                              min={isStone(row.product) ? "0.01" : "1"}
                              step={isStone(row.product) ? "0.01" : demandPerBox(row)}
                              max={demandToOrder(row)}
                              aria-label={`Quantity to order now for ${row.sku}`}
                              value={demandQtys[row.id] ?? String(demandToOrder(row))}
                              onChange={(e) =>
                                setDemandQtys({ ...demandQtys, [row.id]: e.target.value })
                              }
                            />
                            <span className="text-xs text-[var(--ink-4)]">
                              of {demandText(row, demandToOrder(row))}{demandUnit(row)}
                              {boxesText(row, demandQtys[row.id] ?? String(demandToOrder(row)))}
                            </span>
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <StatusPill tone={statusTone(row.status)}>
                          {row.status === "open" && Number(row.onPoQuantity || 0) > 0
                            ? "Part on a PO, rest to order"
                            : DEMAND_STATUS_LABEL[row.status] || row.status.replaceAll("_", " ")}
                        </StatusPill>
                        <p className="mt-1 text-xs">
                          {row.expectedDate
                            ? new Date(row.expectedDate).toLocaleDateString(
                                "en-IN",
                              )
                            : "No ETA"}
                        </p>
                      </td>
                      {canEnterPoRate ? <td className="pr-4">
                        <div className="flex min-w-[220px] gap-2">
                          <Input
                            className="w-28"
                            type="number"
                            min="0.0001"
                            step="0.01"
                            aria-label={`Supplier rate for ${row.sku}`}
                            value={demandCosts[row.id] || ""}
                            onChange={(e) =>
                              setDemandCosts({ ...demandCosts, [row.id]: e.target.value })
                            }
                            placeholder="Optional"
                          />
                          <SearchableSelect
                            className="w-24"
                            value={demandRateUoms[row.id] || row.product?.purchaseUom || row.product?.baseUom || row.unit || "PC"}
                            onValueChange={(value) => setDemandRateUoms({ ...demandRateUoms, [row.id]: value })}
                            options={rateUnitsFor(row.product, row.unit).map((uom) => ({ value: uom, label: rateUnitLabel(uom) }))}
                            placeholder="UOM"
                            searchPlaceholder="Find UOM"
                          />
                        </div>
                        {demandPerBox(row) > 1 ? (
                          <small className="mt-1 block text-xs text-[var(--ink-4)]">
                            {row.product.piecesPerPack} {row.product.baseUom || "PC"} per {row.product.purchaseUom || "BOX"}
                          </small>
                        ) : null}
                      </td> : null}
                    </tr>
                  ))}
                  {loading && !demands.length ? (
                    <tr>
                      <td colSpan={6} className="p-4"><Skeleton className="h-12 w-full" /></td>
                    </tr>
                  ) : null}
                  {!loading && !demands.length ? (
                    <tr>
                      <td colSpan={6}>
                        <Empty text="No purchase demand matches these filters." />
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </ScrollTable>
            <Pager
              page={dPage}
              hasNext={Boolean(data?.purchaseDemandPage?.hasNext)}
              onPage={setDPage}
              total={data?.purchaseDemandPage?.total}
              pageSize={30}
            />
          </div>
        </section>
      ) : null}

      {tab === "orders" ? (
        <section className="stack-5">
          {showComposer ? (
            <>
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold">New purchase order</h2>
                <Button variant="ghost" size="sm" onClick={() => { setShowComposer(false); resetPo(); }}>Close</Button>
              </div>
          <div
            ref={poComposerRef}
            className="mp-panel scroll-mt-24 overflow-visible border-[#e7c8bf]"
          >
            <div className="rounded-[inherit] bg-[linear-gradient(102deg,#fff7f3,#fffdf8)] p-5">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="font-semibold">
                  Restock PO
                </h2>
                <p className="mt-1 text-xs text-[var(--ink-4)]">
                  For godown stock. To buy for a waiting order, use To order instead. Search an item by
                  code or name; tiles take boxes plus loose pieces. The supplier rate can be left blank
                  and added at inward or later.
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={!directLines.length && !commercial.vendorId}
                onClick={resetPo}
              >
                Clear draft
              </Button>
            </div>
            <ProductPicker
              inputRef={poProductInputRef}
              value={productSearch}
              setValue={setProductSearch}
              products={products}
              onAdd={(p: any) => addProduct(p)}
            />
            <LineEditor rows={directLines} setRows={setDirectLines} mode="po" canViewCost={canEnterPoRate} />
            {!directLines.length ? (
              <div className="mt-4 rounded-xl border border-dashed border-[#dfb8ad] bg-white/70 p-5 text-center">
                <ShoppingCart className="mx-auto h-6 w-6 text-[#9f2d29]" />
                <p className="mt-2 text-sm font-semibold text-[var(--ink)]">
                  Start by searching a SKU, tile design, alias or item name
                </p>
                <p className="mt-1 text-xs text-[var(--ink-4)]">
                  Add multiple lines, confirm supplier and terms, then create one
                  auditable PO.
                </p>
              </div>
            ) : null}
            </div>
          </div>
          {directLines.length ? (
            <PoCommercial
              form={commercial}
              setForm={setCommercial}
              vendors={vendors}
              onSubmit={() => submitPo("direct")}
              disabled={
                createState.loading || isBusy("submitPo") || !commercial.vendorId || !directLinesReady || !canEnterPoRate
              }
              title="Supplier and commercial terms"
            />
          ) : null}
            </>
          ) : null}
          <PoRegister initialSearch={poSearch} refreshKey={registerKey} onReceive={(po: any) => setReceivePoId(po.id)} />
        </section>
      ) : null}

      {tab === "history" ? (
        <section className="mp-panel overflow-hidden">
              <ListToolbar
                search={gSearch}
                setSearch={(v: string) => {
                  setGSearch(v);
                  setGPage(0);
                }}
                status={gSource}
                setStatus={(v: string) => {
                  setGSource(v);
                  setGPage(0);
                }}
                sort={gSort}
                setSort={setGSort}
                statuses={[
                  ["all", "All sources"],
                  ["po", "Against PO"],
                  ["manual", "Manual"],
                ]}
                sorts={[
                  ["newest", "Newest"],
                  ["oldest", "Oldest"],
                  ["grn_asc", "GRN number"],
                  ["vendor_asc", "Vendor"],
                ]}
                dateFrom={gDateFrom}
                setDateFrom={(value: string) => {
                  setGDateFrom(value);
                  setGPage(0);
                }}
                dateTo={gDateTo}
                setDateTo={(value: string) => {
                  setGDateTo(value);
                  setGPage(0);
                }}
              />
              <div className="border-b border-[var(--line)] px-4 py-3 text-xs text-[var(--ink-4)]">
                {Number(data?.goodsReceiptPage?.total || 0).toLocaleString(
                  "en-IN",
                )} goods receipt(s) match these filters
              </div>
          {grns.map((grn: any) => (
            <article key={grn.id} className="border-b border-[var(--line)] p-4">
              <div className="flex flex-col justify-between gap-3 md:flex-row">
                <div>
                  <p className="font-semibold">
                    {grn.grnNumber} · {grn.vendorName}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ink-4)]">
                    {grn.purchaseOrderId ? (
                      <Link href={`/dashboard/procurement/po/${grn.purchaseOrderId}`} className="font-semibold text-[var(--brand-700)] hover:underline">{grn.poNumber || "Open its PO"}</Link>
                    ) : grn.metadata?.supplierReturnId ? (
                      <span className="font-semibold text-[var(--ink-3)]">Replacement for {(data?.me?.effectivePermissions || []).includes("supplier_returns.manage") ? <Link href={`/dashboard/supplier-returns?id=${grn.metadata.supplierReturnId}`} className="text-[var(--brand-700)] hover:underline">{grn.metadata.returnNumber}</Link> : grn.metadata.returnNumber}, not a purchase</span>
                    ) : (
                      <span className="font-semibold text-amber-800 dark:text-amber-200">Manual, no PO</span>
                    )}{" "}·{" "}
                    {new Date(grn.receivedDate).toLocaleString("en-IN")} ·
                    challan {grn.supplierChallan || "not captured"} · bill{" "}
                    {grn.supplierBill || "not captured"}
                  </p>
                  {Array.isArray(grn.metadata?.corrections) && grn.metadata.corrections.length ? (
                    <p className="mt-1 text-[11px] font-semibold text-amber-700">
                      {grn.metadata.corrections.length} audited header correction{grn.metadata.corrections.length === 1 ? "" : "s"}
                    </p>
                  ) : null}
                  <ReceiptFreight grn={grn} canCorrect={(data?.me?.effectivePermissions || []).includes("goods_receipts.manage")} onChanged={(message) => { setNotice(message); void refetch(); }} />
                </div>
                <div className="flex items-center gap-2 self-start">
<StatusPill tone="success">{grn.status}</StatusPill>
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/dashboard/inventory/labels?grn=${grn.id}`}>
                      <Printer className="mr-2 h-3.5 w-3.5" />
                      Create labels
                    </Link>
                  </Button>
                  {canCorrectGrn ? (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => grnCorrection?.id === grn.id ? setGrnCorrection(null) : beginGrnCorrection(grn)}
                    >
                      <PencilLine className="mr-2 h-3.5 w-3.5" />
                      {grnCorrection?.id === grn.id ? "Close" : "Correct header"}
                    </Button>
                  ) : null}
                </div>
              </div>
              {grnCorrection?.id === grn.id ? (
                <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                  <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-start">
                    <div>
                      <p className="font-semibold text-amber-950">Controlled GRN header correction</p>
                      <p className="mt-1 text-xs leading-5 text-amber-900">
                        Owner/admin only. The original and corrected values, actor and reason are retained. Item quantities and stock ledgers are deliberately immutable; use Inventory Control for a quantity correction.
                      </p>
                    </div>
                    <span className="rounded-full bg-white px-3 py-1 text-xs font-bold uppercase tracking-wider text-amber-800">No stock rewrite</span>
                  </div>
                  <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {!grn.purchaseOrderId ? (
                      <Field label="Supplier from the list (optional)">
                        <SearchableSelect
                          value={grnCorrection.vendorId}
                          onValueChange={(value) => {
                            const vendor = vendors.find((row: any) => row.id === value);
                            setGrnCorrection({ ...grnCorrection, vendorId: value, vendorName: vendor?.name || grnCorrection.vendorName });
                          }}
                          options={vendors.map((vendor: any) => ({
                            value: vendor.id,
                            label: vendor.name,
                            description: [vendor.code, vendor.city].filter(Boolean).join(" · "),
                            keywords: [vendor.code, vendor.phone, vendor.email].filter(Boolean).join(" "),
                          }))}
                          placeholder={grnCorrection.vendorName || "Select supplier"}
                          searchPlaceholder="Search supplier, code or city"
                        />
                      </Field>
                    ) : (
                      <Field label="Supplier from PO">
                        <Input value={grn.vendorName} disabled />
                      </Field>
                    )}
                    {!grn.purchaseOrderId ? (
                      <Field label="Supplier name">
                        <Input
                          value={grnCorrection.vendorName}
                          onChange={(event) => setGrnCorrection({ ...grnCorrection, vendorId: "", vendorName: event.target.value })}
                          placeholder="Supplier shown on this GRN"
                        />
                      </Field>
                    ) : null}
                    <Field label="Inward date">
                      <Input
                        type="date"
                        max={indiaDate()}
                        value={grnCorrection.receivedDate}
                        onChange={(event) => setGrnCorrection({ ...grnCorrection, receivedDate: event.target.value })}
                      />
                    </Field>
                    <Field label="Supplier challan">
                      <Input value={grnCorrection.supplierChallan} onChange={(event) => setGrnCorrection({ ...grnCorrection, supplierChallan: event.target.value })} />
                    </Field>
                    <Field label="Supplier bill">
                      <Input value={grnCorrection.supplierBill} onChange={(event) => setGrnCorrection({ ...grnCorrection, supplierBill: event.target.value })} />
                    </Field>
                    <Field label="Notes">
                      <Input value={grnCorrection.notes} onChange={(event) => setGrnCorrection({ ...grnCorrection, notes: event.target.value })} />
                    </Field>
                  </div>
                  <ReasonPicker key={grnCorrection.id} className="mt-4" use="receipt_correct" label="What was wrong?" onChange={(reason) => setGrnCorrection((current: any) => (current ? { ...current, reason } : current))} />
                  <div className="mt-4 flex justify-end gap-2">
                    <Button variant="outline" onClick={() => setGrnCorrection(null)}>Cancel</Button>
                    <Button disabled={correctState.loading || !grnCorrection.receivedDate || !grnCorrection.reason} onClick={submitGrnCorrection}>
                      {correctState.loading ? "Saving…" : "Save audited correction"}
                    </Button>
                  </div>
                </div>
              ) : null}
              <div className="mt-3">
              <ScrollTable label="Goods receipt lines" maxHeight="60vh">
                <table className="mp-table-skin w-full min-w-[880px] text-left text-xs">
                  <thead className="text-[var(--ink-4)]">
                    <tr>
                      <th>SKU / item</th>
                      <th>Received</th>
                      <th>Accepted</th>
                      <th>Damaged</th>
                      <th>Lot</th>
                      <th>Location</th>
                      {canViewCost ? <th>Cost</th> : null}
                      <th className="text-right">Display</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(grn.lines || []).map((line: any) => {
                      const displayBalance = line.lot?.balances?.find(
                        (row: any) => Number(row.available || 0) > 0,
                      );
                      return (
                      <tr key={line.id}>
                        <td className="py-2">
                          <b>{line.product?.internalCode || line.sku}</b> ·{" "}
                          {line.name}
                        </td>
                        <td>{demandText(line, line.receivedQuantity)}</td>
                        <td>{demandText(line, line.acceptedQuantity)}</td>
                        <td>{demandText(line, line.damagedQuantity)}</td>
                        <td>{line.lot?.lotNumber || line.lotId || "—"}{line.lot?.shade ? <span className="block text-[13px] text-[var(--ink-3)]">Shade {line.lot.shade}</span> : null}</td>
                        <td>
                          {line.lot?.balances
                            ?.map(
                              (row: any) =>
                                row.location?.code || row.locationId,
                            )
                            .join(", ") ||
                            line.location ||
                            "—"}
                        </td>
                        {canViewCost ? <td>{money(line.unitCost)}</td> : null}
                        <td className="py-2 text-right">
                          {line.product?.id && line.lot?.id && displayBalance ? (
                            <Button asChild size="sm" variant="outline">
                              <Link
                                href={`/dashboard/inventory/display-assets?product=${encodeURIComponent(line.product.id)}&lot=${encodeURIComponent(line.lot.id)}&location=${encodeURIComponent(displayBalance.locationId)}`}
                              >
                                <Store className="mr-2 h-3.5 w-3.5" />
                                Move to display
                              </Link>
                            </Button>
                          ) : (
                            <span className="text-[var(--ink-4)]">
                              No available stock
                            </span>
                          )}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollTable>
              </div>
            </article>
          ))}
          {!loading && !grns.length ? (
            <Empty text="No goods receipts match these filters." />
          ) : null}
          <Pager
            page={gPage}
            hasNext={Boolean(data?.goodsReceiptPage?.hasNext)}
            onPage={setGPage}
            total={data?.goodsReceiptPage?.total}
            pageSize={25}
          />
        </section>
      ) : null}
      <ReceiveDrawer
        poId={receivePoId}
        open={Boolean(receivePoId)}
        onClose={() => setReceivePoId(null)}
        onPosted={(grn: any, po: any) => {
          setReceivePoId(null);
          setNotice(`${grn?.grnNumber || "Goods receipt"} posted for ${po?.poNumber || "the PO"}. Stock is in, and waiting orders got their share first.`);
          setNoticeLink(po?.id ? { href: `/dashboard/procurement/po/${po.id}`, label: `Open ${po.poNumber}` } : null);
          setRegisterKey((k) => k + 1);
          void refetch();
        }}
      />
      <ManualGrnDrawer
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        onPosted={(grn: any) => {
          setManualOpen(false);
          setNotice(`${grn?.grnNumber || "Goods receipt"} posted without a PO${grn?.newSupplier ? `; ${grn.newSupplier} was added to the supplier list` : ""}. It is under Goods received.`);
          setNoticeLink(null);
          setRegisterKey((k) => k + 1);
          void refetch();
        }}
      />
    </div>
  );
}

function ProcurementOverview({ summary, loading, onTab }: any) {
  const expected = summary.expectedReceipts || [];
  const work = [
    {
      label: "Demand ready",
      value: Number(summary.openDemand || 0),
      color: "bg-linear-to-r from-rose-600 to-rose-400",
    },
    {
      label: "Draft purchase orders",
      value: Number(summary.draftPurchaseOrders || 0),
      color: "bg-linear-to-r from-amber-600 to-amber-400",
    },
    {
      label: "Sent / in motion",
      value:
        Number(summary.orderedPurchaseOrders || 0) +
        Number(summary.partialPurchaseOrders || 0),
      color: "bg-linear-to-r from-blue-600 to-cyan-400",
    },
    {
      label: "Due for receipt today",
      value: Number(summary.dueTodayPurchaseOrders || 0),
      color: "bg-linear-to-r from-emerald-700 to-emerald-400",
    },
    {
      label: "Completed today",
      value: Number(summary.receiptsToday || 0),
      color: "bg-linear-to-r from-teal-700 to-teal-400",
    },
  ];
  const maxWork = Math.max(1, ...work.map((row) => row.value));
  const kpis = [
    {
      label: "Actionable demand",
      value: summary.openDemand || 0,
      detail: `${summary.orderedDemand || 0} already ordered`,
      tone: "rose",
      icon: ShoppingCart,
    },
    {
      label: "POs in motion",
      value: summary.activePurchaseOrders || 0,
      detail: `${summary.draftPurchaseOrders || 0} draft · ${summary.partialPurchaseOrders || 0} partial`,
      tone: "amber",
      icon: Truck,
    },
    {
      label: "Purchase commitment",
      value:
        Number(summary.valuedPurchaseOrders || 0) > 0
          ? money(summary.activePurchaseOrderValue)
          : "Needs cost",
      detail: `${summary.valuedPurchaseOrders || 0} of ${summary.activePurchaseOrders || 0} active POs valued`,
      tone: "blue",
      icon: CircleDollarSign,
    },
    {
      label: "Receiving today",
      value: summary.receiptsToday || 0,
      detail: `${splitText(summary.acceptedUnitsToday, Math.max(0, Number(summary.receivedSqftToday || 0) - Number(summary.damagedSqftToday || 0)))} accepted${Number(summary.replacementReceiptsToday || 0) ? `, and ${summary.replacementReceiptsToday} replaced by suppliers` : ""}`,
      tone: "emerald",
      icon: PackageCheck,
    },
    {
      label: "Supplier exceptions",
      value:
        Number(summary.overduePurchaseOrders || 0) +
        Number(summary.purchaseOrdersWithoutEta || 0),
      detail: `${summary.overduePurchaseOrders || 0} overdue · ${summary.purchaseOrdersWithoutEta || 0} no ETA`,
      tone: "red",
      icon: AlertTriangle,
    },
  ];
  const priorities = [
    {
      value: summary.overduePurchaseOrders || 0,
      title: "Overdue purchase orders",
      text: "Supplier receipt date has passed",
      tone: "red",
      tab: "orders",
    },
    {
      value: summary.purchaseOrdersWithoutEta || 0,
      title: "POs missing an ETA",
      text: "Add supplier commitment date",
      tone: "amber",
      tab: "orders",
    },
    {
      value: summary.documentExceptionsToday || 0,
      title: "Receipt document gaps today",
      text: "Challan or supplier bill is missing",
      tone: "amber",
      tab: "history",
    },
    {
      value: summary.damagedUnitsToday || 0,
      title: Number(summary.damagedSqftToday || 0) ? `Damaged units received today, and ${sqftText(summary.damagedSqftToday)} of stone` : "Damaged units received today",
      text: "Review exact GRN and lot line",
      tone: "emerald",
      tab: "history",
    },
  ];
  return (
    <section className="stack-5 animate-slide-in">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end">
        <div>
          <p className="text-xs font-bold uppercase tracking-[.18em] text-[#a2322e] dark:text-[var(--brand-700)]">
            Live operating overview
          </p>
          <h2 className="mt-1 font-display text-2xl font-bold">
            Today’s procurement control
          </h2>
          <p className="mt-1 text-sm text-[var(--ink-4)]">
            Source-backed queues, receipts and supplier commitments. Business
            date {summary.businessDate || "—"}.
          </p>
        </div>
        <p className="text-xs text-[var(--ink-4)]">
          {summary.asOf
            ? `Refreshed ${new Date(summary.asOf).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}`
            : loading
              ? "Refreshing…"
              : "Live source"}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {kpis.map((item: any) => (
          <KpiCard key={item.label} {...item} />
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.58fr_1fr]">
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-[0_18px_50px_-38px_rgba(30,20,18,.55)]">
          <div className="flex items-start justify-between border-b border-[var(--line)] p-5">
            <div>
              <h3 className="font-display text-lg font-bold">
                Today’s procurement flow
              </h3>
              <p className="mt-1 text-xs text-[var(--ink-4)]">
                Counts open the relevant operating queue
              </p>
            </div>
            <Button size="sm" variant="outline" onClick={() => onTab("demand")}>
              Open register
              <ArrowRight className="ml-2 h-4 w-4" />
            </Button>
          </div>
          <div className="stack-5 p-5">
            {work.map((row, index) => (
              <button
                key={row.label}
                onClick={() =>
                  onTab(
                    index === 0
                      ? "demand"
                      : index === 4
                        ? "history"
                        : "orders",
                  )
                }
                className="grid w-full grid-cols-[140px_1fr_44px] items-center gap-3 text-left text-sm sm:grid-cols-[170px_1fr_50px]"
              >
                <span className="font-semibold text-[var(--ink-3)]">
                  {row.label}
                </span>
                <span className="h-2.5 overflow-hidden rounded-full bg-[var(--bg-soft)]">
                  <span
                    className={`block h-full rounded-full ${row.color} transition-all duration-700`}
                    style={{
                      width: `${Math.max(row.value ? 8 : 0, (row.value / maxWork) * 100)}%`,
                    }}
                  />
                </span>
                <b className="text-right tabular-nums">
                  {row.value.toLocaleString("en-IN")}
                </b>
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-[0_18px_50px_-38px_rgba(30,20,18,.55)]">
          <div className="border-b border-[var(--line)] p-5">
            <h3 className="font-display text-lg font-bold">Priority work</h3>
            <p className="mt-1 text-xs text-[var(--ink-4)]">
              Ordered by operational risk
            </p>
          </div>
          <div className="stack-2.5 p-4">
            {priorities.map((item: any) => (
              <button
                key={item.title}
                onClick={() => onTab(item.tab)}
                className="group flex w-full items-center gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg-soft)]/50 p-3 text-left transition hover:-translate-y-0.5 hover:border-rose-200 hover:bg-rose-50/50"
              >
                <span
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${item.tone === "red" ? "bg-red-500" : item.tone === "amber" ? "bg-amber-500" : "bg-emerald-500"}`}
                />
                <span className="min-w-0 flex-1">
                  <b className="block text-sm">
                    {Number(item.value).toLocaleString("en-IN")} {item.title}
                  </b>
                  <small className="text-[var(--ink-4)]">{item.text}</small>
                </span>
                <ChevronRight className="h-4 w-4 text-[var(--ink-4)] transition group-hover:translate-x-0.5 group-hover:text-[#9f2d29]" />
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface)] shadow-[0_18px_50px_-38px_rgba(30,20,18,.55)]">
        <div className="flex flex-col justify-between gap-3 border-b border-[var(--line)] p-5 sm:flex-row sm:items-center">
          <div>
            <h3 className="font-display text-lg font-bold">
              Expected inward schedule
            </h3>
            <p className="mt-1 text-xs text-[var(--ink-4)]">
              Earliest supplier commitments with remaining base quantity and
              demand context
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onTab("orders")}
          >
            <CalendarClock className="mr-2 h-4 w-4" />
            Open purchase orders
          </Button>
        </div>
        <ScrollTable label="Expected receipts">
          <table className="mp-table-skin w-full min-w-[820px] text-left text-sm">
            <thead className="bg-[var(--bg-soft)] text-xs font-bold uppercase tracking-[.13em] text-[var(--ink-4)]">
              <tr>
                <th className="px-5 py-3">Due</th>
                <th>PO / supplier</th>
                <th>Lines</th>
                <th>Remaining</th>
                <th>Sales-linked</th>
                <th className="pr-5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--line)]">
              {expected.map((po: any) => (
                <tr key={po.id} className="transition hover:bg-rose-50/35">
                  <td className="px-5 py-4 font-semibold">
                    {formatDue(po.expectedDate)}
                  </td>
                  <td className="py-4">
                    <b>{po.poNumber}</b>
                    <p className="mt-0.5 text-xs text-[var(--ink-4)]">
                      {po.vendorName}
                    </p>
                  </td>
                  <td>{po.lineCount}</td>
                  <td>
                    {splitText(po.remainingQuantity, po.remainingSqft, "pc")}
                  </td>
                  <td>
                    {po.demandLineCount
                      ? `${po.demandLineCount} demand line${po.demandLineCount === 1 ? "" : "s"}`
                      : "Replenishment"}
                  </td>
                  <td className="pr-5">
                    <span
                      className={`rounded-full px-2.5 py-1 text-xs font-semibold ${po.status === "partial_received" ? "bg-blue-50 text-blue-700" : "bg-amber-50 text-amber-800"}`}
                    >
                      {String(po.status).replaceAll("_", " ")}
                    </span>
                  </td>
                </tr>
              ))}
              {!loading && !expected.length ? (
                <tr>
                  <td colSpan={6}>
                    <Empty text="No supplier receipt is currently scheduled." />
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </ScrollTable>
      </div>
      <div className="grid gap-3 rounded-2xl border border-rose-100 bg-[linear-gradient(100deg,#fff8f5,#fffdf8)] p-4 text-xs text-[var(--ink-3)] sm:grid-cols-3">
        <p>
          <b className="text-[var(--ink)]">Quantities</b>
          <br />
          PO and GRN quantities are stored in base pieces; tile box conversions
          are snapshotted.
        </p>
        <p>
          <b className="text-[var(--ink)]">Stock</b>
          <br />
          Posting a GRN creates the exact lot and one reconciled stock-ledger
          movement.
        </p>
        <p>
          <b className="text-[var(--ink)]">No silent receipt</b>
          <br />
          Receiving starts blank and posts only explicitly entered physical
          quantities.
        </p>
      </div>
    </section>
  );
}
function KpiCard({ label, value, detail, tone, icon: Icon }: any) {
  const styles: any = {
    rose: [
      "border-rose-100 bg-linear-to-br from-white to-rose-50/80",
      "bg-rose-100 text-rose-700",
    ],
    amber: [
      "border-amber-100 bg-linear-to-br from-white to-amber-50/80",
      "bg-amber-100 text-amber-700",
    ],
    emerald: [
      "border-emerald-100 bg-linear-to-br from-white to-emerald-50/70",
      "bg-emerald-100 text-emerald-700",
    ],
    red: [
      "border-red-100 bg-linear-to-br from-white to-red-50/70",
      "bg-red-100 text-red-700",
    ],
    blue: [
      "border-blue-100 bg-linear-to-br from-white to-blue-50/70",
      "bg-blue-100 text-blue-700",
    ],
  };
  const display =
    typeof value === "number"
      ? value.toLocaleString("en-IN")
      : String(value || 0);
  return (
    <div
      className={`rounded-2xl border p-4 shadow-[0_14px_36px_-30px_rgba(30,20,18,.65)] transition duration-200 hover:-translate-y-0.5 hover:shadow-md ${styles[tone][0]}`}
    >
      <div className="flex items-start justify-between">
        <p className="text-xs font-bold leading-5 text-[var(--ink-4)]">
          {label}
        </p>
        <span className={`rounded-xl p-2 ${styles[tone][1]}`}>
          <Icon className="h-4 w-4" />
        </span>
      </div>
      <p
        className={`mt-3 font-bold tabular-nums text-[var(--ink)] ${display.length > 9 ? "text-xl" : "text-3xl"}`}
      >
        {display}
      </p>
      <p className="mt-1 min-h-8 text-[11px] leading-4 text-[var(--ink-4)]">
        {detail}
      </p>
    </div>
  );
}
function formatDue(value: any) {
  if (!value) return "ETA not set";
  const date = new Date(value);
  const today = new Date();
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const key = day.format(date);
  const todayKey = day.format(today);
  const tomorrowKey = day.format(new Date(today.getTime() + 86400000));
  if (key === todayKey) return "Today";
  if (key === tomorrowKey) return "Tomorrow";
  return date.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}
function ListToolbar({
  search,
  setSearch,
  status,
  setStatus,
  sort,
  setSort,
  statuses,
  sorts,
  dateFrom,
  setDateFrom,
  dateTo,
  setDateTo,
}: any) {
  return (
    <div className="flex flex-col flex-wrap gap-3 border-b border-[var(--line)] p-4 lg:flex-row lg:flex-wrap lg:items-center">
      <label className="relative min-w-[min(16rem,100%)] flex-1">
        <Search className="absolute left-3 top-3 h-4 w-4 text-[var(--ink-4)]" />
        <Input type="search"
          className="pl-9"
          aria-label="Search this list"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search code, supplier, SKU or document"
        />
      </label>
      <select
        aria-label="Filter status"
        value={status}
        onChange={(e) => setStatus(e.target.value)}
        className="h-10 rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"
      >
        {statuses.map((x: any) => (
          <option key={x[0]} value={x[0]}>
            {x[1]}
          </option>
        ))}
      </select>
      <select
        aria-label="Sort list"
        value={sort}
        onChange={(e) => setSort(e.target.value)}
        className="h-10 rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"
      >
        {sorts.map((x: any) => (
          <option key={x[0]} value={x[0]}>
            {x[1]}
          </option>
        ))}
      </select>
      {setDateFrom ? (
        <label className="flex items-center gap-2 text-xs font-semibold text-[var(--ink-4)]">
          From
          <Input
            aria-label="Filter from date"
            type="date"
            className="w-36"
            value={dateFrom || ""}
            onChange={(event) => setDateFrom(event.target.value)}
          />
        </label>
      ) : null}
      {setDateTo ? (
        <label className="flex items-center gap-2 text-xs font-semibold text-[var(--ink-4)]">
          To
          <Input
            aria-label="Filter to date"
            type="date"
            className="w-36"
            value={dateTo || ""}
            onChange={(event) => setDateTo(event.target.value)}
          />
        </label>
      ) : null}
    </div>
  );
}
function Pager({ page, hasNext, onPage, total, pageSize }: any) {
  const pages = total && pageSize ? Math.max(1, Math.ceil(Number(total) / pageSize)) : null;
  const from = total ? page * pageSize + 1 : 0;
  const to = total ? Math.min(Number(total), (page + 1) * pageSize) : 0;
  return (
    <div className="flex items-center justify-between border-t border-[var(--line)] p-4">
      <span className="text-xs tabular-nums text-[var(--ink-4)]">
        {pages ? <><b className="text-[var(--ink-2)]">{from.toLocaleString("en-IN")}–{to.toLocaleString("en-IN")}</b> of {Number(total).toLocaleString("en-IN")} · Page {page + 1} of {pages}</> : `Page ${page + 1}`}
      </span>
      <div className="flex gap-2">
        <Button size="icon" variant="outline" aria-label="Previous page" disabled={!page} onClick={() => onPage(page - 1)}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button size="icon" variant="outline" aria-label="Next page" disabled={!hasNext} onClick={() => onPage(page + 1)}>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
function Empty({ text }: any) {
  return (
    <div className="grid min-h-36 place-items-center p-8 text-center">
      <div>
        <CheckCircle2 className="mx-auto h-7 w-7 text-emerald-600" />
        <p className="mt-3 text-sm font-semibold">{text}</p>
      </div>
    </div>
  );
}
function PoCommercial({
  form,
  setForm,
  vendors,
  onSubmit,
  disabled,
  title,
  compact = false,
}: any) {
  return (
    <div className={compact ? "" : "mp-panel p-5"}>
      <h2 className="font-semibold">{title}</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Supplier">
          <SearchableSelect
            value={form.vendorId}
            onValueChange={(value) =>
              setForm({ ...form, vendorId: value, vendorName: "" })
            }
            options={vendors.map((vendor: any) => ({
              value: vendor.id,
              label: vendor.name,
              description: [vendor.code, vendor.city].filter(Boolean).join(" · "),
              keywords: [vendor.code, vendor.phone, vendor.email].filter(Boolean).join(" "),
            }))}
            placeholder="Select supplier"
            searchPlaceholder="Search supplier, code or city"
          />
        </Field>
        <Field label="Expected date">
          <Input
            type="date"
            value={form.expectedDate}
            onChange={(e) => setForm({ ...form, expectedDate: e.target.value })}
          />
        </Field>
        {!compact ? (
          <>
            <Field label="Discount %">
              <Input
                type="number"
                min="0"
                max="100"
                value={form.discount}
                onChange={(e) => setForm({ ...form, discount: e.target.value })}
                placeholder="0–100 %"
              />
            </Field>
            <Field label="GST %">
              <Input
                type="number"
                min="0"
                max="100"
                value={form.tax}
                onChange={(e) => setForm({ ...form, tax: e.target.value })}
                placeholder="0–100 %"
              />
            </Field>
            <Field label="Notes">
              <Input
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </Field>
            <div className="flex items-end">
              <Button
                className="w-full"
                disabled={disabled || !form.vendorId}
                onClick={onSubmit}
              >
                Create PO and clear
              </Button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
