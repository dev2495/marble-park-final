'use client';

import { useEffect, useMemo, useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { useBusyAction } from '@/hooks/use-busy-action';
import { describeApolloError } from '@/lib/apollo-errors';
import { money, qtyText } from './order-format';
import { isStone, tooPrecise } from '@/lib/stone';

// Order changes from the order page: move held stock, release it, reduce or cancel a line,
// deliver-complete-only. Each asks for a reason, shows the server's words on a refusal and,
// on success, reads the order again before saying what happened.

export const MOVE_ORDER_STOCK = gql`mutation MoveOrderStock($input: MoveOrderStockInput!) { moveOrderStock(input: $input) }`;
export const RELEASE_ORDER_STOCK = gql`mutation ReleaseOrderStock($input: ReleaseOrderStockInput!) { releaseOrderStock(input: $input) }`;
export const REDUCE_ORDER_LINE = gql`mutation ReduceOrderLine($input: ReduceOrderLineInput!) { reduceOrderLine(input: $input) }`;
export const INCREASE_ORDER_LINE = gql`mutation IncreaseOrderLine($input: IncreaseOrderLineInput!) { increaseOrderLine(input: $input) }`;
export const SET_DELIVER_COMPLETE = gql`mutation SetOrderDeliverComplete($salesOrderId: ID!, $value: Boolean!, $reason: String) { setOrderDeliverComplete(salesOrderId: $salesOrderId, value: $value, reason: $reason) }`;
const WAITING_FOR = gql`query OrderLinesWaitingFor($productId: ID!, $excludeSalesOrderId: ID) { orderLinesWaitingFor(productId: $productId, excludeSalesOrderId: $excludeSalesOrderId) }`;

type Done = { onChanged: () => void | Promise<unknown>; notify: (message: string) => void; onClose: () => void };

function newKey() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
}

function ErrorText({ text }: { text: string }) {
  return text ? <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{text}</p> : null;
}

/** What was typed, or NaN: whole units, or sq ft with at most two decimals for stone. */
function typedQuantity(value: string, line: any) {
  const number = Number(value);
  return value.trim() !== '' && Number.isFinite(number) && (isStone(line) ? !tooPrecise(number) : Number.isInteger(number)) ? number : NaN;
}
/** What can be typed at most: whole units, or everything there is for stone. */
const mostOf = (value: unknown, line: any) => (isStone(line) ? Number(value || 0) : Math.floor(Number(value || 0)));
const boxProps = (line: any) => ({ step: isStone(line) ? 0.01 : 1, inputMode: isStone(line) ? 'decimal' as const : 'numeric' as const });
const smallest = (line: any) => (isStone(line) ? 0.01 : 1);

