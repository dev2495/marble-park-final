import { Suspense } from "react";
import TransportView from "./transport-view";

export default function TransportPage() {
  return (
    <Suspense fallback={null}>
      <TransportView />
    </Suspense>
  );
}
