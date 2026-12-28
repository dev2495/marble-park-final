/* eslint-disable */
// Pictures for the PDFs, shared by every renderer that prints item photos.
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
    console.error(`[pdf] image could not be converted from ${mime}: ${error?.message || error}`);
    return null;
  }
}

module.exports = { assetMime, pdfReadyImage };
