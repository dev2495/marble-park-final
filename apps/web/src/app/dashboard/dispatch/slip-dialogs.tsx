"use client";

import { useEffect, useState } from "react";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { Camera } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { QueryErrorBanner } from "@/components/query-state";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { usePaymentRules } from "@/components/cash-orders/payment-fields";
import { uploadDeliveryProof } from "@/lib/image-upload";
import { cn } from "@/lib/utils";
import { DoorMoney, moneyInput, moneyIssue, moneySaid, type DoorDraft, type MoneyRule } from "./door-money";
import { TransportFields } from "./load-panel";
import { EMPTY_TRANSPORT, batchesFor, quantityText, transportErrors, transportInput, typedQuantity, type DeskLine, type DeskOrder, type PickedLine, type Transport } from "./load-state";
import { BATCH_CHOICES, CANCEL_SLIP, CHANGE_TRANSPORT, CONFIRM_DELIVERIES, CONFIRM_PART, CheckRow, DELIVERY_FAILED, SWAP_BATCH, Tag, errorText, plural } from "./desk-parts";

const Problem = ({ text }: { text: string }) => (text ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-3 py-2.5 text-sm font-medium text-[var(--danger-fg)]">{text}</p> : null);

/** Cancel a slip (before it leaves, or once failed goods are back) or say a delivery failed. */
export function ReasonDialog({ kind, slip, onClose, onDone }: { kind: "cancel" | "failed"; slip: any; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [cancel, cancelling] = useMutation(CANCEL_SLIP);
  const [failed, failing] = useMutation(DELIVERY_FAILED);
  const back = slip.status === "failed_delivery";
  const text = kind === "failed"
    ? { title: `Delivery failed for ${slip.challanNumber}?`, about: "The slip stays under On the road. Send it again later, or press Goods are back once they are in the godown.", button: "Mark delivery failed", done: `${slip.challanNumber} is marked as delivery failed.` }
    : back
      ? { title: `Goods of ${slip.challanNumber} are back?`, about: "They go back into stock, held for the same order, and show under Ready to send. This slip is cancelled.", button: "Take goods back", done: `${slip.challanNumber} is cancelled. Its goods are under Ready to send again.` }
      : { title: `Cancel ${slip.challanNumber}?`, about: "Nothing has left the godown. The goods stay held for the order and show under Ready to send.", button: "Cancel slip", done: `${slip.challanNumber} is cancelled. Its goods are under Ready to send again.` };
  return (
    <ConfirmDialog
      open onOpenChange={(open) => { if (!open) onClose(); }} title={text.title} description={text.about} confirmLabel={text.button} cancelLabel="Go back" tone="danger"
      busy={cancelling.loading || failing.loading} confirmDisabled={!reason}
      onConfirm={async () => {
        setError("");
        try { await (kind === "failed" ? failed : cancel)({ variables: { id: slip.id, reason } }); onDone(text.done); } catch (caught) { setError(errorText(caught)); }
      }}
    >
      <ReasonPicker use={kind === "failed" ? "delivery_failed" : "slip_cancel"} onChange={setReason} suggested={back && kind === "cancel" ? "Goods came back to the godown" : undefined} />
      <Problem text={error} />
    </ConfirmDialog>
  );
}

function PhotoButton({ url, onChange }: { url: string; onChange: (url: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const upload = async (file?: File) => {
    if (!file) return;
    setBusy(true); setError("");
    try { onChange(await uploadDeliveryProof(file)); } catch (caught: any) { setError(caught?.message || "The photo did not upload. Try again."); } finally { setBusy(false); }
  };
  return (
    <span className="inline-flex flex-col">
      <label className={"relative inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-dashed border-[var(--line-strong)] px-3 text-sm font-medium text-[var(--ink-2)] focus-within:ring-2 focus-within:ring-[var(--focus)] hover:bg-[var(--bg-soft)]"}>
        <Camera className="h-4 w-4" aria-hidden="true" />{busy ? "Uploading…" : url ? "Photo added" : "Photo, if any"}
        <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={busy} onChange={(event) => { void upload(event.target.files?.[0]); event.target.value = ""; }} />
      </label>
      {error ? <span role="alert" className="text-[13px]">{error}</span> : null}
    </span>
  );
}

const num = (value: unknown) => Number(value || 0);
/** Still to pay on the order, less money that already waits for the office: the server takes no more than this. */
const toCollect = (slip: any) => num(slip.collect ?? slip.due);

/**
 * Closes slips once the signed copies are in: one, or several of a vehicle, each with the money the
 * customer gave. A pickup is handed over, so only the customer signs.
 */
export function CloseSlipsDialog({ slips, handover, moneyRule, onClose, onDone }: { slips: any[]; handover: boolean; moneyRule: MoneyRule; onClose: () => void; onDone: (message: string) => void }) {
  const [signed, setSigned] = useState<Signed>(NOT_SIGNED);
  const [name, setName] = useState(handover ? slips[0]?.driverName || "" : "");
  const [photo, setPhoto] = useState("");
  const [money, setMoney] = useState<Record<string, DoorDraft>>({});
  const [error, setError] = useState("");
  const rules = usePaymentRules(moneyRule === "no");
  const [confirm, state] = useMutation(CONFIRM_DELIVERIES);
  const who = (slip: any) => slip.customer?.name || slip.challanNumber;
  // What an order still needs is asked once, on the first of its slips here.
  const first = new Set(slips.filter((slip, index) => slips.findIndex((other) => other.salesOrderId === slip.salesOrderId) === index).map((slip) => slip.id));
  const issue = slips.map((slip) => moneyIssue(money[slip.id], toCollect(slip), who(slip))).find(Boolean) || "";
  const missing = issue || signedIssue(signed, handover);
  const numbers = slips.map((slip) => slip.challanNumber).join(", ");
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !state.loading) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="h-fit max-w-xl">
        <form
          noValidate
          onSubmit={async (event) => {
            event.preventDefault();
            if (missing || state.loading) return;
            setError("");
            const taken = slips.map((slip) => moneyInput(slip.id, money[slip.id])).filter(Boolean);
            try {
              await confirm({ variables: {
                ids: slips.map((slip) => slip.id), money: taken.length ? taken : undefined,
                proof: { proofType: "signed_challan", partyChallanSigned: signed.party, driverChallanSigned: !handover && signed.driver, receivedByName: name.trim() || undefined, proofUrl: photo || undefined },
              } });
              onDone(`${slips.length > 3 ? plural(slips.length, "slip") : numbers} ${handover ? "handed over" : "marked delivered"}. ${moneySaid(Object.values(money), moneyRule, rules)}`.trim());
            } catch (caught) { setError(errorText(caught)); }
          }}
        >
          <DialogHeader>
            <DialogTitle>{handover ? `Goods handed over to ${slips[0]?.customer?.name || "the customer"}?` : slips.length > 1 ? `Close ${plural(slips.length, "slip")} as delivered` : `Close ${slips[0].challanNumber} as delivered`}</DialogTitle>
            <DialogDescription>{handover ? `${numbers}. The goods leave stock and the slip closes.` : "Everything on them reached the customer. If something came back, use Not all delivered for that slip."}</DialogDescription>
          </DialogHeader>
          <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
            {slips.map((slip) => (
              <li key={slip.id} className="stack-3 py-3.5">
                <p className="text-sm font-semibold leading-5 text-[var(--ink)] [overflow-wrap:anywhere]">{who(slip)}<span className="block text-[13px] font-normal text-[var(--ink-3)]">{[slip.challanNumber, slip.orderNumber].filter(Boolean).join(", ")}</span></p>
                {slip.ewayText ? <Tag tone={slip.ewayUrgent ? "danger" : "warning"}>{slip.ewayText}</Tag> : null}
                {moneyRule === "no" ? null : slip.creditOnly ? <p className="text-[13px] leading-5 text-[var(--ink-3)]">On credit. No money to collect.</p> : first.has(slip.id) ? <DoorMoney draft={money[slip.id]} due={toCollect(slip)} waits={num(slip.due) - toCollect(slip)} who={who(slip)} rule={moneyRule} onChange={(draft) => setMoney((now) => ({ ...now, [slip.id]: draft }))} />
                  : <p className="text-[13px] leading-5 text-[var(--ink-3)]">Same order as above. Enter its money there.</p>}
              </li>
            ))}
          </ul>
          <div className="mt-4 stack-3">
            {handover ? <Field label="Collected by" hint="Name of the person, if known"><Input className="h-11" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></Field> : null}
            <SignedCopies value={signed} pickup={handover} onChange={setSigned} />
            <PhotoButton url={photo} onChange={setPhoto} />
            <Problem text={error} />
          </div>
          <DialogFooter className="items-center">
            {missing ? <p role="status" className="text-[13px] text-[var(--ink-3)] sm:mr-auto">{missing}</p> : null}
            <Button type="button" variant="outline" className="h-11 w-full sm:w-auto" disabled={state.loading} onClick={onClose}>Go back</Button>
            <Button type="submit" variant="success" className="h-11 w-full sm:w-auto" loading={state.loading} disabled={Boolean(missing)}>{handover ? "Mark handed over" : "Mark delivered"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function TransportDialog({ trip, seesCost, onClose, onDone }: { trip: any; seesCost: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const [value, setValue] = useState<Transport>(() => ({
    ...EMPTY_TRANSPORT, mode: trip.pickup ? "own_vehicle" : trip.mode, vehicleNumber: trip.vehicleNumber || "", driverName: trip.pickup ? "" : trip.driverName || "", driverPhone: trip.pickup ? "" : trip.driverPhone || "",
    transporterName: trip.transporterName || "", collectedBy: trip.pickup ? trip.driverName || "" : "", freight: trip.freightCost || trip.freightEntered ? String(trip.freightCost) : "", loading: trip.loadingCost ? String(trip.loadingCost) : "", notes: trip.notes || "",
    terms: trip.freightTerms || "we_pay", other: trip.otherCost ? String(trip.otherCost) : "", otherReason: trip.otherCostReason || "",
  }));
  const [tried, setTried] = useState(false);
  const [error, setError] = useState("");
  // The server knows the saved rate. When the freight differs from it, it asks why, and the list opens here.
  const [askWhy, setAskWhy] = useState(false);
  const [change, state] = useMutation(CHANGE_TRANSPORT);
  return (
    <ConfirmDialog
      open onOpenChange={(open) => { if (!open) onClose(); }} title="Change vehicle" description={`For ${trip.slips.length > 1 ? `all ${trip.slips.length} slips` : trip.slips[0]?.challanNumber}. Print the slips again after this.`} confirmLabel="Save vehicle" busy={state.loading}
      onConfirm={async () => {
        setTried(true); setError("");
        if (Object.keys(transportErrors(value)).length) return;
        if (askWhy && !value.freightReason) { setError("Choose why the freight is different."); return; }
        const paysUs = seesCost && value.mode !== "self_pickup" && value.terms !== "customer_pays";
        if (paysUs && trip.freightCost > 0 && !value.freight.trim()) { setError("Write the freight, or 0 if there is none."); return; }
        // An empty amount is normally "not entered" and stays as it was; one that was there and is cleared is zero.
        const cleared = paysUs ? { ...(trip.loadingCost > 0 && !value.loading.trim() ? { loadingCost: 0 } : {}), ...(trip.otherCost > 0 && !value.other.trim() ? { otherCost: 0 } : {}) } : {};
        try { await change({ variables: { ids: trip.slips.map((slip: any) => slip.id), input: { ...transportInput(value, seesCost), ...cleared } } }); onDone("Vehicle changed. Print the slips again."); } catch (caught) { const said = errorText(caught); if (/saved rate comes to/i.test(said)) setAskWhy(true); setError(said); }
      }}
    >
      <TransportFields value={value} onChange={setValue} showErrors={tried} seesCost={seesCost} />
      {askWhy ? <ReasonPicker use="freight_change" label="Why is the freight different?" onChange={(freightReason) => setValue((now) => ({ ...now, freightReason }))} /> : null}
      <Problem text={error} />
    </ConfirmDialog>
  );
}

/** The two signed copies that close a delivery. A pickup has no driver, so only the customer signs. */
function SignedCopies({ value, pickup, onChange }: { value: Signed; pickup?: boolean; onChange: (value: Signed) => void }) {
  return (
    <fieldset className="stack-2">
      <legend className="mp-field-label">Signed copies</legend>
      <CheckRow checked={value.party} onChange={(party) => onChange({ ...value, party })}>{pickup ? "The customer has signed the slip" : "Goods delivered, and the slip signed by the customer is here"}</CheckRow>
      {pickup ? null : <CheckRow checked={value.driver} onChange={(driver) => onChange({ ...value, driver })}>The slip signed by the driver or transporter is here</CheckRow>}
    </fieldset>
  );
}
type Signed = { party: boolean; driver: boolean };
const NOT_SIGNED: Signed = { party: false, driver: false };
const signedIssue = (value: Signed, pickup = false) => !value.party ? (pickup ? "Tick that the customer signed." : "Tick that the customer's signed copy is here.") : !pickup && !value.driver ? "Tick that the driver's signed copy is here." : "";

/** What came back, item by item. The rest of the slip closes as delivered. */
export function PartDeliveryDialog({ slip, moneyRule, onClose, onDone }: { slip: any; moneyRule: MoneyRule; onClose: () => void; onDone: (message: string) => void }) {
  const [back, setBack] = useState<Record<string, { good: string; broken: string }>>({});
  const [reason, setReason] = useState("");
  const [signed, setSigned] = useState<Signed>(NOT_SIGNED);
  const [photo, setPhoto] = useState("");
  const [money, setMoney] = useState<DoorDraft>();
  const rules = usePaymentRules(moneyRule === "no");
  const [error, setError] = useState("");
  const [confirm, state] = useMutation(CONFIRM_PART);
  const read = (item: any) => { const row = back[item.dispatchLineId]; const good = typedQuantity(item.isStone, row?.good || ""); const broken = typedQuantity(item.isStone, row?.broken || ""); const total = good + broken;
    return { good, broken, total, bad: Number.isNaN(total) ? (item.isStone ? "Type sq ft with at most two decimals." : "Type a whole number.") : total > item.quantity ? `Only ${item.pieces || item.text} went out.` : "" };
  };
  const rows = slip.items.map((item: any) => ({ item, ...read(item) }));
  const problem = rows.find((row: any) => row.bad);
  const any = rows.some((row: any) => row.total > 0);
  const all = rows.every((row: any) => row.total === row.item.quantity);
  const missing = problem ? `Check ${problem.item.name}. ${problem.bad}` : !any ? "Enter what came back." : all ? "Everything came back. Close this and use Delivery failed." : !reason ? "Choose why." : signedIssue(signed) ? signedIssue(signed) : moneyIssue(money, toCollect(slip), "Money");
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !state.loading) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="h-fit max-w-2xl">
        <form
          noValidate
          onSubmit={async (event) => {
            event.preventDefault();
            if (missing || state.loading) return;
            setError("");
            try {
              await confirm({ variables: {
                id: slip.id, reason, lines: rows.filter((row: any) => row.total > 0).map((row: any) => ({ dispatchLineId: row.item.dispatchLineId, cameBackGood: row.good, cameBackDamaged: row.broken })),
                proof: { proofType: "signed_challan", partyChallanSigned: signed.party, driverChallanSigned: signed.driver, proofUrl: photo || undefined }, money: moneyInput(slip.id, money),
              } });
              onDone(`${slip.challanNumber} is closed. What came back is recorded, and the rest is still owed on ${slip.orderNumber || "the order"}. ${money ? moneySaid([money], moneyRule, rules) : ""}`.trim());
            } catch (caught) { setError(errorText(caught)); }
          }}
        >
          <DialogHeader>
            <DialogTitle>What came back from {slip.customer?.name || slip.challanNumber}?</DialogTitle>
            <DialogDescription>{slip.challanNumber}. Good pieces go back into stock for this order. Broken pieces are set aside. The order shows what is still owed.</DialogDescription>
          </DialogHeader>
          <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
            {rows.map(({ item, good, broken, total, bad }: any) => {
              const line = { unit: item.step > 1 ? "Box" : item.unit, step: item.step, piecesPerBox: item.piecesPerBox, soldBy: item.soldBy, isStone: item.isStone };
              const set = (patch: any) => setBack((current) => ({ ...current, [item.dispatchLineId]: { ...(current[item.dispatchLineId] || { good: "", broken: "" }), ...patch } }));
              const row = back[item.dispatchLineId] || { good: "", broken: "" };
              return (
                <li key={item.dispatchLineId} className="grid gap-3 py-3.5 sm:grid-cols-[minmax(0,1fr)_7.5rem_7.5rem] sm:items-start">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold leading-5 text-[var(--ink)] [overflow-wrap:anywhere]">{item.name}</p>
                    <p className="text-[13px] leading-5 text-[var(--ink-3)]">Sent {item.text}{item.pieces ? ` (${item.pieces})` : ""}{item.shadeText ? `, ${item.shadeText}` : ""}</p>
                    <p className={cn("text-[13px] leading-5", bad ? "font-medium text-[var(--danger-fg)]" : "text-[var(--ink-3)]")} aria-live="polite">
                      {bad ? bad : total > 0 ? `Customer keeps ${quantityText(line, item.quantity - good - broken)}` : ""}
                    </p>
                  </div>
                  <Field label={`Good, ${item.unit}`}><Input className="h-11 tabular-nums" inputMode={item.isStone ? "decimal" : "numeric"} placeholder="0" aria-label={`${item.name}: came back good, in ${item.unit}`} value={row.good} onChange={(event) => set({ good: event.target.value })} /></Field>
                  <Field label={`Broken, ${item.unit}`}><Input className="h-11 tabular-nums" inputMode={item.isStone ? "decimal" : "numeric"} placeholder="0" aria-label={`${item.name}: came back broken, in ${item.unit}`} value={row.broken} onChange={(event) => set({ broken: event.target.value })} /></Field>
                </li>
              );
            })}
          </ul>
          <div className="mt-4 stack-3">
            <ReasonPicker use="delivery_short" label="Why was it not all delivered?" onChange={setReason} />
            <SignedCopies value={signed} onChange={setSigned} />
            {slip.creditOnly ? null : <DoorMoney draft={money} due={toCollect(slip)} waits={num(slip.due) - toCollect(slip)} who={slip.customer?.name || slip.challanNumber} rule={moneyRule} onChange={setMoney} />}
            <PhotoButton url={photo} onChange={setPhoto} />
            <Problem text={error} />
          </div>
          <DialogFooter className="items-center">
            {missing ? <p role="status" className="text-[13px] text-[var(--ink-3)] sm:mr-auto">{missing}</p> : null}
            <Button type="button" variant="outline" className="h-11 w-full sm:w-auto" disabled={state.loading} onClick={onClose}>Go back</Button>
            <Button type="submit" className="h-11 w-full sm:w-auto" loading={state.loading} disabled={Boolean(missing)}>Save what came back</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Hold another batch (another shade) of the same item for this order. */
export function SwapDialog({ order, line, picked, onClose, onDone }: { order: DeskOrder; line: DeskLine; picked?: PickedLine; onClose: () => void; onDone: (message: string) => void }) {
  const { data, loading, error: loadError, refetch } = useQuery(BATCH_CHOICES, { variables: { id: line.id }, fetchPolicy: "network-only" });
  const held = [...line.batches].filter((batch) => batch.quantity > 0);
  // Start from the batch that does not match: the one giving the smaller part of what is going.
  const going = batchesFor(line, picked?.quantity || line.ready.quantity, picked?.shade || null).sort((a, b) => a.going - b.going);
  const keyOf = (batch: { lotId: string; locationId: string }) => `${batch.lotId}:${batch.locationId}`;
  const [from, setFrom] = useState(going[0] ? keyOf(going[0]) : held[0] ? keyOf(held[0]) : "");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const [swap, state] = useMutation(SWAP_BATCH);
  const choices: any[] = (data?.dispatchBatchChoices || []).filter((row: any) => keyOf(row) !== from);
  const fromBatch = held.find((batch) => keyOf(batch) === from);
  const toBatch = choices.find((batch) => keyOf(batch) === to);
  const most = fromBatch && toBatch ? Math.min(fromBatch.quantity, toBatch.quantity) : 0;
  // Whole boxes move, unless the batch given up is itself a part box. Stone moves to the hundredth of a sq ft.
  const quantity = most < (fromBatch?.quantity || 0) && !line.isStone ? Math.floor(most / line.step) * line.step || most : most;
  useEffect(() => { setTo(""); }, [from]);
  const option = (batch: any, checked: boolean, name: string, onChange: () => void) => (
    <label key={keyOf(batch)} className={cn("flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-[var(--focus)]", checked ? "border-[var(--brand-600)] bg-[var(--brand-50)]" : "border-[var(--line-strong)] hover:border-[var(--input-border-hover)]")}>
      <input type="radio" name={name} checked={checked} onChange={onChange} className="h-5 w-5 shrink-0 accent-[var(--brand-600)]" />
      <span className="min-w-0"><b className="font-semibold text-[var(--ink)]">{batch.shadeText}</b><span className="block text-[13px] text-[var(--ink-3)] [overflow-wrap:anywhere]">{batch.text}, {[batch.place, batch.lotNumber].filter(Boolean).join(", ")}</span></span>
    </label>
  );
  return (
    <ConfirmDialog
      open onOpenChange={(open) => { if (!open) onClose(); }} title="Use another batch" description={`${line.name} for ${order.customer?.name || order.orderNumber}. The batch you give up goes back to free stock.`}
      confirmLabel={quantity ? `Swap ${quantityText(line, quantity)}` : "Swap"} busy={state.loading} confirmDisabled={!quantity}
      onConfirm={async () => {
        setError("");
        try {
          const result = await swap({ variables: { input: { salesOrderLineId: line.id, fromLotId: fromBatch!.lotId, locationId: fromBatch!.locationId, toLotId: toBatch.lotId, toLocationId: toBatch.locationId, quantity } } });
          onDone(result.data?.swapHeldBatch?.message || "Batch changed.");
        } catch (caught) { setError(errorText(caught)); }
      }}
    >
      <fieldset className="stack-2"><legend className="mp-field-label">Instead of</legend>{held.map((batch) => option(batch, keyOf(batch) === from, "swap-from", () => setFrom(keyOf(batch))))}</fieldset>
      <fieldset className="stack-2"><legend className="mp-field-label">Send from</legend>
        {loading ? <p role="status" className="text-sm text-[var(--ink-3)]">Looking for free batches…</p>
          : loadError ? <QueryErrorBanner error={loadError} onRetry={() => refetch()} />
            : choices.length ? choices.map((batch) => option(batch, keyOf(batch) === to, "swap-to", () => setTo(keyOf(batch))))
              : <p className="text-sm text-[var(--ink-3)]">No other batch of this item is free. Every other piece is held for another order.</p>}
      </fieldset>
      {toBatch && fromBatch && toBatch.quantity < fromBatch.quantity ? <p className="text-[13px] text-[var(--ink-3)]">Only {quantityText(line, toBatch.quantity)} is free there, so that much is swapped. The rest stays as it is.</p> : null}
      <Problem text={error} />
    </ConfirmDialog>
  );
}
