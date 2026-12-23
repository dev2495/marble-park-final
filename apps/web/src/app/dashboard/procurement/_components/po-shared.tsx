"use client";

import { gql } from "@apollo/client";
import type { StatusTone } from "@/components/ui/status-pill";
import { isStone, sqftText } from "@/lib/stone";
import { exactRupees } from "@/lib/payment-reminder";

/** Queries and words shared by the PO register, the PO page and the receive panels (5 Dec 2026). */

export const PO_REGISTER = gql`
  query PurchaseOrderRegister($search: String, $status: String, $kind: String, $sort: String, $skip: Int, $take: Int) {
    purchaseOrderPage(search: $search, status: $status, kind: $kind, sort: $sort, skip: $skip, take: $take)
    me { id role effectivePermissions }
  }
`;

export const PO_DETAIL = gql`
  query PurchaseOrderDetail($id: ID!) {
    purchaseOrderDetail(id: $id)
    me { id role effectivePermissions }
  }
`;

export const RECEIVE_PO = gql`
  mutation ReceivePoFromPanel($input: ReceivePurchaseOrderInput!) {
    receivePurchaseOrder(input: $input)
  }
`;

export const MANUAL_GRN = gql`
  mutation ManualGrnFromPanel($input: ManualGoodsReceiptInput!) {
    createManualGoodsReceipt(input: $input)
  }
`;

export const CANCEL_PO = gql`
  mutation CancelPoFromPage($id: ID!, $reason: String!) {
    cancelPurchaseOrder(id: $id, reason: $reason)
  }
`;

export const RECEIVE_REFS = gql`
  query ReceivePanelRefs {
    stockLocations(status: "active")
    vendors(status: "active", take: 500)
    me { id role effectivePermissions }
  }
`;

/** Status words: what the PO still waits for, not the database word. */
export function poStatus(po: any): { label: string; tone: StatusTone } {
  const received = Number(po?.progress?.received || 0);
  switch (po?.status) {
    case "draft":
      return { label: "Draft", tone: "neutral" };
    case "ordered":
    case "sent":
      return { label: "Waiting for goods", tone: "warning" };
    case "partial_received":
    case "partial":
      return { label: "Part received", tone: "info" };
    case "received":
      return { label: "Fully received", tone: "success" };
    case "closed":
      return { label: "Closed", tone: "success" };
    case "cancelled":
      return received > 0 ? { label: "Part received, rest cancelled", tone: "neutral" } : { label: "Cancelled", tone: "danger" };
    default:
      return { label: String(po?.status || "Unknown").replaceAll("_", " "), tone: "neutral" };
  }
}

/** Ordered, received and so on for a whole PO. Stone on the same PO is a second figure in sq ft. */
export function progressText(progress: any, key: "ordered" | "received" | "cancelled" | "stillToCome") {
  const main = progress?.units === "SQFT" ? sqftText(progress?.[key]) : `${Number(progress?.[key] || 0).toLocaleString("en-IN")} ${progress?.units || "PC"}`;
  return progress?.stone ? `${main} + ${sqftText(progress.stone[key])}` : main;
}

export function isTile(line: any) {
  return String(line?.product?.category || line?.category || "").toLowerCase() === "tiles";
}

/** "12 BOX + 3 PC" for tiles packed in boxes, else "5 PC". Quantities are kept in base pieces. */
export function qtyText(quantity: number, line: any) {
  const n = Math.max(0, Number(quantity || 0));
  if (isStone(line?.product || line)) return sqftText(n);
  const per = Math.max(1, Number(line?.product?.piecesPerPack || line?.piecesPerPack || 1));
  if (isTile(line) && per > 1) {
    const boxes = Math.floor(n / per);
    const loose = n % per;
    if (!boxes) return `${loose} PC`;
    return loose ? `${boxes} BOX + ${loose} PC` : `${boxes} BOX`;
  }
  return `${n} ${line?.unit || line?.product?.baseUom || "PC"}`;
}

export function money(value: any) {
  return exactRupees(value);
}

export function shortDate(value: any) {
  if (!value) return "";
  return new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

export function uuid() {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

export function indiaDate(value: Date | string = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
  const pick = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

export function inwardDateIso(value: string) {
  return value ? `${value}T12:00:00+05:30` : undefined;
}

export function lineRatePending(line: any) {
  if (!["complete", "captured"].includes(String(line?.costStatus || ""))) return true;
  // People who may not see buying cost get no amount at all: the rate is there, only hidden.
  return line?.unitCost !== undefined && line?.unitCost !== null && Number(line.unitCost) <= 0;
}
