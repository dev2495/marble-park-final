export type BillToParty = {
  profileId: string | null;
  name: string;
  gstin: string | null;
  address: string;
  city: string;
  state: string | null;
  stateCode: string | null;
};
export type DocumentParty = {
  billTo: BillToParty & { source: 'document' | 'customer' };
  contact: { name: string; mobile: string };
  isOtherName: boolean;
  label: string;
};
export const STATE_CODES: Record<string, string>;
export function gstinStateCode(gstin: unknown): string | null;
export function isValidGstin(gstin: unknown): boolean;
export function stateName(code: unknown): string | null;
/** Throws an Error with a user-facing message when the party is invalid. Null = the customer's own name. */
export function normalizeBillTo(input: unknown): BillToParty | null;
export function customerParty(customer: Record<string, any> | null | undefined): BillToParty;
export function documentParty(doc: { billTo?: unknown; customer?: any } | null | undefined, customer?: Record<string, any> | null): DocumentParty;
export function billToSnapshot(doc: { billTo?: unknown; customer?: any } | null | undefined, customer?: Record<string, any> | null): BillToParty & { source: 'document' | 'customer'; contactName: string; contactMobile: string };
