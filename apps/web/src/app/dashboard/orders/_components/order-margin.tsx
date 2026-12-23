import { exactRupees } from '@/lib/payment-reminder';
import { Block } from './tab-parts';

/** What the shop makes on the goods the customer has: only for people who may see buying cost. */
export function OrderMargin({ margin }: { margin: any }) {
  if (!margin) return <Block title="Margin"><p className="text-sm text-[var(--ink-3)]">It shows once goods have been sent.</p></Block>;
  const rows: Array<[string, number]> = [['Goods, before GST', margin.goods], ['Charged for freight and loading', margin.charges], ['Buying cost', -margin.buying], ['Freight to bring the goods in', -margin.incomingFreight], ['This order’s part of delivery trips', -margin.outgoingFreight]];
  const amount = (value: number) => (value < 0 ? `- ${exactRupees(-value)}` : exactRupees(value));
  return (
    <Block title="Margin">
      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4">
        <dl className="max-w-md space-y-1.5 text-sm">
          {rows.filter(([, value], index) => value || index === 0 || index === 2).map(([label, value]) => <div key={label} className="flex justify-between gap-4"><dt className="text-[var(--ink-3)]">{label}</dt><dd className="tabular-nums text-[var(--ink)]">{amount(value)}</dd></div>)}
          <div className="flex justify-between gap-4 border-t border-[var(--line)] pt-2 text-base font-semibold text-[var(--ink)]"><dt>Margin</dt><dd className={`tabular-nums ${margin.margin < 0 ? 'text-[var(--danger-fg)]' : ''}`}>{margin.margin == null ? 'Not known yet' : `${amount(margin.margin)}${margin.percent == null ? '' : ` (${margin.percent}%)`}`}</dd></div>
        </dl>
        {margin.missingCost.length ? <p className="mt-3 text-sm text-[var(--warning-fg)]">Buying cost is not entered for {margin.missingCost.join(', ')}.</p> : null}
        <p className="mt-3 text-[13px] text-[var(--ink-3)]">{margin.partSent ? 'Worked out on the goods the customer has so far, not the whole order. ' : ''}Freight is counted as typed, with GST in it.</p>
      </div>
    </Block>
  );
}
