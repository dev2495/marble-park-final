"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import DispatchBoard from "./board-view";
import DispatchRegister from "./register-view";

/**
 * Dispatch has two views. The dispatch team's board (default): what arrived and whose order it is,
 * make a slip, close deliveries with the signed challans. The full register (?view=register) keeps
 * every reservation, inward and pick figure for owners and planners; links from an order
 * (?order=...&action=...) open the register for that order.
 */
function DispatchView() {
  const params = useSearchParams();
  const register = params.get("view") === "register" || Boolean(params.get("order")) || Boolean(params.get("action"));
  return register ? <DispatchRegister /> : <DispatchBoard initialSearch={params.get("search") || ""} />;
}

export default function DispatchPage() {
  return (
    <Suspense fallback={null}>
      <DispatchView />
    </Suspense>
  );
}
