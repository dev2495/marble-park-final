// Payments and advances: cash taken by sales, confirmed by the office, a wrong amount put right, an advance taken and used.
const { record } = require('../rec.cjs');
const { customer, order } = require('../helper.cjs');

record('money', async ({ as, beat, type, pick, look, button, dialog }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  const made = await order(shanti, { statuario: 10 });
  const inDialog = (page, name) => dialog(page).getByRole('button', { name });
  let p = await as('sales');
  await p.go('/dashboard/customers');
  await beat(p, 'customer', p.getByRole('main').getByRole('link', { name: 'Shanti Bungalow' }), null, { wait: 1200 });
  await beat(p, 'take', button(p, /^Take payment for/), null, { wait: 600 });
  await beat(p, 'amount', dialog(p).getByLabel(/^Amount/), type(5000), { wait: 300 });
  await beat(p, 'send', inDialog(p, /^Send .* to the office/), null, { wait: 1500 });
  await beat(p, 'waits', p.getByText(/waiting|to confirm/i), look);

  p = await as('office');
  await p.go('/dashboard/approvals');
  await beat(p, 'confirm', button(p, /confirm|have/i), null, { wait: 900 });
  await beat(p, 'confirm_yes', inDialog(p, /^Yes, confirm/), null, { wait: 1500 });
  await p.go(`/dashboard/orders/${made.id}`);
  await beat(p, 'money_tab', p.getByRole('button', { name: /^Money/ }).or(p.getByRole('tab', { name: /^Money/ })), null, { wait: 700 });
  await beat(p, 'ledger', p.getByText('LEDGER', { exact: true }).or(p.getByText('Ledger', { exact: true })), look, { top: 200 });

  // The office types 6,000 for a UPI payment of 16,000. A manager puts it right.
  await beat(p, 'record', button(p, 'Record payment'), null, { wait: 600 });
  await beat(p, 'upi', inDialog(p, 'UPI'), null, { wait: 300 });
  await beat(p, 'wrong', dialog(p).getByLabel(/^Amount/), type(6000), { wait: 300 });
  await beat(p, 'reference', dialog(p).getByLabel(/^UPI reference/), type('UPI 5512'));
  await beat(p, 'save', inDialog(p, /^Save payment/), null, { wait: 1500 });
  await beat(p, 'due', p.getByText('Part paid').first(), look);

  p = await as('manager');
  await p.go(`/dashboard/orders/${made.id}?tab=money`);
  await beat(p, 'correct', button(p, /^Correct payment/), null, { wait: 600 });
  await beat(p, 'right', dialog(p).getByLabel(/^Amount/), { ...type(16000), do: async (spot) => { await spot.fill('16000'); await dialog(p).getByLabel('Amount was typed wrong').check(); } }, { wait: 300 });
  await beat(p, 'right_save', inDialog(p, 'Save correction'), null, { wait: 1500 });
  await beat(p, 'kept', p.getByText('RCPT/2026/0002').first(), look);

  p = await as('sales');
  await p.go(`/dashboard/customers/${shanti.id}`);
  await beat(p, 'advance', button(p, 'Take advance'), null, { wait: 600 });
  await beat(p, 'advance_not', dialog(p).getByRole('button', { name: /^SO\// }), look);
  await inDialog(p, 'Cash').click();
  await beat(p, 'advance_amount', dialog(p).getByLabel(/^Amount/), type(10000));
  await beat(p, 'advance_send', inDialog(p, /^Send/), null, { wait: 1500 });
  p = await as('office');
  await p.go('/dashboard/approvals');
  await beat(p, 'advance_confirm', button(p, /confirm|have/i), null, { wait: 900 });
  await inDialog(p, /^Yes, confirm/).click();
  await p.waitForTimeout(1500);
  p = await as('manager');
  await p.go(`/dashboard/customers/${shanti.id}`);
  await beat(p, 'use', button(p, /^Use the advance on/), null, { wait: 900 });
  await beat(p, 'use_amount', dialog(p).getByLabel(/^How much to use/), look);
  await beat(p, 'use_yes', inDialog(p, /^Use .* on this order/), null, { wait: 1500 });
  await beat(p, 'paid', p.getByText('Advance with us').first().locator('xpath=..'), look);
});
