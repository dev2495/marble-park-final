// Pictures on quotes and orders. A line keeps a copy of the item's picture from the day it was saved, so a
// photo added or replaced in Product Master later never reached quotes already made (client, Dec 2026).
// Read this way the line shows the item's photo of today. Nothing is written, and no price or quantity is touched.

/** Every address a media record holds, main picture first. */
function photosOf(media: any): string[] {
  if (!media || typeof media !== 'object') return [];
  const gallery = Array.isArray(media.gallery) ? media.gallery : Array.isArray(media.images) ? media.images : [];
  return [media.primaryUrl, media.primary, media.primaryImage, media.url, media.imageUrl, ...gallery.map((entry: any) => (typeof entry === 'string' ? entry : entry?.url)), media.thumbnailUrl]
    .map((value) => String(value || '').trim()).filter(Boolean);
}

/** The same stored picture may be written with or without the site's address in front. */
const file = (value: string) => value.replace(/^https?:\/\/[^/]+(?=\/catalogue-images\/)/i, '');

/** The line with the item's photo of today. A picture chosen for this line alone, and the old one when the item has none now, stay. */
export function withPhotoOfToday(line: any, product: any): any {
  const [now] = photosOf(product?.media);
  if (!now) return line;
  const saved = String(line?.quoteImage || line?.customImageUrl || '').trim();
  const copied = !saved || [...photosOf(line.media), ...photosOf(product.media)].some((address) => file(address) === file(saved));
  return copied ? { ...line, media: product.media, quoteImage: now, customImageUrl: now } : line;
}

/** The same for all lines of a quote or order. Lines that are not a list, or not of an item, come back as they are. */
export async function linesWithPhotosOfToday(prisma: any, linesInput: any): Promise<any> {
  let lines = linesInput;
  if (typeof lines === 'string') { try { lines = JSON.parse(lines); } catch { return linesInput; } }
  if (!Array.isArray(lines)) return linesInput;
  const ids = Array.from(new Set(lines.map((line: any) => String(line?.productId || '')).filter(Boolean)));
  if (!ids.length) return linesInput;
  const products = await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, media: true } });
  const byId = new Map(products.map((product: any) => [product.id, product]));
  return lines.map((line: any) => (byId.has(String(line?.productId || '')) ? withPhotoOfToday(line, byId.get(String(line.productId))) : line));
}
