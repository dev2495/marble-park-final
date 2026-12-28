"use client";
import { ProductChoice } from "@/components/product-choice";
import { statusLabel } from "@/lib/utils";

import { isStone, sqftText } from "@/lib/stone";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { gql } from "@/lib/gql";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import {
  ArrowLeft,
  Barcode,
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  HelpCircle as CircleHelp,
  ImageOff,
  MapPin,
  PackageCheck,
  RotateCcw,
  Search,
  Store,
  Truck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProductImageFrame } from "@/components/product-image-frame";
import { QueryErrorBanner } from "@/components/query-state";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useBusyAction } from "@/hooks/use-busy-action";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { ReasonPicker } from "@/components/reasons/reason-picker";

const DATA = gql`
  query DisplayAssetDesk(
    $productSearch: String
    $lotSearch: String
    $productId: String
    $displaySearch: String
    $displayStatus: String
    $skip: Int
    $take: Int
  ) {
    products(search: $productSearch, take: 50) {
      id
      sku
      internalCode
      name
      category
      brand
      finish
      dimensions
      media
      purchaseUom
      piecesPerPack
      coveragePerPack
      defaultMrpInclusive
      priceRateBasis
      priceUom
    }
    inventoryLots(
      productId: $productId
      status: "active"
      search: $lotSearch
      take: 100
    )
    stockLocations(status: "active")
    displaySamplesPage(
      search: $displaySearch
      status: $displayStatus
      sort: "updated"
      skip: $skip
      take: $take
    )
  }
`;
const PRODUCT = gql`
  query DisplayAssetProduct($id: ID!) {
    product(id: $id) {
      id
      sku
      internalCode
      name
      category
      brand
      finish
      dimensions
      media
      purchaseUom
      piecesPerPack
      coveragePerPack
      defaultMrpInclusive
      priceRateBasis
      priceUom
    }
  }
`;
const CREATE = gql`
  mutation CreateDisplayAsset($input: DisplaySampleInput!) {
    createDisplaySample(input: $input)
  }
`;
const UPDATE = gql`
  mutation UpdateDisplayAsset($id: ID!, $input: UpdateDisplaySampleInput!) {
    updateDisplaySample(id: $id, input: $input)
  }
`;
const TRANSITION = gql`
  mutation TransitionDisplayAsset(
    $id: ID!
    $input: DisplaySampleTransitionInput!
  ) {
    transitionDisplaySample(id: $id, input: $input)
  }
`;
const LABEL = gql`
  mutation LabelDisplayAsset($input: InternalLabelJobInput!) {
    createInternalLabelJob(input: $input)
  }
`;

type SourceMode = "inventory" | "vendor";
const blank = {
  id: "",
  productId: "",
  internalCode: "",
  locationId: "",
  displayZone: "",
  imageUrl: "",
  sourceLotId: "",
  // Where the stock comes from. locationId is where the piece stands, which may be another place.
  sourceLocationId: "",
  issuedQuantity: "1",
  condition: "good",
  nextInspectionAt: "",
  status: "active",
};

function imageOf(value: any) {
  const media = value?.media || value?.product?.media || {};
  return (
    value?.imageUrl ||
    media.primaryUrl ||
    media.primary ||
    media.images?.[0]?.url ||
    media.images?.[0] ||
    media.gallery?.[0]?.url ||
    media.gallery?.[0] ||
    ""
  );
}
/** "12.50 sq ft" for stone, the number otherwise. */
const amount = (lot: any, value: unknown) => (isStone(lot?.product) ? sqftText(value) : `${value ?? 0}`);

function available(lot: any) {
  return (lot?.balances || []).reduce(
    (sum: number, row: any) => sum + Number(row.available || 0),
    0,
  );
}
/** The places that hold free stock of this lot, fullest first. */
function placesOf(lot: any): any[] {
  return (lot?.balances || [])
    .filter((row: any) => Number(row.available || 0) > 0)
    .sort((a: any, b: any) => Number(b.available) - Number(a.available));
}
/** Take it from the place asked for when the lot is there, else from where the piece will stand, else from the fullest place. */
function takeFrom(lot: any, ...wanted: string[]) {
  const places = placesOf(lot);
  return (wanted.map((id) => places.find((row) => id && row.locationId === id)).find(Boolean) || places[0])?.locationId || "";
}
function receiptOf(lot: any) {
  return lot?.goodsReceiptLines?.[0]?.goodsReceiptNote || null;
}
function dateOf(value: any) {
  if (!value) return "Date unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Date unavailable"
    : date.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
}

