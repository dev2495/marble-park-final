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

module.exports = { customerItemName };
