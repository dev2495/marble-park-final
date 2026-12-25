'use client';

import { useEffect } from 'react';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Shown in place of a page that stopped working. The menu around it stays, so there is always a way on. */
export function PageCrashed({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center gap-3 px-6 py-16 text-center">
      <TriangleAlert className="h-8 w-8 text-[var(--warning-fg)]" aria-hidden="true" />
      <h1 className="text-xl font-semibold text-[var(--ink)]">This page stopped working</h1>
      <p className="text-sm leading-relaxed text-[var(--ink-3)]">What you saved before is safe. What you were typing here may be lost, so check it before you enter it again.</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        {/* A full reload: drawing the page again from the same data in memory would only break again. */}
        <Button className="h-11" onClick={() => window.location.reload()}><RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />Try again</Button>
        <Button className="h-11" variant="outline" onClick={() => window.location.assign('/dashboard')}>Go to the home page</Button>
      </div>
      <p className="mt-2 text-[13px] text-[var(--ink-4)]">If it happens again, tell the office which page it was{error.digest ? ` and this code: ${error.digest}` : ''}.</p>
    </div>
  );
}
