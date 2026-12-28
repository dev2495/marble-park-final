'use client';

import { ProductChoice } from '@/components/product-choice';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApolloClient, useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { Camera, CheckCircle2, Lock, PackageSearch, Printer, Trash2 } from 'lucide-react';
import { NoAccessState, isAccessRefused } from '@/components/no-access-state';
import { DraftBanner } from '@/components/draft-banner';
import { PhysicalQrScanner } from '@/components/physical-qr-scanner';
import { QueryErrorBanner, QueryLoading } from '@/components/query-state';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { useBusyAction } from '@/hooks/use-busy-action';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useDocumentTitle } from '@/hooks/use-document-title';
import { useLocalDraft } from '@/hooks/use-local-draft';
import { useMyId } from '@/hooks/use-my-id';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { describeApolloError } from '@/lib/apollo-errors';
import { mobileKey } from '@/lib/customer-display';
import { exactRupees, modeLabel, requestKey } from '@/lib/payment-reminder';
import { cn } from '@/lib/utils';
import { DEFAULT_AREA, draftNumber, lineFromProduct, lineIssues, priceLines, quoteTypeForProduct } from '../quotes/_workspace/model';
import { addToBatch, batchesInput, shortBy, takeRestElsewhere, withBatches, type BatchQty } from './counter-batches';
import { COUNTER_CUSTOMER, COUNTER_ITEMS, COUNTER_TODAY, MAKE_SALE, SALE_BY_KEY, paidAmounts, rateUnit, saleIssue, unitWord, type Buyer, type CounterItem, type CounterLine, type Paid } from './counter-state';
import { PayPanel } from './pay-panel';
import { trySale, type Attempt } from './sale-attempt';
import { TodaySales, salePaper } from './today-sales';

/** A sale that was not finished. Old ones are not offered: the goods and the customer have gone. */
type Draft = { lines: CounterLine[]; noGst: boolean; buyer: Buyer; rows: Paid[]; unsure?: string };
const DRAFT_HOURS = 12;

const NO_BUYER: Buyer = { mobile: '', name: '' };
const qtyId = (productId: string, lotId?: string | null) => `qty-${productId}-${lotId || 'any'}`;

/**
 * Counter sale: the customer pays and takes the goods now. The cursor stays in the scan box, so a
 * handheld scanner or the keyboard can do the whole sale; Enter in a quantity goes back to it.
 */
