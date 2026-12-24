/* eslint-disable */
/**
 * Quote PDF renderer.
 *
 * Two layout modes, picked from `quote.displayMode` / `quote.quoteMeta`:
 *
 *  1. SELECTION mode (matches the user's sample "Shivdhara" PDF):
 *     - Cover page with hero image + dark ribbon footer carrying client,
 *       mobile, architect, date, sales-manager.
 *     - Subsequent pages: an Area title, then a 4-up grid of cards, each
 *       carrying Utilize / Size / Design Name + product image. NO prices.
 *
 *  2. PRICED mode (default for normal commercial quotes):
 *     - Compact branded header.
 *     - Area-grouped tables with image / description / qty / MRP / final
 *       selling price / total columns and a totals box. Internal price-ladder
 *       stages never appear in the customer document.
 *
 * The renderer is a child process invoked from the Next.js route handler
 * with `node scripts/render-quote-pdf.cjs <quoteId> <requestUrl> <apiUrl>`.
 * It writes the PDF binary to stdout.
 */
const React = require('react');
const { groupQuoteLines, requestedQuantityLabel } = require('@marble-park/pricing-contract/quote-display');
const { Document, Page, Text, View, StyleSheet, Image } = require('@react-pdf/renderer');
const { renderToBuffer } = require('../../../scripts/lib/render-pdf.cjs');
const { PRICING_VERSION, priceQuoteLines } = require('@marble-park/pricing-contract');
const { formatBoxQuantity, isAreaStock, areaText } = require('@marble-park/pricing-contract/box-quantity');
// Tiles, chemicals and stone go together on a tile quote. A stone line carries its own base unit.
const inTileFamily = (line) => isAreaStock(line) || ['tiles', 'chemicals'].includes(String(line.category || '').trim().toLowerCase());
const { documentParty } = require('@marble-park/pricing-contract/document-party');
const { cutLines } = require('@marble-park/pricing-contract/stone-cuts');
const { termsInForce } = require('@marble-park/pricing-contract/quote-terms');

// A tile quote line counts boxes; for a boxed tile (N pieces a box) it reads
// "38 BOX" with "380 pc" beneath. Priced quantity and rate are untouched.
function boxedLineQty(line) {
  if (String(line.category || '').trim().toLowerCase() !== 'tiles') return null;
  const unit = String(line.inventoryUom || line.unit || 'BOX').toUpperCase();
  const perBox = Math.trunc(Number(line.piecesPerPack || line.pcsPerBox || 0));
  if (!['BOX', 'PACK', 'CARTON'].includes(unit) || perBox <= 1) return null;
  const qty = Number(line.qty || line.quantity || 0);
  return formatBoxQuantity(Math.round(qty * perBox), { piecesPerUnit: perBox, orderUnit: unit, unit: 'PC' });
}
function boxedHeadline(boxed) {
  return `${boxed.boxes}${boxed.loosePieces ? ` + ${boxed.loosePieces} pc` : ''} ${boxed.unitLabel}`;
}
const ARCHITECT_BUNDLE = process.env.PDF_ARCHITECT_BUNDLE === '1';

const colors = {
  ink: '#222222',
  paper: '#ffffff',
  cream: '#f6f3f2',
  line: '#ddd6d4',
  tan: '#7f211d',
  gold: '#9d2a24',
  green: '#0d7470',
  muted: '#66615f',
  redAccent: '#9d2a24',
  charcoal: '#171717',
  cardBg: '#ffffff',
};

const styles = StyleSheet.create({
  // Shared
  page: { backgroundColor: colors.paper, paddingTop: 24, paddingLeft: 28, paddingRight: 28, paddingBottom: 34, color: colors.ink, fontFamily: 'Helvetica' },
  pageCompact: { paddingTop: 18, paddingLeft: 22, paddingRight: 22, paddingBottom: 30 },
  pagePadded: { backgroundColor: colors.paper, paddingTop: 28, paddingBottom: 70, paddingLeft: 28, paddingRight: 28, color: colors.ink, fontFamily: 'Helvetica' },
  compactSelectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderBottomWidth: 3, borderBottomColor: colors.redAccent, paddingBottom: 9, marginBottom: 10 },
  compactSelectionTitle: { fontSize: 18, fontWeight: 900, color: colors.ink },
  compactSelectionMeta: { fontSize: 8, color: colors.muted, textAlign: 'right', lineHeight: 1.4 },
  compactSelectionTerms: { marginTop: 5, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 6, fontSize: 7, color: colors.muted, lineHeight: 1.3 },
  // ---- Cover page (selection layout) ----
  coverPage: { padding: 0, backgroundColor: '#ffffff', color: colors.ink, fontFamily: 'Helvetica' },
  coverTagline: { position: 'absolute', top: 24, left: 28, right: 28, fontSize: 11, fontStyle: 'italic', fontWeight: 700, color: colors.ink },
  coverHeroBg: { position: 'absolute', top: 60, left: 0, right: 0, height: 460, backgroundColor: colors.line },
  coverHero: { position: 'absolute', top: 60, left: 0, right: 0, height: 460, objectFit: 'cover' },
  coverBrandWordmark: { position: 'absolute', top: 80, left: 28, right: 28, fontSize: 64, fontWeight: 900, letterSpacing: 4, color: '#ffffff', textAlign: 'center', textShadow: '0 2px 8px rgba(0,0,0,0.45)' },
  coverIdentity: { position: 'absolute', top: 82, left: 28, width: 124, height: 152, backgroundColor: '#ffffff', borderWidth: 1, borderColor: colors.line, padding: 8, alignItems: 'center', justifyContent: 'center' },
  // Showroom photo as the cover: the logo sits up beside the tagline, so the building stays clear.
  coverTaglineBeside: { right: 90, top: 26 },
  coverLogoBeside: { position: 'absolute', top: 8, right: 28, width: 46, height: 46, objectFit: 'contain' },
  coverIdentityLogo: { width: 108, height: 136, objectFit: 'contain' },
  coverQuotationTab: { position: 'absolute', left: '20%', right: '20%', bottom: 195, backgroundColor: colors.charcoal, paddingVertical: 12, paddingHorizontal: 28, borderRadius: 0 },
  coverQuotationText: { fontSize: 26, fontWeight: 900, color: '#ffffff', textAlign: 'center', letterSpacing: 4 },
  coverRibbon: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: colors.charcoal, color: '#ffffff', paddingVertical: 22, paddingHorizontal: 36 },
  coverRibbonGrid: { flexDirection: 'row', justifyContent: 'space-between', gap: 18 },
  // Each column takes half: a long client name wraps instead of running into the date.
  coverRibbonCol: { flexDirection: 'column', gap: 8, flex: 1 },
  coverRibbonLine: { fontSize: 11.5, color: '#ffffff' },
  coverRibbonStrong: { fontWeight: 800 },
  compactBanner: { marginTop: -18, marginLeft: -22, marginRight: -22, marginBottom: 10, height: 205, backgroundColor: colors.line },
  compactBannerImage: { width: '100%', height: 205, objectFit: 'cover', objectPosition: '50% 56%' },
  // ---- Selection cards page ----
  areaPageHeader: { fontSize: 14, fontWeight: 900, color: colors.redAccent, letterSpacing: 1.6, textTransform: 'uppercase', marginBottom: 14 },
  cardGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 18 },
  selectionCard: { width: '47%', marginBottom: 22, padding: 4 },
  selectionCardCompact: { marginBottom: 8, padding: 2 },
  cardLabelRow: { fontSize: 10.5, color: colors.ink, marginBottom: 3 },
  cardLabelKey: { fontWeight: 800, textDecoration: 'underline' },
  cardLabelValue: { color: colors.redAccent, fontWeight: 700 },
  cardLabelValueBlack: { color: colors.ink, fontWeight: 700 },
  cardImageWrap: { marginTop: 10, height: 220, backgroundColor: colors.cream, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  cardImageWrapCompact: { marginTop: 5, height: 138 },
  cardImageWrapTight: { height: 112 }, // 1-4 item page with the photo banner above

  cardImage: { width: '100%', height: '100%', objectFit: 'cover' },
  cardImagePlaceholder: { fontSize: 9.5, color: colors.tan, textAlign: 'center' },
  // ---- Priced quote layout (kept compact) ----
  topRule: { height: 4, backgroundColor: colors.redAccent, marginBottom: 10 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8 },
  logoBox: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.ink, color: colors.paper, alignItems: 'center', justifyContent: 'center' },
  logoText: { fontSize: 15, fontWeight: 800 },
  companyLogoBox: { width: 64, height: 58, backgroundColor: '#ffffff', padding: 1, alignItems: 'center', justifyContent: 'center' },
  companyLogo: { width: 58, height: 56, objectFit: 'contain' },
  brandWrap: { width: '64%', flexDirection: 'row', gap: 10, alignItems: 'center' },
  brand: { fontSize: 23, fontWeight: 900, letterSpacing: 1.6 },
  subBrand: { marginTop: 3, fontSize: 7.5, color: colors.tan, letterSpacing: 2.2, lineHeight: 1.3, textTransform: 'uppercase' },
  companyMeta: { marginTop: 2, maxWidth: 245, fontSize: 6.8, color: colors.muted, lineHeight: 1.3 },
  quoteIdentity: { width: '33%', alignItems: 'flex-end' },
  quoteTitle: { maxWidth: 182, fontSize: 12.5, lineHeight: 1.15, fontWeight: 900, textAlign: 'right', letterSpacing: 0.4 },
  quoteDate: { marginTop: 3, fontSize: 8.5, color: colors.muted, textAlign: 'right' },
  panels: { flexDirection: 'row', gap: 12, marginTop: 7, marginBottom: 8 },
  panelsCompact: { gap: 7, marginTop: 3, marginBottom: 4 },
  panel: { flex: 1, minHeight: 65, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 9 },
  panelCompact: { minHeight: 52, padding: 7 },
  label: { fontSize: 7.2, fontWeight: 900, color: colors.tan, letterSpacing: 1.5, textTransform: 'uppercase' },
  value: { marginTop: 4, fontSize: 12, fontWeight: 900, color: colors.ink },
  text: { marginTop: 3, fontSize: 8.8, lineHeight: 1.35, color: colors.muted },
  badgeRow: { flexDirection: 'row', gap: 6, marginTop: 5, flexWrap: 'wrap' },
  badge: { borderRadius: 999, backgroundColor: colors.cream, borderWidth: 1, borderColor: colors.line, paddingHorizontal: 8, paddingVertical: 4, fontSize: 7.2, fontWeight: 900, color: colors.tan, textTransform: 'uppercase', letterSpacing: 1.1 },
  areaBlock: { marginTop: 10, borderWidth: 1, borderColor: colors.line, borderRadius: 16, backgroundColor: colors.cardBg, overflow: 'hidden' },
  areaBlockCompact: { marginTop: 5 },
  areaHeader: { backgroundColor: colors.ink, color: colors.paper, paddingHorizontal: 12, paddingVertical: 9, flexDirection: 'row', justifyContent: 'space-between' },
  areaTitle: { fontSize: 10, fontWeight: 900, letterSpacing: 1.5, textTransform: 'uppercase' },
  areaCount: { fontSize: 8, color: '#e8c39b' },
  tableHeader: { flexDirection: 'row', backgroundColor: colors.line, paddingVertical: 7, paddingHorizontal: 8 },
  tableRow: { flexDirection: 'row', minHeight: 62, paddingVertical: 6, paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: '#f1e3d2' },
  tableRowCompact: { minHeight: 46, paddingVertical: 4 },
  th: { fontSize: 6.8, fontWeight: 900, color: colors.muted, textTransform: 'uppercase', letterSpacing: 1.05 },
  td: { fontSize: 8.6, color: colors.ink, lineHeight: 1.25 },
  imageCol: { width: '13%' },
  image: { width: 46, height: 46, objectFit: 'contain', borderRadius: 6, backgroundColor: colors.cream },
  imageCompact: { width: 34, height: 34 },
  descCol: { width: '31%', paddingRight: 6 },
  discCol: { width: '8%', textAlign: 'right' },
  qtyCol: { width: '10%', textAlign: 'center' },
  rateCol: { width: '14%', textAlign: 'right' },
  finalRateCol: { width: '13%', textAlign: 'right' },
  amountCol: { width: '11%', textAlign: 'right' },
  tileImageCol: { width: '9%' },
  tileDescCol: { width: '23%', paddingRight: 5 },
  tileFulfilCol: { width: '13%', textAlign: 'center' },
  tileCoverageCol: { width: '11%', textAlign: 'center' },
  tileDiscCol: { width: '8%', textAlign: 'right' },
  tileMrpCol: { width: '12%', textAlign: 'right' },
  tileSellingCol: { width: '13%', textAlign: 'right' },
  tileAmountCol: { width: '11%', textAlign: 'right' },
  meta: { marginTop: 3, fontSize: 7.6, color: colors.muted },
  totalsWrap: { marginTop: 9, flexDirection: 'row', gap: 12, alignItems: 'stretch' },
  totalsWrapCompact: { marginTop: 5, gap: 7 },
  notesBox: { flex: 1, minHeight: 72, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 9 },
  notesBoxCompact: { minHeight: 52, padding: 7 },
  totalsBox: { width: 200, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 9 },
  totalsBoxCompact: { padding: 7 },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  totalLabel: { fontSize: 8.6, color: colors.muted, fontWeight: 700 },
  totalValue: { fontSize: 8.8, color: colors.ink, fontWeight: 900 },
  grand: { borderTopWidth: 2, borderTopColor: colors.ink, paddingTop: 5, marginTop: 1 },
  grandText: { fontSize: 12, fontWeight: 900, color: colors.ink },
  bottomGrid: { marginTop: 9, flexDirection: 'row', gap: 12 },
  bottomGridCompact: { marginTop: 5, gap: 7 },
  halfBox: { flex: 1, backgroundColor: colors.cardBg, borderWidth: 1, borderColor: colors.line, borderRadius: 10, padding: 9, minHeight: 60 },
  halfBoxCompact: { minHeight: 42, padding: 7 },
  brandStrip: { marginTop: 9, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 7 },
  brandStripTitleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 },
  brandStripTitle: { fontSize: 7.2, fontWeight: 900, color: colors.tan, letterSpacing: 1.5, textTransform: 'uppercase' },
  brandStripHint: { fontSize: 6.5, color: colors.muted },
  brandLogoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  brandLogoTile: { width: 60, height: 30, borderWidth: 1, borderColor: colors.line, backgroundColor: '#ffffff', padding: 4, alignItems: 'center', justifyContent: 'center' },
  brandLogo: { width: 52, height: 21, objectFit: 'contain' },
  brandLogoName: { fontSize: 6, fontWeight: 800, color: colors.ink, textAlign: 'center' },
  footerLeft: { maxWidth: '44%', fontWeight: 700 },
  footerRight: { maxWidth: '50%', textAlign: 'right', paddingRight: 22 },
  footer: { position: 'absolute', bottom: 18, left: 28, right: 28, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 7, flexDirection: 'row', justifyContent: 'space-between', color: colors.tan, fontSize: 7.4 },
  pageNumber: { color: colors.tan, fontSize: 7.4 },
  // ---- Closing thank-you page ----
  closingPage: { padding: 0, backgroundColor: colors.charcoal, color: '#ffffff', fontFamily: 'Helvetica' },
  closingInner: { padding: 64, alignItems: 'flex-start', justifyContent: 'center', flex: 1 },
  closingHeading: { fontSize: 36, fontWeight: 900, marginBottom: 22, letterSpacing: 1, lineHeight: 1.05 },
  closingText: { fontSize: 11, lineHeight: 1.55, marginBottom: 18, color: '#dcd0c0' },
  closingTermsTitle: { fontSize: 12, fontWeight: 800, marginTop: 22, marginBottom: 8, color: '#ffffff', letterSpacing: 1.4, textTransform: 'uppercase' },
});

