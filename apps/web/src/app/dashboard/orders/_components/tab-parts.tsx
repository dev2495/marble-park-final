'use client';

import type { ReactNode } from 'react';
import { StatusPill, type StatusTone } from '@/components/ui/status-pill';
import { statusLabel } from './order-format';

/** One tone for every document status on the order page. */
export function statusTone(value: string): StatusTone {
  const status = String(value || '').toLowerCase();
  if (['delivered', 'dispatched', 'completed', 'posted', 'paid', 'received', 'issued', 'packed', 'challan_created'].includes(status)) return 'success';
  if (['failed_delivery', 'cancelled', 'void', 'voided', 'rejected'].includes(status)) return 'danger';
  if (['pending', 'open', 'ordered', 'partial_received', 'partial', 'awaiting_payment', 'ready', 'picking', 'picked', 'partial_packed', 'draft'].includes(status)) return 'warning';
  return 'neutral';
}

export function Pill({ status }: { status: string }) {
  return <StatusPill tone={statusTone(status)} className="capitalize">{statusLabel(status)}</StatusPill>;
}

/** A titled block inside a tab. */
export function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-black uppercase tracking-[0.12em] text-[var(--ink-3)]">{title}</h3>
        {hint ? <p className="mt-0.5 text-xs font-semibold text-[var(--ink-4)]">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-[var(--line)] px-4 py-6 text-center text-sm font-semibold text-[var(--ink-4)]">{children}</p>;
}

/** A small label and value pair. */
export function Fact({ label, value, tone }: { label: string; value: ReactNode; tone?: 'danger' | 'success' }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-black uppercase tracking-[0.12em] text-[var(--ink-5)]">{label}</p>
      <p className={`mt-0.5 break-words text-sm font-bold tabular-nums ${tone === 'danger' ? 'text-[var(--danger-fg)]' : tone === 'success' ? 'text-[var(--success-fg)]' : 'text-[var(--ink)]'}`}>{value}</p>
    </div>
  );
}
