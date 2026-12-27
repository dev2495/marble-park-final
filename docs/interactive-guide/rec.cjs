// The recorder. A flow is a list of beats: a real screen, the place to press on it, and what happens there.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { newPage, still } = require('./app.cjs');

const share = (box, view, pad) => box && [(box.x - pad) / view.width, (box.y - pad) / view.height, (box.width + pad * 2) / view.width, (box.height + pad * 2) / view.height].map((n) => +n.toFixed(4));

/** What can be pressed on the page, printed when a recording stops. */
const listed = (page) => page.evaluate(() => [...document.querySelectorAll('main button, main a, main input, main select, main textarea, [role=dialog] *')]
  .filter((e) => /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && e.getBoundingClientRect().width)
  .slice(0, 90).map((e) => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') || e.placeholder || e.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 70)}"${e.disabled ? ' off' : ''}`).join('\n'));
exports.listed = listed;

exports.record = async (name, run) => {
  const dir = path.join(__dirname, 'out', name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch();
  const beats = [];
  const pages = {};
  let current;

  const as = async (login, size = 'desktop') => (current = pages[login + size] ||= await newPage(browser, login, size));

  /**
   * One screen of the guide. The picture is taken before the action.
   *   say    id of the words        place  what to press, or null for "look at this"
   *   act    what to do there (default: click); { do } may do more than the one marked thing
   *   top    how far from the top of the screen the place should sit
   */
  const beat = async (page, say, place, act, { wait = 0, pad = 6, top } = {}) => {
    const spot = place ? (typeof place === 'string' ? page.locator(place) : place).first() : null;
    if (spot) {
      await spot.waitFor({ timeout: 15000 });
      if (top !== undefined) await spot.evaluate((e, y) => scrollBy({ top: e.getBoundingClientRect().top - y, behavior: 'instant' }), top);
      await spot.scrollIntoViewIfNeeded();
      await page.waitForTimeout(250);
    }
    const file = `${String(beats.length).padStart(2, '0')}-${say}.jpg`;
    const view = page.viewportSize();
    await page.mouse.move(view.width - 3, view.height - 3); // away from the side menu, which opens under the pointer
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(dir, file), type: 'jpeg', quality: 90 });
    beats.push({
      say, file, phone: page.phone, box: spot ? share(await spot.boundingBox(), view, pad) : null,
      kind: act?.kind || (spot ? 'press' : 'look'), value: act?.value ?? null, url: new URL(page.url()).pathname,
    });
    if (spot) await (act?.do ? act.do(spot, page) : spot.click());
    await still(page);
    if (wait) await page.waitForTimeout(wait);
  };
  const type = (value) => ({ kind: 'type', value: String(value), do: (spot) => spot.fill(String(value)) });
  const pick = (label) => ({ kind: 'pick', value: label, do: (spot) => spot.selectOption({ label }) });
  const look = { kind: 'look', do: async () => {} };

  try {
    await run({ as, beat, type, pick, look });
  } catch (error) {
    console.error('STOPPED after', beats.at(-1)?.say, ':', error.message.split('\n').slice(0, 3).join(' '));
    await current.screenshot({ path: path.join(__dirname, 'out', `stop-${name}.png`) });
    console.log(current.url(), '\n' + await listed(current));
    process.exitCode = 1;
  }
  fs.writeFileSync(path.join(dir, 'beats.json'), JSON.stringify(beats, null, 1));
  await browser.close();
  console.log(name, beats.length, 'screens');
};
