"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { useMutation } from "@apollo/client/react";
import { Percent, Search } from "lucide-react";
import { gql } from "@/lib/gql";
import { cn } from "@/lib/utils";
import { tabKeys } from "@/lib/tab-keys";
import { useQuery } from "@/hooks/use-query";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CommissionPanel, PAYOUT } from "@/components/accounts/order-commission";
import { FigureTable, ReportFiles, filled } from "@/components/accounts/report-parts";
import { NoAccessState, isAccessRefused } from "@/components/no-access-state";
import { QueryErrorBanner } from "@/components/query-state";
import { PAYMENT_MODES, exactRupees, indiaToday } from "@/lib/payment-reminder";
import { CheckRow, Tag, Tick, errorText, plural } from "../dispatch/desk-parts";
import { PANEL, Problem, Saved } from "../transport/parts";

const LEDGER = gql`query CommissionLedger($filters: AccountFilterInput) { commissionLedger(filters: $filters) }`;
const PAYMENTS = gql`query CommissionPayments($architectId: ID) { commissionPayments(architectId: $architectId) }`;
const PAY = gql`mutation PayCommission($input: CommissionPayInput!) { payCommission(input: $input) }`;
const CANCEL = gql`mutation CancelCommissionPayment($id: ID!, $reason: String!) { cancelCommissionPayment(id: $id, reason: $reason) }`;
const PAYOUTS = [["", "Every order"], ["open", "Still to settle"], ["pending", "Pending"], ["partial", "Partially paid"], ["paid", "Paid"], ["overpaid", "Paid too much"], ["not_applicable", "No commission"]];
const date = (value: string) => new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const paise = (value: number) => Math.round(value * 100);

