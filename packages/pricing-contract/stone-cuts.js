'use strict';

/**
 * The pieces a customer needs cut from stone: length, width, how many, and what for. They give the sq ft of a
 * quote or order line and print on the quote, the order and the slip. The line's quantity stays the one that counts.
 */
const MAX_CUTS = 60;
const round = (value) => Math.round(value * 100) / 100;

const NUMBER = '\\d+(?:\\.\\d+)?(?:\\s+\\d+/\\d+)?|\\d+/\\d+|\\.\\d+';
/** 25, 25.5, 25 1/2 or 1/2. */
function number(text) {
  const [, whole, over, under] = String(text).trim().match(/^(\d*\.?\d+(?=\s|$))?\s*(?:(\d+)\/(\d+))?$/) || [];
  if (whole === undefined && over === undefined) return NaN;
  return Number(whole || 0) + (over ? Number(over) / Number(under) : 0);
}
/** A size as people write it: 10.5, 10'6", 10' 6, 2'1 1/2", 25 1/2, 6". In the unit of the row. NaN when it cannot be read. */
function readSize(value, unit) {
  const text = String(value === undefined || value === null ? '' : value).trim().replace(/[’′]/g, "'").replace(/[”″]|''/g, '"').replace(/\.$/, '');
  if (!text) return NaN;
  const feet = text.match(new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*(?:'|ft\\.?)\\s*(?:(${NUMBER})\\s*(?:"|in\\.?)?)?$`, 'i'));
  if (feet) { const inches = Number(feet[1]) * 12 + (feet[2] ? number(feet[2]) : 0); return unit === 'in' ? inches : inches / 12; }
  const inch = text.match(new RegExp(`^(${NUMBER})\\s*(?:"|in\\.?)$`, 'i'));
  if (inch) return unit === 'in' ? number(inch[1]) : number(inch[1]) / 12;
  return new RegExp(`^(?:${NUMBER})$`).test(text) ? number(text) : NaN;
}

/** Sq ft of one row, all its pieces together, rounded once the way it is written on a cutting list. */
function cutSqft(cut) {
  const unit = cut && cut.unit === 'in' ? 'in' : 'ft'; const by = unit === 'in' ? 144 : 1;
  const area = (readSize(cut && cut.length, unit) * readSize(cut && cut.width, unit) * Number((cut && cut.pieces) || 0)) / by;
  return Number.isFinite(area) ? round(area) : 0;
}
const cutsSqft = (cuts) => round((Array.isArray(cuts) ? cuts : []).reduce((sum, cut) => sum + cutSqft(cut), 0));

/** Checks the rows and leaves out empty ones. Throws an Error with the message staff should see. */
function readCuts(input) {
  if (input === undefined || input === null || input === '') return [];
  if (!Array.isArray(input)) throw new Error('The sizes could not be read. Enter them again.');
  const rows = input.filter((row) => row && [row.length, row.width].some((value) => String(value === undefined || value === null ? '' : value).trim() !== ''));
  if (rows.length > MAX_CUTS) throw new Error(`Enter at most ${MAX_CUTS} sizes.`);
  return rows.map((row, index) => {
    const unit = row.unit === 'in' ? 'in' : 'ft'; const most = unit === 'in' ? 1200 : 100;
    const length = readSize(row.length, unit); const width = readSize(row.width, unit); const pieces = Number(row.pieces === undefined || row.pieces === null || row.pieces === '' ? 1 : row.pieces);
    if (!(length > 0 && width > 0 && length <= most && width <= most)) throw new Error(`Size ${index + 1} needs a length and a width, for example 10'6" and 2'1".`);
    if (!Number.isInteger(pieces) || pieces < 1 || pieces > 999) throw new Error(`Size ${index + 1}: pieces must be a whole number from 1 to 999.`);
    return { length: Math.round(length * 1e6) / 1e6, width: Math.round(width * 1e6) / 1e6, unit, pieces, note: String(row.note || '').replace(/\s+/g, ' ').trim().slice(0, 40) };
  });
}

/** 10.5 ft reads 10'6", as it is measured; a size that is no clean eighth of an inch stays in feet. */
function sizeText(value, unit) {
  const inches = unit === 'in' ? Number(value) : Number(value) * 12; const eighths = Math.round(inches * 8);
  if (Math.abs(inches * 8 - eighths) > 0.09) return `${round(Number(value))} ${unit}`;
  const total = eighths / 8;
  if (unit === 'in') return `${total}"`;
  const feet = Math.floor(total / 12); const rest = Math.round((total - feet * 12) * 1000) / 1000;
  return rest ? `${feet ? `${feet}'` : ''}${rest}"` : `${feet}'`;
}

/** One line of text for each row: Platform: 10'6" x 2'1", 1 pc. */
function cutLines(cuts) {
  return (Array.isArray(cuts) ? cuts : []).map((cut) => `${cut.note ? `${cut.note}: ` : ''}${sizeText(cut.length, cut.unit)} x ${sizeText(cut.width, cut.unit)}, ${cut.pieces} pc`);
}

module.exports = { MAX_CUTS, readSize, cutSqft, cutsSqft, readCuts, sizeText, cutLines };
