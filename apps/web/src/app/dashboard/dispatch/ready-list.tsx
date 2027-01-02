"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Minus, Plus } from "lucide-react";
import { CustomerLink } from "@/components/customers/customer-link";
import { Button } from "@/components/ui/button";
import { ReasonPicker } from "@/components/reasons/reason-picker";
import { cn } from "@/lib/utils";
import {
  batchesFor, fitQuantity, leavesPartBehind, quantityText, setQuantity, shadeCheck, shadesOf, stepQuantity,
  type DeskLine, type DeskOrder, type Picked, type PickedOrder,
} from "./load-state";
import { OrderLink, Tag, Tick, plural, rupees } from "./desk-parts";

const FIRST_ITEMS = 8;
const STRIPES = "repeating-linear-gradient(135deg, var(--line-strong) 0 4px, transparent 4px 8px)";
const BAR = { sent: "bg-[var(--ink-5)]", slip: "bg-[var(--ink-3)]", going: "bg-[var(--brand-600)]", here: "bg-[var(--brand-200)]" };

export function BarKey() {
  const items: Array<[string, string, string?]> = [["Sent", BAR.sent], ["Going now", BAR.going], ["Here in the godown", BAR.here], ["Still to come", "", STRIPES]];
  return (
    <div className="hidden flex-wrap items-center gap-x-5 gap-y-1 text-[13px] text-[var(--ink-3)] sm:flex" aria-hidden="true">
      {items.map(([label, tone, image]) => (
        <span key={label} className="inline-flex items-center gap-2"><span className={cn("h-2.5 w-5 rounded-[3px]", tone)} style={image ? { backgroundImage: image } : undefined} />{label}</span>
      ))}
    </div>
  );
}

type Rules = { canAct: boolean; ownerOnlyMix: boolean; isOwner: boolean };

export function ReadyOrder({ order, picked, onChange, onSwap, rules }: {
  order: DeskOrder;
  picked: Picked;
  onChange: (change: (current: Picked) => Picked) => void;
  onSwap: (order: DeskOrder, line: DeskLine) => void;
  rules: Rules;
}) {
  const entry = picked[order.salesOrderId];
  const [open, setOpen] = useState(false);
  const isOn = (line: DeskLine) => (entry?.lines[line.id]?.quantity || 0) > 0;
  const onCount = order.lines.filter(isOn).length;
  const everything = order.lines.every((line) => (entry?.lines[line.id]?.quantity || 0) === line.ready.quantity);
  // A long order opens on its first items and on anything already ticked.
  const shown = open || order.lines.length <= FIRST_ITEMS + 2 ? order.lines : order.lines.filter((line, index) => index < FIRST_ITEMS || isOn(line));
  const name = order.customer?.name || "Customer";
  const tickAll = (on: boolean) => onChange((current) => order.lines.reduce((next, line) => setQuantity(next, order, line, on ? line.ready.quantity : 0, null), current));
  const partBehind = entry ? leavesPartBehind(entry) : false;
  return (
    <article aria-label={`${name}, ${order.orderNumber}`} className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)]">
      <div className={cn("flex items-start gap-3 py-3 pr-4", rules.canAct ? "pl-1.5" : "pl-4")}>
        {rules.canAct ? <Tick label={`Send everything here for ${name}, ${order.orderNumber}`} checked={everything} partly={onCount > 0} onChange={tickAll} /> : null}
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="text-base font-semibold leading-6 text-[var(--ink)] [overflow-wrap:anywhere]"><CustomerLink id={order.customer?.id} name={name} /></h2>
            {order.deliverComplete ? <Tag tone="info">Deliver complete only</Tag> : null}
          </div>
          <p className="mt-0.5 text-[13px] leading-5 text-[var(--ink-3)]">
            <OrderLink id={order.salesOrderId} number={order.orderNumber} />
            {order.area ? `, ${order.area}` : ""}{order.salesperson ? `. Sold by ${order.salesperson.name}` : ""}. {order.daysHere > 0 ? `${plural(order.daysHere, "day")} in the godown` : "Came today"}
            {order.waitingLines ? `. ${plural(order.waitingLines, "item")} still to come` : ""}
          </p>
        </div>
        <p className="shrink-0 pt-0.5 text-right text-[13px] leading-5 text-[var(--ink-3)]">
          {order.due == null ? null : order.creditOnly ? <>Payment<b className="block text-[15px] text-[var(--ink)]">On credit</b></> : order.due > 0 ? <>Still to pay<b className="block text-[15px] tabular-nums text-[var(--warning-fg)]">{rupees(order.due)}</b></> : <>Money<b className="block text-[15px] text-[var(--success-fg)]">Fully paid</b></>}
        </p>
      </div>
      <ul>
        {shown.map((line) => (
          <ReadyItem key={line.id} order={order} line={line} entry={entry} rules={rules} onChange={onChange} onSwap={onSwap} />
        ))}
      </ul>
      {shown.length < order.lines.length ? (
        <div className="border-t border-[var(--line)] px-3 py-1.5"><Button type="button" variant="link" className="h-11 px-2" onClick={() => setOpen(true)}>Show {plural(order.lines.length - shown.length, "more item")}</Button></div>
      ) : null}
      {order.hiddenLines > 0 ? <p className="border-t border-[var(--line)] px-4 py-2.5 text-[13px] text-[var(--ink-3)]">{plural(order.hiddenLines, "more item")} here for this order, hidden by your filters.</p> : null}
      {partBehind && entry ? <PartSend entry={entry} rules={rules} onChange={onChange} /> : null}
    </article>
  );
}

