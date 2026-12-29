"use client";

import { useIsDispatch } from "@/hooks/use-view-role";
import Link from "next/link";
import { gql } from "@/lib/gql";
import { cn } from "@/lib/utils";
import { graphQLErrorsOf } from "@/lib/server-errors";
import { isNetworkFailure } from "@/lib/apollo-errors";

export const DESK = gql`
  query DispatchDesk($stage: String, $search: String, $ownerId: String, $area: String, $goods: String, $locationId: String, $waitingDays: Float, $moneyDue: Boolean, $completeOnly: Boolean, $salesOrderId: String, $orderIds: [String!], $page: Float, $pageSize: Float) {
    dispatchDesk(stage: $stage, search: $search, ownerId: $ownerId, area: $area, goods: $goods, locationId: $locationId, waitingDays: $waitingDays, moneyDue: $moneyDue, completeOnly: $completeOnly, salesOrderId: $salesOrderId, orderIds: $orderIds, page: $page, pageSize: $pageSize)
  }
`;
export const DESK_LIST = gql`
  query DispatchDeskList($stage: String, $search: String, $ownerId: String, $area: String, $goods: String, $locationId: String, $waitingDays: Float, $moneyDue: Boolean, $completeOnly: Boolean, $salesOrderId: String) {
    dispatchDeskList(stage: $stage, search: $search, ownerId: $ownerId, area: $area, goods: $goods, locationId: $locationId, waitingDays: $waitingDays, moneyDue: $moneyDue, completeOnly: $completeOnly, salesOrderId: $salesOrderId)
  }
`;
export const TRANSPORT_CHOICES = gql`query TransportChoices { transportChoices }`;
export const LOAD_PREVIEW = gql`query DispatchLoadPreview($input: LoadPreviewInput!) { dispatchLoadPreview(input: $input) }`;
export const SET_WEIGHT = gql`mutation SetItemWeight($id: ID!, $kg: Float) { setItemWeight(productId: $id, weightKg: $kg) }`;
export const MAKE_LOAD = gql`mutation MakeDispatchLoad($input: MakeDispatchLoadInput!) { makeDispatchLoad(input: $input) }`;
export const CHANGE_TRANSPORT = gql`mutation ChangeLoadTransport($ids: [ID!]!, $input: LoadTransportInput!) { changeLoadTransport(ids: $ids, input: $input) }`;
export const MARK_LEFT = gql`mutation MarkSlipsLeft($ids: [ID!]!) { markSlipsLeft(ids: $ids) }`;
export const CONFIRM_DELIVERIES = gql`mutation ConfirmDeliveries($ids: [ID!]!, $proof: ConfirmDeliveryInput!, $money: [DoorMoneyInput!]) { confirmDeliveries(ids: $ids, proof: $proof, money: $money) }`;
export const CONFIRM_PART = gql`mutation ConfirmPartDelivery($id: ID!, $lines: [PartDeliveryLineInput!]!, $reason: String!, $proof: ConfirmDeliveryInput!, $money: DoorMoneyInput) { confirmPartDelivery(id: $id, lines: $lines, reason: $reason, proof: $proof, money: $money) }`;
export const CANCEL_SLIP = gql`mutation CancelSlip($id: ID!, $reason: String!) { cancelChallan(id: $id, reason: $reason, releasePick: true) }`;
export const DELIVERY_FAILED = gql`mutation DeliveryFailed($id: ID!, $reason: String!) { reportFailedDelivery(id: $id, reason: $reason) }`;
export const BATCH_CHOICES = gql`query DispatchBatchChoices($id: ID!) { dispatchBatchChoices(salesOrderLineId: $id) }`;
export const SWAP_BATCH = gql`mutation SwapHeldBatch($input: SwapHeldBatchInput!) { swapHeldBatch(input: $input) }`;

export type Stage = "waiting" | "ready" | "loading" | "road" | "delivered";
export const STAGES: Array<{ id: Stage; label: string; sub: string }> = [
  { id: "waiting", label: "Waiting for goods", sub: "Ordered, not here yet" },
  { id: "ready", label: "Ready to send", sub: "Orders with goods here" },
  { id: "loading", label: "Loading", sub: "Slip made, not left" },
  { id: "road", label: "On the road", sub: "Signed slip to come back" },
  { id: "delivered", label: "Delivered", sub: "Signed slip received" },
];

export const rupees = (value: unknown) => `₹${Math.round(Number(value || 0)).toLocaleString("en-IN")}`;
export const plural = (count: number, word: string) => `${count.toLocaleString("en-IN")} ${word}${count === 1 ? "" : "s"}`;

export function errorText(error: any): string {
  const messages = graphQLErrorsOf(error).map((item) => item.message).filter(Boolean);
  if (messages.length) return messages.join(" ");
  return isNetworkFailure(error) ? "The server could not be reached. Check the connection and try again." : error?.message || "Something went wrong. Try again.";
}

/** "today 14:05", "yesterday", "8 Dec". */
export function dayText(value?: string | null, withTime = false): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  const startOf = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(date)) / 86400000);
  if (days === 0) return withTime ? `today ${date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false })}` : "today";
  if (days === 1) return "yesterday";
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

/** The driver's page: stops in order, with the goods for each. */
export const tripSheetUrl = (loadId: string) => `/api/pdf/trip/${loadId}`;
export const tripHref = (loadId: string) => `/dashboard/transport/trip/${loadId}`;

/** One slip, or several slips in one file. */
export const slipsUrl = (ids: string[]) => (ids.length === 1 ? `/api/pdf/dispatch/${ids[0]}` : `/api/pdf/dispatch/batch?ids=${ids.join(",")}`);

const TAG = {
  plain: "bg-[var(--bg-soft)] text-[var(--ink-2)]",
  warning: "bg-[var(--warning-bg)] text-[var(--warning-fg)]",
  info: "bg-[var(--info-bg)] text-[var(--info-fg)]",
  success: "bg-[var(--success-bg)] text-[var(--success-fg)]",
  danger: "bg-[var(--danger-bg)] text-[var(--danger-fg)]",
};
export function Tag({ tone = "plain", children }: { tone?: keyof typeof TAG; children: React.ReactNode }) {
  return <span className={cn("inline-flex items-center rounded px-2 py-0.5 text-[13px] font-semibold", TAG[tone])}>{children}</span>;
}

export function OrderLink({ id, number }: { id?: string | null; number?: string | null }) {
  const dispatch = useIsDispatch();
  if (!id || !number) return null;
  // The order page is about money, so dispatch staff get the number only.
  if (dispatch) return <span className="font-semibold text-[var(--ink-2)]">{number}</span>;
  return <Link href={`/dashboard/orders/${id}`} className="rounded-sm font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]">{number}</Link>;
}

/** A 44px tick box. */
export function Tick({ label, checked, partly, disabled, onChange }: { label: string; checked: boolean; partly?: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="grid h-11 w-11 shrink-0 cursor-pointer place-items-center has-[:disabled]:cursor-not-allowed">
      <span className="sr-only">{label}</span>
      <input
        type="checkbox"
        className="h-5 w-5 cursor-pointer accent-[var(--brand-600)] dark:[color-scheme:dark] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] disabled:cursor-not-allowed"
        checked={checked}
        disabled={disabled}
        ref={(node) => { if (node) node.indeterminate = Boolean(partly && !checked); }}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

export function CheckRow({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium text-[var(--ink-2)]">
      <input type="checkbox" className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--brand-600)] dark:[color-scheme:dark] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)]" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {children}
    </label>
  );
}
