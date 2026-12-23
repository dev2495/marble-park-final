import { OUR_VEHICLES, pickRate, rateAmount, splitPaise, vehicleKey } from '../../src/modules/transport/freight-rules';

describe('freight rules', () => {
  it('shares always add up to the cost, to the paisa', () => {
    expect(splitPaise(10000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
    expect(splitPaise(1, [5, 9, 5])).toEqual([0, 1, 0]);
    expect(splitPaise(100001, [333.33, 0.01, 666.66])).toEqual([33333, 1, 66667]); // 33333.33, 1.00 and 66666.67
    expect(splitPaise(777, [0, 0])).toEqual([389, 388]); // nothing to go by: equal parts
    expect(splitPaise(0, [3, 4])).toEqual([0, 0]);
    expect(splitPaise(500, [])).toEqual([]);
    for (let round = 0; round < 300; round += 1) {
      const weights = Array.from({ length: 1 + (round % 9) }, () => Math.random() * 10 ** (round % 6));
      const total = Math.floor(Math.random() * 1e8);
      const parts = splitPaise(total, weights);
      expect(parts.reduce((sum, part) => sum + part, 0)).toBe(total);
      expect(parts.every((part) => Number.isInteger(part) && part >= 0)).toBe(true);
    }
  });

  const rate = (id: string, over: any = {}) => ({ id, transporterId: null, area: null, vehicleType: null, basis: 'trip', amount: 100, minimum: 0, createdAt: new Date('2026-12-01'), ...over });
  it('the most specific active rate wins, then the newest', () => {
    const about = { transporterId: 'T1', areas: ['Surat', 'Navsari'], vehicleType: 'Truck' };
    const any = rate('any'); const own = rate('own', { transporterId: OUR_VEHICLES, area: 'Surat', vehicleType: 'Truck' });
    const area = rate('area', { area: 'surat ' }); const both = rate('both', { transporterId: 'T1', area: 'Navsari' });
    const full = rate('full', { transporterId: 'T1', area: 'Surat', vehicleType: 'truck' }); const other = rate('other', { transporterId: 'T2', area: 'Surat', vehicleType: 'Truck' });
    expect(pickRate([any, own, area, both, full, other], about)?.id).toBe('full');
    expect(pickRate([any, own, area, both, other], about)?.id).toBe('both');
    expect(pickRate([any, area, rate('newer', { vehicleType: 'Truck', createdAt: new Date('2026-12-09') })], about)?.id).toBe('newer');
    expect(pickRate([own, other], about)).toBeNull();
    expect(pickRate([any, own], { ...about, transporterId: OUR_VEHICLES })?.id).toBe('own'); // "any transporter" is not our own vehicle
    expect(pickRate([any], { ...about, transporterId: OUR_VEHICLES })).toBeNull();
    expect(pickRate([any, other], { ...about, transporterId: null })?.id).toBe('any'); // a transporter nobody saved yet
  });

  it('works out the amount by trip, kg, box or stop, never below the minimum', () => {
    const load = { kg: 1240.5, boxes: 38, stops: 3 };
    expect(rateAmount(rate('a', { amount: 1500 }), load)).toBe(1500);
    expect(rateAmount(rate('a', { basis: 'kg', amount: 1.35 }), load)).toBe(1674.68);
    expect(rateAmount(rate('a', { basis: 'box', amount: 12, minimum: 500 }), load)).toBe(500);
    expect(rateAmount(rate('a', { basis: 'stop', amount: 250.5 }), load)).toBe(751.5);
    expect(rateAmount(rate('a', { basis: 'kg', amount: 2, minimum: 0 }), { ...load, kg: null })).toBeNull(); // weight not known: ask for the amount
    expect(rateAmount(rate('a', { basis: 'kg', amount: 2, minimum: 400 }), { ...load, kg: null })).toBeNull();
  });

  it('one vehicle however it is typed', () => {
    expect([vehicleKey('GJ 05 ab-1234'), vehicleKey('gj05AB1234'), vehicleKey('')]).toEqual(['GJ05AB1234', 'GJ05AB1234', '']);
  });
});