// Saving on MRP for one unit after every discount (line and quote level),
// compared in the same tax terms as the MRP.
function discountPercent(rate) {
  const mrp = Number(rate.mrp || 0);
  if (!(mrp > 0) || !(rate.finalUnitPayable >= 0)) return '';
  const pct = (1 - Number(rate.finalUnitPayable || 0) / mrp) * 100;
  if (!Number.isFinite(pct) || Math.abs(pct) < 0.05) return '0%';
  const rounded = Math.round(pct * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}
const ULID_LIKE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/**
 * The sales person on the quote (its owner) and their mobile from their profile, so the client
 * knows whom to call. Without a mobile on the profile, the company phone from Settings stands in.
 */
function salesContact(quote, settings) {
  const name = String(quote.owner?.name || '').trim() || 'Marble Park Team';
  const phone = String(quote.owner?.phone || '').trim() || String((settings && settings.supportPhone) || '').trim();
  return { name, phone, line: phone ? `${name} · ${phone}` : name };
}

function preparedByName(quote, quoteMeta) {
  const prepared = String(quoteMeta.preparedByName || '').trim() || (ULID_LIKE.test(String(quoteMeta.preparedBy || '')) ? '' : String(quoteMeta.preparedBy || '').trim());
  return prepared || quote.owner?.name || 'Marble Park Team';
}
function confirmedByName(quoteMeta) {
  return String(quoteMeta.confirmedByName || '').trim();
}

function money(value) {
  return `Rs. ${Math.round(Number(value || 0)).toLocaleString('en-IN')}`;
}
function fmtDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}
function safeJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return fallback; }
  }
  return value;
}
function asArray(value) { return Array.isArray(value) ? value : []; }

function buildAbsoluteUrl(raw, requestUrl) {
  if (!raw) return null;
  const str = String(raw);
  if (str.startsWith('http://') || str.startsWith('https://') || str.startsWith('data:')) return str;
  try {
    return new URL(str, requestUrl).href;
  } catch {
    return null;
  }
}

function imageSrc(line, requestUrl) {
  const media = safeJson(line.media, {});
  const firstGallery = Array.isArray(media.gallery) ? media.gallery[0] : null;
  const raw = line._pdfImage
    || line.quoteImage
    || line.customImageUrl
    || media.primaryUrl
    || media.primary
    || media.primaryImage
    || (typeof firstGallery === 'string' ? firstGallery : firstGallery?.url);
  return buildAbsoluteUrl(raw, requestUrl);
}

function imageCandidates(line) {
  const media = safeJson(line.media, {});
  const gallery = Array.isArray(media.gallery) ? media.gallery : Array.isArray(media.images) ? media.images : [];
  const raw = [line.quoteImage, line.customImageUrl, media.primaryUrl, media.primary, media.primaryImage,
    ...gallery.map((item) => (typeof item === 'string' ? item : item?.url)), media.thumbnailUrl];
  return [...new Set(raw.map((value) => String(value || '').trim()).filter(Boolean))];
}

