'use strict';

/**
 * The name of an item as a customer reads it: on the quote PDF, the product page a sticker opens, and shared selections.
 *
 * The customer is not told the finish (client, Dec 2026); staff screens and the sales order still say it.
 * Tile names end in it ("Onyx Sky · 1200 x 600 mm · CARVING"), some fittings too ("Hand Shower - Black Chrome",
 * "Seat Cover (White)"), so it is left off the end of the name. The item code is the item's identity and stays whole.
 */
function customerItemName(item) {
  let name = String(item.name || item.description || '').replace(/\s+/g, ' ').trim();
  // A tile is named design · size · finish, and older tile lines do not hold the finish by itself: nothing after the size is said.
  const parts = name.split(' · ');
  const same = (value) => String(value || '').toLowerCase().replace(/[\s×]/g, (c) => (c === '×' ? 'x' : ''));
  const at = parts.findIndex((part, index) => index > 0 && same(part) && [item.dimensions, item.tileSize].some((size) => same(size) && same(part).startsWith(same(size))));
  if (at > 0) name = parts.slice(0, at + 1).join(' · ');
  const finish = String(item.finish || '').trim();
  if (name && finish) {
    const word = finish.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const short = name.replace(new RegExp(`\\s*(?:·|,|\\s[-–]|\\()\\s*${word}\\s*\\)?\\s*$`, 'i'), '').trim();
    if (short) return short;
  }
  return name;
}

/**
 * A description as a customer reads it. Catalogue texts list the finish between commas ("Stainless steel, Chrome, 600 mm"),
 * so the part that says it is left out whole and the rest still reads well.
 */
function customerItemText(text, finish) {
  const value = String(text || '').trim();
  const said = String(finish || '').trim();
  if (!value || !said) return value;
  const word = said.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const names = new RegExp(`(^|[^\\p{L}\\p{N}])${word}($|[^\\p{L}\\p{N}])`, 'iu');
  // Even places hold the parts, odd places what stands between them.
  const pieces = value.split(/(\s*[,;·|\n]\s*|\.\s+)/);
  let kept = '';
  for (let index = 0; index < pieces.length; index += 2) {
    if (!pieces[index].trim() || names.test(pieces[index])) continue;
    kept += (kept ? pieces[index - 1] : '') + pieces[index];
  }
  return kept.trim();
}

module.exports = { customerItemName, customerItemText };
