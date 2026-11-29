'use client';

// One-off items (came in once, will not be restocked) on the quote and order screens:
// the "One-off · 12 Box left" badge, the warning when a line asks for more than is
// left (a quote may still be saved), and "Supplier can get more" when an order is
// refused, which turns the item into a regular one so the order can wait for stock.
import { useMemo, useState } from 'react';
import { gql, useMutation, useQuery } from '@apollo/client';
import { AlertTriangle, Loader2, PackagePlus } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { StatusPill } from '@/components/ui/status-pill';
import { describeApolloError } from '@/lib/apollo-errors';

export const ONE_OFF_STOCK = gql`query OneOffStock($productIds: [ID!]!) { oneOffStock(productIds: $productIds) }`;
const MAKE_PRODUCT_REGULAR = gql`mutation MakeProductRegular($id: ID!, $reason: String) { makeProductRegular(id: $id, reason: $reason) { id sku name lifecycle status } }`;

export type OneOffReading = { productId?: string; sku?: string; name?: string; available: number; unit: string; everStocked: boolean; label: string };

/** What is left of the one-off items among these products (regular items are not in the map). */
export function useOneOffStock(productIds: Array<string | null | undefined>) {
  const ids = useMemo(() => Array.from(new Set(productIds.filter(Boolean) as string[])).sort(), [productIds]);
  const query = useQuery(ONE_OFF_STOCK, { variables: { productIds: ids }, skip: !ids.length, fetchPolicy: 'cache-and-network' });
  const byId = useMemo(() => new Map<string, OneOffReading>((query.data?.oneOffStock || []).map((row: any) => [row.productId, row])), [query.data]);
  return { byId, refetch: query.refetch };
}

/** "One-off · 12 Box left" (or "awaiting inward" before the first GRN). */
export function OneOffBadge({ reading, className }: { reading?: OneOffReading | null; className?: string }) {
  if (!reading) return null;
  const tone = !reading.everStocked ? 'info' : reading.available > 0 ? 'warning' : 'danger';
  return <StatusPill tone={tone} dot={false} className={className} title="Came in once and will not be restocked">{reading.label}</StatusPill>;
}

export type OneOffShortage = { productId: string; name: string; wanted: number; available: number; unit: string };

/** Lines (in selling units) that ask a one-off item for more than is left. The same item in two rooms counts once, in total. */
export function oneOffShortages(lines: Array<Record<string, any>>, byId: Map<string, OneOffReading>): OneOffShortage[] {
  const totals = new Map<string, { wanted: number; name: string }>();
  for (const line of lines) {
    if (!line.productId || line._removed || !byId.has(line.productId)) continue;
    const entry = totals.get(line.productId) || { wanted: 0, name: String(line.name || '') };
    entry.wanted += Number(line.qty ?? line.quantity ?? 0) || 0;
    totals.set(line.productId, entry);
  }
  return Array.from(totals.entries()).flatMap(([productId, entry]) => {
    const reading = byId.get(productId)!;
    if (!reading.everStocked || entry.wanted <= reading.available) return [];
    return [{ productId, name: entry.name || reading.name || reading.sku || 'Item', wanted: entry.wanted, available: reading.available, unit: reading.unit }];
  });
}

export function OneOffShortageNote({ shortages, saving }: { shortages: OneOffShortage[]; saving?: 'quote' | 'order' }) {
  if (!shortages.length) return null;
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-bg)] px-3 py-2 text-xs text-[var(--warning)]">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 space-y-0.5">
        {shortages.map((row) => (
          <p key={row.productId}><b>{row.name}</b>: {row.wanted} {row.unit} asked, only {row.available} {row.unit} left. It is a one-off item and will not be restocked.</p>
        ))}
        <p className="font-medium">{saving === 'order' ? 'The order will be refused for more than is left.' : 'You can still save the quote; an order for more than is left will be refused.'}</p>
      </div>
    </div>
  );
}

