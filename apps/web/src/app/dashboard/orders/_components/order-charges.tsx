'use client';

import { useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ReasonPicker } from '@/components/reasons/reason-picker';
import { ChargeLines, ChargesEditor, chargeRows, readChargeRows, type ChargeRow } from '@/components/cash-orders/charges-editor';
import { describeApolloError } from '@/lib/apollo-errors';
import { exactRupees } from '@/lib/payment-reminder';

const SET_CHARGES = gql`mutation SetOrderCharges($id: ID!, $charges: String!, $reason: String) { setOrderCharges(salesOrderId: $id, charges: $charges, reason: $reason) }`;

/** Goods, freight, loading and unloading, and the order total. Managers and owners can change the charges. */
export function OrderCharges({ detail, onChanged }: { detail: any; onChanged?: () => void | Promise<unknown> }) {
  const order = detail.order;
  const [rows, setRows] = useState<ChargeRow[] | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [save, state] = useMutation(SET_CHARGES);
  const total = Number(order.chargesTotal || 0);
  if (!total && !detail.canChangeCharges) return null;
  const goods = Math.round((Number(order.totalAmount || 0) - total) * 100) / 100;
  const next = readChargeRows(rows || []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (next.issue) return;
    setError('');
    try {
      const result = (await save({ variables: { id: order.id, charges: JSON.stringify(next.charges), reason: reason.trim() || null } })).data?.setOrderCharges;
      setRows(null);
      setNotice(result?.message || 'Charges saved.');
      await onChanged?.();
    } catch (failure) {
      setError(describeApolloError(failure, 'SetOrderCharges').message);
    }
  }

  return (
    <section className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4" aria-label="Order total">
      {notice ? <p role="status" className="mb-3 text-sm font-medium text-[var(--success-fg)]">{notice}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="w-full max-w-sm stack-1">
          <div className="flex justify-between gap-3 text-sm"><span className="text-[var(--ink-3)]">Goods, with GST</span><span className="tabular-nums text-[var(--ink)]">{exactRupees(goods)}</span></div>
          <ChargeLines charges={order.charges} />
          {!total ? <p className="text-sm text-[var(--ink-4)]">No freight, loading or unloading is charged.</p> : null}
          <div className="flex justify-between gap-3 border-t border-[var(--line)] pt-1 text-sm font-semibold"><span>Order total</span><span className="tabular-nums">{exactRupees(order.totalAmount)}</span></div>
        </div>
        {detail.canChangeCharges ? <Button type="button" variant="outline" className="min-h-11" onClick={() => { setRows(chargeRows(order.charges)); setReason(''); setError(''); setNotice(''); }}>{total ? 'Change charges' : 'Add freight or loading'}</Button> : null}
      </div>
      <Dialog open={rows !== null} onOpenChange={(open) => { if (!open && !state.loading) setRows(null); }} dismissOnOverlay={false}>
        <DialogContent showClose className="max-w-lg">
          {rows ? <form onSubmit={submit} className="stack-4">
            <DialogHeader>
              <DialogTitle>Charges on {order.orderNumber}</DialogTitle>
              <DialogDescription>What the customer pays for freight, loading and unloading. It is part of the order total and of what is still to pay.</DialogDescription>
            </DialogHeader>
            <ChargesEditor rows={rows} onChange={setRows} />
            {total ? <ReasonPicker use="charges_change" label="Why it changed (if needed)" required={false} onChange={setReason} /> : null}
            <p className="flex justify-between rounded-lg bg-[var(--bg-soft)] px-3 py-2 text-sm font-semibold"><span>New order total</span><span className="tabular-nums">{exactRupees(goods + next.total)}</span></p>
            {error ? <p role="alert" className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-sm font-medium text-[var(--danger-fg)]">{error}</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setRows(null)}>Cancel</Button>
              <Button type="submit" className="min-h-11" loading={state.loading} disabled={Boolean(next.issue)}>Save charges</Button>
            </DialogFooter>
          </form> : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