export default function DisplayAssetsPage() {
  const pageSize = 24;
  const [sourceMode, setSourceMode] = useState<SourceMode>("inventory");
  const [productSearch, setProductSearch] = useState("");
  const [lotSearch, setLotSearch] = useState("");
  const [displaySearch, setDisplaySearch] = useState("");
  const [displayStatus, setDisplayStatus] = useState("all");
  const [page, setPage] = useState(0);
  const [form, setForm] = useState<any>(blank);
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const [labelRecovery, setLabelRecovery] = useState<{ displayId: string; displayCode: string } | null>(null);
  const [reason, setReason] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const { isBusy, run: runBusy } = useBusyAction();
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const dProduct = useDebouncedValue(productSearch.trim(), 250);
  const dLot = useDebouncedValue(lotSearch.trim(), 250);
  const dDisplay = useDebouncedValue(displaySearch.trim(), 250);
  const { data, loading, error, refetch } = useQuery(DATA, {
    variables: {
      productSearch: dProduct || undefined,
      lotSearch: dLot || undefined,
      productId: form.productId || undefined,
      displaySearch: dDisplay || undefined,
      displayStatus,
      skip: page * pageSize,
      take: pageSize,
    },
    fetchPolicy: "cache-and-network",
  });
  const { data: directProductData, error: directProductError } = useQuery(
    PRODUCT,
    { variables: { id: form.productId }, skip: !form.productId },
  );
  const [create, createState] = useMutation(CREATE);
  const [update, updateState] = useMutation(UPDATE);
  const [transition, transitionState] = useMutation(TRANSITION);
  const [label, labelState] = useMutation(LABEL);
  const products = data?.products || [];
  const lots = useMemo<any[]>(
    () => data?.inventoryLots || [],
    [data?.inventoryLots],
  );
  const locations = data?.stockLocations || [];
  const register = data?.displaySamplesPage?.items || [];
  const productCandidate =
    directProductData?.product ||
    products.find((row: any) => row.id === form.productId);
  const selectedProduct = productCandidate?.id === form.productId ? productCandidate : null;
  const selectedLot = lots.find((row: any) => row.id === form.sourceLotId);
  const sourcePlaces = placesOf(selectedLot);
  const sourceAvailable = Number(sourcePlaces.find((row) => row.locationId === form.sourceLocationId)?.available || 0);
  // Filled in only when there is no doubt: the one showroom, or the one place there is.
  const showrooms = locations.filter((row: any) => row.type === "showroom");
  const usualPlace = (showrooms.length === 1 ? showrooms[0] : locations.length === 1 ? locations[0] : null)?.id || "";
  const errors = [
    error,
    directProductError,
    createState.error,
    updateState.error,
    transitionState.error,
    labelState.error,
  ].filter(Boolean);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const productId = query.get("product");
    const lotId = query.get("lot");
    if (productId || lotId) {
      setSourceMode("inventory");
      setForm((current: any) => ({
        ...current,
        productId: productId || current.productId,
        sourceLotId: lotId || current.sourceLotId,
        sourceLocationId: query.get("location") || current.sourceLocationId,
      }));
    }
  }, []);
  useEffect(() => {
    if (!form.sourceLotId || !lots.length) return;
    const lot = lots.find((row: any) => row.id === form.sourceLotId);
    if (!lot) return;
    setForm((current: any) => {
      const productId = current.productId || lot.productId;
      const sourceLocationId = takeFrom(lot, current.sourceLocationId, current.locationId);
      return productId === current.productId &&
        sourceLocationId === current.sourceLocationId
        ? current
        : { ...current, productId, sourceLocationId };
    });
  }, [form.sourceLocationId, form.sourceLotId, lots]);
  // A new display from a receipt link opens with the lot chosen and only the place still to say.
  useEffect(() => {
    if (usualPlace) setForm((current: any) => (current.id || current.locationId || !current.productId ? current : { ...current, locationId: usualPlace }));
  }, [usualPlace, form.productId]);

  function chooseProduct(product: any) {
    setFormError("");
    setForm((current: any) => ({
      ...blank,
      productId: product.id,
      internalCode: `${product.internalCode || product.sku}-D`,
      imageUrl: imageOf(product),
      locationId: current.locationId || usualPlace,
    }));
    setProductSearch("");
    setLotSearch("");
  }
  function clear() {
    setForm(blank);
    setFormError("");
    setProductSearch("");
    setLotSearch("");
    setReason("");
  }
  function save(event: React.FormEvent) {
    event.preventDefault();
    return runBusy("save", () => saveInner());
  }
  async function saveInner() {
    setFormError("");
    const common = {
      internalCode: form.internalCode,
      locationId: form.locationId || undefined,
      displayZone: form.displayZone || undefined,
      imageUrl: form.imageUrl || undefined,
      condition: form.condition,
      nextInspectionAt: form.nextInspectionAt || undefined,
    };
    if (form.id) {
      await update({
        variables: { id: form.id, input: { ...common, status: form.status } },
      });
      setNotice(`${form.internalCode} updated. The entry form is blank again.`);
    } else {
      const input: any = {
        ...common,
        productId: form.productId,
        metadata: {
          sourceMode:
            sourceMode === "inventory"
              ? "issued_from_inventory"
              : "direct_vendor_sample",
        },
      };
      if (sourceMode === "inventory") {
        input.sourceLotId = form.sourceLotId;
        input.sourceLocationId = form.sourceLocationId;
        input.issuedQuantity = Number(form.issuedQuantity || 0);
      }
      const saved = (await create({ variables: { input } })).data
        ?.createDisplaySample;
      if (!saved?.id) {
        setFormError("The display response did not include an asset ID. Refresh the register before trying again.");
        await refetch();
        return;
      }
      try {
        await label({
          variables: {
            input: {
              displaySampleId: saved.id,
              quantity: 1,
              template: "display_sample",
              newJob: false,
            },
          },
        });
        setLabelRecovery(null);
      } catch {
        setLabelRecovery({
          displayId: saved.id,
          displayCode: saved.sampleNumber || form.internalCode,
        });
        setNotice(`${saved.sampleNumber || "Display"} was created, but its QR label job needs retry. The asset is already in the register; do not create it again.`);
        clear();
        await refetch();
        return;
      }
      setNotice(
        sourceMode === "inventory"
          ? `${saved?.sampleNumber || "Display"} created. ${isStone(selectedLot?.product) ? sqftText(form.issuedQuantity) : `${form.issuedQuantity} unit(s)`} moved out of the exact saleable lot and a label job is ready.`
          : `${saved?.sampleNumber || "Display"} registered as a non-stock vendor sample. Saleable inventory was not changed and a label job is ready.`,
      );
    }
    clear();
    await refetch();
  }
  async function retryLabel() {
    await runBusy("retry-label", retryLabelInner);
  }
  async function retryLabelInner() {
    if (!labelRecovery) return;
    await label({
      variables: {
        input: {
          displaySampleId: labelRecovery.displayId,
          quantity: 1,
          template: "display_sample",
          newJob: false,
        },
      },
    });
    setNotice(`${labelRecovery.displayCode} QR label job is ready to print.`);
    setLabelRecovery(null);
  }
  async function act(action: string) {
    await runBusy(`act:${action}`, () => actInner(action));
  }
  async function actInner(action: string) {
    if (!form.id || !reason) return;
    await transition({
      variables: {
        id: form.id,
        input: {
          action,
          reason,
          condition: form.condition,
          returnQuantity:
            action === "return_to_stock"
              ? Number(form.issuedQuantity || 0)
              : undefined,
          nextInspectionAt: form.nextInspectionAt || undefined,
        },
      },
    });
    setNotice(
      `${form.internalCode}: ${action.replaceAll("_", " ")} recorded with reason and audit history.`,
    );
    clear();
    await refetch();
  }
  const actionLabels: Record<string, string> = {
    inspect: "Record an inspection",
    maintenance: "Move to maintenance",
    reactivate: "Reactivate this asset",
    remove: "Remove this display asset",
    return_to_stock: "Return to the stock lot, where it was taken from",
  };
  useUnsavedChanges(!form.id && Boolean(form.productId || form.internalCode), "A display asset is half filled in. Leave without saving?");
  const busy =
    isBusy() ||
    createState.loading ||
    updateState.loading ||
    labelState.loading ||
    transitionState.loading;

  return (
    <div className="stack-5 pb-12">
      {errors.map((item: any, index) => (
        <QueryErrorBanner key={index} error={item} onRetry={index === 0 ? () => void refetch() : undefined} />
      ))}
      <header className="mp-page-header">
        <div className="contents">
          <div className="min-w-0">
            <Link
              href="/dashboard/inventory"
              className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--ink-4)] hover:text-[var(--ink)]"
            >
              <ArrowLeft className="h-4 w-4" />
              Inventory
            </Link>
            <p className="mp-eyebrow mt-3">
              Showroom asset control
            </p>
            <h1 className="mp-page-title">
              Move exact stock to display, or register a true vendor sample.
            </h1>
            <p className="mp-page-sub">
              Purchased goods must be posted through GRN first, then issued from
              their exact lot. Free vendor samples are registered directly and
              never inflate saleable inventory.
            </p>
          </div>
          <div className="mp-page-actions grid grid-cols-3 gap-2 text-center">
            <Metric
              value={loading && !data ? "…" : data?.displaySamplesPage?.total || 0}
              label="assets"
            />
            <Metric
              value={
                register.filter((row: any) => row.status === "active").length
              }
              label="active here"
            />
            <Metric
              value={
                register.filter((row: any) => row.status === "maintenance")
                  .length
              }
              label="maintenance"
            />
          </div>
        </div>
      </header>
      {formError ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800">{formError}</div> : null}
      {notice ? (
        <div
          role="status"
          className={`flex items-start gap-3 rounded-xl border p-4 text-sm font-semibold ${labelRecovery ? "border-amber-300 bg-amber-50 text-amber-950" : "border-emerald-200 bg-emerald-50 text-emerald-900"}`}
        >
          {labelRecovery ? <CircleHelp className="mt-0.5 h-4 w-4 shrink-0" /> : <Check className="mt-0.5 h-4 w-4 shrink-0" />}
          {notice}
          {labelRecovery ? <Button type="button" size="sm" variant="outline" className="ml-auto shrink-0" disabled={labelState.loading} onClick={retryLabel}>{labelState.loading ? "Retrying…" : "Retry label"}</Button> : <Button asChild size="sm" variant="outline" className="ml-auto shrink-0"><Link href="/dashboard/inventory/labels?tab=print">Print label</Link></Button>}
        </div>
      ) : null}
      <section className="grid min-w-0 gap-5 xl:grid-cols-[27rem_1fr]">
        <form
          ref={formRef}
          onSubmit={save}
          className="mp-panel scroll-mt-20 min-w-0 self-start overflow-hidden xl:sticky xl:top-20"
        >
          <div className="border-b border-[var(--line)] bg-[var(--bg-soft)] p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="font-bold">
                  {form.id ? "Manage display asset" : "Create display asset"}
                </h2>
                <p className="mt-1 text-xs leading-5 text-[var(--ink-4)]">
                  One physical asset, one display code, one QR identity.
                </p>
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label="Clear form"
                onClick={clear}
              >
                <RotateCcw className="h-4 w-4" />
              </Button>
            </div>
            {!form.id ? (
              <div className="mt-4 grid grid-cols-2 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-1">
                <button
                  type="button"
                  onClick={() => {
                    setSourceMode("inventory");
                    clear();
                  }}
                  className={`min-h-12 rounded-lg px-2 text-xs font-bold ${sourceMode === "inventory" ? "bg-[#9f302a] text-white" : "text-[var(--ink-3)]"}`}
                >
                  <Boxes className="mr-1.5 inline h-4 w-4" />
                  From inventory
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSourceMode("vendor");
                    clear();
                  }}
                  className={`min-h-12 rounded-lg px-2 text-xs font-bold ${sourceMode === "vendor" ? "bg-[#9f302a] text-white" : "text-[var(--ink-3)]"}`}
                >
                  <Truck className="mr-1.5 inline h-4 w-4" />
                  Vendor sample
                </button>
              </div>
            ) : null}
          </div>
          <div className="stack-3 p-5">
            {!form.id ? (
              <>
                <label className="block text-xs font-semibold text-[var(--ink-4)]">
                  Product or tile variant
                  <Input type="search"
                    className="mt-1"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder="Search SKU, display code, design, brand or item"
                  />
                </label>
                {productSearch.trim().length >= 2 ? (
                  <div className="max-h-52 overflow-y-auto rounded-xl border border-[var(--line)]">
                    {products.map((product: any) => (
                      <button
                        type="button"
                        key={product.id}
                        onClick={() => chooseProduct(product)}
                        className="flex w-full items-center gap-3 border-b border-[var(--line)] p-3 text-left last:border-0 hover:bg-[var(--bg-soft)]"
                      >
                        <ProductImageFrame
                          src={imageOf(product)}
                          alt={product.name}
                          className="h-11 w-12 shrink-0 rounded-lg"
                        />
                        <ProductChoice product={product} />
                      </button>
                    ))}
                  </div>
                ) : null}
                {selectedProduct ? (
                  <div className="flex gap-3 rounded-xl border border-[#e7cfc5] bg-[#fff8f5] p-3">
                    <ProductImageFrame
                      src={imageOf(selectedProduct)}
                      alt={selectedProduct.name}
                      className="h-14 w-14 shrink-0 rounded-lg"
                    />
                    <ProductChoice product={selectedProduct} />
                  </div>
                ) : null}
              </>
            ) : (
              <div className="rounded-xl bg-[var(--bg-soft)] p-3 text-xs">
                <b>{form.internalCode}</b>
                <br />
                {form.product?.name || "Registered product"} ·{" "}
                {form.sampleNumber}
              </div>
            )}
            <label className="block text-xs font-semibold text-[var(--ink-4)]">
              Unique display code
              <Input
                className="mt-1"
                required
                value={form.internalCode}
                onChange={(e) =>
                  setForm({
                    ...form,
                    internalCode: e.target.value.toUpperCase(),
                  })
                }
                placeholder="e.g. WALL-A12-D01"
              />
            </label>
            <label className="block text-xs font-semibold text-[var(--ink-4)]">
              Where the piece stands
              <select
                required
                value={form.locationId}
                onChange={(e) =>
                  setForm({ ...form, locationId: e.target.value })
                }
                className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3"
              >
                <option value="">Select location</option>
                {locations.map((location: any) => (
                  <option key={location.id} value={location.id}>
                    {location.code} · {location.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-semibold text-[var(--ink-4)]">
              Zone
              <Input
                required
                className="mt-1"
                value={form.displayZone}
                onChange={(e) =>
                  setForm({ ...form, displayZone: e.target.value })
                }
                placeholder="e.g. Tile wall A or Bathroom bay 04"
              />
            </label>
            {!form.id && sourceMode === "inventory" ? (
              <>
                <label className="block text-xs font-semibold text-[var(--ink-4)]">
                  Find the exact received lot
                  <Input type="search"
                    className="mt-1"
                    value={lotSearch}
                    onChange={(e) => setLotSearch(e.target.value)}
                    placeholder="Search GRN, supplier, challan, bill, batch or lot"
                  />
                </label>
                <div className="max-h-72 stack-2 overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--bg-soft)] p-2">
                  {lots
                    .filter((lot: any) => available(lot) > 0)
                    .map((lot: any) => {
                      const receipt = receiptOf(lot);
                      const selected = form.sourceLotId === lot.id;
                      const product = lot.product || selectedProduct;
                      return (
                        <button
                          type="button"
                          key={lot.id}
                          aria-pressed={selected}
                          onClick={() => {
                            // Only where it comes from is filled in; where it stands stays as chosen.
                            setForm({
                              ...form,
                              sourceLotId: lot.id,
                              sourceLocationId: takeFrom(lot, form.locationId),
                            });
                          }}
                          className={`w-full rounded-lg border p-3 text-left transition ${
                            selected
                              ? "border-[#9f302a] bg-[#fff4ef] shadow-xs"
                              : "border-[var(--line)] bg-[var(--surface)] hover:border-[#d5aca0]"
                          }`}
                        >
                          <span className="flex items-start justify-between gap-3">
                            <span className="min-w-0">
                              <b className="block truncate text-xs">
                                {receipt?.grnNumber || lot.lotNumber} ·{" "}
                                {receipt?.vendorName ||
                                  "Opening stock / legacy lot"}
                              </b>
                              <small className="mt-1 block truncate text-[var(--ink-4)]">
                                {product?.internalCode || product?.sku} ·{" "}
                                {product?.tileDesignMaster?.name ||
                                  product?.name}
                              </small>
                              <small className="mt-1 block text-[var(--ink-4)]">
                                {product?.tileSizeMaster?.name ||
                                  product?.dimensions ||
                                  "Size not recorded"}
                                {product?.finish ? ` · ${product.finish}` : ""} ·{" "}
                                {dateOf(
                                  receipt?.receivedDate || lot.receivedAt,
                                )}
                              </small>
                            </span>
                            <span className="shrink-0 rounded-md bg-emerald-50 px-2 py-1 text-xs font-bold text-emerald-800">
                              {amount(lot, available(lot))} available
                            </span>
                          </span>
                          <span className="mt-2 block text-[11px] text-[var(--ink-4)]">
                            Lot {lot.lotNumber}
                            {lot.supplierBatch
                              ? ` · batch ${lot.supplierBatch}`
                              : ""}
                            {receipt?.supplierChallan
                              ? ` · challan ${receipt.supplierChallan}`
                              : ""}
                            {` · ${(lot.balances || [])
                              .filter((row: any) => Number(row.available) > 0)
                              .map(
                                (row: any) =>
                                  `${row.location?.code || row.locationId}: ${amount(lot, row.available)}`,
                              )
                              .join(" · ")}`}
                          </span>
                        </button>
                      );
                    })}
                  {!loading &&
                  !lots.some((lot: any) => available(lot) > 0) ? (
                    <div className="p-4 text-center text-xs leading-5 text-[var(--ink-4)]">
                      No available received lot matches this product and search.
                      Post its GRN first or clear the lot search.
                    </div>
                  ) : null}
                </div>
                {selectedLot ? (
                  <div className="rounded-xl bg-emerald-50 p-3 text-xs leading-5 text-emerald-900">
                    <b>{selectedLot.lotNumber}</b> · {amount(selectedLot, available(selectedLot))}{" "}
                    available
                    <br />
                    {(selectedLot.balances || [])
                      .map(
                        (row: any) =>
                          `${row.location?.code || row.locationId}: ${amount(selectedLot, row.available)}`,
                      )
                      .join(" · ")}
                  </div>
                ) : null}
                {selectedLot ? (
                  <label className="block text-xs font-semibold text-[var(--ink-4)]">
                    Taken from
                    <select
                      required
                      value={form.sourceLocationId}
                      onChange={(e) => setForm({ ...form, sourceLocationId: e.target.value })}
                      className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3"
                    >
                      {sourcePlaces.map((row: any) => (
                        <option key={row.locationId} value={row.locationId}>
                          {row.location?.name || locations.find((location: any) => location.id === row.locationId)?.name || row.locationId} · {amount(selectedLot, row.available)} available
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <label className="block text-xs font-semibold text-[var(--ink-4)]">
                  {isStone(selectedLot?.product) ? "Sq ft" : "Quantity"} removed from saleable stock
                  <Input
                    className="mt-1"
                    type="number"
                    min={isStone(selectedLot?.product) ? 0.01 : 1}
                    step={isStone(selectedLot?.product) ? 0.01 : 1}
                    max={Math.max(isStone(selectedLot?.product) ? 0.01 : 1, sourceAvailable)}
                    required
                    value={form.issuedQuantity}
                    placeholder="Enter qty"
                    data-needs-value
                    onChange={(e) =>
                      setForm({ ...form, issuedQuantity: e.target.value })
                    }
                  />
                </label>
              </>
            ) : null}
            {!form.id && sourceMode === "vendor" ? (
              <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs leading-5 text-sky-900">
                <b>Direct display inward:</b> use this only for a free/non-stock
                vendor showroom sample. If it was purchased or should be
                saleable, post its GRN first and use “From inventory”.
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <label className="text-xs font-semibold text-[var(--ink-4)]">
                Condition
                <select
                  value={form.condition}
                  onChange={(e) =>
                    setForm({ ...form, condition: e.target.value })
                  }
                  className="mt-1 h-10 w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-3"
                >
                  <option value="new">New</option>
                  <option value="good">Good</option>
                  <option value="worn">Worn</option>
                  <option value="damaged">Damaged</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-[var(--ink-4)]">
                Next inspection
                <Input
                  className="mt-1"
                  type="date"
                  value={form.nextInspectionAt?.slice?.(0, 10) || ""}
                  onChange={(e) =>
                    setForm({ ...form, nextInspectionAt: e.target.value })
                  }
                />
              </label>
            </div>
            <Button
              type="submit"
              className="w-full"
              disabled={
                busy ||
                !form.productId ||
                (!form.id && !selectedProduct) ||
                !form.internalCode ||
                !form.locationId ||
                !String(form.displayZone || "").trim() ||
                (!form.id && sourceMode === "inventory" && (!form.sourceLotId || !form.sourceLocationId))
              }
            >
              {busy
                ? "Saving…"
                : form.id
                  ? "Save and clear"
                  : "Create asset + QR label"}
            </Button>
            {form.id ? (
              <div className="border-t border-[var(--line)] pt-3">
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setPendingAction("inspect")}
                  >
                    Inspect
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setPendingAction(
                        form.status === "maintenance"
                          ? "reactivate"
                          : "maintenance",
                      )
                    }
                  >
                    {form.status === "maintenance"
                      ? "Reactivate"
                      : "Maintenance"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setPendingAction("remove")}
                  >
                    Remove
                  </Button>
                  {form.sourceLotId && Number(form.issuedQuantity) > 0 ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setPendingAction("return_to_stock")}
                    >
                      Return to lot
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </form>
        <ConfirmDialog
          open={pendingAction !== null}
          onOpenChange={(open) => { if (!open) { setPendingAction(null); setReason(""); } }}
          title={`${actionLabels[pendingAction || ""] || "Confirm"}?`}
          description={`This changes ${form.internalCode || "the asset"} and posts a stock entry where stock is involved. The reason is saved in the audit history.`}
          confirmLabel="Yes, do it"
          tone={pendingAction === "remove" || pendingAction === "return_to_stock" ? "danger" : "default"}
          busy={isBusy(`act:${pendingAction}`)}
          confirmDisabled={!reason}
          onConfirm={async () => {
            if (!pendingAction) return;
            await act(pendingAction);
            setPendingAction(null);
            setReason("");
          }}
        >
          <ReasonPicker key={pendingAction || ""} use="sample_move" onChange={setReason} />
        </ConfirmDialog>
        <div className="min-w-0 stack-4">
          <div className="grid gap-3 md:grid-cols-3">
            <Guide
              icon={PackageCheck}
              title="Purchased display"
              text="Post GRN, then issue its exact lot here."
            />
            <Guide
              icon={Store}
              title="Free vendor sample"
              text="Register directly; no stock movement is created."
            />
            <Guide
              icon={Barcode}
              title="Label and code"
              text="A QR label job is created for every new display."
            />
          </div>
          <section className="mp-panel overflow-hidden">
            <div className="flex flex-col gap-3 border-b border-[var(--line)] p-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <h2 className="font-bold">Display asset register</h2>
                <p className="mt-1 text-xs text-[var(--ink-4)]">
                  Searchable, paged, audited and kept separate from sellable
                  stock.
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <label className="relative">
                  <Search className="absolute left-3 top-3 h-4 w-4 text-[var(--ink-4)]" />
                  <Input
                    className="pl-9 sm:w-72"
                    aria-label="Search display assets"
                    value={displaySearch}
                    onChange={(e) => {
                      setDisplaySearch(e.target.value);
                      setPage(0);
                    }}
                    placeholder="Code, product, SKU or zone"
                  />
                </label>
                <select
                  aria-label="Filter by state"
                  value={displayStatus}
                  onChange={(e) => {
                    setDisplayStatus(e.target.value);
                    setPage(0);
                  }}
                  className="h-10 rounded-md border border-[var(--line)] bg-[var(--surface)] px-3 text-sm"
                >
                  <option value="all">All states</option>
                  <option value="active">Active</option>
                  <option value="maintenance">Maintenance</option>
                  <option value="removed">Removed</option>
                </select>
              </div>
            </div>
            <div className="grid gap-px bg-[var(--line)] sm:grid-cols-2 2xl:grid-cols-3">
              {register.map((row: any) => (
                <button
                  type="button"
                  key={row.id}
                  onClick={() => {
                    setForm({
                      ...blank,
                      ...row,
                      displayZone: row.displayZone || "",
                      internalCode: row.internalCode || "",
                      locationId: row.locationId || "",
                      condition: row.condition || blank.condition,
                      issuedQuantity: row.issuedQuantity ?? blank.issuedQuantity,
                      nextInspectionAt:
                        row.nextInspectionAt?.slice?.(0, 10) || "",
                    });
                    // Bring the edit form into view and focus it, since on a small screen it sits above the list.
                    window.setTimeout(() => {
                      formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                      formRef.current?.querySelector<HTMLElement>("input:not([disabled]), select:not([disabled])")?.focus({ preventScroll: true });
                    }, 60);
                  }}
                  className="bg-[var(--surface)] p-4 text-left transition hover:bg-[var(--bg-soft)]"
                >
                  <div className="flex gap-3">
                    {imageOf(row) ? (
                      <ProductImageFrame
                        src={imageOf(row)}
                        alt={row.product?.name || row.internalCode}
                        className="h-16 w-16 shrink-0 rounded-xl"
                      />
                    ) : (
                      <span className="grid h-16 w-16 shrink-0 place-items-center rounded-xl bg-[var(--bg-soft)]">
                        <ImageOff className="h-5 w-5" />
                      </span>
                    )}
                    <span className="min-w-0">
                      <b className="block truncate">{row.internalCode}</b>
                      <small className="block truncate text-[var(--ink-4)]">
                        {row.sampleNumber} · {row.product?.name}
                      </small>
                      <span className="mt-2 flex items-center gap-1 text-xs">
                        <MapPin className="h-3.5 w-3.5" />
                        {row.displayZone || "Zone pending"}
                      </span>
                      <small className="mt-1 block text-[var(--ink-4)]">
                        <StatusPill tone={row.status === "active" ? "success" : row.status === "maintenance" ? "warning" : "neutral"}>{statusLabel(row.status)}</StatusPill>{" "}
                        {row.condition} · {isStone(row.product) ? sqftText(row.issuedQuantity) : `${row.issuedQuantity || 0} stock units`}
                      </small>
                    </span>
                  </div>
                </button>
              ))}
              {loading && !register.length ? (
                <div className="col-span-full stack-2 bg-[var(--surface)] p-4" aria-busy="true">
                  <Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" />
                </div>
              ) : null}
              {!loading && !error && !register.length ? (
                <div className="col-span-full grid min-h-48 place-items-center p-8 text-center">
                  <div>
                    <Store className="mx-auto h-7 w-7 text-[var(--ink-5)]" />
                    <p className="mt-3 font-semibold">
                      No matching display assets
                    </p>
                    <p className="mt-1 text-xs text-[var(--ink-4)]">
                      Create one from an exact lot or register a vendor sample.
                    </p>
                  </div>
                </div>
              ) : null}
            </div>
            <div className="flex items-center justify-between border-t border-[var(--line)] p-4">
              <span className="text-xs font-semibold text-[var(--ink-4)]">
                Page {page + 1} · {data?.displaySamplesPage?.total || 0} assets
              </span>
              <div className="flex gap-2">
                <Button
                  size="icon"
                  variant="outline"
                  aria-label="Previous page"
                  disabled={!page}
                  onClick={() => setPage(page - 1)}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  size="icon"
                  variant="outline"
                  aria-label="Next page"
                  disabled={!data?.displaySamplesPage?.hasNext}
                  onClick={() => setPage(page + 1)}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </section>
          <Button asChild variant="outline" className="w-full">
            <Link href="/dashboard/help#display-assets">
              <CircleHelp className="mr-2 h-4 w-4" />
              Open display lifecycle help
            </Link>
          </Button>
        </div>
      </section>
    </div>
  );
}
function Metric({ value, label }: { value: number | string; label: string }) {
  return (
    <div className="mp-card min-w-24 p-3">
      <b className="text-2xl tabular-nums text-[var(--ink)]">
        {typeof value === "string" ? value : Number(value || 0).toLocaleString("en-IN")}
      </b>
      <p className="mt-1 text-xs font-semibold uppercase text-[var(--ink-4)]">
        {label}
      </p>
    </div>
  );
}
function Guide({
  icon: Icon,
  title,
  text,
}: {
  icon: any;
  title: string;
  text: string;
}) {
  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4">
      <Icon className="h-5 w-5 text-[#a33a30]" />
      <p className="mt-3 text-sm font-bold">{title}</p>
      <p className="mt-1 text-xs leading-5 text-[var(--ink-4)]">{text}</p>
    </div>
  );
}
