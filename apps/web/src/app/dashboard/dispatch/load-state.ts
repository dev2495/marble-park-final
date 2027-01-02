import { AREA_PARTS, areaText, formatBoxQuantity } from "@marble-park/pricing-contract/box-quantity";

/**
 * What staff have ticked for the next load, and the small sums the screen shows while they tick.
 * Quantities are base units (pieces for a boxed tile, hundredths of a sq ft for stone), the same as the server counts.
 */

export type Amount = { quantity: number; text: string };
export type Batch = {
  lotId: string; lotNumber: string; locationId: string; place: string; shade: string | null; shadeNotMarked: boolean; shadeText: string; receivedAt: string | null; quantity: number; text: string;
};
export type DeskLine = {
  id: string; name: string; sku: string; finish: string | null; brand: string | null; category: string; room: string | null; specialOrder: boolean; productId: string | null;
  unit: string; step: number; piecesPerBox: number; soldBy: "BOX" | "PIECE" | null; isTile: boolean; isStone: boolean; cuts?: string[]; remark?: string;
  ordered: Amount; sent: Amount; onSlips: Amount; ready: Amount; toCome: Amount; batches: Batch[]; sentShades: string[];
};
export type DeskOrder = {
  salesOrderId: string; orderNumber: string; customer: any; area: string; salesperson: { id: string; name: string } | null; deliverComplete: boolean; due: number; nothingToPay: boolean; creditOnly?: boolean;
  daysHere: number; arrivedAt: string; promisedDate: string | null; lines: DeskLine[]; hiddenLines: number; waitingLines: number; left: Array<{ id: string; name: string; quantity: number }>;
};
/** `shade`: staff chose to send this shade only (the batch's shadeText). */
export type PickedLine = { line: DeskLine; quantity: number; shade: string | null };
export type PickedOrder = { order: DeskOrder; lines: Record<string, PickedLine>; mixedShadeReason: string; partSendReason: string };
export type Picked = Record<string, PickedOrder>;

/** "38 Box", "38 Box + 2 pc", "5 pc", "21.50 sq ft" for a base quantity of a line. */
export function quantityText(line: Pick<DeskLine, "unit" | "step" | "piecesPerBox" | "soldBy" | "isStone">, quantity: number): string {
  if (line.isStone) return `${areaText(quantity / AREA_PARTS)} sq ft`;
  if (line.soldBy === "PIECE") return formatBoxQuantity(quantity, { unit: "PC", piecesPerUnit: 1, piecesPerBox: line.piecesPerBox, soldBy: "PIECE" }).label;
  if (line.step <= 1) return `${quantity.toLocaleString("en-IN")} ${line.unit}`;
  const whole = Math.floor(quantity / line.step);
  const loose = quantity - whole * line.step;
  if (!whole && loose) return `${loose} pc`;
  return `${whole.toLocaleString("en-IN")} ${line.unit}${loose ? ` + ${loose} pc` : ""}`;
}

/** What was typed, as a base quantity: sq ft with up to two decimals for stone, else a whole number. NaN when it is neither. */
export function typedQuantity(isStone: boolean, text: string): number {
  const clean = text.replace(/[,\s]/g, "");
  if (!clean) return 0;
  if (!(isStone ? /^(\d+\.?\d{0,2}|\.\d{1,2})$/ : /^\d+$/).test(clean)) return NaN;
  return Math.round(Number(clean) * (isStone ? AREA_PARTS : 1));
}

/** The nearest quantity that may be sent: whole boxes, the exact sq ft for stone, or everything that is here. */
export function fitQuantity(line: DeskLine, wanted: number): number {
  const max = line.ready.quantity;
  const value = Math.max(0, Math.round(Number.isFinite(wanted) ? wanted : 0));
  if (value >= max) return max;
  return line.step > 1 && !line.isStone ? Math.floor(value / line.step) * line.step : value;
}

/** One box, one piece or one sq ft more or less. */
export function stepQuantity(line: DeskLine, current: number, direction: 1 | -1): number {
  if (direction > 0) return fitQuantity(line, (Math.floor(current / line.step) + 1) * line.step);
  return Math.max(0, (Math.ceil(current / line.step) - 1) * line.step);
}

/**
 * Which batches a quantity comes from: one shade that covers it (the shade already sent first), else the
 * oldest first. The server makes the same choice (chooseBatches in dispatch-load.service.ts); the
 * screen always sends what it shows.
 */
