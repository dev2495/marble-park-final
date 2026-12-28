'use strict';

/**
 * Freight, loading and unloading the customer pays, as { kind, label, amount } rows. Amounts have GST
 * in them already. One rule for the API, the quote and order screens and the PDFs. Quote discounts
 * never apply to charges, and a product's own sales never include them.
 */
const CHARGE_KINDS = Object.freeze([
  { kind: 'freight', label: 'Freight' },
  { kind: 'loading', label: 'Loading' },
  { kind: 'unloading', label: 'Unloading' },
  { kind: 'other', label: 'Other' },
]);
const MAX_CHARGE = 1000000;
const MAX_ROWS = 10;

/** Checks and tidies charge rows. Throws an Error with the message staff should see. Rows of zero are left out. */
function readCharges(input) {
  let rows = input;
  if (typeof rows === 'string') {
    try { rows = JSON.parse(rows.trim() || '[]'); } catch { rows = 'unreadable'; }
  }
  if (rows === undefined || rows === null) rows = [];
  if (!Array.isArray(rows)) throw new Error('The charges could not be read. Reload the page and enter them again.');
  if (rows.length > MAX_ROWS) throw new Error(`Enter at most ${MAX_ROWS} charges.`);
  const used = new Set();
  const charges = [];
  for (const row of rows) {
    const known = CHARGE_KINDS.find((item) => item.kind === String((row && row.kind) || '').trim().toLowerCase());
    if (!known) throw new Error('Choose freight, loading, unloading or other for each charge.');
    const typed = String((row && row.label) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const label = known.kind === 'other' ? typed : known.label;
    const raw = row.amount === undefined || row.amount === null || String(row.amount).trim() === '' ? 0 : Number(row.amount);
    if (!Number.isFinite(raw) || raw < 0 || raw > MAX_CHARGE) throw new Error(`${label || known.label}: enter an amount from 0 to 10,00,000.`);
    const amount = Math.round(raw * 100) / 100;
    if (amount === 0) continue;
    if (known.kind === 'other' && !label) throw new Error('Write what the other charge is for.');
    if (known.kind !== 'other' && used.has(known.kind)) throw new Error(`${known.label} can be entered only once.`);
    used.add(known.kind);
    charges.push({ kind: known.kind, label, amount });
  }
  return { charges, total: chargesTotal(charges) };
}

/** The sum in rupees, added up in paise. */
function chargesTotal(charges) {
  return (Array.isArray(charges) ? charges : []).reduce((sum, row) => sum + Math.round(Number((row && row.amount) || 0) * 100), 0) / 100;
}

module.exports = { CHARGE_KINDS, MAX_CHARGE, readCharges, chargesTotal };
