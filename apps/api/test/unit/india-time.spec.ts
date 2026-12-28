import { indiaDateWhere, indiaDayKey, parseDayKey, startOfIndiaDay } from '../../src/modules/common/india-time';

describe('India calendar days for list filters', () => {
  it('an India day starts at 18:30 UTC the evening before', () => {
    expect(startOfIndiaDay('2026-12-08').toISOString()).toBe('2026-12-07T18:30:00.000Z');
    // 1 am India time on 8 Dec is still 7 Dec in UTC, but it is 8 Dec in India.
    expect(indiaDayKey(new Date('2026-12-07T19:30:00.000Z'))).toBe('2026-12-08');
  });

  it('from-to covers both whole India days', () => {
    const where = indiaDateWhere(null, '2026-12-01', '2026-12-08')!;
    expect(where.gte!.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(where.lt!.toISOString()).toBe('2026-12-08T18:30:00.000Z');
  });

  it('today starts at India midnight; week and month count today', () => {
    const today = startOfIndiaDay();
    expect(indiaDateWhere('today')!.gte!.getTime()).toBe(today.getTime());
    expect(indiaDateWhere('week')!.gte!.getTime()).toBe(today.getTime() - 6 * 86400000);
    expect(indiaDateWhere('month')!.gte!.getTime()).toBe(today.getTime() - 29 * 86400000);
    expect(indiaDateWhere('all')).toBeNull();
  });

  it('this month starts at India midnight on the 1st, also in the hours when UTC is still in the month before', () => {
    const from = (now: string) => indiaDateWhere('this_month', null, null, new Date(now))!.gte!.toISOString();
    expect(from('2026-12-26T06:00:00.000Z')).toBe('2026-11-30T18:30:00.000Z');
    expect(from('2026-12-31T18:29:59.999Z')).toBe('2026-11-30T18:30:00.000Z');
    expect(from('2026-12-31T18:30:00.000Z')).toBe('2026-12-31T18:30:00.000Z'); // 1 January, 00:00 in India
    expect(indiaDateWhere('month', null, null, new Date('2026-12-26T06:00:00.000Z'))!.gte!.toISOString()).toBe('2026-11-26T18:30:00.000Z');
  });

  it('a later from date wins over a quick range; bad dates are ignored', () => {
    expect(indiaDateWhere('month', '2099-01-01')!.gte!.toISOString()).toBe('2098-12-31T18:30:00.000Z');
    expect(parseDayKey('2026-02-30')).toBeNull();
    expect(parseDayKey('yesterday')).toBeNull();
    expect(indiaDateWhere(null, 'nonsense', '')).toBeNull();
  });
});
