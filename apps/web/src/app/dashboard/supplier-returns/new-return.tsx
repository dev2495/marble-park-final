'use client';

import { useMemo, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { useBusyAction } from '@/hooks/use-busy-action';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { isStone, stockInput, stockQty, tooPrecise } from '@/lib/stone';
import { cn } from '@/lib/utils';
import { serverMessage } from '@/lib/server-errors';
import { ask } from '@/components/ui/ask';

const CHOICES = gql`query SupplierReturnChoices($from: String!, $search: String, $goodsReceiptId: String, $lotId: String) { supplierReturnChoices(from: $from, search: $search, goodsReceiptId: $goodsReceiptId, lotId: $lotId, take: 40) }`;
const VENDORS = gql`query SupplierReturnVendors { vendors(status: "active", take: 500) }`;
const SET_ASIDE = gql`mutation SetAsideForSupplier($input: SetAsideInput!) { setAsideForSupplier(input: $input) }`;

export type Start = { from: string; receiptId?: string; lotId?: string };
const FROM = [['damaged', 'Damaged stock'], ['receipt', 'A goods receipt'], ['customer_return', 'Returned by a customer'], ['batch', 'Any batch']] as const;
const BUCKET: Record<string, string> = { available: 'Good stock', damaged: 'Damaged', hold: 'On hold' };
type Line = { row: any; takenFrom: string; quantity: string };
export const newKey = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
export const errorText = (caught: any) => serverMessage(caught, 'Could not save. Try again.');
export const quantityProblem = (value: string, product: any, most: number) => {
  const number = Number(value);
  if (!(number > 0)) return 'Enter how much.';
  if (isStone(product) ? tooPrecise(value) : !Number.isInteger(number)) return isStone(product) ? 'Use at most two decimals.' : 'Whole numbers only.';
  return number > most ? `Only ${stockQty(most, product)} is there.` : '';
};

/** Choose the goods, the supplier and the reason. The goods stop being for sale at once; nothing has left yet. */
export function NewReturn({ start, onClose, onDone }: { start: Start; onClose: () => void; onDone: (saved: any) => void }) {
  const [from, setFrom] = useState(start.from);
  const [receiptId, setReceiptId] = useState(start.receiptId || '');
  const [lotId, setLotId] = useState(start.lotId || '');
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim(), 250);
  const [lines, setLines] = useState<Record<string, Line>>({});
  const [vendorId, setVendorId] = useState('');
  const [wants, setWants] = useState('replacement');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState('');
  const [key] = useState(newKey);
  const busy = useBusyAction();
  const choices = useQuery(CHOICES, { variables: { from, search: term || undefined, goodsReceiptId: receiptId || undefined, lotId: lotId || undefined }, fetchPolicy: 'cache-and-network' });
  const vendorList = useQuery(VENDORS, { errorPolicy: 'ignore' });
  const [save] = useMutation(SET_ASIDE);
  const rows: any[] = choices.data?.supplierReturnChoices || [];
  const chosen = Object.values(lines);
  const vendors = useMemo<any[]>(() => vendorList.data?.vendors || [], [vendorList.data?.vendors]);
  // A supplier written by hand on a receipt has no record: its name is sent instead.
  const nameOnly = !vendorId ? chosen.find((line) => line.row.vendorName && !line.row.vendorId)?.row.vendorName || '' : '';
  const vendorName = vendors.find((row) => row.id === vendorId)?.name || chosen.find((line) => line.row.vendorId === vendorId)?.row.vendorName || nameOnly;
  const otherSupplier = chosen.filter((line) => line.row.vendorName && vendorName && line.row.vendorName !== vendorName);

  const buckets = (row: any) => ['damaged', 'hold', 'available'].filter((name) => Number(row[name]) > 0);
  const toggle = (row: any) => {
    setError('');
    if (lines[row.id]) { setLines((current) => { const next = { ...current }; delete next[row.id]; return next; }); return; }
    const takenFrom = from === 'customer_return' ? 'hold' : buckets(row)[0];
    setLines((current) => ({ ...current, [row.id]: { row, takenFrom, quantity: takenFrom === 'available' ? '' : String(row[takenFrom]) } }));
    if (!vendorId && row.vendorId) setVendorId(row.vendorId);
  };
  const patch = (id: string, next: Partial<Line>) => setLines((current) => ({ ...current, [id]: { ...current[id], ...next } }));
  const problem = !chosen.length ? 'Choose at least one batch.' : chosen.some((line) => quantityProblem(line.quantity, line.row.product, Number(line.row[line.takenFrom]))) ? 'Check the quantities.' : !vendorId && !nameOnly ? 'Choose the supplier.' : !reason ? 'Choose why the goods go back.' : '';
  const submit = () => busy.run('save', async () => {
    setAsked(true);
    if (problem) { setError(problem); return; }
    setError('');
    const receipts = Array.from(new Set(chosen.map((line) => line.row.goodsReceiptId)));
    try {
      const result = await save({ variables: { input: {
        vendorId: vendorId || undefined, vendorName: vendorId ? undefined : nameOnly, goodsReceiptId: receipts.length === 1 && receipts[0] ? receipts[0] : undefined, wants, reason, notes: notes.trim() || undefined, idempotencyKey: key,
        lines: JSON.stringify(chosen.map((line) => ({ lotId: line.row.lotId, locationId: line.row.locationId, quantity: Number(line.quantity), takenFrom: line.takenFrom }))),
      } } });
      onDone(result.data?.setAsideForSupplier);
    } catch (caught) { setError(errorText(caught)); }
  });

  return (
    <Dialog open onOpenChange={async (open) => { if (!open && !busy.busyKey && (!chosen.length || await ask({ title: 'Close without saving this return?', confirmLabel: 'Close without saving', cancelLabel: 'Keep editing', tone: 'danger' }))) onClose(); }} dismissOnOverlay={false}>
      <DialogContent showClose className="max-w-3xl">
        <form noValidate onSubmit={(event) => { event.preventDefault(); void submit(); }} className="stack-5">
          <DialogHeader><DialogTitle>Send goods back</DialogTitle><DialogDescription>First set the goods aside, so nobody sells them. You send them when the vehicle is here.</DialogDescription></DialogHeader>
          <fieldset className="stack-3">
            <legend className="mp-field-label">Where are the goods from?</legend>
            <div className="flex flex-wrap gap-2">
              {FROM.map(([value, label]) => (
                <label key={value} className={cn('relative inline-flex min-h-11 cursor-pointer items-center rounded-lg border px-3.5 text-sm font-medium focus-within:ring-2 focus-within:ring-[var(--focus)] focus-within:ring-offset-1', from === value ? 'border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]' : 'border-[var(--input-border)] bg-[var(--surface)] text-[var(--ink-2)]')}>
                  <input type="radio" name="return-from" checked={from === value} onChange={() => { setFrom(value); setReceiptId(''); setLotId(''); }} className="absolute inset-0 cursor-pointer opacity-0" />{label}
                </label>
              ))}
            </div>
            {receiptId || lotId ? <p className="flex flex-wrap items-center gap-x-3 text-sm text-[var(--ink-3)]"><span>Only {receiptId ? `the batches of ${rows[0]?.goodsReceiptNumber || 'this receipt'}` : 'this batch'} {receiptId ? 'are' : 'is'} shown.</span><button type="button" className="min-h-11 font-medium text-[var(--brand-700)] underline underline-offset-2" onClick={() => { setReceiptId(''); setLotId(''); }}>Show all</button></p> : null}
            <label className="relative block"><span className="sr-only">Search the goods</span><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" /><Input data-autofocus className="h-11 pl-10" value={search} placeholder={from === 'receipt' ? 'Receipt number, supplier or item' : 'Item, code or batch'} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }} /></label>
            <ul className="max-h-64 divide-y divide-[var(--line)] overflow-y-auto border-y border-[var(--line)]">
              {choices.loading && !rows.length ? <li role="status" className="py-6 text-center text-sm text-[var(--ink-4)]">Looking for goods…</li> : null}
              {choices.error && !rows.length ? <li className="py-6 text-center text-sm text-[var(--danger-fg)]">{errorText(choices.error)}</li> : null}
              {!choices.loading && !choices.error && !rows.length ? <li className="py-6 text-center text-sm text-[var(--ink-4)]">{term ? 'Nothing matches. Try another word.' : from === 'damaged' ? 'No damaged stock is waiting.' : from === 'customer_return' ? 'No customer return is marked for a supplier.' : 'No stock to send back.'}</li> : null}
              {rows.map((row) => (
                <li key={row.id}>
                  <label className="flex min-h-14 cursor-pointer items-center gap-3 py-2 hover:bg-[var(--bg-soft)]">
                    <input type="checkbox" className="ml-1 h-5 w-5 shrink-0 accent-[var(--brand-600)]" checked={Boolean(lines[row.id])} onChange={() => toggle(row)} />
                    <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-[var(--ink)]">{row.product?.name}</span><span className="block text-[13px] text-[var(--ink-4)]">{[row.product?.internalCode || row.product?.sku, `batch ${row.lotNumber}`, row.shade && `shade ${row.shade}`, row.locationName, row.vendorName].filter(Boolean).join(', ')}</span>{row.setAsideFor?.length ? <span className="block text-[13px] text-[var(--ink-4)]">Some is already set aside on {row.setAsideFor.join(', ')}</span> : null}</span>
                    <span className="shrink-0 text-right text-[13px] tabular-nums text-[var(--ink-3)]">{buckets(row).map((name) => <span key={name} className="block">{stockQty(row[name], row.product)} {name === 'available' ? 'good' : name === 'hold' ? 'on hold' : 'damaged'}</span>)}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          {chosen.length ? (
            <section aria-label="Goods to send back" className="stack-3">
              <h3 className="text-sm font-semibold text-[var(--ink)]">Going back</h3>
              {chosen.map((line) => {
                const wrong = asked || line.quantity ? quantityProblem(line.quantity, line.row.product, Number(line.row[line.takenFrom])) : '';
                return (
                  <div key={line.row.id} className="flex flex-wrap items-end gap-3 border-b border-[var(--line)] pb-3">
                    <p className="min-w-0 flex-[1_1_12rem] text-sm"><b className="block text-[var(--ink)]">{line.row.product?.name}</b><span className="text-[13px] text-[var(--ink-4)]">Batch {line.row.lotNumber}</span></p>
                    <Field label="Take from"><select className="h-11 rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]" value={line.takenFrom} onChange={(event) => patch(line.row.id, { takenFrom: event.target.value })}>{buckets(line.row).map((name) => <option key={name} value={name}>{BUCKET[name]}, {stockQty(line.row[name], line.row.product)}</option>)}</select></Field>
                    <Field label={isStone(line.row.product) ? 'Sq ft' : `Quantity (${line.row.product?.baseUom || line.row.product?.unit || 'PC'})`} error={wrong || undefined}><Input className="h-11 w-32" type="number" min="0" {...stockInput(line.row.product)} value={line.quantity} onChange={(event) => patch(line.row.id, { quantity: event.target.value })} /></Field>
                    <Button type="button" variant="ghost" size="icon" className="h-11 w-11" aria-label={`Remove ${line.row.product?.name}`} onClick={() => toggle(line.row)}><X className="h-4 w-4" aria-hidden="true" /></Button>
                  </div>
                );
              })}
            </section>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="stack-1.5"><p className="mp-field-label">Supplier</p>
              <SearchableSelect value={vendorId} onValueChange={(value) => { setVendorId(value); setError(''); }} options={vendors.map((row) => ({ value: row.id, label: row.name }))} placeholder={nameOnly || 'Choose the supplier'} searchPlaceholder="Search supplier" />
              {otherSupplier.length ? <p className="text-[13px] font-medium text-[var(--warning-fg)]">{otherSupplier[0].row.product?.name} came from {otherSupplier[0].row.vendorName}. Check the supplier.</p> : null}
            </div>
            <Field label="What do we want?"><select className="h-11 w-full rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]" value={wants} onChange={(event) => setWants(event.target.value)}><option value="replacement">New goods</option><option value="money">Money back</option></select></Field>
          </div>
          <ReasonPicker use="supplier_return" label="Why do they go back?" onChange={(value) => { setReason(value); setError(''); }} />
          <Field label="Note for the supplier (if needed)"><Input className="h-11" maxLength={500} value={notes} onChange={(event) => setNotes(event.target.value)} /></Field>
          {error ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-4 py-3 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" disabled={busy.isBusy('save')} onClick={onClose}>Cancel</Button>
            <Button type="submit" className="h-11" loading={busy.isBusy('save')}>{chosen.length ? `Set aside ${chosen.length} ${chosen.length === 1 ? 'batch' : 'batches'}` : 'Set goods aside'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
