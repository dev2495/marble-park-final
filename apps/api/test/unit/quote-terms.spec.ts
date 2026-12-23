import { readTermSets, termsForCharges, termsInForce, termsIssue } from '@marble-park/pricing-contract/quote-terms';

const SHOP = '1. Freight and labour are extra and subject to applicable GST.\n2. Payment is 100% advance unless agreed in writing.\n3. Goods once sold require an approved return.\n4. Product images are references; shade and batch are confirmed at order stage.';
const row = (kind: string, amount = 1200) => ({ kind, label: kind, amount });

describe('terms on a quote', () => {
  it('its own text first, then the terms of the day it was confirmed, then the shop now', () => {
    expect(termsInForce('Own', 'Then', 'Now')).toBe('Own');
    expect(termsInForce('  ', 'Then', 'Now')).toBe('Then');
    expect(termsInForce('', undefined, 'Now')).toBe('Now');
  });

  it('finds a charge the terms call extra, and says it is included', () => {
    expect(termsIssue(SHOP, [])).toBe(''); expect(termsIssue(SHOP, [row('freight', 0)])).toBe(''); expect(termsIssue(SHOP, [row('other')])).toBe('');
    expect(termsIssue(SHOP, [row('freight')])).toBe('extra'); expect(termsIssue(SHOP, [row('unloading')])).toBe('extra'); // unloading is labour
    const fixed = termsForCharges(SHOP, [row('freight'), row('unloading', 450)]);
    expect(fixed.split('\n')[0]).toBe('1. Freight and unloading are included in the total as shown. Any other transport or labour is extra.');
    expect(fixed.split('\n').slice(1)).toEqual(SHOP.split('\n').slice(1));
  });

  it('agrees once corrected, for every mix of charges, and says so again when the charges change', () => {
    const mixes = [[row('freight')], [row('loading')], [row('freight'), row('loading'), row('unloading')], [row('freight'), row('other')]];
    for (const from of mixes) {
      const fixed = termsForCharges(SHOP, from); expect(termsIssue(fixed, from)).toBe('');
      expect(termsIssue(fixed, [])).toBe('included');
      for (const to of [...mixes, []]) { const again = termsForCharges(fixed, to); expect([termsIssue(again, to), again.split('\n').length]).toEqual(['', 4]); }
    }
    expect(termsForCharges(termsForCharges(SHOP, [row('freight')]), []).split('\n')[0]).toBe('1. Freight and labour are extra.');
  });

  it('changes only the words about the charge: payment and return terms on the same line stay', () => {
    const line = '1. Payment 100% advance; freight and labour extra; goods once sold are not returned.';
    expect(termsForCharges(line, [row('freight')])).toBe('1. Payment 100% advance; Freight is included in the total as shown. Any other transport or labour is extra; goods once sold are not returned.');
    expect(termsForCharges('Freight is extra. Cut pieces are not taken back.', [row('freight')])).toBe('Freight is included in the total as shown. Any other transport or labour is extra. Cut pieces are not taken back.');
  });

  it('a line that only mentions delivery, and words of the shop\'s own about freight, are left alone', () => {
    expect(termsIssue('Delivery within 7 days.\nUnloading by the customer.', [row('freight'), row('unloading')])).toBe('');
    expect(termsIssue('Freight is included in the rate.', [])).toBe('');
  });

  it('saved sets need a name and a text, and no name twice', () => {
    expect(readTermSets(undefined)).toEqual([]);
    expect(readTermSets([{ id: 'a', name: ' Granite  and stone ', text: ' Natural stone varies.\r\nNo return after cutting. ' }])).toEqual([{ id: 'a', name: 'Granite and stone', text: 'Natural stone varies.\nNo return after cutting.' }]);
    expect(() => readTermSets([{ name: '', text: 'x' }])).toThrow(/name/);
    expect(() => readTermSets([{ name: 'A', text: ' ' }])).toThrow(/write the terms/);
    expect(() => readTermSets([{ name: 'A', text: 'x' }, { name: 'a', text: 'y' }])).toThrow(/twice/);
    expect(() => readTermSets(Array.from({ length: 21 }, (_, i) => ({ name: `T${i}`, text: 'x' })))).toThrow(/at most 20/);
  });
});
