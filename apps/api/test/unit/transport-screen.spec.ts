import { join } from 'path';

// Loaded by path at run time, like dispatch-load-state.spec.ts: the web app stays out of the API's own build.
const { EMPTY_TRANSPORT, loadOrdersInput, moveStop, papersInput, stopNumbers, transportErrors, transportInput } = require(join(__dirname, '../../../web/src/app/dashboard/dispatch/load-state'));
const { driverWhatsapp, tripMessage } = require(join(__dirname, '../../../web/src/lib/trip-share'));

const entry = (id: string, customerId: string) => ({ order: { salesOrderId: id, customer: { id: customerId, name: customerId } }, lines: { L: { line: { id: 'L', specialOrder: true, batches: [] }, quantity: 1, shade: null } }, mixedShadeReason: '', partSendReason: '' });
const picked: any = { a: entry('a', 'Asha'), b: entry('b', 'Bala'), a2: entry('a2', 'Asha'), c: entry('c', 'Chetan') };

describe('the load form', () => {
  it('numbers a stop for each customer and moves a customer with every order of theirs', () => {
    expect(stopNumbers(picked)).toEqual({ Asha: 1, Bala: 2, Chetan: 3 });
    const moved = moveStop(picked, 'Asha', 1);
    expect(stopNumbers(moved)).toEqual({ Bala: 1, Asha: 2, Chetan: 3 });
    expect(loadOrdersInput(moved).map((row: any) => row.salesOrderId)).toEqual(['b', 'a', 'a2', 'c']);
    expect(moveStop(picked, 'Asha', -1)).toBe(picked);
    expect(moveStop(picked, 'Chetan', 1)).toBe(picked);
  });

  it('an empty amount is "not entered", never zero, and nothing about cost goes for someone who may not see it', () => {
    const value = { ...EMPTY_TRANSPORT, vehicleNumber: 'gj 05 xx 0101' };
    expect(transportInput(value)).toMatchObject({ vehicleNumber: 'GJ 05 XX 0101', freightTerms: 'we_pay', freightCost: undefined, loadingCost: undefined });
    expect(transportInput({ ...value, freight: '0' }).freightCost).toBe(0);
    expect(transportInput({ ...value, freight: '1,250.50', terms: 'customer_pays' })).not.toHaveProperty('freightCost');
    expect(transportInput({ ...value, freight: '900' }, false)).not.toHaveProperty('freightTerms');
    expect(papersInput({ ...value, mode: 'self_pickup', lr: 'X' })).toEqual({});
  });

  it('asks why only when the freight is not the saved rate', () => {
    const value = { ...EMPTY_TRANSPORT, vehicleNumber: 'GJ 05 XX 0101', freight: '400' };
    expect(transportErrors(value, { suggested: 305, text: '' })).toHaveProperty('freightReason');
    expect(transportErrors({ ...value, freightReason: 'Longer distance' }, { suggested: 305, text: '' })).toEqual({});
    expect(transportErrors({ ...value, freight: '305.00' }, { suggested: 305, text: '' })).toEqual({});
    expect(transportErrors({ ...value, freight: '' }, { suggested: 305, text: '' })).toEqual({});
    expect(transportErrors(value, null)).toEqual({});
    expect(transportErrors({ ...value, other: '50' }, null)).toHaveProperty('otherReason');
    expect(transportErrors({ ...value, eway: '123' }, null)).toHaveProperty('eway');
  });
});

describe('the message to the driver', () => {
  it('has the stops, phones and addresses, and no money', () => {
    const text = tripMessage({ loadNumber: 'LD/2026/0007', vehicleNumber: 'GJ 05 XX 0101', stops: [
      { number: 1, customerName: 'Asha', phone: '9800000001', address: '12 Lake Road, Surat', area: 'Surat', collect: 1180, slips: [{ challanNumber: 'CH/2026/0001', freightShare: 99 }, { challanNumber: 'CH/2026/0002' }] },
      { number: 2, customerName: 'Bala', phone: '', address: '', area: 'Navsari', slips: [{ challanNumber: 'CH/2026/0003' }] },
    ] });
    expect(text.split('\n')).toEqual(['Trip LD/2026/0007, GJ 05 XX 0101', '', '1. Asha', 'Phone: 9800000001', 'Address: 12 Lake Road, Surat', 'Slip: CH/2026/0001, CH/2026/0002', '', '2. Bala', 'Address: Navsari', 'Slip: CH/2026/0003', '', 'Please bring back the signed slips.', 'Marble Park']);
    expect(text).not.toMatch(/₹|1180|1,180|99|Rs/);
    expect(driverWhatsapp('098765 43210', 'x')).toBe('https://wa.me/919876543210?text=x');
    expect(driverWhatsapp('', 'x')).toBe('https://wa.me/?text=x');
  });
});
