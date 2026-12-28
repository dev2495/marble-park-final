// Signs in to the sample shop as one of its people, on a desktop or a phone screen.
const WEB = process.env.GUIDE_WEB || 'http://localhost:3000';
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 },
  phone: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
exports.WEB = WEB;
exports.still = async (page) => {
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(600);
};
exports.newPage = async (browser, login, size = 'desktop') => {
  const context = await browser.newContext({ ...SIZES[size], locale: 'en-IN', timezoneId: 'Asia/Kolkata', reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(`${WEB}/login`);
  await page.locator('input').first().fill(`${login}@marblepark.com`);
  await page.locator('input[type=password]').fill('password123');
  await page.locator('button[type=submit]').click();
  await page.waitForURL(/dashboard/, { timeout: 40000 });
  await exports.still(page);
  page.phone = size === 'phone';
  page.go = async (address) => { await page.goto(WEB + address); await exports.still(page); };
  return page;
};
