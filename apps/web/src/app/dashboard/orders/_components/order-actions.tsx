'use client';

import { useEffect, useState, type ReactElement } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { useQuery } from '@/hooks/use-query';
import { AlertTriangle, Building2, MoreHorizontal, Truck } from 'lucide-react';
import { documentParty } from '@marble-park/pricing-contract/document-party';
import { BillToPicker, billToFromDocument, billToInput, type BillToValue } from '@/components/bill-to/bill-to-picker';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useBusyAction } from '@/hooks/use-busy-action';
import { describeApolloError } from '@/lib/apollo-errors';
import { DeliverCompleteDialog, IncreaseLineDialog, MoveStockDialog, ReduceLineDialog, ReleaseStockDialog } from './order-change-dialogs';

const SET_BILL_TO = gql`mutation SetSalesOrderBillTo($salesOrderId: ID!, $billTo: String) { setSalesOrderBillTo(salesOrderId: $salesOrderId, billTo: $billTo) }`;
const BATCH_WARNINGS = gql`query OrderBatchWarnings($salesOrderId: ID!) { orderBatchWarnings(salesOrderId: $salesOrderId) }`;

function hasRight(me: OrderActionContext['me'], key: string) {
  return Boolean(me?.effectivePermissions?.includes(key));
}

const actionButton = 'inline-flex min-h-10 items-center rounded-xl border border-[var(--line)] px-3 py-2 text-xs font-black uppercase disabled:opacity-50';

/**
 * Order changes on the order page (workstream F): bill-to and deliver-complete-only in the header;
 * move, release, increase and reduce on each line, and a warning when a line carries two batches.
 * The order page passes everything an action needs and calls `onChanged` after a change.
 * "Reserve now" sits beside these on the line (the page's own button, workstream A's re-run).
 */
export type OrderActionContext = {
  /** The whole `salesOrderDetail` result. */
  detail: any;
  /** Roles and rights of the signed-in user: { id, role, effectivePermissions }. */
  me: { id?: string; role?: string; effectivePermissions?: string[] } | null;
  /** Read the order again (and the next step) after a change. */
  onChanged: () => void | Promise<unknown>;
  /** Show a notice at the top of the page. */
  notify: (message: string) => void;
};

/** Buttons in the order header, beside Cancel order (bill-to change, deliver-complete only). */
export function HeaderActions({ detail, me, onChanged, notify }: OrderActionContext): ReactElement | null {
  const [dialog, setDialog] = useState<'' | 'bill-to' | 'deliver-complete'>('');
  const order = detail?.order || {};
  if (!hasRight(me, 'orders.amend') || order.status === 'cancelled') return null;
  const done = { onChanged, notify, onClose: () => setDialog('') };
  return (
    <>
      <button type="button" onClick={() => setDialog('bill-to')} className={actionButton} aria-label={`Bill to ${detail?.party?.label || 'customer'}. Change`}>
        <Building2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />Bill to · Change
      </button>
      <button type="button" onClick={() => setDialog('deliver-complete')} className={actionButton} aria-pressed={Boolean(order.deliverComplete)}>
        <Truck className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />{order.deliverComplete ? 'Allow part delivery' : 'Deliver complete only'}
      </button>
      <BillToDialog open={dialog === 'bill-to'} detail={detail} {...done} />
      <DeliverCompleteDialog open={dialog === 'deliver-complete'} order={order} {...done} />
    </>
  );
}