export default function CounterSalePage() {
  useDocumentTitle('Counter sale');
  const client = useApolloClient();
  const busy = useBusyAction();
  const today = useQuery(COUNTER_TODAY, { fetchPolicy: 'cache-and-network' });
  const [makeSale] = useMutation(MAKE_SALE);
  const notMine: string[] = useMemo(() => today.data?.counterSalesToday?.notMine || [], [today.data]);

  const [lines, setLines] = useState<CounterLine[]>([]);
  const [noGst, setNoGst] = useState(false);
  const [buyer, setBuyer] = useState<Buyer>(NO_BUYER);
  const [rows, setRows] = useState<Paid[]>([{ mode: 'cash', amount: '', reference: '' }]);
  const [shadesAsked, setShadesAsked] = useState('');
  const [shadeReason, setShadeReason] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState<any>(null);
  const attempt = useRef<Attempt | null>(null);

  // A person who may not take cash starts on UPI.
  const firstMode = notMine.includes('cash') ? 'upi' : 'cash';
  useEffect(() => { setRows((current) => (current.some((row) => notMine.includes(row.mode)) ? current.map((row) => (notMine.includes(row.mode) ? { ...row, mode: 'upi' } : row)) : current)); }, [notMine]);

  // ---- find
  const scanBox = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');
  const [picked, setPicked] = useState(-1);
  const [checking, setChecking] = useState(0);
  const [camera, setCamera] = useState(false);
  const [lastAdded, setLastAdded] = useState('');
  const typed = useDebouncedValue(text.trim(), 250);
  const found = useQuery(COUNTER_ITEMS, { variables: { text: typed }, skip: typed.length < 2, fetchPolicy: 'network-only' });
  const results: CounterItem[] = typed.length >= 2 && typed === text.trim() ? found.data?.counterItems?.items || [] : [];
  useEffect(() => { setPicked(-1); }, [typed]);

  function add(item: CounterItem) {
    setDone(null); setError(''); setMessage(''); setText(''); setPicked(-1); setLastAdded(item.name);
    const stock = { free: item.free, freeText: item.freeText, isArea: item.area };
    // One line per item. A second batch of it joins the same line, and each batch keeps its own quantity.
    const first = { ...lineFromProduct(item, DEFAULT_AREA), ...stock, stockUnit: item.unit, rateTyped: false, batches: [] as BatchQty[] } as unknown as CounterLine;
    setLines((current) => (current.some((line) => line.productId === item.id)
      ? current.map((line) => (line.productId === item.id ? addToBatch({ ...line, ...stock }, item.batch, item.area) : line))
      : [...current, addToBatch(first, item.batch, item.area)]));
    if (camera) return; // the camera stays open for the next label
    // Stone always needs its sq ft typed; everything else is one more per scan.
    if (item.area) requestAnimationFrame(() => document.getElementById(qtyId(item.id, item.batch?.lotId))?.focus());
    else scanBox.current?.focus();
  }

  /** Enter in the box, or a camera scan. The box is emptied at once, so the next scan can come straight after. */
  async function scan(value: string) {
    const wanted = value.trim();
    if (!wanted) return;
    setText(''); setMessage(''); setChecking((count) => count + 1);
    try {
      const reply = (await client.query({ query: COUNTER_ITEMS, variables: { text: wanted }, fetchPolicy: 'network-only' })).data?.counterItems;
      const only = reply?.exact || (reply?.items?.length === 1 && !reply.loose ? reply.items[0] : null);
      if (only) return addLatest.current(only);
      setMessage(reply?.message || 'Choose the item from the list.');
      // Several matches: show them, unless the next scan is already being typed.
      if (reply?.items?.length) setText((current) => current || wanted);
    } catch (failure) {
      setMessage(describeApolloError(failure, 'CounterItems').message);
      setText((current) => current || wanted);
    } finally {
      setChecking((count) => count - 1);
    }
  }
  const addLatest = useRef(add);
  addLatest.current = add;

  function scanKeys(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!results.length) return;
      event.preventDefault();
      setPicked((current) => (event.key === 'ArrowDown' ? Math.min(results.length - 1, current + 1) : Math.max(-1, current - 1)));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (picked >= 0 && results[picked]) add(results[picked]);
      else void scan(text);
    } else if (event.key === 'Escape') { setText(''); setMessage(''); }
  }

  // ---- price
  const taxMode = noGst ? 'non_gst' : 'gst';
  const priced = useMemo(() => new Map(priceLines(lines, taxMode, 'PERCENT', 0).rows.map((row: any) => [row._k, row])), [lines, taxMode]);
  const totals = useMemo(() => {
    const sum = (field: string) => Array.from(priced.values()).reduce((all: number, row: any) => all + Math.round(Number(row[field] || 0) * 100), 0) / 100;
    return { goods: sum('taxableValue'), gst: sum('taxAmount'), total: sum('total') };
  }, [priced]);
  const lowestApplies = Boolean(today.data?.counterSalesToday?.lowestPrice);
  const problems = useMemo(() => new Map(lines.map((line) => [line._k, lineIssues(line, priced.get(line._k), quoteTypeForProduct(line))])), [lines, priced]);
  const below = lines.find((line) => problems.get(line._k)?.some((issue) => issue.key === 'floor')) || null;
  const selling = busy.isBusy('sell');
  const ready = Boolean(today.data || today.error);
  // Ready for the next scan when the page opens and after each sale, without a click.
  useEffect(() => { if (ready && !selling && !lines.length) scanBox.current?.focus(); }, [ready, selling, lines.length]);
  const badRate = lines.find((line) => problems.get(line._k)?.some((issue) => ['nrpInput', 'nrp', 'pricing'].includes(issue.key)));

  // ---- who
  const mobile = mobileKey(buyer.mobile);
  const lookup = useQuery(COUNTER_CUSTOMER, { variables: { mobile }, skip: !mobile, fetchPolicy: 'network-only' });
  const known = mobile && !lookup.loading ? lookup.data?.counterCustomer || null : null;

  const issue = saleIssue({ lines, belowLowest: lowestApplies ? below : null, buyer, known: Boolean(known) || lookup.loading, rows, total: totals.total, needShadeReason: Boolean(shadesAsked) && !shadeReason })
    || (badRate ? `Enter the rate of ${badRate.name}.` : '');

  // ---- saved on this device, for this person
  const myId = useMyId();
  const draftValue = useMemo<Draft>(() => ({ lines, noGst, buyer, rows }), [lines, noGst, buyer, rows]);
  const draft = useLocalDraft<Draft>(`counter:${myId}`, draftValue, { enabled: Boolean(myId) && lines.length > 0 });
  const saved = draft.restored && draft.savedAt && Date.now() - draft.savedAt < DRAFT_HOURS * 3600_000 ? draft.restored : null;
  const tooOld = Boolean(draft.restored) && !saved;
  const dropDraft = draft.clear;
  useEffect(() => { if (tooOld) dropDraft(); }, [tooOld, dropDraft]);
  useUnsavedChanges(lines.length > 0, saved ? 'This sale is not finished. Leave and lose it?' : 'This sale is not finished. It stays saved on this device until tomorrow.');

  /** Puts the unfinished sale back with today's stock and price of each item. A rate that was typed stays. */
  const restore = () => busy.run('restore', async () => {
    if (!saved) return;
    setError(''); setMessage('');
    try {
      const back = await Promise.all(saved.lines.map(async (line) => {
        const reply = (await client.query({ query: COUNTER_ITEMS, variables: { text: String(line.internalCode || line.sku) }, fetchPolicy: 'network-only' })).data?.counterItems;
        const item: CounterItem | undefined = [reply?.exact, ...(reply?.items || [])].find((row: any) => row?.id === line.productId);
        if (!item) return line; // The sale itself checks stock and price again.
        const now = { ...lineFromProduct(item, DEFAULT_AREA), free: item.free, freeText: item.freeText, isArea: item.area, stockUnit: item.unit } as unknown as CounterLine;
        const typed = { _k: line._k, lineKey: line.lineKey, qty: line.qty, requestedArea: line.requestedArea, requestedPieces: line.requestedPieces, batches: line.batches, rateTyped: line.rateTyped };
        return { ...now, ...typed, ...(line.rateTyped ? { nrpMode: line.nrpMode, nrpInput: line.nrpInput } : {}) } as CounterLine;
      }));
      setLines((current) => [...back.filter((line) => !current.some((row) => row.productId === line.productId)), ...current]);
      setNoGst(saved.noGst);
      if (!buyer.mobile.trim()) setBuyer(saved.buyer);
      setRows(saved.rows.map((row) => (notMine.includes(row.mode) ? { ...row, mode: 'upi' } : row)));
      draft.dismissRestored();
      scanBox.current?.focus();
    } catch (failure) { setMessage(describeApolloError(failure, 'CounterItems').message); }
  });

  // ---- keys: F2 scan box, F4 mobile, F8 cash given, Ctrl or Cmd with Enter sells
  const sellForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || document.querySelector('[role="dialog"],[role="alertdialog"]')) return;
      const box = event.key === 'F2' ? scanBox.current : event.key === 'F4' ? document.getElementById('counter-mobile') : event.key === 'F8' ? document.getElementById('counter-cash-given') : null;
      if (box) { event.preventDefault(); box.focus(); (box as HTMLInputElement).select?.(); return; }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); sellForm.current?.requestSubmit(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const change = (lineKey: string, patch: Partial<CounterLine>) => { setLines((current) => current.map((line) => (line._k === lineKey ? { ...line, ...patch } as CounterLine : line))); setError(''); setShadesAsked(''); setShadeReason(''); };
  const setBatches = (line: CounterLine, batches: BatchQty[]) => change(line._k, withBatches(line, batches));
  const backToScan = (event: React.KeyboardEvent) => { if (event.key === 'Enter') { event.preventDefault(); scanBox.current?.focus(); } };
  function fresh() {
    setLines([]); setBuyer(NO_BUYER); setNoGst(false); setRows([{ mode: firstMode, amount: '', reference: '' }]); setError(''); setShadesAsked(''); setShadeReason(''); setText(''); setMessage(''); attempt.current = null;
  }

  async function sell() {
    setError('');
    if (issue) { setError(issue); return; }
    const amounts = paidAmounts(rows, totals.total);
    const input = {
      lines: JSON.stringify(lines.map((line) => ({ productId: line.productId, qty: draftNumber(line.qty), ...batchesInput(line), ...(line.rateTyped ? { rate: draftNumber(line.nrpInput) } : {}) }))),
      payments: JSON.stringify(rows.map((row, index) => ({ mode: row.mode, amount: amounts[index], reference: row.reference.trim() || undefined }))),
      total: totals.total, taxMode, customerMobile: buyer.mobile.trim() || undefined, customerName: buyer.mobile.trim() && !known ? buyer.name.trim() : undefined, mixedShadeReason: shadeReason || undefined,
    };
    if (!attempt.current) attempt.current = { key: requestKey('sale'), unsure: false };
    const outcome = await trySale<any>(attempt.current, {
      find: async (key) => (await client.query({ query: SALE_BY_KEY, variables: { key }, fetchPolicy: 'network-only' })).data?.counterSaleByKey || null,
      make: async (key) => (await makeSale({ variables: { input: { ...input, idempotencyKey: key } } })).data?.makeCounterSale,
    });
    if (outcome.kind === 'lost') { setError('The server did not answer, so this sale may already be saved. Check the connection and press the button again. It is looked up first, so it cannot be sold twice.'); return; }
    if (outcome.kind === 'refused') {
      const said = describeApolloError(outcome.error as any, 'MakeCounterSale').message;
      if (/two shades would go/i.test(said)) setShadesAsked(said); else setError(said);
      return;
    }
    if (!saved) draft.clear();
    fresh(); setDone({ ...outcome.sale, earlier: outcome.kind === 'earlier' });
    window.scrollTo({ top: 0 });
    void today.refetch().catch(() => undefined);
  }

  if (today.error && isAccessRefused(today.error)) return <NoAccessState area="counter sales" pageTitle="Counter sale" />;
  if (today.loading && !today.data) return <div className="stack-5 pb-10"><PageHeader title="Counter sale" /><QueryLoading label="Opening the counter…" /></div>;
  const blocked: string | null = today.data?.counterSalesToday?.blocked || null;
  if (blocked) return <div className="stack-5 pb-10"><PageHeader title="Counter sale" /><div className="mp-panel"><EmptyState icon={Lock} title="You cannot sell at the counter yet" description={blocked} /></div></div>;
  return (
    <div className="stack-5 pb-10">
      <PageHeader title="Counter sale" description="The customer pays and takes the goods now." />
      {done ? <SaleDone sale={done} onNew={() => { setDone(null); scanBox.current?.focus(); }} /> : null}

      {saved ? <DraftBanner what={`A sale of ${saved.lines.length === 1 ? '1 item' : `${saved.lines.length} items`} was not finished.`} savedAt={draft.savedAt} busy={busy.isBusy('restore')} onRestore={restore} onDiscard={draft.clear} /> : null}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section aria-label="Items" className="mp-panel min-w-0 p-4 sm:p-5">
          <div className="flex gap-2">
            <Input
              ref={scanBox} value={text} onChange={(event) => { setText(event.target.value); setMessage(''); }} onKeyDown={scanKeys} disabled={selling}
              role="combobox" aria-label="Scan a label, or type an item name or code" aria-expanded={results.length > 0} aria-controls="counter-results" aria-autocomplete="list" aria-activedescendant={picked >= 0 ? `found-${picked}` : undefined}
              placeholder="Scan a label, or type a name or code" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search" className="h-12 min-w-0 flex-1 text-base"
            />
            <Button type="button" variant="outline" className="h-12 shrink-0" onClick={() => setCamera(true)} aria-label="Scan with the camera"><Camera className="h-5 w-5 sm:mr-2" aria-hidden="true" /><span className="hidden sm:inline">Camera</span></Button>
          </div>
          <p role="status" className={cn('text-sm text-[var(--ink-3)]', (message || checking > 0 || found.loading) && 'mt-2')}>{checking > 0 ? 'Checking…' : message || (found.loading && typed.length >= 2 ? 'Searching…' : '')}</p>
          {found.error && typed.length >= 2 ? <div className="mt-2"><QueryErrorBanner error={found.error} onRetry={() => found.refetch()} /></div> : null}
          <ul id="counter-results" role="listbox" aria-label="Items found" className={cn(results.length ? 'mt-2 max-h-80 divide-y divide-[var(--line)] overflow-y-auto rounded-lg border border-[var(--line)]' : 'hidden')}>
            {results.map((item, index) => (
              <li key={item.id} id={`found-${index}`} role="option" aria-selected={picked === index} onMouseDown={(event) => event.preventDefault()} onClick={() => add(item)} className={cn('flex min-h-14 cursor-pointer items-center justify-between gap-3 px-3 py-2 hover:bg-[var(--bg-soft)]', picked === index && 'bg-[var(--brand-50)]')}>
                <ProductChoice product={item} />
                <span className={cn('shrink-0 text-right text-sm font-medium tabular-nums', item.free > 0 ? 'text-[var(--ink-2)]' : 'text-[var(--warning-fg)]')}>{item.free > 0 ? `${item.freeText} free` : 'None free'}</span>
              </li>
            ))}
          </ul>
          {typed.length >= 2 && typed === text.trim() && !found.loading && !found.error && !results.length && !message ? <p className="mt-2 text-sm text-[var(--ink-3)]">{found.data?.counterItems?.message || 'Nothing matches.'}</p> : null}

          {!lines.length ? <EmptyState icon={PackageSearch} compact className="mt-4" title="Scan the first item" description="Or type its name or code and press Enter." /> : (
            <ul className="mt-4 divide-y divide-[var(--line)] border-t border-[var(--line)]">
              {lines.map((line) => {
                const row: any = priced.get(line._k) || {};
                const unit = unitWord(line);
                const over = draftNumber(line.qty) > line.free;
                const single = line.batches.length === 1 ? line.batches[0] : null;
                const typeQty = (row: BatchQty, value: string) => setBatches(line, line.batches.map((entry) => (entry === row ? { ...entry, qty: line.isArea ? value.replace(/[^\d.]/g, '').replace(/(\.\d\d).+$/, '$1') : value.replace(/\D/g, '') } : entry)));
                const quantityBox = (row: BatchQty, label: string) => <Input id={qtyId(line.productId, row.lotId)} value={String(row.qty ?? '')} onChange={(event) => typeQty(row, event.target.value)} onKeyDown={backToScan} onFocus={(event) => event.target.select()} disabled={selling} inputMode={line.isArea ? 'decimal' : 'numeric'} autoComplete="off" aria-label={label} aria-invalid={over || shortBy(row) > 0 || undefined} className="mt-1 h-11 text-right text-base font-semibold tabular-nums" />;
                const floor = problems.get(line._k)?.some((item) => item.key === 'floor');
                return (
                  <li key={line._k} className="grid grid-cols-2 items-end gap-x-3 gap-y-3 py-4 md:grid-cols-[minmax(0,1fr)_7rem_8rem_7rem_2.75rem]">
                    <div className="relative col-span-2 min-w-0 pr-12 md:col-span-1 md:self-center md:pr-0">
                      <p className="text-sm font-semibold leading-5 text-[var(--ink)] [overflow-wrap:anywhere]">{line.name}</p>
                      <p className={cn('mt-0.5 text-[13px] leading-5', over ? 'font-semibold text-[var(--danger-fg)]' : 'text-[var(--ink-3)]')}>{line.internalCode || line.sku}. {over ? (line.free > 0 ? `Only ${line.freeText} free` : 'None free') : `${line.freeText} free`}</p>
                    </div>
                    {single
                      ? <label className="min-w-0 text-[13px] font-medium text-[var(--ink-3)]">Quantity, {unit}{quantityBox(single, `Quantity of ${line.name} in ${unit}`)}</label>
                      : <p className="min-w-0 text-[13px] font-medium text-[var(--ink-3)]">Quantity, {unit}<b className="mt-1 flex h-11 items-center justify-end px-3 text-base tabular-nums text-[var(--ink)]">{line.qty || 0}</b></p>}
                    <label className="min-w-0 text-[13px] font-medium text-[var(--ink-3)]">Rate per {rateUnit(line)}
                      <Input value={String(line.nrpMode === 'FIXED_NRP' ? line.nrpInput ?? '' : row.nrpInclusive || '')} onChange={(event) => change(line._k, { nrpMode: 'FIXED_NRP', nrpInput: event.target.value.replace(/[^\d.]/g, ''), rateTyped: true })} onKeyDown={backToScan} onFocus={(event) => event.target.select()} disabled={selling} inputMode="decimal" autoComplete="off" aria-label={`Rate of ${line.name} per ${rateUnit(line)}`} aria-invalid={floor || undefined} className="mt-1 h-11 text-right text-base tabular-nums" />
                    </label>
                    <p className="col-span-2 flex justify-between text-sm text-[var(--ink-3)] md:col-span-1 md:block md:pb-3 md:text-right"><span className="md:sr-only">Amount</span><b className="text-base tabular-nums text-[var(--ink)]">{exactRupees(row.taxableValue || 0)}</b></p>
                    <div className="relative hidden h-11 md:block"><RemoveButton name={line.name} disabled={selling} onClick={() => { setLines((current) => current.filter((item) => item._k !== line._k)); scanBox.current?.focus(); }} /></div>
                    <div className="col-span-2 -mt-2 flex justify-end md:hidden"><Button type="button" variant="ghost" className="h-11 px-2 text-[var(--ink-3)]" disabled={selling} onClick={() => setLines((current) => current.filter((item) => item._k !== line._k))} aria-label={`Remove ${line.name}`}>Remove</Button></div>
                    {single && !single.lotId ? null : (
                      <BatchRows line={line} unit={unit} disabled={selling} quantityBox={single ? null : quantityBox}
                        onRemove={(row) => setBatches(line, line.batches.filter((entry) => entry !== row))}
                        onRest={(row) => change(line._k, takeRestElsewhere(line, row.lotId!))}
                        onAny={() => { setBatches(line, [...line.batches, { lotId: null, text: '', free: 0, freeText: '', qty: '' }]); requestAnimationFrame(() => document.getElementById(qtyId(line.productId, null))?.focus()); }} />
                    )}
                    {floor ? <p className="col-span-2 text-[13px] font-medium text-[var(--warning-fg)] md:col-span-5">{lowestApplies ? `Below the lowest price, ${exactRupees(line.floorPriceInclusive)}. Only an owner can sell at this rate.` : `Below the lowest price, ${exactRupees(line.floorPriceInclusive)}. Your sale approves it.`}</p> : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside aria-label="Payment" className="mp-panel min-w-0 p-4 sm:p-5 lg:sticky lg:top-4">
          <form ref={sellForm} noValidate onSubmit={(event) => { event.preventDefault(); if (lines.length) void busy.run('sell', sell); }}>
            <PayPanel buyer={buyer} onBuyer={(next) => { setBuyer(next); setError(''); }} known={known} looking={Boolean(mobile) && lookup.loading} noGst={noGst} onNoGst={setNoGst} goods={totals.goods} gst={totals.gst} total={totals.total} rows={rows} onRows={(next) => { setRows(next); setError(''); }} notMine={notMine} ask={today.data?.counterSalesToday?.ask || null} disabled={selling} />
            {shadesAsked ? <div className="mt-4 stack-3 rounded-lg bg-[var(--warning-bg)] p-3"><p role="alert" className="text-sm font-medium text-[var(--warning-fg)]">{shadesAsked}</p><ReasonPicker use="mixed_shades" label="Why both may go" onChange={setShadeReason} disabled={selling} /></div> : null}
            {error ? <p role="alert" className="mt-4 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
            <Button type="submit" className="mt-4 h-auto min-h-12 w-full whitespace-normal text-base font-semibold" loading={selling} disabled={!lines.length}>{lines.length && totals.total > 0 ? `Take ${exactRupees(totals.total)} and hand over` : 'Take payment and hand over'}</Button>
            <p className="mt-2 hidden text-[13px] leading-5 text-[var(--ink-3)] lg:block">Keys: <kbd>F2</kbd> scan, <kbd>F4</kbd> mobile, <kbd>F8</kbd> cash given, <kbd>Ctrl</kbd> + <kbd>Enter</kbd> sell.</p>
            <p className="mt-2 text-[13px] leading-5 text-[var(--ink-3)]">The order, payment, slip and stock are saved together. If one fails, none is saved.</p>
          </form>
        </aside>
      </div>

      {today.error && !today.data ? <QueryErrorBanner error={today.error} onRetry={() => today.refetch()} /> : <TodaySales today={today.data?.counterSalesToday} onChanged={() => void today.refetch().catch(() => undefined)} />}

      <Dialog open={camera} onOpenChange={setCamera}>
        <DialogContent showClose>
          <DialogHeader><DialogTitle>Scan with the camera</DialogTitle><DialogDescription>Hold one label after another in front of the camera. Each is added to the sale. Close this when you are done.</DialogDescription></DialogHeader>
          {camera ? <PhysicalQrScanner compact continuous placeholder="Or type the printed code" feedback={checking > 0 ? 'Checking…' : message || (lines.length ? `${lines.length === 1 ? '1 item' : `${lines.length} items`} on this sale. Last: ${lastAdded || lines[lines.length - 1].name}` : '')} onDetected={scan} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The scanned batches of one item: which they are, what each has free, and how much comes from each. */
function BatchRows({ line, unit, disabled, quantityBox, onRemove, onRest, onAny }: {
  line: CounterLine; unit: string; disabled: boolean; quantityBox: ((row: BatchQty, label: string) => React.ReactNode) | null;
  onRemove: (row: BatchQty) => void; onRest: (row: BatchQty) => void; onAny: () => void;
}) {
  return (
    <div className="col-span-2 min-w-0 stack-2 md:col-span-5">
      <ul className="stack-2" aria-label={`Batches of ${line.name}`}>
        {line.batches.map((row) => {
          const short = shortBy(row);
          const name = row.lotId ? row.text : 'From any batch';
          return (
            <li key={row.lotId || 'any'} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[13px] leading-5">
              <div className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                <p className="font-medium text-[var(--ink-2)]">{name}</p>
                <p className={short ? 'font-semibold text-[var(--danger-fg)]' : 'text-[var(--ink-3)]'}>{row.lotId ? (short ? (row.free > 0 ? `Only ${row.freeText} free in this batch` : 'None free in this batch') : `${row.freeText} free in this batch`) : 'Chosen when you sell, in one shade when possible'}</p>
              </div>
              {quantityBox ? <div className="flex items-center gap-1"><div className="w-28">{quantityBox(row, `Quantity of ${line.name}, ${name}, in ${unit}`)}</div><RemoveButton name={`${name} of ${line.name}`} disabled={disabled} onClick={() => onRemove(row)} /></div> : null}
              {short ? <Button type="button" variant="outline" className="h-auto min-h-11 whitespace-normal" disabled={disabled} onClick={() => onRest(row)}>Take the other {short} {unit} from another batch</Button> : null}
            </li>
          );
        })}
      </ul>
      {line.batches.some((row) => !row.lotId) ? null : <Button type="button" variant="link" className="h-11 px-0" disabled={disabled} onClick={onAny}>Add some from another batch</Button>}
    </div>
  );
}

function RemoveButton({ name, disabled, onClick }: { name: string; disabled: boolean; onClick: () => void }) {
  return <button type="button" disabled={disabled} onClick={onClick} aria-label={`Remove ${name}`} className="grid h-11 w-11 place-items-center rounded-lg text-[var(--ink-3)] hover:bg-[var(--bg-soft)] hover:text-[var(--danger-fg)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]"><Trash2 className="h-4 w-4" aria-hidden="true" /></button>;
}

function SaleDone({ sale, onNew }: { sale: any; onNew: () => void }) {
  return (
    <section role="status" className="flex flex-col gap-4 rounded-r5 border border-[var(--success-border)] bg-[var(--success-bg)] p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-[var(--success-fg)]" aria-hidden="true" />
        <div className="min-w-0">
          <p className="text-lg font-semibold text-[var(--ink)]">{exactRupees(sale.total)} taken, goods handed over</p>
          <p className="mt-0.5 text-sm text-[var(--ink-2)] [overflow-wrap:anywhere]"><Link href={`/dashboard/orders/${sale.id}`} className="font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline">{sale.orderNumber}</Link>, {sale.customer.name}. {sale.payments.map((row: any) => `${modeLabel(row.mode)} ${exactRupees(row.amount)}`).join(' and ')}.</p>
          {sale.earlier || sale.repeated ? <p className="mt-1 text-sm font-medium text-[var(--ink)]">This sale was saved the first time you pressed the button, and nothing was added twice. If you changed something after that, it is not in this sale. Check it against the goods.</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" className="h-11"><a href={salePaper(sale.id)} target="_blank" rel="noreferrer"><Printer className="mr-2 h-4 w-4" aria-hidden="true" />Print receipt and slip</a></Button>
        <Button type="button" className="h-11" onClick={onNew}>New sale</Button>
      </div>
    </section>
  );
}
