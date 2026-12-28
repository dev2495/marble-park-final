'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { gql } from '@/lib/gql';
import { useApolloClient, useMutation } from '@apollo/client/react';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useQuery } from '@/hooks/use-query';
import { BellRing, CheckCircle2, Download, Loader2, Save } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { QueryErrorBanner } from '@/components/query-state';
import { isStone, sqftText } from '@/lib/stone';
import { cn } from '@/lib/utils';
import { useBusyAction } from '@/hooks/use-busy-action';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { ScrollTable } from '@/components/dashboard/scroll-table';
import { sheetCell } from '@/lib/csv';

const ME = gql`
  query StockAlertPolicyMe {
    me { id role }
  }
`;

const POLICIES = gql`
  query StockAlertPolicies($search: String, $category: String, $brand: String, $alertState: String, $cursor: String, $take: Int) {
    stockAlertPolicies(search: $search, category: $category, brand: $brand, alertState: $alertState, cursor: $cursor, take: $take)
  }
`;

const FILTERS = gql`
  query StockAlertPolicyFilters {
    productCategories
    productBrands
  }
`;

const UPDATE_ONE = gql`
  mutation UpdateStockAlertPolicy($id: ID!, $input: UpdateInventoryInput!) {
    updateInventory(id: $id, input: $input) {
      id
      available
      lowStockThreshold
      criticalStockThreshold
      alertState
      isLowStock
      product { id sku name brand category baseUom }
    }
  }
`;

const BULK_UPDATE = gql`
  mutation BulkUpdateStockAlertPolicies($input: [StockAlertPolicyRowInput!]!) {
    bulkUpdateStockAlertPolicies(input: $input)
  }
`;

const ALERT_CHIPS = [
  { value: '', label: 'All' },
  { value: 'warning', label: 'Warning' },
  { value: 'critical', label: 'Critical' },
  { value: 'healthy', label: 'Healthy' },
  { value: 'off', label: 'Alerts off' },
] as const;

function qty(value: number) {
  return Math.round(Number(value || 0)).toLocaleString('en-IN');
}

function badgeClass(state: string) {
  if (state === 'critical') return 'bg-[var(--crit-50,#fef2f2)] text-[var(--crit-700,#b91c1c)]';
  if (state === 'warning') return 'bg-[var(--warn-50,#fffbeb)] text-[var(--warn-700,#b45309)]';
  if (state === 'healthy') return 'bg-[var(--ok-50,#ecfdf5)] text-[var(--ok-700,#047857)]';
  return 'bg-[#f4f4f5] text-[#52525b]';
}

function badgeLabel(state: string) {
  if (state === 'critical') return 'Critical';
  if (state === 'warning') return 'Warning';
  if (state === 'healthy') return 'Healthy';
  return 'Off';
}

/** Stone levels are sq ft with two decimals; every other item counts whole units. */
function parseThreshold(value: string, row?: any) {
  const level = Math.max(0, Number(value || 0) || 0);
  return isStone(row?.product) ? Math.round(level * 100) / 100 : Math.trunc(level);
}

type Draft = { warning: string; critical: string };

function draftFromRow(row: any): Draft {
  return {
    warning: String(row.lowStockThreshold ?? 0),
    critical: String(row.criticalStockThreshold ?? 0),
  };
}

function isDirty(row: any, draft?: Draft) {
  if (!draft) return false;
  return parseThreshold(draft.warning, row) !== Number(row.lowStockThreshold ?? 0)
    || parseThreshold(draft.critical, row) !== Number(row.criticalStockThreshold ?? 0);
}

function rowError(draft?: Draft, row?: any) {
  if (!draft) return '';
  const warning = parseThreshold(draft.warning, row);
  const critical = parseThreshold(draft.critical, row);
  if (critical > 0 && warning > 0 && critical > warning) {
    return 'Critical must be ≤ warning';
  }
  return '';
}

