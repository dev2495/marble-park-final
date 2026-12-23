export type StoneCut = { length: number; width: number; unit: 'ft' | 'in'; pieces: number; note: string };
type Typed = { length?: unknown; width?: unknown; unit?: string; pieces?: unknown; note?: unknown };
export const MAX_CUTS: number;
export function readSize(value: unknown, unit: 'ft' | 'in'): number;
export function cutSqft(cut: Typed): number;
export function cutsSqft(cuts: Typed[] | null | undefined): number;
export function readCuts(input: unknown): StoneCut[];
export function sizeText(value: number, unit: 'ft' | 'in'): string;
export function cutLines(cuts: unknown): string[];
