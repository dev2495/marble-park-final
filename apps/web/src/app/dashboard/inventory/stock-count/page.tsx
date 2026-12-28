'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useApolloClient, useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { ScanLine, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { Pager } from '@/components/ui/pager';
import { Skeleton } from '@/components/ui/skeleton';
import { ask } from '@/components/ui/ask';
import { DraftBanner } from '@/components/draft-banner';
import { PhysicalQrScanner } from '@/components/physical-qr-scanner';
import { NoAccessState, isAccessRefused } from '@/components/no-access-state';
import { QueryErrorBanner } from '@/components/query-state';
import { SHADE_RIGHTS, isTileProduct } from '@/components/inventory/lot-shade';
import { REASON_CHOICES, ReasonPicker } from '@/components/reasons/reason-picker';
import { useBusyAction } from '@/hooks/use-busy-action';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { newestDraft, useLocalDraft } from '@/hooks/use-local-draft';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { entryPayload, entryProblem, entrySqft, isStone, newSlab, newStoneEntry, splitText, type StoneEntry } from '@/lib/stone';
import { cn } from '@/lib/utils';
import { StockCountExcel } from './stock-count-excel';
import { CountRow, STOCK_COUNT_REASONS, WASTAGE_ID, signed, wastageOf, type CountedLine, type StoneSum } from './count-row';
import { SentCounts, isWaiting } from './sent-counts';
import { serverMessage } from '@/lib/server-errors';

const DATA = gql`
  query StockCountPage($search: String, $locationId: String, $recordId: String) {
    inventoryLots(search: $search, locationId: $locationId, status: "active", take: 500)
    stockLocations(status: "active")
    stockCountSessions(take: 80, recordId: $recordId)
    inventoryPeriodCloses(take: 12)
    me { id role effectivePermissions }
  }
`;
const SHEET = gql`query StoneCountSheet($locationId: String!, $lotIds: [String!]) { stoneCountSheet(locationId: $locationId, lotIds: $lotIds) }`;
const CREATE = gql`mutation CreateStockCountSession($input: StockCountInput!) { createStockCountSession(input: $input) }`;

const BATCHES = gql`query StockCountBatches($lotIds: [String!]!, $locationId: String) { inventoryLots(lotIds: $lotIds, locationId: $locationId, take: 500) }`;
const SCAN = gql`mutation StockCountScan($labelCode: String!, $input: InternalLabelScanInput) { scanInternalLabel(labelCode: $labelCode, input: $input) }`;

/** What was counted at one godown and not sent yet. The batches themselves are read again when it is opened. */
type Draft = { counts: Record<string, string>; stones: Record<string, StoneEntry>; ownReasons: Record<string, string>; notes: string; countType: string; periodKey: string };
const rowsOf = (lots: any[], locationId: string) => lots.flatMap((lot: any) => (lot.balances || []).filter((balance: any) => !locationId || balance.locationId === locationId).map((balance: any) => ({ ...balance, lot, product: lot.product })));
const PAGE_SIZE = 30;
const FILTERS = [['all', 'All'], ['uncounted', 'Not counted'], ['entered', 'Counted'], ['variance', 'Different'], ['shade', 'Shade not written']] as const;
const LINKS = [['Stock overview', '/dashboard/inventory/control'], ['Check stock against movements', '/dashboard/inventory/reconciliation'], ['Stock movements', '/dashboard/inventory/ledger'], ['Opening stock and month close', '/dashboard/inventory/opening-stock'], ['Transfers', '/dashboard/inventory/transfers'], ['Returns', '/dashboard/returns']] as const;
const selectClass = 'h-11 w-full rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]';
const batches = (count: number) => `${count} ${count === 1 ? 'batch' : 'batches'}`;
const errorText = (caught: any) => serverMessage(caught, 'Could not send the count. Try again.');

