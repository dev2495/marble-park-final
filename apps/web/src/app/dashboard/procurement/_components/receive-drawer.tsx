"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { CheckCircle2, PackageCheck, Plus, Trash2, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Skeleton } from "@/components/ui/skeleton";
import { useBusyAction } from "@/hooks/use-busy-action";
import { gqlErrorMessage } from "./gql-error";
import { Field } from "./grn-lines";
import { FreightFields, NO_FREIGHT, freightInput, freightIssue, type FreightDraft } from "./receipt-freight";
import { StoneEntryField } from "@/components/inventory/stone-entry";
import { entryPayload, entryProblem, entrySqft, isStone, newStoneEntry, sqftText, type StoneEntry } from "@/lib/stone";
import { DamageReason, ShadeField, shadeAnswered, shadePayload } from "@/components/inventory/shade-field";
import { PO_DETAIL, RECEIVE_PO, RECEIVE_REFS, indiaDate, inwardDateIso, isTile, lineRatePending, qtyText, uuid } from "./po-shared";

/** One shade of one purchase line: each becomes its own batch. Other goods have one row. */
type Row = { id: string; boxes?: string; loose?: string; qty?: string; damaged?: string; damageReason?: string; batch?: string; shade?: string; shadeNotMarked?: boolean; stone?: StoneEntry };
const stoneLine = (line: any) => isStone(line.product || line);
/** Shown until something is typed; one object, so its first slab box keeps the focus. */
const BLANK_STONE = newStoneEntry();
const newRow = (): Row => ({ id: uuid() });
/** A special-order tile that is not in Product Master makes no batch, so there is nowhere to keep a shade. */
const asksShade = (line: any) => isTile(line) && Boolean(line.product);

/**
 * Receive goods against one PO (5 Dec 2026). Every line starts blank; "Fill all remaining" puts in
 * everything still to come. Part receipts are fine: the rest stays on the PO. A tile that came in two
 * shades gets a row for each.
 */
