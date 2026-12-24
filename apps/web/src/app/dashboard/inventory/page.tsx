'use client';
import { statusLabel } from '@/lib/utils';

import { useEffect, useMemo, useState } from 'react';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useFilterUrl, type FilterValues } from '@/hooks/use-filter-url';
import { useMorePages } from '@/hooks/use-more-pages';
import { SavedViews } from '@/components/saved-views';
import { FilterChips, type ActiveFilter } from '@/components/filter-chips';
import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useApolloClient, useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { AlertTriangle, Boxes, ChevronDown, CircleDollarSign, Download, PackageCheck, PackageOpen, PackagePlus, RotateCcw, Search, SlidersHorizontal, Warehouse } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { QueryErrorBanner } from '@/components/query-state';
import { ProductImageFrame } from '@/components/product-image-frame';
import { useBusyAction } from '@/hooks/use-busy-action';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';
import { HeldForList } from '../orders/_components/held-for';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { isStone, splitText, sqftText, stockNumber } from '@/lib/stone';
import { LotShade, SHADE_RIGHTS, isTileProduct } from '@/components/inventory/lot-shade';

const ME = gql`
  query InventoryPageMe {
    me { id role effectivePermissions }
  }
`;

const INVENTORY_CONTROL_TOWER = gql`
  query InventoryControlTower($search: String, $category: String, $brand: String, $stockState: String, $locationId: String, $lotState: String, $sort: String, $cursor: String, $take: Int) {
    inventoryControlTower(search: $search, category: $category, brand: $brand, stockState: $stockState, locationId: $locationId, lotState: $lotState, sort: $sort, cursor: $cursor, take: $take)
  }
`;

const GET_FILTERS = gql`
  query InventoryMasterFilters {
    productCategories
    productBrands
    stockLocations(status: "active")
  }
`;

const GET_LOW_STOCK = gql`
  query LowStockBalances($take: Int) {
    lowStockBalances(take: $take) {
      id
      onHand
      available
      reserved
      lowStockThreshold
      reorderPoint
      isLowStock
      product { id sku name brand category defaultNrpInclusive media baseUom unit }
      updatedAt
    }
  }
`;

const CORRECT_MISSING_LOT_COST = gql`
  mutation CorrectMissingInventoryLotCost($id: ID!, $unitCost: Float!, $reason: String!) {
    correctMissingInventoryLotCost(id: $id, unitCost: $unitCost, reason: $reason)
  }
`;

/** Every inventory filter, as it goes in the page address and in a saved view. */
const INVENTORY_DEFAULTS: FilterValues = { search: '', category: '', brand: '', stockState: '', locationId: '', lotState: '', sort: 'updated_desc' };

const stockFilters = [
  ['', 'All stock'],
  ['available', 'Available'],
  ['reserved', 'Reserved'],
  ['low_stock', 'Low stock'],
  ['out_of_stock', 'Out of stock'],
  ['data_exception', 'Data exceptions'],
  ['missing_cost', 'Missing cost'],
];

/** Stock of one item: "210.50 sq ft" for stone, the number otherwise. */
const amount = (row: any, value: unknown) => (isStone(row.product) ? sqftText(value) : qty(Number(value || 0)));

function money(value: number) {
  return `₹${Math.round(Number(value || 0)).toLocaleString('en-IN')}`;
}

function qty(value: number) {
  return Math.round(Number(value || 0)).toLocaleString('en-IN');
}

function label(value: string) {
  return String(value || '').replaceAll('_', ' ');
}

function tone(value: string) {
  if (value === 'available') return 'bg-emerald-50 text-emerald-800 ring-emerald-200';
  if (value === 'reserved') return 'bg-blue-50 text-blue-800 ring-blue-200';
  if (value === 'low_stock') return 'bg-amber-50 text-amber-900 ring-amber-200';
  return 'bg-red-50 text-red-800 ring-red-200';
}