/** Deliver complete only, and something stays behind: an owner says why, or everything is ticked. */
function PartSend({ entry, rules, onChange }: { entry: PickedOrder; rules: Rules; onChange: (change: (current: Picked) => Picked) => void }) {
  const missing = entry.order.left.filter((row) => row.quantity > (entry.lines[row.id]?.quantity || 0)).map((row) => row.name);
  const said = missing.length > 3 ? `${missing.slice(0, 3).join(", ")} and ${missing.length - 3} more` : missing.join(", ");
  return (
    <div className="m-3 stack-3 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3.5">
      <p className="flex items-start gap-2 text-sm font-semibold text-[var(--warning-fg)]"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><span>This customer wants everything together. Not on this load in full: {said}.</span></p>
      {rules.isOwner
        ? <ReasonPicker use="part_send" label="Why part of it may go now" onChange={(reason) => onChange((current) => (current[entry.order.salesOrderId] ? { ...current, [entry.order.salesOrderId]: { ...current[entry.order.salesOrderId], partSendReason: reason } } : current))} />
        : <p className="text-sm text-[var(--ink-2)]">Wait until everything is here, or ask the owner to send this part.</p>}
    </div>
  );
}

function ReadyItem({ order, line, entry, rules, onChange, onSwap }: {
  order: DeskOrder; line: DeskLine; entry?: PickedOrder; rules: Rules;
  onChange: (change: (current: Picked) => Picked) => void;
  onSwap: (order: DeskOrder, line: DeskLine) => void;
}) {
  const row = entry?.lines[line.id];
  const quantity = row?.quantity || 0;
  const put = (next: number, shade?: string | null) => onChange((current) => setQuantity(current, order, line, next, shade));
  const whole = Math.max(1, line.ordered.quantity);
  const share = (part: number) => `${(Math.max(0, part) / whole) * 100}%`;
  const shades = line.isTile || line.batches.some((batch) => batch.shade) ? shadesOf(line) : [];
  const places = Array.from(new Set(line.batches.map((batch) => batch.place).filter(Boolean)));
  const about = [line.finish, line.brand, line.room, line.specialOrder ? "Bought for this order" : null].filter(Boolean).join(", ") || line.sku;
  const story = [line.sent.quantity ? `${line.sent.text} sent` : "", line.onSlips.quantity ? `${line.onSlips.text} on a slip` : ""].filter(Boolean);
  const check = entry && quantity > 0 ? shadeCheck(entry, line.productId) : null;
  return (
    <li className={cn("grid items-start gap-x-3 gap-y-2 border-t border-[var(--line)] py-2.5 pr-4 md:items-center", quantity > 0 && "bg-[color-mix(in_srgb,var(--brand-50)_45%,var(--surface))]", rules.canAct ? "grid-cols-[2.75rem_minmax(0,1fr)] pl-1.5 md:grid-cols-[2.75rem_minmax(0,1.25fr)_minmax(9.5rem,1fr)_10.5rem]" : "grid-cols-1 pl-4 md:grid-cols-[minmax(0,1.25fr)_minmax(12rem,1fr)]")}>
      {rules.canAct ? <Tick label={`Send ${line.name}, ${line.ready.text}`} checked={quantity > 0} onChange={(on) => put(on ? line.ready.quantity : 0, null)} /> : null}
      <div className="min-w-0">
        <h3 className="text-sm font-semibold leading-5 text-[var(--ink)] [overflow-wrap:anywhere]">{line.name}</h3>
        <p className="text-[13px] leading-5 text-[var(--ink-3)] [overflow-wrap:anywhere]">{[about, places.join(", ")].filter(Boolean).join(". ")}</p>
        {line.cuts?.length ? <p className="text-[13px] font-medium leading-5 text-[var(--ink-2)] [overflow-wrap:anywhere]">Cut {line.cuts.join("; ")}</p> : null}
        {line.remark ? <p className="whitespace-pre-line text-[13px] font-medium leading-5 text-[var(--ink-2)] [overflow-wrap:anywhere]">Remark: {line.remark}</p> : null}
        {shades.length ? <p className="mt-1 flex flex-wrap gap-1.5">{shades.map((shade) => <Tag key={shade.text}>{shade.text}{shades.length > 1 ? `: ${quantityText(line, shade.quantity)}` : ""}</Tag>)}</p> : null}
      </div>
      <div className={cn("min-w-0", rules.canAct && "col-start-2 md:col-start-auto")}>
        <div className="flex h-2.5 overflow-hidden rounded-full bg-[var(--bg-soft)]" aria-hidden="true">
          <span className={BAR.sent} style={{ width: share(line.sent.quantity) }} />
          <span className={BAR.slip} style={{ width: share(line.onSlips.quantity) }} />
          <span className={cn(BAR.going, "transition-[width] duration-200 motion-reduce:transition-none")} style={{ width: share(quantity) }} />
          <span className={cn(BAR.here, "transition-[width] duration-200 motion-reduce:transition-none")} style={{ width: share(line.ready.quantity - quantity) }} />
          <span style={{ width: share(line.toCome.quantity), backgroundImage: STRIPES }} />
        </div>
        <p className="mt-1.5 text-[13px] leading-[1.35] tabular-nums text-[var(--ink-3)]">
          {story.length ? `${story.join(", ")}, ` : ""}<b className="font-semibold text-[var(--ink)]">{line.ready.text} here</b>{line.toCome.quantity ? `, ${line.toCome.text} to come` : ""}. Ordered {line.ordered.text}
        </p>
      </div>
      {rules.canAct ? <QuantityBox line={line} quantity={quantity} onChange={put} className="col-start-2 max-w-[13rem] md:col-start-auto md:max-w-none" /> : null}
      {check?.mixed && entry ? <ShadeWarning order={order} line={line} entry={entry} rules={rules} onChange={onChange} onSwap={onSwap} />
        : check?.unsure ? <p className="col-span-full pl-3 text-[13px] text-[var(--ink-3)] md:pl-14">Shade {[...check.going, ...check.sent][0]} is written on part of this. The rest has no shade marked, so look at the boxes before loading.</p> : null}
    </li>
  );
}

