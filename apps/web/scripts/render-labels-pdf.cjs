/* eslint-disable */
/** Exact-size thermal sticker pages. Downloading never confirms a print run. */
const React = require('react');
const { Document, Page, Text, View, Image } = require('@react-pdf/renderer');
const { renderToBuffer } = require('../../../scripts/lib/render-pdf.cjs');
const PDFDocument = require('pdfkit');
const sharp = require('sharp');
const { compactTileSize } = require('@marble-park/pricing-contract/tile-size');

const e = React.createElement;
const mm = (value) => Number(value) * 72 / 25.4;
const clean = (value) => String(value == null ? '' : value).trim();
const blocked = (message) => new Error(`Label PDF blocked: ${message}`);
const fontMetrics = new PDFDocument({ autoFirstPage: false });
fontMetrics.font('Helvetica-Bold');

function assertRunReady(run) {
  if (!run || !run.template) throw blocked('The print template is unavailable. Prepare a new sticker run.');
  const template = run.template;
  if (template.code && template.code !== 'thermal_4x2') throw blocked('Select the current 4 x 2 thermal sticker template.');
  if (Number(template.version) < 4 || !Number.isFinite(Number(template.version))) {
    throw blocked('This run uses an older sticker layout. Return to Labels and prepare a new run with the current 4 x 2 template.');
  }
  const width = Number(template.pageWidthMm || template.widthMm);
  const height = Number(template.pageHeightMm || template.heightMm);
  const close = (a, b) => Math.abs(a - b) < 0.01;
  const fourByTwoLandscape = close(width, 101.6) && close(height, 50.8);
  const fourByTwoPortrait = close(width, 50.8) && close(height, 101.6);
  const compactLandscape = close(width, 60) && close(height, 45);
  const compactPortrait = close(width, 45) && close(height, 60);
  const mediumLandscape = close(width, 75) && close(height, 50);
  const mediumPortrait = close(width, 50) && close(height, 75);
  const landscape = fourByTwoLandscape || mediumLandscape || compactLandscape;
  const size = compactLandscape || compactPortrait ? 'compact' : mediumLandscape || mediumPortrait ? 'medium' : 'standard';
  if (!fourByTwoLandscape && !fourByTwoPortrait && !mediumLandscape && !mediumPortrait && !compactLandscape && !compactPortrait) {
    throw blocked('Select an exact 4 x 2 inch, 2 x 4 inch, 75 x 50 mm, 50 x 75 mm, 60 x 45 mm or 45 x 60 mm single-sticker size.');
  }
  if (Number(template.columns || 1) !== 1 || Number(template.rows || 1) !== 1) {
    throw blocked('The thermal PDF requires one sticker per page. Prepare a new single-sticker run.');
  }
  if (run.status !== 'prepared') throw blocked('This print run is no longer prepared. Prepare a new sticker run so additional prints remain audited.');
  if (!Array.isArray(run.labels) || !run.labels.length) throw blocked('This print run has no printable labels.');
  if (run.labels.length > 1000) throw blocked('A print run cannot exceed 1,000 physical sticker pages.');
  for (const label of run.labels) {
    const payload = label.payload || {};
    if (!clean(label.labelCode)) throw blocked('A sticker is missing its registered label code. Prepare a new sticker run.');
    if (!clean(payload.compactProductValue || payload.productCode || payload.internalCode || payload.sku)) {
      throw blocked(`${label.labelCode} has no product code or tile design name.`);
    }
    if (!Number.isFinite(Number(payload.mrpInclusive)) || Number(payload.mrpInclusive) <= 0 || !clean(payload.priceUom)) {
      throw blocked(`${label.labelCode} needs a verified rate and price unit before printing.`);
    }
    if (!clean(label.qrDataUrl)) throw blocked(`${label.labelCode} has no QR image. Retry this run before printing.`);
  }
  return { width, height, landscape, size };
}