/** Who the order is made out to: until the first invoice, then locked (a credit note changes it). */
function BillToDialog({ open, detail, onChanged, notify, onClose }: { open: boolean; detail: any; onChanged: () => void | Promise<unknown>; notify: (message: string) => void; onClose: () => void }) {
  const [save] = useMutation(SET_BILL_TO);
  const busy = useBusyAction();
  const order = detail?.order || {};
  const customer = detail?.customer || null;
  const [value, setValue] = useState<BillToValue>(billToFromDocument(order.billTo));
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setValue(billToFromDocument(order.billTo)); setError('');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order.id]);
  const invoice = (detail?.money?.invoices || []).find((row: any) => row.status !== 'void');
  const lockedReason = invoice ? `Already invoiced to ${detail?.party?.billTo?.name || 'this name'} (${invoice.invoiceNumber}). Raise a credit note to change it.` : null;
  const changed = JSON.stringify(billToFromDocument(order.billTo)) !== JSON.stringify(value);
  const next = documentParty({ billTo: value }, customer || {});
  const confirm = () => busy.run('bill-to', async () => {
    setError('');
    try {
      await save({ variables: { salesOrderId: order.id, billTo: billToInput(value) } });
      await onChanged();
      notify(`${order.orderNumber} is now made out to ${next.billTo.name}.`);
      onClose();
    } catch (failure) {
      setError(describeApolloError(failure, 'SetSalesOrderBillTo').message);
    }
  });
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(value) => { if (!value) onClose(); }}
      title={`Bill ${order.orderNumber || 'this order'} to`}
      description="The name, GSTIN and address printed on this order and its invoices. The customer stays the contact person."
      confirmLabel={lockedReason ? 'Close' : 'Save bill-to'}
      busy={busy.isBusy('bill-to')}
      confirmDisabled={!lockedReason && !changed}
      onConfirm={lockedReason ? onClose : confirm}
    >
      <BillToPicker customer={customer} value={value} onChange={setValue} disabled={busy.isBusy('bill-to')} lockedReason={lockedReason} />
      {error ? <p role="alert" className="mt-2 text-sm font-semibold text-[var(--danger)]">{error}</p> : null}
    </ConfirmDialog>
  );
}

/** The actions cell of one line in the lines table (move, release, increase, reduce, reserve now). */
export function LineActions({ detail, me, onChanged, notify, line }: OrderActionContext & { line: any }): ReactElement | null {
  const [dialog, setDialog] = useState<'' | 'move' | 'release' | 'increase' | 'reduce'>('');
  const order = detail?.order || {};
  const { data, refetch } = useQuery(BATCH_WARNINGS, { variables: { salesOrderId: order.id }, skip: !order.id, errorPolicy: 'ignore', fetchPolicy: 'cache-and-network' });
  // The lots a line holds change with moves, fills and picks: read the warnings again then.
  const holdsKey = JSON.stringify([(line?.holds || []).map((row: any) => row.lotId), (line?.picks || []).map((row: any) => row.pickLineId)]);
  useEffect(() => { if (order.id) refetch().catch(() => undefined); }, [holdsKey, order.id, refetch]);
  const warning = (data?.orderBatchWarnings || []).find((row: any) => row.salesOrderLineId === line?.id);
  const live = !['cancelled', 'closed', 'delivered'].includes(String(order.status || ''));
  const canMove = hasRight(me, 'reservations.move') && live && Boolean(line?.productId) && Number(line?.ready || 0) >= 1;
  const canReduce = hasRight(me, 'orders.amend') && order.status !== 'cancelled' && line?.status !== 'cancelled' && Number(line?.ordered || 0) > Number(line?.sent || 0);
  // Special-order items (no product record) and an order that has fully left need a new order instead.
  const canIncrease = hasRight(me, 'orders.amend') && live && order.status !== 'dispatched' && Boolean(line?.productId) && line?.status !== 'cancelled' && Number(line?.ordered || 0) > 0;
  const done = { onChanged, notify, onClose: () => setDialog('') };
  return (
    <>
      {canMove || canIncrease || canReduce ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="inline-flex min-h-9 items-center rounded-lg border border-[var(--line)] px-2.5 text-xs font-black uppercase" aria-label={`Change ${line?.sku || 'line'}`}>
              <MoreHorizontal className="mr-1 h-3.5 w-3.5" aria-hidden="true" />Change
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canMove ? <DropdownMenuItem onSelect={() => setDialog('move')}>Move stock to another order</DropdownMenuItem> : null}
            {canMove ? <DropdownMenuItem onSelect={() => setDialog('release')}>Release to free stock</DropdownMenuItem> : null}
            {canIncrease ? <DropdownMenuItem onSelect={() => setDialog('increase')}>Increase quantity</DropdownMenuItem> : null}
            {canReduce ? <DropdownMenuItem danger onSelect={() => setDialog('reduce')}>Reduce or cancel line</DropdownMenuItem> : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {warning ? (
        <p className="flex w-full items-start gap-1 text-xs font-semibold text-[var(--warning-fg)]" role="note">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{warning.text}
        </p>
      ) : null}
      {canMove ? <MoveStockDialog open={dialog === 'move'} line={line} order={order} {...done} /> : null}
      {canMove ? <ReleaseStockDialog open={dialog === 'release'} line={line} order={order} {...done} /> : null}
      {canIncrease ? <IncreaseLineDialog open={dialog === 'increase'} line={line} order={order} {...done} /> : null}
      {canReduce ? <ReduceLineDialog open={dialog === 'reduce'} line={line} order={order} {...done} /> : null}
    </>
  );
}
