export type ChargeKind = 'freight' | 'loading' | 'unloading' | 'other';
export type Charge = { kind: ChargeKind; label: string; amount: number };
export const CHARGE_KINDS: ReadonlyArray<{ kind: ChargeKind; label: string }>;
export const MAX_CHARGE: number;
export function readCharges(input: unknown): { charges: Charge[]; total: number };
export function chargesTotal(charges: unknown): number;