export function QuantityBox({ line, quantity, onChange, className }: { line: DeskLine; quantity: number; onChange: (quantity: number) => void; className?: string }) {
  // Boxes are typed for a tile sold by the box; the loose rest of a part box is said below.
  const shown = (value: number) => (line.isStone ? (value / line.step).toFixed(2) : String(Math.floor(value / line.step)));
  const inUnits = shown(quantity);
  const loose = line.isStone ? 0 : quantity % line.step;
  const [text, setText] = useState(inUnits);
  useEffect(() => { setText(inUnits); }, [inUnits]);
  const commit = () => {
    const typed = Number(text.replace(/[,\s]/g, "")) * line.step;
    if (!Number.isFinite(typed) || typed < 0 || typed === quantity - loose) { setText(inUnits); return; }
    const next = fitQuantity(line, typed);
    onChange(next);
    setText(shown(next));
  };
  const button = "grid h-11 place-items-center bg-[var(--bg-soft)] text-[var(--ink-2)] hover:bg-[var(--line-soft)] focus-visible:relative focus-visible:z-10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-40";
  return (
    <div className={cn("w-full", className)}>
      <div className="grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] overflow-hidden rounded-lg border border-[var(--input-border)] bg-[var(--surface)] focus-within:border-[var(--brand-500)]">
        <button type="button" aria-label={`Send less of ${line.name}`} className={button} disabled={quantity <= 0} onClick={() => onChange(stepQuantity(line, quantity, -1))}><Minus className="h-4 w-4" aria-hidden="true" /></button>
        <input
          aria-label={`Send now, ${line.name}, in ${line.unit}`}
          inputMode={line.isStone ? "decimal" : "numeric"}
          className="h-11 w-full min-w-0 bg-transparent text-center text-[15px] font-bold tabular-nums text-[var(--ink)] outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--focus)]"
          value={text}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); commit(); }
            if (event.key === "ArrowUp") { event.preventDefault(); onChange(stepQuantity(line, quantity, 1)); }
            if (event.key === "ArrowDown") { event.preventDefault(); onChange(stepQuantity(line, quantity, -1)); }
          }}
        />
        <button type="button" aria-label={`Send more of ${line.name}`} className={button} disabled={quantity >= line.ready.quantity} onClick={() => onChange(stepQuantity(line, quantity, 1))}><Plus className="h-4 w-4" aria-hidden="true" /></button>
      </div>
      <p className="mt-1 text-center text-[13px] text-[var(--ink-4)]">{line.unit}{loose ? ` + ${loose} pc` : ""} to send now</p>
    </div>
  );
}

