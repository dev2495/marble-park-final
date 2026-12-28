// eslint-disable-next-line @typescript-eslint/no-var-requires
const party = require('@marble-park/pricing-contract/document-party');

const devarsh = { name: 'Devarsh Thakkar', mobile: '9876543210', siteAddress: 'Plot 4, GIDC', city: 'Vapi', state: 'Gujarat', gstNo: null };

describe('bill-to party (who a document is made out to)', () => {
  it('no bill-to: the document is made out to the customer, as before', () => {
    const result = party.documentParty({ billTo: null }, devarsh);
    expect(result.billTo).toMatchObject({ name: 'Devarsh Thakkar', city: 'Vapi', state: 'Gujarat', source: 'customer' });
    expect(result.isOtherName).toBe(false);
    expect(result.label).toBe('Devarsh Thakkar');
    expect(result.contact).toEqual({ name: 'Devarsh Thakkar', mobile: '9876543210' });
  });

  it('a company bill-to: made out to the company, the person stays the contact', () => {
    const billTo = party.normalizeBillTo({ name: '  ABC Interiors  Pvt Ltd ', gstin: '27abcde1234f1z5', address: 'Andheri', city: 'Mumbai' });
    expect(billTo).toEqual({ profileId: null, name: 'ABC Interiors Pvt Ltd', gstin: '27ABCDE1234F1Z5', address: 'Andheri', city: 'Mumbai', state: 'Maharashtra', stateCode: '27' });
    const result = party.documentParty({ billTo }, devarsh);
    expect(result.billTo).toMatchObject({ name: 'ABC Interiors Pvt Ltd', gstin: '27ABCDE1234F1Z5', state: 'Maharashtra', stateCode: '27', source: 'document' });
    expect(result.isOtherName).toBe(true);
    expect(result.label).toBe('ABC Interiors Pvt Ltd · Devarsh Thakkar');
    expect(result.contact.mobile).toBe('9876543210');
  });

  it('the GSTIN decides the state; a typed state that disagrees is overruled', () => {
    expect(party.normalizeBillTo({ name: 'ABC', gstin: '24ABCDE1234F1Z5', state: 'Maharashtra' })).toMatchObject({ state: 'Gujarat', stateCode: '24' });
  });

  it('refuses a malformed GSTIN or a one-letter name with a message for the user', () => {
    expect(() => party.normalizeBillTo({ name: 'ABC Interiors', gstin: '27ABCDE1234' })).toThrow(/not a valid GSTIN/);
    expect(() => party.normalizeBillTo({ name: 'ABC Interiors', gstin: '99ABCDE1234F1Z5' })).toThrow(/not a valid GSTIN/);
    expect(() => party.normalizeBillTo({ name: 'A' })).toThrow(/at least 2/);
  });

  it('an empty bill-to means the customer: null, never an error', () => {
    expect(party.normalizeBillTo(null)).toBeNull();
    expect(party.normalizeBillTo({ name: '   ' })).toBeNull();
    expect(party.normalizeBillTo('')).toBeNull();
  });

  it('reads a bill-to stored as a JSON string', () => {
    const stored = JSON.stringify({ name: 'ABC Interiors Pvt Ltd', gstin: '27ABCDE1234F1Z5' });
    expect(party.documentParty({ billTo: stored }, devarsh).billTo.name).toBe('ABC Interiors Pvt Ltd');
  });

  it('an invoice copy keeps its name after the customer is renamed', () => {
    const snapshot = party.billToSnapshot({ billTo: null }, devarsh);
    expect(snapshot).toMatchObject({ name: 'Devarsh Thakkar', source: 'customer', contactName: 'Devarsh Thakkar', contactMobile: '9876543210' });
    const renamed = { ...devarsh, name: 'D. Thakkar' };
    expect(party.documentParty({ billTo: snapshot }, renamed).billTo.name).toBe('Devarsh Thakkar');
  });

  it('a customer GSTIN gives the customer state code', () => {
    expect(party.customerParty({ name: 'X', gstNo: '24ABCDE1234F1Z5', state: 'Maharashtra' })).toMatchObject({ stateCode: '24', state: 'Gujarat' });
    expect(party.isValidGstin('24ABCDE1234F1Z5')).toBe(true);
    expect(party.isValidGstin('')).toBe(false);
  });
});