async function qrPng(dataUrl) {
  // Only the API's embedded QR is accepted: never retrieve remote image URLs.
  const match = /^data:image\/(svg\+xml|png);base64,([A-Za-z0-9+/=\s]+)$/.exec(clean(dataUrl));
  if (!match) throw blocked('A sticker QR image is unavailable or uses an unsupported source.');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw blocked('A sticker QR image is empty or too large.');
  if (match[1] === 'svg+xml') {
    const svg = bytes.toString('utf8');
    if (!/<svg\b/i.test(svg) || /<!DOCTYPE|<!ENTITY|<(?:script|image|foreignObject)\b|(?:href|xlink:href)\s*=|url\s*\(/i.test(svg)) {
      throw blocked('A sticker QR image contains unsupported embedded content.');
    }
  }
  try {
    return await sharp(bytes, { density: 400, limitInputPixels: 20_000_000 })
      .resize(900, 900, { fit: 'contain', background: '#ffffff' })
      .flatten({ background: '#ffffff' }).grayscale().png().toBuffer();
  } catch {
    throw blocked('A sticker QR image could not be decoded. Retry before printing.');
  }
}

function productFontSize(value, landscape) {
  const length = clean(value).length;
  if (landscape) return length <= 24 ? 13.5 : length <= 40 ? 12 : length <= 64 ? 10 : length <= 90 ? 9 : 8;
  return length <= 20 ? 13.5 : length <= 36 ? 11.5 : length <= 55 ? 10 : length <= 85 ? 8.5 : 7.5;
}

function rateText(value) {
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(Number(value));
}

function fitText(value, width, height, preferredFont, maxLines = Number.POSITIVE_INFINITY, minimumFont = 7) {
  for (let fontSize = preferredFont; fontSize >= minimumFont; fontSize -= 0.5) {
    fontMetrics.fontSize(fontSize);
    const lines = [];
    let remaining = clean(value);
    while (remaining) {
      let end = 1;
      while (end <= remaining.length && fontMetrics.widthOfString(remaining.slice(0, end)) <= width - 4) end += 1;
      end = Math.max(1, end - 1);
      if (end < remaining.length) {
        const breakAt = Math.max(remaining.lastIndexOf(' ', end), remaining.lastIndexOf('-', end));
        if (breakAt >= end / 3) end = breakAt + 1;
      }
      lines.push(remaining.slice(0, end).trim());
      remaining = remaining.slice(end).trim();
    }
    if (lines.length <= maxLines && lines.length * fontSize * 1.1 <= height) return { text: lines.join('\n'), fontSize };
  }
  throw blocked(maxLines < Number.POSITIVE_INFINITY
    ? 'A product code or design name is too long to fit legibly within two lines on this sticker. Shorten the printable master value before printing.'
    : 'A master code or design name is too long to fit legibly on this sticker. Shorten the printable master value before printing.');
}

function singleLineFont(value, width, preferredFont = 20, minimumFont = 8) {
  for (let fontSize = preferredFont; fontSize >= minimumFont; fontSize -= 0.5) {
    fontMetrics.fontSize(fontSize);
    if (fontMetrics.widthOfString(value) <= width - 4) return fontSize;
  }
  throw blocked('The rate is too long to fit legibly on this sticker. Check the master rate before printing.');
}

/** The shade sits at the right end of the title line: it never moves the QR or any other field. */
function shadeFit(value, width, preferredFont) {
  let text = clean(value) ? `SHADE ${clean(value).toUpperCase()}` : '';
  if (!text) return null;
  for (let fontSize = preferredFont; fontSize >= 4.5; fontSize -= 0.5) {
    fontMetrics.fontSize(fontSize);
    if (fontMetrics.widthOfString(text) <= width - 2) return { text, fontSize };
  }
  while (fontMetrics.widthOfString(text) > width - 2) text = text.slice(0, -1);
  return { text, fontSize: 4.5 };
}

function Field({ caption, value, style, fontSize = 10, compact = false }) {
  return e(View, { style },
    e(Text, { style: { fontSize: compact ? 3.5 : 5.3, letterSpacing: compact ? 0.35 : 0.7, fontFamily: 'Helvetica-Bold', marginBottom: mm(compact ? 0.2 : 0.5) } }, caption),
    e(Text, { style: { fontSize, fontFamily: 'Helvetica-Bold', lineHeight: 1.06 }, hyphenationCallback: (word) => [word] }, value),
  );
}

// Die-cut thermal rolls drift by up to ~1 mm and most heads cannot print the
// outermost edge, so every printed mark stays inside this quiet margin.
const SAFE_MARGIN_MM = { standard: 2.6, medium: 2.3, compact: 1.8 };
const MAX_ALIGNMENT_OFFSET_MM = 6;

function alignmentOffset(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.round(Math.min(MAX_ALIGNMENT_OFFSET_MM, Math.max(-MAX_ALIGNMENT_OFFSET_MM, number)) * 10) / 10;
}

// Row heights (mm) inside the safe area. Each set sums below its body height,
// so a sticker can never overflow onto a second physical label.
const LAYOUT = {
  standardLandscape: { header: 4.2, qrPanel: 37.5, qr: 33.5, brand: 6.8, product: 14.6, productText: 11.8, finish: 6.4, codeFont: 6.2 },
  standardPortrait: { header: 4.2, qrPanel: 43, qr: 39, brand: 7, product: 15.4, productText: 12.4, finish: 6.8, codeFont: 6.2 },
  mediumLandscape: { header: 4, qrPanel: 33, qr: 30, brand: 6, product: 13.8, productText: 11, finish: 5.8, codeFont: 5.3 },
  mediumPortrait: { header: 3.8, qrPanel: 30.8, qr: 27.6, brand: 6.2, product: 11.8, productText: 9, finish: 6.2, codeFont: 5.3 },
  compactLandscape: { header: 3.6, qrPanel: 25, qr: 22.6, brand: 5, product: 12, productText: 9.4, finish: 5, codeFont: 4.2 },
  compactPortrait: { header: 3.4, qrPanel: 24.4, qr: 21.4, brand: 4.8, product: 10, productText: 7.6, finish: 4.8, codeFont: 4.1 },
};

function Sticker({ label, geometry, offset }) {
  const { width, height, landscape, size } = geometry;
  const compact = size === 'compact';
  const pick = (standard, medium, small) => ({ standard, medium, compact: small })[size];
  const layout = LAYOUT[`${size}${landscape ? 'Landscape' : 'Portrait'}`];
  const payload = label.payload;
  const product = clean(payload.compactProductValue || payload.productCode || payload.internalCode || payload.sku).toUpperCase();
  const tileSize = compactTileSize(payload);
  const brand = clean(payload.governedBrandCode || payload.brandCode).toUpperCase() || 'PENDING';
  const finish = clean(payload.finish).toUpperCase() || 'NOT SET';
  const safe = SAFE_MARGIN_MM[size];
  const innerWidth = width - safe * 2;
  const innerHeight = height - safe * 2;
  const title = { text: 'MP  MARBLE PARK', fontSize: pick(6.3, 5.8, 5), letterSpacing: pick(1, 0.8, 0.6) };
  fontMetrics.fontSize(title.fontSize);
  const titleWidth = fontMetrics.widthOfString(title.text) + title.text.length * title.letterSpacing;
  const shade = shadeFit(payload.shade, mm(innerWidth - 1.5) - titleWidth, pick(7, 6.5, 5.5));
  const headerGap = pick(0.7, 0.6, 0.5);
  const bodyHeight = innerHeight - layout.header - headerGap;
  const detailPad = pick(1.8, 1.5, 1);
  const detailWidth = mm(landscape ? innerWidth - layout.qrPanel - detailPad : innerWidth);
  const productFont = productFontSize(product, landscape);
  const productFit = fitText(product, detailWidth, mm(layout.productText), Math.min(productFont, pick(13, 11.5, landscape ? 10 : 9)), 2, pick(7, 6, 5));
  const brandWidth = tileSize ? detailWidth * 0.36 : detailWidth;
  const brandFit = fitText(brand, brandWidth, mm(pick(4.3, 3.9, 3.4)), brand.length > 20 ? pick(9, 8, 7) : pick(11, 9.5, 8), Number.POSITIVE_INFINITY, pick(7, 6, 5));
  const sizeFit = tileSize ? fitText(tileSize, detailWidth * 0.64 - mm(1), mm(pick(5.6, 5, 4.2)), pick(10, 8.5, 7), 1, pick(7, 6, 5)) : null;
  const finishFit = fitText(finish, detailWidth, mm(pick(4, 3.6, 3.2)), finish.length > 35 ? pick(8, 7.5, 7) : pick(9, 8.5, 7.5), Number.POSITIVE_INFINITY, pick(7, 6, 5));
  const price = `Rs. ${rateText(payload.mrpInclusive)}`;
  const rateFont = singleLineFont(price, detailWidth - mm(pick(9, 7.5, 6)), pick(19, 15, 11.5), pick(8, 7, 6));
  const bodyStyle = landscape
    ? { flexDirection: 'row', height: mm(bodyHeight) }
    : { flexDirection: 'column', height: mm(bodyHeight) };
  const detailsStyle = landscape
    ? { width: mm(innerWidth - layout.qrPanel), height: '100%', paddingLeft: mm(detailPad), borderLeftWidth: 0.65, borderColor: '#111111', justifyContent: 'space-between' }
    : { width: '100%', height: mm(bodyHeight - layout.qrPanel), paddingTop: mm(pick(1.1, 0.8, 0.5)), borderTopWidth: 0.65, borderColor: '#111111', justifyContent: 'space-between' };
  return e(Page, {
    key: `${label.id || label.labelCode}:${label.copyIndex || 0}`,
    size: [mm(width), mm(height)], wrap: false,
    style: { width: mm(width), height: mm(height), minHeight: mm(height), maxHeight: mm(height), padding: 0, backgroundColor: '#ffffff', color: '#111111', fontFamily: 'Helvetica' },
  },
  // Absolute placement lets a per-printer alignment offset move the whole
  // design without changing its size or reflowing any field.
  e(View, { wrap: false, style: { position: 'absolute', left: mm(safe + offset.x), top: mm(safe + offset.y), width: mm(innerWidth), height: mm(innerHeight) } },
    e(View, { style: { height: mm(layout.header), borderBottomWidth: 0.65, borderColor: '#111111', marginBottom: mm(headerGap), flexDirection: 'row', alignItems: 'center' } },
      e(Text, { style: { fontSize: title.fontSize, fontFamily: 'Helvetica-Bold', letterSpacing: title.letterSpacing } }, title.text),
      shade ? e(Text, { style: { marginLeft: 'auto', fontSize: shade.fontSize, fontFamily: 'Helvetica-Bold' } }, shade.text) : null,
    ),
    e(View, { style: bodyStyle },
      e(View, { style: { width: landscape ? mm(layout.qrPanel) : '100%', height: landscape ? '100%' : mm(layout.qrPanel), alignItems: 'center', justifyContent: 'center', paddingRight: landscape ? mm(pick(1, 0.8, 0.5)) : 0 } },
        e(Image, { src: { data: label.qrPng, format: 'png' }, style: { width: mm(layout.qr), height: mm(layout.qr) } }),
        e(Text, { style: { fontFamily: 'Helvetica-Bold', fontSize: layout.codeFont, marginTop: mm(pick(0.45, 0.35, 0.25)), textAlign: 'center' } }, clean(label.labelCode)),
      ),
      e(View, { style: detailsStyle },
        e(View, { style: { height: mm(layout.brand), flexDirection: 'row', alignItems: 'center' } },
          e(Field, { caption: 'BRAND', value: brandFit.text, fontSize: brandFit.fontSize, compact, style: { width: brandWidth, height: mm(layout.brand) } }),
          sizeFit ? e(Text, { style: { width: detailWidth * 0.64, paddingLeft: mm(1), fontFamily: 'Helvetica-Bold', fontSize: sizeFit.fontSize, textAlign: 'right', lineHeight: 1.1 } }, sizeFit.text) : null,
        ),
        e(Field, { caption: 'PRODUCT', value: productFit.text, fontSize: productFit.fontSize, compact, style: { height: mm(layout.product) } }),
        e(Field, { caption: 'FINISH', value: finishFit.text, fontSize: finishFit.fontSize, compact, style: { height: mm(layout.finish) } }),
        e(View, { style: { borderTopWidth: 0.8, borderColor: '#111111', paddingTop: mm(pick(0.8, 0.7, 0.5)), flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' } },
          e(Text, { style: { fontSize: pick(5.8, 5, 4.2), fontFamily: 'Helvetica-Bold', letterSpacing: pick(0.7, 0.5, 0.35) } }, 'RATE'),
          e(View, { style: { alignItems: 'flex-end' } },
            e(Text, { style: { fontFamily: 'Helvetica-Bold', fontSize: rateFont, lineHeight: 1 } }, price),
            e(Text, { style: { fontFamily: 'Helvetica-Bold', fontSize: pick(6.8, 5.8, 4.8), marginTop: mm(pick(0.3, 0.2, 0.15)) } }, `/${clean(payload.priceUom).toUpperCase()}`),
          ),
        ),
      ),
    ),
  ));
}

async function renderLabelsPdf(run, options = {}) {
  const geometry = assertRunReady(run);
  const offset = { x: alignmentOffset(options.offsetXMm), y: alignmentOffset(options.offsetYMm) };
  const qrCache = new Map();
  // Copies share one converted image; serial conversion bounds native image memory.
  for (const label of run.labels) {
    if (!qrCache.has(label.qrDataUrl)) qrCache.set(label.qrDataUrl, await qrPng(label.qrDataUrl));
  }
  const labels = run.labels.map((label) => ({ ...label, qrPng: qrCache.get(label.qrDataUrl) }));
  return renderToBuffer(e(Document, { title: `Marble Park stickers ${clean(run.runNumber)}`, author: 'Marble Park', creator: 'Marble Park Retail OS' },
    ...labels.map((label, index) => e(Sticker, { key: `${label.id || label.labelCode}:${index}`, label, geometry, offset })),
  ));
}

async function fetchRun(id, apiUrl) {
  const token = clean(process.env.PDF_SESSION_TOKEN);
  if (!token) throw new Error('Login required');
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: 'query LabelRunForPdf($id: ID!) { internalLabelPrintRun(id: $id) }', variables: { id } }),
    signal: AbortSignal.timeout(25_000),
  });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length || !payload.data?.internalLabelPrintRun) {
    throw new Error(payload.errors?.[0]?.message || 'Label print run not found');
  }
  return payload.data.internalLabelPrintRun;
}

async function main() {
  const [, , id, requestUrl, apiUrl] = process.argv;
  if (!id || !requestUrl || !apiUrl) throw new Error('Usage: render-labels-pdf.cjs <runId> <requestUrl> <apiUrl>');
  // dx/dy are this workstation's printer alignment (mm, right/down positive).
  const params = new URL(requestUrl).searchParams;
  const run = await fetchRun(id, apiUrl);
  const buffer = await renderLabelsPdf(run, { offsetXMm: params.get('dx'), offsetYMm: params.get('dy') });
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(String(run?.runNumber || ''))}\n`); // names the downloaded file
  process.stdout.write(buffer);
}

module.exports = { assertRunReady, renderLabelsPdf, SAFE_MARGIN_MM, MAX_ALIGNMENT_OFFSET_MM };
if (require.main === module) {
  main().catch((error) => {
    console.error(error?.stack || error?.message || error);
    process.exit(1);
  });
}