function assetMime(url, contentType) {
  const normalized = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (normalized.startsWith('image/')) return normalized;
  const pathname = (() => { try { return new URL(url).pathname.toLowerCase(); } catch { return String(url).toLowerCase(); } })();
  if (pathname.endsWith('.png')) return 'image/png';
  if (pathname.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function sniffImageMime(content, fallback) {
  if (content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff) return 'image/jpeg';
  if (content.length >= 8 && content.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (content.length >= 12 && content.subarray(0, 4).toString('ascii') === 'RIFF' && content.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return fallback;
}

// react-pdf only draws JPEG and PNG. Uploaded photos are WebP, so convert
// anything else to PNG here; otherwise the picture is silently left out.
async function pdfReadyImage(content, declaredMime) {
  const mime = sniffImageMime(content, declaredMime);
  if (mime === 'image/jpeg' || mime === 'image/png') return { mime, content };
  try {
    const sharp = require('sharp');
    const png = await sharp(content, { density: 200 })
      .resize({ width: 900, height: 900, fit: 'inside', withoutEnlargement: true })
      .png()
      .toBuffer();
    return { mime: 'image/png', content: png };
  } catch (error) {
    console.error(`[quote-pdf] image could not be converted from ${mime}: ${error?.message || error}`);
    return null;
  }
}

const SHOWROOM_PHOTO = '/brand/showroom-front.jpg';

function isSelectionQuote(quote) {
  return quote?.displayMode === 'selection' || safeJson(quote?.quoteMeta, {}).layout === 'selection';
}

// The photo a selection quote opens on: the quote's own cover first (a cover chosen for one
// project wins), then the customer's, then the Settings photo, then the showroom photo.
// `showroom` is true for the last two: the logo then moves so it does not cover the building.
function selectionCover(quote, quoteMeta, settings, requestUrl) {
  const own = buildAbsoluteUrl(quoteMeta.coverImage || quote.coverImage || (quote.customer && quote.customer.coverImage), requestUrl);
  if (own) return { url: own, showroom: false };
  // Not hydrated at all (undefined) falls back to the showroom file; hydrated-but-unreadable (null) shows no photo.
  const fallback = settings && settings.selectionCoverImage !== undefined ? settings.selectionCoverImage : SHOWROOM_PHOTO;
  return { url: buildAbsoluteUrl(fallback, requestUrl), showroom: true };
}

// The name a quote is made out to when it has its own bill-to (a company, not the person).
// null when it has none, so every document then prints exactly what it printed before.
function quoteBillTo(quote) {
  const party = documentParty(quote, quote.customer);
  return party.billTo.source === 'document' ? party : null;
}
function billToAddress(party) {
  return [party.billTo.address, party.billTo.city].filter(Boolean).join(', ');
}

async function hydrateImages(payload, requestUrl, apiUrl) {
  const cache = new Map();
  const toDataUri = async (raw) => {
    const absolute = buildAbsoluteUrl(raw, requestUrl);
    if (!absolute || absolute.startsWith('data:')) return absolute;
    if (cache.has(absolute)) return cache.get(absolute);
    const task = (async () => {
      const candidates = [];
      try {
        const parsed = new URL(absolute);
        if (/^\/catalogue-images\//.test(parsed.pathname)) {
          const apiOrigin = new URL(apiUrl).origin;
          candidates.push(`${apiOrigin}${parsed.pathname}${parsed.search}`);
        } else if (/^\/(?:brand|catalogue-art)\//.test(parsed.pathname)) {
          candidates.push(`http://127.0.0.1:${process.env.PORT || 3000}${parsed.pathname}${parsed.search}`);
        }
      } catch {}
      candidates.push(absolute);
      for (const candidate of candidates) {
        try {
          const response = await fetch(candidate);
          if (!response.ok) continue;
          const content = Buffer.from(await response.arrayBuffer());
          if (!content.length) continue;
          const pdfImage = await pdfReadyImage(content, assetMime(candidate, response.headers.get('content-type')));
          if (!pdfImage) continue;
          return `data:${pdfImage.mime};base64,${pdfImage.content.toString('base64')}`;
        } catch {}
      }
      return null;
    })();
    cache.set(absolute, task);
    return task;
  };

  const settings = { ...(payload.settings || {}) };
  settings.logoUrl = await toDataUri(settings.logoUrl || '/brand/marble-park-logo.png');
  // Selection quotes open on a photo: the Settings one, else the showroom. Read it here so the
  // child process never has to fetch a relative path. null means no photo could be read.
  if (isSelectionQuote(payload.quote)) {
    settings.selectionCoverImage = (await toDataUri(settings.selectionCoverImage || SHOWROOM_PHOTO))
      || (settings.selectionCoverImage ? await toDataUri(SHOWROOM_PHOTO) : null);
  }
  const brands = await Promise.all(asArray(payload.brands).map(async (brand) => ({
    ...brand,
    metadata: { ...safeJson(brand.metadata, {}), logoUrl: await toDataUri(safeJson(brand.metadata, {}).logoUrl) },
  })));
  const quote = { ...payload.quote };
  // Try the quote's saved photo first, then every product photo, so a single
  // missing or unreadable file never leaves the line without a picture.
  const firstWorking = async (sources) => {
    for (const source of sources) {
      const uri = await toDataUri(source);
      if (uri) return uri;
    }
    return null;
  };
  quote.lines = await Promise.all(asArray(quote.lines).map(async (line) => ({ ...line, _pdfImage: await firstWorking(imageCandidates(line)) })));
  const quoteMeta = safeJson(quote.quoteMeta, {});
  if (Array.isArray(quoteMeta.brandSelectionSnapshot)) {
    quoteMeta.brandSelectionSnapshot = await Promise.all(quoteMeta.brandSelectionSnapshot.map(async (brand) => ({
      ...brand,
      logoUrl: await toDataUri(brand?.logoUrl || safeJson(brand?.metadata, {}).logoUrl),
    })));
  }
  if (quoteMeta.coverImage) quoteMeta.coverImage = await toDataUri(quoteMeta.coverImage);
  quote.quoteMeta = quoteMeta;
  if (quote.coverImage) quote.coverImage = await toDataUri(quote.coverImage);
  return { ...payload, quote, settings, brands };
}

function rateFor(line) {
  const qty = Number(line.qty || line.quantity || 0);
  const basis = String(line.priceRateBasis || line.rateBasis || 'BOX').toUpperCase().replace('PACK', 'BOX');
  const isTile = String(line.category || '').toLowerCase() === 'tiles';
  const pricingUom = String(line.pricingUom || (basis === 'PIECE' ? 'PC' : isTile ? 'SQFT' : line.unit || line.uom || 'BOX')).toUpperCase().replace('M2', 'SQM');
  if (isTile && !((basis === 'AREA' && ['SQFT', 'SQM'].includes(pricingUom)) || (basis === 'PIECE' && pricingUom === 'PC'))) {
    throw new Error(`Quote PDF blocked: ${line.sku || line.name || 'tile'} has an invalid tile rate basis and unit. Open the quote and save a governed revision.`);
  }
  const pricingQuantity = Number(line.pricingQuantity || (basis === 'AREA'
    ? qty * Number(line.coveragePerPack || 0) * (isTile && pricingUom === 'SQM' ? 0.09290304 : 1)
    : basis === 'PIECE' ? qty * Number(line.piecesPerPack || line.pcsPerBox || 1) : qty));
  if (String(line.pricingVersion || '') !== PRICING_VERSION) throw new Error(`Quote PDF blocked: ${line.sku || line.name || 'line'} uses unverified legacy pricing. Open the quote and confirm MRP and NRP.`);
  const priced = priceQuoteLines([{ ...line, pricingQuantity, priceRateBasis: basis, lineRateBasis: basis }], {
    mode: line.quoteDiscountMode || 'PERCENT', value: line.quoteDiscountValue || 0,
  }, { requireComplete: true, preserveAllocatedDiscount: true }).lines[0];
  const quoteDiscountAmount = Number(priced.quoteDiscountAllocatedInclusive || 0);
  const taxableValue = Number(priced.taxableValue || 0);
  const taxAmount = Number(priced.taxAmount || 0);
  const amount = Number(priced.grossLineTotal || 0);
  const mrp = Number(priced.mrpInclusive);
  const mrpUom = isTile ? pricingUom : basis === 'AREA' ? pricingUom : basis === 'PIECE' ? 'PC' : String(line.inventoryUom || line.unit || line.uom || 'BOX').toUpperCase();
  const grossMrp = Number(priced.mrpValueInclusive || 0);
  const gstOnTop = String(priced.taxTreatment || '').toUpperCase() === 'EXCLUSIVE';
  const finalUnitPayable = pricingQuantity > 0 ? (gstOnTop ? taxableValue : amount) / pricingQuantity : 0;
  // GST-on-top quotes list pre-GST line values; GST is added once in the totals.
  const displayAmount = gstOnTop ? Number(priced.specialValueInclusive || 0) : amount;
  return { gstOnTop, displayAmount, qty, basis, pricingQuantity, pricingUom, unitRate: priced.specialRateExclusive, lineSubtotal: priced.specialValueInclusive, grossBeforeQuoteDiscount: priced.specialValueInclusive, quoteDiscountAmount, taxableValue, taxAmount, amount, mrp, nrp: priced.nrpInclusive, netSellingPrice: priced.specialRateInclusive, finalUnitPayable, mrpUom, grossMrp };
}

function quoteTypeFor(quote) {
  const quoteMeta = safeJson(quote?.quoteMeta, {});
  const explicit = String(quote?.quoteType || quoteMeta.quoteType || '').trim().toLowerCase();
  if (explicit === 'tile' || explicit === 'cp_sanitary') return explicit;
  return asArray(quote?.lines).some(inTileFamily)
    ? 'tile'
    : 'cp_sanitary';
}

function quoteTypeLabel(quote) {
  return quoteTypeFor(quote) === 'tile' ? 'TILE & CHEMICAL' : 'CP & SANITARY';
}

function assertQuoteTypeEligibility(quote) {
  const quoteType = quoteTypeFor(quote);
  const invalid = asArray(quote.lines).find((line) => {
    const tileFamily = inTileFamily(line);
    return quoteType === 'tile' ? !tileFamily : tileFamily;
  });
  if (invalid) {
    const allowed = quoteType === 'tile' ? 'Tiles, Chemicals and stone' : 'CP and Sanitary products';
    throw new Error(`Quote PDF blocked: ${invalid.sku || invalid.name || 'line'} does not belong in a ${quoteTypeLabel(quote)} quotation. Only ${allowed} are allowed.`);
  }
  return quoteType;
}

function assertQuoteCommercialReady(quote, taxMode) {
  const lines = asArray(quote.lines);
  if (!lines.length) throw new Error('Quote PDF blocked: add at least one priced line.');
  assertQuoteTypeEligibility(quote);
  for (const line of lines) {
    const rate = rateFor(line);
    if (rate.mrp === null || !Number.isFinite(rate.mrp) || rate.mrp <= 0) {
      throw new Error(`Quote PDF blocked: MRP is required for ${line.sku || line.name || 'every line'} per ${rate.mrpUom}`);
    }
  }
  return { legacyPricing: false };
}

function groupByArea(lines) {
  return groupQuoteLines(lines);
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function selectedBrands(payload, quoteMeta) {
  if (quoteMeta.showBrandLogos === false) return [];
  if (Array.isArray(quoteMeta.brandSelectionSnapshot)) {
    return quoteMeta.brandSelectionSnapshot
      .map((brand) => ({
        id: String(brand?.id || ''),
        name: String(brand?.name || ''),
        code: String(brand?.code || ''),
        status: 'active',
        metadata: { logoUrl: String(brand?.logoUrl || safeJson(brand?.metadata, {}).logoUrl || '') },
      }))
      .filter((brand) => brand.id && Boolean(brand.metadata.logoUrl));
  }
  const brands = asArray(payload.brands).filter((brand) => {
    const metadata = safeJson(brand.metadata, {});
    const logoUrl = String(metadata.logoUrl || '').trim();
    // Option B: never render text-only / no-logo junk tiles (e.g. Release Contract).
    return brand.status === 'active' && metadata.quoteEnabled !== false && Boolean(logoUrl);
  });
  if (Array.isArray(quoteMeta.selectedBrandIds)) {
    const ids = new Set(quoteMeta.selectedBrandIds.map(String));
    return brands.filter((brand) => ids.has(String(brand.id)));
  }
  const family = quoteTypeFor(payload.quote);
  const mode = String((family === 'tile'
    ? payload.settings?.tileQuoteBrandSelectionMode
    : payload.settings?.cpSanitaryQuoteBrandSelectionMode) || payload.settings?.quoteBrandSelectionMode || 'all');
  if (mode === 'none') return [];
  if (mode === 'selected') {
    const familyIds = family === 'tile' ? payload.settings?.tileQuoteBrandIds : payload.settings?.cpSanitaryQuoteBrandIds;
    const defaults = new Set(asArray(familyIds === undefined ? payload.settings?.quoteBrandIds : familyIds).map(String));
    return brands.filter((brand) => defaults.has(String(brand.id)));
  }
  return brands;
}

function brandCodeFor(line, brands) {
  if (line.brandCode) return String(line.brandCode).trim();
  const brandName = String(line.brand || '').trim().toLowerCase();
  if (!brandName) return '';
  const master = asArray(brands).find((brand) => String(brand.name || '').trim().toLowerCase() === brandName);
  return String(master?.code || '').trim();
}

function productCodeFor(line) {
  return String(line.internalCode || line.productCode || line.sku || line.tileCode || '').trim();
}

function identityCodesFor(line, brands) {
  return breakable([...new Set([productCodeFor(line), brandCodeFor(line, brands)].filter(Boolean))].join(' · '));
}

// Long codes such as MP-T-0498-1200X600-2PC-2-MARBLE-SURFACE have no spaces, so
// the PDF cannot wrap them and they run into the next column. A hair-space
// break point after each separator (and inside very long runs) lets them wrap.
const CODE_GAP = '\u200A';
function breakable(value) {
  return String(value || '')
    .replace(/([-\/_.,])(?=\S)/g, `$1${CODE_GAP}`)
    .replace(/([^\s\u200A]{10})(?=[^\s\u200A])/g, `$1${CODE_GAP}`);
}
// Pass as hyphenationCallback: the hair spaces become plain break points, so a
// code wraps without the extra hyphen the PDF would otherwise add.
function codeBreaks(word) {
  return word.split(/(\u200A)/).filter(Boolean);
}

// The finish (Chrome, Graphite Grey, Matt…) when the product has one and its
// name does not already say it.
function finishFor(line) {
  const finish = String(line.finish || '').trim();
  if (!finish || /^(na|n\/a|none|-|—)$/i.test(finish)) return '';
  return String(line.name || '').toLowerCase().includes(finish.toLowerCase()) ? '' : finish;
}

function BrandStrip({ payload, quoteMeta, requestUrl, dark = false, small = false }) {
  const e = React.createElement;
  const brands = selectedBrands(payload, quoteMeta);
  if (!brands.length) return null;
  // On the dark closing page the heading is light so it can be read.
  // Small: one-page selection quotes, where full-size tiles would push the logos onto a page of their own.
  return e(View, { style: [styles.brandStrip, dark ? { borderTopColor: '#5a5a5a' } : null, small ? { marginTop: 5, paddingTop: 5 } : null], wrap: false },
    e(View, { style: styles.brandStripTitleRow },
      e(Text, { style: [styles.brandStripTitle, dark ? { color: '#f1dfd6' } : null] }, 'Brands we serve'),
      e(Text, { style: [styles.brandStripHint, dark ? { color: '#bdbdbd' } : null] }, `${brands.length} brand${brands.length === 1 ? '' : 's'}`),
    ),
    e(View, { style: [styles.brandLogoGrid, small ? { gap: 4 } : null] },
      ...brands.map((brand) => {
        const src = buildAbsoluteUrl(safeJson(brand.metadata, {}).logoUrl, requestUrl);
        if (!src) return null;
        return e(View, { key: String(brand.id), style: [styles.brandLogoTile, small ? { width: 42, height: 22, padding: 2 } : null] },
          e(Image, { src, style: [styles.brandLogo, small ? { width: 38, height: 16 } : null] }),
        );
      }),
    ),
  );
}

async function fetchQuote(id, apiUrl) {
  const publicToken = String(process.env.PDF_PUBLIC_SHARE_TOKEN || '').trim();
  if (publicToken) {
    const query = `query SharedQuoteForPdf($token: String!) { publicQuoteShareDocument(token: $token) }`;
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables: { token: publicToken } }),
    });
    const payload = await response.json();
    const shared = payload.data?.publicQuoteShareDocument;
    if (!response.ok || payload.errors?.length || !shared?.quote) throw new Error(payload.errors?.[0]?.message || 'Quote share link not found');
    const result = { quote: shared.quote, settings: shared.settings || {}, brands: shared.brands || [] };
    assertQuoteCommercialReady(result.quote, safeJson(result.quote.quoteMeta, {}).taxMode === 'non_gst' ? 'non_gst' : 'gst');
    return result;
  }
  const query = `query QuoteForPdf($id: ID!) {
    quote(id: $id) {
      id quoteNumber quoteType title projectName validUntil createdAt versionNumber
      lines quoteMeta displayMode discountPercent notes billTo charges
      architectId architectName architect
      customer owner lead approval
    }
    documentSettings { data }
    masterProductBrands(status: "active")
  }`;
  const token = requiredSessionToken();
  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables: { id } }),
  });
  const payload = await response.json();
  if (!response.ok || payload.errors?.length || !payload.data?.quote) {
    throw new Error(payload.errors?.[0]?.message || 'Quote not found');
  }
  const result = {
    quote: payload.data.quote,
    settings: payload.data.documentSettings?.data || null,
    brands: payload.data.masterProductBrands || [],
  };
  // The architect bundle shows pictures only, so it needs no commercial checks.
  if (!ARCHITECT_BUNDLE) assertQuoteCommercialReady(result.quote, safeJson(result.quote.quoteMeta, {}).taxMode === 'non_gst' ? 'non_gst' : 'gst');
  return result;
}

