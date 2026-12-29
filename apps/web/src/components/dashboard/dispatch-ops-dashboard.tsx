'use client';

import { useQuery } from '@/hooks/use-query';
import Link from 'next/link';
import { CheckCircle2, ClipboardList, Clock, Package, PackageCheck, PackageOpen, Truck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { QueryErrorBanner } from '@/components/query-state';
import { DESK, dayText, plural } from '@/app/dashboard/dispatch/desk-parts';
import { EmptyState, GreetingStrip, KpiTile, MotionGrid, MotionItem, Panel, type Tone } from './primitives';

const LIST = 'flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--focus)]';

/** The dispatch team's first screen: the same five counts as the Dispatch page, and what to do first. */
export function DispatchOpsDashboard({ effectiveRole, user }: { effectiveRole: string; user: any }) {
  const { data: readyData, loading, error, refetch } = useQuery(DESK, { variables: { stage: 'ready', pageSize: 6 }, fetchPolicy: 'cache-and-network' });
  const { data: roadData } = useQuery(DESK, { variables: { stage: 'road', pageSize: 6 }, fetchPolicy: 'cache-and-network' });
  const counts = readyData?.dispatchDesk?.counts;
  const orders: any[] = readyData?.dispatchDesk?.rows || [];
  const trips: any[] = roadData?.dispatchDesk?.rows || [];
  const tile = (label: string, stage: string, value: number | undefined, caption: string, icon: any, tone: Tone) => ({ label, value: value || 0, caption, icon, tone, href: `/dashboard/dispatch${stage === 'ready' ? '' : `?stage=${stage}`}`, numeric: true });
  const tiles = [
    tile('Ready to send', 'ready', counts?.ready, 'Orders with goods here', Package, 'brand'),
    tile('Loading', 'loading', counts?.loading, 'Slip made, not left', PackageOpen, 'warning'),
    tile('On the road', 'road', counts?.road, 'Signed slip to come back', Truck, 'sky'),
    tile('Waiting for goods', 'waiting', counts?.waiting, 'Items ordered, not here yet', Clock, 'neutral'),
  ];
  return (
    <div className="stack-6">
      {error ? <QueryErrorBanner error={error} onRetry={() => refetch()} /> : null}
      <GreetingStrip
        role={effectiveRole} user={user} name={user?.name} subtitle="What is ready to go, and which signed slips are still to come back."
        actions={<><Button asChild className="h-11"><Link href="/dashboard/dispatch"><Truck className="mr-2 h-4 w-4" aria-hidden="true" />Open Dispatch</Link></Button><Button asChild variant="outline" className="h-11"><Link href="/dashboard/inward"><PackageCheck className="mr-2 h-4 w-4" aria-hidden="true" />Goods coming in</Link></Button><Button asChild variant="outline" className="h-11"><Link href="/dashboard/stock-bookings"><ClipboardList className="mr-2 h-4 w-4" aria-hidden="true" />Stock bookings</Link></Button></>}
      />
      <MotionGrid className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {tiles.map((item) => <MotionItem key={item.label}><KpiTile {...item} loading={loading && !counts} /></MotionItem>)}
      </MotionGrid>
      <section className="grid gap-3 xl:grid-cols-2">
        <Panel title="Longest in the godown" subtitle="Send these first" tone="brand" rightAction={<Link href="/dashboard/dispatch" className="text-sm font-semibold text-[var(--brand-700)] hover:underline">See all</Link>}>
          {orders.length ? (
            <ul className="divide-y divide-[var(--line)]">
              {orders.map((order) => (
                <li key={order.salesOrderId}><Link href={`/dashboard/dispatch?order=${encodeURIComponent(order.salesOrderId)}`} className={LIST}>
                  <span className="min-w-0"><b className="block font-semibold text-[var(--ink)] [overflow-wrap:anywhere]">{order.customer?.name || 'Customer'}</b><span className="text-[13px] text-[var(--ink-3)]">{[order.orderNumber, order.area, plural(order.lines.length, 'item')].filter(Boolean).join(', ')}</span></span>
                  <span className="text-right text-[13px] text-[var(--ink-3)]">{order.daysHere > 0 ? plural(order.daysHere, 'day') : 'Came today'}</span>
                </Link></li>
              ))}
            </ul>
          ) : <EmptyState>{loading ? 'Loading…' : 'Nothing is ready to send.'}</EmptyState>}
        </Panel>
        <Panel title="Signed slips to come back" subtitle="Vehicles on the road" tone="sky" rightAction={<Link href="/dashboard/dispatch?stage=road" className="text-sm font-semibold text-[var(--brand-700)] hover:underline">See all</Link>}>
          {trips.length ? (
            <ul className="divide-y divide-[var(--line)]">
              {trips.map((trip) => (
                <li key={trip.key}><Link href="/dashboard/dispatch?stage=road" className={LIST}>
                  <span className="min-w-0"><b className="block font-semibold text-[var(--ink)]">{trip.vehicleNumber || 'No vehicle number'}</b><span className="text-[13px] text-[var(--ink-3)] [overflow-wrap:anywhere]">{trip.slips.map((slip: any) => slip.customer?.name).filter(Boolean).join(', ')}</span></span>
                  <span className="text-right text-[13px] text-[var(--ink-3)]">{plural(trip.slips.length, 'slip')}<span className="block">Left {dayText(trip.leftAt, true)}</span></span>
                </Link></li>
              ))}
            </ul>
          ) : <EmptyState><CheckCircle2 className="mr-1.5 inline h-4 w-4" aria-hidden="true" />No signed slip is pending.</EmptyState>}
        </Panel>
      </section>
    </div>
  );
}
