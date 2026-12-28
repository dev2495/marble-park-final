'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { Pencil, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { PageHeader } from '@/components/ui/page-header';
import { Pager } from '@/components/ui/pager';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusPill } from '@/components/ui/status-pill';
import { NoAccessState, isAccessRefused } from '@/components/no-access-state';
import { ProductImageFrame } from '@/components/product-image-frame';
import { QueryErrorBanner } from '@/components/query-state';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { sqftText } from '@/lib/stone';
import { STONE_KINDS, StoneForm, stonePhoto } from './stone-form';
import { exactRupees } from '@/lib/payment-reminder';

const DATA = gql`query StoneItems($search: String, $stoneType: String, $status: String, $skip: Int, $take: Int) {
  stoneItems(search: $search, stoneType: $stoneType, status: $status, skip: $skip, take: $take)
  me { id role effectivePermissions }
}`;
const TAKE = 30;
const rupees = exactRupees;
const kindLabel = (value: string) => STONE_KINDS.find(([key]) => key === value)?.[1] || 'Stone';

export default function StonePage() {
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('active');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<{ item: any | null } | null>(null);
  const [openId, setOpenId] = useState('');
  const [saved, setSaved] = useState<{ name: string; isNew: boolean } | null>(null);
  const term = useDebouncedValue(search.trim(), 250);
  const { data, loading, error, refetch } = useQuery(DATA, { variables: { search: term || undefined, stoneType: kind || undefined, status, skip: (page - 1) * TAKE, take: TAKE }, fetchPolicy: 'cache-and-network' });
  const list = data?.stoneItems; const items: any[] = list?.items || [];
  const rights: string[] = data?.me?.effectivePermissions || [];
  const canEdit = rights.includes('products.manage');
  const canReceive = rights.includes('goods_receipts.manage');
  const canCost = items.some((row) => row.stockValue !== undefined);

  // Links from Product Master and search open one item; ?new=1 opens an empty form.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('new')) setEditing({ item: null });
    setOpenId(params.get('id') || ''); if (params.get('search')) setSearch(params.get('search') || '');
  }, []);
  const linked = useQuery(gql`query StoneLinked($id: ID!) { product(id: $id) { id sku status } }`, { variables: { id: openId }, skip: !openId });
  const linkedSku = linked.data?.product?.sku;
  const linkedStatus = linked.data?.product?.status;
  useEffect(() => { if (linkedSku) { setSearch(linkedSku); setStatus(linkedStatus === 'active' ? 'active' : 'inactive'); } }, [linkedSku, linkedStatus]);
  useEffect(() => {
    const item = openId && canEdit ? items.find((row) => row.id === openId) : null;
    if (item) { setEditing({ item }); setOpenId(''); }
  }, [openId, items, canEdit]);

  if (error && isAccessRefused(error) && !data) return <NoAccessState area="stone items" pageTitle="Stone" />;
  const filtered = Boolean(term || kind || status !== 'active');
  const totals = list?.totals;
  return (
    <div className="stack-5 pb-10">
      <PageHeader title="Stone" description="Granite, marble and other stone, sold by the sq ft." actions={canEdit ? <Button className="h-11" onClick={() => { setSaved(null); setEditing({ item: null }); }}><Plus className="mr-2 h-4 w-4" aria-hidden="true" />Add stone</Button> : undefined} />
      {error && data ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      {saved ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[var(--success-bg)] px-4 py-3 text-sm font-medium text-[var(--success-fg)]">
          <span>{saved.isNew ? `${saved.name} is added. Next, receive the slabs you have.` : `${saved.name} is saved.`}</span>
          {saved.isNew && canReceive ? <Button asChild variant="outline" className="h-11"><Link href="/dashboard/procurement?view=orders">Receive slabs</Link></Button> : null}
        </div>
      ) : null}
      {totals && !filtered ? (
        <dl className="mp-panel grid gap-x-8 gap-y-3 px-5 py-4 sm:flex sm:flex-wrap">
          {[['In stock', sqftText(totals.onHandSqft)], ['Free to sell', sqftText(totals.availableSqft)], ['Value at MRP', rupees(totals.valueAtMrp)], ...(totals.stockValue === undefined ? [] : [['Value at cost', rupees(totals.stockValue)]])].map(([label, value]) => <div key={label}><dt className="text-[13px] text-[var(--ink-4)]">{label}</dt><dd className="text-lg font-semibold tabular-nums text-[var(--ink)]">{value}</dd></div>)}
        </dl>
      ) : null}
      <section className="mp-panel overflow-hidden" aria-label="Stone items">
        <div className="flex flex-wrap gap-3 border-b border-[var(--line)] p-4">
          <label className="relative min-w-0 flex-[1_1_16rem]"><span className="sr-only">Search stone</span><Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ink-5)]" /><Input className="h-11 pl-10" value={search} placeholder="Name, code or finish" onChange={(event) => { setSearch(event.target.value); setPage(1); }} /></label>
          <select aria-label="Kind of stone" value={kind} onChange={(event) => { setKind(event.target.value); setPage(1); }} className="h-11 flex-[0_1_11rem] rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]"><option value="">All kinds</option>{STONE_KINDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <select aria-label="In use or not" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }} className="h-11 flex-[0_1_11rem] rounded-md border border-[var(--input-border)] bg-[var(--surface)] px-3 text-sm text-[var(--ink)]"><option value="active">In use ({list?.counts?.active ?? 0})</option><option value="inactive">Not in use ({list?.counts?.inactive ?? 0})</option></select>
        </div>
        {error && !data ? <EmptyState title="Could not load the stone list" description="Check your connection and try again." action={<Button variant="outline" onClick={() => refetch()}>Try again</Button>} />
          : loading && !data ? <div className="stack-3 p-4" role="status" aria-label="Loading"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
          : !items.length ? (filtered
            ? <EmptyState title="No stone matches" description="Try another word or kind." action={<Button variant="outline" onClick={() => { setSearch(''); setKind(''); setStatus('active'); setPage(1); }}>Clear filters</Button>} />
            : <EmptyState title="No stone added yet" description="Add the granite and marble you sell. Then receive the slabs with their sizes." action={canEdit ? <Button onClick={() => setEditing({ item: null })}>Add stone</Button> : undefined} />)
          : (
            <ul>
              {items.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-x-5 gap-y-3 border-b border-[var(--line)] px-4 py-3 last:border-b-0 sm:px-5">
                  <ProductImageFrame src={stonePhoto(row.media)} alt="" className="h-14 w-14 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-[1_1_14rem]">
                    <p className="text-[15px] font-semibold text-[var(--ink)]">{row.name}{row.status === 'active' ? null : <StatusPill tone="neutral" className="ml-2">Not in use</StatusPill>}</p>
                    <p className="text-[13px] leading-5 text-[var(--ink-4)]">{[kindLabel(row.stoneType), row.colour, row.finish, row.thicknessMm ? `${row.thicknessMm} mm` : '', row.vendorName].filter(Boolean).join(', ')}</p>
                    <p className="text-[13px] text-[var(--ink-4)]">{row.internalCode || row.sku}</p>
                  </div>
                  <div className="min-w-[9rem]"><p className="text-[15px] font-semibold tabular-nums text-[var(--ink)]">{sqftText(row.onHandSqft)}</p><p className="text-[13px] text-[var(--ink-4)]">{row.onHandSqft > 0 ? `${sqftText(row.availableSqft)} free` : 'None in stock'}</p></div>
                  <div className="min-w-[8rem]"><p className="text-[15px] font-semibold tabular-nums text-[var(--ink)]">{rupees(row.rate || row.mrp)} <span className="text-[13px] font-normal text-[var(--ink-4)]">per sq ft</span></p><p className="text-[13px] text-[var(--ink-4)]">MRP {rupees(row.mrp)}</p></div>
                  <div className="min-w-[7rem]"><p className="text-[15px] tabular-nums text-[var(--ink-2)]">{rupees(canCost ? row.stockValue : row.valueAtMrp)}</p><p className="text-[13px] text-[var(--ink-4)]">{canCost ? 'stock at cost' : 'stock at MRP'}</p></div>
                  {canEdit ? <Button variant="outline" className="ml-auto h-11" onClick={() => { setSaved(null); setEditing({ item: row }); }}><Pencil className="mr-2 h-4 w-4" aria-hidden="true" />Edit<span className="sr-only"> {row.name}</span></Button> : null}
                </li>
              ))}
            </ul>
          )}
        {list && list.total > TAKE ? <Pager className="border-t border-[var(--line)] p-3" page={page} pageSize={TAKE} total={list.total} itemLabel="stone items" onPageChange={setPage} /> : null}
      </section>
      {editing ? <StoneForm key={editing.item?.id || 'new'} item={editing.item} onClose={() => setEditing(null)} onSaved={(item, isNew) => { setEditing(null); setSaved({ name: item?.name || 'The stone', isNew }); void refetch(); }} /> : null}
    </div>
  );
}