function requiredSessionToken() {
  const token = String(process.env.PDF_SESSION_TOKEN || '').trim();
  if (!token) throw new Error('Login required');
  return token;
}

// Text the system used to write into every saved quote. It is not something a
// person typed, so the current Settings text is used in its place.
const LEGACY_QUOTE_TEXT = new Set([
  'Prices are valid until the quote validity date. Installation, civil work and unloading are excluded unless mentioned.',
  'Prices are valid until the quote validity date. Delivery depends on stock availability. Installation, civil work and unloading are excluded unless mentioned.',
  'Bank details will be shared by Marble Park accounts team at order confirmation.',
]);
function quoteOwnText(value) {
  const text = String(value || '').trim();
  return text && !LEGACY_QUOTE_TEXT.has(text) ? text : '';
}
// Terms and bank details: what was typed on this quote, else Settings, else a plain fallback.
function quoteTerms(quoteMeta, settings, fallback) {
  return termsInForce(quoteOwnText(quoteMeta.terms), quoteMeta.confirmedTerms, settings?.defaultTerms) || fallback;
}
function quoteBank(quoteMeta, settings) {
  return quoteOwnText(quoteMeta.bankDetails) || String(settings?.bankDetails || '').trim() || 'Bank details will be shared by our accounts team at order confirmation.';
}
function documentTitle(settings) {
  return String(settings?.quotationTitle || '').trim().toUpperCase() || 'QUOTATION';
}

// ============= Selection layout =============

