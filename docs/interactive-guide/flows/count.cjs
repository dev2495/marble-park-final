// Stock count, transfer and month end: three boxes missing, a reason, the owner's approval, stock moved, the month closed.
const { record } = require('../rec.cjs');

record('count', async ({ as, beat, type, pick, look, button, dialog, paper }) => {
  const p = await as('inventory');
  await p.go('/dashboard/inventory/stock-count');

  await beat(p, 'counted', p.getByLabel(/^Counted quantity of batch OS\/2026\/0001-001/), { ...type(234), do: async (spot) => { await spot.fill('234'); await spot.press('Tab'); } }, { wait: 600 });
  await beat(p, 'why', p.getByLabel('Not found').first(), null, { wait: 300 });
  await beat(p, 'same', p.locator('li, article, tr, section, div', { hasText: 'batch OS/2026/0001-004' }).last().locator('xpath=ancestor::*[.//button[contains(., "Same as system")]][1]').getByRole('button', { name: 'Same as system' }), null, { wait: 400 });
  await beat(p, 'send', button(p, /^Send .* for approval/), null, { wait: 1800 });
  const o = await as('owner');
  await o.go('/dashboard/inventory/stock-count');
  await beat(o, 'sent', button(o, /^Sent counts/), null, { wait: 900 });
  await beat(o, 'approve', button(o, /^Approve and change/), null, { wait: 1500 });
  await p.go('/dashboard/inventory/transfers');

  await beat(o, 'changed', o.getByText(/^Stock was changed/), look);
  await p.go('/dashboard/inventory/transfers');
  await beat(p, 'from', p.getByLabel(/^From/), { ...pick('MAIN · Main godown'), do: async (spot) => { await spot.selectOption({ label: 'MAIN · Main godown' }); await p.getByLabel(/^To/).selectOption({ label: 'SHOW · Showroom store' }); } }, { wait: 900 });
  const tile = await p.locator('option', { hasText: 'TRAV-BEIGE' }).first().innerText();
  await beat(p, 'what', p.getByLabel(/^Add reserved-free/), pick(tile.trim()), { wait: 700 });
  await beat(p, 'move_qty', p.getByPlaceholder('Enter qty').or(p.getByLabel('Enter qty')), type(20));
  await beat(p, 'move_make', button(p, 'Create transfer'), null, { wait: 1800 });
  await beat(p, 'move_approve', button(p, 'Approve'), null, { wait: 1500 });
  await beat(p, 'move_send', button(p, 'Dispatch', true), null, { wait: 1500 });
  await beat(p, 'move_got', button(p, 'Receive', true), null, { wait: 1500 });
  await beat(p, 'move_done', p.getByText('ST/2026/0001').first(), look);
  await o.go('/dashboard/inventory/control');
  await beat(o, 'close_open', button(o, /^Period close/), null, { wait: 900 });
  await beat(o, 'close_month', o.getByLabel(/^Month/), look);
  await beat(o, 'close_count', o.getByLabel(/^Posted physical count/), look);
  await beat(o, 'close_lock', button(o, /^Close and lock/), look);
});
