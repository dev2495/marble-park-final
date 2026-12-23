"use client";

import { gql } from "@apollo/client";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Tag } from "../dispatch/desk-parts";

export const ME = gql`query TransportMe { me { id role effectivePermissions } }`;
export const TRIPS = gql`
  query TransportTrips($view: String, $flag: String, $search: String, $transporterId: String, $vehicleId: String, $from: String, $to: String, $page: Float, $pageSize: Float) {
    transportTrips(view: $view, flag: $flag, search: $search, transporterId: $transporterId, vehicleId: $vehicleId, from: $from, to: $to, page: $page, pageSize: $pageSize)
  }
`;
export const TRIP = gql`query TransportTrip($id: ID!) { transportTrip(id: $id) }`;
export const TRIP_SHEET = gql`query TripSheet($id: ID!) { tripSheet(id: $id) }`;
export const MARK_BACK = gql`mutation MarkTripBack($id: ID!) { markTripBack(id: $id) }`;
export const SET_STOPS = gql`mutation SetTripStops($id: ID!, $customerIds: [ID!]!) { setTripStops(id: $id, customerIds: $customerIds) }`;
export const SAVE_PAPERS = gql`mutation SaveSlipPapers($rows: [SlipPapersInput!]!) { saveSlipPapers(rows: $rows) }`;
export const SAVE_COSTS = gql`mutation SaveTripCosts($id: ID!, $input: TripCostsInput!) { saveTripCosts(id: $id, input: $input) }`;
export const FLEET = gql`query TransportFleet { transportFleet }`;
export const SAVE_TRANSPORTER = gql`mutation SaveTransporter($input: TransporterInput!) { saveTransporter(input: $input) }`;
export const SAVE_VEHICLE = gql`mutation SaveVehicle($input: VehicleInput!) { saveVehicle(input: $input) }`;
export const RATES = gql`query FreightRates { freightRates }`;
export const SAVE_RATE = gql`mutation SaveFreightRate($input: FreightRateInput!) { saveFreightRate(input: $input) }`;
export const DUES = gql`query FreightDues($search: String, $payee: String) { freightDues(search: $search, payee: $payee) }`;
export const PAYMENTS = gql`query FreightPayments($search: String, $page: Float, $pageSize: Float) { freightPayments(search: $search, page: $page, pageSize: $pageSize) }`;
export const PAY = gql`mutation PayFreight($input: PayFreightInput!) { payFreight(input: $input) }`;
export const CANCEL_PAYMENT = gql`mutation CancelFreightPayment($id: ID!, $reason: String!) { cancelFreightPayment(id: $id, reason: $reason) }`;

export const PANEL = "overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]";
export const STATE: Record<string, { text: string; tone: "plain" | "warning" | "info" | "success" | "danger" }> = {
  loading: { text: "Loading", tone: "plain" }, road: { text: "On the road", tone: "info" }, to_close: { text: "All slips closed", tone: "warning" }, back: { text: "Back", tone: "success" }, cancelled: { text: "Cancelled", tone: "plain" },
};
export const FLAG_TONE: Record<string, "plain" | "warning" | "info" | "danger"> = { eway_expired: "danger", failed: "danger", late: "danger", unsigned: "warning", eway: "warning", no_freight: "warning", to_close: "warning", road: "info" };
export const TERMS_TEXT: Record<string, string> = { we_pay: "We pay", charged: "We pay, charged on the order", customer_pays: "Customer pays the transporter" };

export const Problem = ({ text }: { text: string }) => (text ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-3 py-2.5 text-sm font-medium text-[var(--danger-fg)]">{text}</p> : null);
export const Saved = ({ text, children }: { text: string; children?: React.ReactNode }) => (text ? <div role="status" className="flex flex-wrap items-center gap-x-3 rounded-lg border border-[var(--success-border)] bg-[var(--success-bg)] px-4 py-2.5 text-sm font-semibold text-[var(--success-fg)]"><span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>{children}</div> : null);

/** A row of choices where one is on, with a count beside each. */
export function Choices<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<{ key: T; text: string; count?: number; tone?: "danger" | "warning" }>; onChange: (key: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((row) => (
        <button key={row.key} type="button" aria-pressed={value === row.key} onClick={() => onChange(row.key)}
          className={cn("inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus)]", value === row.key ? "border-[var(--brand-600)] bg-[var(--brand-50)] font-semibold text-[var(--brand-700)]" : "border-[var(--line-strong)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[var(--input-border-hover)]")}>
          {row.text}{row.count !== undefined ? <span className={cn("font-semibold tabular-nums", row.count && row.tone === "danger" ? "text-[var(--danger-fg)]" : row.count && row.tone === "warning" ? "text-[var(--warning-fg)]" : "text-[var(--ink-4)]")}>{row.count.toLocaleString("en-IN")}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Papers({ papers }: { papers: Array<{ key?: string; text: string; expired: boolean }> }) {
  return papers.length ? <span className="flex flex-wrap gap-1.5">{papers.map((paper) => <Tag key={paper.text} tone={paper.expired ? "danger" : "warning"}>{paper.text}</Tag>)}</span> : null;
}

export function FormFooter({ onClose, busy, label, disabled }: { onClose: () => void; busy: boolean; label: string; disabled?: boolean }) {
  return (
    <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-3">
      <Button type="button" variant="outline" className="h-11" disabled={busy} onClick={onClose}>Go back</Button>
      <Button type="submit" className="h-11" loading={busy} disabled={disabled}>{label}</Button>
    </div>
  );
}

export const dateText = (value?: string | null) => (value ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00+05:30` : value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "");