function CoverPage({ quote, settings, requestUrl, quoteMeta }) {
  const e = React.createElement;
  const cover = selectionCover(quote, quoteMeta, settings, requestUrl);
  const heroUrl = cover.url;
  const party = quoteBillTo(quote);
  const company = (settings && settings.companyName) || quoteMeta.companyName || 'MARBLE PARK';
  const companyLogo = buildAbsoluteUrl((settings && settings.logoUrl) || '/brand/marble-park-logo.png', requestUrl);
  const customerName = party ? party.billTo.name : (quote.customer?.name || 'Premium Client');
  const customerMobile = quote.customer?.mobile || quote.customer?.phone || '';
  const architect = quote.architectName || quote.architect?.name || quoteMeta.architectName || quote.customer?.architectName || '';
  const contact = salesContact(quote, settings);
  const sales = contact.name;
  const salesPhone = contact.phone;
  const date = fmtDate(quote.createdAt) || fmtDate(new Date());
  const tagline = quoteMeta.tagline || (settings && settings.documentTagline) || 'Premium bath, tile and surface selections for considered spaces.';

  return e(Page, { size: 'A4', style: styles.coverPage },
    // Tagline
    e(Text, { style: [styles.coverTagline, cover.showroom && companyLogo ? styles.coverTaglineBeside : null] }, tagline),
    // Hero block: image fills band, OR a tinted placeholder
    heroUrl
      ? e(Image, { src: heroUrl, style: styles.coverHero })
      : e(View, { style: styles.coverHeroBg }),
    companyLogo
      ? (cover.showroom
        ? e(Image, { src: companyLogo, style: styles.coverLogoBeside })
        : e(View, { style: styles.coverIdentity }, e(Image, { src: companyLogo, style: styles.coverIdentityLogo })))
      : e(Text, { style: styles.coverBrandWordmark }, String(company).toUpperCase()),
    // Quotation-family pill
    e(View, { style: styles.coverQuotationTab },
      e(Text, { style: [styles.coverQuotationText, documentTitle(settings).length > 12 ? { fontSize: 17, letterSpacing: 2, lineHeight: 1.4 } : null] }, documentTitle(settings).length > 12 ? `${quoteTypeLabel(quote)}\n${documentTitle(settings)}` : `${quoteTypeLabel(quote)} ${documentTitle(settings)}`),
    ),
    // Client / project ribbon at bottom
    e(View, { style: styles.coverRibbon },
      e(View, { style: styles.coverRibbonGrid },
        e(View, { style: styles.coverRibbonCol },
          e(Text, { style: styles.coverRibbonLine },
            e(Text, { style: styles.coverRibbonStrong }, 'CLIENT NAME :- '),
            customerName,
          ),
          party && party.isOtherName && party.billTo.gstin
            ? e(Text, { style: styles.coverRibbonLine },
                e(Text, { style: styles.coverRibbonStrong }, 'GSTIN :- '),
                party.billTo.gstin,
              )
            : null,
          party && party.isOtherName
            ? e(Text, { style: styles.coverRibbonLine },
                e(Text, { style: styles.coverRibbonStrong }, 'KIND ATTN :- '),
                party.contact.name,
              )
            : null,
          customerMobile
            ? e(Text, { style: styles.coverRibbonLine },
                e(Text, { style: styles.coverRibbonStrong }, 'MOBILE NO :- '),
                customerMobile,
              )
            : null,
          architect
            ? e(Text, { style: styles.coverRibbonLine },
                e(Text, { style: styles.coverRibbonStrong }, 'ARCHITECT NAME :- '),
                architect,
              )
            : null,
        ),
        e(View, { style: styles.coverRibbonCol },
          e(Text, { style: styles.coverRibbonLine },
            e(Text, { style: styles.coverRibbonStrong }, 'Date :- '),
            date,
          ),
          sales
            ? e(Text, { style: styles.coverRibbonLine },
                e(Text, { style: styles.coverRibbonStrong }, 'SALES PERSON :- '),
                `${sales}${salesPhone ? ` · PH ${salesPhone}` : ''}`,
              )
            : null,
          quote.quoteNumber
            ? e(Text, { style: styles.coverRibbonLine },
                e(Text, { style: styles.coverRibbonStrong }, 'Quote No :- '),
                quote.quoteNumber,
              )
            : null,
        ),
      ),
    ),
  );
}

/**
 * Selection card matching the "Utilize / Size / Design Name + image" pattern
 * from the user's sample. Kept on a 2-column grid so 4 cards fit per page on
 * portrait A4 (with the area title above).
 */
function SelectionCard({ row, requestUrl, brands, compact = false, tight = false }) {
  const e = React.createElement;
  const utilize = row.area || row.room || 'General Selection';
  const size = row.tileSize || row.size || row.dimensions || (row.unit && row.qty ? `${row.qty} ${row.unit}` : '—');
  const designName = row.tileCode || row.sku || row.name || row.designName || '—';
  const identityCodes = identityCodesFor(row, brands);
  const src = imageSrc(row, requestUrl);
  return e(View, { style: [styles.selectionCard, compact ? styles.selectionCardCompact : null], wrap: false },
    e(Text, { style: styles.cardLabelRow },
      e(Text, { style: styles.cardLabelKey }, 'Utilize '), ':- ',
      e(Text, { style: styles.cardLabelValue }, utilize),
    ),
    e(Text, { style: styles.cardLabelRow },
      e(Text, { style: styles.cardLabelKey }, 'Size '), ':- ',
      e(Text, { style: styles.cardLabelValueBlack }, size),
    ),
    e(Text, { style: styles.cardLabelRow, hyphenationCallback: codeBreaks },
      e(Text, { style: styles.cardLabelKey }, 'Design Name '), ':- ',
      e(Text, { style: styles.cardLabelValueBlack, hyphenationCallback: codeBreaks }, breakable(designName)),
    ),
    ...cutLines(row.cuts).map((text) => e(Text, { key: text, style: styles.cardLabelRow }, text)),
    finishFor(row) ? e(Text, { style: styles.cardLabelRow },
      e(Text, { style: styles.cardLabelKey }, 'Finish '), ':- ',
      e(Text, { style: styles.cardLabelValueBlack }, finishFor(row)),
    ) : null,
    identityCodes ? e(Text, { style: styles.meta, hyphenationCallback: codeBreaks }, identityCodes) : null,
    e(View, { style: [styles.cardImageWrap, compact ? styles.cardImageWrapCompact : null, tight ? styles.cardImageWrapTight : null] },
      src
        ? e(Image, { src, style: styles.cardImage })
        : e(Text, { style: styles.cardImagePlaceholder }, 'Image not available'),
    ),
  );
}

function CompactSelectionDocument({ payload, requestUrl }) {
  const e = React.createElement;
  const quote = payload.quote;
  const settings = payload.settings || {};
  const quoteMeta = safeJson(quote.quoteMeta, {});
  const rows = asArray(quote.lines);
  const companyLogo = buildAbsoluteUrl(settings.logoUrl || '/brand/marble-park-logo.png', requestUrl);
  const terms = quoteTerms(quoteMeta, settings, 'Selections remain subject to final stock, commercial terms and lot verification.');
  const party = quoteBillTo(quote);
  const banner = selectionCover(quote, quoteMeta, settings, requestUrl).url;
  return e(Page, { size: 'A4', style: [styles.pagePadded, styles.pageCompact] },
    // Photo across the top of page 1. The cards below shrink to fit, never this.
    banner ? e(View, { style: styles.compactBanner }, e(Image, { src: banner, style: styles.compactBannerImage })) : null,
    e(View, { style: styles.compactSelectionHeader },
      e(View, { style: { flexDirection: 'row', alignItems: 'center', gap: 9 } },
        companyLogo ? e(Image, { src: companyLogo, style: { width: 44, height: 44, objectFit: 'contain' } }) : null,
        e(View, null,
          e(Text, { style: styles.compactSelectionTitle }, `${quoteTypeLabel(quote)} SELECTION`),
          e(Text, { style: { marginTop: 2, fontSize: 8, color: colors.redAccent, fontWeight: 900 } }, quote.quoteNumber || 'QT/PENDING'),
        ),
      ),
      e(Text, { style: styles.compactSelectionMeta }, [
        ...(party
          ? [
              party.billTo.name,
              party.billTo.gstin ? `GSTIN ${party.billTo.gstin}` : '',
              billToAddress(party),
              party.isOtherName ? `Kind attn: ${[party.contact.name, party.contact.mobile].filter(Boolean).join(' · ')}` : '',
            ]
          : [quote.customer?.name || 'Premium Client']),
        quote.projectName || quote.title || '',
        fmtDate(quote.createdAt),
        `Sales person: ${salesContact(quote, settings).line}`,
        `Prepared by ${preparedByName(quote, quoteMeta)}`,
      ].filter(Boolean).join('\n')),
    ),
    e(View, { style: styles.cardGrid },
      ...rows.map((row, index) => e(SelectionCard, { key: row.sku || row.tileCode || index, row, requestUrl, brands: payload.brands, compact: true, tight: Boolean(banner) })),
    ),
    e(Text, { style: styles.compactSelectionTerms }, terms),
    e(BrandStrip, { payload, quoteMeta, requestUrl, small: true }),
    e(View, { style: styles.footer },
      e(Text, null, `${settings.companyName || 'Marble Park'} · ${quoteTypeLabel(quote)} quotation`),
      e(Text, { render: ({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}`, style: styles.pageNumber }),
    ),
  );
}

function SelectionAreaPage({ group, requestUrl, brands, settings }) {
  const e = React.createElement;
  // 2 cards per row; up to 4 cards per page so the layout breathes.
  const pageChunks = chunk(group.rows, 4);
  return pageChunks.map((rowsForPage, pageIdx) =>
    e(Page, { key: `${group.area}-${pageIdx}`, size: 'A4', style: styles.pagePadded },
      e(Text, { style: styles.areaPageHeader }, `${group.area}${pageChunks.length > 1 ? ` (${pageIdx + 1}/${pageChunks.length})` : ''}`),
      e(View, { style: styles.cardGrid },
        ...rowsForPage.map((row, idx) => e(SelectionCard, { key: `${row.sku || row.tileCode || idx}`, row, requestUrl, brands })),
      ),
      e(View, { style: styles.footer },
        e(Text, null, [settings?.companyName || 'Marble Park', settings?.documentTagline].filter(Boolean).join(' · ')),
        e(Text, { render: ({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}`, style: styles.pageNumber }),
      ),
    ),
  );
}

