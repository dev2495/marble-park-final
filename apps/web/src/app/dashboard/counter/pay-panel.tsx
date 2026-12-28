'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ModeButtons } from '@/components/cash-orders/payment-fields';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { PAYMENT_MODES, exactRupees, modeLabel } from '@/lib/payment-reminder';
import { mobileKey } from '@/lib/customer-display';
import { cn } from '@/lib/utils';
import { CHEQUE_NEEDS_MOBILE, paidAmounts, type Buyer, type Paid } from './counter-state';

const RARE = ['cheque', 'neft', 'rtgs', 'bank_transfer', 'other'];
const choice = (on: boolean) => cn('min-h-11 rounded-md px-2 text-sm font-semibold focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]', on ? 'bg-[var(--surface)] text-[var(--ink)] shadow-[var(--sh-sm)]' : 'text-[var(--ink-3)] hover:text-[var(--ink)]');

/** Who buys, GST or not, and how they paid. */
export function PayPanel({ buyer, onBuyer, known, looking, noGst, onNoGst, goods, gst, total, rows, onRows, notMine, ask, disabled }: {
  buyer: Buyer; onBuyer: (next: Buyer) => void; known: { id: string; name: string; city?: string } | null; looking: boolean;
  noGst: boolean; onNoGst: (next: boolean) => void; goods: number; gst: number; total: number;
  rows: Paid[]; onRows: (next: Paid[]) => void; notMine: string[]; ask: string | null; disabled: boolean;
}) {
  const [more, setMore] = useState(false);
  const amounts = paidAmounts(rows, total);
  const set = (index: number, patch: Partial<Paid>) => onRows(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  const [given, setGiven] = useState('');
  // The next sale starts with an empty box.
  useEffect(() => { if (!total) setGiven(''); }, [total]);
  const cashAt = rows.findIndex((row) => row.mode === 'cash');
  const cashDue = cashAt < 0 ? 0 : amounts[cashAt];
  const rare = more || rows.some((row) => RARE.includes(row.mode));
  const noCheque = !mobileKey(buyer.mobile);
  const without = [...notMine, ...(rare ? [] : RARE), ...(noCheque ? ['cheque'] : [])];
  const typedMobile = Boolean(buyer.mobile.trim());
  const isNew = Boolean(mobileKey(buyer.mobile)) && !looking && !known;
  return (
    <fieldset disabled={disabled} className="min-w-0 stack-5">
      <div>
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold text-[var(--ink)]">To pay</h2>
          <p aria-live="polite" className="text-2xl font-bold tabular-nums text-[var(--ink)]">{exactRupees(total)}</p>
        </div>
        {noGst ? <p className="mt-1 text-sm text-[var(--ink-3)]">Bill without GST</p> : <p className="mt-1 text-sm tabular-nums text-[var(--ink-3)]">Goods {exactRupees(goods)}, GST {exactRupees(gst)}</p>}
        <div role="group" aria-label="Bill" className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-[var(--bg-soft)] p-1">
          <button type="button" aria-pressed={!noGst} onClick={() => onNoGst(false)} className={choice(!noGst)}>GST bill</button>
          <button type="button" aria-pressed={noGst} onClick={() => onNoGst(true)} className={choice(noGst)}>Without GST</button>
        </div>
      </div>

      <div className="stack-3">
        <Field label="Customer mobile" hint={typedMobile ? undefined : 'Leave empty for a walk-in.'} error={typedMobile && buyer.mobile.replace(/\D/g, '').length >= 10 && !mobileKey(buyer.mobile) ? 'Check the number. It needs 10 digits.' : undefined}>
          <Input id="counter-mobile" value={buyer.mobile} onChange={(event) => onBuyer({ ...buyer, mobile: event.target.value })} inputMode="tel" autoComplete="off" maxLength={20} className="h-11 tabular-nums" />
        </Field>
        {looking ? <p role="status" className="text-sm text-[var(--ink-4)]">Looking up the number…</p> : null}
        {known ? <p className="text-sm font-medium text-[var(--ink-2)]"><Link href={`/dashboard/customers/${known.id}`} target="_blank" className="font-semibold text-[var(--brand-700)] underline-offset-4 hover:underline">{known.name}</Link>{known.city ? `, ${known.city}` : ''}</p> : null}
        {isNew ? <Field label="Customer name" required hint="This number is new. They are saved as a customer with this sale."><Input value={buyer.name} onChange={(event) => onBuyer({ ...buyer, name: event.target.value })} maxLength={160} autoComplete="off" className="h-11" /></Field> : null}
      </div>

      {notMine.includes('cash') ? <p className="rounded-lg bg-[var(--bg-soft)] px-3 py-2 text-sm text-[var(--ink-2)]">You cannot take cash. If the customer pays in cash, ask {ask || 'an owner'} to make the sale.</p> : null}
      {rows.map((row, index) => {
        const info = PAYMENT_MODES.find((mode) => mode.value === row.mode);
        return (
          <div key={index} className={cn('stack-3', index > 0 && 'border-t border-[var(--line)] pt-4')}>
            <ModeButtons value={row.mode} onChange={(mode) => set(index, { mode, reference: '' })} without={without} legend={rows.length === 1 ? 'How they paid' : index === 0 ? 'First payment' : 'The rest'} />
            {rows.length > 1 ? (index === 0
              ? <Field label="Amount (₹)" required><Input value={row.amount} onChange={(event) => set(0, { amount: event.target.value.replace(/[^\d.]/g, '') })} inputMode="decimal" autoComplete="off" className="h-11 text-lg font-semibold tabular-nums" /></Field>
              : <p className="text-sm text-[var(--ink-2)]">{modeLabel(row.mode)} <b className="tabular-nums">{exactRupees(amounts[1])}</b></p>) : null}
            {info?.needsReference ? <Field label={info.referenceLabel || 'Reference'} required><Input value={row.reference} onChange={(event) => set(index, { reference: event.target.value })} maxLength={120} autoComplete="off" className="h-11" /></Field> : null}
          </div>
        );
      })}
      {cashDue > 0 ? <CashGiven due={cashDue} given={given} onGiven={setGiven} /> : null}
      {rare && noCheque ? <p className="text-sm text-[var(--ink-3)]">{CHEQUE_NEEDS_MOBILE}</p> : null}
      <div className="flex flex-wrap gap-x-5">
        <Button type="button" variant="link" className="h-11 px-0" onClick={() => onRows(rows.length > 1 ? [{ ...rows[0], amount: '' }] : [rows[0], { mode: rows[0].mode === 'upi' ? (notMine.includes('cash') ? 'card' : 'cash') : 'upi', amount: '', reference: '' }])}>{rows.length > 1 ? 'Paid in one way' : 'Paid in two ways'}</Button>
        {rare ? null : <Button type="button" variant="link" className="h-11 px-0" onClick={() => setMore(true)}>Cheque or bank</Button>}
      </div>
    </fieldset>
  );
}

/** Notes a customer would hand over for this amount: the next ₹100, ₹500 and ₹2,000 (four ₹500 notes). */
export function likelyNotes(due: number): number[] {
  return Array.from(new Set([100, 500, 2000].map((note) => Math.ceil(due / note) * note))).filter((value) => value > due);
}

/** Works out the change. It is only a help on the screen: the sale saves the amount due, not the notes given. */
function CashGiven({ due, given, onGiven }: { due: number; given: string; onGiven: (next: string) => void }) {
  const back = Math.round((Number(given || 0) - due) * 100) / 100;
  return (
    <div className="stack-2 rounded-lg bg-[var(--bg-soft)] p-3">
      <Field label="Cash given (₹)" hint="To work out the change. It is not saved.">
        <Input id="counter-cash-given" value={given} onChange={(event) => onGiven(event.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" autoComplete="off" className="h-11 text-lg font-semibold tabular-nums" />
      </Field>
      <div role="group" aria-label="Common amounts" className="flex flex-wrap gap-2">
        {likelyNotes(due).map((value) => <Button key={value} type="button" variant="outline" className="h-11 tabular-nums" onClick={() => onGiven(String(value))}>{exactRupees(value)}</Button>)}
      </div>
      {given ? <p role="status" className="flex items-baseline justify-between gap-3 text-sm text-[var(--ink-2)]">{back >= 0 ? 'Give back' : 'Still short'} <b className={cn('text-xl tabular-nums', back >= 0 ? 'text-[var(--ink)]' : 'text-[var(--danger-fg)]')}>{exactRupees(Math.abs(back))}</b></p> : null}
    </div>
  );
}
