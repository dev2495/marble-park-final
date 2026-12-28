'use client';

import { useMemo, useState } from 'react';
import { gql } from '@/lib/gql';
import { useQuery } from '@/hooks/use-query';
import { AlertTriangle, X } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { ReasonPicker } from '@/components/reasons/reason-picker';

// "Take N from SO/…" while an order is being made (plan section 5): when an item is short, show
// what is free and which orders hold it, and let the people allowed to move held stock take some.
// The new order is then created holding that stock, in the same transaction (`takeFrom`).

const STOCK_POSITIONS = gql`query OrderStockPositions($productIds: [ID!]!) { orderStockPositions(productIds: $productIds) }`;
const ME = gql`query TakeFromStockMe { me { id role effectivePermissions } }`;

export type TakeFromRow = { fromSalesOrderLineId: string; productId: string; quantity: number; orderNumber: string; unit: string };
export type ShortItem = { productId: string; sku: string; quantity: number };

/** What the API takes in `takeFrom`. */
export function takeFromInput(rows: TakeFromRow[]): string | undefined {
  const list = rows.filter((row) => row.quantity > 0).map(({ fromSalesOrderLineId, productId, quantity }) => ({ fromSalesOrderLineId, productId, quantity }));
  return list.length ? JSON.stringify(list) : undefined;
}

/** "Free: 0 · Held for other orders: SO/2026/0040 Best Paper Mills (promise 27/11) 50 Box", with Take buttons. */
export function TakeFromStock({ items, value, onChange, reason, onReasonChange, disabled = false }: {
  items: ShortItem[];
  value: TakeFromRow[];
  onChange: (rows: TakeFromRow[]) => void;
  reason: string;
  onReasonChange: (reason: string) => void;
  disabled?: boolean;
}) {
  const wanted = useMemo(() => {
    const map = new Map<string, ShortItem>();
    for (const item of items) {
      if (!item.productId || !(Number(item.quantity) > 0)) continue;
      const entry = map.get(item.productId) || { ...item, quantity: 0 };
      entry.quantity += Number(item.quantity);
      map.set(item.productId, entry);
    }
    return Array.from(map.values());
  }, [items]);
  const productIds = wanted.map((item) => item.productId).sort();
  const { data } = useQuery(STOCK_POSITIONS, { variables: { productIds }, skip: !productIds.length, fetchPolicy: 'cache-and-network', errorPolicy: 'ignore' });
  const { data: meData } = useQuery(ME, { errorPolicy: 'ignore' });
  const canTake = Boolean(meData?.me?.effectivePermissions?.includes('reservations.move'));
  const [pending, setPending] = useState<TakeFromRow | null>(null);
  const [draftReason, setDraftReason] = useState('');
  const positions: any[] = data?.orderStockPositions || [];

  const short = wanted.map((item) => {
    const position = positions.find((row) => row.productId === item.productId);
    if (!position) return null;
    const taken = value.filter((row) => row.productId === item.productId).reduce((sum, row) => sum + row.quantity, 0);
    // Two decimals: sq ft must not carry float noise into the request.
    const missing = Math.max(0, Math.round((item.quantity - Number(position.freeQuantity || 0) - taken) * 100) / 100);
    if (item.quantity <= Number(position.freeQuantity || 0) && !taken) return null;
    return { item, position, taken, missing };
  }).filter(Boolean) as Array<{ item: ShortItem; position: any; taken: number; missing: number }>;

  if (!short.length && !value.length) return null;

  const confirmTake = () => {
    if (!pending || !draftReason) return;
    onReasonChange(draftReason);
    onChange([...value.filter((row) => row.fromSalesOrderLineId !== pending.fromSalesOrderLineId), pending]);
    setPending(null);
  };

  return (
    <div className="stack-2 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-2 text-sm" data-testid="take-from-stock">
      {short.map(({ item, position, taken, missing }) => {
        const holders: any[] = (position.holders || []).filter((row: any) => !value.some((take) => take.fromSalesOrderLineId === row.salesOrderLineId));
        return (
          <div key={item.productId} className="stack-1">
            <p className="flex items-start gap-1.5 font-semibold text-[var(--warning-fg)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                {item.sku}: ordering {item.quantity} {position.unit}. Free: {position.freeQuantity}
                {holders.length ? <> · Held for other orders: {holders.map((row) => `${row.orderNumber} ${row.label}${row.promiseText ? ` (promise ${row.promiseText})` : ''} ${row.quantityText}`).join(' · ')}</> : null}
                {missing > 0 ? `. ${missing} ${position.unit} will wait for stock.` : '.'}
              </span>
            </p>
            {canTake && missing > 0 ? (
              <div className="flex flex-wrap gap-2 pl-5">
                {holders.slice(0, 4).map((row) => {
                  const quantity = Math.min(missing, Number(row.quantity || 0));
                  if (quantity <= 0) return null;
                  return (
                    <button key={row.salesOrderLineId} type="button" disabled={disabled}
                      onClick={() => { setDraftReason(''); setPending({ fromSalesOrderLineId: row.salesOrderLineId, productId: item.productId, quantity, orderNumber: row.orderNumber, unit: position.unit }); }}
                      className="inline-flex min-h-9 items-center rounded-lg border border-[var(--warning-border)] bg-[var(--surface)] px-2.5 text-xs font-black uppercase text-[var(--warning-fg)] disabled:opacity-50">
                      Take {quantity} from {row.orderNumber}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {taken > 0 ? <p className="pl-5 text-xs text-[var(--ink-3)]">Taking {taken} {position.unit} from other orders.</p> : null}
          </div>
        );
      })}
      {value.length ? (
        <ul className="stack-1 border-t border-[var(--warning-border)] pt-2 text-xs font-semibold text-[var(--ink-2)]">
          {value.map((row) => (
            <li key={row.fromSalesOrderLineId} className="flex items-center justify-between gap-2">
              <span>Take {row.quantity} {row.unit} from {row.orderNumber}. That order waits for it and gets the next stock first.</span>
              <button type="button" disabled={disabled} onClick={() => onChange(value.filter((take) => take.fromSalesOrderLineId !== row.fromSalesOrderLineId))} className="inline-flex min-h-8 items-center gap-1 text-[var(--brand-700)]" aria-label={`Do not take from ${row.orderNumber}`}>
                <X className="h-3.5 w-3.5" aria-hidden="true" />Undo
              </button>
            </li>
          ))}
          {reason ? <li className="text-[var(--ink-4)]">Reason: {reason}</li> : null}
        </ul>
      ) : null}
      <ConfirmDialog
        open={Boolean(pending)}
        onOpenChange={(next) => { if (!next) setPending(null); }}
        title={pending ? `Take ${pending.quantity} ${pending.unit} from ${pending.orderNumber}?` : ''}
        description={pending ? `${pending.orderNumber} waits for this stock again and gets the next that comes in. Its salesperson and the owner are told, with your reason. Nothing moves until you create this order.` : ''}
        confirmLabel="Take stock"
        confirmDisabled={!draftReason}
        onConfirm={confirmTake}
      >
        <ReasonPicker key={pending?.fromSalesOrderLineId} use="stock_move" label="Why is this stock moved?" suggested={reason.split(':')[0]} onChange={setDraftReason} />
      </ConfirmDialog>
    </div>
  );
}