export default function StockAlertPolicyPage() {
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [brand, setBrand] = useState('');
  const [alertState, setAlertState] = useState('');
  const [cursor, setCursor] = useState('');
  // The cursor after the last page loaded. Apollo's fetchMore kept page one's cursor, so every
  // "Load more" after the first asked for page two again (Dec 2026).
  const [moreCursor, setMoreCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const apollo = useApolloClient();
  const [rows, setRows] = useState<any[]>([]);
  const [listReset, setListReset] = useState(0);
  const listVersion = useRef(0); // raised whenever the list starts again, so a late "Load more" answer is dropped
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [bulkWarning, setBulkWarning] = useState('5');
  const [bulkCritical, setBulkCritical] = useState('2');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [flashSku, setFlashSku] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const deferredSearch = useDebouncedValue(search.trim(), 300);

  const { data: meData, loading: meLoading } = useQuery(ME);
  const role = meData?.me?.role || '';
  const allowed = role === 'admin' || role === 'owner';

  useEffect(() => {
    try {
      const sku = new URLSearchParams(window.location.search).get('sku');
      if (sku) {
        setSearch(sku);
        setFlashSku(sku);
      }
    } catch { /* ignore */ }
  }, []);

  const { data, loading, error, refetch } = useQuery(POLICIES, {
    skip: !allowed,
    variables: {
      search: deferredSearch || undefined,
      category: category || undefined,
      brand: brand || undefined,
      alertState: alertState || undefined,
      take: 50,
    },
    fetchPolicy: 'cache-and-network',
    notifyOnNetworkStatusChange: true,
  });
  const { data: filterData } = useQuery(FILTERS, { skip: !allowed });
  const { run: runBusy } = useBusyAction();
  const [updateOne] = useMutation(UPDATE_ONE);
  const [bulkUpdate, { loading: bulkSaving }] = useMutation(BULK_UPDATE);

  const payload = data?.stockAlertPolicies || { items: [], summary: {}, nextCursor: null };
  useUnsavedChanges(rows.some((row: any) => isDirty(row, drafts[row.id])), 'Some alert levels are changed but not saved. Leave without saving?');
  const summary = payload.summary || {};
  const categories = useMemo<string[]>(() => (filterData?.productCategories || []).filter(Boolean).sort(), [filterData?.productCategories]);
  const brands = useMemo<string[]>(() => (filterData?.productBrands || []).filter(Boolean).sort(), [filterData?.productBrands]);

  useEffect(() => {
    if (meLoading) return;
    if (meData?.me && !allowed) router.replace('/dashboard/inventory');
  }, [meLoading, meData, allowed, router]);

  // Only a real answer fills the list. A stand-in list made on every draw kept this running for ever
  // while loading or after an error. `listReset` refills it when a filter ends up where it was.
  const loadedItems: any[] | undefined = data?.stockAlertPolicies?.items;
  useEffect(() => {
    if (!cursor && !loading && loadedItems) {
      const items = loadedItems;
      setRows(items);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const row of items) {
          if (!next[row.id] || !isDirty(row, next[row.id])) next[row.id] = draftFromRow(row);
        }
        return next;
      });
    }
  }, [loadedItems, cursor, loading, listReset]);

  const selectedIds = Object.keys(selected).filter((id) => selected[id]);
  const allSelected = rows.length > 0 && rows.every((row) => selected[row.id]);
  const dirtyCount = rows.filter((row) => isDirty(row, drafts[row.id])).length;

  const resetPage = (fn: () => void) => {
    setCursor('');
    setRows([]);
    setListReset((count) => count + 1);
      listVersion.current += 1;
    setSelected({});
    setStatusMessage('');
    setActionError('');
    fn();
  };

  const loadMore = async () => {
    const after = cursor ? moreCursor : payload.nextCursor;
    if (!after || loading || loadingMore) return;
    setLoadingMore(true);
    const version = listVersion.current;
    let result: any;
    try {
      result = await apollo.query({ query: POLICIES, variables: { search: deferredSearch || undefined, category: category || undefined, brand: brand || undefined, alertState: alertState || undefined, take: 50, cursor: after }, fetchPolicy: 'no-cache' });
    } catch (failure: any) {
      if (version === listVersion.current) setActionError(String(failure?.message || 'More items could not be loaded'));
      setLoadingMore(false);
      return;
    }
    setLoadingMore(false);
    if (version !== listVersion.current) return;
    const nextRows = result.data?.stockAlertPolicies?.items || [];
    setMoreCursor(result.data?.stockAlertPolicies?.nextCursor || null);
    setRows((current) => {
      const merged = [...current];
      for (const row of nextRows) {
        if (!merged.some((existing) => existing.id === row.id)) merged.push(row);
      }
      return merged;
    });
    setDrafts((prev) => {
      const next = { ...prev };
      for (const row of nextRows) {
        if (!next[row.id]) next[row.id] = draftFromRow(row);
      }
      return next;
    });
    setCursor(after);
  };
  const nextPageCursor = cursor ? moreCursor : payload.nextCursor;

  const saveRow = (row: any) => runBusy(`row:${row.id}`, () => saveRowInner(row));
  const saveRowInner = async (row: any) => {
    const draft = drafts[row.id] || draftFromRow(row);
    const validation = rowError(draft, row);
    if (validation) {
      setActionError(`${row.product?.sku || 'SKU'}: ${validation}`);
      return;
    }
    setSavingId(row.id);
    setActionError('');
    setStatusMessage('');
    try {
      const result = await updateOne({
        variables: {
          id: row.id,
          input: {
            lowStockThreshold: parseThreshold(draft.warning, row),
            criticalStockThreshold: parseThreshold(draft.critical, row),
          },
        },
      });
      const updated = result.data?.updateInventory;
      if (updated) {
        setRows((current) => current.map((item) => (item.id === row.id ? { ...item, ...updated } : item)));
        setDrafts((prev) => ({ ...prev, [row.id]: draftFromRow(updated) }));
      }
      setStatusMessage(`Saved alert levels for ${updated?.product?.sku || row.product?.sku || 'SKU'}.`);
      await refetch();
    } catch (err: any) {
      setActionError(err?.message || 'Could not save this SKU policy.');
    } finally {
      setSavingId(null);
    }
  };

  const saveSelected = () => runBusy('save-selected', saveSelectedInner);
  const saveSelectedInner = async () => {
    if (!selectedIds.length) return;
    for (const id of selectedIds) {
      const err = rowError(drafts[id], rows.find((item) => item.id === id));
      if (err) {
        setActionError(err);
        return;
      }
    }
    const input = selectedIds.map((id) => {
      const row = rows.find((item) => item.id === id);
      const draft = drafts[id] || draftFromRow(row || {});
      return {
        balanceId: id,
        lowStockThreshold: parseThreshold(draft.warning, row),
        criticalStockThreshold: parseThreshold(draft.critical, row),
      };
    });
    setActionError('');
    setStatusMessage('');
    try {
      await bulkUpdate({ variables: { input } });
      setCursor('');
      setRows([]);
      setListReset((count) => count + 1);
      listVersion.current += 1;
      setSelected({});
      setStatusMessage(`Saved ${input.length} selected SKU polic${input.length === 1 ? 'y' : 'ies'}.`);
      await refetch();
    } catch (err: any) {
      setActionError(err?.message || 'Bulk save failed.');
    }
  };

  const applyBulk = () => runBusy('apply-bulk', applyBulkInner);
  const applyBulkInner = async () => {
    if (!selectedIds.length) return;
    const warning = parseThreshold(bulkWarning);
    const critical = parseThreshold(bulkCritical);
    if (critical > 0 && warning > 0 && critical > warning) {
      setActionError('Bulk critical must be less than or equal to warning.');
      return;
    }
    setDrafts((prev) => {
      const next = { ...prev };
      for (const id of selectedIds) next[id] = { warning: String(warning), critical: String(critical) };
      return next;
    });
    setActionError('');
    setStatusMessage('');
    try {
      await bulkUpdate({
        variables: {
          input: selectedIds.map((id) => ({
            balanceId: id,
            lowStockThreshold: warning,
            criticalStockThreshold: critical,
          })),
        },
      });
      setCursor('');
      setRows([]);
      setListReset((count) => count + 1);
      listVersion.current += 1;
      setSelected({});
      setStatusMessage(`Applied warning ${warning} / critical ${critical} to ${selectedIds.length} SKU(s).`);
      await refetch();
    } catch (err: any) {
      setActionError(err?.message || 'Bulk apply failed.');
    }
  };

  const exportCsv = () => {
    const csv = [
      ['SKU', 'Product', 'Brand', 'Category', 'Available', 'Warning', 'Critical', 'Status'],
      ...rows.map((row) => {
        const draft = drafts[row.id] || draftFromRow(row);
        return [
          row.product?.sku,
          row.product?.name,
          row.product?.brand,
          row.product?.category,
          isStone(row.product) ? sqftText(row.available) : row.available,
          draft.warning,
          draft.critical,
          row.alertState,
        ];
      }),
    ].map((line) => line.map(sheetCell).join(',')).join('\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    link.download = 'marble-park-stock-alert-policy.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  };

  if (meLoading || (meData?.me && !allowed)) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center text-sm font-semibold text-[var(--ink-4)]">
        {meLoading ? 'Checking access…' : 'Redirecting…'}
      </div>
    );
  }

  return (
    <div className="stack-5 pb-10">
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {actionError ? <QueryErrorBanner error={new Error(actionError)} /> : null}
      {statusMessage ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800">
          <CheckCircle2 className="mr-2 inline h-4 w-4" />
          {statusMessage}
        </div>
      ) : null}

      <section className="mp-page-header">
        <div className="contents">
          <div className="min-w-0">
            <p className="mp-eyebrow">Stock · Alert policy</p>
            <h1 className="mp-page-title">
              Set warning &amp; critical levels for every SKU.
            </h1>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-[var(--ink-3)]">
              Owner and admin only. Warning fires when available stock is close to empty; critical fires on breach.
              Inventory managers still receive bell alerts so they can reorder.
            </p>
          </div>
          <Link href="/dashboard/inventory" className="text-sm font-semibold text-[var(--brand-700)] hover:underline">
            Back to inventory →
          </Link>
        </div>

        <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            ['SKUs tracked', summary.tracked, 'text-[var(--ink)]'],
            ['Warning now', summary.warning, 'text-[var(--warn-700,#b45309)]'],
            ['Critical now', summary.critical, 'text-[var(--crit-700,#b91c1c)]'],
            ['Alerts off', summary.off, 'text-[var(--ink)]'],
          ].map(([label, value, tone]) => (
            <button
              key={String(label)}
              type="button"
              onClick={() => {
                if (label === 'Warning now') resetPage(() => setAlertState('warning'));
                else if (label === 'Critical now') resetPage(() => setAlertState('critical'));
                else if (label === 'Alerts off') resetPage(() => setAlertState('off'));
                else resetPage(() => setAlertState(''));
              }}
              className="rounded-2xl border border-[var(--line)] bg-[#fafafa] px-4 py-3 text-left transition hover:border-[var(--brand-300)]"
            >
              <span className="text-xs font-bold uppercase tracking-[0.12em] text-[var(--ink-5)]">{label}</span>
              <b className={cn('mt-1.5 block text-3xl font-bold tracking-[-0.03em]', tone)}>
                {loading && !rows.length ? '…' : qty(Number(value || 0))}
              </b>
            </button>
          ))}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <input aria-label="Search SKU, name, brand…"
            type="search"
            value={search}
            onChange={(e) => resetPage(() => setSearch(e.target.value))}
            placeholder="Search SKU, name, brand…"
            className="h-[42px] min-w-[240px] rounded-xl border border-[var(--line)] bg-white px-3 text-sm outline-hidden focus:border-[var(--brand-500)]"
          />
          <select aria-label="Category"
            value={category}
            onChange={(e) => resetPage(() => setCategory(e.target.value))}
            className="h-[42px] rounded-xl border border-[var(--line)] bg-white px-3 text-sm"
          >
            <option value="">All categories</option>
            {categories.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
          <select aria-label="Brand"
            value={brand}
            onChange={(e) => resetPage(() => setBrand(e.target.value))}
            className="h-[42px] rounded-xl border border-[var(--line)] bg-white px-3 text-sm"
          >
            <option value="">All brands</option>
            {brands.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
          {ALERT_CHIPS.map((chip) => (
            <button
              key={chip.value || 'all'}
              type="button"
              onClick={() => resetPage(() => setAlertState(chip.value))}
              className={cn(
                'h-9 rounded-full border border-[var(--line)] bg-white px-3.5 text-xs font-extrabold uppercase tracking-[0.06em]',
                alertState === chip.value && 'border-[var(--ink)] bg-[var(--ink)] text-[var(--surface)]',
              )}
            >
              {chip.label}
            </button>
          ))}
          <div className="flex-1" />
          <Button type="button" variant="outline" className="h-[42px] rounded-xl" onClick={exportCsv}>
            <Download className="mr-2 h-4 w-4" /> Export CSV
          </Button>
          <Button
            type="button"
            className="h-[42px] rounded-xl bg-[var(--brand-700)] text-white hover:bg-[var(--brand-700)]/90"
            disabled={!selectedIds.length || bulkSaving}
            onClick={() => void saveSelected()}
          >
            {bulkSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
            Save selected{dirtyCount ? ` (${dirtyCount} edited)` : ''}
          </Button>
        </div>
      </section>

      <section className="overflow-hidden rounded-[20px] border border-[var(--line)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--line)] bg-[var(--brand-50)] px-4 py-3">
          <strong className="text-sm text-[var(--ink)]">Bulk apply to selected</strong>
          <label className="flex items-center gap-2 text-xs text-[var(--ink-4)]">
            Warning
            <input
              type="number"
              min={0}
              value={bulkWarning}
              onChange={(e) => setBulkWarning(e.target.value)}
              className="h-9 w-[88px] rounded-lg border border-[var(--line)] bg-white px-2 text-right text-sm"
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-[var(--ink-4)]">
            Critical
            <input
              type="number"
              min={0}
              value={bulkCritical}
              onChange={(e) => setBulkCritical(e.target.value)}
              className="h-9 w-[88px] rounded-lg border border-[var(--line)] bg-white px-2 text-right text-sm"
            />
          </label>
          <Button
            type="button"
            className="h-9 rounded-xl bg-[var(--brand-700)] text-white"
            disabled={!selectedIds.length || bulkSaving}
            onClick={() => void applyBulk()}
          >
            Apply
          </Button>
          <span className="text-xs text-[var(--ink-4)]">
            0 disables that tier. {selectedIds.length} selected{dirtyCount ? ` · ${dirtyCount} unsaved edit(s)` : ''}.
          </span>
        </div>

        <ScrollTable label="Stock alert thresholds" maxHeight="75vh">
          <table className="mp-table-skin w-full min-w-[860px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--line)] bg-[#fafafa] text-left text-[11px] uppercase tracking-[0.12em] text-[var(--ink-4)]">
                <th className="px-4 py-3.5">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={(e) => {
                      const next: Record<string, boolean> = {};
                      if (e.target.checked) for (const row of rows) next[row.id] = true;
                      setSelected(next);
                    }}
                    aria-label="Select all rows"
                  />
                </th>
                <th className="px-4 py-3.5">SKU / product</th>
                <th className="px-4 py-3.5">Available</th>
                <th className="px-4 py-3.5">Warning</th>
                <th className="px-4 py-3.5">Critical</th>
                <th className="px-4 py-3.5">Status</th>
                <th className="px-4 py-3.5" />
              </tr>
            </thead>
            <tbody>
              {loading && !rows.length ? (
                <tr><td colSpan={7} className="px-4 py-12 text-center text-sm font-semibold text-[var(--ink-4)]">Loading policies…</td></tr>
              ) : null}
              {!loading && !rows.length ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center">
                    <BellRing className="mx-auto h-8 w-8 text-[var(--brand-600)]" />
                    <p className="mt-3 font-semibold text-[var(--ink)]">No SKUs match this filter.</p>
                    <p className="mt-1 text-sm text-[var(--ink-4)]">Clear filters or open Inventory to add stock.</p>
                    <Link href="/dashboard/inventory" className="mt-3 inline-block text-sm font-semibold text-[var(--brand-700)]">Open Inventory</Link>
                  </td>
                </tr>
              ) : null}
              {rows.map((row) => {
                const draft = drafts[row.id] || draftFromRow(row);
                const dirty = isDirty(row, draft);
                const validation = rowError(draft, row);
                const highlighted = flashSku && String(row.product?.sku || '') === flashSku;
                return (
                  <tr
                    key={row.id}
                    className={cn(
                      'border-b border-[#f1f1f3] hover:bg-[#fcfcfd]',
                      dirty && 'bg-[var(--brand-50)]/40',
                      highlighted && 'ring-2 ring-inset ring-[var(--brand-300)]',
                      validation && 'bg-[var(--crit-50,#fef2f2)]/50',
                    )}
                  >
                    <td className="px-4 py-3.5 align-middle">
                      <input
                        type="checkbox"
                        checked={Boolean(selected[row.id])}
                        onChange={(e) => setSelected((prev) => ({ ...prev, [row.id]: e.target.checked }))}
                        aria-label={`Select ${row.product?.sku || row.id}`}
                      />
                    </td>
                    <td className="px-4 py-3.5 align-middle">
                      <div className="font-bold text-[var(--ink)]">{row.product?.sku || '—'}</div>
                      <div className="mt-0.5 text-xs text-[var(--ink-4)]">
                        {row.product?.name || 'Product'} · {row.product?.brand || '—'} · {row.product?.category || '—'}
                      </div>
                      {validation ? <div className="mt-1 text-[11px] font-semibold text-[var(--crit-700,#b91c1c)]">{validation}</div> : null}
                    </td>
                    <td className="px-4 py-3.5 align-middle">
                      <div className="text-lg font-extrabold text-[var(--ink)]">{isStone(row.product) ? sqftText(row.available) : qty(row.available)}</div>
                    </td>
                    <td className="px-4 py-3.5 align-middle">
                      <input aria-label="0 = off"
                        type="number"
                        min={0}
                        step={isStone(row.product) ? '0.01' : 1}
                        value={draft.warning === '0' ? '' : draft.warning}
                        placeholder="0 = off"
                        onChange={(e) => setDrafts((prev) => ({ ...prev, [row.id]: { ...draft, warning: e.target.value } }))}
                        className="h-9 w-[88px] rounded-lg border border-[var(--line)] bg-white px-2 text-right text-sm"
                      />
                    </td>
                    <td className="px-4 py-3.5 align-middle">
                      <input aria-label="0 = off"
                        type="number"
                        min={0}
                        step={isStone(row.product) ? '0.01' : 1}
                        value={draft.critical === '0' ? '' : draft.critical}
                        placeholder="0 = off"
                        onChange={(e) => setDrafts((prev) => ({ ...prev, [row.id]: { ...draft, critical: e.target.value } }))}
                        className="h-9 w-[88px] rounded-lg border border-[var(--line)] bg-white px-2 text-right text-sm"
                      />
                    </td>
                    <td className="px-4 py-3.5 align-middle">
                      <span className={cn('inline-flex h-[26px] items-center rounded-full px-2.5 text-[11px] font-extrabold uppercase tracking-[0.04em]', badgeClass(row.alertState))}>
                        {badgeLabel(row.alertState)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 align-middle text-right">
                      <Button
                        type="button"
                        variant={dirty ? 'default' : 'outline'}
                        className={cn('h-9 rounded-xl', dirty && 'bg-[var(--brand-700)] text-white')}
                        disabled={savingId === row.id || Boolean(validation)}
                        onClick={() => void saveRow(row)}
                      >
                        {savingId === row.id ? <Loader2 className="h-4 w-4 animate-spin" /> : dirty ? 'Save' : 'Saved'}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollTable>

        {nextPageCursor ? (
          <div className="border-t border-[var(--line)] p-4 text-center">
            <Button type="button" variant="outline" disabled={loading || loadingMore} loading={loadingMore} onClick={() => void loadMore()}>
              Load more
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
