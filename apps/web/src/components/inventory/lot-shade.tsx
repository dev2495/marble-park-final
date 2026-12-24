'use client';

import { useState } from 'react';
import { gql } from '@/lib/gql';
import { useMutation } from '@apollo/client/react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { describeApolloError } from '@/lib/apollo-errors';
import { ShadeField, shadeAnswered, type ShadeAnswer } from './shade-field';

const SET_LOT_SHADE = gql`mutation SetLotShade($input: LotShadeInput!) { setLotShade(input: $input) }`;

/** The rights that may write a shade, as on the server. */
export const SHADE_RIGHTS = ['inventory.manage', 'stock_counts.manage', 'goods_receipts.manage'];
export const isTileProduct = (product: any) => String(product?.category || '').trim().toLowerCase() === 'tiles';

export function shadeText(lot: any): string {
  const shade = String(lot?.shade || '').trim();
  return shade ? `Shade ${shade}` : lot?.shadeNotMarked ? 'No shade on the box' : 'Shade not written';
}

/** A tile batch's shade, with a button to write or correct it. Old stock starts as "Shade not written". */
export function LotShade({ lot, canEdit, onSaved, className }: { lot: any; canEdit: boolean; onSaved: () => unknown; className?: string }) {
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<ShadeAnswer>({});
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [save, { loading }] = useMutation(SET_LOT_SHADE);
  const written = Boolean(lot?.shade || lot?.shadeNotMarked);
  const confirm = async () => {
    setError('');
    try {
      const result = (await save({ variables: { input: { lotId: lot.id, shade: answer.shade?.trim() || undefined, notMarked: answer.shadeNotMarked === true } } })).data?.setLotShade;
      setSaved(Number(result?.alreadySent || 0) > 0 ? result.message : '');
      setOpen(false);
      await onSaved();
    } catch (failure) {
      setError(describeApolloError(failure, 'SetLotShade').message);
    }
  };
  return (
    <div className={className}>
      <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-[var(--ink-3)]">
        <span className={written ? 'font-medium' : 'text-[var(--warning-fg)]'}>{shadeText(lot)}</span>
        {canEdit ? (
          <button type="button" aria-label={`${written ? 'Change' : 'Write'} the shade of batch ${lot.lotNumber}`} onClick={() => { setAnswer({ shade: lot.shade || '', shadeNotMarked: Boolean(lot.shadeNotMarked) }); setError(''); setSaved(''); setOpen(true); }} className="inline-flex min-h-11 items-center font-medium text-[var(--brand-700)] underline underline-offset-2">
            {written ? 'Change' : 'Write shade'}
          </button>
        ) : null}
      </p>
      {saved ? <p role="status" className="text-[13px] text-[var(--ink-3)]">{saved}</p> : null}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Shade of batch ${lot.lotNumber}`}
        description="Read it from the box. Orders are held from one shade when one shade can cover them. No stock moves."
        confirmLabel="Save shade"
        busy={loading}
        confirmDisabled={!shadeAnswered(answer)}
        onConfirm={confirm}
      >
        <ShadeField value={answer} onChange={setAnswer} />
        {error ? <p role="alert" className="text-[13px] font-medium text-[var(--danger-fg)]">{error}</p> : null}
      </ConfirmDialog>
    </div>
  );
}
