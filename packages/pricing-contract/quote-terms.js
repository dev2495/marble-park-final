'use strict';

/** The terms that print on a quote, and the saved sets staff choose from. One rule for the API, the quote screen and the PDF. */
const MAX_TERM_SETS = 20;
const MAX_TERMS = 4000;

/** What prints: the text of this quote, else what the shop's terms were when it was confirmed, else the shop's terms now. */
function termsInForce(own, atConfirm, shop) {
  return String(own || '').trim() || String(atConfirm || '').trim() || String(shop || '').trim();
}

/** Checks the saved sets of Settings. Throws an Error with the message staff should see. */
function readTermSets(input) {
  const rows = input === undefined || input === null ? [] : input;
  if (!Array.isArray(rows)) throw new Error('The saved terms could not be read. Reload the page and try again.');
  if (rows.length > MAX_TERM_SETS) throw new Error(`Keep at most ${MAX_TERM_SETS} saved terms.`);
  const names = new Set();
  return rows.map((row, index) => {
    const name = String((row && row.name) || '').replace(/\s+/g, ' ').trim();
    const text = String((row && row.text) || '').replace(/\r\n?/g, '\n').trim();
    if (!name) throw new Error('Give each saved terms a name, for example Stone and granite.');
    if (name.length > 60) throw new Error(`${name.slice(0, 30)}...: keep the name under 60 letters.`);
    if (!text) throw new Error(`${name}: write the terms, or remove it.`);
    if (text.length > MAX_TERMS) throw new Error(`${name}: the terms are too long. Keep them under ${MAX_TERMS} letters.`);
    if (names.has(name.toLowerCase())) throw new Error(`${name} is there twice. Give one of them another name.`);
    names.add(name.toLowerCase());
    return { id: String((row && row.id) || '').trim().slice(0, 40) || `terms-${index + 1}`, name, text };
  });
}

const WORDS = { freight: /\b(freight|transport(ation)?|cartage|delivery charges?)\b/i, loading: /\bloading\b/i, unloading: /\bunloading\b/i };
const LABOUR = /\blabou?r\b/i;
const EXTRA = /\b(extra|exclud(ed|es|ing)|not included|additional|at actuals?)\b/i;
/** The sentence this file writes. It is read again when the charges change. */
const SAID = /(freight|loading|unloading)((?:, | and )(?:freight|loading|unloading))* (?:is|are) included in the total as shown/i;
const REST = 'Any other transport or labour is extra';

const chargedKinds = (charges) => (Array.isArray(charges) ? charges : []).filter((row) => Number(row && row.amount) > 0 && WORDS[row.kind]).map((row) => row.kind);
/** A line as its number and its sentences, with what stands between them, so one can change and the rest stays. */
function partsOf(line) {
  const number = (line.match(/^\s*(?:\d+[.)]|[-•*])\s*/) || [''])[0];
  return { number, parts: line.slice(number.length).split(/(\s*;\s*|\.\s+|\.\s*$)/) };
}
const saidKinds = (text) => { const found = String(text).match(SAID); return found ? found[0].toLowerCase().match(/unloading|loading|freight/g) : null; };
const clauseSays = (clause, kinds) => {
  if (saidKinds(clause)) return '';
  if (clause.trim().toLowerCase() === REST.toLowerCase() || !EXTRA.test(clause)) return '';
  return kinds.some((kind) => WORDS[kind].test(clause)) || (LABOUR.test(clause) && kinds.some((kind) => kind !== 'freight')) ? 'extra' : '';
};

/**
 * What is wrong between the terms and the charges of a quote.
 * 'extra': something is charged that the terms call extra. 'included': the terms say something is included that is
 * not charged, or no longer all of it. '': they agree.
 */
function termsIssue(text, charges) {
  const kinds = chargedKinds(charges); const said = saidKinds(text);
  if (said && (said.length !== kinds.length || said.some((kind) => !kinds.includes(kind)))) return 'included';
  return String(text || '').split('\n').some((line) => partsOf(line).parts.some((clause) => clauseSays(clause, kinds))) ? 'extra' : '';
}

/** The same text agreeing with the charges. Only the sentence about them changes; everything else on the line stays. */
function termsForCharges(text, charges) {
  if (!termsIssue(text, charges)) return String(text || '');
  const kinds = chargedKinds(charges);
  const list = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds[kinds.length - 1]}` : kinds[0];
  const now = kinds.length ? `${list[0].toUpperCase()}${list.slice(1)} ${kinds.length > 1 ? 'are' : 'is'} included in the total as shown. ${REST}` : 'Freight and labour are extra';
  let written = false;
  return String(text).split('\n').flatMap((line) => {
    const { number, parts } = partsOf(line); let touched = false; const kept = [];
    for (let at = 0; at < parts.length; at += 2) {
      const clause = parts[at]; const after = parts[at + 1] || '';
      const ours = saidKinds(clause) || clause.trim().toLowerCase() === REST.toLowerCase();
      if (!ours && !clauseSays(clause, kinds)) { kept.push([clause, after]); continue; }
      touched = true;
      if (!written) { kept.push([now, after || '.']); written = true; }
      // The second half of our own sentence goes with it, and hands on what stood after it.
      else if (kept.length && kept[kept.length - 1][0] === now) kept[kept.length - 1][1] = after || '.';
    }
    if (!touched) return [line];
    const rest = kept.map(([clause, after]) => clause + after).join('').trimEnd();
    return rest ? [number + rest] : [];
  }).join('\n');
}

module.exports = { MAX_TERM_SETS, MAX_TERMS, termsInForce, readTermSets, termsIssue, termsForCharges };
