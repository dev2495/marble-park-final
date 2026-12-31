import '@fontsource-variable/fraunces/opsz.css';
import '@fontsource-variable/fraunces/opsz-italic.css';
import '@fontsource-variable/manrope';
import './style.css';
import Lenis from 'lenis';
import { startEnquiry, askAbout } from './enquiry';
import { STOPS, TIMELINE } from './walk';
import type { Exhibit, World } from './world';

const $ = <T extends HTMLElement>(selector: string) => document.querySelector(selector) as T;
// Dev only: ?p=0.42 freezes the walk at that point of the rail, for checking a single frame.
const frozen = import.meta.env.DEV ? new URLSearchParams(location.search).get('p') : null;
const reducedMotion = frozen !== null || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

if (frozen !== null) document.querySelector<HTMLElement>('#loader')!.style.display = 'none';
history.scrollRestoration = 'manual';
window.scrollTo(0, 0);

const journey = $('#journey');
const curtain = $('#curtain');
let world: World | null = null;

// Card timings and room stops are written on the rail's own scale; the walk says
// where on the page each of them falls, which depends on the shape of the screen.
const toScroll = (rail: number) => (world ? world.toScroll(rail) : Math.min(1, Math.max(0, rail)));
const cards = [...document.querySelectorAll<HTMLElement>('.card')].map((element) => ({ element, from: 0, to: 0 }));
const railButtons = [...document.querySelectorAll<HTMLButtonElement>('.rail button')];
const stops = (Object.entries(STOPS) as Array<[keyof typeof STOPS, number]>).map(([name, rail]) => ({ name, rail, at: rail }));

function layout() {
  if (world) journey.style.height = `${Math.round((world.screens + 1) * 100)}vh`;
  for (const card of cards) {
    const from = Number(card.element.dataset.in) / TIMELINE;
    const to = Number(card.element.dataset.out) / TIMELINE;
    card.from = from < 0 ? -1 : toScroll(from);
    card.to = to > 1 ? 3 : toScroll(to);
  }
  for (const stop of stops) stop.at = toScroll(stop.rail);
  walkLength = Math.max(1, journey.offsetHeight - $('#stage').clientHeight);
}

// Read once per layout, not once per frame. The stage is as tall as the screen without the browser's
// own bars, so a phone's address bar sliding away does not move the camera.
let walkLength = 1;
const span = () => walkLength;
const progress = () => (frozen !== null ? toScroll(Number(frozen)) : Math.min(1, Math.max(0, window.scrollY / span())));

layout();

// ------------------------------------------------------------- scrolling

const lenis = reducedMotion ? null : new Lenis({ lerp: 0.14, wheelMultiplier: 1 });
lenis?.stop();
if (import.meta.env.DEV) Object.assign(window, { __lenis: lenis });

const topOf = (target: number | HTMLElement) => (typeof target === 'number' ? target : target.getBoundingClientRect().top + window.scrollY);
let jumping = false;

/** Close by, glide there. Further off, dim the lights and be there: nobody wants to be flown through five rooms. */
function goTo(target: number | HTMLElement) {
  const top = topOf(target);
  const far = Math.abs(top - window.scrollY) > window.innerHeight * 1.6;
  const alongWalk = Math.min(top, window.scrollY) < span();
  if (!lenis) { window.scrollTo({ top }); return; }
  if (!far || !alongWalk) { lenis.scrollTo(top, { duration: 1.3, easing: (t) => 1 - Math.pow(1 - t, 4) }); return; }
  if (jumping) return;
  jumping = true;
  curtain.classList.add('is-on');
  window.setTimeout(() => {
    lenis.scrollTo(topOf(target), { immediate: true, force: true });
    world?.setProgress(progress());
    world?.snap();
    window.setTimeout(() => { curtain.classList.remove('is-on'); jumping = false; }, 90);
  }, 420);
}

document.addEventListener('click', (event) => {
  const link = (event.target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]');
  if (!link) return;
  const target = document.querySelector<HTMLElement>(link.getAttribute('href')!);
  if (!target) return;
  event.preventDefault();
  if (link.dataset.ask !== undefined) askAbout(captionTitle.textContent || '');
  goTo(target.id === 'top' ? 0 : target);
  if (target.id !== 'top') {
    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  }
});