function ClosingPage({ payload, settings, terms, bank, quoteMeta, requestUrl }) {
  const e = React.createElement;
  return e(Page, { size: 'A4', style: styles.closingPage },
    e(View, { style: styles.closingInner },
      e(Text, { style: styles.closingHeading }, 'Thank You.'),
      e(Text, { style: styles.closingText }, 'We appreciate the opportunity to be part of your project. Selections above can be revised area-wise before final order confirmation.'),
      e(Text, { style: styles.closingTermsTitle }, 'Terms & Conditions'),
      e(Text, { style: styles.closingText }, terms),
      e(Text, { style: styles.closingTermsTitle }, 'Bank Details'),
      e(Text, { style: styles.closingText }, bank),
      e(Text, { style: styles.closingTermsTitle }, 'Your Sales Person'),
      e(Text, { style: styles.closingText }, salesContact(payload.quote, settings).line),
      settings?.supportEmail ? e(Text, { style: styles.closingText }, `For any questions: ${settings.supportEmail}${settings.supportPhone ? ` · ${settings.supportPhone}` : ''}`) : null,
      e(BrandStrip, { payload, quoteMeta, requestUrl, dark: true }),
    ),
  );
}

// ============= Priced layout (inherited compact style) =============

function PricedAreaTable({ group, showPrices, requestUrl, taxMode, brands, compact = false }) {
  const e = React.createElement;
  return e(View, { style: [styles.areaBlock, compact ? styles.areaBlockCompact : null], wrap: true },
    e(View, { style: styles.areaHeader },
      e(Text, { style: styles.areaTitle }, group.area),
      e(Text, { style: styles.areaCount }, `${group.rows.length} item(s)`),
    ),
    e(View, { style: styles.tableHeader },
      e(Text, { style: [styles.th, styles.imageCol] }, 'Image'),
      e(Text, { style: [styles.th, styles.descCol] }, 'Description'),
      e(Text, { style: [styles.th, styles.qtyCol] }, 'Qty'),
      showPrices ? e(Text, { style: [styles.th, styles.rateCol] }, 'MRP\nrate') : null,
      showPrices ? e(Text, { style: [styles.th, styles.discCol] }, 'Disc.\non MRP') : null,
      showPrices ? e(Text, { style: [styles.th, styles.finalRateCol] }, 'Selling\nprice') : null,
      showPrices ? e(Text, { style: [styles.th, styles.amountCol] }, 'Total') : null,
    ),
    ...group.rows.map((line, index) => {
      const rate = rateFor(line);
      const src = imageSrc(line, requestUrl);
      const identityCodes = identityCodesFor(line, brands);
      return e(View, { key: `${line.sku || line.tileCode || index}`, style: [styles.tableRow, compact ? styles.tableRowCompact : null], wrap: false },
        e(View, { style: styles.imageCol },
          src ? e(Image, { src, style: [styles.image, compact ? styles.imageCompact : null] }) : e(View, { style: [styles.image, compact ? styles.imageCompact : null] }, e(Text, { style: { fontSize: 7, color: colors.tan, textAlign: 'center', marginTop: compact ? 12 : 18 } }, 'No image')),
        ),
        e(View, { style: styles.descCol },
          e(Text, { style: styles.td }, line.name || line.description || line.sku || line.tileCode || 'Selection item'),
          finishFor(line) ? e(Text, { style: styles.meta }, `Finish: ${finishFor(line)}`) : null,
          ...cutLines(line.cuts).map((text) => e(Text, { key: text, style: styles.meta }, text)),
          identityCodes ? e(Text, { style: styles.meta, hyphenationCallback: codeBreaks }, identityCodes) : null,
        ),
        e(Text, { style: [styles.td, styles.qtyCol] }, boxedLineQty(line)
          ? `${boxedHeadline(boxedLineQty(line))}\n${rate.pricingQuantity} ${rate.pricingUom}`
          : isAreaStock(line) ? `${areaText(rate.pricingQuantity)} sq ft` : `${rate.pricingQuantity} ${rate.pricingUom}`),
        showPrices ? e(Text, { style: [styles.td, styles.rateCol] }, `${money(rate.mrp)}\nper ${rate.mrpUom}`) : null,
        showPrices ? e(Text, { style: [styles.td, styles.discCol] }, discountPercent(rate)) : null,
        showPrices ? e(Text, { style: [styles.td, styles.finalRateCol] }, `${money(rate.finalUnitPayable)}\nper ${rate.pricingUom}`) : null,
        showPrices ? e(Text, { style: [styles.td, styles.amountCol] }, money(rate.displayAmount)) : null,
      );
    }),
  );
}

function TileAreaTable({ group, requestUrl, brands, compact = false }) {
  const e = React.createElement;
  const stone = group.rows.some((line) => isAreaStock(line));
  return e(View, { style: [styles.areaBlock, compact ? styles.areaBlockCompact : null], wrap: true },
    e(View, { style: styles.areaHeader },
      e(Text, { style: styles.areaTitle }, group.area),
      e(Text, { style: styles.areaCount }, `${group.rows.length} ${stone ? '' : 'tile / chemical '}item(s)`),
    ),
    e(View, { style: styles.tableHeader },
      e(Text, { style: [styles.th, styles.tileImageCol] }, 'Image'),
      e(Text, { style: [styles.th, styles.tileDescCol] }, stone ? 'Item' : 'Tile / Chemical'),
      e(Text, { style: [styles.th, styles.tileFulfilCol] }, stone ? 'Quantity' : 'Box / Pc / Kg'),
      e(Text, { style: [styles.th, styles.tileCoverageCol] }, 'Tile area'),
      e(Text, { style: [styles.th, styles.tileMrpCol] }, 'MRP RATE\nPER UNIT'),
      e(Text, { style: [styles.th, styles.tileDiscCol] }, 'DISC.\nON MRP'),
      e(Text, { style: [styles.th, styles.tileSellingCol] }, 'SELLING RATE\nPER UNIT'),
      e(Text, { style: [styles.th, styles.tileAmountCol] }, 'Amount'),
    ),
    ...group.rows.map((line, index) => {
      const rate = rateFor(line);
      const src = imageSrc(line, requestUrl);
      const identityCodes = identityCodesFor(line, brands);
      const isTile = String(line.category || '').trim().toLowerCase() === 'tiles';
      const piecesPerPack = Number(line.piecesPerPack || line.pcsPerBox || 0);
      const inventoryUom = String(line.inventoryUom || line.unit || line.uom || (isTile ? 'BOX' : 'KG')).toUpperCase();
      const boxed = boxedLineQty(line);
      const fulfilment = boxed
        ? `${boxedHeadline(boxed)}\n${boxed.piecesLabel}`
        : isAreaStock(line)
        ? `${areaText(rate.qty)}\nsq ft`
        : isTile
        ? `${rate.qty} ${inventoryUom}${inventoryUom !== 'PC' && piecesPerPack > 0 ? `\n${rate.qty * piecesPerPack} PC` : ''}`
        : `${rate.qty} KG`;
      const size = String(line.tileSize || line.size || line.dimensions || '').trim();
      return e(View, { key: `${line.sku || line.tileCode || index}`, style: [styles.tableRow, compact ? styles.tableRowCompact : null], wrap: false },
        e(View, { style: styles.tileImageCol },
          src ? e(Image, { src, style: [styles.image, compact ? styles.imageCompact : null] }) : e(View, { style: [styles.image, compact ? styles.imageCompact : null] }, e(Text, { style: { fontSize: 7, color: colors.tan, textAlign: 'center', marginTop: compact ? 12 : 18 } }, 'No image')),
        ),
        e(View, { style: styles.tileDescCol },
          e(Text, { style: styles.td }, line.name || line.description || line.sku || line.tileCode || 'Selection item'),
          size && !String(line.name || '').includes(size) ? e(Text, { style: styles.meta }, size) : null,
          finishFor(line) ? e(Text, { style: styles.meta }, `Finish: ${finishFor(line)}`) : null,
          ...cutLines(line.cuts).map((text) => e(Text, { key: text, style: styles.meta }, text)),
          requestedQuantityLabel(line) ? e(Text, { style: styles.meta }, requestedQuantityLabel(line)) : null,
          identityCodes ? e(Text, { style: styles.meta, hyphenationCallback: codeBreaks }, identityCodes) : null,
        ),
        e(Text, { style: [styles.td, styles.tileFulfilCol] }, fulfilment),
        e(Text, { style: [styles.td, styles.tileCoverageCol] }, isTile
          ? rate.basis === 'AREA'
            ? `${rate.pricingQuantity.toFixed(6).replace(/\.?0+$/, '')}\n${rate.pricingUom}`
            : Number(line.coveragePerPack || 0) > 0
              ? `${(rate.qty * Number(line.coveragePerPack)).toFixed(2)}\nSQFT`
              : '—'
          : '—'),
        e(Text, { style: [styles.td, styles.tileMrpCol] }, `${money(rate.mrp)}\nper ${rate.mrpUom}`),
        e(Text, { style: [styles.td, styles.tileDiscCol] }, discountPercent(rate)),
        e(Text, { style: [styles.td, styles.tileSellingCol] }, `${money(rate.finalUnitPayable)}\nper ${rate.pricingUom}`),
        e(Text, { style: [styles.td, styles.tileAmountCol] }, money(rate.displayAmount)),
      );
    }),
  );
}

// One row per room: what that room comes to. The rows add up to the quote total.
function areaSummary(lines) {
  const rows = [];
  for (const group of groupByArea(lines)) {
    const rates = group.rows.map((line) => rateFor(line));
    rows.push({
      area: group.area,
      items: group.rows.length,
      taxable: rates.reduce((sum, rate) => sum + rate.taxableValue, 0),
      tax: rates.reduce((sum, rate) => sum + rate.taxAmount, 0),
      total: rates.reduce((sum, rate) => sum + rate.amount, 0),
    });
  }
  return rows;
}

