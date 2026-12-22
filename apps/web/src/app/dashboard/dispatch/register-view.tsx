"use client";

import { uploadDeliveryProof } from '@/lib/image-upload';
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { gql, useApolloClient, useMutation, useQuery } from "@apollo/client";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useFilterUrl, type FilterValues } from "@/hooks/use-filter-url";
import { SavedViews } from "@/components/saved-views";
import { FilterChips, type ActiveFilter } from "@/components/filter-chips";
import { describeApolloError } from "@/lib/apollo-errors";
import {
  Camera,
  Check,
  ChevronDown,
  ClipboardList,
  Download,
  ExternalLink,
  Package,
  PackageCheck,
  PackageSearch,
  Search,
  Send,
  Truck,
  UserCheck,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QueryErrorBanner } from "@/components/query-state";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { useBusyAction } from "@/hooks/use-busy-action";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { ChallanReasonDialog, TransportDialog, UPDATE_CHALLAN_TRANSPORT, transportFromChallan, transportSummary } from "./challan-actions";
import { BatchWarningList, CashBalanceNote, DeliverCompleteOverride, OrderBalanceNote, isDeliverCompleteRefusal } from "../orders/_components/dispatch-checks";
import { formatBoxQuantity, formatSellingQuantity, refusesPartBox } from "@marble-park/pricing-contract/box-quantity";

// Pick lines count stock in base units: pieces for a tile sold by the box.
// They read in boxes ("37 Box + 5 pc (375 pc)"); anything else as before ("5 pc").
function stockQtyLabel(quantity: unknown, product: any) {
  const qty = formatBoxQuantity(quantity, product);
  return qty.isBoxed ? qty.fullLabel : `${qty.boxes} ${qty.unitLabel.toLowerCase()}`;
}
// Order and dispatch lines count selling units (boxes) and carry pieces per box.
function lineUnits(line: any) {
  return { piecesPerUnit: Number(line?.piecesPerUnit || 1), orderUnit: line?.unit, unit: line?.unit || "PC", piecesPerBox: line?.piecesPerBox, soldBy: line?.soldBy };
}
function sellingQtyLabel(quantity: unknown, line: any) {
  const qty = formatSellingQuantity(quantity, lineUnits(line));
  return qty.isBoxed ? qty.label : String(qty.boxes);
}
// Base-unit quantity on an order line (lot reservations): boxes for a boxed tile.
function lineStockLabel(quantity: unknown, line: any) {
  const qty = formatBoxQuantity(quantity, lineUnits(line));
  return qty.isBoxed ? qty.fullLabel : String(qty.boxes);
}

/** Register filters, each a status the rows show; a line sits under exactly one (besides "Still to send" and "All"). */
const REGISTER_TABS: Array<[string, string, string]> = [
  ['open', 'Still to send', 'Every line with something still to dispatch'],
  ['ready_to_pick', 'Ready to pick', 'All of it is in stock and held for the order'],
  ['partial_ready', 'Part ready', 'Some is held, the rest is waiting for stock'],
  ['pending_inward', 'Pending inward', 'Nothing held yet, waiting for stock to come in'],
  ['needs_reservation', 'Needs reservation', 'Nothing held and nothing on order: reserve stock'],
  ['partial_dispatch', 'Partly dispatched', 'Some has gone out'],
  ['dispatched', 'Dispatched', 'All sent, not all delivered'],
  ['delivered', 'Delivered', 'All delivered'],
  ['cancelled', 'Cancelled', 'Lines of cancelled orders, or cancelled lines'],
  ['all', 'All lines', 'Every line except cancelled ones'],
];
const REGISTER_DEFAULTS: FilterValues = { search: '', state: 'open', brand: '', category: '', location: '', sort: 'inward_first' };
const REGISTER_PAGE = 24;
const REGISTER_LINES = gql`
  query DispatchRegisterPage($search: String, $status: String, $brand: String, $category: String, $locationId: String, $sort: String, $cursor: String, $take: Float) {
    reservedDispatchLines(search: $search, status: $status, brand: $brand, category: $category, locationId: $locationId, sort: $sort, cursor: $cursor, take: $take)
  }
`;

const JOB_PICKS = gql`query DispatchJobPicks($salesOrderIds: [ID!]) { pickLists(salesOrderIds: $salesOrderIds, take: 1000) }`;
const CASH_BALANCES = gql`query DispatchCashBalances($salesOrderIds: [ID!]!) { cashOrderBalances(salesOrderIds: $salesOrderIds) }`;
const DATA = gql`
  query DispatchWorkbench($salesOrderId: ID, $search: String, $status: String, $brand: String, $category: String, $locationId: String, $sort: String, $cursor: String, $take: Float) {
    dispatchQueue(salesOrderId: $salesOrderId)
    pickLists(take: 120)
    stockLocations(status: "active")
    productCategories
    productBrands
    reservedDispatchLines(search: $search, status: $status, brand: $brand, category: $category, locationId: $locationId, sort: $sort, cursor: $cursor, take: $take)
  }
`;
const CREATE_PICK = gql`
  mutation CreatePick($input: CreatePickListInput!) {
    createPickList(input: $input)
  }
`;
const TRANSITION_PICK = gql`
  mutation TransitionPick(
    $id: ID!
    $action: String!
    $input: PickListTransitionInput
  ) {
    transitionPickList(id: $id, action: $action, input: $input)
  }
`;
const CREATE_CHALLAN = gql`
  mutation CreateChallan($input: CreateChallanInput!) {
    createChallan(input: $input) {
      id
      status
      challanNumber
    }
  }
`;
const UPDATE_CHALLAN = gql`
  mutation UpdateChallan($id: ID!, $status: String!) {
    updateChallanStatus(id: $id, status: $status) {
      id
      status
    }
  }
`;
const CONFIRM_DELIVERY = gql`
  mutation ConfirmDelivery($id: ID!, $input: ConfirmDeliveryInput!) {
    confirmDelivery(id: $id, input: $input)
  }
`;

const stages = [
  "ready",
  "picking",
  "picked",
  "packed",
  "completed",
  "challan_created",
  "dispatched",
];