for (const button of railButtons) {
  button.addEventListener('click', () => {
    const name = button.dataset.stop as keyof typeof STOPS;
    if (name === 'visit') goTo($('#visit'));
    else goTo(name === 'arrival' ? 0 : Math.ceil(toScroll(STOPS[name] + 0.035) * span()));
  });
}

// ------------------------------------------------------------ overlays

const caption = $('#caption');
const captionIndex = $('#caption-index');
const captionTotal = $('#caption-total');
const captionTitle = $('#caption-title');
const captionMeta = $('#caption-meta');
let captionTimer = 0;

function showExhibit(exhibit: Exhibit | null) {
  window.clearTimeout(captionTimer);
  caption.classList.remove('is-on');
  if (!exhibit) return;
  captionTimer = window.setTimeout(() => {
    captionIndex.textContent = String(exhibit.index).padStart(2, '0');
    captionTotal.textContent = String(exhibit.total).padStart(2, '0');
    captionTitle.textContent = exhibit.title;
    captionMeta.textContent = [exhibit.brand, exhibit.meta].filter(Boolean).join(' · ');
    caption.classList.add('is-on');
  }, 260);
}

let shownStop = '';
let hadCard: boolean | null = null;
function updateOverlays(p: number) {
  let anyCard = false;
  for (const card of cards) {
    const on = p >= card.from && p < card.to;
    if (on !== card.element.classList.contains('is-on')) card.element.classList.toggle('is-on', on);
    anyCard ||= on;
  }
  if (anyCard !== hadCard) { hadCard = anyCard; document.body.classList.toggle('has-card', anyCard); }
  let current: string = stops[0].name;
  for (const stop of stops) if (p >= stop.at - 0.01) current = stop.name;
  if (current !== shownStop) {
    shownStop = current;
    for (const button of railButtons) button.classList.toggle('is-active', button.dataset.stop === current);
  }
}

// Sections after the walk fade up as they arrive; figures count up once.
const observer = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const element = entry.target as HTMLElement;
    element.classList.add('is-in');
    observer.unobserve(element);
    const figure = element.querySelector<HTMLElement>('[data-count]');
    if (figure && !reducedMotion) countUp(figure);
  }
}, { rootMargin: '0px 0px -8% 0px' });

document.querySelectorAll<HTMLElement>('.reveal').forEach((element) => {
  const siblings = [...element.parentElement!.children].filter((child) => child.classList.contains('reveal'));
  element.style.transitionDelay = `${Math.min(siblings.indexOf(element), 6) * 70}ms`;
  observer.observe(element);
});

