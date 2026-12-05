"use client";

import { useEffect, useMemo, useState } from "react";
import { gql, useMutation, useQuery } from "@apollo/client";
import { PackagePlus, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useBusyAction } from "@/hooks/use-busy-action";
import { AddOneOffGrnRow, OneOffGrnRows, newOneOffGrnRow, oneOffGrnRowReady, type OneOffGrnRow } from "@/components/quick-add/one-off-grn";
import { gqlErrorMessage } from "./gql-error";
import { Field, LineEditor, ProductPicker, enteredBaseQuantity, linePayload, productLine } from "./grn-lines";
import { MANUAL_GRN, RECEIVE_REFS, indiaDate, inwardDateIso, uuid } from "./po-shared";

const SEARCH_PRODUCTS = gql`
  query ManualGrnProductSearch($query: String!) {
    globalSearch(query: $query) { products }
  }
`;

const REASONS = ["Supplier sent extra", "Bought locally", "PO not raised in time", "Free sample", "Other"];

/**
 * Goods that came without a purchase order (5 Dec 2026). The supplier can be picked or typed;
 * a typed name not in the list is added to the supplier list when the GRN posts.
 */
export function ManualGrnDrawer({ open, onClose, onPosted }: { open: boolean; onClose: () => void; onPosted: (grn: any) => void }) {
  const { data: refs } = useQuery(RECEIVE_REFS, { skip: !open, fetchPolicy: "cache-and-network" });
  const [search, setSearch] = useState("");
  const { data: found } = useQuery(SEARCH_PRODUCTS, { variables: { query: search }, skip: search.trim().length < 2, fetchPolicy: "network-only" });
  const [createGrn, grnState] = useMutation(MANUAL_GRN);
  const { run, isBusy } = useBusyAction();
  const [supplier, setSupplier] = useState("");
  const [reason, setReason] = useState("");
  const [otherReason, setOtherReason] = useState("");
  const [lines, setLines] = useState<any[]>([]);
  const [challan, setChallan] = useState("");
  const [bill, setBill] = useState("");
  const [date, setDate] = useState(indiaDate());
  const [locationId, setLocationId] = useState("");
  const [error, setError] = useState("");
  const [key, setKey] = useState(uuid());

  useEffect(() => {
    if (!open) return;
    setSupplier(""); setReason(""); setOtherReason(""); setLines([]); setChallan(""); setBill(""); setDate(indiaDate()); setLocationId(""); setError(""); setKey(uuid()); setSearch("");
  }, [open]);

  const vendors: any[] = useMemo(() => refs?.vendors || [], [refs?.vendors]);
  const locations = refs?.stockLocations || [];
  const perms: string[] = refs?.me?.effectivePermissions || [];
  const canEnterRate = perms.includes("goods_receipts.manage");
  const matched = vendors.find((v) => v.name.trim().toLowerCase() === supplier.trim().toLowerCase());
  const isNewSupplier = supplier.trim().length > 1 && !matched;
  const reasonText = reason === "Other" ? otherReason.trim() : reason;
  const catalogLines = lines.filter((line) => !line.newOneOff);
  const oneOffLines = lines.filter((line) => line.newOneOff) as OneOffGrnRow[];
  const linesReady = lines.length > 0 && lines.every((line) => enteredBaseQuantity(line) > 0 && (line.newOneOff ? oneOffGrnRowReady(line) : true));

  function addProduct(product: any) {
    setLines((rows) => (rows.some((row) => row.productId === product.id) ? rows : [...rows, productLine(product)]));
    setSearch("");
    setError("");
  }

  async function post() {
    if (supplier.trim().length < 2) return setError("Type or pick the supplier.");
    if (!reasonText) return setError("Pick why there is no PO.");
    if (!lines.length) return setError("Add at least one item.");
    if (!linesReady) return setError("Every item needs a quantity (and the details of a new one-off item).");
    await run("manual", async () => {
      try {
        const result = await createGrn({ variables: { input: {
          vendorId: matched?.id || undefined,
          vendorName: matched?.name || supplier.trim(),
          supplierChallan: challan.trim() || undefined,
          supplierBill: bill.trim() || undefined,
          receivedDate: inwardDateIso(date),
          locationId: locationId || undefined,
          reason: reasonText,
          lines: JSON.stringify(lines.map((line) => linePayload(line, canEnterRate))),
          idempotencyKey: key,
        } } });
        onPosted({ ...result.data?.createManualGoodsReceipt, newSupplier: isNewSupplier ? supplier.trim() : "" });
      } catch (err) {
        setError(gqlErrorMessage(err));
      }
    });
  }

  const busy = grnState.loading || isBusy("manual");
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }} dismissOnOverlay={false}>
      <DialogContent showClose className="max-w-2xl sm:ml-auto sm:mr-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><PackagePlus className="h-5 w-5 text-[var(--brand-700)]" aria-hidden="true" />Receive without a PO</DialogTitle>
          <DialogDescription>For a real delivery that has no purchase order. Stock goes in and waiting orders get it first.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Field label="Supplier">
            <Input list="manual-grn-suppliers" value={supplier} onChange={(e) => { setSupplier(e.target.value); setError(""); }} placeholder="Pick from the list or type any name" autoComplete="off" />
            <datalist id="manual-grn-suppliers">
              {vendors.map((v) => <option key={v.id} value={v.name} />)}
            </datalist>
          </Field>
          {isNewSupplier ? (
            <p className="-mt-2 flex items-center gap-2 text-xs font-medium text-[var(--ink-3)]"><UserPlus className="h-3.5 w-3.5" aria-hidden="true" />New supplier: it is added to the supplier list when you post.</p>
          ) : null}
          <fieldset>
            <legend className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-4)]">Why is there no PO?</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {REASONS.map((r) => (
                <button key={r} type="button" aria-pressed={reason === r} onClick={() => { setReason(r); setError(""); }}
                  className={`min-h-10 rounded-full border px-3.5 text-sm font-medium transition ${reason === r ? "border-[var(--brand-200)] bg-[var(--brand-50)] text-[var(--brand-700)]" : "border-[var(--line)] bg-[var(--surface)] text-[var(--ink-3)] hover:bg-[var(--bg-soft)]"}`}>
                  {r}
                </button>
              ))}
            </div>
            {reason === "Other" ? <Input className="mt-2" value={otherReason} onChange={(e) => setOtherReason(e.target.value)} placeholder="Say why in a few words" aria-label="Other reason" /> : null}
          </fieldset>
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-4)]">Items</p>
            <ProductPicker value={search} setValue={setSearch} products={found?.globalSearch?.products || []} onAdd={addProduct} />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <AddOneOffGrnRow onAdd={() => setLines((rows) => [...rows, newOneOffGrnRow()])} />
              <span className="text-xs text-[var(--ink-4)]">Not in Product Master and will not come again? Add it here.</span>
            </div>
            <LineEditor rows={catalogLines} setRows={setLines} mode="manual" canViewCost={canEnterRate} />
            <OneOffGrnRows rows={oneOffLines} setRows={setLines} canViewCost={canEnterRate} />
          </div>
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
      </DialogContent>
    </Dialog>
  );
}