/** The full register: every order line with reservation, inward demand, pick and dispatch figures. For owners and planners. */
export default function DispatchRegister() {
  // From the order page and the order book: ?order=<salesOrderId> shows that one order,
  // &action=pick or &action=challan takes you to the pick or opens the challan form for it.
  const [orderFilter, setOrderFilter] = useState("");
  const [pendingAction, setPendingAction] = useState("");
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    setOrderFilter(query.get('order') || '');
    setPendingAction(query.get('action') || '');
  }, []);
  const showOneOrder = (salesOrderId: string, action = '') => {
    setOrderFilter(salesOrderId);
    setPendingAction(action);
    setRegFilters((current) => ({ ...current, search: '' }));
    const url = new URL(window.location.href);
    url.searchParams.set('order', salesOrderId);
    if (action) url.searchParams.set('action', action); else url.searchParams.delete('action');
    url.searchParams.delete('search');
    window.history.replaceState(null, '', url.toString());
    window.scrollTo({ top: 0 });
  };
  const showAllOrders = () => {
    setOrderFilter('');
    setPendingAction('');
    const url = new URL(window.location.href);
    url.searchParams.delete('order');
    url.searchParams.delete('action');
    window.history.replaceState(null, '', url.toString());
  };
  const [regFilters, setRegFilters] = useState<FilterValues>(REGISTER_DEFAULTS);
  const [moreLinesError, setMoreLinesError] = useState('');
  const { fromAddress: regFromAddress, ready: regAddressRead } = useFilterUrl(regFilters, REGISTER_DEFAULTS, setRegFilters);
  const { search: registerSearch, state: registerStatus, brand: registerBrand, category: registerCategory, location: registerLocation, sort: registerSort } = regFilters;
  const pickRegister = (patch: FilterValues) => { setMoreLinesError(''); setRegFilters((current) => ({ ...current, ...patch })); };
  const [expandedLine, setExpandedLine] = useState<Record<string, boolean>>({});
  const debouncedRegisterSearch = useDebouncedValue(registerSearch.trim(), 300);
  const [locationByJob, setLocationByJob] = useState<Record<string, string>>(
    {},
  );
  const [packQty, setPackQty] = useState<Record<string, number>>({});
  const [deliveryId, setDeliveryId] = useState("");
  const [delivery, setDelivery] = useState({
    receivedByName: "",
    receivedByPhone: "",
    proofType: "manual",
    proofUrl: "",
    notes: "",
  });
  const [uploadingProof, setUploadingProof] = useState(false);
  const [proofError, setProofError] = useState("");
  const [jobsShown, setJobsShown] = useState(10);
  const { isBusy: actionBusy, run: runAction } = useBusyAction();
  // Blocks a second tap on any floor action until the first one finishes.
  // The error itself is shown by the shared error notice; the catch only stops an "uncaught promise" in the console.
  const guard = (key: string, fn: (...args: any[]) => Promise<any>) => (...args: any[]) => runAction(key, () => fn(...args)).catch(() => undefined);
  // Transport form for a new challan ({ job, pick, specialLines }) or for correcting one ({ challan }).
  const [transportFor, setTransportFor] = useState<{ job: any; pick?: any; specialLines?: any[]; challan?: any } | null>(null);
  // "Deliver complete only" orders: the owner's reason for sending a part anyway (after the server refuses it).
  const [overrideReason, setOverrideReason] = useState("");
  const [reasonFor, setReasonFor] = useState<{ challan: any; kind: "cancel" | "failed" } | null>(null);
  const [updateTransport, transportState] = useMutation(UPDATE_CHALLAN_TRANSPORT, { onCompleted: () => refetch() });
  const { data, error, loading, refetch } = useQuery(DATA, {
    variables: {
      // With ?order=<id> the work queue loads that order's jobs, however old (not just the latest 80).
      salesOrderId: orderFilter || undefined,
      // One order is asked for by its id (the register matches it exactly); otherwise the typed search.
      search: orderFilter || debouncedRegisterSearch || undefined,
      // One order: every line of it, whatever its state.
      status: orderFilter ? 'all' : registerStatus || undefined,
      brand: registerBrand || undefined,
      category: registerCategory || undefined,
      locationId: registerLocation || undefined,
      sort: registerSort,
      take: REGISTER_PAGE,
    },
    skip: !regAddressRead,
    pollInterval: 120000,
    skipPollAttempt: () => typeof document !== "undefined" && document.hidden,
    fetchPolicy: "cache-and-network",
  });
  const [createPick, createPickState] = useMutation(CREATE_PICK, {
    onCompleted: () => refetch(),
  });
  const [transitionPick, pickState] = useMutation(TRANSITION_PICK, {
    onCompleted: () => refetch(),
  });
  const [createChallan, challanState] = useMutation(CREATE_CHALLAN, {
    onCompleted: () => refetch(),
  });
  const [updateChallan, updateState] = useMutation(UPDATE_CHALLAN, {
    onCompleted: () => refetch(),
  });
  const [confirmDelivery, deliveryState] = useMutation(CONFIRM_DELIVERY, {
    onCompleted: () => {
      setDeliveryId("");
      setDelivery({
        receivedByName: "",
        receivedByPhone: "",
        proofType: "manual",
        proofUrl: "",
        notes: "",
      });
      refetch();
    },
  });
  const jobs = useMemo<any[]>(
    () => data?.dispatchQueue || [],
    [data?.dispatchQueue],
  );
  // The newest picks come with the page; the picks of every order with a job card are asked for by
  // order, so an older order's pick is never missing from its card.
  const jobOrderIds = useMemo(() => Array.from(new Set(((data?.dispatchQueue || []) as any[]).map((job: any) => String(job.salesOrderId || '')).filter(Boolean))).sort(), [data?.dispatchQueue]);
  const { data: jobPickData, refetch: refetchJobPicks } = useQuery(JOB_PICKS, { variables: { salesOrderIds: jobOrderIds }, skip: !jobOrderIds.length, fetchPolicy: 'cache-and-network', errorPolicy: 'ignore' });
  // Whenever the page data refreshes (after any action, or the 2-minute refresh), read these again too.
  const lastPageData = useRef<any>(null);
  useEffect(() => {
    if (!data || lastPageData.current === data) return;
    const first = lastPageData.current === null;
    lastPageData.current = data;
    if (!first && jobOrderIds.length) void refetchJobPicks().catch(() => undefined);
  }, [data, jobOrderIds.length, refetchJobPicks]);
  const picks: any[] = useMemo(() => {
    const seen = new Set<string>();
    // The page's own picks first: they are the freshest after an action.
    return [...(data?.pickLists || []), ...(jobPickData?.pickLists || [])].filter((pick: any) => (seen.has(pick.id) ? false : (seen.add(pick.id), true)))
      .sort((a: any, b: any) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }, [jobPickData?.pickLists, data?.pickLists]);
  const reservedRegister = data?.reservedDispatchLines || { items: [], summary: {}, total: 0 };
  // Page one comes with the work queue above (and refreshes with it). Further pages are asked for
  // after the cursor of the page before, kept here and added below page one. When page one refreshes
  // for the same filters (after an action, or the 2-minute refresh), the pages kept are read again so
  // no row shows an old state; new filters start the list over.
  const apollo = useApolloClient();
  const registerVariables = useMemo(() => ({ search: orderFilter || debouncedRegisterSearch || undefined, status: orderFilter ? 'all' : registerStatus || undefined, brand: registerBrand || undefined, category: registerCategory || undefined, locationId: registerLocation || undefined, sort: registerSort }), [orderFilter, debouncedRegisterSearch, registerStatus, registerBrand, registerCategory, registerLocation, registerSort]);
  const registerKey = JSON.stringify(registerVariables);
  const [morePages, setMorePages] = useState<{ key: string; items: any[]; nextCursor: string | null; pages: number }>({ key: '', items: [], nextCursor: null, pages: 0 });
  const [loadingMoreLines, setLoadingMoreLines] = useState(false);
  const fetchingLines = useRef(false);
  const extrasCurrent = morePages.key === registerKey && morePages.pages > 0;
  const registerNextCursor: string | null = extrasCurrent ? morePages.nextCursor : (data?.reservedDispatchLines?.nextCursor || null);
  const reservedRows: any[] = useMemo(() => {
    const seen = new Set<string>();
    return [...(reservedRegister.items || []), ...(extrasCurrent ? morePages.items : [])].filter((row: any) => (seen.has(row.id) ? false : (seen.add(row.id), true)));
  }, [reservedRegister.items, extrasCurrent, morePages.items]);
  const readLinePages = useCallback(async (after: string | null, pages: number) => {
    let items: any[] = [];
    let cursor = after;
    for (let index = 0; index < pages && cursor; index += 1) {
      const result: any = await apollo.query({ query: REGISTER_LINES, variables: { ...registerVariables, cursor, take: REGISTER_PAGE }, fetchPolicy: 'no-cache' });
      const page = result.data?.reservedDispatchLines || {};
      items = items.concat(page.items || []);
      cursor = page.nextCursor || null;
    }
    return { items, nextCursor: cursor };
  }, [apollo, registerVariables]);
  const loadMoreLines = useCallback(async () => {
    if (!registerNextCursor || fetchingLines.current) return;
    fetchingLines.current = true; setLoadingMoreLines(true); setMoreLinesError('');
    const key = registerKey;
    try {
      const next = await readLinePages(registerNextCursor, 1);
      setMorePages((current) => {
        if (key !== registerKey) return current;
        const prior = current.key === key ? current : { items: [], pages: 0 };
        return { key, items: [...prior.items, ...next.items], nextCursor: next.nextCursor, pages: prior.pages + 1 };
      });
    } catch (failure) {
      setMoreLinesError(describeApolloError(failure, 'DispatchRegisterPage').message);
    } finally {
      fetchingLines.current = false; setLoadingMoreLines(false);
    }
  }, [registerNextCursor, registerKey, readLinePages]);
  // Page one refreshed for the same filters: read the kept pages again from its new cursor.
  const firstRegisterPage = data?.reservedDispatchLines;
  const lastFirstPage = useRef<any>(null);
  useEffect(() => {
    if (!firstRegisterPage || lastFirstPage.current === firstRegisterPage) return;
    const previous = lastFirstPage.current;
    lastFirstPage.current = firstRegisterPage;
    if (!previous || morePages.key !== registerKey || !morePages.pages) return;
    const pages = morePages.pages;
    readLinePages(firstRegisterPage.nextCursor || null, pages)
      .then((next) => setMorePages((current) => (current.key === registerKey ? { key: registerKey, items: next.items, nextCursor: next.nextCursor, pages } : current)))
      .catch(() => undefined);
  }, [firstRegisterPage, morePages.key, morePages.pages, registerKey, readLinePages]);
  const registerCounts = reservedRegister.summary?.statusCounts || null;
  const tabName = (value: string) => REGISTER_TABS.find(([key]) => key === value)?.[1] || value;
  const registerChips: ActiveFilter[] = orderFilter ? [] : [
    registerSearch ? { key: 'search', label: `Search: ${registerSearch}`, onRemove: () => pickRegister({ search: '' }) } : null,
    registerStatus !== REGISTER_DEFAULTS.state ? { key: 'state', label: tabName(registerStatus), onRemove: () => pickRegister({ state: REGISTER_DEFAULTS.state }) } : null,
    registerBrand ? { key: 'brand', label: `Brand: ${registerBrand}`, onRemove: () => pickRegister({ brand: '' }) } : null,
    registerCategory ? { key: 'category', label: `Category: ${registerCategory}`, onRemove: () => pickRegister({ category: '' }) } : null,
    registerLocation ? { key: 'location', label: `Location: ${(data?.stockLocations || []).find((row: any) => row.id === registerLocation)?.name || 'selected'}`, onRemove: () => pickRegister({ location: '' }) } : null,
  ].filter(Boolean) as ActiveFilter[];
  const locations = (data?.stockLocations || []).filter(
    (row: any) => row.code !== "IN-TRANSIT",
  );
  const registerBrands: string[] = [...(data?.productBrands || [])].filter(Boolean).sort();
  const registerCategories: string[] = [...(data?.productCategories || [])].filter(Boolean).sort();
  const defaultLocation =
    locations.find((row: any) => row.defaultStockScope)?.id ||
    locations[0]?.id ||
    "";
  const activeJobs = useMemo(
    () =>
      jobs.filter(
        (job: any) =>
          (job.status !== "delivered" ||
            job.lines?.some((line: any) => Number(line.remainingQty) > 0)) &&
          (!orderFilter || job.salesOrderId === orderFilter),
      ),
    [jobs, orderFilter],
  );
  // Balance due on the cash orders whose cards are on screen: one query for all of them.
  const shownOrderIds = useMemo(() => Array.from(new Set(activeJobs.slice(0, jobsShown).map((job: any) => String(job.salesOrderId || "")).filter(Boolean))).sort(), [activeJobs, jobsShown]);
  const { data: balanceData } = useQuery(CASH_BALANCES, { variables: { salesOrderIds: shownOrderIds }, skip: !shownOrderIds.length, errorPolicy: "ignore", fetchPolicy: "cache-and-network" });
  const balanceByOrder = useMemo(() => new Map<string, number>(((balanceData?.cashOrderBalances || []) as any[]).map((row: any) => [row.salesOrderId, Number(row.balance || 0)])), [balanceData]);
  const busy =
    createPickState.loading ||
    pickState.loading ||
    challanState.loading ||
    updateState.loading ||
    deliveryState.loading ||
    actionBusy();
  const firstLoad = loading && !data;
  useUnsavedChanges(Boolean(deliveryId && (delivery.receivedByName.trim() || delivery.receivedByPhone.trim() || delivery.notes.trim() || delivery.proofUrl)), "A delivery proof is half filled in. Leave without saving?");
  // CSV of every line matching the filters (not only those loaded), read page by page.
  const [exportingRegister, setExportingRegister] = useState(false);
  const exportRegister = async () => {
    if (exportingRegister) return;
    setExportingRegister(true);
    let rows: any[] = [];
    try {
      let cursor: string | null = null;
      do {
        const result: any = await apollo.query({ query: REGISTER_LINES, variables: { ...registerVariables, cursor: cursor || undefined, take: 100 }, fetchPolicy: 'no-cache' });
        const page = result.data?.reservedDispatchLines || {};
        rows = rows.concat(page.items || []);
        cursor = page.nextCursor || null;
      } while (cursor && rows.length < 5000);
    } catch (failure) {
      setMoreLinesError(`The CSV could not be made: ${describeApolloError(failure, 'DispatchRegisterPage').message}`);
      setExportingRegister(false);
      return;
    }
    setExportingRegister(false);
    const quote = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const csv = [['Order','Customer','SKU','Item','Brand','State','Ordered','Reserved','Waiting','Dispatched','Left'], ...rows.map((row: any) => [row.order?.orderNumber,row.customer?.name,row.sku,row.name,row.brand,tabName(row.status),row.orderedQuantity,row.reservedQuantity,row.backorderedQuantity,row.dispatchedQuantity,row.leftToDispatch])].map((line) => line.map(quote).join(',')).join('\n');
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); link.download = `marble-park-dispatch-lines-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(link.href);
  };
  const uploadProof = async (file?: File) => {
    if (!file) return;
    setUploadingProof(true);
    setProofError("");
    try {
      const proofUrl = await uploadDeliveryProof(file);
      setDelivery((current) => ({ ...current, proofUrl }));
    } catch (caught: any) {
      setProofError(caught?.message || "Photo upload failed");
    } finally {
      setUploadingProof(false);
    }
  };

  function pickFor(job: any) {
    return picks.find(
      (pick: any) =>
        pick.salesOrderId === job.salesOrderId &&
        !["cancelled", "dispatched"].includes(pick.status),
    );
  }

  // Arriving with ?order=...&action=...: once the order's work card is loaded, take the user to it.
  useEffect(() => {
    if (!orderFilter || !pendingAction || firstLoad) return;
    const job = activeJobs.find((row: any) => row.salesOrderId === orderFilter);
    setPendingAction("");
    if (!job) return;
    if (pendingAction === "challan") {
      const pick = pickFor(job);
      const specialReady = (job.lines || []).filter((line: any) => line.specialOrder && line.salesOrderLineId && Number(line.dispatchableQty) > 0);
      if (pick && pick.status === "completed") setTransportFor({ job, pick });
      else if (specialReady.length) setTransportFor({ job, specialLines: specialReady });
    }
    window.requestAnimationFrame(() => {
      document.getElementById(`dispatch-job-${job.id}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
      if (pendingAction === "pick") (document.getElementById(`dispatch-pick-${job.id}`) as HTMLElement | null)?.focus();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderFilter, pendingAction, firstLoad, activeJobs, picks]);

  async function actPick(pick: any, action: string) {
    let input: any = undefined;
    if (action === "pick")
      input = {
        lines: JSON.stringify(
          pick.lines.map((line: any) => ({
            pickLineId: line.id,
            pickedQuantity: line.requestedQuantity,
          })),
        ),
      };
    if (action === "pack")
      input = {
        lines: JSON.stringify(
          pick.lines.map((line: any) => ({
            pickLineId: line.id,
            packedQuantity: Number(packQty[line.id] ?? line.requestedQuantity),
          })),
        ),
      };
    await runAction(`pick:${pick.id}`, () => transitionPick({ variables: { id: pick.id, action, input } }));
  }

  // The menu shows this page to some roles whose rights do not cover dispatch: say so calmly.
  if (error && isAccessRefused(error) && !data) return <NoAccessState area="dispatch" pageTitle="Dispatch" />;

  return (
    <div className="space-y-5 pb-10">
      <TransportDialog
        open={Boolean(transportFor)}
        onOpenChange={(open) => { if (!open) { setTransportFor(null); setOverrideReason(""); } }}
        title={transportFor?.challan ? `Transport for ${transportFor.challan.challanNumber}` : "Create challan"}
        confirmLabel={transportFor?.challan ? "Save transport" : "Create challan"}
        initial={transportFor?.challan ? transportFromChallan(transportFor.challan) : undefined}
        busy={challanState.loading || transportState.loading}
        onSubmit={async (values) => {
          const target = transportFor;
          if (!target) return;
          try {
            if (target.challan) {
              await updateTransport({ variables: { id: target.challan.id, input: values } });
            } else {
              await runAction("create-challan", () => createChallan({
                variables: {
                  input: {
                    jobId: target.job.id,
                    pickListId: target.pick?.id,
                    ...values,
                    driverPhone: values.driverPhone || undefined,
                    ...(overrideReason.trim() && isDeliverCompleteRefusal(challanState.error?.message) ? { overrideDeliverComplete: { reason: overrideReason.trim() } } : {}),
                    packages: 1,
                    lines: target.specialLines?.length
                      ? JSON.stringify(target.specialLines.map((line: any) => ({ salesOrderLineId: line.salesOrderLineId, dispatchQty: Number(line.dispatchableQty) })))
                      : undefined,
                  },
                },
              }));
            }
            setTransportFor(null);
            setOverrideReason("");
          } catch {
            // Shown in the error banner at the top of the page.
          }
        }}
      >
        {!transportFor?.challan && transportFor?.job?.salesOrderId ? <BatchWarningList salesOrderId={transportFor.job.salesOrderId} pickListId={transportFor.pick?.id} /> : null}
        {transportFor?.job?.salesOrderId || transportFor?.challan?.salesOrderId ? <OrderBalanceNote salesOrderId={transportFor?.job?.salesOrderId || transportFor?.challan?.salesOrderId} /> : null}
        {transportState.error || challanState.error ? (
          <p role="alert" className="text-sm font-semibold text-[var(--danger-fg)]">{(transportState.error || challanState.error)?.message}</p>
        ) : null}
        {!transportFor?.challan ? <DeliverCompleteOverride errorMessage={challanState.error?.message} value={overrideReason} onChange={setOverrideReason} /> : null}
      </TransportDialog>
      <ChallanReasonDialog
        challan={reasonFor?.challan || null}
        kind={reasonFor?.kind || "cancel"}
        onClose={() => setReasonFor(null)}
        onDone={() => refetch()}
      />
      {[
        error,
        createPickState.error,
        pickState.error,
        challanState.error,
        updateState.error,
        deliveryState.error,
      ]
        .filter(Boolean)
        .map((item: any, index) => (
          <QueryErrorBanner key={index} error={item} onRetry={index === 0 ? () => refetch() : undefined} />
        ))}
      <header className="mp-page-header">
        <div className="min-w-0">
          <p className="mp-eyebrow">
            Warehouse fulfilment
          </p>
          <h1 className="mp-page-title">
            Pick, pack and partial dispatch
          </h1>
          <p className="mp-page-sub">
            Each batch starts from reserved stock and names the exact inward lot
            and location. Pack less than requested to dispatch a partial batch;
            the balance stays reserved for the next pick.
          </p>
        </div>
        <div className="mp-page-actions">
          <Button asChild variant="outline">
            <Link href="/dashboard/dispatch">
              <Truck className="mr-2 h-4 w-4" />
              Dispatch team view
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/dashboard/pending-inward">
              <PackageSearch className="mr-2 h-4 w-4" />
              Pending inward
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/dashboard/inventory/labels">
              <Package className="mr-2 h-4 w-4" />
              Scan labels
            </Link>
          </Button>
        </div>
      </header>
      <section className="mp-panel overflow-hidden">
        <div className="flex flex-col justify-between gap-4 border-b border-[var(--line)] p-5 xl:flex-row xl:items-end">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[var(--brand-700)]">Reserved dispatch register</p>
            <h2 className="mt-1 text-2xl font-bold text-[var(--ink)]">What is ready, blocked or still owed</h2>
            <p className="mt-1 max-w-3xl text-sm font-semibold leading-6 text-[var(--ink-4)]">This register is line-level and paginated. It reconciles each sales-order line to its reservation, inward demand, pick and dispatch quantities.</p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs font-black uppercase tracking-wider text-[var(--ink-4)]">
            <span className="rounded-xl bg-emerald-50 px-3 py-2 text-emerald-800">Ready {reservedRegister.summary?.unitText?.readyToPick ?? (reservedRegister.summary?.readyToPick || 0)}</span>
            <span className="rounded-xl bg-amber-50 px-3 py-2 text-amber-900">Inward {reservedRegister.summary?.unitText?.pendingInward ?? (reservedRegister.summary?.pendingInward || 0)}</span>
            <span className="rounded-xl bg-blue-50 px-3 py-2 text-blue-800">Left {reservedRegister.summary?.unitText?.leftToDispatch ?? (reservedRegister.summary?.leftToDispatch || 0)}</span>
          </div>
        </div>
        {orderFilter ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--brand-50)] px-4 py-3 text-sm font-semibold text-[var(--ink-2)]">
            <span>
              Showing one order{reservedRows[0]?.order?.orderNumber ? `: ${reservedRows[0].order.orderNumber}` : ""}.{" "}
              <Link href={`/dashboard/orders/${orderFilter}`} className="font-black text-[var(--brand-700)] underline">Open order page</Link>
            </span>
            <button type="button" onClick={showAllOrders} className="inline-flex min-h-9 items-center rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-xs font-black uppercase">Show all orders</button>
          </div>
        ) : null}
        {orderFilter ? null : <div className="space-y-3 border-b border-[var(--line)] bg-[var(--muted)] p-4">
          <div className="flex items-center gap-2 overflow-x-auto pb-1 custom-scrollbar" role="group" aria-label="Line state">
            {REGISTER_TABS.map(([value, label, hint]) => { const count = registerCounts ? registerCounts[value] : undefined; return <button key={value} type="button" title={hint} aria-pressed={registerStatus === value} onClick={() => pickRegister({ state: value })} className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-black uppercase tracking-wider ${registerStatus === value ? 'bg-[var(--ink)] text-[var(--surface)]' : 'bg-[var(--surface)] text-[var(--ink-3)]'}`}>{label}{count !== undefined ? <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${registerStatus === value ? 'bg-[var(--surface)]/20' : 'bg-[var(--muted)] text-[var(--ink-4)]'}`}>{Number(count).toLocaleString('en-IN')}</span> : null}</button>; })}
          </div>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-7">
            <label className="relative min-w-0 flex-1 xl:col-span-2">
              <span className="sr-only">Search dispatch lines</span>
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" />
              <Input type="search" value={registerSearch} onChange={(event) => pickRegister({ search: event.target.value })} placeholder="Search order or quote no., customer, mobile, SKU or brand" className="h-10 rounded-xl bg-[var(--surface)] pl-10" />
            </label>
            <select value={registerBrand} onChange={(event) => pickRegister({ brand: event.target.value })} aria-label="Filter dispatch by brand" className="h-10 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All brands</option>{registerBrands.map((value) => <option key={value}>{value}</option>)}</select>
            <select value={registerCategory} onChange={(event) => pickRegister({ category: event.target.value })} aria-label="Filter dispatch by category" className="h-10 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All categories</option>{registerCategories.map((value) => <option key={value}>{value}</option>)}</select>
            <select value={registerLocation} onChange={(event) => pickRegister({ location: event.target.value })} aria-label="Filter dispatch by location" className="h-10 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All locations</option>{locations.map((row: any) => <option key={row.id} value={row.id}>{row.name || row.code}</option>)}</select>
            <select value={registerSort} onChange={(event) => pickRegister({ sort: event.target.value })} aria-label="Sort dispatch lines" className="h-10 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="inward_first">Waiting for stock first</option><option value="oldest">Oldest first</option><option value="newest">Newest first</option><option value="quantity_desc">Quantity, high to low</option></select>
            <div className="grid grid-cols-2 gap-2">
              <SavedViews page="dispatch" filters={regFilters} defaults={REGISTER_DEFAULTS} onApply={(next) => { setMoreLinesError(''); setRegFilters(next); }} applyDefault={regAddressRead && !regFromAddress && !orderFilter} />
              <button type="button" onClick={() => void exportRegister()} disabled={exportingRegister} aria-busy={exportingRegister || undefined} title="Download every line matching these filters" className="inline-flex h-11 items-center justify-center rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-black uppercase disabled:opacity-50"><Download className="mr-2 h-4 w-4" />{exportingRegister ? '…' : 'CSV'}</button>
            </div>
          </div>
          <FilterChips filters={registerChips} onClearAll={() => { setMoreLinesError(''); setRegFilters({ ...REGISTER_DEFAULTS }); }} resultText={data?.reservedDispatchLines ? `${Number(reservedRegister.total || 0).toLocaleString('en-IN')} line${Number(reservedRegister.total || 0) === 1 ? '' : 's'}` : undefined} />
        </div>}
        <div className="divide-y divide-[var(--line)]">
          {reservedRows.length ? reservedRows.map((row: any) => <article key={row.id} className="p-4 lg:p-5"><div className="grid gap-4 lg:grid-cols-[1fr_1.3fr_1fr_1.2fr_auto] lg:items-center"><div><p className="font-black text-[var(--ink)]">{row.salesOrderId ? <Link href={`/dashboard/orders/${row.salesOrderId}`} className="hover:underline">{row.order?.orderNumber || row.salesOrderId}</Link> : (row.order?.orderNumber || row.salesOrderId)}</p><p className="text-xs font-semibold text-[var(--ink-4)]">{row.customer?.name || 'Customer'}{row.customer?.city ? ` · ${row.customer.city}` : ''}</p></div><div><p className="truncate font-bold text-[var(--ink)]">{row.name}</p><p className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-4)]">{row.sku} · {row.brand || 'Unbranded'}</p></div><div className="grid grid-cols-3 gap-2 text-center"><div><p className="font-black">{sellingQtyLabel(row.orderedQuantity, row)}</p><p className="text-xs font-black uppercase text-[var(--ink-5)]">Ordered</p></div><div><p className="font-black text-blue-700">{sellingQtyLabel(row.reservedQuantity, row)}</p><p className="text-xs font-black uppercase text-[var(--ink-5)]">Reserved</p></div><div><p className="font-black text-amber-800">{sellingQtyLabel(row.leftToDispatch, row)}</p><p className="text-xs font-black uppercase text-[var(--ink-5)]">Left</p></div></div><div><StatusPill tone={row.status === 'ready_to_pick' || row.status === 'delivered' ? 'success' : row.status === 'partial_ready' ? 'info' : row.status === 'pending_inward' ? 'warning' : row.status === 'cancelled' ? 'danger' : 'neutral'}>{row.status === 'partial_ready' ? `Part ready: ${sellingQtyLabel(row.readyToPick, row)} can go now` : row.status === 'cancelled' ? 'Cancelled' : row.status === 'delivered' ? 'Delivered' : String(row.nextAction || row.status).replaceAll('_', ' ')}</StatusPill>{row.status === 'partial_ready' ? <p className="mt-1 text-xs font-semibold text-[var(--ink-4)]">{sellingQtyLabel(row.backorderedQuantity, row)} still waiting{row.purchaseDemand?.status ? ` (${String(row.purchaseDemand.status).replaceAll('_', ' ')})` : ''}</p> : null}</div><div className="flex gap-2">{['cancelled', 'delivered'].includes(row.status) ? null : row.status === 'pending_inward' || !row.salesOrderId ? <Button asChild size="sm"><Link href={row.nextActionHref || '/dashboard/dispatch'}><ExternalLink className="mr-2 h-3.5 w-3.5" />Act</Link></Button> : <Button size="sm" onClick={() => showOneOrder(row.salesOrderId, ['ready_to_pick', 'partial_ready'].includes(row.status) ? 'pick' : '')}><ExternalLink className="mr-2 h-3.5 w-3.5" />Act</Button>}<button type="button" aria-expanded={Boolean(expandedLine[row.id])} onClick={() => setExpandedLine((current) => ({ ...current, [row.id]: !current[row.id] }))} aria-label="Show line details" className="min-h-11 min-w-11 rounded-lg border border-[var(--line)] px-2"><ChevronDown className={`h-4 w-4 ${expandedLine[row.id] ? 'rotate-180' : ''}`} /></button></div></div>{expandedLine[row.id] ? <div className="mt-4 grid gap-3 border-t border-[var(--line)] pt-4 md:grid-cols-3"><div><p className="text-xs font-black uppercase text-[var(--ink-5)]">Lot reservations</p>{(row.lotAllocations || []).map((lot: any) => <p key={lot.id} className="mt-1 text-xs font-bold">{lot.lot?.lotNumber || lot.lotId} · {lot.location?.name || lot.locationId} · {lineStockLabel(lot.quantity, row)}</p>)}</div><div><p className="text-xs font-black uppercase text-[var(--ink-5)]">Open picks</p><p className="mt-1 text-xs font-bold">{(row.openPickLines || []).length} active pick line(s)</p></div><div><p className="text-xs font-black uppercase text-[var(--ink-5)]">Dispatch history</p><p className="mt-1 text-xs font-bold">{(row.dispatchLines || []).length} dispatch line(s) · {sellingQtyLabel(row.dispatchedQuantity, row)} sent</p></div></div> : null}</article>) : firstLoad ? <div className="space-y-3 p-5" aria-busy="true"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div> : error ? <EmptyState title="Could not load the dispatch register" description="Check your connection and try again." action={<Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button>} /> : <div className="px-5 py-12 text-center text-sm font-semibold text-[var(--ink-4)]">No reserved or outstanding lines match this view.</div>}
        </div>
        {reservedRows.length ? <div className="flex flex-wrap items-center justify-center gap-3 border-t border-[var(--line)] p-3 text-center">
          <p className="text-xs font-bold text-[var(--ink-4)]" aria-live="polite">Showing {reservedRows.length.toLocaleString('en-IN')} of {Number(reservedRegister.total || reservedRows.length).toLocaleString('en-IN')} lines{registerNextCursor ? '' : ' · end of the list'}</p>
          {registerNextCursor ? <button type="button" disabled={loadingMoreLines} aria-busy={loadingMoreLines || undefined} onClick={() => void loadMoreLines()} className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-2 text-xs font-black uppercase tracking-wider text-[var(--brand-700)] disabled:opacity-50">{loadingMoreLines ? 'Loading more lines…' : moreLinesError ? 'Try again' : 'Load more lines'}</button> : null}
          {moreLinesError ? <p role="alert" className="basis-full text-xs font-semibold text-[var(--danger-fg)]">{moreLinesError}</p> : null}
        </div> : null}
      </section>
      <div className="grid gap-4 xl:grid-cols-2">
        {firstLoad ? <div className="col-span-full space-y-3" aria-busy="true"><Skeleton className="h-40 w-full" /><Skeleton className="h-40 w-full" /></div> : null}
        {activeJobs.slice(0, jobsShown).map((job: any) => {
          const pick = pickFor(job);
          // Default to the active location holding most of this order's unpicked reserved stock.
          const pickableDefault = (job.pickableLocations || []).find((row: any) =>
            locations.some((location: any) => location.id === row.locationId),
          )?.locationId;
          const locationId = locationByJob[job.id] || pickableDefault || defaultLocation;
          const remaining =
            job.lines?.filter((line: any) => Number(line.remainingQty) > 0) ||
            [];
          const ready = remaining.filter(
            (line: any) => line.status === "ready",
          );
          const pending = remaining.filter(
            (line: any) => line.status === "pending_inward",
          );
          return (
            <article key={job.id} id={`dispatch-job-${job.id}`} className={`mp-panel scroll-mt-4 overflow-hidden ${orderFilter ? "ring-2 ring-[var(--brand-500)]" : ""}`}>
              <div className="flex flex-col justify-between gap-3 border-b border-[var(--line)] p-4 sm:flex-row sm:items-start">
                <div>
                  <p className="text-xs font-semibold text-[var(--ink-4)]">
                    {job.salesOrderId ? (
                      <Link href={`/dashboard/orders/${job.salesOrderId}`} className="font-black text-[var(--brand-700)] hover:underline">
                        {job.salesOrder?.orderNumber || job.quote?.quoteNumber}
                      </Link>
                    ) : (
                      job.salesOrder?.orderNumber || job.quote?.quoteNumber
                    )}
                  </p>
                  <h2 className="mt-1 text-lg font-semibold text-[var(--ink)]">
                    {job.customer?.name || "Customer"}
                  </h2>
                  <p className="mt-1 text-xs text-[var(--ink-4)]">
                    {job.siteAddress || "Delivery address pending"}
                  </p>
                  {job.salesOrderId && balanceByOrder.get(job.salesOrderId) ? <CashBalanceNote due={balanceByOrder.get(job.salesOrderId)!} orderId={job.salesOrderId} className="mt-2" /> : null}
                </div>
                <div className="flex gap-2">
                  <span className="rounded bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700">
                    {ready.length} ready
                  </span>
                  {pending.length ? (
                    <span className="rounded bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700">
                      {pending.length} inward pending
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="border-b border-[var(--line)] p-4">
                <div className="flex items-center gap-1 overflow-x-auto pb-1">
                  {stages.slice(0, 6).map((stage, index) => {
                    const current = pick ? stages.indexOf(pick.status) : -1;
                    return (
                      <div key={stage} className="flex min-w-fit items-center">
                        <span
                          className={`grid h-6 w-6 place-items-center rounded-full text-xs font-bold ${current >= index ? "bg-[var(--brand-700)] text-[var(--surface)]" : "bg-[var(--bg-soft)] text-[var(--ink-4)]"}`}
                        >
                          {index + 1}
                        </span>
                        <span
                          className={`ml-1 text-xs font-semibold ${current >= index ? "text-[var(--ink)]" : "text-[var(--ink-5)]"}`}
                        >
                          {stage.replace("_", " ")}
                        </span>
                        {index < 5 ? (
                          <span className="mx-2 h-px w-4 bg-[var(--line)]" />
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="p-4">
                {!pick ? (
                  <div className="space-y-3">
                    <div className="divide-y divide-[var(--line)] rounded-md border border-[var(--line)]">
                      {remaining.map((line: any) => (
                        <div
                          key={line.lineKey || line.productId}
                          className="flex items-center justify-between gap-3 p-3 text-sm"
                        >
                          <div>
                            <p className="font-semibold text-[var(--ink)]">
                              {line.name}
                            </p>
                            <p className="text-xs text-[var(--ink-4)]">
                              Ordered {sellingQtyLabel(line.orderedQty, line)} · remaining{" "}
                              {sellingQtyLabel(line.remainingQty, line)}
                            </p>
                          </div>
                          <span
                            className={
                              line.status === "ready"
                                ? "text-xs font-semibold text-emerald-700"
                                : "text-xs font-semibold text-amber-700"
                            }
                          >
                            {line.status.replace("_", " ")}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <select
                        value={locationId}
                        aria-label="Pick from location"
                        onChange={(event) =>
                          setLocationByJob({
                            ...locationByJob,
                            [job.id]: event.target.value,
                          })
                        }
                        className="h-10 flex-1 rounded-md border border-[var(--line)] bg-[var(--bg-soft)] px-3 text-sm"
                      >
                        {locations.map((location: any) => (
                          <option key={location.id} value={location.id}>
                            {location.code} · {location.name}
                          </option>
                        ))}
                      </select>
                      <Button
                        id={`dispatch-pick-${job.id}`}
                        disabled={busy || !ready.length || !job.salesOrderId}
                        onClick={() =>
                          guard("create-pick", createPick)({
                            variables: {
                              input: {
                                salesOrderId: job.salesOrderId,
                                locationId,
                              },
                            },
                          })
                        }
                      >
                        <ClipboardList className="mr-2 h-4 w-4" />
                        Create pick list
                      </Button>
                    </div>
                    {pending.length ? (
                      <p className="text-xs text-amber-700">
                        Pending-inward lines remain outside this pick list and
                        will become available after PO/GRN receipt.
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <div>
                    <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                      <div>
                        <p className="font-semibold text-[var(--ink)]">
                          {pick.pickNumber}
                        </p>
                        <p className="text-xs text-[var(--ink-4)]">
                          {pick.location?.code} ·{" "}
                          {pick.status.replace("_", " ")}
                        </p>
                        <BatchWarningList salesOrderId={job.salesOrderId} pickListId={pick.id} className="mt-2" />
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {pick.status === "ready" ? (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => actPick(pick, "start")}
                          >
                            <Send className="mr-2 h-4 w-4" />
                            Start
                          </Button>
                        ) : null}
                        {pick.status === "picking" ? (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => actPick(pick, "pick")}
                          >
                            <Check className="mr-2 h-4 w-4" />
                            Confirm picked
                          </Button>
                        ) : null}
                        {pick.status === "picked" ? (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => actPick(pick, "pack")}
                          >
                            <PackageCheck className="mr-2 h-4 w-4" />
                            Pack quantities
                          </Button>
                        ) : null}
                        {["packed", "partial_packed"].includes(pick.status) ? (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => actPick(pick, "complete")}
                          >
                            <Check className="mr-2 h-4 w-4" />
                            Complete batch
                          </Button>
                        ) : null}
                        {pick.status === "completed" ? (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => setTransportFor({ job, pick })}
                          >
                            <Package className="mr-2 h-4 w-4" />
                            Create challan
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    <div className="mt-3 divide-y divide-[var(--line)] rounded-md border border-[var(--line)]">
                      {pick.lines.map((line: any) => (
                        <div
                          key={line.id}
                          className="grid gap-2 p-3 text-sm sm:grid-cols-[1fr_auto_auto] sm:items-center"
                        >
                          <div>
                            <p className="font-semibold text-[var(--ink)]">
                              {line.product?.internalCode || line.product?.sku}{" "}
                              · {line.lot?.lotNumber}
                            </p>
                            <p className="text-xs text-[var(--ink-4)]">
                              Requested {stockQtyLabel(line.requestedQuantity, line.product)} · picked{" "}
                              {stockQtyLabel(line.pickedQuantity, line.product)} · packed{" "}
                              {stockQtyLabel(line.packedQuantity, line.product)}
                            </p>
                          </div>
                          {pick.status === "picked" ? (
                            <label className="flex items-center gap-2 text-xs text-[var(--ink-4)]">
                              Pack
                              <Input
                                className="h-9 w-20"
                                type="number"
                                min={0}
                                step={1}
                                max={line.pickedQuantity}
                                value={(packQty[line.id] ?? line.pickedQuantity) || ''}
                                placeholder="0"
                                aria-label={`Pieces to pack for ${line.product?.internalCode || line.product?.sku || "this line"}`}
                                onChange={(event) =>
                                  setPackQty({
                                    ...packQty,
                                    [line.id]: Number(event.target.value),
                                  })
                                }
                              />
                              {/* Entry stays in pieces, the unit stock is posted in; the box count reads beside it. */}
                              {(() => {
                                const entered = Number(packQty[line.id] ?? line.pickedQuantity);
                                const qty = formatBoxQuantity(entered, line.product);
                                if (!qty.isBoxed) return null;
                                // A tile sold by the box leaves in full boxes, counted per order line across its lot rows
                                // (same rule as the server): one lot row may hold any piece count.
                                const sameLine = pick.lines.filter((other: any) => other.salesOrderLineId === line.salesOrderLineId);
                                const lineTotal = sameLine.reduce((sum: number, other: any) => sum + Number(packQty[other.id] ?? other.pickedQuantity), 0);
                                const linePicked = sameLine.reduce((sum: number, other: any) => sum + Number(other.pickedQuantity || 0), 0);
                                return refusesPartBox(lineTotal, linePicked, line.product) ? (
                                  <span role="alert" className="whitespace-nowrap font-semibold text-[var(--warning)]">
                                    This tile is sold in full boxes of {qty.piecesPerBox} pieces
                                  </span>
                                ) : (
                                  <span className="whitespace-nowrap font-semibold text-[var(--ink-3)]">pc = {qty.label}</span>
                                );
                              })()}
                            </label>
                          ) : (
                            <span className="text-xs text-[var(--ink-4)]">
                              {line.status}
                            </span>
                          )}
                          <span className="text-xs text-[var(--ink-4)]">
                            {line.location?.code}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {(() => {
                  // Special-order tiles have no stock lot and no pick list: once received they go straight on a challan.
                  const specialReady = (job.lines || []).filter((line: any) => line.specialOrder && line.salesOrderLineId && Number(line.dispatchableQty) > 0);
                  if (!specialReady.length) return null;
                  return (
                    <div className="mt-3 flex flex-col justify-between gap-2 rounded-md border border-[var(--line)] p-3 text-sm sm:flex-row sm:items-center">
                      <p className="text-[var(--ink-3)]">
                        Special-order items received: {specialReady.map((line: any) => `${line.name || line.sku} (${line.dispatchableQty})`).join(", ")}
                      </p>
                      <Button size="sm" disabled={busy} onClick={() => setTransportFor({ job, specialLines: specialReady })}>
                        <Package className="mr-2 h-4 w-4" />
                        Challan for these
                      </Button>
                    </div>
                  );
                })()}
              </div>
              {job.challans?.length ? (
                <div className="border-t border-[var(--line)] bg-[var(--bg-soft)] p-3">
                  {job.challans.map((challan: any) => (
                    <div
                      key={challan.id}
                      className="border-b border-[var(--line)] py-2 last:border-0"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[var(--ink)]">
                          {challan.challanNumber} · {String(challan.status).replaceAll("_", " ")}
                          <span className="block font-normal text-[var(--ink-4)]">{transportSummary(challan)}</span>
                          {Array.isArray(challan.lines) && challan.lines.length ? (
                            <span className="block font-normal text-[var(--ink-4)]">
                              {challan.lines.map((line: any) => {
                                const qty = formatBoxQuantity(line.dispatchQty, { unit: line.unit || "PC", orderUnit: line.orderUnit, piecesPerUnit: line.piecesPerUnit ?? 1, piecesPerBox: line.piecesPerBox, soldBy: line.soldBy });
                                return `${line.sku} ${qty.isBoxed ? qty.fullLabel : qty.label}`;
                              }).join(" · ")}
                            </span>
                          ) : null}
                        </span>
                        <div className="flex flex-wrap gap-2">
                        <Button asChild size="sm" variant="outline"><a href={`/api/pdf/dispatch/${challan.id}`} target="_blank" rel="noreferrer"><ExternalLink className="mr-2 h-4 w-4" />Open slip</a></Button>
                        <Button asChild size="sm" variant="ghost"><a href={`/api/pdf/dispatch/${challan.id}`} download><Download className="mr-2 h-4 w-4" />PDF</a></Button>
                        {challan.status === "pending" ? (
                          <>
                            <Button size="sm" variant="outline" disabled={busy} onClick={() => setTransportFor({ job, challan })}>
                              Transport details
                            </Button>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setReasonFor({ challan, kind: "cancel" })}>
                              Cancel challan
                            </Button>
                          </>
                        ) : null}
                        {challan.status === "dispatched" ? (
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setReasonFor({ challan, kind: "failed" })}>
                            Delivery failed
                          </Button>
                        ) : null}
                        {challan.status === "failed_delivery" ? (
                          <>
                            <Button size="sm" disabled={busy} onClick={() => guard("update-challan", updateChallan)({ variables: { id: challan.id, status: "dispatched" } })}>
                              <Truck className="mr-2 h-4 w-4" />
                              Send again
                            </Button>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setReasonFor({ challan, kind: "cancel" })}>
                              Goods back, cancel
                            </Button>
                          </>
                        ) : null}
                        {challan.status === "pending" ? (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() =>
                              guard("update-challan", updateChallan)({
                                variables: {
                                  id: challan.id,
                                  status: "dispatched",
                                },
                              })
                            }
                          >
                            <Truck className="mr-2 h-4 w-4" />
                            Dispatch
                          </Button>
                        ) : challan.status === "dispatched" ? (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() =>
                              setDeliveryId(
                                deliveryId === challan.id ? "" : challan.id,
                              )
                            }
                          >
                            <UserCheck className="mr-2 h-4 w-4" />
                            Confirm delivery
                          </Button>
                        ) : challan.status === "delivered" ? (
                          <span className="text-xs font-semibold text-emerald-700">
                            Delivered
                          </span>
                        ) : null}
                        </div>
                      </div>
                      {deliveryId === challan.id ? (
                        <div className="mt-3 rounded-md border border-[var(--line)] bg-[var(--surface)] p-3">
                          <div className="flex items-center justify-between">
                            <p className="text-xs font-semibold text-[var(--ink)]">
                              Recipient proof
                            </p>
                            <button
                              title="Close delivery form"
                              aria-label="Close delivery form"
                              type="button"
                              onClick={() => setDeliveryId("")}
                              className="grid h-8 w-8 place-items-center rounded-md text-[var(--ink-4)] hover:bg-[var(--bg-soft)]"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                          <div className="mt-3 grid gap-2 sm:grid-cols-2">
                            <Input
                              value={delivery.receivedByName}
                              onChange={(event) =>
                                setDelivery({
                                  ...delivery,
                                  receivedByName: event.target.value,
                                })
                              }
                              aria-label="Recipient name"
                              placeholder="Recipient name"
                            />
                            <Input
                              value={delivery.receivedByPhone}
                              onChange={(event) =>
                                setDelivery({
                                  ...delivery,
                                  receivedByPhone: event.target.value,
                                })
                              }
                              aria-label="Recipient phone"
                              placeholder="Recipient phone"
                            />
                            <select
                              aria-label="Proof type"
                              value={delivery.proofType}
                              onChange={(event) =>
                                setDelivery({
                                  ...delivery,
                                  proofType: event.target.value,
                                })
                              }
                              className="h-10 rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"
                            >
                              <option value="manual">
                                Recipient acknowledgement
                              </option>
                              <option value="otp">OTP verified</option>
                              <option value="photo">Delivery photo</option>
                              <option value="signature">Signature image</option>
                            </select>
                            {["photo", "signature"].includes(
                              delivery.proofType,
                            ) ? (
                              <label className="flex h-10 cursor-pointer items-center rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-semibold text-[var(--ink-3)]">
                                <Camera className="mr-2 h-4 w-4" />
                                {uploadingProof
                                  ? "Uploading proof..."
                                  : delivery.proofUrl
                                    ? "Proof uploaded"
                                    : "Capture or choose image"}
                                <input
                                  className="sr-only"
                                  type="file"
                                  accept="image/jpeg,image/png,image/webp"
                                  capture="environment"
                                  disabled={uploadingProof}
                                  onChange={(event) =>
                                    uploadProof(event.target.files?.[0])
                                  }
                                />
                              </label>
                            ) : (
                              <Input
                                value={delivery.notes}
                                onChange={(event) =>
                                  setDelivery({
                                    ...delivery,
                                    notes: event.target.value,
                                  })
                                }
                                aria-label="Delivery note"
                                placeholder="Delivery note"
                              />
                            )}
                          </div>
                          {proofError ? <p role="alert" className="mt-2 text-sm text-[var(--danger-fg)]">{proofError}</p> : null}
                          <div className="mt-3 flex justify-end">
                            <Button
                              size="sm"
                              disabled={
                                busy ||
                                uploadingProof ||
                                !delivery.receivedByName.trim() ||
                                (["photo", "signature"].includes(
                                  delivery.proofType,
                                ) &&
                                  !delivery.proofUrl.trim())
                              }
                              onClick={() =>
                                guard("confirm-delivery", confirmDelivery)({
                                  variables: {
                                    id: challan.id,
                                    input: delivery,
                                  },
                                })
                              }
                            >
                              <Check className="mr-2 h-4 w-4" />
                              Record proof and deliver
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </article>
          );
        })}
        {activeJobs.length > jobsShown ? (
          <div className="col-span-full text-center">
            <Button variant="outline" onClick={() => setJobsShown((n) => n + 10)}>
              Show more orders ({activeJobs.length - jobsShown} more)
            </Button>
          </div>
        ) : null}
        {!activeJobs.length && !firstLoad && !error ? (
          <div className="mp-panel col-span-full grid min-h-64 place-items-center text-center">
            <div>
              <PackageCheck className="mx-auto h-8 w-8 text-emerald-700" />
              <p className="mt-3 font-semibold text-[var(--ink)]">
                No open fulfilment work
              </p>
              <p className="mt-1 text-sm text-[var(--ink-4)]">
                {orderFilter
                  ? "This order has no open dispatch card: it may be fully sent, cancelled, or older than the latest 80 jobs. Its lines are in the register above."
                  : "Converted sales orders will appear here."}
              </p>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