function countUp(element: HTMLElement) {
  const goal = Number(element.dataset.count);
  const started = performance.now();
  const tick = (now: number) => {
    const t = Math.min(1, (now - started) / 1600);
    element.textContent = Math.round(goal * (1 - Math.pow(1 - t, 4))).toLocaleString('en-IN');
    if (t < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

startEnquiry($<HTMLFormElement>('#enquiry-form') as HTMLFormElement);

// --------------------------------------------------------------- world

const loaderPct = $('#loader-pct');
let loaded = 0;
let shown = 0;
const opened = performance.now();

let width = window.innerWidth;
let height = window.innerHeight;

let lastProgress = performance.now();
/** A download that hangs must not keep the site shut: after 20 seconds without progress, go on without the walk. */
function noStall<T>(work: Promise<T>) {
  return new Promise<T>((done, fail) => {
    const watch = window.setInterval(() => { if (performance.now() - lastProgress > 20000) fail(new Error('No progress for 20 seconds')); }, 1000);
    work.then(done, fail).finally(() => window.clearInterval(watch));
  });
}

async function openShowroom() {
  try {
    // The 3D code arrives on its own, so the page itself is readable without waiting for it.
    const { World: Showroom } = await import('./world');
    const made = new Showroom($<HTMLCanvasElement>('#stage') as HTMLCanvasElement, reducedMotion);
    await noStall(made.load((ratio) => { if (ratio > loaded) { loaded = ratio; lastProgress = performance.now(); } }));
    made.onExhibit = showExhibit;
    made.onTone = (light) => { document.body.dataset.tone = light ? 'light' : 'dark'; };
    world = made;
    if (import.meta.env.DEV) Object.assign(window, { __world: made });
    // The window may have been turned or resized while the pictures were on their way.
    if (window.innerWidth !== width || window.innerHeight !== height) made.resize();
    width = window.innerWidth;
    height = window.innerHeight;
    layout();
  } catch (problem) {
    // No WebGL, or the pictures did not arrive: the story still reads as text over the dark page.
    if (import.meta.env.DEV) console.error(problem);
    document.body.classList.add('no-webgl');
    journey.style.height = '';
    layout();
  }
  loaded = 1;
}

/** Where the visitor is: a point of the walk, or a section below it and how far into that section. */
const seen: { section: HTMLElement | null; share: number; rail: number } = { section: null, share: 0, rail: 0 };
const sections = [...document.querySelectorAll<HTMLElement>('#after > *')];
function look(p: number) {
  if (window.scrollY <= span()) { seen.section = null; seen.rail = world?.toRail(p) ?? p; return; }
  const boxes = sections.map((element) => ({ element, box: element.getBoundingClientRect() }));
  const { element, box } = boxes.filter(({ box: { top } }) => top <= 1).pop() ?? boxes[0];
  seen.section = element;
  seen.share = -box.top / box.height;
}

window.addEventListener('resize', () => {
  // A phone's address bar sliding away changes the height a little; that is not a new screen.
  const turned = window.innerWidth !== width || Math.abs(window.innerHeight - height) > height * 0.25;
  if (!world || (!turned && window.matchMedia('(hover: none)').matches)) return;
  width = window.innerWidth;
  height = window.innerHeight;
  // The page has already been laid out anew, so go by where the last frame saw the visitor.
  const { section, share, rail } = seen;
  world.resize();
  layout();
  lenis?.resize();
  const top = section ? topOf(section) + share * section.offsetHeight : world.toScroll(rail) * span();
  if (lenis) lenis.scrollTo(top, { immediate: true, force: true }); else window.scrollTo(0, top);
  world.setProgress(progress());
  world.snap();
});
window.addEventListener('pointermove', (event) => {
  if (event.pointerType !== 'mouse') return;
  world?.setPointer((event.clientX / window.innerWidth) * 2 - 1, -((event.clientY / window.innerHeight) * 2 - 1));
}, { passive: true });

let last = performance.now();
let entered = false;
let wasPast = false;

function frame(now: number) {
  const delta = Math.min(0.1, (now - last) / 1000);
  last = now;
  lenis?.raf(now);

  if (!entered) {
    // The count follows real loading but never outruns the logo drawing itself.
    const ceiling = Math.min(1, (now - opened) / 1900);
    shown += (Math.min(loaded, ceiling) - shown) * 0.12;
    loaderPct.textContent = String(Math.round(shown * 100));
  }

  const p = progress();
  if (entered) updateOverlays(p);
  const past = window.scrollY > span() + window.innerHeight * 0.88;
  look(p);
  if (past !== wasPast) { wasPast = past; document.body.classList.toggle('past-walk', past); }
  // Stop drawing once the closing sections fully cover the stage.
  if (world && window.scrollY < span() + window.innerHeight * 1.1) {
    world.setProgress(p);
    world.render(now / 1000, delta);
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

openShowroom().then(() => {
  const wait = Math.max(0, 2100 - (performance.now() - opened));
  window.setTimeout(() => {
    entered = true;
    loaderPct.textContent = '100';
    document.body.classList.remove('is-loading');
    lenis?.start();
    // A link straight to a section (from another page, say) goes there once the doors are open.
    const target = location.hash.length > 1 ? document.getElementById(location.hash.slice(1)) : null;
    if (target && target.id !== 'top') goTo(target);
  }, reducedMotion ? 0 : wait);
});
