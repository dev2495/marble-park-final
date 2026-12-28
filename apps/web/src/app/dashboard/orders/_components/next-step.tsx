'use client';

import Link from 'next/link';
import { ArrowRight, Loader2, PackageCheck } from 'lucide-react';
import { unitWord } from './order-format';

/** What `orderNextSteps` returns for one order. */
export type NextStep = {
  salesOrderId: string;
  orderNumber?: string;
  action: string;
  label: string | null;
  href: string | null;
  tone: 'primary' | 'info' | 'warning' | 'success' | 'neutral';
  waitingText: string | null;
};

/** What `waitingOrdersWithFreeStock` returns for one waiting line (quantities in the line's selling unit). */
export type FreeStockRow = {
  salesOrderId: string;
  orderNumber: string;
  salesOrderLineId?: string;
  sku?: string;
  unit?: string;
  waitingQuantity?: number;
  freeQuantity?: number;
  canFillQuantity: number;
};

const TONE: Record<string, string> = {
  primary: 'border-transparent bg-[var(--brand-600)] text-white hover:bg-[var(--brand-700)]',
  info: 'border-[var(--info-border)] bg-[var(--info-bg)] text-[var(--info-fg)] hover:brightness-95',
  warning: 'border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--warning-fg)] hover:brightness-95',
  success: 'border-[var(--success-border)] bg-[var(--success-bg)] text-[var(--success-fg)]',
  neutral: 'border-[var(--line)] bg-[var(--muted)] text-[var(--ink-3)]',
};
const BUTTON = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-black uppercase tracking-wider transition';

/** "100 Box" or "12 pc · 3 Box": what free stock could fill for one order, per unit. */
export function reserveNowText(rows: FreeStockRow[], salesOrderId: string): string {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (row.salesOrderId !== salesOrderId || !(Number(row.canFillQuantity) > 0)) continue;
    const unit = unitWord(row.unit);
    totals.set(unit, (totals.get(unit) || 0) + Number(row.canFillQuantity));
  }
  return Array.from(totals.entries()).map(([unit, quantity]) => `${Number(quantity.toFixed(2)).toLocaleString('en-IN')} ${unit}`).join(' · ');
}

/**
 * The one next step for an order: a link coloured by how urgent it is, or only the wait
 * ("Waiting: PO/2026/0012, ETA 2 Dec") when there is nothing for staff to do. When free
 * stock sits on the shelf while the order waits, "Reserve N now" comes first.
 */
export function NextStepAction({ step, reserve, className = '' }: {
  step?: NextStep | null;
  reserve?: { text: string; busy?: boolean; disabled?: boolean; onClick: () => void } | null;
  className?: string;
}) {
  if (!step && !reserve) return null;
  return (
    <div className={`flex min-w-0 flex-col items-start gap-1.5 ${className}`}>
      {reserve ? (
        <button type="button" onClick={reserve.onClick} disabled={reserve.disabled || reserve.busy} aria-busy={reserve.busy || undefined} className={`${BUTTON} ${TONE.warning} disabled:opacity-60`}>
          {reserve.busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <PackageCheck className="h-3.5 w-3.5" aria-hidden="true" />}
          Reserve {reserve.text} now
        </button>
      ) : step?.label && step.href ? (
        <Link href={step.href} className={`${BUTTON} ${TONE[step.tone] || TONE.neutral}`}>
          {step.label}
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      ) : step?.label ? (
        <span className={`${BUTTON} ${TONE[step.tone] || TONE.neutral}`}>{step.label}</span>
      ) : null}
      {step?.waitingText ? <p className="max-w-xs text-xs font-semibold leading-snug text-[var(--ink-4)]">{step.waitingText}</p> : null}
    </div>
  );
}
