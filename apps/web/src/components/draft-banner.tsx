'use client';

import { Button } from '@/components/ui/button';

const when = (at: number) => new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** "Work you did not finish was found on this device", with the choice to carry on or drop it. */
export function DraftBanner({ what, savedAt, busy = false, onRestore, onDiscard }: { what: string; savedAt: number | null; busy?: boolean; onRestore: () => void; onDiscard: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-[var(--info)]/25 bg-[var(--info-bg)] px-4 py-3 text-sm text-[var(--info)]">
      <p className="min-w-0 flex-[1_1_16rem]"><b className="font-semibold">{what}</b>{savedAt ? ` Saved on this device on ${when(savedAt)}.` : ''}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="h-11" loading={busy} onClick={onRestore}>Carry on with it</Button>
        <Button type="button" variant="outline" className="h-11" disabled={busy} onClick={onDiscard}>Start fresh</Button>
      </div>
    </div>
  );
}
