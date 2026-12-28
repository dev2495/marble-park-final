'use client';

import { useState } from 'react';
import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { ArrowLeft, Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';
import { isTileProduct } from '@/components/inventory/lot-shade';
import { ShadeField, shadeAnswered, shadePayload, type ShadeAnswer } from '@/components/inventory/shade-field';
import { StoneEntryField } from '@/components/inventory/stone-entry';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { QueryErrorBanner } from '@/components/query-state';
import { useBusyAction } from '@/hooks/use-busy-action';
import { entryPayload, entryProblem, entrySqft, isStone, newStoneEntry, stockInput, stockQty, type StoneEntry } from '@/lib/stone';
import { cn } from '@/lib/utils';
import { errorText, newKey, quantityProblem } from './new-return';
import { exactRupees } from '@/lib/payment-reminder';

const ONE = gql`query SupplierReturn($id: ID!) { supplierReturn(id: $id) }`;
const PLACES = gql`query SupplierReturnPlaces { stockLocations(status: "active") }`;
const SEND = gql`mutation SendSupplierReturn($input: SendSupplierReturnInput!) { sendSupplierReturn(input: $input) }`;
const SETTLE = gql`mutation SettleSupplierReturn($input: SettleSupplierReturnInput!) { settleSupplierReturn(input: $input) }`;
const CANCEL = gql`mutation CancelSupplierReturn($id: ID!, $reason: String) { cancelSupplierReturn(id: $id, reason: $reason) }`;

export const RETURN_STATUS: Record<string, { label: string; tone: 'warning' | 'info' | 'success' | 'neutral' }> = { set_aside: { label: 'Set aside', tone: 'warning' }, sent: { label: 'Sent', tone: 'info' }, settled: { label: 'Settled', tone: 'success' }, cancelled: { label: 'Cancelled', tone: 'neutral' } };
const OUTCOME: Record<string, string> = { replaced: 'New goods came for everything.', money_back: 'The supplier gave the money back.', part: 'Settled in more than one way.', refused: 'The supplier did not accept the return.' };
export const rupees = exactRupees;
export const day = (value?: string | null) => (value ? new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const alertBox = 'rounded-lg bg-[var(--danger-bg)] px-4 py-3 text-sm font-medium text-[var(--danger-fg)]';

/** One return: what it is, and the one thing to do next. */
export function ReturnPanel({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => unknown }) {
  const { data, loading, error, refetch } = useQuery(ONE, { variables: { id }, fetchPolicy: 'cache-and-network' });
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [cancelError, setCancelError] = useState('');
  const [cancel] = useMutation(CANCEL);
  const busy = useBusyAction();
  const row = data?.supplierReturn?.id === id ? data.supplierReturn : null;
  const changed = async () => { await refetch(); await onChanged(); };
  const facts: Array<[string, string]> = row ? [
    ['Why', row.reason], ['We want', row.wants === 'money' ? 'Money back' : 'New goods'],
    ...(row.goodsReceiptNumber ? [['Received on', row.goodsReceiptNumber] as [string, string]] : []),
    ['Set aside', [day(row.createdAt), row.createdByName].filter(Boolean).join(', ')],
    ...(row.sentAt ? [['Sent', [day(row.sentAt), row.vehicleNumber, row.lrNumber && `LR ${row.lrNumber}`, row.sentByName].filter(Boolean).join(', ')] as [string, string]] : []),
    ...(row.notes ? [['Note', row.notes] as [string, string]] : []),
    ...(row.supplierNote ? [['Supplier said', row.supplierNote] as [string, string]] : []),
    ...(row.expected !== undefined ? [['Value at cost', row.costMissing ? `${rupees(row.expected)}, some cost is not known` : rupees(row.expected)] as [string, string]] : []),
    ...(row.owed ? [['Still owed to us', rupees(row.owed)] as [string, string]] : []),
  ] : [];
  return (
    <section className="mp-panel overflow-hidden xl:sticky xl:top-4" aria-label="Supplier return">
      <div className="border-b border-[var(--line)] px-3 py-2 xl:hidden"><Button variant="ghost" className="h-11" onClick={onClose}><ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />All returns</Button></div>
      {error && !row ? <div className="p-4"><QueryErrorBanner error={error} onRetry={() => refetch()} /></div> : null}
      {loading && !row ? <div className="stack-3 p-5" role="status" aria-label="Loading"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-40 w-full" /></div> : null}
      {row ? (
        <div className="stack-5 p-4 sm:p-5">
          <div>
            <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold text-[var(--ink)]">{row.returnNumber}</h2><StatusPill tone={RETURN_STATUS[row.status]?.tone || 'neutral'}>{RETURN_STATUS[row.status]?.label || row.status}</StatusPill></div>
            <p className="text-sm text-[var(--ink-3)]">{row.vendorName}</p>
          </div>
          {row.status === 'set_aside' ? <SendForm key={row.id} row={row} onDone={changed} /> : null}
          {row.status === 'sent' ? <SettleForm key={`${row.id}-${row.settlements.length}`} row={row} onDone={changed} /> : null}
          {row.status === 'settled' ? <p className="rounded-lg bg-[var(--success-bg)] px-4 py-3 text-sm font-medium text-[var(--success-fg)]">{OUTCOME[row.outcome] || 'This return is settled.'} {day(row.settledAt)}{row.settledByName ? `, ${row.settledByName}` : ''}</p> : null}
          {row.status === 'cancelled' ? <p className="rounded-lg bg-[var(--bg-soft)] px-4 py-3 text-sm text-[var(--ink-3)]">Cancelled {day(row.cancelledAt)}{row.cancelledByName ? ` by ${row.cancelledByName}` : ''}{row.cancelReason ? `: ${row.cancelReason}` : ''}. The goods are back where they were.</p> : null}
          <div>
            <h3 className="text-sm font-semibold text-[var(--ink)]">Goods</h3>
            <ul className="mt-1 divide-y divide-[var(--line)] border-y border-[var(--line)]">
              {row.lines.map((line: any) => (
                <li key={line.id} className="flex items-start justify-between gap-4 py-2.5 text-sm">
                  <span className="min-w-0"><b className="block text-[var(--ink)]">{line.name}</b><span className="block text-[13px] text-[var(--ink-4)]">{[line.sku, line.lot?.lotNumber && `batch ${line.lot.lotNumber}`, line.lot?.shade && `shade ${line.lot.shade}`, line.location?.name].filter(Boolean).join(', ')}</span>
                    {[['replacedQuantity', 'replaced'], ['backQuantity', 'came back to us'], ['writtenOffQuantity', 'written off']].filter(([name]) => Number(line[name]) > 0).map(([name, label]) => <span key={name} className="block text-[13px] text-[var(--ink-3)]">{stockQty(line[name], line.product)} {label}</span>)}</span>
                  <span className="shrink-0 text-right tabular-nums"><b className="block text-[var(--ink)]">{line.quantityText}</b>{line.value !== undefined ? <span className="block text-[13px] text-[var(--ink-4)]">{line.unitCost > 0 ? rupees(line.value) : 'Cost not known'}</span> : null}{row.status === 'sent' && line.leftQuantity !== line.quantity ? <span className="block text-[13px] text-[var(--ink-4)]">{line.leftText} left</span> : null}</span>
                </li>
              ))}
            </ul>
          </div>
          {row.settlements.length ? (
            <div><h3 className="text-sm font-semibold text-[var(--ink)]">What came back</h3>
              <ul className="mt-1 stack-2">{row.settlements.map((entry: any, index: number) => <li key={`${entry.at}-${index}`} className="text-sm text-[var(--ink-2)]"><p>{entry.text}</p><p className="text-[13px] text-[var(--ink-4)]">{[day(entry.at), entry.byName, entry.note].filter(Boolean).join(', ')}{entry.goodsReceiptId ? <>. <Link className="font-medium text-[var(--brand-700)] underline underline-offset-2" href={`/dashboard/inventory/labels?grn=${entry.goodsReceiptId}`}>Print stickers for {entry.goodsReceiptNumber}</Link></> : null}</p></li>)}</ul></div>
          ) : null}
          <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">{facts.map(([label, value]) => <div key={label} className="contents"><dt className="text-[13px] text-[var(--ink-4)]">{label}</dt><dd className="mb-1.5 whitespace-pre-line break-words text-[var(--ink-2)] sm:mb-0">{value}</dd></div>)}</dl>
          <div className="flex flex-wrap gap-2 border-t border-[var(--line)] pt-4">
            <Button asChild variant="outline" className="h-11"><a href={`/api/pdf/supplier-return/${row.id}`} target="_blank" rel="noreferrer"><Printer className="mr-2 h-4 w-4" aria-hidden="true" />Print return note</a></Button>
            {row.status === 'set_aside' ? <Button variant="ghost" className="h-11 text-[var(--danger-fg)]" onClick={() => { setCancelError(''); setCancelling(true); }}>Cancel this return</Button> : null}
          </div>
          <ConfirmDialog open={cancelling} onOpenChange={(open) => { setCancelling(open); if (!open) setReason(''); }} title={`Cancel ${row.returnNumber}?`} description="Good stock can be sold again. Damaged and on-hold goods stay as they are." confirmLabel="Cancel return" cancelLabel="Keep it" tone="danger" busy={busy.isBusy('cancel')} onConfirm={() => busy.run('cancel', async () => {
            setCancelError('');
            try { await cancel({ variables: { id: row.id, reason: reason || undefined } }); setCancelling(false); setReason(''); await changed(); } catch (caught) { setCancelError(errorText(caught)); }
          })}>
            <Field label="Reason (if needed)"><Input className="h-11" maxLength={300} value={reason.replace(/^Other: /, '')} onChange={(event) => setReason(event.target.value ? `Other: ${event.target.value}` : '')} /></Field>
            {cancelError ? <p role="alert" className={alertBox}>{cancelError}</p> : null}
          </ConfirmDialog>
        </div>
      ) : null}
    </section>
  );
}

function SendForm({ row, onDone }: { row: any; onDone: () => Promise<unknown> }) {
  const [vehicleNumber, setVehicle] = useState('');
  const [lrNumber, setLr] = useState('');
  const [error, setError] = useState('');
  const [send] = useMutation(SEND);
  const busy = useBusyAction();
  return (
    <form className="stack-3 rounded-lg bg-[var(--bg-soft)] p-4" onSubmit={(event) => { event.preventDefault(); void busy.run('send', async () => { setError(''); try { await send({ variables: { input: { id: row.id, vehicleNumber: vehicleNumber.trim() || undefined, lrNumber: lrNumber.trim() || undefined } } }); await onDone(); } catch (caught) { setError(errorText(caught)); } }); }}>
      <div><h3 className="text-[15px] font-semibold text-[var(--ink)]">Next: send the goods</h3><p className="text-[13px] text-[var(--ink-3)]">Do this when they leave. They come off your stock then.</p></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Vehicle number (if known)"><Input className="h-11 uppercase" maxLength={40} value={vehicleNumber} onChange={(event) => setVehicle(event.target.value)} /></Field>
        <Field label="LR number (if any)"><Input className="h-11" maxLength={60} value={lrNumber} onChange={(event) => setLr(event.target.value)} /></Field>
      </div>
      {error ? <p role="alert" className={alertBox}>{error}</p> : null}
      <Button type="submit" className="h-11 w-full" loading={busy.isBusy('send')}>Send {row.quantityText} to {row.vendorName}</Button>
    </form>
  );
}

type Came = 'goods' | 'money' | 'refused';
type Draft = { on: boolean; quantity: string; entry: StoneEntry; shade: ShadeAnswer; supplierBatch: string; locationId: string; action: 'back' | 'write_off' };

/** New goods, money, or goods the supplier did not accept. Can be done more than once until nothing is left. */
function SettleForm({ row, onDone }: { row: any; onDone: () => Promise<unknown> }) {
  const open = row.lines.filter((line: any) => Number(line.leftQuantity) > 0);
  const [came, setCame] = useState<Came>(row.wants === 'money' ? 'money' : 'goods');
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(open.map((line: any) => [line.id, { on: true, quantity: String(line.leftQuantity), entry: newStoneEntry(Number(line.leftQuantity)), shade: {}, supplierBatch: '', locationId: line.locationId, action: 'back' }])));
  const [money, setMoney] = useState('');
  const [closeRest, setCloseRest] = useState(false);
  const [note, setNote] = useState('');
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState('');
  const [key, setKey] = useState(newKey);
  const places = useQuery(PLACES, { errorPolicy: 'ignore' });
  const locations: any[] = (places.data?.stockLocations || []).filter((item: any) => item.type !== 'transit');
  const [settle] = useMutation(SETTLE);
  const busy = useBusyAction();
  const change = (id: string, patch: Partial<Draft>) => { setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } })); setError(''); };
  const picked = open.filter((line: any) => drafts[line.id]?.on);
  const wrongOf = (line: any) => {
    const draft = drafts[line.id];
    if (came === 'goods' && isStone(line.product)) {
      const problem = entryProblem(draft.entry);
      return problem ? `${problem[0].toUpperCase()}${problem.slice(1)}` : entrySqft(draft.entry) > Number(line.leftQuantity) ? `Only ${line.leftText} is still with the supplier.` : '';
    }
    return quantityProblem(draft.quantity, line.product, Number(line.leftQuantity)).replace(' is there.', ' is still with the supplier.');
  };
  const shadeMissing = (line: any) => came === 'goods' && isTileProduct(line.product) && !shadeAnswered(drafts[line.id].shade);
  const problem = came === 'money' ? (!(Number(money) > 0) ? 'Write the money received.' : '') : !picked.length ? 'Choose the goods.' : picked.some(wrongOf) ? 'Check the quantities.' : picked.some(shadeMissing) ? 'Write the shade of the new tiles.' : '';
  const submit = () => busy.run('settle', async () => {
    setAsked(true);
    if (problem) { setError(problem); return; }
    setError('');
    const lines = came === 'money' ? undefined : JSON.stringify(picked.map((line: any) => {
      const draft = drafts[line.id];
      if (came === 'refused') return { lineId: line.id, quantity: Number(draft.quantity), action: draft.action };
      const payload = isStone(line.product) ? entryPayload(draft.entry) : null;
      return { lineId: line.id, ...(payload ? ('slabs' in payload ? payload : { quantity: payload.sqft }) : { quantity: Number(draft.quantity) }), locationId: draft.locationId, supplierBatch: draft.supplierBatch.trim() || undefined, ...(isTileProduct(line.product) ? shadePayload(draft.shade) : {}) };
    }));
    try {
      await settle({ variables: { input: { id: row.id, idempotencyKey: key, ...(came === 'goods' ? { replaced: lines } : came === 'refused' ? { refused: lines } : { money: Number(money) }), ...(closeRest ? { closeRest: true } : {}), supplierNote: note.trim() || undefined } } });
      setKey(newKey());
      await onDone();
    } catch (caught) { setError(errorText(caught)); }
  });
  return (
    <form noValidate className="stack-4 rounded-lg bg-[var(--bg-soft)] p-4" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <fieldset className="stack-2"><legend className="text-[15px] font-semibold text-[var(--ink)]">Next: what did the supplier do?</legend>
        <div className="flex flex-wrap gap-2">
          {([['goods', 'Sent new goods'], ['money', 'Gave money back'], ['refused', 'Did not accept']] as const).map(([value, label]) => (
            <label key={value} className={cn('relative inline-flex min-h-11 cursor-pointer items-center rounded-lg border px-3.5 text-sm font-medium focus-within:ring-2 focus-within:ring-[var(--focus)] focus-within:ring-offset-1', came === value ? 'border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]' : 'border-[var(--input-border)] bg-[var(--surface)] text-[var(--ink-2)]')}>
              <input type="radio" name="came" checked={came === value} onChange={() => { setCame(value); setAsked(false); setError(''); }} className="absolute inset-0 cursor-pointer opacity-0" />{label}
            </label>
          ))}
        </div>
      </fieldset>
      {came === 'money' ? <Field label="Money received ₹" hint={row.owed ? `Still owed: ${rupees(row.owed)}` : undefined}><Input className="h-11 max-w-56" type="number" min="0" step="0.01" inputMode="decimal" value={money} onChange={(event) => { setMoney(event.target.value); setError(''); }} /></Field> : (
        <ul className="stack-4">
          {open.map((line: any) => {
            const draft = drafts[line.id]; const stone = isStone(line.product);
            const wrong = asked && draft.on ? wrongOf(line) : '';
            return (
              <li key={line.id} className="stack-3 border-t border-[var(--line)] pt-3">
                <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm"><input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--brand-600)]" checked={draft.on} onChange={(event) => change(line.id, { on: event.target.checked })} /><span><b className="block text-[var(--ink)]">{line.name}</b><span className="text-[13px] text-[var(--ink-4)]">{line.leftText} with the supplier</span></span></label>
                {draft.on ? (
                  <div className="stack-3">
                    {stone && came === 'goods' ? <StoneEntryField value={draft.entry} name="the new stone" missing={Boolean(wrong)} onChange={(entry) => change(line.id, { entry })} />
                      : <Field label={stone ? 'Sq ft' : `Quantity (${line.product?.baseUom || line.product?.unit || 'PC'})`} error={wrong || undefined}><Input className="h-11 max-w-40" type="number" min="0" {...stockInput(line.product)} value={draft.quantity} onChange={(event) => change(line.id, { quantity: event.target.value })} /></Field>}
                    {stone && came === 'goods' && wrong ? <p role="alert" className="text-[13px] font-medium text-[var(--danger-fg)]">{wrong}</p> : null}
                    {came === 'goods' ? (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {isTileProduct(line.product) ? <ShadeField value={draft.shade} missing={asked && shadeMissing(line)} onChange={(shade) => change(line.id, { shade })} /> : null}
                        <Field label="Supplier's batch (if written)"><Input className="h-11" maxLength={60} value={draft.supplierBatch} onChange={(event) => change(line.id, { supplierBatch: event.target.value })} /></Field>
                        <Field label="Godown"><select className="h-11 w-full rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]" value={draft.locationId} onChange={(event) => change(line.id, { locationId: event.target.value })}>{locations.some((item) => item.id === draft.locationId) ? null : <option value={draft.locationId}>{line.location?.name || 'Same godown'}</option>}{locations.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
                      </div>
                    ) : <Field label="Where are the goods now?"><select className="h-11 w-full rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]" value={draft.action} onChange={(event) => change(line.id, { action: event.target.value as Draft['action'] })}><option value="back">They came back to us</option><option value="write_off">Lost to us, write them off</option></select></Field>}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <Field label="What the supplier said (if needed)"><Input className="h-11" maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm text-[var(--ink-2)]"><input type="checkbox" className="h-5 w-5 shrink-0 accent-[var(--brand-600)]" checked={closeRest} onChange={(event) => setCloseRest(event.target.checked)} />Nothing more will come. Close this return.</label>
      {error ? <p role="alert" className={alertBox}>{error}</p> : null}
      <Button type="submit" className="h-11 w-full" loading={busy.isBusy('settle')}>{came === 'goods' ? 'Receive the new goods' : came === 'money' ? 'Save the money received' : 'Save what was not accepted'}</Button>
    </form>
  );
}