export function batchesFor(line: DeskLine, quantity: number, onlyShade: string | null): Array<Batch & { going: number }> {
  const oldest = [...line.batches].sort((a, b) => new Date(a.receivedAt || 0).getTime() - new Date(b.receivedAt || 0).getTime());
  const total = (rows: Batch[]) => rows.reduce((sum, row) => sum + row.quantity, 0);
  let from = onlyShade ? oldest.filter((row) => row.shadeText === onlyShade) : oldest;
  if (!onlyShade || total(from) < quantity) {
    const shades = Array.from(new Set(oldest.map((row) => row.shade || "")));
    shades.sort((a, b) => Number(line.sentShades.includes(b)) - Number(line.sentShades.includes(a)));
    const covers = shades.find((shade) => total(oldest.filter((row) => (row.shade || "") === shade)) >= quantity);
    from = covers === undefined ? oldest : oldest.filter((row) => (row.shade || "") === covers);
  }
  const out: Array<Batch & { going: number }> = [];
  let left = quantity;
  for (const row of from) {
    if (left <= 0) break;
    const going = Math.min(left, row.quantity);
    out.push({ ...row, going });
    left -= going;
  }
  return out;
}

/** Quantity here per shade, most first: [{ text: "Shade 12", quantity: 120 }]. */
export function shadesOf(line: DeskLine): Array<{ text: string; shade: string | null; quantity: number }> {
  const map = new Map<string, { text: string; shade: string | null; quantity: number }>();
  for (const batch of line.batches) {
    const row = map.get(batch.shadeText) || { text: batch.shadeText, shade: batch.shade, quantity: 0 };
    row.quantity += batch.quantity;
    map.set(batch.shadeText, row);
  }
  return Array.from(map.values()).sort((a, b) => b.quantity - a.quantity);
}

export type ShadeCheck = { mixed: boolean; unsure: boolean; going: string[]; sent: string[] };

/** The server's shade rule (compareShades) for one item of an order: every line of that item together. */
export function shadeCheck(entry: PickedOrder, productId: string | null): ShadeCheck {
  const rows = productId ? Object.values(entry.lines).filter((row) => row.line.productId === productId && row.quantity > 0) : [];
  const batches = rows.flatMap((row) => batchesFor(row.line, row.quantity, row.shade));
  const going = Array.from(new Set(batches.map((row) => row.shade).filter(Boolean))) as string[];
  const sent = Array.from(new Set(rows.flatMap((row) => row.line.sentShades)));
  const all = new Set([...going, ...sent]);
  return { going, sent, mixed: all.size > 1 && going.some((shade) => !sent.includes(shade)), unsure: all.size === 1 && batches.some((row) => !row.shade) };
}

export function mixedItems(entry: PickedOrder): string[] {
  const ids = Array.from(new Set(Object.values(entry.lines).map((row) => row.line.productId).filter(Boolean))) as string[];
  return ids.filter((id) => shadeCheck(entry, id).mixed);
}

/** "Deliver complete only" and something would stay behind. */
export function leavesPartBehind(entry: PickedOrder): boolean {
  return entry.order.deliverComplete && entry.order.left.some((row) => row.quantity > (entry.lines[row.id]?.quantity || 0));
}

/** A reason stays only while the thing it explains is still true. */
function withoutOldReasons(entry: PickedOrder): PickedOrder {
  return {
    ...entry,
    mixedShadeReason: entry.mixedShadeReason && mixedItems(entry).length ? entry.mixedShadeReason : "",
    partSendReason: entry.partSendReason && leavesPartBehind(entry) ? entry.partSendReason : "",
  };
}

export function setQuantity(picked: Picked, order: DeskOrder, line: DeskLine, quantity: number, shade?: string | null): Picked {
  const entry = picked[order.salesOrderId] || { order, lines: {}, mixedShadeReason: "", partSendReason: "" };
  const lines = { ...entry.lines };
  const before = lines[line.id];
  if (quantity <= 0) delete lines[line.id];
  else {
    const keep = shade === undefined ? before?.shade || null : shade;
    const room = keep ? line.batches.filter((row) => row.shadeText === keep).reduce((sum, row) => sum + row.quantity, 0) : 0;
    lines[line.id] = { line, quantity, shade: keep && room >= quantity ? keep : null };
  }
  const next = { ...picked };
  if (Object.keys(lines).length) next[order.salesOrderId] = withoutOldReasons({ ...entry, order, lines });
  else delete next[order.salesOrderId];
  return next;
}