function productImage(product: any) {
  const media = product?.media || {};
  const gallery = Array.isArray(media.gallery) ? media.gallery.map((entry: any) => typeof entry === 'string' ? entry : entry?.url) : [];
  return [media.primaryUrl, media.primaryImage, media.primary, ...gallery].find(Boolean) || '';
}

export default function InventoryPage() {
  const [filters, setFilters] = useState<FilterValues>(INVENTORY_DEFAULTS);
  const { fromAddress, ready: addressRead } = useFilterUrl(filters, INVENTORY_DEFAULTS, setFilters);
  const { search, category, brand, stockState, locationId, lotState, sort } = filters;
  const pick = (patch: FilterValues) => setFilters((current) => ({ ...current, ...patch }));
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [costEditorLotId, setCostEditorLotId] = useState('');
  useEffect(() => {
    setCostEditorLotId(new URLSearchParams(window.location.search).get('lotId') || '');
  }, []);
  const [costCorrection, setCostCorrection] = useState({ unitCost: '', reason: '' });
  const { isBusy, run: runBusy } = useBusyAction();
  useUnsavedChanges(Boolean(costCorrection.unitCost || costCorrection.reason), 'A lot cost is typed but not saved. Leave without saving?');
  const deferredSearch = useDebouncedValue(search.trim(), 300);

  const { data: meData } = useQuery(ME);
  const canConfigureAlerts = meData?.me?.role === 'admin' || meData?.me?.role === 'owner';
  const canViewCost = ['admin', 'owner'].includes(meData?.me?.role || '');
  const canCorrectCost = canViewCost;
  const canSendBack = (meData?.me?.effectivePermissions || []).includes('supplier_returns.manage');
  const canWriteShade = SHADE_RIGHTS.some((right) => (meData?.me?.effectivePermissions || []).includes(right));

  const towerVariables = useMemo(() => ({
    search: deferredSearch || undefined,
    category: category || undefined,
    brand: brand || undefined,
    stockState: stockState || undefined,
    locationId: locationId || undefined,
    lotState: lotState || undefined,
    sort,
    take: 30,
  }), [deferredSearch, category, brand, stockState, locationId, lotState, sort]);
  const { data, loading, error, refetch } = useQuery(INVENTORY_CONTROL_TOWER, {
    variables: towerVariables,
    notifyOnNetworkStatusChange: true,
    skip: !addressRead,
  });
  const apollo = useApolloClient();
  const { data: filterData, error: filterError } = useQuery(GET_FILTERS);
  const { data: lowStockData, error: lowStockError } = useQuery(GET_LOW_STOCK, { variables: { take: 24 } });
  const [correctMissingCost, costCorrectionState] = useMutation(CORRECT_MISSING_LOT_COST, {
    onCompleted: async () => { setCostEditorLotId(''); setCostCorrection({ unitCost: '', reason: '' }); await refetch(); },
  });

  const tower = data?.inventoryControlTower || { items: [], summary: {}, total: 0 };
  const summary = tower.summary || {};
  const categories = useMemo<string[]>(() => (filterData?.productCategories || []).filter(Boolean).sort(), [filterData?.productCategories]);
  const brands = useMemo<string[]>(() => (filterData?.productBrands || []).filter(Boolean).sort(), [filterData?.productBrands]);
  const locations = useMemo<any[]>(() => (filterData?.stockLocations || []).filter((row: any) => row.code !== 'IN-TRANSIT'), [filterData?.stockLocations]);
  const lowStockRows: any[] = lowStockData?.lowStockBalances || [];

  const more = useMorePages<any>(data?.inventoryControlTower || null, async (after) => (await apollo.query({ query: INVENTORY_CONTROL_TOWER, variables: { ...towerVariables, cursor: after }, fetchPolicy: 'no-cache' })).data?.inventoryControlTower);
  const rows = more.items;
  useEffect(() => {
    if (costEditorLotId && tower.items?.length) setExpanded(Object.fromEntries(tower.items.map((row: any) => [row.id, true])));
  }, [costEditorLotId, tower.items]);

  const clearFilters = () => setFilters({ ...INVENTORY_DEFAULTS });
  const stateName = (value: string) => stockFilters.find(([key]) => key === value)?.[1] || value;
  const activeFilters: ActiveFilter[] = [
    search ? { key: 'search', label: `Search: ${search}`, onRemove: () => pick({ search: '' }) } : null,
    stockState ? { key: 'stockState', label: stateName(stockState), onRemove: () => pick({ stockState: '' }) } : null,
    category ? { key: 'category', label: `Category: ${category}`, onRemove: () => pick({ category: '' }) } : null,
    brand ? { key: 'brand', label: `Brand: ${brand}`, onRemove: () => pick({ brand: '' }) } : null,
    locationId ? { key: 'locationId', label: `Location: ${locations.find((row: any) => row.id === locationId)?.name || 'selected'}`, onRemove: () => pick({ locationId: '' }) } : null,
    lotState ? { key: 'lotState', label: lotState === 'hold' ? 'On hold' : 'Damaged', onRemove: () => pick({ lotState: '' }) } : null,
  ].filter(Boolean) as ActiveFilter[];
  const [exporting, setExporting] = useState(false);

  const exportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    let allRows: any[] = [];
    try {
      let after: string | null = null;
      do {
        const result: any = await apollo.query({ query: INVENTORY_CONTROL_TOWER, variables: { ...towerVariables, take: 100, cursor: after || undefined }, fetchPolicy: 'no-cache' });
        const page = result.data?.inventoryControlTower || {};
        allRows = allRows.concat(page.items || []);
        after = page.nextCursor || null;
      } while (after && allRows.length < 10000);
    } catch {
      allRows = rows;
    } finally {
      setExporting(false);
    }
    const cells = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
    const csv = [['SKU','Product','Brand','Category','Unit','On hand','Available','Reserved','Hold','Damaged','Cost value','Retail value'], ...allRows.map((row: any) => [row.product?.sku,row.product?.name,row.product?.brand,row.product?.category,isStone(row.product) ? 'sq ft' : row.product?.baseUom || row.product?.unit || 'PC',row.onHand,row.available,row.reserved,row.hold,row.damaged,row.onHandValue,row.retailValue])].map((line) => line.map(cells).join(',')).join('\n');
    const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); link.download = 'marble-park-inventory-view.csv'; link.click(); URL.revokeObjectURL(link.href);
  };

  // Stone is counted in sq ft beside the units, never added to them.
  const stone = summary.stone || {};
  const andStone = (value: unknown) => (Number(value || 0) ? ` · and ${sqftText(value)} of stone` : '');
  const missingCost = Number(summary.missingCostUnits || 0) > 0 || Number(stone.missingCost || 0) > 0;
  const stats = [
    [CircleDollarSign, 'Stock at cost', canViewCost ? money(summary.onHandValue) : 'Owner only', missingCost ? `${qty(summary.costedUnits)} costed units · ${splitText(summary.missingCostUnits, stone.missingCost)} in ${qty(summary.zeroCostOnHand)} items have no cost` : 'every on-hand unit is costed', missingCost ? 'text-amber-700' : 'text-emerald-700', missingCost ? 'missing_cost' : ''],
    [PackageCheck, 'Stock at MRP', money(summary.mrpValue), Number(summary.mrpMissingUnits || 0) || Number(stone.mrpMissing || 0) ? `GST included · ${splitText(summary.mrpMissingUnits, stone.mrpMissing)} in ${qty(summary.mrpMissingProducts)} items have no MRP` : 'GST included · all stocked items priced', 'text-indigo-700', ''],
    [Boxes, 'Available units', qty(summary.available), `ready to reserve or sell${andStone(stone.available)}`, 'text-emerald-700', 'available'],
    [Warehouse, 'Reserved units', qty(summary.reserved), `held for open orders${andStone(stone.reserved)}`, 'text-blue-700', 'reserved'],
    [PackagePlus, 'Inbound units', qty(summary.inbound), `ordered and not received${andStone(stone.inbound)}`, 'text-cyan-700', ''],
    [PackageOpen, 'Out of stock', qty(summary.outOfStock), 'balances needing action', 'text-amber-700', 'out_of_stock'],
    [AlertTriangle, 'Low-stock SKUs', qty(summary.lowStock), 'at or below threshold', 'text-red-700', 'low_stock'],
    [AlertTriangle, 'Items missing cost', qty(summary.zeroCostOnHand), Number(summary.zeroCostOnHand || 0) ? 'tap to list them · record cost per lot' : 'nothing missing', Number(summary.zeroCostOnHand || 0) ? 'text-rose-700' : 'text-emerald-700', 'missing_cost'],
  ] as const;

  const compositeError = error || filterError || lowStockError || costCorrectionState.error;
  return (
    <div className="stack-6 pb-10">
      {compositeError ? <QueryErrorBanner error={compositeError} onRetry={() => refetch()} /> : null}

      <section className="mp-page-header">
        <div className="contents">
          <div className="min-w-0 max-w-4xl">
            <p className="mp-eyebrow">Inventory</p>
            <h1 className="mp-page-title">What is in stock, what is reserved and what is still to come.</h1>
            <p className="mp-page-sub">Product Master records remain visible at zero stock. Physical availability changes only through opening stock, GRN, reservation, dispatch, return, or approved adjustment.</p>
          </div>
          <div className="mp-page-actions">
            <Button asChild><Link href="/dashboard/procurement"><PackagePlus className="mr-2 h-4 w-4" /> Procurement desk</Link></Button>
            <Button asChild variant="outline"><Link href="/dashboard/inventory/inwards">Manual GRN</Link></Button>
          </div>
        </div>
      </section>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-8">
        {stats.map(([Icon, title, value, caption, iconTone, state]) => (
          <button type="button" onClick={() => state && pick({ stockState: state })} key={title} className="mp-card rounded-r5 border border-[var(--line)] p-4 text-left shadow-xs transition hover:-translate-y-0.5 hover:border-[var(--brand-300)] disabled:cursor-default">
            <Icon className={`h-5 w-5 ${iconTone}`} />
            <p className="mt-4 truncate text-2xl font-black text-[var(--ink)]">{loading && !rows.length ? '...' : value}</p>
            <p className="mt-1 text-xs font-black uppercase tracking-[0.14em] text-[var(--ink-4)]">{title}</p>
            <p className="mt-1 text-xs font-semibold text-[var(--ink-5)]">{caption}</p>
          </button>
        ))}
      </section>

      {lowStockRows.length > 0 ? (
        <section className="mp-card rounded-r5 border border-red-200/70 bg-red-50/60 p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs font-medium uppercase tracking-[0.14em] text-red-700">Low-stock alerts</p>
              <h2 className="mt-2 text-2xl font-semibold text-[var(--ink)]">{lowStockRows.length} SKU{lowStockRows.length === 1 ? '' : 's'} need attention</h2>
              <p className="mt-1 text-sm font-bold text-[var(--ink-4)]">Warning and critical thresholds drive bell alerts for owner, admin, and inventory managers.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {canConfigureAlerts ? (
                <Link href="/dashboard/inventory/stock-alerts" className="rounded-xl border border-red-300 bg-white px-4 py-2 text-xs font-black uppercase tracking-wider text-red-800">Configure alerts</Link>
              ) : null}
              <Link href="/dashboard/procurement" className="rounded-xl bg-red-700 px-4 py-2 text-xs font-black uppercase tracking-wider text-white">Open procurement</Link>
            </div>
          </div>
          <div className="mt-4 overflow-x-auto custom-scrollbar" role="region" aria-label="Low stock table" tabIndex={0}>
            <table className="mp-table-skin w-full min-w-[760px] text-left">
              <thead className="text-xs font-medium uppercase tracking-widest text-red-800/80"><tr><th className="px-3 py-2">Product</th><th className="px-3 py-2 text-center">Available</th><th className="px-3 py-2 text-center">Threshold</th><th className="px-3 py-2 text-center">Reorder point</th><th className="px-3 py-2 text-right">Updated</th></tr></thead>
              <tbody className="divide-y divide-red-200/60">
                {lowStockRows.map((row: any) => <tr key={row.id} className="text-sm"><td className="px-3 py-2"><div className="font-semibold text-[var(--ink)]">{row.product?.name}</div><div className="text-xs font-medium uppercase tracking-wider text-[var(--ink-4)]">{row.product?.sku} · {row.product?.brand}</div></td><td className="px-3 py-2 text-center"><span className="rounded-full bg-red-200/80 px-3 py-1 text-sm font-black text-red-900 dark:bg-red-500/25 dark:text-red-200">{amount(row, row.available)}</span></td><td className="px-3 py-2 text-center font-black text-blue-800">{amount(row, row.lowStockThreshold)}</td><td className="px-3 py-2 text-center font-black text-blue-800">{row.reorderPoint == null ? '—' : amount(row, row.reorderPoint)}</td><td className="px-3 py-2 text-right text-xs font-bold text-[var(--ink-4)]">{row.updatedAt ? new Date(row.updatedAt).toLocaleDateString('en-IN') : '—'}</td></tr>)}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="mp-card rounded-r5 border border-[var(--line)] p-4 shadow-xs lg:p-5">
        <div className="flex flex-col gap-4">
          <div className="relative w-full">
            <Search className="absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[var(--ink-5)]" />
            <input value={search} onChange={(event) => pick({ search: event.target.value })} placeholder="Search SKU, internal code, product or brand" aria-label="Search inventory" className="h-12 w-full rounded-2xl border border-[var(--line)] bg-[var(--surface)] pl-12 pr-4 text-sm font-semibold text-[var(--ink)] outline-hidden focus:border-[var(--brand-500)] focus:ring-4 focus:ring-[var(--ring)]" />
          </div>
          <div className="flex flex-wrap gap-2">
            <select value={category} onChange={(event) => pick({ category: event.target.value })} aria-label="Filter by category" className="h-12 min-w-44 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold text-[var(--ink)] outline-hidden focus:border-[var(--brand-500)]"><option value="">All categories</option>{categories.map((value) => <option key={value} value={value}>{value}</option>)}</select>
            <select value={brand} onChange={(event) => pick({ brand: event.target.value })} aria-label="Filter by brand" className="h-12 min-w-40 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold text-[var(--ink)] outline-hidden focus:border-[var(--brand-500)]"><option value="">All brands</option>{brands.map((value) => <option key={value} value={value}>{value}</option>)}</select>
            <select value={locationId} onChange={(event) => pick({ locationId: event.target.value })} aria-label="Filter by location" className="h-12 min-w-40 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold text-[var(--ink)]"><option value="">All locations</option>{locations.map((row: any) => <option key={row.id} value={row.id}>{row.name || row.code}</option>)}</select>
            <select value={lotState} onChange={(event) => pick({ lotState: event.target.value })} aria-label="Filter by lot state" className="h-12 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="">All quality states</option><option value="hold">On hold</option><option value="damaged">Damaged</option></select>
            <select value={sort} onChange={(event) => pick({ sort: event.target.value })} aria-label="Sort inventory" className="h-12 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-bold"><option value="updated_desc">Recently updated</option><option value="updated_asc">Oldest update</option><option value="available_desc">Available high-low</option><option value="available_asc">Available low-high</option><option value="value_desc">Stock quantity high-low</option></select>
            <SavedViews page="inventory" filters={filters} defaults={INVENTORY_DEFAULTS} onApply={setFilters} applyDefault={addressRead && !fromAddress} />
            <button type="button" onClick={() => void exportCsv()} disabled={exporting} title="Download every balance matching these filters" className="inline-flex h-12 items-center rounded-2xl border border-[var(--line)] px-4 text-xs font-black uppercase disabled:opacity-50"><Download className="mr-2 h-4 w-4" /> {exporting ? 'Preparing…' : 'CSV'}</button>
            <button type="button" onClick={clearFilters} className="inline-flex h-12 items-center gap-2 rounded-2xl border border-[var(--line)] bg-[var(--surface)] px-4 text-xs font-black uppercase tracking-wider text-[var(--ink-3)] hover:border-[var(--brand-500)]"><RotateCcw className="h-4 w-4" /> Reset</button>
          </div>
        </div>
        <div className="mt-4 flex items-center gap-2 overflow-x-auto pb-1 custom-scrollbar">
          <SlidersHorizontal className="mr-1 h-4 w-4 shrink-0 text-[var(--ink-5)]" />
          {stockFilters.map(([value, title]) => <button key={value || 'all'} type="button" onClick={() => pick({ stockState: value })} className={`shrink-0 rounded-xl px-3 py-2 text-xs font-black uppercase tracking-wider ${stockState === value ? 'bg-[var(--ink)] text-[var(--surface)]' : 'bg-[var(--muted)] text-[var(--ink-3)]'}`}>{title}</button>)}
          <span className="ml-auto hidden shrink-0 text-xs font-bold text-[var(--ink-4)] md:block">{Number(tower.total || 0).toLocaleString('en-IN')} matching balance(s)</span>
        </div>
        {activeFilters.length ? <div className="mt-2"><FilterChips filters={activeFilters} onClearAll={clearFilters} /></div> : null}
      </section>

      <section className="overflow-hidden rounded-r5 border border-[var(--line)] bg-[var(--surface)] shadow-md-soft">
        <div className="hidden grid-cols-[1.5fr_0.85fr_0.65fr_0.65fr_0.65fr_0.9fr_0.9fr] gap-4 border-b border-[var(--line)] bg-[var(--muted)] px-5 py-4 text-xs font-black uppercase tracking-[0.16em] text-[var(--ink-4)] lg:grid"><div>Product master</div><div>State</div><div className="text-center">On hand</div><div className="text-center">Available</div><div className="text-center">Reserved</div><div className="text-right">Cost value</div><div className="text-right">Retail value</div></div>
        <div className="divide-y divide-[var(--line)]">
          {loading && !rows.length ? <div className="stack-3 p-5" aria-busy="true" aria-label="Loading inventory balances"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div> : null}
          {!loading && !compositeError && !rows.length ? <div className="p-12 text-center"><Boxes className="mx-auto h-8 w-8 text-[var(--brand-600)]" /><p className="mt-3 font-black text-[var(--ink)]">No inventory balances match this view.</p><p className="mt-1 text-sm font-semibold text-[var(--ink-4)]">Clear a filter or add the first Product Master SKU.</p></div> : null}
          {rows.map((row: any) => <article key={row.id} className="p-5">
            <div className="grid gap-4 lg:grid-cols-[1.5fr_0.85fr_0.65fr_0.65fr_0.65fr_0.9fr_0.9fr] lg:items-center">
            <div className="flex min-w-0 items-center gap-3"><ProductImageFrame src={productImage(row.product)} alt={row.product?.name || 'Product'} className="h-14 w-14 shrink-0 rounded-2xl" imageClassName="p-1" /><div className="min-w-0"><p className="truncate text-sm font-black text-[var(--ink)]">{row.product?.name || 'Unnamed product'}</p><p className="truncate text-xs font-bold uppercase tracking-wider text-[var(--ink-4)]">{row.product?.sku || 'No SKU'} · {row.product?.brand || 'Unbranded'}</p><p className="mt-1 text-xs font-semibold text-[var(--ink-5)]">{row.product?.category || 'Uncategorised'} · {isStone(row.product) ? 'sq ft' : row.product?.unit || 'PC'}</p></div></div>
            <div><StatusPill tone={row.stockState === 'available' ? 'success' : row.stockState === 'reserved' ? 'info' : row.stockState === 'low_stock' ? 'warning' : row.stockState === 'not_stocked' ? 'neutral' : 'danger'}>{row.stockState === 'not_stocked' ? 'Never stocked' : label(row.stockState)}</StatusPill><p className="mt-2 text-xs font-bold uppercase tracking-wider text-[var(--ink-5)]">Updated {row.updatedAt ? new Date(row.updatedAt).toLocaleDateString('en-IN') : '—'}</p></div>
            <div className="text-left lg:text-center"><span className="text-lg font-black text-[var(--ink)]">{stockNumber(row.onHand, row.product)}</span><p className="text-xs font-bold uppercase text-[var(--ink-5)]">{isStone(row.product) ? 'sq ft' : 'units'}</p></div>
            <div className="text-left lg:text-center"><span className="text-lg font-black text-emerald-700">{stockNumber(row.available, row.product)}</span><p className="text-xs font-bold uppercase text-[var(--ink-5)]">ready</p></div>
            <div className="text-left lg:text-center"><span className="text-lg font-black text-blue-700">{stockNumber(row.reserved, row.product)}</span><p className="text-xs font-bold uppercase text-[var(--ink-5)]">held</p></div>
            <div className="text-left lg:text-right"><p className="text-sm font-black text-[var(--ink)]">{money(row.onHandValue)}</p><p className="text-xs font-bold uppercase tracking-wider text-[var(--ink-5)]">cost basis</p></div>
            <div className="text-left lg:text-right"><p className="text-sm font-black text-[var(--ink)]">{money(row.retailValue)}</p><p className="text-xs font-bold uppercase tracking-wider text-[var(--ink-5)]">list-rate basis</p></div>
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)] pt-3">
              <div className="flex flex-wrap gap-2">{(row.completenessCodes || []).map((code: string) => <span key={code} className="rounded-lg bg-amber-50 px-2 py-1 text-xs font-black text-amber-900">{label(code)}</span>)}</div>
              <button type="button" aria-expanded={Boolean(expanded[row.id])} onClick={() => setExpanded((current) => ({ ...current, [row.id]: !current[row.id] }))} className="inline-flex items-center text-xs font-black uppercase text-[var(--brand-700)]">{row.lots?.length || 0} lot(s)<ChevronDown className={`ml-1 h-4 w-4 transition ${expanded[row.id] ? 'rotate-180' : ''}`} /></button>
            </div>
            {expanded[row.id] ? <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">{(row.lots || []).map((lot: any) => <div key={lot.id} className="rounded-xl border border-[var(--line)] bg-[var(--muted)] p-3"><div className="flex justify-between gap-2"><p className="text-xs font-black text-[var(--ink)]">{lot.lotNumber}</p><span className="text-xs font-black uppercase text-[var(--ink-4)]">{statusLabel(lot.qualityStatus)}</span></div><p className="mt-1 text-xs font-semibold text-[var(--ink-5)]">Received {lot.receivedAt ? new Date(lot.receivedAt).toLocaleDateString('en-IN') : '—'}{canViewCost ? ` · Cost ${isStone(row.product) ? `₹${Number(lot.unitCost || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })} per sq ft` : money(lot.unitCost)}` : ''}</p>{isTileProduct(row.product) ? <LotShade lot={lot} canEdit={canWriteShade} onSaved={() => refetch()} /> : null}{(lot.locations || []).map((place: any) => <div key={place.id} className="mt-2 flex justify-between border-t border-[var(--line)] pt-2 text-xs"><span className="font-bold">{place.locationName || place.locationCode}</span><span className="font-black">{amount(row, place.available)} available · {amount(row, place.reserved)} reserved{Number(place.hold) ? ` · ${amount(row, place.hold)} on hold` : ''}{Number(place.damaged) ? ` · ${amount(row, place.damaged)} damaged` : ''}</span></div>)}{canSendBack && (lot.locations || []).some((place: any) => Number(place.available) + Number(place.hold) + Number(place.damaged) > 0) ? <Link href={`/dashboard/supplier-returns?lot=${lot.id}`} aria-label={`Send batch ${lot.lotNumber} back to the supplier`} className="mt-1 mr-4 inline-flex min-h-11 items-center text-[13px] font-semibold text-[var(--brand-700)] underline underline-offset-2">Send back to supplier</Link> : null}{Number(lot.unitCost || 0) <= 0 && canCorrectCost ? (costEditorLotId === lot.id ? <div className="mt-3 stack-2 border-t border-amber-200 pt-3"><input aria-label="Corrected unit cost" type="number" min="0.01" step="0.01" value={costCorrection.unitCost} onChange={(event) => setCostCorrection({ ...costCorrection, unitCost: event.target.value })} placeholder={isStone(row.product) ? 'Cost per sq ft ₹' : 'Verified unit cost ₹'} data-needs-value className="h-9 w-full rounded-lg border border-amber-300 bg-white px-3 text-xs"/><ReasonPicker use="cost_fix" label="Why is the cost added now?" onChange={(reason) => setCostCorrection((current) => ({ ...current, reason }))} /><div className="flex gap-2"><button type="button" disabled={costCorrectionState.loading || isBusy('lot-cost') || Number(costCorrection.unitCost) <= 0 || !costCorrection.reason} onClick={() => void runBusy('lot-cost', () => correctMissingCost({ variables: { id: lot.id, unitCost: Number(costCorrection.unitCost), reason: costCorrection.reason } }))} className="rounded-lg bg-amber-800 px-3 py-2 text-xs font-black uppercase text-white disabled:opacity-40">Save verified cost</button><button type="button" onClick={() => setCostEditorLotId('')} className="text-xs font-black uppercase text-[var(--ink-4)]">Cancel</button></div></div> : <button type="button" onClick={() => { setCostEditorLotId(lot.id); setCostCorrection({ unitCost: '', reason: '' }); }} className="mt-3 text-xs font-black uppercase text-amber-800 underline">Record missing cost</button>) : null}</div>)}</div> : null}
            {expanded[row.id] && Number(row.reserved || 0) > 0 ? <HeldForList productId={row.product?.id || row.productId} /> : null}
          </article>)}
        </div>
        {rows.length ? <div ref={more.endRef} className="flex flex-wrap items-center justify-center gap-3 border-t border-[var(--line)] p-4 text-center">
          <p className="text-xs font-bold text-[var(--ink-4)]" aria-live="polite">Showing {rows.length.toLocaleString('en-IN')} of {Number(tower.total || rows.length).toLocaleString('en-IN')} items{more.nextCursor ? '' : ' · end of the list'}</p>
          {more.nextCursor ? <button type="button" disabled={more.loadingMore} onClick={() => { more.clearError(); void more.loadMore(); }} className="min-h-11 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-2 text-xs font-black uppercase tracking-wider text-[var(--brand-700)] disabled:opacity-50">{more.loadingMore ? 'Loading more…' : more.error ? 'Try again' : 'Load more balances'}</button> : null}
          {more.error ? <p role="alert" className="basis-full text-xs font-semibold text-[var(--danger-fg)]">{more.error}</p> : null}
        </div> : null}
      </section>
    </div>
  );
}
