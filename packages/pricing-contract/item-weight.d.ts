export type ItemWeight = { kg: number | null; about: boolean };
/** Weight of a stock quantity. `kg` is null when it is not known; `about` when it was estimated. */
export function itemWeight(product: any, baseQuantity: unknown): ItemWeight;
export function weighItems(rows: Array<{ product: any; quantity: unknown; name?: string }>): ItemWeight & { missing: string[] };
/** "about 1,240 kg". Empty when the weight is not known. */
export function weightText(kg: unknown, about?: boolean): string;
