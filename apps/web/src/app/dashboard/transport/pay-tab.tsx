"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation } from "@apollo/client/react";
import { useQuery } from "@/hooks/use-query";
import { CheckCircle2, Receipt, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Pager } from "@/components/ui/pager";
import { Skeleton } from "@/components/ui/skeleton";
import { ModeButtons } from "@/components/cash-orders/payment-fields";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { QueryErrorBanner } from "@/components/query-state";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { PAYMENT_MODES, exactRupees, indiaToday, modeLabel, requestKey } from "@/lib/payment-reminder";
import { cn } from "@/lib/utils";
import { Tag, Tick, errorText, plural, tripHref } from "../dispatch/desk-parts";
import { CANCEL_PAYMENT, Choices, DUES, FormFooter, PANEL, PAY, PAYMENTS, Problem, Saved, dateText } from "./parts";

type Props = { params: URLSearchParams; go: (patch: Record<string, string>) => void; canPay: boolean; seesTrips: boolean };
const amountOf = (text: string) => Math.round(Number(text.replace(/[,\s₹]/g, "") || 0) * 100) / 100;
const daysText = (days: number) => (days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`);

export function PayTab({ params, go, canPay, seesTrips }: Props) {
  const show = params.get("show") === "paid" ? "paid" : "due";
  const search = params.get("search") || "";
  const [text, setText] = useState(search);
  const typed = useDebouncedValue(text.trim(), 300);
  useEffect(() => { if (typed !== search) go({ search: typed, page: "" }); }, [typed]); // eslint-disable-line react-hooks/exhaustive-deps
  const [saved, setSaved] = useState("");
  return (
    <div className="stack-4">
      <div className="flex flex-wrap items-center gap-2">
        <Choices label="Freight" value={show} options={[{ key: "due", text: "Still to pay" }, { key: "paid", text: "Paid" }]} onChange={(key) => { setSaved(""); go({ show: key === "due" ? "" : key, page: "" }); }} />
        <label className="relative block min-w-0 flex-[1_1_14rem]">
          <span className="sr-only">{show === "due" ? "Search transporter, trip, vehicle or LR" : "Search bill number, transporter, trip or reference"}</span>
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" />
          <Input type="search" className="h-11 pl-10" value={text} placeholder={show === "due" ? "Transporter, trip, vehicle or LR" : "Bill number, transporter, trip or reference"} onChange={(event) => setText(event.target.value)} />
        </label>
      </div>
      <Saved text={saved} />
      {show === "due" ? <Dues search={search} canPay={canPay} seesTrips={seesTrips} onPaid={setSaved} /> : <Paid search={search} page={Number(params.get("page")) || 1} go={go} canPay={canPay} onCancelled={setSaved} />}
    </div>
  );
}

function Dues({ search, canPay, seesTrips, onPaid }: { search: string; canPay: boolean; seesTrips: boolean; onPaid: (text: string) => void }) {
  const [payee, setPayee] = useState("");
  const { data, previousData, error, refetch } = useQuery(DUES, { variables: { search: search || undefined, payee: payee || undefined }, fetchPolicy: "cache-and-network" });
  const dues = (data || previousData)?.freightDues;
  /** What is ticked: rows of one transporter at a time, because one payment goes to one transporter. */
  const [ticked, setTicked] = useState<{ payee: string; rows: Record<string, any> }>({ payee: "", rows: {} });
  const [paying, setPaying] = useState<any>(null);
  const rows = Object.values(ticked.rows);
  const sum = rows.reduce((total, row) => total + Math.round(row.due * 100), 0) / 100;
  const keyOf = (row: any) => `${row.forType}:${row.forId}`;
  const tick = (group: any, some: any[], on: boolean) => setTicked((now) => {
    const next = now.payee === group.key ? { ...now.rows } : {};
    for (const row of some) { if (on) next[keyOf(row)] = row; else delete next[keyOf(row)]; }
    return { payee: group.key, rows: next };
  });
  if (error && !dues) return isAccessRefused(error) ? <NoAccessState area="freight payments" /> : <QueryErrorBanner error={error} onRetry={() => refetch()} />;
  if (!dues) return <div role="status" aria-label="Loading freight" className="stack-3"><Skeleton className="h-20 w-full rounded-xl" /><Skeleton className="h-40 w-full rounded-xl" /></div>;
  if (!dues.groups.length) return <div className={PANEL}><EmptyState icon={CheckCircle2} title={search ? "Nothing to pay matches" : "No freight is waiting to be paid"} description={search ? "Try another name or number." : "Trips show here once their vehicle has left, and incoming goods when we pay their freight."} /></div>;
  const group = dues.groups.find((row: any) => row.key === ticked.payee);
  return (
    <div className={cn("stack-4", rows.length && "pb-28")}>
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      <section aria-label="Total" className={cn(PANEL, "grid gap-x-8 gap-y-3 p-4 sm:grid-cols-[auto_1fr] sm:items-center")}>
        <p><span className="block text-[13px] text-[var(--ink-3)]">{search ? "Still to pay, for this search" : "Still to pay"}</span><b className="text-2xl font-bold tabular-nums text-[var(--ink)]">{exactRupees(dues.total)}</b></p>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 min-[560px]:grid-cols-4">
          {dues.ages.map((age: any) => <div key={age.key}><dt className="text-[13px] text-[var(--ink-3)]">{age.label}</dt><dd className={cn("text-sm font-semibold tabular-nums", age.amount && age.key === "older" ? "text-[var(--danger-fg)]" : "text-[var(--ink)]")}>{exactRupees(age.amount)}</dd></div>)}
        </dl>
      </section>
      {dues.groups.map((item: any) => {
        const mine = ticked.payee === item.key ? ticked.rows : {};
        const all = item.rows.every((row: any) => mine[keyOf(row)]);
        return (
          <section key={item.key} aria-label={item.name} className={PANEL}>
            <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-3 pl-1.5 pr-4">
              <div className="flex min-w-0 items-center gap-2">
                {canPay ? <Tick label={`Tick everything of ${item.name}`} checked={all} partly={Object.keys(mine).length > 0} onChange={(on) => tick(item, item.rows, on)} /> : <span className="w-2.5" />}
                <div className="min-w-0"><h2 className="text-base font-semibold leading-6 text-[var(--ink)] [overflow-wrap:anywhere]">{item.name}</h2><p className="text-[13px] leading-5 text-[var(--ink-3)]">{[plural(item.count, "item"), item.phone, `oldest ${daysText(item.oldestDays)}`].filter(Boolean).join(", ")}</p></div>
              </div>
              <p className="pl-[3.25rem] text-lg font-bold tabular-nums text-[var(--ink)] sm:pl-0">{exactRupees(item.total)}</p>
            </header>
            <ul>
              {item.rows.map((row: any) => (
                <li key={keyOf(row)} className={cn("grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-start gap-x-2 border-t border-[var(--line)] py-2 pl-1.5 pr-4", mine[keyOf(row)] && "bg-[color-mix(in_srgb,var(--brand-50)_45%,var(--surface))]")}>
                  {canPay ? <Tick label={`Tick ${row.number}`} checked={Boolean(mine[keyOf(row)])} onChange={(on) => tick(item, [row], on)} /> : <span />}
                  <div className="min-w-0 py-1.5">
                    <p className="text-sm font-semibold leading-5 text-[var(--ink)]">{row.forType === "load" && seesTrips ? <Link href={tripHref(row.forId)} className="text-[var(--brand-700)] hover:underline">{row.number}</Link> : row.number}</p>
                    <p className="text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{[row.forType === "load" ? (row.cancelled ? "Cancelled trip" : "Trip") : `Goods from ${row.supplierName}`, row.vehicleNumber, row.lrNumber && `LR ${row.lrNumber}`, `${dateText(row.date)}, ${daysText(row.days)}`].filter(Boolean).join(", ")}</p>
                  </div>
                  <p className="py-1.5 text-right text-sm font-semibold leading-5 tabular-nums text-[var(--ink)]">{exactRupees(row.due)}{row.paid > 0 ? <span className="block text-[13px] font-normal text-[var(--ink-3)]">{exactRupees(row.paid)} paid of {exactRupees(row.cost)}</span> : null}</p>
                </li>
              ))}
            </ul>
            {item.more ? <div className="border-t border-[var(--line)] px-4 py-1.5"><Button variant="link" className="h-11 px-0" onClick={() => setPayee(item.key)}>Show {plural(item.more, "more item")}</Button></div> : null}
          </section>
        );
      })}
      {rows.length ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div role="region" aria-label="Ticked freight" className="pointer-events-auto mx-auto flex max-w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-[var(--ink)] py-2 pl-4 pr-2 text-[var(--surface)] shadow-[var(--sh-xl)] sm:w-fit">
            <p className="min-w-0 flex-1 text-sm font-semibold" aria-live="polite">{plural(rows.length, "item")} of {group?.name || rows[0].payeeName}, <span className="tabular-nums">{exactRupees(sum)}</span></p>
            <Button className="h-11" onClick={() => setPaying({ name: rows[0].payeeName, rows })}>Mark as paid</Button>
            <button type="button" aria-label="Untick all" onClick={() => setTicked({ payee: "", rows: {} })} className="grid h-11 w-11 place-items-center rounded-md hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--surface)] dark:hover:bg-black/10"><X className="h-4 w-4" aria-hidden="true" /></button>
          </div>
        </div>
      ) : null}
      {paying ? <PayDialog name={paying.name} rows={paying.rows} onClose={() => setPaying(null)} onDone={(message) => { setPaying(null); setTicked({ payee: "", rows: {} }); onPaid(message); void refetch(); }} /> : null}
    </div>
  );
}

function PayDialog({ name, rows, onClose, onDone }: { name: string; rows: any[]; onClose: () => void; onDone: (message: string) => void }) {
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((row) => [row.forId, String(row.due)])));
  const [mode, setMode] = useState("upi");
  const [reference, setReference] = useState(""); const [bill, setBill] = useState(""); const [paidOn, setPaidOn] = useState(indiaToday()); const [notes, setNotes] = useState("");
  const [tried, setTried] = useState(false); const [error, setError] = useState("");
  const [pay, state] = useMutation(PAY);
  // One key for the form as it stands, so pressing twice, or again after a lost connection, pays once.
  const key = useRef({ content: "", value: "" });
  const info = PAYMENT_MODES.find((row) => row.value === mode);
  const lines = useMemo(() => rows.map((row) => ({ row, amount: amountOf(amounts[row.forId] || "") })), [rows, amounts]);
  const total = lines.reduce((sum, line) => sum + Math.round((line.amount || 0) * 100), 0) / 100;
  const wrong = lines.find((line) => !(line.amount > 0) || line.amount > line.row.due + 0.001);
  // An advance may be paid from the day the load was made; goods that came in, from the day they came.
  const from = rows.reduce((day, row) => (row.from > day ? row.from : day), "");
  const issue = wrong ? `${wrong.row.number}: enter an amount up to ${exactRupees(wrong.row.due)}.` : mode !== "cash" && (!paidOn || paidOn > indiaToday()) ? "Choose the day it was paid, up to today." : mode !== "cash" && paidOn < from ? `Choose ${dateText(from)} or later: ${rows.find((row) => row.from === from)?.number} is from that day.` : info?.needsReference && !reference.trim() ? `Enter the ${info.referenceLabel}.` : "";
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !state.loading) onClose(); }} dismissOnOverlay={false}>
      <DialogContent className="h-fit max-w-xl">
        <form noValidate onSubmit={async (event) => {
          event.preventDefault(); setTried(true); setError("");
          if (issue || state.loading) return;
          const input = { lines: lines.map(({ row, amount }) => ({ forType: row.forType, forId: row.forId, amount })), paidOn: mode === "cash" ? indiaToday() : paidOn, paymentMode: mode, reference: reference.trim() || undefined, billNumber: bill.trim() || undefined, notes: notes.trim() || undefined };
          const content = JSON.stringify(input);
          if (key.current.content !== content) key.current = { content, value: requestKey("freight") };
          try {
            const made = (await pay({ variables: { input: { ...input, idempotencyKey: key.current.value } } })).data.payFreight;
            onDone(`${made.paymentNumber}: ${exactRupees(made.amount)} paid to ${made.paidTo}.`);
          } catch (caught) { setError(errorText(caught)); }
        }}>
          <DialogHeader><DialogTitle>Pay {name}</DialogTitle><DialogDescription>Lower an amount to pay part of it. The rest stays on the list.</DialogDescription></DialogHeader>
          <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)]">
            {lines.map(({ row }) => (
              <li key={row.forId} className="grid grid-cols-[minmax(0,1fr)_8.5rem] items-center gap-3 py-2.5">
                <p className="min-w-0 text-sm font-semibold text-[var(--ink)]">{row.number}<span className="block text-[13px] font-normal text-[var(--ink-3)]">{exactRupees(row.due)} to pay, {dateText(row.date)}</span></p>
                <Input className="h-11 text-right tabular-nums" inputMode="decimal" aria-label={`Amount for ${row.number}, in rupees`} value={amounts[row.forId]} onChange={(event) => setAmounts((now) => ({ ...now, [row.forId]: event.target.value }))} />
              </li>
            ))}
          </ul>
          <p className="flex items-baseline justify-between py-3 text-sm font-semibold text-[var(--ink)]">Total<b className="text-lg tabular-nums">{exactRupees(total)}</b></p>
          <div className="stack-4">
            <ModeButtons value={mode} onChange={setMode} legend="How it was paid" />
            <div className="grid gap-4 sm:grid-cols-2">
              {mode === "cash" ? <div className="stack-1.5"><p className="mp-field-label">Paid on</p><p className="flex min-h-11 items-center text-sm text-[var(--ink-3)]">Today. Cash is always dated today.</p></div>
                : <Field label="Paid on" required><Input type="date" className="h-11 dark:[color-scheme:dark]" min={from || undefined} max={indiaToday()} value={paidOn} onChange={(event) => setPaidOn(event.target.value)} /></Field>}
              {mode === "cash" ? null : <Field label={info?.referenceLabel || "Reference"} required={Boolean(info?.needsReference)}><Input className="h-11" maxLength={120} autoComplete="off" value={reference} onChange={(event) => setReference(event.target.value)} /></Field>}
              <Field label="Transporter's bill number" hint="If there is one"><Input className="h-11" maxLength={60} autoComplete="off" value={bill} onChange={(event) => setBill(event.target.value)} /></Field>
              <Field label="Note" hint="If needed"><Input className="h-11" maxLength={300} value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
            </div>
            <Problem text={error || (tried ? issue : "")} />
          </div>
          <FormFooter onClose={onClose} busy={state.loading} label={`Save payment ${exactRupees(total)}`} />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Paid({ search, page, go, canPay, onCancelled }: { search: string; page: number; go: Props["go"]; canPay: boolean; onCancelled: (text: string) => void }) {
  const { data, previousData, error, refetch } = useQuery(PAYMENTS, { variables: { search: search || undefined, page, pageSize: 20 }, fetchPolicy: "cache-and-network" });
  const [cancelling, setCancelling] = useState<any>(null);
  const [reason, setReason] = useState(""); const [problem, setProblem] = useState("");
  const [cancel, state] = useMutation(CANCEL_PAYMENT);
  const list = (data || previousData)?.freightPayments;
  if (error && !list) return <QueryErrorBanner error={error} onRetry={() => refetch()} />;
  if (!list) return <div role="status" aria-label="Loading payments" className="stack-3"><Skeleton className="h-24 w-full rounded-xl" /><Skeleton className="h-24 w-full rounded-xl" /></div>;
  if (!list.rows.length) return <div className={PANEL}><EmptyState icon={Receipt} title={search ? "No payment matches" : "No freight has been paid yet"} description={search ? "Try the transporter, bill number or trip." : "Tick trips under Still to pay and mark them as paid."} /></div>;
  return (
    <>
      <ul className={cn(PANEL, "divide-y divide-[var(--line)]")}>
        {list.rows.map((row: any) => (
          <li key={row.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 px-4 py-3">
            <div className="min-w-0 flex-[1_1_16rem]">
              <p className="flex flex-wrap items-center gap-2 text-sm font-semibold leading-5 text-[var(--ink)]">{row.paidTo}{row.status === "cancelled" ? <Tag tone="danger">Cancelled</Tag> : null}</p>
              <p className="text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{[row.paymentNumber, dateText(row.paidOn), `${modeLabel(row.paymentMode)}${row.reference ? ` ${row.reference}` : ""}`, row.billNumber && `bill ${row.billNumber}`, row.createdBy && `by ${row.createdBy}`].filter(Boolean).join(", ")}</p>
              <p className="text-[13px] leading-5 text-[var(--ink-2)] [overflow-wrap:anywhere]">For {row.lines.map((line: any) => `${line.number} (${exactRupees(line.amount)})`).join(", ")}</p>
              {row.notes ? <p className="text-[13px] leading-5 text-[var(--ink-3)]">{row.notes}</p> : null}
              {row.status === "cancelled" ? <p className="text-[13px] leading-5 text-[var(--danger-fg)]">{row.cancelReason}{row.cancelledBy ? `, by ${row.cancelledBy}` : ""} on {dateText(row.cancelledAt)}</p> : null}
            </div>
            <div className="flex items-center gap-3"><p className={cn("text-base font-bold tabular-nums", row.status === "cancelled" ? "text-[var(--ink-4)] line-through" : "text-[var(--ink)]")}>{exactRupees(row.amount)}</p>
              {canPay && row.status === "paid" ? <Button variant="link" className="h-11 px-2" onClick={() => { setReason(""); setProblem(""); setCancelling(row); }}>Cancel payment</Button> : null}</div>
          </li>
        ))}
      </ul>
      {list.total > list.pageSize ? <Pager page={list.page} pageSize={list.pageSize} total={list.total} itemLabel="payments" onPageChange={(next) => go({ page: next > 1 ? String(next) : "" })} /> : null}
      {cancelling ? (
        <ConfirmDialog open onOpenChange={(open) => { if (!open) setCancelling(null); }} title={`Cancel ${cancelling.paymentNumber}?`} description={`${exactRupees(cancelling.amount)} to ${cancelling.paidTo}. It stays on the list as cancelled, and the freight shows as still to pay again.`} confirmLabel="Cancel payment" cancelLabel="Go back" tone="danger" busy={state.loading} confirmDisabled={!reason}
          onConfirm={async () => {
            setProblem("");
            try { await cancel({ variables: { id: cancelling.id, reason } }); onCancelled(`${cancelling.paymentNumber} is cancelled. ${exactRupees(cancelling.amount)} is to pay again.`); setCancelling(null); void refetch(); } catch (caught) { setProblem(errorText(caught)); }
          }}>
          <ReasonPicker use="freight_cancel" onChange={setReason} /><Problem text={problem} />
        </ConfirmDialog>
      ) : null}
    </>
  );
}
