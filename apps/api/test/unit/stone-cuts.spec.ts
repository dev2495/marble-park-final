import { cutLines, cutSqft, cutsSqft, readCuts, readSize, sizeText } from '@marble-park/pricing-contract/stone-cuts';

describe('sizes to cut', () => {
  it('reads sizes the way they are written', () => {
    expect([readSize('10.5', 'ft'), readSize(`10'6"`, 'ft'), readSize(`10' 6`, 'ft'), readSize('10’6”', 'ft'), readSize('10 ft 6 in', 'ft'), readSize(`6"`, 'ft')]).toEqual([10.5, 10.5, 10.5, 10.5, 10.5, 0.5]);
    expect([readSize('126', 'in'), readSize(`10'6"`, 'in')]).toEqual([126, 126]);
    expect([readSize(`2'1 1/2"`, 'ft'), readSize('25 1/2', 'in'), readSize('1/2"', 'in')]).toEqual([2.125, 25.5, 0.5]);
    for (const bad of ['', 'abc', '10 6', '-4', `10'x`]) expect(readSize(bad, 'ft')).toBeNaN();
  });
  it('adds up a kitchen: platform, second side and skirting', () => {
    const kitchen = [{ length: `10'6"`, width: `2'1"`, pieces: 1, note: 'Platform' }, { length: 6, width: 2, pieces: 2 }, { length: `10'6"`, width: `4"`, pieces: 1, note: 'Skirting' }];
    expect(kitchen.map(cutSqft)).toEqual([21.88, 24, 3.5]); // 10.5 x 2.0833, 6 x 2 x 2, 10.5 x 0.3333
    expect(cutsSqft(kitchen)).toBe(49.38);
    expect(cutLines(readCuts(kitchen))).toEqual([`Platform: 10'6" x 2'1", 1 pc`, `6' x 2', 2 pc`, `Skirting: 10'6" x 4", 1 pc`]);
  });
  it('the same size in inches gives the same sq ft', () => expect(cutSqft({ length: 126, width: 25, unit: 'in', pieces: 1 })).toBe(cutSqft({ length: `10'6"`, width: `2'1"`, pieces: 1 })));
  it('leaves out empty rows and refuses half a size, part pieces and odd sizes', () => {
    expect(readCuts([{ length: '', width: '' }, { length: 4, width: 1 }])).toEqual([{ length: 4, width: 1, unit: 'ft', pieces: 1, note: '' }]);
    expect(readCuts(undefined)).toEqual([]);
    expect(() => readCuts([{ length: 4, width: '' }])).toThrow(/Size 1 needs a length and a width/);
    expect(() => readCuts([{ length: 4, width: 1, pieces: 1.5 }])).toThrow(/whole number/);
    expect(() => readCuts([{ length: 400, width: 1 }])).toThrow(/Size 1/);
    expect(() => readCuts('x')).toThrow();
  });
  it('a size that is no clean eighth of an inch stays in feet', () => { expect(sizeText(9.466, 'ft')).toBe('9.47 ft'); expect(sizeText(2.0625, 'ft')).toBe(`2'0.75"`); expect(sizeText(25.5, 'in')).toBe('25.5"'); });
});
