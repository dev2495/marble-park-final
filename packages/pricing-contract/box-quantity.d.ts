export type BoxUnitInfo = number | null | undefined | {
  baseUom?: unknown; unit?: unknown; salesUom?: unknown; purchaseUom?: unknown; piecesPerPack?: unknown;
  piecesPerUnit?: unknown; orderUnit?: unknown; sellingUnit?: unknown; piecesPerBox?: unknown; soldBy?: unknown; category?: unknown;
};
export type TileSoldBy = 'BOX' | 'PIECE' | null;
export type BoxQuantity = {
  /** Stone, read in sq ft with two decimals. */
  isArea?: boolean;
  isBoxed: boolean; soldBy: TileSoldBy; boxes: number; loosePieces: number; partBox: boolean; pieces: number; piecesPerBox: number;
  label: string; unitLabel: string; piecesLabel: string; fullLabel: string;
};
/** Base unit of stone stock: a hundredth of a sq ft. */
export const AREA_BASE: 'SQFT100';
export const AREA_PARTS: 100;
export function isAreaStock(info: Record<string, any> | null | undefined | number): boolean;
/** "210.50": two decimals, Indian grouping. */
export function areaText(sqft: unknown): string;
export function boxFactor(product: Record<string, any> | null | undefined): number;
export function tileSoldBy(product: Record<string, any> | null | undefined): TileSoldBy;
export function boxReading(product: Record<string, any> | null | undefined): { piecesPerBox: number; soldBy: TileSoldBy };
export function wholeBoxesUp(pieces: unknown, perBox: number): number;
export function formatBoxQuantity(baseQty: unknown, unitInfo: BoxUnitInfo | Record<string, any>): BoxQuantity;
export function formatSellingQuantity(sellingQty: unknown, unitInfo: BoxUnitInfo | Record<string, any>): BoxQuantity;
/** Full-box rule per order line: true when the line's total pieces are not whole boxes and not everything the system holds for it. */
export function refusesPartBox(totalPieces: unknown, systemPieces: unknown, unitInfo: BoxUnitInfo | Record<string, any>): boolean;
