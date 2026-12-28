import { paymentDays } from '../../src/modules/receivables/payment-terms';

describe('payment terms -> days until an invoice is due', () => {
  it('reads Net 30 the way staff type it', () => {
    expect(paymentDays('Net 30')).toBe(30);
    expect(paymentDays('net30')).toBe(30);
    expect(paymentDays('NET-45')).toBe(45);
    expect(paymentDays('Net: 15')).toBe(15);
  });

  it('reads "N days" and a bare number', () => {
    expect(paymentDays('30 days')).toBe(30);
    expect(paymentDays('15 day credit')).toBe(15);
    expect(paymentDays('7d')).toBe(7);
    expect(paymentDays('60')).toBe(60);
  });

  it('no number of days means due at once, and nothing silly', () => {
    expect(paymentDays('')).toBe(0);
    expect(paymentDays(null)).toBe(0);
    expect(paymentDays('Cash on order')).toBe(0);
    expect(paymentDays('Immediate')).toBe(0);
    expect(paymentDays('50% advance, balance on delivery')).toBe(0);
    expect(paymentDays('9999')).toBe(0);
    expect(paymentDays('Net 900')).toBe(365);
  });
});