function AreaSummaryBox({ lines, taxMode, discounted, compact }) {
  const e = React.createElement;
  const rows = areaSummary(lines);
  if (rows.length < 2) return null;
  const gst = taxMode === 'gst';
  const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
  const cols = gst ? { area: '44%', items: '10%', taxable: '17%', tax: '13%', total: '16%' } : { area: '64%', items: '12%', total: '24%' };
  const right = { textAlign: 'right' };
  const cells = (row, bold) => [
    e(Text, { key: 'a', style: [styles.td, { width: cols.area, paddingRight: 6 }, bold ? { fontWeight: 900 } : null] }, row.area),
    e(Text, { key: 'i', style: [styles.td, { width: cols.items }, right] }, String(row.items)),
    gst ? e(Text, { key: 't', style: [styles.td, { width: cols.taxable }, right] }, money(row.taxable)) : null,
    gst ? e(Text, { key: 'g', style: [styles.td, { width: cols.tax }, right] }, money(row.tax)) : null,
    e(Text, { key: 'v', style: [styles.td, { width: cols.total, fontWeight: 900 }, right] }, money(row.total)),
  ];
  return e(View, { style: [styles.areaBlock, compact ? styles.areaBlockCompact : null], wrap: false },
    e(View, { style: styles.areaHeader },
      e(Text, { style: styles.areaTitle }, 'Summary by area'),
      e(Text, { style: styles.areaCount }, `${rows.length} areas${discounted ? ' · after quote discount' : ''}`),
    ),
    e(View, { style: styles.tableHeader },
      e(Text, { style: [styles.th, { width: cols.area }] }, 'Area'),
      e(Text, { style: [styles.th, { width: cols.items }, right] }, 'Items'),
      gst ? e(Text, { style: [styles.th, { width: cols.taxable }, right] }, 'Taxable') : null,
      gst ? e(Text, { style: [styles.th, { width: cols.tax }, right] }, 'GST') : null,
      e(Text, { style: [styles.th, { width: cols.total }, right] }, 'Area total'),
    ),
    ...rows.map((row, index) => e(View, { key: `${row.area}-${index}`, style: [styles.tableRow, { minHeight: 0 }] }, ...cells(row, false))),
    e(View, { style: [styles.tableRow, { minHeight: 0, backgroundColor: '#faf4ec', borderBottomWidth: 0 }] },
      ...cells({ area: 'Total', items: sum('items'), taxable: sum('taxable'), tax: sum('tax'), total: sum('total') }, true)),
  );
}