/** Architect commission: what each order earned, what is paid, and what is still to pay. */
export default function CommissionPage() {
  useDocumentTitle("Architect commission");
  const pathname = usePathname();
  const [tab, setTab] = useState<"ledger" | "payments">("ledger");
  const [form, setForm] = useState({ from: "", to: "", architectId: "", ownerId: "", payout: "" });
  const [text, setText] = useState("");
  useEffect(() => { const params = new URLSearchParams(window.location.search); if (params.get("search")) setText(params.get("search")!); if (params.get("tab") === "payments") setTab("payments"); }, []);
  const search = useDebouncedValue(text.trim(), 300);
  const [ticked, setTicked] = useState<string[]>([]);
  const [paying, setPaying] = useState<any[] | null>(null);
  const [order, setOrder] = useState<any>(null);
  const [saved, setSaved] = useState(""); const [problem, setProblem] = useState("");
  const filters = filled({ ...form, search });
  const { data, previousData, error, refetch } = useQuery(LEDGER, { variables: { filters }, fetchPolicy: "cache-and-network" });
  const ledger = (data || previousData)?.commissionLedger;
  if (error && isAccessRefused(error)) return <NoAccessState area="architect commission" pageTitle="Architect commission" />;
  const set = (patch: Partial<typeof form>) => { setForm((now) => ({ ...now, ...patch })); setTicked([]); };
  const open = (id: typeof tab) => { setTab(id); setSaved(""); window.history.replaceState(null, "", id === "payments" ? `${pathname}?tab=payments` : pathname); };
  const rows: any[] = ledger?.rows || [];
  const chosen = rows.filter((row) => ticked.includes(row.id));
  const canTick = (row: any) => row.balance !== 0 && !(row.balance > 0 && row.customerTracked && !row.customerPaid) && (!chosen.length || row.architectId === chosen[0].architectId);
  const why = (row: any) => row.balance > 0 && row.customerTracked && !row.customerPaid ? `Customer still owes ${exactRupees(row.customerOwes)}` : row.balance > 0 && !row.customerTracked ? "Credit order" : "";
  return (
    <div className="stack-4 pb-24">
      <PageHeader title="Architect commission" description="On the basic amount of tiles, before GST. It counts from the day the order is confirmed, and is paid once the customer has paid." actions={tab === "ledger" ? <ReportFiles kind="commission" filters={filters} disabled={!ledger} onError={setProblem} /> : null} />
      <div role="tablist" onKeyDown={tabKeys} aria-label="Architect commission" className="flex gap-1 border-b border-[var(--line)]">
        {([["ledger", "Ledger"], ["payments", "Payments"]] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`commission-tab-${id}`} aria-selected={tab === id} aria-controls="commission-panel" onClick={() => open(id)}
            className={cn("-mb-px min-h-11 whitespace-nowrap border-b-2 px-3 text-sm font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)]", tab === id ? "border-[var(--brand-600)] text-[var(--brand-700)]" : "border-transparent text-[var(--ink-3)] hover:text-[var(--ink)]")}>{label}</button>
        ))}
      </div>
      <Saved text={saved} /><Problem text={problem} />
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      <div role="tabpanel" id="commission-panel" aria-labelledby={`commission-tab-${tab}`} className="stack-4">
        {tab === "payments" ? <Payments architects={ledger?.architects || []} onSaved={(message) => { setSaved(message); void refetch(); }} /> : (
          <>
            <section aria-label="Filters" className={cn(PANEL, "grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-6")}>
              <Field label="Orders from"><Input type="date" className="h-11 dark:[color-scheme:dark]" value={form.from} onChange={(event) => set({ from: event.target.value })} /></Field>
              <Field label="Up to"><Input type="date" className="h-11 dark:[color-scheme:dark]" value={form.to} onChange={(event) => set({ to: event.target.value })} /></Field>
              <Field label="Architect"><Select className="h-11" value={form.architectId} onChange={(event) => set({ architectId: event.target.value })}><option value="">All architects</option>{(ledger?.architects || []).map((row: any) => <option key={row.id} value={row.id}>{row.name}</option>)}</Select></Field>
              <Field label="Salesperson"><Select className="h-11" value={form.ownerId} onChange={(event) => set({ ownerId: event.target.value })}><option value="">All salespeople</option>{(ledger?.salespeople || []).map((row: any) => <option key={row.id} value={row.id}>{row.name}</option>)}</Select></Field>
              <Field label="Payout"><Select className="h-11" value={form.payout} onChange={(event) => set({ payout: event.target.value })}>{PAYOUTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select></Field>
              <Field label="Order or customer"><div className="relative"><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" /><Input type="search" aria-label="Order or customer" className="h-11 pl-9" value={text} onChange={(event) => { setText(event.target.value); setTicked([]); }} /></div></Field>
            </section>
            {!ledger ? (error ? null : <Skeleton className="h-48 w-full rounded-xl" />) : !rows.length ? <div className={PANEL}><EmptyState icon={Percent} title={Object.keys(filters).length ? "No order matches" : "No commission yet"} description={Object.keys(filters).length ? "Clear a filter to see more." : "It starts with new orders: choose Yes when an order that came through an architect is confirmed."} /></div> : (
              <>
                <section aria-label="Summary" className={PANEL}>
                  <h2 className="px-4 pt-4 text-lg font-semibold text-[var(--ink)]">By architect</h2>
                  <FigureTable label="Commission by architect" rows={ledger.summary} rowKey={(row) => row.architectId}
                    columns={[
                      { key: "architectName", label: "Architect", render: (row) => <Button variant="link" className="h-auto min-h-6 whitespace-normal px-0 py-0 text-left font-semibold" onClick={() => set({ architectId: form.architectId === row.architectId ? "" : row.architectId })}>{row.architectName}</Button> },
                      { key: "eligible", label: "Eligible basic sales", num: true, render: (row) => exactRupees(row.eligible) }, { key: "earned", label: "Commission earned", num: true, render: (row) => exactRupees(row.earned) },
                      { key: "paid", label: "Amount paid", num: true, render: (row) => exactRupees(row.paid) }, { key: "balance", label: "Balance payable", num: true, render: (row) => <b className={cn("font-semibold", row.balance < 0 ? "text-[var(--danger-fg)]" : "text-[var(--ink)]")}>{exactRupees(row.balance)}</b> },
                    ]}
                    totals={{ architectName: "Total", eligible: exactRupees(ledger.totals.eligible), earned: exactRupees(ledger.totals.earned), paid: exactRupees(ledger.totals.paid), balance: exactRupees(ledger.totals.balance) }} />
                </section>
                <section aria-label="Orders" className={PANEL}>
                  <h2 className="px-4 pt-4 text-lg font-semibold text-[var(--ink)]">Orders<span className="block text-[13px] font-normal text-[var(--ink-3)]">Tick the orders of one architect to pay them together.</span></h2>
                  <FigureTable label="Commission by order" minWidth="66rem" tight rows={rows} rowKey={(row) => row.id} highlight={(row) => ticked.includes(row.id)}
                    columns={[
                      { key: "tick", label: "", render: (row) => <div className="-m-2.5"><Tick label={`Tick ${row.orderNumber}`} checked={ticked.includes(row.id)} disabled={!ticked.includes(row.id) && !canTick(row)} onChange={(on) => setTicked((now) => (on ? [...now, row.id] : now.filter((id) => id !== row.id)))} /></div> },
                      { key: "orderNumber", label: "Order", render: (row) => <><Button variant="link" className="h-auto min-h-6 px-0 py-0 font-semibold" onClick={() => setOrder(row)}>{row.orderNumber}</Button><span className="block whitespace-nowrap text-[13px] text-[var(--ink-3)]">{date(row.orderDate)}{row.orderCancelled ? ", cancelled" : ""}</span></> },
                      { key: "customerName", label: "Customer", render: (row) => <>{row.customerName}<span className="block text-[13px] text-[var(--ink-3)]">{row.ownerName}</span></> }, { key: "architectName", label: "Architect" },
                      { key: "eligible", label: "Tile basic", num: true, render: (row) => exactRupees(row.eligible) }, { key: "excluded", label: "CP and sanitary, left out", num: true, render: (row) => exactRupees(row.excluded) },
                      { key: "percent", label: "%", num: true, render: (row) => (row.applicable ? `${row.percent}%` : "No") }, { key: "earned", label: "Commission", num: true, render: (row) => <b className="font-semibold text-[var(--ink)]">{exactRupees(row.earned)}</b> },
                      { key: "balance", label: "To pay", num: true, render: (row) => <span className={row.balance < 0 ? "font-semibold text-[var(--danger-fg)]" : ""}>{exactRupees(row.balance)}</span> },
                      { key: "payout", label: "Payout", render: (row) => <><Tag tone={PAYOUT[row.payout]?.tone}>{PAYOUT[row.payout]?.text || row.payout}</Tag>{why(row) ? <span className="mt-1 block text-[13px] text-[var(--ink-3)]">{why(row)}</span> : null}{row.changes ? <span className="mt-1 block text-[13px] text-[var(--ink-3)]">Changed {plural(row.changes, "time")}</span> : null}</> },
                      { key: "paidHow", label: "Paid on, and how", render: (row) => (row.paidHow ? <>{row.lastPaidOn ? date(row.lastPaidOn) : ""}<span className="block text-[13px] text-[var(--ink-3)] [overflow-wrap:anywhere]">{row.paidHow}</span></> : <span className="text-[var(--ink-3)]">Not paid</span>) },
                    ]} />
                </section>
              </>
            )}
          </>
        )}
      </div>
      {tab === "ledger" && chosen.length ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div role="region" aria-label="Ticked orders" className="pointer-events-auto mx-auto flex w-fit max-w-full flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-[var(--ink)] py-2 pl-5 pr-2 text-[var(--surface)] shadow-[var(--sh-xl)]">
            <p className="text-sm font-semibold" aria-live="polite">{plural(chosen.length, "order")} of {chosen[0].architectName}, {exactRupees(chosen.reduce((sum, row) => sum + paise(row.balance), 0) / 100)}</p>
            <Button className="h-11" onClick={() => { setSaved(""); setPaying(chosen); }}>Record payment</Button>
          </div>
        </div>
      ) : null}
      {paying ? <PayDialog rows={paying} onClose={() => setPaying(null)} onDone={(message) => { setPaying(null); setTicked([]); setSaved(message); window.scrollTo({ top: 0, behavior: "smooth" }); void refetch(); }} /> : null}
      {order ? (
        <Dialog open onOpenChange={(next) => { if (!next) setOrder(null); }}>
          <DialogContent showClose className="h-fit max-w-2xl">
            <DialogHeader><DialogTitle>Commission on {order.orderNumber}</DialogTitle><DialogDescription>{order.customerName}. <Link href={`/dashboard/orders/${order.salesOrderId}`} className="font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline">Open the order</Link></DialogDescription></DialogHeader>
            <CommissionPanel salesOrderId={order.salesOrderId} onChanged={() => void refetch()} />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

function PayDialog({ rows, onClose, onDone }: { rows: any[]; onClose: () => void; onDone: (message: string) => void }) {
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((row) => [row.id, String(row.balance)])));
  const [form, setForm] = useState({ paidOn: indiaToday(), mode: "bank_transfer", reference: "", note: "" });
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [key] = useState(() => `commission-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const [pay, state] = useMutation(PAY);
  const credit = rows.filter((row) => row.balance > 0 && !row.customerTracked);
  const number = (id: string) => Number(String(amounts[id] || "0").replace(/[,\s₹]/g, ""));
  const total = rows.reduce((sum, row) => sum + paise(number(row.id)), 0);
  const mode = PAYMENT_MODES.find((row) => row.value === form.mode);
  const wrong = rows.find((row) => { const value = paise(number(row.id)); const most = paise(row.balance); return !Number.isFinite(value) || (most > 0 ? value < 0 || value > most : value > 0 || value < most); });
  const missing = wrong ? `Check ${wrong.orderNumber}: ${wrong.balance > 0 ? `up to ${exactRupees(wrong.balance)} can be paid` : `up to ${exactRupees(-wrong.balance)} can be set off, written with a minus`}.` : total < 0 ? "More is set off than paid. Leave some for the next payment."
    : !rows.some((row) => paise(number(row.id)) !== 0) ? "Enter an amount." : total > 0 && mode?.needsReference && !form.reference.trim() ? `Enter the ${mode.referenceLabel || "reference"}.` : credit.length && !confirmed ? "Tick that the customer has paid." : "";
  return (
    <ConfirmDialog open onOpenChange={(open) => { if (!open) onClose(); }} title={`Commission paid to ${rows[0].architectName}`} description="Record it after the money is given. It shows in the ledger with its date and reference."
      confirmLabel={`Record ${exactRupees(Math.max(0, total || 0) / 100)}`} cancelLabel="Go back" busy={state.loading} confirmDisabled={Boolean(missing)}
      onConfirm={async () => {
        setError("");
        try {
          const result = await pay({ variables: { input: { architectId: rows[0].architectId, lines: rows.map((row) => ({ commissionId: row.id, amount: number(row.id) })).filter((line) => line.amount), paidOn: form.paidOn, mode: form.mode, reference: form.reference.trim() || undefined, note: form.note.trim() || undefined, customerPaidConfirmed: confirmed || undefined, idempotencyKey: key } } });
          onDone(result.data.payCommission.message);
        } catch (caught) { setError(errorText(caught)); }
      }}>
      <div className="stack-3">
        <ul className="divide-y divide-[var(--line)] border-y border-[var(--line)]">{rows.map((row) => (
          <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_9rem] items-center gap-3 py-2.5 text-sm">
            <p className="min-w-0 leading-5"><b className="font-semibold text-[var(--ink)]">{row.orderNumber}</b>, {row.customerName}<span className="block text-[13px] text-[var(--ink-3)]">{row.balance > 0 ? `${exactRupees(row.balance)} to pay` : `${exactRupees(-row.balance)} was paid too much`}</span></p>
            <Input className="h-11 text-right tabular-nums" inputMode="text" aria-label={`Amount for ${row.orderNumber}, in rupees`} value={amounts[row.id]} onChange={(event) => setAmounts((now) => ({ ...now, [row.id]: event.target.value }))} />
          </li>
        ))}</ul>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Paid on" required><Input type="date" className="h-11 dark:[color-scheme:dark]" max={indiaToday()} value={form.paidOn} onChange={(event) => setForm({ ...form, paidOn: event.target.value })} /></Field>
          <Field label="How it was paid" required><Select className="h-11" value={form.mode} onChange={(event) => setForm({ ...form, mode: event.target.value })}>{PAYMENT_MODES.map((row) => <option key={row.value} value={row.value}>{row.label}</option>)}</Select></Field>
          <Field label={mode?.referenceLabel || "Reference"} required={Boolean(mode?.needsReference)}><Input className="h-11" maxLength={120} value={form.reference} onChange={(event) => setForm({ ...form, reference: event.target.value })} /></Field>
          <Field label="Note, if any"><Input className="h-11" maxLength={300} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></Field>
        </div>
        {credit.length ? <CheckRow checked={confirmed} onChange={setConfirmed}>The customer has paid for {credit.map((row) => row.orderNumber).join(", ")} (credit order, not followed in the app)</CheckRow> : null}
        {missing ? <p role="status" className="text-[13px] text-[var(--ink-3)]">{missing}</p> : null}
        <Problem text={error} />
      </div>
    </ConfirmDialog>
  );
}

function Payments({ architects, onSaved }: { architects: any[]; onSaved: (message: string) => void }) {
  const [architectId, setArchitectId] = useState("");
  const [cancelling, setCancelling] = useState<any>(null);
  const [reason, setReason] = useState(""); const [error, setError] = useState("");
  const { data, error: loadError, refetch } = useQuery(PAYMENTS, { variables: { architectId: architectId || undefined }, fetchPolicy: "cache-and-network" });
  const [cancel, state] = useMutation(CANCEL);
  const rows = useMemo<any[]>(() => data?.commissionPayments || [], [data]);
  return (
    <>
      <Field label="Architect" className="max-w-xs"><Select className="h-11" value={architectId} onChange={(event) => setArchitectId(event.target.value)}><option value="">All architects</option>{architects.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</Select></Field>
      {loadError ? <QueryErrorBanner error={loadError} onRetry={() => refetch()} /> : !data ? <Skeleton className="h-40 w-full rounded-xl" /> : !rows.length ? <div className={PANEL}><EmptyState icon={Percent} title="No commission is paid yet" description="Tick orders in the ledger and press Record payment." /></div> : (
        <section aria-label="Payments" className={PANEL}>
          <FigureTable label="Commission payments" minWidth="56rem" rows={rows} rowKey={(row) => row.id}
            columns={[
              { key: "paymentNumber", label: "Payment", render: (row) => <><b className="whitespace-nowrap font-semibold text-[var(--ink)]">{row.paymentNumber}</b><span className="block text-[13px] text-[var(--ink-3)]">{date(row.paidOn)}</span></> }, { key: "architectName", label: "Architect" },
              { key: "lines", label: "Orders", render: (row) => row.lines.map((line: any) => `${line.orderNumber} (${exactRupees(line.amount)})`).join(", ") },
              { key: "mode", label: "How", render: (row) => <>{[row.mode, row.reference].filter(Boolean).join(", ")}{row.note ? <span className="block text-[13px] text-[var(--ink-3)]">{row.note}</span> : null}</> },
              { key: "amount", label: "Amount", num: true, render: (row) => <b className={cn("font-semibold text-[var(--ink)]", row.status === "cancelled" && "line-through")}>{exactRupees(row.amount)}</b> },
              { key: "status", label: "Recorded by", render: (row) => <>{row.by}{row.status === "cancelled" ? <span className="mt-1 block"><Tag tone="danger">Cancelled</Tag><span className="block text-[13px] text-[var(--ink-3)]">{row.cancelReason}</span></span> : <Button variant="link" className="block h-9 px-0" onClick={() => { setReason(""); setError(""); setCancelling(row); }}>Cancel payment</Button>}</> },
            ]} />
        </section>
      )}
      {cancelling ? (
        <ConfirmDialog open onOpenChange={(open) => { if (!open) setCancelling(null); }} title={`Cancel ${cancelling.paymentNumber}?`} description={`${exactRupees(cancelling.amount)} to ${cancelling.architectName}. The payment stays in the list as cancelled, and its orders are to pay again.`} confirmLabel="Cancel payment" cancelLabel="Go back" tone="danger" busy={state.loading} confirmDisabled={reason.trim().length < 3}
          onConfirm={async () => { setError(""); try { const result = await cancel({ variables: { id: cancelling.id, reason: reason.trim() } }); setCancelling(null); onSaved(result.data.cancelCommissionPayment.message); await refetch(); } catch (caught) { setError(errorText(caught)); } }}>
          <Field label="Why?" required><Input className="h-11" maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
          <Problem text={error} />
        </ConfirmDialog>
      ) : null}
    </>
  );
}
