import { use } from "react";
import TripView from "./trip-view";

export default function TripPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <TripView id={decodeURIComponent(id)} />;
}
