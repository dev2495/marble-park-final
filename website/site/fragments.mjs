// Pieces shared by the home page and the category pages.
import { CATEGORIES, SITE } from './content.mjs';

export const plain = (html) => html.replace(/<[^>]+>/g, '');
export const safe = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

export const store = {
  '@type': 'HomeGoodsStore', '@id': `${SITE}/#store`, name: 'Marble Park', url: `${SITE}/`, image: [`${SITE}/og.jpg`, `${SITE}/media/room-stone.webp`], logo: `${SITE}/logo.png`,
  description: 'Tile, bath and kitchen showroom at Char Rasta, Vapi.', telephone: '+91-260-2424498', email: 'sales@marblepark.in',
  address: { '@type': 'PostalAddress', streetAddress: 'Near DCB Bank, Char Rasta', addressLocality: 'Vapi', addressRegion: 'Gujarat', postalCode: '396191', addressCountry: 'IN' },
  hasMap: 'https://www.google.com/maps/search/?api=1&query=Marble+Park+Char+Rasta+Vapi',
  contactPoint: [{ '@type': 'ContactPoint', telephone: '+91-94271-19271', contactType: 'sales', areaServed: 'IN' }],
  hasOfferCatalog: { '@type': 'OfferCatalog', name: 'Showroom range', itemListElement: CATEGORIES.map((c) => ({ '@type': 'OfferCatalog', name: c.short, url: `${SITE}/${c.slug}/` })) },
};
const script = (graph) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph })}</script>`;

export const homeSchema = () => script([store, { '@type': 'WebSite', '@id': `${SITE}/#site`, url: `${SITE}/`, name: 'Marble Park', inLanguage: 'en-IN', publisher: { '@id': `${SITE}/#store` } }]);
export const pageSchema = (c, items) => script([
  store,
  { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Marble Park', item: `${SITE}/` }, { '@type': 'ListItem', position: 2, name: c.short, item: `${SITE}/${c.slug}/` }] },
  { '@type': 'CollectionPage', '@id': `${SITE}/${c.slug}/`, url: `${SITE}/${c.slug}/`, name: plain(c.title), description: c.description, inLanguage: 'en-IN', isPartOf: { '@id': `${SITE}/#site` }, about: { '@id': `${SITE}/#store` }, primaryImageOfPage: `${SITE}/media/${c.image}.webp`,
    ...(items.length ? { mainEntity: { '@type': 'ItemList', itemListElement: items.map((item, i) => ({ '@type': 'ListItem', position: i + 1, name: [item.brand, item.title].filter(Boolean).join(' '), image: `${SITE}${item.file}` })) } } : {}) },
  { '@type': 'FAQPage', mainEntity: c.faqs.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
]);

export const rangeList = (skip = '') => CATEGORIES.filter((c) => c.slug !== skip).map((c) => `<li class="reveal"><a class="range__item" href="/${c.slug}/">
            <img src="/media/${c.image}.webp" alt="${safe(c.alt)}" width="1200" height="800" loading="lazy" decoding="async" />
            <h3>${c.short}</h3>
            <p>${safe(c.teaser)}</p>
          </a></li>`).join('\n          ');

export const footLinks = () => CATEGORIES.map((c) => `<a href="/${c.slug}/">${c.short}</a>`).join('\n        ');

const tick = (name, value, label, type, checked = false) => `<label class="chip"><input type="${type}" name="${name}" value="${safe(value)}"${checked ? ' checked' : ''} /><span>${safe(label)}</span></label>`;

export const enquiry = (chosen = '') => `<section class="block enquiry" id="enquire" aria-labelledby="enquire-title">
        <div class="enquiry__lead">
          <p class="eyebrow reveal">Enquire</p>
          <h2 class="headline reveal" id="enquire-title">Tell us what<br />you <em>need</em>.</h2>
          <p class="lede reveal">Your name and number are enough. Someone from the showroom will contact you.</p>
          <p class="enquiry__or reveal">Rather talk now? <a href="tel:+919427119271">Call 94271 19271</a> or <a href="https://wa.me/919427119271" target="_blank" rel="noopener">WhatsApp us</a>.</p>
        </div>
        <div class="enquiry__card reveal">
          <form id="enquiry-form" action="/api/website/enquiry" method="post" novalidate>
            <p id="enquiry-product" hidden>About <b></b><button type="button" aria-label="Remove this product from the enquiry">Remove</button></p>
            <div class="field">
              <label for="enq-name">Your name</label>
              <input id="enq-name" name="name" autocomplete="name" maxlength="80" required aria-describedby="name-error" />
              <p class="field__error" id="name-error" aria-live="polite"></p>
            </div>
            <div class="field">
              <label for="enq-mobile">Mobile number</label>
              <input id="enq-mobile" name="mobile" type="tel" inputmode="tel" autocomplete="tel" maxlength="20" required aria-describedby="mobile-error" />
              <p class="field__error" id="mobile-error" aria-live="polite"></p>
            </div>
            <fieldset>
              <legend>What are you looking for?</legend>
              <div class="chips">${CATEGORIES.map((c) => tick('needs', c.need, c.need, 'checkbox', c.need === chosen)).join('')}${tick('needs', 'Full home or project', 'Full home or project', 'checkbox')}</div>
            </fieldset>
            <div class="field">
              <label for="enq-note">Anything we should know? <small>Optional</small></label>
              <textarea id="enq-note" name="note" rows="2" maxlength="500" placeholder="Room size, city, when you need it"></textarea>
            </div>
            <fieldset>
              <legend>Reach me by</legend>
              <div class="chips">${tick('prefer', 'call', 'Phone call', 'radio', true)}${tick('prefer', 'whatsapp', 'WhatsApp', 'radio')}</div>
            </fieldset>
            <p class="enquiry__trap" aria-hidden="true"><label>Leave this empty <input name="hp_ref" tabindex="-1" autocomplete="off" /></label></p>
            <p class="enquiry__problem" role="alert" tabindex="-1" hidden><span></span> <a href="https://wa.me/919427119271" target="_blank" rel="noopener">Send it on WhatsApp instead</a></p>
            <button class="pill pill--solid" type="submit">Send to the showroom</button>
            <p class="enquiry__small">We use your number only to answer this enquiry.</p>
          </form>
          <div id="enquiry-done" tabindex="-1" hidden>
            <p class="enquiry__thanks">Thank you, <b></b>.</p>
            <p class="lede">We have it. Someone from the showroom will <span>call you</span>.</p>
            <p class="enquiry__or"><a href="https://www.google.com/maps/search/?api=1&amp;query=Marble+Park+Char+Rasta+Vapi" target="_blank" rel="noopener">Get directions to the showroom</a></p>
          </div>
        </div>
      </section>`;

export const MARK = '<svg class="mark" viewBox="-30 -10 1400 870" aria-hidden="true"><path class="mark__ink" d="M24 830V62l343 450" /><path class="mark__red" d="M210 830 715 180C790 85 890 22 990 22a325 325 0 1 1-72 640" /><path class="mark__ink" d="M818 265v565" /></svg>';
