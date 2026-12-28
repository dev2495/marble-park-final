// What a product result says wherever staff pick one: the design, then the finish and size that
// tell two results apart, then the code. Nothing is cut off. Tile names end in "· size · finish",
// so on a phone the cut used to hide exactly the part that differs.
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
const squash = (value: string) => value.toLowerCase().replace(/×/g, 'x').replace(/ /g, '');
const same = (a: string, b: string) => squash(a) === squash(b);

/** The name without the size and finish it ends in, because those are shown on their own. */
export function productChoice(product: any) {
  const code = clean(product?.internalCode || product?.sku);
  const sku = clean(product?.sku);
  const finish = clean(product?.finish);
  const size = clean(product?.dimensions);
  const parts = clean(product?.name).split(' · ');
  while (parts.length > 1 && [finish, size].some((word) => word && same(word, parts[parts.length - 1]))) parts.pop();
  const name = parts.join(' · ');
  // Many fittings have no name in Product Master; their code is then the heading.
  // The SKU is added only when it is really another code, not the same one without its dashes.
  const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  return { title: name || code, code: name ? code : '', sku: plain(sku) === plain(code) ? '' : sku, finish, size };
}

export function ProductChoice({ product, note, children, className }: { product: any; note?: ReactNode; children?: ReactNode; className?: string }) {
  const { title, code, sku, finish, size } = productChoice(product);
  const kind = [clean(product?.brand), clean(product?.category)].filter((word, index, all) => word && all.findIndex((other) => same(other, word)) === index).join(' · ');
  return (
    <span className={cn('block min-w-0 text-left font-normal', className)}>
      <b className="block text-sm font-semibold leading-5 text-[var(--ink)] [overflow-wrap:anywhere]">{title}</b>
      {finish || size ? (
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] leading-5 text-[var(--ink-2)]">
          {finish ? <span className="rounded bg-[var(--brand-50)] px-1.5 font-semibold text-[var(--brand-800)]">{finish}</span> : null}
          {size ? <span>{size}</span> : null}
        </span>
      ) : null}
      <span className="mt-0.5 block text-xs leading-4 text-[var(--ink-3)] [overflow-wrap:anywhere]">
        {code || sku ? <span className="font-mono">{[code, sku].filter(Boolean).join(' · ')}</span> : null}{(code || sku) && kind ? ' · ' : ''}{kind}{note ? <> · {note}</> : null}
      </span>
      {children}
    </span>
  );
}