function signedInUser(): any {
  try { return JSON.parse(localStorage.getItem('user') || 'null'); } catch { return null; }
}
/** Product managers, and the owner and sales manager who take this call when an order is placed. */
export function canMakeRegular(user = signedInUser()) {
  return ['admin', 'owner', 'sales_manager'].includes(user?.role) || (user?.effectivePermissions || []).includes('products.manage');
}

/**
 * Shown under a refused order. When the refusal is a one-off shortage, users who may
 * take the call can say "Supplier can get more": the item becomes a regular item (all
 * history kept) and the order, placed again, waits for the rest with a purchase demand.
 */
export function SupplierCanGetMore({ error, onDone }: { error: unknown; onDone: (message: string) => void }) {
  const diagnostic = error ? describeApolloError(error) : null;
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState('');
  const [makeRegular, state] = useMutation(MAKE_PRODUCT_REGULAR);
  if (!diagnostic || diagnostic.code !== 'ONE_OFF_SHORT' || !diagnostic.field) return null;
  if (!canMakeRegular()) return <p className="text-xs text-[var(--ink-3)]">If the supplier can get more, ask the owner or the sales manager to mark it as a regular item.</p>;
  const confirm = async () => {
    setFailure('');
    try {
      const product = (await makeRegular({ variables: { id: diagnostic.field, reason: 'Supplier can get more (at order time)' } })).data?.makeProductRegular;
      setOpen(false);
      onDone(`${product?.sku || 'The item'} is now a regular item. Place the order again; what is short will wait for stock and go to purchase.`);
    } catch (err) {
      const d = describeApolloError(err, 'MakeProductRegular');
      setFailure(d.remediation || d.message);
    }
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--brand-400)] px-3 text-sm font-semibold text-[var(--brand-700)] hover:bg-[var(--brand-50)]">
        {state.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackagePlus className="h-4 w-4" />}Supplier can get more
      </button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Supplier can get more?"
        description="The item becomes a regular item: it can be reordered, shows low-stock alerts and appears on the website. Its history stays. Then place the order again; the part not in stock waits and goes to purchase."
        confirmLabel="Make it a regular item"
        busy={state.loading}
        onConfirm={confirm}
      >
        {failure ? <p role="alert" className="text-xs font-semibold text-[var(--danger)]">{failure}</p> : null}
      </ConfirmDialog>
    </>
  );
}

/**
 * "Make regular" on Product Master: a one-off that does come again becomes a normal
 * item (reorder, low-stock alerts, website), keeping all its history. An archived
 * (sold-out) one-off is brought back to active at the same time.
 */
export function MakeRegularButton({ productId, sku, onDone, className }: { productId: string; sku?: string; onDone: (product: any) => void; className?: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState('');
  const [makeRegular, state] = useMutation(MAKE_PRODUCT_REGULAR);
  if (!canMakeRegular()) return null;
  const confirm = async () => {
    setFailure('');
    try {
      const product = (await makeRegular({ variables: { id: productId, reason: reason.trim() || 'It does come again' } })).data?.makeProductRegular;
      setOpen(false); setReason('');
      onDone(product);
    } catch (err) {
      const d = describeApolloError(err, 'MakeProductRegular');
      setFailure(d.remediation || d.message);
    }
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className || 'inline-flex h-10 items-center gap-1.5 rounded-lg border border-[var(--line-strong)] px-4 text-sm font-semibold text-[var(--ink-2)] hover:bg-[var(--surface-2)]'}>
        <PackagePlus className="h-4 w-4" />Make regular
      </button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Make ${sku || 'this item'} a regular item?`}
        description="It can then be reordered, raises low-stock alerts and can appear on the website. Lots, quotes, orders and invoices stay as they are. A sold-out item that was archived comes back to active."
        confirmLabel="Make regular"
        busy={state.loading}
        onConfirm={confirm}
      >
        <label className="block text-xs font-semibold text-[var(--ink-3)]">Why (optional)
          <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="It does come again" className="mt-1 h-10 w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface)] px-3 text-sm font-normal text-[var(--ink)]" />
        </label>
        {failure ? <p role="alert" className="text-xs font-semibold text-[var(--danger)]">{failure}</p> : null}
      </ConfirmDialog>
    </>
  );
}
