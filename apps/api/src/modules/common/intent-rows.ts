import { BadRequestException } from '@nestjs/common';

/** A row without its sq ft or quantity stops the save and is named, so an item the customer asked for is never lost in silence. */
export function assertIntentQuantities(rows: any[]) {
  const empty = (rows || []).filter((row) => !(Number(row?.qty || row?.quantity || 0) > 0));
  if (!empty.length) return;
  const names = empty.slice(0, 3).map((row) => {
    const item = String(row?.name || row?.sku || row?.tileCode || 'an item').trim();
    return row?.area ? `${item} (${String(row.area).trim()})` : item;
  });
  const more = empty.length > names.length ? ` and ${empty.length - names.length} more` : '';
  throw new BadRequestException(`Enter the sq ft or quantity for ${names.join(', ')}${more}, or remove the row. Nothing was saved.`);
}