/**
 * Lays fresh figures over what is ticked. Quantities never go up by themselves; they come down when
 * the goods are no longer there, and each such change is said in words.
 */
export function reconcile(picked: Picked, fresh: DeskOrder[], checked: string[]): { picked: Picked; changes: string[] } {
  const byId = new Map(fresh.map((row) => [row.salesOrderId, row]));
  const changes: string[] = [];
  const next: Picked = {};
  for (const [id, entry] of Object.entries(picked)) {
    if (!checked.includes(id)) { next[id] = entry; continue; }
    const order = byId.get(id);
    const lines: Record<string, PickedLine> = {};
    for (const [lineId, row] of Object.entries(entry.lines)) {
      const line = order?.lines.find((item) => item.id === lineId);
      if (!line) { changes.push(`${row.line.name} for ${entry.order.customer?.name || entry.order.orderNumber} is no longer here to send, so it was taken off.`); continue; }
      const quantity = fitQuantity(line, row.quantity);
      if (quantity < row.quantity) changes.push(`${line.name} for ${entry.order.customer?.name || entry.order.orderNumber}: ${quantityText(line, quantity)} is left, so the load was changed from ${quantityText(line, row.quantity)}.`);
      if (quantity > 0) lines[lineId] = { ...row, line, quantity };
    }
    if (order && Object.keys(lines).length) next[id] = withoutOldReasons({ ...entry, order, lines });
  }
  return { picked: next, changes };
}

export function pickedOrders(picked: Picked): PickedOrder[] {
  return Object.values(picked).filter((entry) => Object.keys(entry.lines).length);
}

/** One stop for each customer, in the order they are on the load: { customerId: 1, ... }. The server numbers them the same way. */
export function stopNumbers(picked: Picked): Record<string, number> {
  const out: Record<string, number> = {};
  for (const entry of pickedOrders(picked)) { const id = String(entry.order.customer?.id || entry.order.salesOrderId); if (!out[id]) out[id] = Object.keys(out).length + 1; }
  return out;
}

/** Puts a customer one stop earlier or later, with every order of theirs. */
export function moveStop(picked: Picked, customerId: string, by: 1 | -1): Picked {
  const idOf = (entry: PickedOrder) => String(entry.order.customer?.id || entry.order.salesOrderId);
  const order = Object.keys(stopNumbers(picked));
  const at = order.indexOf(customerId); const to = at + by;
  if (at < 0 || to < 0 || to >= order.length) return picked;
  [order[at], order[to]] = [order[to], order[at]];
  return Object.fromEntries(order.flatMap((id) => Object.entries(picked).filter(([, entry]) => idOf(entry) === id)));
}

export type FreightTerms = "we_pay" | "charged" | "customer_pays";
export const TERMS: Array<[FreightTerms, string]> = [["we_pay", "We pay"], ["charged", "We pay, already charged on the order"], ["customer_pays", "Customer pays the transporter"]];
export type LoadMode = "own_vehicle" | "transporter" | "self_pickup";
export type Transport = {
  mode: LoadMode; vehicleNumber: string; driverName: string; driverPhone: string; transporterName: string; collectedBy: string; freight: string; loading: string; notes: string;
  terms: FreightTerms; other: string; otherReason: string; freightReason: string; vehicleType: string; saveVehicle: boolean; lr: string; eway: string; ewayTill: string;
  /** The freight the screen filled in from the saved rate, so a newer rate may replace it but never what someone typed. */
  freightAuto: string;
};
export const EMPTY_TRANSPORT: Transport = { mode: "own_vehicle", vehicleNumber: "", driverName: "", driverPhone: "", transporterName: "", collectedBy: "", freight: "", loading: "", notes: "",
  terms: "we_pay", other: "", otherReason: "", freightReason: "", vehicleType: "Tempo", saveVehicle: false, lr: "", eway: "", ewayTill: "", freightAuto: "",
};

export const rupeeAmount = (text: string) => Number(text.replace(/[,\s₹]/g, "") || 0);

