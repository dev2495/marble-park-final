"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@apollo/client";
import { CheckCircle2, PackageCheck, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Skeleton } from "@/components/ui/skeleton";
import { useBusyAction } from "@/hooks/use-busy-action";
import { gqlErrorMessage } from "./gql-error";
import { Field } from "./grn-lines";
import { PO_DETAIL, RECEIVE_PO, RECEIVE_REFS, indiaDate, inwardDateIso, isTile, lineRatePending, qtyText, uuid } from "./po-shared";

type Row = { boxes?: string; loose?: string; qty?: string; damaged?: string; batch?: string; rate?: string };

/**
 * Receive goods against one PO (5 Dec 2026). Every line starts blank; "Fill all remaining" puts in
 * everything still to come. Part receipts are fine: the rest stays on the PO.
 */
export function ReceiveDrawer({ poId, open, onClose, onPosted }: { poId: string | null; open: boolean; onClose: () => void; onPosted: (grn: any, po: any) => void }) {
  const { data, loading } = useQuery(PO_DETAIL, { variables: { id: poId }, skip: !open || !poId, fetchPolicy: "network-only" });
  const { data: refs } = useQuery(RECEIVE_REFS, { skip: !open, fetchPolicy: "cache-first" });
  const [receive, receiveState] = useMutation(RECEIVE_PO);
  const { run, isBusy } = useBusyAction();
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [challan, setChallan] = useState("");
  const [bill, setBill] = useState("");
  const [date, setDate] = useState(indiaDate());
  const [locationId, setLocationId] = useState("");
  const [error, setError] = useState("");
  const [key, setKey] = useState(uuid());

  useEffect(() => {
    if (!open) return;
    setRows({}); setChallan(""); setBill(""); setDate(indiaDate()); setError(""); setKey(uuid());
  }, [open, poId]);

  const po = data?.purchaseOrderDetail;
  const perms: string[] = data?.me?.effectivePermissions || [];
  const canEnterRate = perms.includes("goods_receipts.manage");
  const locations = refs?.stockLocations || [];
  const due = useMemo(() => (po?.lines || []).filter((line: any) => Number(line.stillToCome || 0) > 0), [po]);

  const baseOf = (line: any, row: Row) => isTile(line)
    ? Number(row.boxes || 0) * Math.max(1, Number(line.product?.piecesPerPack || 1)) + Number(row.loose || 0)
    : Number(row.qty || 0);
  const set = (id: string, patch: Row) => { setRows((all) => ({ ...all, [id]: { ...(all[id] || {}), ...patch } })); setError(""); };

  function fillAll() {
    const next: Record<string, Row> = {};
    for (const line of due) {
      const left = Number(line.stillToCome || 0);
      const per = Math.max(1, Number(line.product?.piecesPerPack || 1));
      next[line.id] = { ...(rows[line.id] || {}), ...(isTile(line) ? { boxes: String(Math.floor(left / per)), loose: String(left % per || "") } : { qty: String(left) }) };
    }
    setRows(next);
    setError("");
  }

  const entered = due.map((line: any) => ({ line, row: rows[line.id] || {}, base: baseOf(line, rows[line.id] || {}) }));
  const over = entered.find((x: any) => x.base > Number(x.line.stillToCome || 0));
  const badDamage = entered.find((x: any) => Number(x.row.damaged || 0) > x.base);
  const anything = entered.some((x: any) => x.base > 0);

  async function post() {
    if (!anything) return setError("Enter what arrived on at least one item, or press Fill all remaining.");
    if (over) return setError(`${over.line.name}: only ${qtyText(over.line.stillToCome, over.line)} is still to come on this PO.`);
    if (badDamage) return setError(`${badDamage.line.name}: damaged cannot be more than received.`);
    await run("receive", async () => {
      try {
        const lines = entered.filter((x: any) => x.base > 0).map(({ line, row }: any) => ({
          purchaseOrderLineId: line.id,
          ...(isTile(line)
            ? { boxes: Number(row.boxes || 0), loosePieces: Number(row.loose || 0), piecesPerPack: line.product?.piecesPerPack || 1 }
            : { receivedQuantity: Number(row.qty || 0) }),
          damagedQuantity: Number(row.damaged || 0),
          supplierBatch: row.batch || undefined,
          ...(canEnterRate && lineRatePending(line) && Number(row.rate || 0) > 0
            ? { enteredUnitCost: Number(row.rate), rateUom: line.product?.purchaseUom || line.unit || "PC" }
            : {}),
        }));
        const result = await receive({ variables: { input: {
          purchaseOrderId: po.id,
          supplierChallan: challan.trim() || undefined,
          supplierBill: bill.trim() || undefined,
          receivedDate: inwardDateIso(date),
          locationId: locationId || undefined,
          lines: JSON.stringify(lines),
          idempotencyKey: key,
        } } });
        onPosted(result.data?.receivePurchaseOrder, po);
      } catch (err) {
        setError(gqlErrorMessage(err));
      }
    });
  }

  const busy = receiveState.loading || isBusy("receive");
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }} dismissOnOverlay={false}>
      <DialogContent showClose className="max-w-2xl sm:ml-auto sm:mr-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><PackageCheck className="h-5 w-5 text-[var(--brand-700)]" aria-hidden="true" />Receive goods{po ? ` · ${po.poNumber}` : ""}</DialogTitle>
          <DialogDescription>{po ? `${po.vendorName}. Enter only what is on the tempo; the rest stays on the PO.` : "Loading the purchase order…"}</DialogDescription>
        </DialogHeader>
        {loading && !po ? (
          <div className="space-y-3" aria-busy="true"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div>
        ) : po && !due.length ? (
          <div className="rounded-xl border border-[var(--line)] bg-[var(--bg-soft)] p-6 text-center">
            <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" aria-hidden="true" />
            <p className="mt-2 font-semibold">Nothing is still to come on this PO.</p>
          </div>
        ) : po ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-[var(--ink-3)]">{due.length} item{due.length === 1 ? "" : "s"} still to come</p>
              <Button type="button" variant="outline" size="sm" onClick={fillAll}><Wand2 className="mr-2 h-4 w-4" aria-hidden="true" />Fill all remaining</Button>
            </div>
            <ul className="space-y-3">
              {due.map((line: any) => {
                const row = rows[line.id] || {};
                const tile = isTile(line);
                return (
                  <li key={line.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-[var(--ink)]">{line.name}</p>
                        <p className="text-xs text-[var(--ink-4)]">{line.product?.internalCode || line.sku}{line.forOrder ? ` · for ${line.forOrder.orderNumber} (${line.forOrder.customerName})` : " · godown stock"}</p>
                      </div>
                      <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">{qtyText(line.stillToCome, line)} to come</span>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {tile ? (
                        <>
                          <Field label="Boxes"><Input type="number" min="0" inputMode="numeric" value={row.boxes || ""} onChange={(e) => set(line.id, { boxes: e.target.value })} placeholder="0" /></Field>
                          <Field label="Loose pcs"><Input type="number" min="0" inputMode="numeric" disabled={line.product?.allowLoose === false} value={row.loose || ""} onChange={(e) => set(line.id, { loose: e.target.value })} placeholder="0" /></Field>
                        </>
                      ) : (
                        <Field label={`Received (${line.unit || "PC"})`}><Input type="number" min="0" inputMode="numeric" value={row.qty || ""} onChange={(e) => set(line.id, { qty: e.target.value })} placeholder="0" /></Field>
                      )}
                      <Field label="Damaged pcs"><Input type="number" min="0" inputMode="numeric" value={row.damaged || ""} onChange={(e) => set(line.id, { damaged: e.target.value })} placeholder="0" /></Field>
                      <Field label="Batch / shade"><Input value={row.batch || ""} onChange={(e) => set(line.id, { batch: e.target.value })} placeholder="Optional" /></Field>
                      {canEnterRate && lineRatePending(line) ? (
                        <Field label={`Rate ₹ / ${line.product?.purchaseUom || line.unit || "PC"}`}><Input type="number" min="0" step="0.01" value={row.rate || ""} onChange={(e) => set(line.id, { rate: e.target.value })} placeholder="Add later if unknown" /></Field>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Supplier challan no."><Input value={challan} onChange={(e) => setChallan(e.target.value)} placeholder="Optional" /></Field>
              <Field label="Bill no."><Input value={bill} onChange={(e) => setBill(e.target.value)} placeholder="Optional, add later" /></Field>
              <Field label="Date received"><Input type="date" max={indiaDate()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
              <Field label="Put in godown">
                <SearchableSelect
                  value={locationId}
                  onValueChange={setLocationId}
                  options={[{ value: "", label: "Main godown (default)" }, ...locations.map((l: any) => ({ value: l.id, label: l.name, description: l.code, keywords: `${l.code} ${l.name}` }))]}
                  placeholder="Main godown (default)"
                  searchPlaceholder="Search godown"
                />
              </Field>
            </div>
            {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">{error}</p> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button type="button" variant="outline" onClick={onClose} disabled={busy}>Close</Button>
              <Button type="button" onClick={post} disabled={busy} className="sm:min-w-56">{busy ? "Posting…" : "Post goods received"}</Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
