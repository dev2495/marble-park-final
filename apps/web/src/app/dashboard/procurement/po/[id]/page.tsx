"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { AlertTriangle, ArrowLeft, CalendarClock, CircleDollarSign, Download, History, PackageCheck, Printer, ShoppingBag, Truck, Undo2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill } from "@/components/ui/status-pill";
import { QueryErrorBanner } from "@/components/query-state";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { useBusyAction } from "@/hooks/use-busy-action";
import { rateUnitLabel } from "@/lib/rate-units";
import { useDocumentTitle } from '@/hooks/use-document-title';
import { gqlErrorMessage } from "../../_components/gql-error";
import { ReceiveDrawer } from "../../_components/receive-drawer";
import { CANCEL_PO, PO_DETAIL, money, poStatus, progressText, qtyText, shortDate } from "../../_components/po-shared";

const HISTORY_WORDS: Record<string, string> = {
  "purchase_order.create": "PO made",
  "purchase_order.cancel": "Cancelled",
  "purchase_order.status": "Status changed",
  "purchase_order.cost_finalize_late": "Rates completed",
  "grn.post": "Goods received",
  "grn.correct": "Receipt details corrected",
};

/** One purchase order: what was ordered, what came, what is still to come, and every receipt (5 Dec 2026). */
export default function PurchaseOrderPage() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id || "");
  const { data, loading, error, refetch } = useQuery(PO_DETAIL, { variables: { id }, skip: !id, fetchPolicy: "cache-and-network" });
  const [receiving, setReceiving] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [cancelError, setCancelError] = useState("");
  const [notice, setNotice] = useState("");
  const [cancelPo, cancelState] = useMutation(CANCEL_PO);
  const { run, isBusy } = useBusyAction();

  const poNumber = data?.purchaseOrderDetail?.poNumber;
  useDocumentTitle(poNumber ? `Purchase order ${poNumber}` : null);
  if (error && isAccessRefused(error)) return <NoAccessState area="Purchase orders" pageTitle="Purchase order" />;
  const po = data?.purchaseOrderDetail;
  const role = data?.me?.role;
  const perms: string[] = data?.me?.effectivePermissions || [];
  const canReceive = Boolean(po?.canReceive) && perms.includes("goods_receipts.manage");
  const canCancel = ["owner", "admin"].includes(role) && ["draft", "ordered", "sent", "partial_received", "partial"].includes(po?.status);
  const canSeeValue = ["owner", "admin"].includes(role) || perms.includes("procurement.manage");
  const status = po ? poStatus(po) : null;
  const p = po?.progress || {};

  async function confirmCancel() {
    if (!reason) return setCancelError("Choose why it is cancelled.");
    await run("cancel", async () => {
      try {
        await cancelPo({ variables: { id, reason } });
        setCancelOpen(false);
        setReason("");
        setNotice(Number(p.received || 0) > 0 ? `${po.poNumber}: what came stays in stock; the rest is cancelled and goes back to the pending list if an order still needs it.` : `${po.poNumber} cancelled. Anything an order still needs is back on the pending list.`);
        await refetch();
      } catch (err) {
        setCancelError(gqlErrorMessage(err));
      }
    });
  }

  return (
    <div className="stack-5 pb-12">
      <Link href="/dashboard/procurement?view=orders" className="inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-[var(--ink-3)] hover:text-[var(--ink)]">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />All purchase orders
      </Link>
      {error && !isAccessRefused(error) ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {notice ? <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-semibold text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">{notice}</div> : null}

      {loading && !po ? (
        <div className="stack-4" aria-busy="true"><Skeleton className="h-28 w-full" /><div className="grid gap-3 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div><Skeleton className="h-64 w-full" /></div>
      ) : po ? (
        <>
          <header className="mp-panel flex flex-col gap-4 p-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0 stack-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl font-bold tracking-tight text-[var(--ink)]">{po.poNumber}</h1>
                {status ? <StatusPill tone={status.tone}>{status.label}</StatusPill> : null}
                <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${po.kind === "order" ? "bg-sky-50 text-sky-800 dark:bg-sky-500/15 dark:text-sky-200" : "bg-[var(--bg-soft)] text-[var(--ink-3)]"}`}>{po.kind === "order" ? "For an order" : "Restock"}</span>
                {po.etaState === "late" ? <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-700 dark:bg-red-500/15 dark:text-red-200"><AlertTriangle className="h-3 w-3" aria-hidden="true" />Late</span> : null}
                {po.etaState === "today" ? <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200"><CalendarClock className="h-3 w-3" aria-hidden="true" />Due today</span> : null}
              </div>
              <p className="text-[15px] text-[var(--ink-3)]">
                <b className="text-[var(--ink)]">{po.vendorName}</b> · made {shortDate(po.orderedAt || po.createdAt)}{po.createdByName ? ` by ${po.createdByName}` : ""} · ETA {po.expectedDate ? shortDate(po.expectedDate) : "not set"}
              </p>
              {po.vendor?.phone || po.vendor?.city ? <p className="text-sm text-[var(--ink-4)]">{[po.vendor?.contactPerson, po.vendor?.phone, po.vendor?.city].filter(Boolean).join(" · ")}</p> : null}
            </div>
            <div className="flex flex-wrap gap-2">
              {canReceive ? <Button onClick={() => setReceiving(true)}><PackageCheck className="mr-2 h-4 w-4" aria-hidden="true" />Receive goods</Button> : null}
              <Button asChild variant="outline"><a href={`/api/pdf/purchase-order/${po.id}`} target="_blank" rel="noreferrer"><Download className="mr-2 h-4 w-4" aria-hidden="true" />PDF for supplier</a></Button>
              {po.ratePending && canSeeValue ? <Button asChild variant="outline"><Link href={`/dashboard/procurement/cost-readiness?search=${encodeURIComponent(po.poNumber)}`}><CircleDollarSign className="mr-2 h-4 w-4" aria-hidden="true" />Add supplier rates</Link></Button> : null}
              {canCancel ? <Button variant="outline" className="text-red-700 hover:text-red-800 dark:text-red-300" onClick={() => { setCancelError(""); setCancelOpen(true); }}><XCircle className="mr-2 h-4 w-4" aria-hidden="true" />{Number(p.received || 0) > 0 ? "Cancel what's left" : "Cancel PO"}</Button> : null}
            </div>
          </header>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Tile label="Ordered" value={progressText(p, "ordered")} />
            <Tile label="Received" value={progressText(p, "received")} tone="good" />
            <Tile label={p.cancelled ? "Cancelled" : "Still to come"} value={progressText(p, p.cancelled || p.stone?.cancelled ? "cancelled" : "stillToCome")} tone={p.cancelled ? "muted" : Number(p.stillToCome || 0) > 0 ? "warn" : "good"} sub={p.cancelled && Number(p.stillToCome || 0) > 0 ? `${progressText(p, "stillToCome")} still to come` : undefined} />
            {canSeeValue ? <Tile label="Value" value={Number(po.grandTotal || 0) > 0 ? money(po.grandTotal) : "Rate pending"} tone={Number(po.grandTotal || 0) > 0 ? undefined : "warn"} sub={Number(po.grandTotal || 0) > 0 && po.ratePending ? "Some rates pending" : Number(po.taxAmount || 0) > 0 ? `incl. GST ${money(po.taxAmount)}` : undefined} /> : <Tile label="Items" value={String(po.lines?.length || 0)} />}
          </div>

          {po.cancellation ? (
            <div className="rounded-xl border border-[var(--line)] bg-[var(--bg-soft)] p-4 text-sm text-[var(--ink-2)]">
              <b>Cancelled {shortDate(po.cancellation.cancelledAt)}:</b> {po.cancellation.reason}
            </div>
          ) : null}

          <section className="mp-panel overflow-hidden" aria-labelledby="po-items">
            <h2 id="po-items" className="flex items-center gap-2 border-b border-[var(--line)] px-5 py-4 text-base font-bold text-[var(--ink)]"><ShoppingBag className="h-4 w-4 text-[var(--ink-4)]" aria-hidden="true" />Items on this PO</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[880px] text-left text-sm">
                <thead className="bg-[var(--bg-soft)] text-xs uppercase tracking-wider text-[var(--ink-4)]">
                  <tr>
                    <th scope="col" className="px-5 py-3 font-semibold">Item</th>
                    <th scope="col" className="px-3 py-3 font-semibold">For</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Ordered</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Received</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Cancelled</th>
                    <th scope="col" className="px-3 py-3 font-semibold">Still to come</th>
                    {canSeeValue ? <th scope="col" className="px-5 py-3 font-semibold">Rate</th> : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {(po.lines || []).map((line: any) => (
                    <tr key={line.id}>
                      <td className="px-5 py-3.5"><b className="text-[var(--ink)]">{line.name}</b><p className="text-xs text-[var(--ink-4)]">{[line.product?.internalCode || line.sku, line.brand, line.finish].filter(Boolean).join(" · ")}</p>{line.remark ? <p className="whitespace-pre-line text-xs text-[var(--ink-2)]">Remark: {line.remark}</p> : null}</td>
                      <td className="px-3 py-3.5 text-xs">{line.forOrder ? <Link className="font-semibold text-[var(--brand-700)] hover:underline" href={`/dashboard/orders/${line.forOrder.id}`}>{line.forOrder.orderNumber}</Link> : <span className="text-[var(--ink-4)]">Godown stock</span>}{line.forOrder ? <p className="text-[var(--ink-4)]">{line.forOrder.customerName}</p> : null}</td>
                      <td className="px-3 py-3.5 tabular-nums">{qtyText(line.orderedQuantity, line)}</td>
                      <td className="px-3 py-3.5 font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">{qtyText(line.receivedQuantity, line)}</td>
                      <td className="px-3 py-3.5 tabular-nums text-[var(--ink-4)]">{Number(line.cancelledQuantity || 0) ? qtyText(line.cancelledQuantity, line) : "—"}</td>
                      <td className="px-3 py-3.5">{Number(line.stillToCome || 0) > 0 ? <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">{qtyText(line.stillToCome, line)}</span> : <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200">{Number(line.cancelledQuantity || 0) ? "Closed" : "All in"}</span>}</td>
                      {canSeeValue ? <td className="px-5 py-3.5 text-xs text-[var(--ink-3)]">{line.ratePending ? <span className="font-semibold text-amber-800 dark:text-amber-200">Pending</span> : line.enteredUnitCost === undefined && line.unitCost === undefined ? "Entered" : `${money(line.enteredUnitCost || line.unitCost)} / ${rateUnitLabel(line.rateUom || line.unit)}`}</td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <section className="mp-panel overflow-hidden" aria-labelledby="po-grns">
              <h2 id="po-grns" className="flex items-center gap-2 border-b border-[var(--line)] px-5 py-4 text-base font-bold text-[var(--ink)]"><Truck className="h-4 w-4 text-[var(--ink-4)]" aria-hidden="true" />Goods received against this PO <span className="ml-1 rounded-full bg-[var(--bg-soft)] px-2 text-xs font-semibold text-[var(--ink-3)]">{po.grns?.length || 0}</span></h2>
              {(po.grns || []).length ? (
                <ul className="divide-y divide-[var(--line)]">
                  {po.grns.map((grn: any) => (
                    <li key={grn.id} className="px-5 py-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="font-bold text-[var(--ink)]">{grn.grnNumber}</p>
                          <p className="text-xs text-[var(--ink-4)]">{shortDate(grn.receivedDate)}{grn.receivedByName ? ` · by ${grn.receivedByName}` : ""} · challan {grn.supplierChallan || "—"} · bill {grn.supplierBill || "—"}</p>
                        </div>
                        <div className="flex flex-wrap gap-2">{perms.includes("supplier_returns.manage") ? <Button asChild size="sm" variant="outline"><Link href={`/dashboard/supplier-returns?receipt=${grn.id}`}><Undo2 className="mr-2 h-3.5 w-3.5" aria-hidden="true" />Send back to supplier</Link></Button> : null}<Button asChild size="sm" variant="outline"><Link href={`/dashboard/inventory/labels?grn=${grn.id}`}><Printer className="mr-2 h-3.5 w-3.5" aria-hidden="true" />Labels</Link></Button></div>
                      </div>
                      <ul className="mt-2 stack-1">
                        {(grn.lines || []).map((line: any) => (
                          <li key={line.id} className="flex flex-wrap justify-between gap-x-4 text-sm">
                            <span className="text-[var(--ink-2)]">{line.name}</span>
                            <span className="tabular-nums text-[var(--ink-3)]">{qtyText(line.acceptedQuantity, line)} in{Number(line.damagedQuantity || 0) ? ` · ${qtyText(line.damagedQuantity, line)} damaged` : ""}{line.godown ? ` · ${line.godown}` : ""}{line.lotNumber ? ` · lot ${line.lotNumber}` : ""}</span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-5 py-6 text-sm text-[var(--ink-4)]">Nothing received yet.{canReceive ? " Use Receive goods when the tempo arrives." : ""}</p>
              )}
            </section>

            <section className="mp-panel overflow-hidden" aria-labelledby="po-history">
              <h2 id="po-history" className="flex items-center gap-2 border-b border-[var(--line)] px-5 py-4 text-base font-bold text-[var(--ink)]"><History className="h-4 w-4 text-[var(--ink-4)]" aria-hidden="true" />History</h2>
              <ol className="stack-3 px-5 py-4">
                {(po.history || []).map((event: any) => (
                  <li key={event.id} className="text-sm">
                    <p className="font-semibold text-[var(--ink-2)]">{HISTORY_WORDS[event.action] || event.summary}</p>
                    <p className="text-xs text-[var(--ink-4)]">{new Date(event.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}{event.by ? ` · ${event.by}` : ""}{HISTORY_WORDS[event.action] ? ` · ${event.summary}` : ""}</p>
                  </li>
                ))}
                {!(po.history || []).length ? <li className="text-sm text-[var(--ink-4)]">No history recorded.</li> : null}
              </ol>
              {po.notes ? <div className="border-t border-[var(--line)] px-5 py-4 text-sm"><p className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-4)]">Notes</p><p className="mt-1 whitespace-pre-line text-[var(--ink-2)]">{po.notes}</p></div> : null}
            </section>
          </div>
        </>
      ) : null}

      <ReceiveDrawer
        poId={receiving ? id : null}
        open={receiving}
        onClose={() => setReceiving(false)}
        onPosted={(grn) => { setReceiving(false); setNotice(`${grn?.grnNumber || "Goods receipt"} posted. Stock is in, and waiting orders got their share first.`); void refetch(); }}
      />

      <Dialog open={cancelOpen} onOpenChange={(next) => { if (!next && !isBusy("cancel")) setCancelOpen(false); }} role="alertdialog">
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{Number(p.received || 0) > 0 ? `Cancel what's left on ${po?.poNumber || "this PO"}?` : `Cancel ${po?.poNumber || "this PO"}?`}</DialogTitle>
            <DialogDescription>{Number(p.received || 0) > 0 ? `${progressText(p, "received")} already came and stays in stock. The ${progressText(p, "stillToCome")} still to come is cancelled.` : "Nothing has come yet. The whole PO is cancelled."} Anything an order still needs goes back to the pending list. This cannot be undone.</DialogDescription>
          </DialogHeader>
          <ReasonPicker use="po_cancel" label="Why is it cancelled?" onChange={(value) => { setReason(value); setCancelError(""); }} />
          {cancelError ? <p role="alert" className="mt-2 text-sm font-semibold text-red-700 dark:text-red-300">{cancelError}{/Supplier returns/.test(cancelError) && perms.includes("supplier_returns.manage") ? <> <Link href="/dashboard/supplier-returns?new=receipt" className="underline underline-offset-2">Open Supplier returns</Link></> : null}</p> : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelOpen(false)} disabled={isBusy("cancel")}>Keep PO</Button>
            <Button className="bg-red-700 text-white hover:bg-red-800" onClick={confirmCancel} disabled={!reason || cancelState.loading || isBusy("cancel")}>{cancelState.loading ? "Cancelling…" : "Cancel it"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Tile({ label, value, tone, sub }: { label: string; value: string; tone?: "good" | "warn" | "muted"; sub?: string }) {
  const color = tone === "good" ? "text-emerald-700 dark:text-emerald-300" : tone === "warn" ? "text-amber-800 dark:text-amber-200" : tone === "muted" ? "text-[var(--ink-3)]" : "text-[var(--ink)]";
  return (
    <div className="mp-panel p-4">
      <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-4)]">{label}</p>
      <p className={`mt-1 text-xl font-bold tabular-nums sm:text-2xl ${color}`}>{value}</p>
      {sub ? <p className="mt-0.5 text-xs text-[var(--ink-4)]">{sub}</p> : null}
    </div>
  );
}
