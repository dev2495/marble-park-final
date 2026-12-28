export type TermSet = { id: string; name: string; text: string };
export const MAX_TERM_SETS: number;
export const MAX_TERMS: number;
export function termsInForce(own: unknown, atConfirm: unknown, shop: unknown): string;
export function readTermSets(input: unknown): TermSet[];
type Charges = Array<{ kind: string; amount: number }>;
export function termsIssue(text: unknown, charges: Charges): '' | 'extra' | 'included';
export function termsForCharges(text: unknown, charges: Charges): string;
