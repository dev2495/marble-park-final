'use strict';

/**
 * Who a document is made out to ("bill to") and who the person behind it is.
 *
 * The customer is a person, identified by phone (for example Devarsh). A quote,
 * sales order or invoice may be made out to another name of theirs, usually
 * their company. The document then carries `billTo`, a copy taken when it was
 * made, so later edits to the customer or to the saved billing name never change
 * a document already issued. `billTo` null means the customer's own details,
 * which is how every document worked before bill-to existed.
 *
 * Every PDF, screen and the invoice GST split read the party through
 * documentParty(); nothing prints customer.name directly.
 */

const STATE_CODES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '25': 'Daman and Diu', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra',
  '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
};

// 2 digits state code, 10 character PAN, entity number, 'Z', check character.
const GSTIN_PATTERN = /^(\d{2})[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const text = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();

function cleanGstin(value) {
  return String(value == null ? '' : value).replace(/\s+/g, '').toUpperCase();
}

/** State code ('24') from a GSTIN, or null when it is not a GSTIN of a known state. */
function gstinStateCode(gstin) {
  const match = GSTIN_PATTERN.exec(cleanGstin(gstin));
  return match && STATE_CODES[match[1]] ? match[1] : null;
}

function isValidGstin(gstin) {
  return Boolean(gstinStateCode(gstin));
}

function stateName(code) {
  return STATE_CODES[String(code || '')] || null;
}

function parseJson(value) {
  if (!value) return null;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return typeof value === 'object' ? value : null;
}

/**
 * Checks and tidies a bill-to party typed or picked on screen. Returns the party
 * to store, or null when none was given (= the customer's own name). Throws an
 * Error with a message fit to show the user when something is wrong.
 */
function normalizeBillTo(input) {
  const raw = parseJson(input);
  if (!raw) return null;
  const name = text(raw.name);
  if (!name) return null;
  if (name.length < 2) throw new Error('Enter the billing name (at least 2 letters).');
  if (name.length > 160) throw new Error('The billing name is too long (160 letters at most).');
  const gstin = cleanGstin(raw.gstin);
  let stateCode = null;
  let state = text(raw.state) || null;
  if (gstin) {
    stateCode = gstinStateCode(gstin);
    if (!stateCode) throw new Error(`${gstin} is not a valid GSTIN. It has 15 characters and starts with the 2-digit state code, for example 24ABCDE1234F1Z5.`);
    // With a GSTIN the state is the GSTIN's state; it can never disagree with it.
    state = STATE_CODES[stateCode];
  }
  return {
    profileId: text(raw.profileId) || null,
    name,
    gstin: gstin || null,
    address: text(raw.address),
    city: text(raw.city),
    state,
    stateCode,
  };
}

/** The customer's own details in bill-to shape. */
function customerParty(customer) {
  const c = customer || {};
  const gstin = cleanGstin(c.gstNo || c.gstin) || null;
  const stateCode = gstinStateCode(gstin);
  return {
    profileId: null,
    name: text(c.name) || 'Customer',
    gstin,
    address: text(c.siteAddress || c.address),
    city: text(c.city),
    state: stateCode ? STATE_CODES[stateCode] : (text(c.state) || null),
    stateCode,
  };
}

/**
 * The party a document is made out to, plus the contact person.
 *   documentParty(quoteOrOrderOrInvoice, customer)
 * - billTo: the document's copy when it has one, else the customer's own details.
 * - contact: always the customer (the person: name and mobile).
 * - isOtherName: true when the document is made out to a different name than the customer.
 * - label: "ABC Interiors Pvt Ltd · Devarsh" when the names differ, else the name.
 */
function documentParty(doc, customer) {
  const c = customer || (doc && doc.customer) || {};
  const own = customerParty(c);
  const copy = parseJson(doc && doc.billTo);
  const copyName = copy ? text(copy.name) : '';
  const billTo = copyName
    ? {
      profileId: text(copy.profileId) || null,
      name: copyName,
      gstin: cleanGstin(copy.gstin) || null,
      address: text(copy.address),
      city: text(copy.city),
      state: text(copy.state) || (gstinStateCode(copy.gstin) ? STATE_CODES[gstinStateCode(copy.gstin)] : null),
      stateCode: gstinStateCode(copy.gstin) || (text(copy.stateCode) || null),
      source: 'document',
    }
    : { ...own, source: 'customer' };
  const contactName = text(c.name) || text(copy && copy.contactName) || billTo.name;
  const contactMobile = text(c.mobile || c.phone) || text(copy && copy.contactMobile);
  const isOtherName = billTo.source === 'document' && billTo.name.toLowerCase() !== contactName.toLowerCase();
  return {
    billTo,
    contact: { name: contactName, mobile: contactMobile },
    isOtherName,
    label: isOtherName ? `${billTo.name} · ${contactName}` : billTo.name,
  };
}

/** A copy to store on an order or invoice, taken from its source document (or the customer). */
function billToSnapshot(doc, customer) {
  const party = documentParty(doc, customer);
  const { source, ...billTo } = party.billTo;
  return { ...billTo, source, contactName: party.contact.name, contactMobile: party.contact.mobile };
}

module.exports = {
  STATE_CODES,
  gstinStateCode,
  isValidGstin,
  stateName,
  normalizeBillTo,
  customerParty,
  documentParty,
  billToSnapshot,
};
