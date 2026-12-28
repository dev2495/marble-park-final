/** Physical sticker rolls the thermal template can print on. Keep in step with LABEL_SIZES in the API's operations.service.ts. */
export const LABEL_SIZES = {
  '4x2_in': { title: '4 × 2 inch', name: '4 × 2 inch', dimensions: '101.6 × 50.8 mm', width: 101.6, height: 50.8, landscape: '4 × 2 in', portrait: '2 × 4 in' },
  '75x50_mm': { title: 'Medium', name: '75 × 50 mm', dimensions: '75 × 50 mm', width: 75, height: 50, landscape: '75 × 50 mm', portrait: '50 × 75 mm' },
  '60x45_mm': { title: 'Compact', name: '60 × 45 mm', dimensions: '60 × 45 mm', width: 60, height: 45, landscape: '60 × 45 mm', portrait: '45 × 60 mm' },
} as const;

export type LabelSizeCode = keyof typeof LABEL_SIZES;
export const LABEL_SIZE_CODES = Object.keys(LABEL_SIZES) as LabelSizeCode[];

/** The roll a print page was made for: its exact page size, else 4 × 2 inch as before sizes were recorded. */
export function labelSizeOfPage(widthMm: number, heightMm: number): LabelSizeCode {
  const long = Math.max(widthMm, heightMm), short = Math.min(widthMm, heightMm);
  return LABEL_SIZE_CODES.find((code) => Math.abs(LABEL_SIZES[code].width - long) < 0.01 && Math.abs(LABEL_SIZES[code].height - short) < 0.01) || '4x2_in';
}