export default function StockCountPage() {
  const [view, setView] = useState<'count' | 'sent'>('count');
  const [search, setSearch] = useState('');
  const term = useDebouncedValue(search.trim(), 250);
  const [locationId, setLocationId] = useState('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [stones, setStones] = useState<Record<string, StoneEntry>>({});
  // The rows already counted stay in the count while the search shows others.
  const [kept, setKept] = useState<Record<string, any>>({});
  const [notes, setNotes] = useState('');
  // Why each differing batch differs. A batch without its own reason uses the one given for all.
  const [ownReasons, setOwnReasons] = useState<Record<string, string>>({});
  const [sharedReason, setSharedReason] = useState('');
  const [round, setRound] = useState(0);
  const [countType, setCountType] = useState('cycle');
  const [periodKey, setPeriodKey] = useState('');
  const [filter, setFilter] = useState<string>('all');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState('');
  const [recordId, setRecordId] = useState('');
  const [sent, setSent] = useState('');
  const [sendError, setSendError] = useState('');
  const busy = useBusyAction();
  useEffect(() => { const id = new URLSearchParams(window.location.search).get('recordId') || ''; if (id) { setRecordId(id); setSelectedId(id); setView('sent'); } }, []);

  const { data, loading, error, refetch } = useQuery(DATA, { variables: { recordId: recordId || undefined, search: term || undefined, locationId: locationId || undefined }, fetchPolicy: 'cache-and-network' });
  const [create] = useMutation(CREATE);
  const reasons = useQuery(REASON_CHOICES, { variables: { use: STOCK_COUNT_REASONS }, errorPolicy: 'all' });
  const wastageLabel: string = (reasons.data?.reasonChoices || []).find((row: any) => row.id === WASTAGE_ID)?.label || '';

  const locations = useMemo<any[]>(() => data?.stockLocations || [], [data?.stockLocations]);
  const location = useMemo(() => locations.find((row) => row.id === locationId) || locations.find((row) => row.defaultStockScope) || locations[0], [locationId, locations]);
  const myId: string = data?.me?.id || '';
  // Open on the godown whose count was not finished, so its saved count is offered.
  useEffect(() => {
    if (locationId || !location?.id || !myId) return;
    const unfinished = newestDraft(`stock-count:${myId}:`);
    setLocationId(locations.some((row) => row.id === unfinished) ? unfinished : location.id);
  }, [location?.id, locationId, locations, myId]);
  const rows = useMemo<any[]>(() => rowsOf(data?.inventoryLots || [], locationId), [data?.inventoryLots, locationId]);
  const byLot = useMemo(() => ({ ...kept, ...Object.fromEntries(rows.map((row) => [row.lotId, row])) }), [kept, rows]);
  const sessions = useMemo<any[]>(() => data?.stockCountSessions || [], [data?.stockCountSessions]);
  const waiting = sessions.filter(isWaiting).length;
  const lastClose = data?.inventoryPeriodCloses?.[0];

  const stoneIds = useMemo(() => Array.from(new Set([...rows.filter((row) => isStone(row.product)).map((row) => row.lotId), ...Object.keys(stones)])).sort(), [rows, stones]);
  const sheet = useQuery(SHEET, { variables: { locationId, lotIds: stoneIds }, skip: !locationId || !stoneIds.length, fetchPolicy: 'cache-and-network' });
  const sheetData = sheet.data?.stoneCountSheet;
  const sums = useMemo(() => new Map<string, StoneSum>((sheetData?.rows || []).map((row: StoneSum) => [row.lotId, row])), [sheetData]);
  const limit = Number(sheetData?.limit ?? 5);

  // Every batch counted so far, on screen or not.
  const lines = useMemo(() => {
    const out = new Map<string, CountedLine>();
    for (const [lotId, value] of Object.entries(counts)) {
      const row = byLot[lotId];
      if (value === '' || !row) continue;
      const counted = Number(value);
      out.set(lotId, { counted, variance: counted - Number(row.onHand || 0), problem: Number.isInteger(counted) && counted >= 0 ? '' : 'Enter a whole number, zero or more.' });
    }
    for (const [lotId, entry] of Object.entries(stones)) {
      const row = byLot[lotId];
      // An open batch with nothing typed yet is not counted.
      if (!row || (entry.mode === 'total' ? entry.total === '' : entry.slabs.every((slab) => !slab.length && !slab.width))) continue;
      const counted = entrySqft(entry);
      const problem = entry.mode === 'total' && Number(entry.total) === 0 ? '' : entryProblem(entry);
      out.set(lotId, { counted, variance: Math.round((counted - Number(row.onHand || 0)) * 100) / 100, problem: problem ? `${problem[0].toUpperCase()}${problem.slice(1)}` : '' });
    }
    return out;
  }, [byLot, counts, stones]);
  // Cutting wastage never explains a batch that has more than expected, chosen here or for all.
  const fits = (lotId: string, reason: string | undefined) => (reason && wastageLabel && reason.startsWith(wastageLabel) && (lines.get(lotId)?.variance || 0) > 0 ? undefined : reason);
  const ownOf = (lotId: string) => fits(lotId, ownReasons[lotId]);
  const reasonOf = (lotId: string) => (lines.get(lotId)?.variance ? ownOf(lotId) ?? fits(lotId, sharedReason) ?? '' : '');
  const counted = Array.from(lines.entries());
  const different = counted.filter(([, line]) => line.variance);
  const broken = counted.filter(([, line]) => line.problem).length;
  const noReason = different.filter(([lotId, line]) => !line.problem && !reasonOf(lotId)).length;
  const over = different.filter(([lotId, line]) => isStone(byLot[lotId].product) && line.variance < 0 && wastageOf(sums.get(lotId)?.used || 0, -line.variance + (sums.get(lotId)?.lost || 0)) > limit);
  const gap = (stone: boolean) => Math.round(different.filter(([lotId]) => isStone(byLot[lotId].product) === stone).reduce((total, [, line]) => total + Math.abs(line.variance), 0) * 100) / 100;

  // ---- saved on this device, for this person and godown
  const client = useApolloClient();
  const draftValue = useMemo<Draft>(() => ({ counts, stones, ownReasons, notes, countType, periodKey }), [counts, stones, ownReasons, notes, countType, periodKey]);
  const draft = useLocalDraft<Draft>(`stock-count:${myId}:${locationId}`, draftValue, { enabled: Boolean(myId && locationId && counted.length) });
  // While an older count waits for a choice, the new one is not saved yet, so the warning says so.
  useUnsavedChanges(counted.length > 0, draft.restored ? 'This count is not sent yet. Leave and lose it?' : 'This count is not sent yet. It stays saved on this device for you to finish later.');
  const restore = () => busy.run('restore', async () => {
    const saved = draft.restored;
    if (!saved) return;
    setSendError('');
    try {
      const lotIds = Object.keys({ ...saved.counts, ...saved.stones });
      const found: Record<string, any> = {};
      for (let at = 0; at < lotIds.length; at += 500) {
        const lots = (await client.query({ query: BATCHES, variables: { lotIds: lotIds.slice(at, at + 500), locationId }, fetchPolicy: 'network-only' })).data?.inventoryLots || [];
        for (const row of rowsOf(lots, locationId)) if (row.lot.status === 'active') found[row.lotId] = row;
      }
      const here = <T,>(values: Record<string, T>) => Object.fromEntries(Object.entries(values || {}).filter(([lotId]) => found[lotId]));
      // Counted since the page opened wins over the older draft.
      setKept((current) => ({ ...found, ...current }));
      setCounts((current) => ({ ...here(saved.counts), ...current }));
      setStones((current) => ({ ...Object.fromEntries(Object.entries(here(saved.stones)).map(([lotId, entry]) => [lotId, { ...entry, slabs: entry.slabs.map((slab) => newSlab(slab.length, slab.width)) }])), ...current }));
      setOwnReasons((current) => ({ ...here(saved.ownReasons), ...current }));
      setNotes((current) => current || saved.notes || ''); setCountType(saved.countType || 'cycle'); setPeriodKey(saved.periodKey || '');
      setFilter('entered'); setPage(1);
      draft.dismissRestored();
      const gone = lotIds.length - Object.keys(found).length;
      if (gone) setSendError(`${batches(gone)} from the saved count ${gone === 1 ? 'is' : 'are'} no longer at this godown, so ${gone === 1 ? 'it was' : 'they were'} left out.`);
    } catch (caught) { setSendError(errorText(caught)); }
  });

  // ---- scan a label to find its batch, one after another
  const [scanOpen, setScanOpen] = useState(false);
  const [scanNote, setScanNote] = useState('');
  const [scanLabel, scanState] = useMutation(SCAN);
  const jumpTo = useRef('');
  async function onScan(code: string) {
    setScanNote('');
    try {
      const reply = (await scanLabel({ variables: { labelCode: code, input: { action: 'stock_count', locationId, metadata: { surface: 'stock_count' } } } })).data?.scanInternalLabel;
      const label = reply?.label;
      if (reply?.result !== 'success' || !label?.product) { setScanNote(reply?.message || 'This label is not known.'); return; }
      // A label without a batch still finds the item.
      if (!label.lot) { setFilter('all'); setPage(1); setSearch(label.product.internalCode || label.product.sku); setScanNote(`${label.product.name}: this label has no batch. Choose the batch below.`); return; }
      if (!(label.lot.balances || []).some((row: any) => row.locationId === locationId)) { setScanNote(`${label.product.name}, batch ${label.lot.lotNumber}, is not at ${location?.name} in the system.`); return; }
      jumpTo.current = label.lot.id;
      setFilter('all'); setPage(1); setSearch(label.lot.lotNumber);
      setScanNote(`${label.product.name}, batch ${label.lot.lotNumber}. Enter the count below.`);
    } catch (caught) { setScanNote(errorText(caught)); }
  }

  const shown = rows.filter((row) => {
    const line = lines.get(row.lotId);
    if (filter === 'uncounted') return !line;
    if (filter === 'entered') return Boolean(line);
    if (filter === 'variance') return Boolean(line?.variance);
    if (filter === 'shade') return isTileProduct(row.product) && !row.lot?.shade && !row.lot?.shadeNotMarked;
    return true;
  });
  const pageCount = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  // The scanned batch is on screen now: its quantity box is ready to type in.
  const jumpShown = Boolean(jumpTo.current) && shown.some((row) => row.lotId === jumpTo.current);
  useEffect(() => {
    if (!jumpShown) return;
    const box = document.getElementById(`count-${jumpTo.current}`);
    jumpTo.current = '';
    box?.focus(); box?.scrollIntoView({ block: 'center' });
  }, [jumpShown, shown.length, term]);
  const at = Math.min(page, pageCount);
  const permissions: string[] = data?.me?.effectivePermissions || [];
  const canCount = permissions.includes('stock_counts.manage');
  const canWriteShade = SHADE_RIGHTS.some((right) => permissions.includes(right));

  const keep = (row: any) => setKept((current) => ({ ...current, [row.lotId]: row }));
  const forget = (lotId: string) => setOwnReasons((current) => { const next = { ...current }; delete next[lotId]; return next; });
  const clear = () => { setCounts({}); setStones({}); setKept({}); setOwnReasons({}); setSharedReason(''); setNotes(''); setRound((value) => value + 1); setPage(1); };
  const changeLocation = async (next: string) => {
    if (counted.length && !(await ask({ title: `Leave the count at ${location?.name}?`, description: draft.restored ? `${batches(counted.length)} counted here will be lost. The older saved count stays.` : `${batches(counted.length)} counted here ${counted.length === 1 ? 'stays' : 'stay'} saved on this device. Come back to this godown to finish.`, confirmLabel: 'Change godown', cancelLabel: 'Stay here' }))) return;
    clear(); setScanNote(''); setLocationId(next);
  };
  const fromExcel = (next: Record<string, string>) => {
    const stone: Record<string, StoneEntry> = {}; const plain: Record<string, string> = {}; const found: Record<string, any> = {};
    for (const [lotId, value] of Object.entries(next)) {
      const row = byLot[lotId];
      if (!row) continue;
      found[lotId] = row;
      if (isStone(row.product)) stone[lotId] = newStoneEntry(Number(value)); else plain[lotId] = value;
    }
    setKept((current) => ({ ...current, ...found })); setCounts((current) => ({ ...current, ...plain })); setStones((current) => ({ ...current, ...stone }));
    setFilter('entered'); setPage(1);
  };
  const blocked = !counted.length ? 'Enter what you counted first.' : broken ? `${batches(broken)} ${broken === 1 ? 'needs' : 'need'} fixing.` : noReason ? `${batches(noReason)} ${noReason === 1 ? 'differs and needs' : 'differ and need'} a reason.` : countType !== 'cycle' && !periodKey.trim() ? `Write which ${countType === 'monthly' ? 'month' : 'year'} this count is for.` : '';
  const send = () => busy.run('send', async () => {
    if (blocked) return;
    setSendError(''); setSent('');
    const input = counted.map(([lotId, line]) => {
      const row = byLot[lotId];
      const entry = stones[lotId];
      const slabs = entry?.mode === 'slabs' ? entryPayload(entry) : {};
      return { productId: row.product.id, lotId, locationId: row.locationId, countedQuantity: line.counted, ...slabs, reason: reasonOf(lotId) };
    });
    try {
      const result = await create({ variables: { input: { scope: 'lot_location', countType, periodKey: periodKey.trim() || undefined, effectiveAt: new Date().toISOString(), device: 'web', locationId: location?.id, notes, submit: true, lines: JSON.stringify(input) } } });
      const session = result.data?.createStockCountSession;
      if (!draft.restored) draft.clear();
      clear(); setSelectedId(session?.id || ''); setSent(`${session?.countNumber || 'The count'} is sent. Stock changes when it is approved.`); setView('sent');
      await Promise.all([refetch(), sheet.refetch().catch(() => undefined)]);
    } catch (caught) { setSendError(errorText(caught)); }
  });

  if (error && isAccessRefused(error) && !data) return <NoAccessState area="stock counts" pageTitle="Count stock" />;
  if (data && !canCount) return <NoAccessState area="stock counts" pageTitle="Count stock" />;
  return (
    <div className="stack-5 pb-10">
      <PageHeader title="Count stock" description="Count what is really there and give a reason for each difference. Stock changes only when the count is approved." />
      {error && data ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="What to show" className="flex flex-wrap gap-2">
          {([['count', 'New count'], ['sent', waiting ? `Sent counts, ${waiting} waiting` : 'Sent counts']] as const).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={view === value} onClick={() => setView(value)} className={cn('min-h-11 rounded-lg border px-4 text-sm font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]', view === value ? 'border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]' : 'border-[var(--input-border)] bg-[var(--surface)] text-[var(--ink-2)]')}>{label}</button>
          ))}
        </div>
        {lastClose ? <p className="text-[13px] text-[var(--ink-4)]">Last closed: {lastClose.periodKey}</p> : null}
      </div>
      {sent ? <p role="status" className="rounded-lg bg-[var(--success-bg)] px-4 py-3 text-sm font-medium text-[var(--success-fg)]">{sent}</p> : null}

      {error && !data ? <div className="mp-panel"><EmptyState title="Could not load the stock" description="Check your connection and try again." action={<Button variant="outline" onClick={() => refetch()}>Try again</Button>} /></div>
        : loading && !data ? <div className="stack-3" role="status" aria-label="Loading"><Skeleton className="h-28 w-full" /><Skeleton className="h-96 w-full" /></div>
        : view === 'sent' ? <SentCounts sessions={sessions} selectedId={selectedId} onSelect={(id) => { setSelectedId(id); setSent(''); }} isOwner={['owner', 'admin'].includes(data?.me?.role)} onChanged={() => refetch()} />
        : (
          <>
            {draft.restored ? <DraftBanner what={`A count at ${location?.name} is not sent yet: ${batches(Object.keys({ ...draft.restored.counts, ...draft.restored.stones }).length)}.`} savedAt={draft.savedAt} busy={busy.isBusy('restore')} onRestore={restore} onDiscard={draft.clear} /> : null}
            <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
              <section className="mp-panel overflow-hidden" aria-label="Batches to count">
                <div className="stack-4 border-b border-[var(--line)] p-4 sm:p-5">
                  <div className="grid gap-4 sm:grid-cols-3">
                    <Field label="Godown"><select className={selectClass} value={location?.id || ''} onChange={(event) => void changeLocation(event.target.value)}>{locations.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
                    <Field label="Kind of count"><select className={selectClass} value={countType} onChange={(event) => { setCountType(event.target.value); if (event.target.value === 'cycle') setPeriodKey(''); }}><option value="cycle">Spot count</option><option value="monthly">Month-end count</option><option value="year_end">Year-end count</option></select></Field>
                    {countType !== 'cycle' ? <Field label={countType === 'monthly' ? 'Month' : 'Year'} required><Input className="h-11" value={periodKey} onChange={(event) => setPeriodKey(event.target.value)} placeholder={countType === 'year_end' ? '2026-27' : '2026-08'} /></Field> : null}
                  </div>
                  <div className="flex gap-2">
                    <label className="relative block min-w-0 flex-1"><span className="sr-only">Search the batches</span><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" /><Input type="search" className="h-11 pl-10" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Item, code, batch or receipt number" /></label>
                    <Button type="button" variant="outline" className="h-11 shrink-0" aria-expanded={scanOpen} onClick={() => { setScanOpen((open) => !open); setScanNote(''); }}><ScanLine className="mr-2 h-4 w-4" aria-hidden="true" />{scanOpen ? 'Close scan' : 'Scan'}</Button>
                  </div>
                  {scanOpen ? <div className="rounded-lg border border-[var(--line)] bg-[var(--surface-2)] p-3"><PhysicalQrScanner compact continuous busy={scanState.loading} onDetected={onScan} feedback={scanNote} placeholder="Scan the label on the box, or type its code" />{scanNote ? <p role="status" className="mt-2 text-sm font-medium text-[var(--ink-2)]">{scanNote}</p> : null}</div> : null}
                  <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
                    {FILTERS.map(([value, label]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => { setFilter(value); setPage(1); }} className={cn('min-h-11 rounded-full border px-3.5 text-[13px] font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]', filter === value ? 'border-[var(--brand-600)] bg-[var(--brand-50)] text-[var(--brand-700)]' : 'border-[var(--line)] text-[var(--ink-3)] hover:bg-[var(--bg-soft)]')}>{label}</button>)}
                  </div>
                </div>
                {sheet.error ? <div className="p-4"><QueryErrorBanner error={sheet.error} onRetry={() => sheet.refetch()} /></div> : null}
                {shown.length ? (
                  <ul className="divide-y divide-[var(--line)]">
                    {shown.slice((at - 1) * PAGE_SIZE, at * PAGE_SIZE).map((row) => (
                      <CountRow
                        key={`${row.lotId}:${row.locationId}:${round}`} row={row} line={lines.get(row.lotId)} value={counts[row.lotId]} entry={stones[row.lotId]} sum={sums.get(row.lotId)} limit={limit}
                        onValue={(value) => { keep(row); setCounts((current) => ({ ...current, [row.lotId]: value })); }}
                        onEntry={(entry) => { keep(row); if (!entry) forget(row.lotId); setStones((current) => { const next = { ...current }; if (entry) next[row.lotId] = entry; else delete next[row.lotId]; return next; }); }}
                        ownReason={ownOf(row.lotId)} sharedReason={fits(row.lotId, sharedReason) || ''} onReason={(reason) => setOwnReasons((current) => ({ ...current, [row.lotId]: reason }))}
                        wastageLabel={wastageLabel} canWriteShade={canWriteShade} onShadeSaved={() => refetch()}
                      />
                    ))}
                  </ul>
                ) : <EmptyState title={term || filter !== 'all' ? 'Nothing matches' : 'No stock at this godown'} description={term || filter !== 'all' ? 'Clear the search or show all batches.' : 'Choose another godown, or receive stock first.'} action={term || filter !== 'all' ? <Button variant="outline" onClick={() => { setSearch(''); setFilter('all'); }}>Show all</Button> : undefined} />}
                {shown.length > PAGE_SIZE ? <Pager className="border-t border-[var(--line)] p-3" page={at} pageSize={PAGE_SIZE} total={shown.length} itemLabel="batches" onPageChange={setPage} /> : null}
                {rows.length >= 500 ? <p className="border-t border-[var(--line)] px-5 py-3 text-[13px] text-[var(--ink-4)]">Only the first 500 batches are listed. Search to find the others.</p> : null}
              </section>

              <section className="mp-panel stack-4 p-4 sm:p-5 xl:sticky xl:top-4" aria-labelledby="your-count">
                <div>
                  <h2 id="your-count" className="text-lg font-semibold text-[var(--ink)]">Your count</h2>
                  <p className="mt-0.5 text-sm text-[var(--ink-3)]" aria-live="polite">{counted.length ? <>{batches(counted.length)} counted, {counted.length - different.length} {counted.length - different.length === 1 ? 'matches' : 'match'}, {different.length} {different.length === 1 ? 'differs' : 'differ'}{different.length ? ` by ${splitText(gap(false), gap(true))}` : ''}.</> : 'Nothing counted yet. Start with any batch in the list.'}</p>
                </div>
                {different.length ? (
                  <ul className="max-h-56 divide-y divide-[var(--line)] overflow-y-auto border-y border-[var(--line)]">
                    {different.map(([lotId, line]) => <li key={lotId} className="flex items-start justify-between gap-3 py-2 text-sm"><span className="min-w-0"><span className="block break-words font-medium text-[var(--ink)]">{byLot[lotId].product?.name}</span><span className="block text-[13px] text-[var(--ink-4)]">Batch {byLot[lotId].lot?.lotNumber}{reasonOf(lotId) ? `, ${reasonOf(lotId)}` : ''}</span></span><b className="shrink-0 tabular-nums text-[var(--warning-fg)]">{signed(line.variance, byLot[lotId].product)}</b></li>)}
                  </ul>
                ) : null}
                {different.length > 1 ? (
                  <div>
                    <ReasonPicker key={round} use={STOCK_COUNT_REASONS} label={`Same reason for all ${different.length} differences`} required={false} onChange={setSharedReason} />
                    <p className="mt-2 text-[13px] text-[var(--ink-4)]">A batch with its own reason keeps it.</p>
                  </div>
                ) : null}
                {over.length ? <p className="rounded-lg bg-[var(--warning-bg)] px-4 py-3 text-sm font-medium text-[var(--warning-fg)]">{over.length === 1 ? `${byLot[over[0][0]].product?.name} is` : `${over.length} stone batches are`} above the {limit}% wastage limit. You can send this count, but only the owner or an admin can approve it.</p> : null}
                <Field label="Note (if needed)"><textarea value={notes} maxLength={1000} onChange={(event) => setNotes(event.target.value)} className="min-h-20 w-full rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--ink)]" /></Field>
                {sendError ? <p role="alert" className="rounded-lg bg-[var(--danger-bg)] px-4 py-3 text-sm font-medium text-[var(--danger-fg)]">{sendError}</p> : null}
                <Button className="h-11 w-full" loading={busy.isBusy('send')} disabled={Boolean(blocked)} onClick={send}>{counted.length ? `Send ${batches(counted.length)} for approval` : 'Send for approval'}</Button>
                {blocked && counted.length ? <p className="text-[13px] font-medium text-[var(--warning-fg)]">{blocked}</p> : null}
              </section>
            </div>
            <StockCountExcel locationId={location?.id || ''} locationName={location?.name || ''} search={term} loadedLotIds={new Set(Object.keys(byLot))} onApply={fromExcel} />
          </>
        )}
      <nav aria-label="Other stock pages" className="flex flex-wrap gap-x-5 gap-y-1 border-t border-[var(--line)] pt-3">{LINKS.map(([label, href]) => <Link key={href} href={href} className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--brand-700)] underline-offset-2 hover:underline">{label}</Link>)}</nav>
    </div>
  );
}
