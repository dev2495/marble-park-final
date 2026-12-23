import { Suspense } from "react";
import DispatchDesk from "./desk-view";

export default function DispatchPage() {
  return (
    <Suspense fallback={null}>
      <DispatchDesk />
    </Suspense>
  );
}