/** Move held stock (not on a pick list) to another order waiting for the same item. */
export function MoveStockDialog({ open, line, order, onChanged, notify, onClose }: Done & { open: boolean; line: any; order: any }) {
  const [move] = useMutation(MOVE_ORDER_STOCK);
  const busy = useBusyAction();
  const [search, setSearch] = useState('');
  const [targetId, setTargetId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState(newKey);
  const { data, loading } = useQuery(WAITING_FOR, { variables: { productId: line?.productId, excludeSalesOrderId: order?.id }, skip: !open || !line?.productId, fetchPolicy: 'network-only' });
  const targets: any[] = useMemo(() => {
    const rows: any[] = data?.orderLinesWaitingFor || [];
    const text = search.trim().toLowerCase();
    return text ? rows.filter((row) => `${row.orderNumber} ${row.label}`.toLowerCase().includes(text)) : rows;
  }, [data, search]);
  const target = (data?.orderLinesWaitingFor || []).find((row: any) => row.salesOrderLineId === targetId) || null;
  useEffect(() => {
    if (!open) return;
    setSearch(''); setTargetId(''); setReason(''); setError(''); setKey(newKey());
    setQuantity(String(mostOf(line?.ready, line)));
  }, [open, line?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a refresh behind the form must not clear what was typed
  const qty = typedQuantity(quantity, line);
  const max = Math.min(mostOf(line?.ready, line), target ? Number(target.waitingQuantity || 0) : Infinity);
  const valid = Boolean(target) && qty > 0 && qty <= max && Boolean(reason);

  const confirm = () => busy.run('move', async () => {
    setError('');
    try {
      const result = (await move({ variables: { input: { fromSalesOrderLineId: line.id, toSalesOrderLineId: target.salesOrderLineId, quantity: qty, reason, idempotencyKey: key } } })).data?.moveOrderStock;
      await onChanged();
      notify(result?.message || `Stock moved to ${target.orderNumber}.`);
      onClose();
    } catch (failure) {
      setError(describeApolloError(failure, 'MoveOrderStock').message);
    }
  });

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={`Move ${line?.sku || ''} to another order`}
      description={`${order?.orderNumber} holds ${qtyText(line?.ready, line)} that is not on a pick list. ${order?.orderNumber} then waits for what you move and gets the next stock first. Its salesperson is told.`}
      confirmLabel="Move stock"
      busy={busy.isBusy('move')}
      confirmDisabled={!valid}
      onConfirm={confirm}
    >
      <div className="stack-3">
        <Field label="Order waiting for this item" htmlFor="move-search">
          <Input type="search" id="move-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search order number or customer" />
        </Field>
        <ul className="max-h-48 stack-1 overflow-y-auto" role="listbox" aria-label="Orders waiting for this item">
          {targets.map((row) => (
            <li key={row.salesOrderLineId}>
              <button type="button" role="option" aria-selected={row.salesOrderLineId === targetId} onClick={() => { setTargetId(row.salesOrderLineId); if (qty > Number(row.waitingQuantity)) setQuantity(String(row.waitingQuantity)); }}
                className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${row.salesOrderLineId === targetId ? 'border-[var(--brand-700)] bg-[var(--bg-soft)]' : 'border-[var(--line)]'}`}>
                <span className="block font-bold text-[var(--ink)]">{row.orderNumber} · {row.label}</span>
                <span className="block text-xs text-[var(--ink-4)]">Waits {row.waitingText}{row.area ? ` · ${row.area}` : ''}{row.promiseText ? ` · promise ${row.promiseText}` : ''}{row.owed ? ' · owed' : ''}</span>
              </button>
            </li>
          ))}
          {loading ? <li className="px-1 text-xs text-[var(--ink-4)]">Looking for orders…</li> : null}
          {!loading && !targets.length ? <li className="px-1 text-xs text-[var(--ink-4)]">No other order is waiting for {line?.sku}.</li> : null}
        </ul>
        <Field label={`Quantity (${line?.unitLabel || 'units'})`} htmlFor="move-qty" hint={target ? `Up to ${max} ${line?.unitLabel || ''}` : undefined}>
          <Input id="move-qty" type="number" min={smallest(line)} {...boxProps(line)} value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </Field>
        <ReasonPicker use="stock_move" label="Why is this stock moved?" onChange={setReason} />
        <ErrorText text={error} />
      </div>
    </ConfirmDialog>
  );
}

/** Put held stock back on the shelf; the line waits for it again and other waiting orders get it first. */
export function ReleaseStockDialog({ open, line, order, onChanged, notify, onClose }: Done & { open: boolean; line: any; order: any }) {
  const [release] = useMutation(RELEASE_ORDER_STOCK);
  const busy = useBusyAction();
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState(newKey);
  useEffect(() => {
    if (!open) return;
    setReason(''); setError(''); setKey(newKey()); setQuantity(String(mostOf(line?.ready, line)));
  }, [open, line?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a refresh behind the form must not clear what was typed
  const qty = typedQuantity(quantity, line);
  const valid = qty > 0 && qty <= mostOf(line?.ready, line) && Boolean(reason);
  const confirm = () => busy.run('release', async () => {
    setError('');
    try {
      const result = (await release({ variables: { input: { salesOrderLineId: line.id, quantity: qty, reason, idempotencyKey: key } } })).data?.releaseOrderStock;
      await onChanged();
      notify(result?.message || 'Stock released.');
      onClose();
    } catch (failure) {
      setError(describeApolloError(failure, 'ReleaseOrderStock').message);
    }
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={`Release ${line?.sku || ''} to free stock?`}
      description={`The stock goes back on the shelf and ${order?.orderNumber} waits for it again. Other orders waiting for this item get it first, by promise date and age. The salesperson is told.`}
      confirmLabel="Release stock"
      tone="danger"
      busy={busy.isBusy('release')}
      confirmDisabled={!valid}
      onConfirm={confirm}
    >
      <div className="stack-3">
        <Field label={`Quantity (${line?.unitLabel || 'units'})`} htmlFor="release-qty" hint={`Up to ${mostOf(line?.ready, line)} ${line?.unitLabel || ''} not on a pick list`}>
          <Input id="release-qty" type="number" min={smallest(line)} {...boxProps(line)} value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </Field>
        <ReasonPicker use="stock_move" label="Why is this stock released?" onChange={setReason} />
        <ErrorText text={error} />
      </div>
    </ConfirmDialog>
  );
}

/** Reduce one line (0 cancels it), with a preview of the money change. */
export function ReduceLineDialog({ open, line, order, onChanged, notify, onClose }: Done & { open: boolean; line: any; order: any }) {
  const [reduce] = useMutation(REDUCE_ORDER_LINE);
  const busy = useBusyAction();
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState(newKey);
  useEffect(() => {
    if (!open) return;
    setReason(''); setError(''); setKey(newKey()); setQuantity(String(Number(line?.ordered || 0)));
  }, [open, line?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a refresh behind the form must not clear what was typed
  const ordered = Number(line?.ordered || 0);
  // From the server, in pieces and rounded up: a part box the customer kept still needs its full box here.
  const lowest = Number(line?.lowestQuantity ?? line?.sent ?? 0);
  const qty = typedQuantity(quantity, line);
  const valid = qty >= lowest && qty < ordered && Boolean(reason);
  const lineTotal = Number(line?.lineTotal || 0);
  const newLineTotal = Number.isFinite(qty) && ordered > 0 ? (lineTotal * qty) / ordered : lineTotal;
  const orderTotal = Number(order?.totalAmount || 0);
  const newOrderTotal = orderTotal - lineTotal + newLineTotal;
  const removed = Number.isFinite(qty) ? Math.max(0, ordered - qty) : 0;
  const fromWaiting = Math.min(Number(line?.waiting || 0), removed);
  const fromHeld = Math.max(0, removed - fromWaiting);
  const confirm = () => busy.run('reduce', async () => {
    setError('');
    try {
      const result = (await reduce({ variables: { input: { salesOrderLineId: line.id, newQuantity: qty, reason, idempotencyKey: key } } })).data?.reduceOrderLine;
      await onChanged();
      notify(result?.message || 'Line changed.');
      onClose();
    } catch (failure) {
      setError(describeApolloError(failure, 'ReduceOrderLine').message);
    }
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={`Reduce or cancel ${line?.sku || 'this line'}`}
      description={`Ordered ${qtyText(ordered, line)}${lowest > 0 ? `, ${line?.sentText || qtyText(lowest, line)} already sent. The line cannot go below ${qtyText(lowest, line)}` : ''}.${lowest > 0 ? '' : ' Enter 0 to cancel the line.'} Not possible once an invoice covers the line.`}
      confirmLabel={qty === 0 ? 'Cancel line' : 'Reduce line'}
      tone="danger"
      busy={busy.isBusy('reduce')}
      confirmDisabled={!valid}
      onConfirm={confirm}
    >
      <div className="stack-3">
        <Field label={`New quantity (${line?.unitLabel || 'units'})`} htmlFor="reduce-qty">
          <Input id="reduce-qty" type="number" min={lowest} max={Math.max(0, ordered - smallest(line))} {...boxProps(line)} value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </Field>
        {Number.isFinite(qty) && qty < ordered && qty >= lowest ? (
          <div className="rounded-lg border border-[var(--line)] bg-[var(--bg-soft)] px-3 py-2 text-xs font-semibold text-[var(--ink-3)]" aria-live="polite">
            <p>Line {money(lineTotal)} → <b className="text-[var(--ink)]">{money(newLineTotal)}</b> · Order {money(orderTotal)} → <b className="text-[var(--ink)]">{money(newOrderTotal)}</b></p>
            <p className="mt-1">{[fromWaiting > 0 ? `${qtyText(fromWaiting, line)} no longer waited for` : '', fromHeld > 0 ? `${qtyText(fromHeld, line)} of held stock goes back on the shelf` : ''].filter(Boolean).join('; ') || 'No stock changes.'}</p>
          </div>
        ) : null}
        <ReasonPicker use="line_reduce" label="Why is it reduced?" onChange={setReason} />
        <ErrorText text={error} />
      </div>
    </ConfirmDialog>
  );
}

/** Order more of one line at the order's own rate, with a preview of the money change. */
export function IncreaseLineDialog({ open, line, order, onChanged, notify, onClose }: Done & { open: boolean; line: any; order: any }) {
  const [increase] = useMutation(INCREASE_ORDER_LINE);
  const busy = useBusyAction();
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [key, setKey] = useState(newKey);
  useEffect(() => {
    if (!open) return;
    setReason(''); setError(''); setKey(newKey()); setQuantity(String(Number(line?.ordered || 0)));
  }, [open, line?.id]); // eslint-disable-line react-hooks/exhaustive-deps -- a refresh behind the form must not clear what was typed
  const ordered = Number(line?.ordered || 0);
  const qty = typedQuantity(quantity, line);
  const more = qty > ordered;
  const lineTotal = Number(line?.lineTotal || 0);
  const newLineTotal = more && ordered > 0 ? (lineTotal * qty) / ordered : lineTotal;
  const orderTotal = Number(order?.totalAmount || 0);
  const confirm = () => busy.run('increase', async () => {
    setError('');
    try {
      const result = (await increase({ variables: { input: { salesOrderLineId: line.id, newQuantity: qty, reason, idempotencyKey: key } } })).data?.increaseOrderLine;
      await onChanged();
      notify(result?.message || 'Line changed.');
      onClose();
    } catch (failure) {
      setError(describeApolloError(failure, 'IncreaseOrderLine').message);
    }
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={`Increase ${line?.sku || 'this line'}`}
      description={`Ordered ${qtyText(ordered, line)}. The extra is added at this order's own rate. Free stock is held for it first; the rest waits and shows in Procurement, To order.`}
      confirmLabel="Increase line"
      busy={busy.isBusy('increase')}
      confirmDisabled={!more || !reason}
      onConfirm={confirm}
    >
      <div className="stack-3">
        <Field label={`New total quantity (${line?.unitLabel || 'units'})`} htmlFor="increase-qty" hint={more ? `${qtyText(qty - ordered, line)} more` : `Enter more than ${ordered}`}>
          <Input id="increase-qty" type="number" min={ordered + smallest(line)} {...boxProps(line)} value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        </Field>
        {more ? (
          <div className="rounded-lg border border-[var(--line)] bg-[var(--bg-soft)] px-3 py-2 text-xs font-semibold text-[var(--ink-3)]" aria-live="polite">
            <p>Line {money(lineTotal)} → <b className="text-[var(--ink)]">{money(newLineTotal)}</b> · Order {money(orderTotal)} → <b className="text-[var(--ink)]">{money(orderTotal - lineTotal + newLineTotal)}</b></p>
          </div>
        ) : null}
        <ReasonPicker use="line_increase" label="Why is it increased?" onChange={setReason} />
        <ErrorText text={error} />
      </div>
    </ConfirmDialog>
  );
}

/** Turn "Deliver complete only" on or off, with a reason. */
export function DeliverCompleteDialog({ open, order, onChanged, notify, onClose }: Done & { open: boolean; order: any }) {
  const [setValue] = useMutation(SET_DELIVER_COMPLETE);
  const busy = useBusyAction();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { if (open) { setReason(''); setError(''); } }, [open]);
  const next = !order?.deliverComplete;
  const confirm = () => busy.run('deliver-complete', async () => {
    setError('');
    try {
      await setValue({ variables: { salesOrderId: order.id, value: next, reason: reason.trim() } });
      await onChanged();
      notify(next ? `${order.orderNumber} is set to deliver complete only. Only an owner can send part of it.` : `${order.orderNumber} can be delivered in parts again.`);
      onClose();
    } catch (failure) {
      setError(describeApolloError(failure, 'SetOrderDeliverComplete').message);
    }
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(value) => { if (!value) onClose(); }}
      title={next ? 'Deliver complete only?' : 'Allow part deliveries?'}
      description={next ? 'Dispatch cannot send part of this order. An owner can still allow it for one slip, with a reason.' : 'Dispatch can send this order in parts again.'}
      confirmLabel={next ? 'Deliver complete only' : 'Allow part deliveries'}
      busy={busy.isBusy('deliver-complete')}
      confirmDisabled={!reason.trim()}
      onConfirm={confirm}
    >
      <ReasonPicker key={`${order?.id}-${next}`} use="complete_only" onChange={setReason} />
      <ErrorText text={error} />
    </ConfirmDialog>
  );
}
