'use client';

import { useId, useState } from 'react';
import { useQuery } from '@/hooks/use-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { StatusPill } from '@/components/ui/status-pill';
import { LotShade, isTileProduct } from '@/components/inventory/lot-shade';
import { StoneEntryField } from '@/components/inventory/stone-entry';
import { REASON_CHOICES, ReasonPicker } from '@/components/reasons/reason-picker';
import { areaText } from '@marble-park/pricing-contract/box-quantity';
import { isStone, newStoneEntry, sqftText, stockQty, type StoneEntry } from '@/lib/stone';

/** The "Cutting wastage" row of the Reasons master: its id stays when the owner rewords it. */
export const WASTAGE_ID = 'reason-ct01';
export const STOCK_COUNT_REASONS = 'stock_count';

/** Last count and everything since, for one stone batch, as the server adds it up. In sq ft. */
export type StoneSum = { lotId: string; last: number; lastAt: string | null; received: number; cameBack: number; sent: number; supplier: number; moved: number; shouldBe: number; used: number; lost: number };
/** wastage / (used + wastage), in percent with one decimal, as on the server. */
export const wastageOf = (used: number, short: number) => (short > 0 ? Math.round((short / (Math.max(0, used) + short)) * 1000) / 10 : 0);
export const day = (value?: string | null) => (value ? new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const signed = (value: number, product: any) => `${value > 0 ? '+' : ''}${stockQty(value, product)}`;

export type CountedLine = { counted: number; variance: number; problem: string };

/** One batch to count: how much is there, its shade when it is a tile, and why the count differs. */
export function CountRow({ row, line, value, entry, onValue, onEntry, sum, limit, ownReason, sharedReason, onReason, wastageLabel, canWriteShade, onShadeSaved }: {
  row: any;
  /** What was counted here, or nothing yet. */
  line: CountedLine | undefined;
  value: string | undefined; entry: StoneEntry | undefined;
  onValue: (value: string) => void; onEntry: (entry: StoneEntry | undefined) => void;
  sum: StoneSum | undefined; limit: number;
  /** Undefined until someone chooses a reason for this batch alone. */
  ownReason: string | undefined; sharedReason: string; onReason: (reason: string) => void;
  wastageLabel: string; canWriteShade: boolean; onShadeSaved: () => unknown;
}) {
  const stone = isStone(row.product);
  const variance = line?.variance || 0;
  const others = [Number(row.hold) ? `${stockQty(row.hold, row.product)} on hold` : '', Number(row.damaged) ? `${stockQty(row.damaged, row.product)} damaged` : ''].filter(Boolean);
  return (
    <li className="stack-3 px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
        <div className="min-w-0 flex-[1_1_16rem]">
          <p className="break-words text-[15px] font-semibold text-[var(--ink)]">{row.product?.name}</p>
          <p className="text-[13px] leading-5 text-[var(--ink-4)]">{row.product?.internalCode || row.product?.sku}, batch {row.lot?.lotNumber}</p>
          <p className="text-[13px] leading-5 text-[var(--ink-3)]">System says {stockQty(row.onHand, row.product)}{others.length ? `, of which ${others.join(' and ')}` : ''}</p>
          {isTileProduct(row.product) ? <LotShade lot={row.lot} canEdit={canWriteShade} onSaved={onShadeSaved} /> : null}
        </div>
        {line && !line.problem ? <StatusPill tone={variance ? 'warning' : 'success'}>{variance ? `${signed(variance, row.product)} ${variance > 0 ? 'more' : 'less'}`.replace(/^[+-]/, '') : 'Matches'}</StatusPill> : null}
        {stone ? (
          entry ? <Button type="button" variant="ghost" className="h-11" onClick={() => onEntry(undefined)}>Clear</Button>
            : <Button type="button" variant="outline" id={`count-${row.lotId}`} className="h-11" onClick={() => onEntry(newStoneEntry())}>Count this batch</Button>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[13px] font-medium text-[var(--ink-3)]">Counted<Input id={`count-${row.lotId}`} className="mt-1 h-11 w-28" aria-label={`Counted quantity of batch ${row.lot?.lotNumber}`} type="number" min={0} step={1} inputMode="numeric" value={value || ''} onChange={(event) => onValue(event.target.value)} /></label>
            <Button type="button" variant="ghost" className="h-11" onClick={() => onValue(String(row.onHand || 0))}>Same as system</Button>
            <Button type="button" variant="ghost" className="h-11" onClick={() => onValue('0')}>None here</Button>
          </div>
        )}
      </div>
      {stone && entry ? (
        <div className="grid gap-x-8 gap-y-4 border-t border-[var(--line)] pt-4 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
          <StoneSumList sum={sum} />
          <div className="stack-3">
            <StoneEntryField value={entry} onChange={onEntry} name="what is there" />
            <div className="flex flex-wrap gap-1">
              <Button type="button" variant="ghost" className="h-11" onClick={() => onEntry(newStoneEntry(Number(row.onHand || 0)))}>Same as system</Button>
              <Button type="button" variant="ghost" className="h-11" onClick={() => onEntry(newStoneEntry(0))}>None here</Button>
            </div>
            {line && !line.problem ? <StoneResult line={line} used={sum?.used || 0} lost={sum?.lost || 0} limit={limit} /> : null}
          </div>
        </div>
      ) : null}
      {line?.problem ? <p className="text-[13px] font-medium text-[var(--warning-fg)]">{line.problem}</p> : null}
      {line && !line.problem && variance ? <LineReason key={variance > 0 ? 'more' : 'less'} surplus={variance > 0} stone={stone} own={ownReason} shared={sharedReason} wastageLabel={wastageLabel} onChange={onReason} /> : null}
    </li>
  );
}

/** Last count + received + came back - sent - sent to supplier = should be here. */
export function StoneSumList({ sum }: { sum: StoneSum | undefined }) {
  if (!sum) return <p role="status" className="text-sm text-[var(--ink-4)]">Adding up what came and went…</p>;
  const rows: Array<[string, string]> = [
    [sum.lastAt ? `Last count, ${day(sum.lastAt)}` : 'Not counted before', areaText(sum.last)],
    ['Received', `+ ${areaText(sum.received)}`],
    ['Came back', `+ ${areaText(sum.cameBack)}`],
    ['Sent to customers', `- ${areaText(sum.sent)}`],
    ['Sent to supplier', `- ${areaText(sum.supplier)}`],
    ...(sum.moved ? [['Moved or corrected', `${sum.moved > 0 ? '+' : '-'} ${areaText(Math.abs(sum.moved))}`] as [string, string]] : []),
  ];
  return (
    <dl className="text-sm">
      {rows.map(([label, amount]) => <div key={label} className="flex justify-between gap-4 py-1"><dt className="text-[var(--ink-3)]">{label}</dt><dd className="tabular-nums text-[var(--ink)]">{amount}</dd></div>)}
      <div className="mt-1 flex justify-between gap-4 border-t border-[var(--line)] pt-2 font-semibold text-[var(--ink)]"><dt>Should be here</dt><dd className="tabular-nums">{sqftText(sum.shouldBe)}</dd></div>
    </dl>
  );
}

function StoneResult({ line, used, lost, limit }: { line: CountedLine; used: number; lost: number; limit: number }) {
  const short = Math.max(0, -line.variance);
  const percent = short ? wastageOf(used, short + lost) : 0;
  return (
    <div className="stack-1.5 border-t border-[var(--line)] pt-3 text-sm" aria-live="polite">
      <p className="text-[var(--ink)]">Counted {sqftText(line.counted)}. {line.variance ? <>Difference <b className="tabular-nums">{sqftText(Math.abs(line.variance))} {line.variance > 0 ? 'more' : 'less'}</b>.</> : 'It matches.'}{short ? ` ${lost ? `With the ${sqftText(lost)} already lost since then, that` : 'That'} is ${percent}% of the stone used since the last count.` : ''}</p>
      {short && percent > limit ? <p className="font-medium text-[var(--warning-fg)]">Above the {limit}% limit. You can send it, but only the owner or an admin can approve it.</p> : null}
    </div>
  );
}

/** The batch's own reason, or the one given for all. Reads as words once chosen, with a way to change it. */
function LineReason({ own, shared, surplus, stone, wastageLabel, onChange }: { own: string | undefined; shared: string; surplus: boolean; stone: boolean; wastageLabel: string; onChange: (reason: string) => void }) {
  const [editing, setEditing] = useState(!own);
  const usesShared = own === undefined && Boolean(shared);
  if (usesShared || (own && !editing)) {
    return (
      <p className="flex flex-wrap items-center gap-x-3 text-[13px] text-[var(--ink-3)]">
        <span>Reason: {own || shared}{usesShared ? ' (same for all)' : ''}</span>
        <button type="button" onClick={() => { setEditing(true); onChange(''); }} className="inline-flex min-h-11 items-center font-medium text-[var(--brand-700)] underline underline-offset-2">Choose another</button>
      </p>
    );
  }
  // More than expected can never be cutting wastage, so that reason is not in the list.
  if (surplus) return <SurplusReason onChange={onChange} />;
  return <ReasonPicker use={STOCK_COUNT_REASONS} label="Why is it less?" suggested={stone ? wastageLabel : undefined} onChange={onChange} />;
}

/** The same list of reasons without "Cutting wastage". */
function SurplusReason({ onChange }: { onChange: (reason: string) => void }) {
  const id = useId();
  const { data } = useQuery(REASON_CHOICES, { variables: { use: STOCK_COUNT_REASONS }, errorPolicy: 'all' });
  const [picked, setPicked] = useState('');
  const [note, setNote] = useState('');
  const choices: any[] = (data?.reasonChoices || []).filter((choice: any) => choice.id !== WASTAGE_ID);
  const send = (next: string, text: string) => {
    setPicked(next); setNote(text);
    const clean = text.replace(/\s+/g, ' ').trim();
    const choice = choices.find((item) => item.id === next);
    if (next === 'other') onChange(clean.length >= 3 ? `Other: ${clean}` : '');
    else if (!choice || (choice.needsNote && clean.length < 3)) onChange('');
    else onChange(clean ? `${choice.label}: ${clean}` : choice.label);
  };
  return (
    <div className="flex flex-wrap gap-3">
      <div className="min-w-0 flex-[1_1_14rem] stack-1.5">
        <label htmlFor={id} className="mp-field-label">Why is there more?</label>
        <select id={id} value={picked} onChange={(event) => send(event.target.value, note)} className="h-11 w-full rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]">
          <option value="">Choose a reason</option>
          {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
          <option value="other">Other</option>
        </select>
      </div>
      {picked ? (
        <div className="min-w-0 flex-[1_1_14rem] stack-1.5">
          <label htmlFor={`${id}-note`} className="mp-field-label">{picked === 'other' ? 'Write the reason' : 'Note'}</label>
          <Input id={`${id}-note`} className="h-11" value={note} maxLength={300} onChange={(event) => send(picked, event.target.value)} />
        </div>
      ) : null}
    </div>
  );
}