export function ReceiveDrawer({ poId, open, onClose, onPosted }: { poId: string | null; open: boolean; onClose: () => void; onPosted: (grn: any, po: any) => void }) {
  const { data, loading } = useQuery(PO_DETAIL, { variables: { id: poId }, skip: !open || !poId, fetchPolicy: "network-only" });
  const { data: refs } = useQuery(RECEIVE_REFS, { skip: !open, fetchPolicy: "cache-first" });
  const [receive, receiveState] = useMutation(RECEIVE_PO);
  const { run, isBusy } = useBusyAction();
  const [rows, setRows] = useState<Record<string, Row[]>>({});
  const [rates, setRates] = useState<Record<string, string>>({});
  /** Stone lines where nothing more will come: true = this is all of it, as measured. */
  const [measured, setMeasured] = useState<Record<string, boolean>>({});
  const [asked, setAsked] = useState(false);
  const [challan, setChallan] = useState("");
  const [bill, setBill] = useState("");
  const [date, setDate] = useState(indiaDate());
  const [locationId, setLocationId] = useState("");
  const [freight, setFreight] = useState<FreightDraft>(NO_FREIGHT);
  const [error, setError] = useState("");
  const [key, setKey] = useState(uuid());

  useEffect(() => {
    if (!open) return;
    setRows({}); setRates({}); setMeasured({}); setAsked(false); setChallan(""); setBill(""); setDate(indiaDate()); setFreight(NO_FREIGHT); setError(""); setKey(uuid());
  }, [open, poId]);

  const po = data?.purchaseOrderDetail;
  const perms: string[] = data?.me?.effectivePermissions || [];
  const canEnterRate = perms.includes("goods_receipts.manage");
  const locations = refs?.stockLocations || [];
  const due = useMemo(() => (po?.lines || []).filter((line: any) => Number(line.stillToCome || 0) > 0), [po]);

  const baseOf = (line: any, row: Row) => stoneLine(line) ? entrySqft(row.stone) : isTile(line)
    ? Number(row.boxes || 0) * Math.max(1, Number(line.product?.piecesPerPack || 1)) + Number(row.loose || 0)
    : Number(row.qty || 0);
  const rowsOf = (lineId: string): Row[] => rows[lineId] || [{ id: lineId }];
  // The tick "this is all of it" was given for the sizes on the screen then: new sizes ask again.
  const change = (lineId: string, next: Row[]) => { setRows((all) => ({ ...all, [lineId]: next })); setMeasured((all) => ({ ...all, [lineId]: false })); setError(""); };
  const patchRow = (lineId: string, rowId: string, patch: Partial<Row>) => change(lineId, rowsOf(lineId).map((row) => (row.id === rowId ? { ...row, ...patch } : row)));

  function fillAll() {
    const next: Record<string, Row[]> = { ...rows };
    for (const line of due) {
      const [first, ...others] = rowsOf(line.id);
      const left = Math.max(0, Number(line.stillToCome || 0) - others.reduce((sum, row) => sum + baseOf(line, row), 0));
      const per = Math.max(1, Number(line.product?.piecesPerPack || 1));
      next[line.id] = [{ ...first, ...(stoneLine(line) ? { stone: newStoneEntry(Math.round(left * 100) / 100) } : isTile(line) ? { boxes: String(Math.floor(left / per)), loose: String(left % per || "") } : { qty: String(left) }) }, ...others];
    }
    setRows(next);
    setMeasured({});
    setError("");
  }

  const entered = due.map((line: any) => {
    const filled = rowsOf(line.id).map((row) => ({ row, base: baseOf(line, row) })).filter((item) => item.base > 0);
    return { line, filled, total: Math.round(filled.reduce((sum, item) => sum + item.base, 0) * 100) / 100 };
  }).filter((item: any) => item.total > 0);

  /** Sq ft entered above (+) or below (-) what is still to come. 0 when nothing is entered. */
  const difference = (line: any) => { const row = entered.find((item: any) => item.line.id === line.id); return row ? Math.round((row.total - Number(line.stillToCome || 0)) * 100) / 100 : 0; };

  /** The first thing still wrong, in words, or nothing. */
  function problem(): string {
    if (!entered.length) return "Enter what arrived on at least one item, or press Fill all remaining.";
    for (const { line, filled, total } of entered) {
      if (stoneLine(line) && total > Number(line.stillToCome || 0) && !measured[line.id]) return `${line.name}: ${sqftText(total)} is ${sqftText(total - Number(line.stillToCome || 0))} more than ordered. Check the sizes, then tick that the slabs measure this.`;
      if (!stoneLine(line) && total > Number(line.stillToCome || 0)) return `${line.name}: only ${qtyText(line.stillToCome, line)} is still to come on this PO.`;
      for (const { row, base } of filled) {
        if (stoneLine(line) && entryProblem(row.stone)) return `${line.name}: ${entryProblem(row.stone)}`;
        if (asksShade(line) && !shadeAnswered(row)) return `${line.name}: write the shade from the box, or tick "No shade on the box".`;
        if (Number(row.damaged || 0) > base) return `${line.name}: damaged cannot be more than received.`;
        if (Number(row.damaged || 0) > 0 && !row.damageReason) return `${line.name}: choose why ${row.damaged} came damaged.`;
      }
    }
    return "";
  }

  async function post() {
    setAsked(true);
    const wrong = problem() || freightIssue(freight);
    if (wrong) return setError(wrong);
    await run("receive", async () => {
      try {
        const lines = entered.flatMap(({ line, filled }: any) => filled.map(({ row }: any, index: number) => ({
          purchaseOrderLineId: line.id,
          ...(stoneLine(line) ? entryPayload(row.stone) : isTile(line)
            ? { boxes: Number(row.boxes || 0), loosePieces: Number(row.loose || 0), piecesPerPack: line.product?.piecesPerPack || 1, ...(asksShade(line) ? shadePayload(row) : {}) }
            : { receivedQuantity: Number(row.qty || 0) }),
          damagedQuantity: Number(row.damaged || 0),
          damageReason: Number(row.damaged || 0) > 0 ? row.damageReason : undefined,
          supplierBatch: row.batch?.trim() || undefined,
          ...(stoneLine(line) && measured[line.id] && difference(line) !== 0 ? { measured: true } : {}),
          ...(index === 0 && canEnterRate && lineRatePending(line) && Number(rates[line.id] || 0) > 0
            ? { enteredUnitCost: Number(rates[line.id]), rateUom: stoneLine(line) ? "SQFT" : line.product?.purchaseUom || line.unit || "PC" }
            : {}),
        })));
        const result = await receive({ variables: { input: {
          purchaseOrderId: po.id,
          supplierChallan: challan.trim() || undefined,
          supplierBill: bill.trim() || undefined,
          receivedDate: inwardDateIso(date),
          locationId: locationId || undefined,
          lines: JSON.stringify(lines),
          freight: freightInput(freight),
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
      <DialogContent showClose className="h-fit max-w-2xl sm:ml-auto sm:mr-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><PackageCheck className="h-5 w-5 text-[var(--brand-700)]" aria-hidden="true" />Receive goods{po ? ` · ${po.poNumber}` : ""}</DialogTitle>
          <DialogDescription>{po ? `${po.vendorName}. Enter only what is on the tempo; the rest stays on the PO.` : "Loading the purchase order…"}</DialogDescription>
        </DialogHeader>
        {loading && !po ? (
          <div className="stack-3" aria-busy="true"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div>
        ) : po && !due.length ? (
          <div className="rounded-xl border border-[var(--line)] bg-[var(--bg-soft)] p-6 text-center">
            <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-600" aria-hidden="true" />
            <p className="mt-2 font-semibold">Nothing is still to come on this PO.</p>
          </div>
        ) : po ? (
          <div className="stack-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-[var(--ink-3)]">{due.length} item{due.length === 1 ? "" : "s"} still to come</p>
              <Button type="button" variant="outline" size="sm" onClick={fillAll}><Wand2 className="mr-2 h-4 w-4" aria-hidden="true" />Fill all remaining</Button>
            </div>
            <ul className="stack-3">
              {due.map((line: any) => {
                const tile = isTile(line);
                const stone = stoneLine(line);
                const part = stone ? "Block" : "Shade";
                const lineRows = rowsOf(line.id);
                return (
                  <li key={line.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-[var(--ink)]">{line.name}</p>
                        <p className="text-xs text-[var(--ink-4)]">{line.product?.internalCode || line.sku}{line.forOrder ? ` · for ${line.forOrder.orderNumber} (${line.forOrder.customerName})` : " · godown stock"}</p>
                      </div>
                      <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">{qtyText(line.stillToCome, line)} to come</span>
                    </div>
                    {lineRows.map((row, index) => (
                      <div key={row.id} role={lineRows.length > 1 ? "group" : undefined} aria-label={lineRows.length > 1 ? `${part} ${index + 1} of ${line.name}` : undefined} className={index ? "mt-3 border-t border-[var(--line)] pt-3" : "mt-3"}>
                        {lineRows.length > 1 ? (
                          <div className="mb-1 flex min-h-11 items-center justify-between gap-2">
                            <p className="text-[13px] font-semibold text-[var(--ink-3)]">{part} {index + 1}</p>
                            {index ? <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => change(line.id, lineRows.filter((item) => item.id !== row.id))}><Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />Remove</Button> : null}
                          </div>
                        ) : null}
                        {stone ? <div className="mb-3"><StoneEntryField name={line.name} value={row.stone || BLANK_STONE} onChange={(entry) => patchRow(line.id, row.id, { stone: entry })} /></div> : null}
                        <div className="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-3">
                          {stone ? null : tile ? (
                            <>
                              <Field label="Boxes"><Input type="number" min="0" inputMode="numeric" value={row.boxes || ""} onChange={(e) => patchRow(line.id, row.id, { boxes: e.target.value })} placeholder="0" /></Field>
                              <Field label="Loose pieces"><Input type="number" min="0" inputMode="numeric" disabled={line.product?.allowLoose === false} value={row.loose || ""} onChange={(e) => patchRow(line.id, row.id, { loose: e.target.value })} placeholder="0" /></Field>
                              {asksShade(line) ? <div className="col-span-2 sm:col-span-1"><ShadeField value={row} missing={asked && baseOf(line, row) > 0 && !shadeAnswered(row)} onChange={(answer) => patchRow(line.id, row.id, answer)} /></div> : null}
                            </>
                          ) : (
                            <Field label={`Received (${line.unit || "PC"})`}><Input type="number" min="0" inputMode="numeric" value={row.qty || ""} onChange={(e) => patchRow(line.id, row.id, { qty: e.target.value })} placeholder="0" /></Field>
                          )}
                          <Field label={stone ? "Damaged sq ft" : "Damaged pieces"}><Input type="number" min="0" step={stone ? "0.01" : "1"} inputMode={stone ? "decimal" : "numeric"} value={row.damaged || ""} onChange={(e) => patchRow(line.id, row.id, { damaged: e.target.value, ...(Number(e.target.value) > 0 ? {} : { damageReason: "" }) })} placeholder="0" /></Field>
                          <Field label={stone ? "Block or lot number" : "Batch number"}><Input value={row.batch || ""} onChange={(e) => patchRow(line.id, row.id, { batch: e.target.value })} placeholder="Optional" /></Field>
                          {!index && canEnterRate && lineRatePending(line) ? (
                            <Field label={`Rate ₹ / ${stone ? "sq ft" : line.product?.purchaseUom || line.unit || "PC"}`}><Input type="number" min="0" step="0.01" value={rates[line.id] || ""} onChange={(e) => { setRates((all) => ({ ...all, [line.id]: e.target.value })); setError(""); }} placeholder="Add later if unknown" /></Field>
                          ) : null}
                        </div>
                        <DamageReason damaged={row.damaged} onChange={(damageReason) => patchRow(line.id, row.id, { damageReason })} />
                      </div>
                    ))}
                    {stone && difference(line) !== 0 ? (
                      <label className="mt-3 flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-[var(--warning)] bg-[var(--warning-bg)] p-3 text-sm text-[var(--ink-2)]">
                        <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={Boolean(measured[line.id])} onChange={(event) => { setMeasured((all) => ({ ...all, [line.id]: event.target.checked })); setError(""); }} />
                        <span><b className="font-semibold text-[var(--ink)]">This is all of it, as measured.</b> {difference(line) > 0
                          ? `${sqftText(difference(line))} more than ordered. All of it goes into stock.`
                          : `${sqftText(-difference(line))} less than ordered. Leave this empty if the rest is still to come.`}</span>
                      </label>
                    ) : null}
                    {asksShade(line) || stone ? (
                      <Button type="button" variant="ghost" size="sm" className="mt-2 min-h-11" onClick={() => change(line.id, [...lineRows, newRow()])}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />{stone ? "Another block or lot came" : "Came in another shade"}</Button>
                    ) : null}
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
            <div className="border-t border-[var(--line)] pt-4"><FreightFields value={freight} onChange={(next) => { setFreight(next); setError(""); }} /></div>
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
