import { formatSellingQuantity } from '@marble-park/pricing-contract/box-quantity';

// Reading helpers for the order book and the order page. Presentation only.

export function money(value: unknown) {
  return `₹${Math.round(Number(value || 0)).toLocaleString('en-IN')}`;
}

/** "28 Nov 2026" in Indian time. */
export function dateText(value: unknown) {
  if (!value) return '';
  const date = new Date(value as any);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

/** "28 Nov, 2:05 pm" in Indian time. */
export function dateTimeText(value: unknown) {
  if (!value) return '';
  const date = new Date(value as any);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  const time = date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
  return `${day}, ${time.replace(/\s?(am|pm)/i, (match) => ` ${match.trim().toLowerCase()}`)}`;
}

/** What an order line needs to read in its own unit: pieces per box, how it is sold, the unit. */
export function lineUnits(line: any) {
  return { piecesPerUnit: Number(line?.piecesPerUnit || 1), orderUnit: line?.unit, unit: line?.unit || 'PC', piecesPerBox: line?.piecesPerBox, soldBy: line?.soldBy, baseUom: line?.baseUom };
}

/** "unit" word for a plain quantity: Box for a pack unit, otherwise lower case ("pc", "set"). */
export function unitWord(unit: unknown) {
  const value = String(unit || 'PC').trim().toUpperCase();
  return ['BOX', 'PACK', 'CARTON'].includes(value) ? value.charAt(0) + value.slice(1).toLowerCase() : value.toLowerCase();
}

/**
 * A quantity in the line's selling unit: "63 Box", a broken box as "37 Box + 5 pc",
 * a part box of a box-sold tile as "51 Box (503 pc)", a piece item as "2 pc".
 */
export function qtyText(value: unknown, line: any) {
  const quantity = Number(value || 0);
  const reading = formatSellingQuantity(quantity, lineUnits(line));
  if (reading.isArea) return reading.label;
  if (reading.isBoxed) return reading.partBox ? reading.fullLabel : reading.label;
  return `${Number(quantity.toFixed(2)).toLocaleString('en-IN')} ${line?.unitLabel || unitWord(line?.unit)}`;
}

/** The same, or a dash when there is none: for table cells. */
export function qtyOrDash(value: unknown, line: any) {
  return Number(value || 0) > 0 ? qtyText(value, line) : '—';
}

export function statusLabel(value: string) {
  return String(value || 'open').replaceAll('_', ' ');
}
