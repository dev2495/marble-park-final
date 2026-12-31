// Writes the category pages and the sitemap. Runs before dev and build; the
// pages themselves are not kept in git (site/content.mjs holds the words).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CATEGORIES, SITE, UPDATED } from './content.mjs';
import { MARK, enquiry, footLinks, pageSchema, rangeList, safe } from './fragments.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const media = JSON.parse(readFileSync(`${root}src/media.json`, 'utf8'));

for (const c of CATEGORIES) {
  const items = c.show.map((id) => media.find((item) => item.id === id));
  const url = `${SITE}/${c.slug}/`;
  const html = `<!doctype html>
<html lang="en-IN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>${safe(c.title)}</title>
  <meta name="description" content="${safe(c.description)}" />
  <meta name="robots" content="index, follow, max-image-preview:large" />
  <meta name="theme-color" content="#0b0a09" />
  <link rel="canonical" href="${url}" />
  <meta property="og:site_name" content="Marble Park" />
  <meta property="og:locale" content="en_IN" />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="${url}" />
  <meta property="og:title" content="${safe(c.title)}" />
  <meta property="og:description" content="${safe(c.description)}" />
  <meta property="og:image" content="${SITE}/media/${c.image}.jpg" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="800" />
  <meta property="og:image:alt" content="${safe(c.alt)}" />
  <meta name="twitter:card" content="summary_large_image" />
  ${pageSchema(c, items)}
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="preload" as="image" href="/media/${c.image}.webp" fetchpriority="high" />
</head>
<body class="page" data-tone="dark">
  <a class="skip" href="#content">Skip to the page</a>
  <header class="hud">
    <a class="brand" href="/" aria-label="Marble Park home">${MARK}<span class="brand__name">Marble <b>Park</b></span></a>
    <nav class="hud__links" aria-label="Main"><a class="hud__link" href="/">Walk the showroom</a><a class="hud__link" href="/#visit">Visit</a><a class="pill" href="#enquire">Get a call back</a></nav>
  </header>
  <main id="content">
    <section class="cover">
      <img src="/media/${c.image}.webp" alt="${safe(c.alt)}" width="1200" height="800" fetchpriority="high" />
      <div class="cover__text">
        <nav aria-label="Breadcrumb" class="crumbs"><a href="/">Marble Park</a><span aria-hidden="true">/</span><span aria-current="page">${c.short}</span></nav>
        <h1 class="headline">${c.heading.join('<br />')}</h1>
        <p class="lede">${safe(c.teaser)}</p>
      </div>
    </section>
    <section class="block intro">
      <p class="intro__text reveal">${safe(c.intro)}</p>
      <dl class="points">${c.points.map(([name, text]) => `<div class="reveal"><dt>${safe(name)}</dt><dd>${safe(text)}</dd></div>`).join('')}</dl>
    </section>
${items.length ? `    <section class="block shelf" aria-labelledby="shelf-title">
      <h2 class="headline reveal" id="shelf-title">On show <em>now</em>.</h2>
      <ul class="shelf__list${c.slug.startsWith('kitchen') ? ' shelf__list--wide' : ''}">${items.map((item) => `<li class="reveal"><img src="${item.file}" alt="${safe([item.brand, item.title, item.meta].filter(Boolean).join(', '))}" loading="lazy" decoding="async" width="600" height="${Math.round(600 / item.aspect)}" /><b>${safe(item.title)}</b><span>${safe([item.brand, item.meta].filter(Boolean).join(' · '))}</span></li>`).join('')}</ul>
    </section>
` : ''}    <section class="block makers" aria-labelledby="makers-title">
      <div><p class="eyebrow reveal">Makers</p><h2 class="headline reveal" id="makers-title">Names on<br />the <em>floor</em>.</h2></div>
      <ul class="makers__list">${c.brands.map((brand) => `<li class="reveal">${safe(brand)}</li>`).join('')}</ul>
    </section>
    <section class="block faq" aria-labelledby="faq-title">
      <div><h2 class="headline reveal" id="faq-title">Before<br />you <em>come</em>.</h2><p class="lede reveal">${safe(c.bring)}</p></div>
      <div class="faq__list">${c.faqs.map(([q, a]) => `<details class="reveal"><summary>${safe(q)}</summary><p>${safe(a)}</p></details>`).join('')}</div>
    </section>
    ${enquiry(c.need)}
    <section class="block range" aria-labelledby="range-title">
      <h2 class="headline reveal" id="range-title">Other <em>rooms</em>.</h2>
      <ul class="range__list range__list--three">${rangeList(c.slug)}</ul>
    </section>
    <footer class="foot">
      <span>© ${UPDATED.slice(0, 4)} Marble Park, Char Rasta, Vapi 396191</span>
      <nav class="foot__links" aria-label="Range">${footLinks()}</nav>
      <a href="/">Walk the showroom</a>
    </footer>
  </main>
  <script type="module" src="/src/page.ts"></script>
</body>
</html>
`;
  mkdirSync(`${root}${c.slug}`, { recursive: true });
  writeFileSync(`${root}${c.slug}/index.html`, html);
}

const urls = [['/', 'room-stone'], ...CATEGORIES.map((c) => [`/${c.slug}/`, c.image])];
writeFileSync(`${root}public/sitemap.xml`, `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.map(([path, image]) => `  <url><loc>${SITE}${path}</loc><lastmod>${UPDATED}</lastmod><image:image><image:loc>${SITE}/media/${image}.webp</image:loc></image:image></url>`).join('\n')}
</urlset>
`);
