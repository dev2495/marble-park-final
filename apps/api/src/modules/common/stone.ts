import { BadRequestException } from '@nestjs/common';
import { tidyQuantity } from './stock-units';

/** Granite, marble and other stone: bought, stocked and sold in sq ft with two decimals. */
export const STONE_TYPES = ['granite', 'marble', 'quartz', 'kota', 'other'] as const;
/** The unit fields every stone item has. `allowLoose`: any size may be sold, held or received. */
export const STONE_UNITS = { unit: 'SQFT', salesUom: 'SQFT', purchaseUom: 'SQFT', baseUom: 'SQFT100', piecesPerPack: 100, coveragePerPack: 1, priceRateBasis: 'AREA', priceUom: 'SQFT', allowLoose: true } as const;

export type Slab = { lengthFt: number; widthFt: number; sqft: number };

/**
 * What was received or counted: slabs with length and width, or one total. Each slab is rounded to a
 * hundredth of a sq ft on its own, the way it is written on the supplier's list, and those are added.
 */
export function stoneArea(row: { slabs?: any; sqft?: unknown }, label: string): { base: number; sqft: number; slabs: Slab[] | null } {
  if (Array.isArray(row?.slabs) && row.slabs.length) {
    if (row.slabs.length > 500) throw new BadRequestException(`${label}: enter at most 500 slabs at a time.`);
    const slabs = row.slabs.map((slab: any, index: number) => {
      const lengthFt = Number(slab?.lengthFt); const widthFt = Number(slab?.widthFt);
      if (!(lengthFt > 0) || !(widthFt > 0) || lengthFt > 100 || widthFt > 100) throw new BadRequestException(`${label}: slab ${index + 1} needs a length and a width in feet.`);
      return { lengthFt, widthFt, sqft: tidyQuantity(lengthFt * widthFt) };
    });
    if (slabs.some((slab: Slab) => slab.sqft <= 0)) throw new BadRequestException(`${label}: a slab is too small to count.`);
    const base = slabs.reduce((sum: number, slab: Slab) => sum + Math.round(slab.sqft * 100), 0);
    return { base, sqft: base / 100, slabs };
  }
  const typed = Number(row?.sqft);
  const sqft = tidyQuantity(typed);
  if (!Number.isFinite(typed) || sqft <= 0) throw new BadRequestException(`${label}: enter the sq ft.`);
  if (Math.abs(typed - sqft) > 1e-6) throw new BadRequestException(`${label}: ${typed} has more than two decimals.`);
  return { base: Math.round(sqft * 100), sqft, slabs: null };
}
