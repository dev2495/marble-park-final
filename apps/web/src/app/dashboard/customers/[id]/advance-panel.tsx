'use client';

import { useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { FileText } from 'lucide-react';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { ModeButtons } from '@/components/cash-orders/payment-fields';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { describeApolloError } from '@/lib/apollo-errors';
import { dayLabel, exactRupees, modeLabel } from '@/lib/payment-reminder';

const REFUND = gql`mutation RefundAdvance($id: ID!, $reason: String!, $mode: String, $shown: Float) { refundOrderAdvance(paymentId: $id, reason: $reason, refundMode: $mode, shownAmount: $shown) }`;
const from = (row: any) => (row.kind === 'cancelled' ? `${row.orderNumber} was cancelled` : row.kind === 'extra' ? `Paid above the bill of ${row.orderNumber}` : 'Not for an order yet');

/** The receipts behind "Advance with us", each with its paper and, for the owner, paying it back. */
export function AdvancePanel({ receipts, canRefund, onDone }: { receipts: any[]; canRefund: boolean; onDone: (message: string) => Promise<unknown> | void }) {
  const [target, setTarget] = useState<any>(null);
  const [mode, setMode] = useState('cash');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [refund, state] = useMutation(REFUND);
  const open = (row: any) => { setMode('cash'); setReason(''); setError(''); setTarget(row); };
  const confirm = async () => {
    if (!reason || state.loading) return;
    try {
      await refund({ variables: { id: target.paymentId, reason, mode, shown: Number(target.spare) } });
      await onDone(`${exactRupees(target.spare)} was paid back from ${target.receiptNumber}.`);
      setTarget(null);
    } catch (failure) { setError(describeApolloError(failure, 'RefundAdvance').message); }
  };
  return (
    <section aria-label="Advance with us" className="mp-panel p-4 sm:p-5">
      <h2 className="text-base font-semibold text-[var(--ink)]">Advance with us</h2>
      <p className="text-[13px] text-[var(--ink-3)]">Offered when their next order is made.</p>
      <ul className="mt-1 divide-y divide-[var(--line)]">
        {receipts.map((row) => (
          <li key={row.paymentId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5 text-sm">
            <div className="min-w-0"><b className="tabular-nums text-[var(--ink)]">{exactRupees(row.spare)}</b><p className="text-[13px] text-[var(--ink-3)]">{modeLabel(row.paymentMode)}, {dayLabel(row.receivedAt)}. {from(row)}.</p></div>
            <div className="ml-auto flex gap-2">
              <a href={`/api/pdf/receipt/${row.paymentId}`} target="_blank" rel="noreferrer" title={`Receipt ${row.receiptNumber}`} aria-label={`Receipt ${row.receiptNumber} as a PDF`} className="grid h-11 w-11 place-items-center rounded-lg border border-[var(--line)] text-[var(--ink-3)] hover:bg-[var(--bg-soft)]"><FileText className="h-4 w-4" aria-hidden="true" /></a>
              {canRefund ? <Button type="button" variant="outline" className="h-11" aria-label={`Pay back ${exactRupees(row.spare)} from ${row.receiptNumber}`} onClick={() => open(row)}>Pay back</Button> : null}
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDialog open={Boolean(target)} onOpenChange={(next) => { if (!next) setTarget(null); }} title={`Pay back ${exactRupees(target?.spare)}?`} description={`Records that this money from ${target?.receiptNumber || ''} went back to the customer. It shows in their ledger as money paid back, and cannot be undone.`}
        confirmLabel="Record it as paid back" cancelLabel="Keep the advance" tone="danger" busy={state.loading} confirmDisabled={!reason} onConfirm={confirm}>
        <div className="stack-4">
          <ModeButtons value={mode} onChange={setMode} without={['card', 'other']} legend="How you paid it back" />
          <ReasonPicker use="money_move" onChange={setReason} />
          {error ? <p role="alert" className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
        </div>
      </ConfirmDialog>
    </section>
  );
}
