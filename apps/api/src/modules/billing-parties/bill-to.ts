import { BadRequestException } from '@nestjs/common';
import { documentParty, normalizeBillTo, type BillToParty } from '@marble-park/pricing-contract/document-party';

/**
 * Bill-to helpers shared by quotes, orders and the billing-names screen.
 * A document stores a copy of who it is made out to (`billTo`); null means the
 * customer's own details, which is how every document worked before.
 */

function parse(value: unknown): any {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { throw new BadRequestException('The bill-to details could not be read. Pick the billing name again.'); }
  }
  return typeof value === 'object' ? value : null;
}

/** normalizeBillTo with its user-facing message as a 400. */
export function checkedBillTo(input: unknown): BillToParty | null {
  try {
    return normalizeBillTo(input);
  } catch (error: any) {
    throw new BadRequestException(error?.message || 'The bill-to details are not valid.');
  }
}

/**
 * The bill-to to store on a quote or order of `customerId`, from what the screen sent.
 * - `undefined` when nothing was sent (keep what the document has);
 * - `null` for the customer's own name;
 * - else the checked copy. A saved billing name (profileId) must belong to this customer;
 *   when only its id is sent, its saved details are copied.
 */
export async function resolveBillToTx(db: any, customerId: string, input: unknown): Promise<BillToParty | null | undefined> {
  if (input === undefined) return undefined;
  const raw = parse(input);
  if (!raw) return null;
  const profileId = String(raw.profileId || '').trim();
  let source = raw;
  if (profileId) {
    const profile = await db.customerBillingProfile.findUnique({ where: { id: profileId } });
    if (!profile || profile.customerId !== customerId) throw new BadRequestException('That billing name belongs to another customer. Pick one of this customer\'s names.');
    if (!String(raw.name || '').trim()) {
      if (profile.archivedAt) throw new BadRequestException(`${profile.name} is archived. Pick another billing name.`);
      source = { profileId, name: profile.name, gstin: profile.gstin, address: profile.address, city: profile.city, state: profile.state };
    }
  }
  return checkedBillTo(source);
}

const key = (party: any) => {
  if (!party) return '';
  const { profileId, name, gstin, address, city, state } = party;
  return JSON.stringify([profileId || null, name || '', gstin || null, address || '', city || '', state || null]);
};

/** Same party (ignores the snapshot's source and contact fields). */
export function sameBillTo(a: unknown, b: unknown): boolean {
  return key(parse(a)) === key(parse(b));
}

/** "ABC Interiors Pvt Ltd · Devarsh", or the customer's own name. */
export function billToLabel(doc: { billTo?: unknown } | null | undefined, customer: any): string {
  return documentParty(doc || {}, customer).label;
}

/** For audit summaries: the name printed on the document. */
export function billToName(billTo: unknown, customer: any): string {
  return documentParty({ billTo }, customer).billTo.name;
}
