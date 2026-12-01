'use client';

import Link from 'next/link';
import { gql, useQuery } from '@apollo/client';
import { AlertTriangle, IndianRupee } from 'lucide-react';
import { Field } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';

// Checks shown in the dispatch pick-list and challan flows (decisions 3 and 6):
// two batches on one order line (warn only), and the owner's override of "deliver complete only".

const BATCH_WARNINGS = gql`query DispatchBatchWarnings($salesOrderId: ID!, $pickListId: ID) { orderBatchWarnings(salesOrderId: $salesOrderId, pickListId: $pickListId) }`;
const ME = gql`query DispatchChecksMe { me { id role } }`;
const ORDER_BALANCE = gql`query DispatchOrderBalance($id: ID!) { orderMoney(salesOrderId: $id) }`;

const rupees = (value: unknown) => `₹${Math.round(Number(value || 0)).toLocaleString('en-IN')}`;

/**
 * "Cash order · Balance due ₹X": information only. Goods may go on a challan and leave
 * without full payment; the order then shows under Payment due until it is paid.
 */
export function CashBalanceNote({ due, orderId, className = '' }: { due: number; orderId?: string | null; className?: string }) {
  if (!(due > 0)) return null;
  return (
    <p role="note" className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-2 text-xs font-semibold text-[var(--warning-fg)] ${className}`}>
      <IndianRupee className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Cash order · <b className="tabular-nums">Balance due {rupees(due)}</b>. It can be dispatched; collect the balance after.</span>
      {orderId ? <Link href={`/dashboard/orders/${orderId}?tab=money`} className="font-black underline">Money</Link> : null}
    </p>
  );
}

/** The same note for the dispatch screens, read from the order's money position (cash orders only). */
export function OrderBalanceNote({ salesOrderId, className = '' }: { salesOrderId?: string | null; className?: string }) {
  const { data } = useQuery(ORDER_BALANCE, { variables: { id: salesOrderId }, skip: !salesOrderId, errorPolicy: 'ignore', fetchPolicy: 'cache-and-network' });
  const money = data?.orderMoney;
  if (!money || money.paymentMode !== 'cash' || money.status === 'cancelled') return null;
  return <CashBalanceNote due={Number(money.balance || 0)} orderId={salesOrderId} className={className} />;
}

/** "2 batches: GRN/2026/0012-001 (shade A), GRN/2026/0019-002 (shade B). Check shades match before sending." */
export function BatchWarningList({ salesOrderId, pickListId, className = '' }: { salesOrderId?: string | null; pickListId?: string | null; className?: string }) {
  const { data } = useQuery(BATCH_WARNINGS, { variables: { salesOrderId, pickListId: pickListId || null }, skip: !salesOrderId, errorPolicy: 'ignore', fetchPolicy: 'cache-and-network' });
  const warnings: any[] = data?.orderBatchWarnings || [];
  if (!warnings.length) return null;
  return (
    <ul className={`space-y-1 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-2 text-xs font-semibold text-[var(--warning-fg)] ${className}`} role="note" aria-label="Batches to check">
      {warnings.map((row) => (
        <li key={row.salesOrderLineId} className="flex items-start gap-1.5">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span><b>{row.sku}</b>: {row.text}</span>
        </li>
      ))}
    </ul>
  );
}

/** True when the server refused a part challan because the order is deliver complete only. */
export function isDeliverCompleteRefusal(message: unknown) {
  return /is set to deliver complete only/i.test(String(message || ''));
}

/** After a deliver-complete refusal: an owner (or admin) may send the part anyway, with a reason. */
export function DeliverCompleteOverride({ errorMessage, value, onChange }: { errorMessage?: string | null; value: string; onChange: (value: string) => void }) {
  const { data } = useQuery(ME, { errorPolicy: 'ignore' });
  if (!isDeliverCompleteRefusal(errorMessage)) return null;
  const role = String(data?.me?.role || '');
  if (!['owner', 'admin'].includes(role)) {
    return <p className="text-xs font-semibold text-[var(--ink-3)]">Ask the owner to send this part, or wait until the whole order is ready.</p>;
  }
  return (
    <Field label="Send this part anyway: reason (owner)" htmlFor="deliver-complete-override" hint="Recorded on the order's history. Press Create challan again." required>
      <Textarea id="deliver-complete-override" rows={2} value={value} onChange={(event) => onChange(event.target.value)} placeholder="For example: site asked for the first lot today" />
    </Field>
  );
}
