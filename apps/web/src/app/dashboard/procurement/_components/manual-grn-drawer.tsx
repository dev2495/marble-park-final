"use client";

import { useEffect, useMemo, useState } from "react";
import { gql } from "@/lib/gql";
import { useMutation } from "@apollo/client/react";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useQuery } from "@/hooks/use-query";
import { PackagePlus, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useBusyAction } from "@/hooks/use-busy-action";
import { AddOneOffGrnRow, OneOffGrnRows, newOneOffGrnRow, oneOffGrnRowReady, type OneOffGrnRow } from "@/components/quick-add/one-off-grn";
import { gqlErrorMessage } from "./gql-error";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { Field, LineEditor, ProductPicker, linePayload, productLine, receiptRowProblem } from "./grn-lines";
import { FreightFields, NO_FREIGHT, freightInput, freightIssue, type FreightDraft } from "./receipt-freight";
import { MANUAL_GRN, RECEIVE_REFS, indiaDate, inwardDateIso, uuid } from "./po-shared";

const SEARCH_PRODUCTS = gql`
  query ManualGrnProductSearch($query: String!) {
    globalSearch(query: $query) { products }
  }
`;

/**
 * Goods that came without a purchase order (5 Dec 2026). The supplier can be picked or typed;
 * a typed name not in the list is added to the supplier list when the GRN posts.
 */
export function ManualGrnDrawer({ open, onClose, onPosted }: { open: boolean; onClose: () => void; onPosted: (grn: any) => void }) {
  const { data: refs } = useQuery(RECEIVE_REFS, { skip: !open, fetchPolicy: "cache-and-network" });
  const [search, setSearch] = useState("");
  const typedSearch = useDebouncedValue(search.trim(), 250);
  const { data: found } = useQuery(SEARCH_PRODUCTS, { variables: { query: typedSearch }, skip: typedSearch.length < 2, fetchPolicy: "network-only" });
  const [createGrn, grnState] = useMutation(MANUAL_GRN);
  const { run, isBusy } = useBusyAction();
  const [supplier, setSupplier] = useState("");
  const [reason, setReason] = useState("");
  const [asked, setAsked] = useState(false);
  const [lines, setLines] = useState<any[]>([]);
  const [challan, setChallan] = useState("");
  const [bill, setBill] = useState("");
  const [date, setDate] = useState(indiaDate());
  const [locationId, setLocationId] = useState("");
  const [freight, setFreight] = useState<FreightDraft>(NO_FREIGHT);
  const [error, setError] = useState("");
  const [key, setKey] = useState(uuid());

  useEffect(() => {
    if (!open) return;
    setSupplier(""); setReason(""); setAsked(false); setLines([]); setChallan(""); setBill(""); setDate(indiaDate()); setLocationId(""); setFreight(NO_FREIGHT); setError(""); setKey(uuid()); setSearch("");
  }, [open]);

  const vendors: any[] = useMemo(() => refs?.vendors || [], [refs?.vendors]);
  const locations = refs?.stockLocations || [];
  const perms: string[] = refs?.me?.effectivePermissions || [];
  const canEnterRate = perms.includes("goods_receipts.manage");
  const matched = vendors.find((v) => v.name.trim().toLowerCase() === supplier.trim().toLowerCase());
  const isNewSupplier = supplier.trim().length > 1 && !matched;
  const catalogLines = lines.filter((line) => !line.newOneOff);
  const oneOffLines = lines.filter((line) => line.newOneOff) as OneOffGrnRow[];

  function addProduct(product: any) {
    setLines((rows) => (rows.some((row) => row.productId === product.id) ? rows : [...rows, productLine(product)]));
    setSearch("");
    setError("");
  }

  async function post() {
    setAsked(true);
    if (supplier.trim().length < 2) return setError("Type or pick the supplier.");
    if (!reason) return setError("Choose why there is no purchase order.");
    if (!lines.length) return setError("Add at least one item.");
    if (lines.some((line) => line.newOneOff && !oneOffGrnRowReady(line))) return setError("Fill in the name, category and MRP of the new one-off item. A tile also needs its size, pieces and sq ft per box.");
    const wrong = lines.map(receiptRowProblem).find(Boolean) || freightIssue(freight);
    if (wrong) return setError(wrong);
    await run("manual", async () => {
      try {
        const result = await createGrn({ variables: { input: {
          vendorId: matched?.id || undefined,
          vendorName: matched?.name || supplier.trim(),
          supplierChallan: challan.trim() || undefined,
          supplierBill: bill.trim() || undefined,
          receivedDate: inwardDateIso(date),
          locationId: locationId || undefined,
          reason,
          lines: JSON.stringify(lines.map((line) => linePayload(line, canEnterRate))),
          freight: freightInput(freight),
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
      <DialogContent showClose className="h-fit max-w-2xl sm:ml-auto sm:mr-0">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><PackagePlus className="h-5 w-5 text-[var(--brand-700)]" aria-hidden="true" />Receive without a PO</DialogTitle>
          <DialogDescription>For a real delivery that has no purchase order. Stock goes in and waiting orders get it first.</DialogDescription>
        </DialogHeader>
        <div className="stack-4">
          <Field label="Supplier">
            <Input list="manual-grn-suppliers" value={supplier} onChange={(e) => { setSupplier(e.target.value); setError(""); }} placeholder="Pick from the list or type any name" autoComplete="off" />
            <datalist id="manual-grn-suppliers">
              {vendors.map((v) => <option key={v.id} value={v.name} />)}
            </datalist>
          </Field>
          {isNewSupplier ? (
            <p className="-mt-2 flex items-center gap-2 text-xs font-medium text-[var(--ink-3)]"><UserPlus className="h-3.5 w-3.5" aria-hidden="true" />New supplier: it is added to the supplier list when you post.</p>
          ) : null}
          <ReasonPicker use="receipt_no_po" label="Why is there no purchase order?" onChange={(value) => { setReason(value); setError(""); }} />
          <div>
            <p className="mp-field-label">Items</p>
            <ProductPicker value={search} setValue={setSearch} products={found?.globalSearch?.products || []} onAdd={addProduct} />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <AddOneOffGrnRow onAdd={() => setLines((rows) => [...rows, newOneOffGrnRow()])} />
              <span className="text-xs text-[var(--ink-4)]">Not in Product Master and will not come again? Add it here.</span>
            </div>
            <LineEditor rows={catalogLines} setRows={setLines} mode="manual" canViewCost={canEnterRate} asked={asked} />
            <OneOffGrnRows rows={oneOffLines} setRows={setLines} canViewCost={canEnterRate} asked={asked} />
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
          <div className="border-t border-[var(--line)] pt-4"><FreightFields value={freight} onChange={(next) => { setFreight(next); setError(""); }} /></div>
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
