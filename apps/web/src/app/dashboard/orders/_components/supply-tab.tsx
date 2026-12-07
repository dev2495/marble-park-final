'use client';

import Link from 'next/link';
import { ArrowDown } from 'lucide-react';
import { Block, Empty, Fact, Pill } from './tab-parts';
import { dateText, qtyText } from './order-format';

/** Purchase need -> purchase order -> goods receipt, with where each receipt went. */
export function SupplyTab({ detail }: { detail: any }) {
  const demands: any[] = detail.supply?.demands || [];
  return (
    <Block title="Purchase needs" hint="What this order is waiting for, the purchase order it is on and what has been received against it.">
      {demands.length ? <div className="space-y-4">{demands.map((demand) => (
        <article key={demand.id} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-black text-[var(--ink)]">{demand.sku}</p>
              <p className="truncate text-xs font-semibold text-[var(--ink-4)]">{demand.name}</p>
            </div>
            <Pill status={demand.status} />
          </div>
          <div className="mt-3 grid grid-cols-3 gap-3">
            <Fact label="Needed" value={qtyText(demand.quantity, demand)} />
            <Fact label="On purchase orders" value={qtyText(demand.ordered, demand)} />
            <Fact label="Received" value={qtyText(demand.received, demand)} />
          </div>
          {demand.purchaseOrders.length ? <div className="mt-3 space-y-3">{demand.purchaseOrders.map((po: any) => (
            <div key={po.id} className="rounded-lg border border-[var(--line)] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <p className="flex items-center gap-1.5 font-black text-[var(--ink)]"><ArrowDown className="h-3.5 w-3.5 text-[var(--ink-5)]" aria-hidden="true" />
                  <Link href={po.purchaseOrderId ? `/dashboard/procurement/po/${po.purchaseOrderId}` : `/dashboard/procurement?view=orders&search=${encodeURIComponent(po.poNumber || '')}`} className="underline-offset-2 hover:underline">{po.poNumber}</Link>
                  <span className="font-semibold text-[var(--ink-4)]">{po.vendorName ? ` · ${po.vendorName}` : ''}</span>
                </p>
                <div className="flex items-center gap-2">{po.expectedDate ? <span className="text-xs font-bold text-[var(--ink-3)]">ETA {dateText(po.expectedDate)}</span> : null}<Pill status={po.lineStatus || po.poStatus} /></div>
              </div>
              <p className="mt-1 text-xs font-semibold text-[var(--ink-4)]">Ordered {qtyText(po.ordered, demand)} · received {qtyText(po.received, demand)}{po.cancelled ? ` · cancelled ${qtyText(po.cancelled, demand)}` : ''}</p>
              {/* The pill is this line; the PO as a whole may still wait for other orders' goods. */}
              {Number(po.poOtherLinesOpen || 0) > 0 ? <p className="mt-0.5 text-xs font-semibold text-[var(--ink-4)]">{po.poNumber} as a whole: {po.poOtherLinesOpen} other {Number(po.poOtherLinesOpen) === 1 ? 'line' : 'lines'} still to come</p> : null}
              {po.receipts.length ? <ul className="mt-2 space-y-2">{po.receipts.map((receipt: any) => (
                <li key={receipt.id} className="rounded-lg bg-[var(--muted)] px-3 py-2 text-xs font-semibold text-[var(--ink-2)]">
                  <p className="font-black text-[var(--ink)]"><ArrowDown className="mr-1 inline h-3 w-3 text-[var(--ink-5)]" aria-hidden="true" />{receipt.grnNumber} · {dateText(receipt.receivedDate)}</p>
                  <p>Received {qtyText(receipt.accepted, demand)}{receipt.damaged ? ` (${qtyText(receipt.damaged, demand)} damaged)` : ''}{receipt.lotNumber ? ` · lot ${receipt.lotNumber}` : ''}{receipt.location ? ` · ${receipt.location}` : ''}</p>
                  {receipt.wentTo.length ? <p className="mt-0.5 text-[var(--ink-3)]">Went to: {receipt.wentTo.map((row: any) => `${row.thisOrder ? 'this order' : row.orderNumber} (${qtyText(row.quantity, demand)})`).join(', ')}</p> : <p className="mt-0.5 text-[var(--ink-4)]">Not reserved for any order yet.</p>}
                </li>
              ))}</ul> : <p className="mt-2 text-xs font-semibold text-[var(--ink-4)]">Nothing received yet.</p>}
            </div>
          ))}</div> : <p className="mt-3 text-xs font-bold text-[var(--warning-fg)]">Not on a purchase order yet.</p>}
        </article>
      ))}</div> : <Empty>This order is not waiting for any purchase. Everything it needs came from stock.</Empty>}
    </Block>
  );
}
