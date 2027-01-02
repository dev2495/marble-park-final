'use strict';

/**
 * The remark staff write under one quote line. It travels with the line (quote, order, slip, invoice, purchase
 * order) and prints under the item. The PDF font knows Latin letters only, so typing is tidied to what prints.
 */
const MAX_REMARK = 300;
const PRINTS = /[\n\x20-\x7E\xA0-\xFF‘’“”–—•…™]/u;

/** What was typed, as it will print: no emoji, no odd spaces, at most one empty line in a row. */
function cleanRemark(value) {
  const text = String(value === undefined || value === null ? '' : value).normalize('NFC')
    .replace(/₹\s*/g, 'Rs ').replace(/\r\n?/g, '\n').replace(/[\t\u2000-\u200A\u202F\u205F\u3000]/g, ' ').replace(/[\u2010-\u2012\u2212]/g, '-').replace(/′/g, "'").replace(/″/g, '"');
  return Array.from(text).filter((char) => PRINTS.test(char) || /\p{L}|\p{M}|\p{N}/u.test(char)).join('')
    .replace(/[ \xA0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Why a remark cannot be saved, in words for staff, or ''. */
function remarkProblem(value) {
  const text = cleanRemark(value);
  if (Array.from(text).some((char) => !PRINTS.test(char))) return 'Write the remark in English letters. Other scripts do not print on the documents.';
  if (text.length > MAX_REMARK) return `The remark is too long: ${text.length} characters, at most ${MAX_REMARK}.`;
  return '';
}

/** The remark of a quote line, or of an order line that keeps its quote line in metadata.snapshot. */
function remarkOf(line) {
  const snapshot = line && line.metadata && line.metadata.snapshot;
  return cleanRemark((line && line.remark) || (snapshot && snapshot.remark) || '');
}

module.exports = { MAX_REMARK, cleanRemark, remarkProblem, remarkOf };