function ShadeWarning({ order, line, entry, rules, onChange, onSwap }: {
  order: DeskOrder; line: DeskLine; entry: PickedOrder; rules: Rules;
  onChange: (change: (current: Picked) => Picked) => void;
  onSwap: (order: DeskOrder, line: DeskLine) => void;
}) {
  const [both, setBoth] = useState(false);
  const row = entry.lines[line.id];
  const check = shadeCheck(entry, line.productId);
  const going = batchesFor(line, row.quantity, row.shade);
  const perShade = new Map<string, number>();
  for (const batch of going) perShade.set(batch.shadeText, (perShade.get(batch.shadeText) || 0) + batch.going);
  const now = Array.from(perShade).map(([shade, quantity]) => `${quantityText(line, quantity)} of ${shade}`).join(" and ");
  const already = check.sent.filter((shade) => !check.going.includes(shade));
  // One tap to keep to a single shade: the shade already sent when there is one, else each shade here.
  const single = shadesOf(line).filter((shade) => shade.shade && (check.sent.length ? check.sent.includes(shade.shade) : true)).slice(0, 2);
  const sayWhy = (reason: string) => onChange((current) => (current[order.salesOrderId] ? { ...current, [order.salesOrderId]: { ...current[order.salesOrderId], mixedShadeReason: reason } } : current));
  const mayMix = rules.isOwner || !rules.ownerOnlyMix;
  return (
    <div role="group" aria-label={`Shades of ${line.name}`} className="col-span-full ml-2.5 stack-3 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] p-3.5 md:ml-[3.5rem]">
      <p className="flex items-start gap-2 text-sm font-semibold leading-5 text-[var(--warning-fg)]">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{already.length ? `Shade ${already.join(" and ")} already went to this customer. Going now: ${now}.` : `Two shades of one item: ${now}.`} They may not match when laid.</span>
      </p>
      <div className="flex flex-wrap gap-2">
        {single.map((shade) => (
          <Button key={shade.text} type="button" variant="outline" className="h-11" onClick={() => { setBoth(false); onChange((current) => setQuantity(current, order, line, fitQuantity(line, shade.quantity), shade.text)); }}>Send {shade.text} only</Button>
        ))}
        <Button type="button" variant="outline" className="h-11" onClick={() => onSwap(order, line)}>Use another batch</Button>
        {mayMix ? <Button type="button" variant="outline" className="h-11" aria-expanded={both} onClick={() => { setBoth((value) => !value); if (both) sayWhy(""); }}>Send both shades</Button> : null}
      </div>
      {!mayMix ? <p className="text-sm text-[var(--ink-2)]">Only an owner can send both shades together.</p> : null}
      {!both && entry.mixedShadeReason ? <p className="text-sm text-[var(--ink-2)]">Both shades go. Reason: {entry.mixedShadeReason}.</p> : null}
      {both && mayMix ? <ReasonPicker use="mixed_shades" label="Why both shades may go" onChange={sayWhy} /> : null}
    </div>
  );
}
