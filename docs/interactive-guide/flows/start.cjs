// Start here: signing in, the menu, search, the work inbox and help.
const { record } = require('../rec.cjs');
const { customer, order, gql } = require('../helper.cjs');
const { WEB, still } = require('../app.cjs');

record('start', async ({ as, beat, type, look, button }) => {
  const shanti = await customer('Shanti Bungalow', '9825000001');
  await order(shanti, { statuario: 10 });
  const inside = await as('sales');
  const p = await inside.context().browser().newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5, locale: 'en-IN', timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce' }).then((context) => context.newPage());
  p.setDefaultTimeout(8000);
  p.phone = false;
  await p.goto(`${WEB}/login`);
  await still(p);
  await beat(p, 'email', p.locator('input').first(), type('sales@marblepark.com'));
  await beat(p, 'password', p.locator('input[type=password]'), { ...type('••••••••'), do: (spot) => spot.fill('password123') });
  await beat(p, 'sign_in', p.locator('button[type=submit]'), null, { wait: 2500 });
  await beat(p, 'home', null);
  await beat(p, 'menu', button(p, 'Expand menu').locator('svg'), null, { wait: 500 });
  await beat(p, 'menu_open', p.getByRole('link', { name: 'Customers' }).first(), look);
  await p.getByRole('button', { name: /^Collapse menu/ }).first().click().catch(() => {});
  const search = p.getByPlaceholder(/^Search customer/).or(p.getByRole('button', { name: /^Search customer/ })).first();
  await beat(p, 'search', search, { ...type('shanti'), do: async (spot) => { await spot.click(); await p.keyboard.type('shanti'); await p.waitForTimeout(1300); } });
  await beat(p, 'found', p.getByRole('option', { name: /Shanti Bungalow/ }).or(p.getByText('Shanti Bungalow')).first(), null, { wait: 1200 });
  await beat(p, 'customer', p.getByRole('main').getByRole('heading').first(), look);

  // The shop checks for new work once a minute.
  for (let n = 0; n < 40 && !(await gql('dispatch', '{ notificationInbox(view: "team") }')).items.length; n += 1) await new Promise((next) => setTimeout(next, 2500));
  const d = await as('dispatch');
  await d.go('/dashboard');
  await beat(d, 'bell', d.locator('header').getByRole('button', { name: /notification|inbox/i }).or(d.locator('header').getByRole('link', { name: /notification|inbox/i })).first(), null, { wait: 900 });
  await beat(d, 'inbox', d.getByRole('link', { name: /Open full inbox/ }).or(d.getByText('Open full inbox')), null, { wait: 1500 });
  await beat(d, 'team', button(d, /^Team queue/), null, { wait: 900 });
  await beat(d, 'claim', button(d, 'Claim task'), null, { wait: 1200 });
  await button(d, /^My work/).click();
  await d.waitForTimeout(900);
  await beat(d, 'do_it', d.getByRole('link', { name: 'Review fulfilment' }), null, { wait: 1500 });
  await beat(d, 'there', d.getByRole('main').getByRole('heading').first(), look);
  await d.go('/dashboard');
  await beat(d, 'help', d.getByRole('link', { name: /^Help/ }).last(), look);
  await d.go('/dashboard/profile');
  const h = await as('sales');
  await h.go('/dashboard/quotes');
  await beat(h, 'page_help', h.locator('header').getByRole('link', { name: /help/i }).first(), look);

});