function PricedDocumentBody(payload, requestUrl) {
  const e = React.createElement;
  const quote = payload.quote;
  const settings = payload.settings || {};
  const lines = asArray(quote.lines);
  const quoteMeta = safeJson(quote.quoteMeta, {});
  const quoteDiscount = safeJson(quoteMeta.quoteDiscount, {});
  const quoteType = assertQuoteTypeEligibility(quote);
  const typeLabel = quoteTypeLabel(quote);
  const groups = groupByArea(lines);
  const compact = lines.length <= 4;
  const taxMode = quoteMeta.taxMode === 'non_gst' ? 'non_gst' : 'gst';
  assertQuoteCommercialReady(quote, taxMode);
  const pricedLines = lines.map((line) => rateFor(line));
  const lineNetValue = pricedLines.reduce((sum, rate) => sum + rate.grossBeforeQuoteDiscount, 0);
  const discountAmount = pricedLines.reduce((sum, rate) => sum + rate.quoteDiscountAmount, 0);
  const taxable = pricedLines.reduce((sum, rate) => sum + rate.taxableValue, 0);
  const tax = taxMode === 'non_gst' ? 0 : pricedLines.reduce((sum, rate) => sum + rate.taxAmount, 0);
  // Freight, loading and unloading, typed with GST in them: added after the goods, never discounted.
  const charges = (Array.isArray(quote.charges) ? quote.charges : []).filter((row) => Number(row?.amount) > 0);
  const total = pricedLines.reduce((sum, rate) => sum + rate.amount, 0) + charges.reduce((sum, row) => sum + Number(row.amount), 0);
  const gstOnTop = pricedLines.some((rate) => rate.gstOnTop);
  const DEFAULT_TERMS = 'Prices are valid until the quote validity date. Installation, unloading, plumbing and civil work are excluded unless mentioned.';
  const rawTermsSource = quoteTerms(quoteMeta, settings, DEFAULT_TERMS);
  const rawTerms = String(rawTermsSource)
    .replace(/[^\S\n]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim() || DEFAULT_TERMS;
  const terms = taxMode === 'non_gst' ? String(rawTerms).split('\n').filter((line) => !/\bGST\b/i.test(line)).join('\n') : rawTerms;
  const bank = quoteBank(quoteMeta, settings);
  const rawRemarks = String(quoteMeta.remarks || quote.notes || '').trim();
  const remarks = !rawRemarks || /^prepared from quote studio\.?$/i.test(rawRemarks)
    ? 'Selections can be revised area-wise before final order confirmation.'
    : rawRemarks;
  const companyLogo = buildAbsoluteUrl(settings.logoUrl || '/brand/marble-park-logo.png', requestUrl);
  const billParty = quoteBillTo(quote);
  const contactLine = [settings.companyAddress, settings.gstNumber ? `GSTIN ${settings.gstNumber}` : '', settings.supportPhone, settings.supportEmail].filter(Boolean).join(' · ');

  return e(Page, { size: 'A4', style: [styles.page, compact ? styles.pageCompact : null] },
    e(View, { style: styles.topRule }),
    e(View, { style: styles.header },
      e(View, { style: styles.brandWrap },
        companyLogo ? e(View, { style: styles.companyLogoBox }, e(Image, { src: companyLogo, style: styles.companyLogo })) : e(View, { style: styles.logoBox }, e(Text, { style: styles.logoText }, 'MP')),
        e(View, { style: { flex: 1 } },
          e(Text, { style: styles.brand }, settings.companyName || 'MARBLE PARK'),
          e(Text, { style: styles.subBrand }, settings.documentTagline || 'Premium Bath & Surface Studio'),
          contactLine ? e(Text, { style: styles.companyMeta, hyphenationCallback: codeBreaks }, contactLine) : null,
        ),
      ),
      e(View, { style: styles.quoteIdentity },
        e(Text, { style: styles.quoteTitle }, `${typeLabel}\n${documentTitle(settings)}`),
        e(Text, { style: styles.quoteDate }, `Date: ${fmtDate(quote.createdAt) || fmtDate(new Date())}`),
      ),
    ),
    e(View, { style: [styles.panels, compact ? styles.panelsCompact : null] },
      e(View, { style: [styles.panel, compact ? styles.panelCompact : null] },
        e(Text, { style: styles.label }, 'Quotation To'),
        e(Text, { style: styles.value }, billParty ? billParty.billTo.name : (quote.customer?.name || 'Premium Client')),
        billParty && billParty.billTo.gstin ? e(Text, { style: styles.text }, `GSTIN: ${billParty.billTo.gstin}`) : null,
        e(Text, { style: styles.text }, (billParty && billToAddress(billParty)) || quote.customer?.siteAddress || quote.customer?.city || 'Site address pending'),
        billParty && billParty.isOtherName ? e(Text, { style: styles.text }, `Kind attn: ${[billParty.contact.name, billParty.contact.mobile].filter(Boolean).join(' · ')}`) : null,
        (quote.architectName || quote.architect?.name || quoteMeta.architectName || quote.customer?.architectName)
          ? e(Text, { style: styles.text }, `Architect: ${quote.architectName || quote.architect?.name || quoteMeta.architectName || quote.customer?.architectName}`)
          : null,
        quote.customer?.designerName ? e(Text, { style: styles.text }, `Designer: ${quote.customer.designerName}`) : null,
      ),
      e(View, { style: [styles.panel, compact ? styles.panelCompact : null] },
        e(Text, { style: styles.label }, 'Quote Reference'),
        e(Text, { style: styles.value }, quote.quoteNumber || 'QT/PENDING'),
        e(Text, { style: [styles.label, { marginTop: 7 }] }, 'Quote Type'),
        e(Text, { style: styles.text }, typeLabel),
        e(Text, { style: [styles.label, { marginTop: 9 }] }, 'Valid Until'),
        e(Text, { style: styles.value }, fmtDate(quote.validUntil) || '30 days'),
        e(Text, { style: [styles.label, { marginTop: 9 }] }, 'Sales Person'),
        e(Text, { style: styles.value }, salesContact(quote, settings).name),
        salesContact(quote, settings).phone ? e(Text, { style: styles.text }, `Mobile: ${salesContact(quote, settings).phone}`) : null,
        e(Text, { style: [styles.label, { marginTop: 9 }] }, 'Prepared By'),
        e(Text, { style: styles.text }, preparedByName(quote, quoteMeta)),
        confirmedByName(quoteMeta) ? e(Text, { style: [styles.label, { marginTop: 7 }] }, 'Confirmed By') : null,
        confirmedByName(quoteMeta) ? e(Text, { style: styles.text }, `${confirmedByName(quoteMeta)}${quoteMeta.confirmedAt ? ` · ${fmtDate(quoteMeta.confirmedAt)}` : ''}`) : null,
      ),
    ),
    ...groups.map((group) => quoteType === 'tile'
      ? e(TileAreaTable, { key: group.area, group, requestUrl, brands: payload.brands, compact })
      : e(PricedAreaTable, { key: group.area, group, showPrices: true, requestUrl, taxMode, brands: payload.brands, compact })),
    e(AreaSummaryBox, { lines, taxMode, discounted: discountAmount > 0, compact }),
    e(View, { style: [styles.totalsWrap, compact ? styles.totalsWrapCompact : null], wrap: false },
      e(View, { style: [styles.notesBox, compact ? styles.notesBoxCompact : null] },
        e(Text, { style: styles.label }, 'Remarks'),
        e(Text, { style: styles.text }, remarks),
      ),
      e(View, { style: [styles.totalsBox, compact ? styles.totalsBoxCompact : null] },
        e(View, { style: styles.totalRow }, e(Text, { style: styles.totalLabel }, 'Line net value'), e(Text, { style: styles.totalValue }, money(lineNetValue))),
        discountAmount > 0 ? e(View, { style: styles.totalRow }, e(Text, { style: styles.totalLabel }, `Additional quote discount ${String(quoteDiscount.mode || quoteDiscount.type || 'PERCENT').toUpperCase() === 'FIXED_AMOUNT' ? money(quoteDiscount.value || 0) : `${Number(quoteDiscount.value ?? quote.discountPercent ?? 0)}%`}`), e(Text, { style: styles.totalValue }, money(discountAmount))) : null,
        e(View, { style: styles.totalRow }, e(Text, { style: styles.totalLabel }, 'Taxable value'), e(Text, { style: styles.totalValue }, money(taxable))),
        taxMode === 'gst' ? e(View, { style: styles.totalRow }, e(Text, { style: styles.totalLabel }, gstOnTop ? 'Add: GST' : 'GST (included)'), e(Text, { style: styles.totalValue }, money(tax))) : null,
        ...charges.map((row, index) => e(View, { key: `charge-${index}`, style: styles.totalRow }, e(Text, { style: styles.totalLabel }, row.label), e(Text, { style: styles.totalValue }, money(row.amount)))),
        e(View, { style: [styles.totalRow, styles.grand] }, e(Text, { style: styles.grandText }, gstOnTop && taxMode === 'gst' ? 'Total incl. GST' : 'Total'), e(Text, { style: styles.grandText }, money(total))),
      ),
    ),
    e(View, { style: [styles.bottomGrid, compact ? styles.bottomGridCompact : null], wrap: false },
      e(View, { style: [styles.halfBox, compact ? styles.halfBoxCompact : null] }, e(Text, { style: styles.label }, 'Terms and Conditions'), e(Text, { style: styles.text }, terms)),
      e(View, { style: [styles.halfBox, compact ? styles.halfBoxCompact : null] }, e(Text, { style: styles.label }, 'Bank Details'), e(Text, { style: styles.text }, bank)),
    ),
    e(BrandStrip, { payload, quoteMeta, requestUrl }),
    e(View, { style: styles.footer },
      // Who to call, on every page; prepared and confirmed by stay in the reference panel.
      e(Text, { style: styles.footerLeft }, `Sales person: ${salesContact(quote, settings).line}`),
      e(Text, { style: styles.footerRight }, settings.documentFooter || `Thank you for choosing ${settings.companyName || 'Marble Park'}. ${settings.supportEmail || ''}`),
      e(Text, { render: ({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}`, style: styles.pageNumber }),
    ),
  );
}

// ============= Architect bundle (pictures only) =============

const bundleStyles = StyleSheet.create({
  page: { backgroundColor: '#ffffff', paddingTop: 26, paddingBottom: 46, paddingHorizontal: 28, fontFamily: 'Helvetica', color: colors.ink },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end', borderBottomWidth: 3, borderBottomColor: colors.redAccent, paddingBottom: 10, marginBottom: 6 },
  title: { fontSize: 19, fontWeight: 900 },
  sub: { marginTop: 3, fontSize: 9, color: colors.muted },
  meta: { fontSize: 8.5, color: colors.muted, textAlign: 'right', lineHeight: 1.45 },
  area: { marginTop: 14, marginBottom: 8, fontSize: 11, fontWeight: 900, color: colors.redAccent, letterSpacing: 1.4, textTransform: 'uppercase' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  card: { width: '31.6%', borderWidth: 1, borderColor: colors.line, borderRadius: 6, overflow: 'hidden', marginBottom: 2 },
  imageWrap: { height: 132, backgroundColor: colors.cream, alignItems: 'center', justifyContent: 'center' },
  image: { width: '100%', height: '100%', objectFit: 'contain' },
  noImage: { fontSize: 8, color: colors.tan },
  body: { padding: 7 },
  name: { fontSize: 8.8, fontWeight: 800, lineHeight: 1.25 },
  line: { marginTop: 2, fontSize: 7.4, color: colors.muted, lineHeight: 1.3 },
});

function ArchitectBundleDocument({ payload, requestUrl }) {
  const e = React.createElement;
  const quote = payload.quote;
  const settings = payload.settings || {};
  const quoteMeta = safeJson(quote.quoteMeta, {});
  const groups = groupByArea(asArray(quote.lines));
  const architect = quote.architectName || quote.architect?.name || quoteMeta.architectName || '';
  const companyLogo = buildAbsoluteUrl(settings.logoUrl || '/brand/marble-park-logo.png', requestUrl);
  const quantity = (line) => {
    const isTile = String(line.category || '').toLowerCase() === 'tiles';
    if (isTile && Number(line.requestedArea || 0) > 0) return `${line.requestedArea} ${line.pricingUom || 'SQFT'}`;
    const qty = Number(line.qty || line.quantity || 0);
    if (isAreaStock(line)) return qty ? `${areaText(qty)} sq ft` : '';
    return qty ? `${qty} ${String(line.inventoryUom || line.unit || 'PC').toUpperCase()}` : '';
  };
  return e(Document, null,
    e(Page, { size: 'A4', style: bundleStyles.page, wrap: true },
      e(View, { style: bundleStyles.head, fixed: true },
        e(View, { style: { flexDirection: 'row', alignItems: 'center', gap: 10 } },
          companyLogo ? e(Image, { src: companyLogo, style: { width: 40, height: 40, objectFit: 'contain' } }) : null,
          e(View, null,
            e(Text, { style: bundleStyles.title }, architect ? `Selection for ${architect}` : 'Product selection'),
            e(Text, { style: bundleStyles.sub }, [quote.architect?.firmName, quote.projectName || quote.title].filter(Boolean).join(' · ')),
          ),
        ),
        e(Text, { style: bundleStyles.meta }, [quote.customer?.name, quote.quoteNumber, fmtDate(new Date())].filter(Boolean).join('\n')),
      ),
      ...groups.flatMap((group) => [
        e(Text, { key: `${group.area}-title`, style: bundleStyles.area, minPresenceAhead: 160 }, `${group.area} · ${group.rows.length} item${group.rows.length === 1 ? '' : 's'}`),
        e(View, { key: `${group.area}-grid`, style: bundleStyles.grid },
          ...group.rows.map((line, index) => {
            const src = imageSrc(line, requestUrl);
            const size = String(line.tileSize || line.dimensions || '').trim();
            return e(View, { key: `${line.sku || index}`, style: bundleStyles.card, wrap: false },
              e(View, { style: bundleStyles.imageWrap }, src ? e(Image, { src, style: bundleStyles.image }) : e(Text, { style: bundleStyles.noImage }, 'Image not available')),
              e(View, { style: bundleStyles.body },
                e(Text, { style: bundleStyles.name }, line.name || line.sku || 'Selected item'),
                e(Text, { style: bundleStyles.line, hyphenationCallback: codeBreaks }, identityCodesFor(line, payload.brands) || breakable(line.sku)),
                e(Text, { style: bundleStyles.line }, [line.brand, line.finish, size && !String(line.name || '').includes(size) ? size : '', quantity(line)].filter(Boolean).join(' · ')),
                ...cutLines(line.cuts).map((text) => e(Text, { key: text, style: bundleStyles.line }, text)),
              ),
            );
          }),
        ),
      ]),
      e(View, { style: styles.footer, fixed: true },
        e(Text, null, `${settings.companyName || 'Marble Park'} · Prepared by ${preparedByName(quote, quoteMeta)} · Pictures only, no prices`),
        e(Text, { render: ({ pageNumber, totalPages }) => `${pageNumber}/${totalPages}`, style: styles.pageNumber }),
      ),
    ),
  );
}

// ============= Top-level document selection =============

function buildDocument(payload, requestUrl) {
  const e = React.createElement;
  if (ARCHITECT_BUNDLE) return ArchitectBundleDocument({ payload, requestUrl });
  const quote = payload.quote;
  const settings = payload.settings;
  const quoteMeta = safeJson(quote.quoteMeta, {});
  const lines = asArray(quote.lines);
  const groups = groupByArea(lines);
  const isSelection = quote.displayMode === 'selection' || quoteMeta.layout === 'selection';

  if (isSelection) {
    const terms = quoteTerms(quoteMeta, settings, 'Selection summary is for design coordination only. Final pricing, taxes, and delivery terms will be confirmed when the order is placed. Tile codes and shades may have small lot variations.');
    const bank = quoteBank(quoteMeta, settings);
    if (lines.length <= 4) {
      return e(Document, null, e(CompactSelectionDocument, { payload, requestUrl }));
    }
    return e(Document, null,
      e(CoverPage, { quote, settings, requestUrl, quoteMeta }),
      ...groups.flatMap((group) => SelectionAreaPage({ group, requestUrl, brands: payload.brands, settings })),
      e(ClosingPage, { payload, settings, terms, bank, quoteMeta, requestUrl }),
    );
  }
  return e(Document, null, PricedDocumentBody(payload, requestUrl));
}

async function main() {
  const [, , id, requestUrl, apiUrl] = process.argv;
  if (!id || !requestUrl || !apiUrl) {
    throw new Error('Usage: render-quote-pdf.cjs <id> <requestUrl> <apiUrl>');
  }
  const payload = await hydrateImages(await fetchQuote(id, apiUrl), requestUrl, apiUrl);
  const buffer = await renderToBuffer(buildDocument(payload, requestUrl));
  process.stderr.write(`\nMP_DOCUMENT_NUMBER=${JSON.stringify(String(payload.quote?.quoteNumber || ''))}\n`); // names the downloaded file
  process.stdout.write(buffer);
}

module.exports = { brandCodeFor, productCodeFor, identityCodesFor, buildDocument, groupByArea, hydrateImages, pdfReadyImage };

if (require.main === module) {
  main().catch((error) => {
    console.error(error?.stack || error?.message || error);
    process.exit(1);
  });
}
