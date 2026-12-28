'use client';

import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

export type Question = { title: string; description?: string; confirmLabel?: string; cancelLabel?: string; tone?: 'default' | 'danger' };
type Asked = Question & { answer: (yes: boolean) => void };

let show: ((asked: Asked) => void) | null = null;

/**
 * Asks a yes or no question in the app's own box, in place of the browser's pop-up.
 *
 *   if (!(await ask({ title: 'Delete this view?', confirmLabel: 'Delete', tone: 'danger' }))) return;
 *
 * AskHost, once in the root layout, draws the box.
 */
export function ask(question: Question): Promise<boolean> {
  if (!show) return Promise.resolve(window.confirm([question.title, question.description].filter(Boolean).join('\n\n')));
  return new Promise((resolve) => show!({ ...question, answer: resolve }));
}

export function AskHost() {
  const [asked, setAsked] = useState<Asked | null>(null);
  useEffect(() => {
    // A second question answers the first with no, so nothing waits for ever.
    show = (next) => setAsked((current) => { current?.answer(false); return next; });
    return () => { show = null; };
  }, []);
  const reply = (yes: boolean) => { asked?.answer(yes); setAsked(null); };
  if (!asked) return null;
  return (
    <ConfirmDialog
      open onOpenChange={(open) => { if (!open) reply(false); }}
      title={asked.title} description={asked.description} confirmLabel={asked.confirmLabel || 'Yes'} cancelLabel={asked.cancelLabel || 'Cancel'} tone={asked.tone}
      onConfirm={() => reply(true)}
    />
  );
}