/** What a saved rate comes to for this load, when there is one. */
export type SavedRate = { suggested: number | null; text: string; /** What a rate per kg comes to for the part that has a weight. A hint, never filled in. */ known?: string | null } | null | undefined;
export const freightDiffers = (value: Transport, rate: SavedRate) => value.terms !== "customer_pays" && rate?.suggested != null && value.freight.trim() !== "" && Math.round(rupeeAmount(value.freight) * 100) !== Math.round(rate.suggested * 100);

export function transportErrors(value: Transport, rate?: SavedRate): Partial<Record<keyof Transport, string>> {
  const errors: Partial<Record<keyof Transport, string>> = {};
  if (value.mode !== "self_pickup") {
    const vehicle = value.vehicleNumber.trim().toUpperCase();
    if (!vehicle) errors.vehicleNumber = "Enter the vehicle number.";
    else if (!/^[A-Z0-9][A-Z0-9 -]{3,19}$/.test(vehicle)) errors.vehicleNumber = "Use letters, numbers, spaces and dashes only, for example GJ 05 XX 0101.";
    if (value.mode === "transporter" && value.transporterName.trim().length < 2) errors.transporterName = "Enter the transporter's name.";
    if (value.driverName.trim().length === 1) errors.driverName = "Enter the full name, or leave it empty.";
    if (value.terms !== "customer_pays") {
      if (rupeeAmount(value.other) > 0 && !value.otherReason) errors.otherReason = "Choose what the other cost is for.";
      if (freightDiffers(value, rate) && !value.freightReason) errors.freightReason = "Choose why the freight is not the saved rate.";
    }
    if (value.eway.trim() && !/^\d{10,12}$/.test(value.eway.replace(/[\s-]/g, ""))) errors.eway = "An e-way bill number has 12 digits.";
    for (const key of ["freight", "loading", "other"] as const) {
      const amount = rupeeAmount(value[key]);
      if (!Number.isFinite(amount) || amount < 0 || amount > 10_000_000) errors[key] = "Enter an amount in rupees.";
    }
  }
  const digits = value.driverPhone.replace(/\D/g, "");
  if (value.driverPhone.trim() && (digits.length < 10 || digits.length > 13 || /^0+$/.test(digits))) errors.driverPhone = "Enter a 10 digit number, or leave it empty.";
  return errors;
}

/** The transport as the server takes it. An amount nobody typed is left out: "not entered" is not the same as zero. */
export function transportInput(value: Transport, seesCost = true) {
  const pickup = value.mode === "self_pickup";
  const text = (part: string) => part.trim() || undefined;
  return {
    transportMode: value.mode, driverPhone: text(value.driverPhone), notes: text(value.notes),
    ...(pickup
      ? { collectedBy: text(value.collectedBy) }
      : { vehicleNumber: value.vehicleNumber.trim().toUpperCase(), driverName: text(value.driverName), transporterName: value.mode === "transporter" ? text(value.transporterName) : undefined, vehicleType: text(value.vehicleType), ...(seesCost ? costInput(value) : {}) }),
  };
}

function costInput(value: Transport) {
  if (value.terms === "customer_pays") return { freightTerms: value.terms, saveVehicle: value.saveVehicle || undefined };
  const amount = (text: string) => (text.trim() ? rupeeAmount(text) : undefined);
  return {
    freightTerms: value.terms, freightCost: amount(value.freight), freightReason: value.freightReason || undefined, loadingCost: amount(value.loading),
    otherCost: amount(value.other), otherCostReason: rupeeAmount(value.other) > 0 ? value.otherReason || undefined : undefined, saveVehicle: value.saveVehicle || undefined,
  };
}

/** LR and e-way details typed once for the whole load. */
export function papersInput(value: Transport) {
  const text = (part: string) => part.trim() || undefined;
  return value.mode === "self_pickup" ? {} : { lrNumber: text(value.lr), ewayBillNumber: text(value.eway), ewayValidTill: text(value.ewayTill) };
}

export function loadOrdersInput(picked: Picked) {
  return pickedOrders(picked).map((entry) => ({
    salesOrderId: entry.order.salesOrderId,
    mixedShadeReason: entry.mixedShadeReason || undefined,
    partSendReason: entry.partSendReason || undefined,
    lines: Object.values(entry.lines).map((row) => ({
      salesOrderLineId: row.line.id, quantity: row.quantity,
      ...(row.line.specialOrder ? {} : { batches: batchesFor(row.line, row.quantity, row.shade).map((batch) => ({ lotId: batch.lotId, locationId: batch.locationId, quantity: batch.going })) }),
    })),
  }));
}
