'use strict';

const { AREA_PARTS, boxFactor, isAreaStock } = require('./box-quantity');
const { compactTileSize } = require('./tile-size');

/**
 * What goods weigh, in one place for the API, the screens and the trip sheet.
 * A weight written on the item (kg for one selling unit) always wins. Without one, tiles and stone are
 * worked out from their area and thickness and said as "about". Anything else is not counted, and the
 * caller lists it: it is never weighed as zero.
 * Quantities are stock units: pieces for a boxed tile, hundredths of a sq ft for stone.
 */
const SQM_PER_SQFT = 0.09290304;
const TILE = { kgPerSqmMm: 2.3, thicknessMm: 9 };
const STONE = { kgPerSqmMm: 2.7, thicknessMm: 18 };
const PACK_UNITS = ['BOX', 'PACK', 'CARTON'];
const MM_PER = { mm: 1, cm: 10, in: 25.4, inch: 25.4, inches: 25.4, '"': 25.4, '″': 25.4, ft: 304.8, "'": 304.8, '′': 304.8 };

const positive = (value) => { const number = Number(value); return Number.isFinite(number) && number > 0 ? number : 0; };
const toGrams = (kg) => Math.round(kg * 1000) / 1000;

/** Sq m of one tile. 0 when the size is not known for sure (a bare "60x60" may be cm or inches). */
function pieceArea(product) {
  const size = product.tileSizeMaster || {};
  if (positive(size.areaPerPieceSqM)) return positive(size.areaPerPieceSqM);
  if (positive(size.areaPerPieceSqFt)) return positive(size.areaPerPieceSqFt) * SQM_PER_SQFT;
  if (positive(size.widthMm) && positive(size.heightMm)) return (positive(size.widthMm) * positive(size.heightMm)) / 1e6;
  const match = compactTileSize(product).match(/^([\d.]+) x ([\d.]+)(?: (.+))?$/);
  if (match) {
    const [width, height] = [Number(match[1]), Number(match[2])];
    const scale = match[3] ? MM_PER[match[3]] || 0 : Math.min(width, height) >= 100 ? 1 : 0;
    if (scale) return (width * scale * height * scale) / 1e6;
  }
  return (positive(product.coveragePerPack) * SQM_PER_SQFT) / Math.max(1, Math.trunc(Number(product.piecesPerPack || 1)));
}

function tileArea(product, quantity) {
  const base = String(product.baseUom || product.unit || 'PC').trim().toUpperCase();
  if (base === 'SQFT') return quantity * SQM_PER_SQFT;
  if (base === 'SQM' || base === 'M2') return quantity;
  return quantity * pieceArea(product) * (PACK_UNITS.includes(base) ? Math.max(1, Math.trunc(Number(product.piecesPerPack || 1))) : 1);
}

/** { kg, about }: kg is null when the weight is not known. */
function itemWeight(product, baseQuantity) {
  const quantity = Math.max(0, Number(baseQuantity || 0));
  if (!product) return { kg: null, about: false };
  if (positive(product.weightKg)) return { kg: toGrams((positive(product.weightKg) * quantity) / boxFactor(product)), about: false };
  const stone = isAreaStock(product);
  if (!stone && String(product.category || '').trim().toLowerCase() !== 'tiles') return { kg: null, about: false };
  const rule = stone ? STONE : TILE;
  const area = stone ? (quantity / AREA_PARTS) * SQM_PER_SQFT : tileArea(product, quantity);
  const thickness = positive(stone ? product.thicknessMm : (product.tileSizeMaster || {}).thicknessMm) || rule.thicknessMm;
  if (!(area > 0) && quantity > 0) return { kg: null, about: false };
  return { kg: toGrams(area * thickness * rule.kgPerSqmMm), about: true };
}

/** Several items together: { kg, about, missing }. `missing` names what was not counted; kg is null when nothing was. */
function weighItems(rows) {
  let grams = 0; let counted = false; let about = false;
  const missing = new Set();
  for (const row of rows || []) {
    const weight = itemWeight(row.product, row.quantity);
    if (weight.kg === null) { missing.add(row.name || 'Item'); continue; }
    counted = true; about = about || weight.about; grams += Math.round(weight.kg * 1000);
  }
  return { kg: counted ? Math.round(grams / 10) / 100 : null, about, missing: Array.from(missing) };
}

/** "about 1,240 kg", "37.5 kg". Empty when the weight is not known. */
function weightText(kg, about) {
  if (kg === null || kg === undefined || kg === '') return '';
  const value = Number(kg);
  return `${about ? 'about ' : ''}${value.toLocaleString('en-IN', { maximumFractionDigits: value >= 100 ? 0 : 1 })} kg`;
}

module.exports = { itemWeight, weighItems, weightText };
