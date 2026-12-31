// Paints the small repeating pictures the Blender rooms use: walnut veneer, quartz grain, cast plaster, screens.
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
const out = (name) => fileURLToPath(new URL(`../public/media/${name}`, import.meta.url));
let s = 1234567;
const rand = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const grid = Array.from({ length: 65536 }, rand);
const lattice = (x, y) => grid[((x & 255) + (y & 255) * 256)];
const ease = (t) => t * t * (3 - 2 * t);
/** Value noise that repeats every `wrap` cells. */
const noise = (x, y, wx = 256, wy = 256) => {
  const i = Math.floor(x); const j = Math.floor(y); const u = ease(x - i); const v = ease(y - j);
  const at = (a, b) => lattice(((a % wx) + wx) % wx, ((b % wy) + wy) % wy);
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
};
const save = async (name, w, h, paint, quality = 82) => {
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) { const c = paint(x / w, y / h); for (let k = 0; k < 3; k += 1) data[(y * w + x) * 3 + k] = Math.max(0, Math.min(255, c[k])); }
  await sharp(data, { raw: { width: w, height: h, channels: 3 } }).webp({ quality }).toFile(out(name));
};
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// Walnut, quarter to crown cut: long bands pulled round a few cathedral arches, fine pores along the grain.
await save('tex-walnut.webp', 768, 1536, (u, v) => {
  const drift = (noise(u * 3, v * 2.2, 3, 2) - 0.5) * 0.16 + (noise(u * 7 + 9, v * 4, 7, 4) - 0.5) * 0.035;
  const x = u + drift;
  const crown = Math.abs(x - 0.5) * 2;
  const rings = (crown * crown * 5.5 + (v - 0.5) * (1 - crown) * 1.1 + noise(x * 12, v * 1.5, 12, 1) * 0.5) * 8;
  const band = 0.5 + 0.5 * Math.sin(rings * Math.PI);
  const streak = noise(x * 90, v * 5, 90, 5) * 0.6 + noise(x * 230, v * 11, 230, 11) * 0.4;
  const pore = noise(x * 420, v * 34, 256, 34) > 0.8 ? 1 : 0;
  let c = mix([92, 63, 43], [139, 100, 70], 0.12 + band * 0.2 + streak * 0.62);
  c = mix(c, [58, 38, 26], pore * 0.22 + Math.pow(1 - band, 5) * 0.16);
  return c;
});
// Quartz composite: grey, tinted by each sink's own colour. Middle grey is the plain colour.
await save('tex-quartz.webp', 512, 512, (u, v) => {
  const g = grid[(Math.floor(u * 512) * 7 + Math.floor(v * 512) * 5113) & 65535];
  const h = noise(u * 190, v * 190, 190, 190);
  const m = 176 + (h - 0.5) * 46 + (g > 0.965 ? 62 : g < 0.05 ? -70 : 0);
  return [m, m, m];
}, 70);
// Honed plaster or cast concrete: soft clouds and a few pinholes.
await save('tex-cast.webp', 512, 512, (u, v) => {
  const c = noise(u * 4, v * 4, 4, 4) * 0.5 + noise(u * 11, v * 11, 11, 11) * 0.3 + noise(u * 60, v * 60, 60, 60) * 0.2;
  const hole = noise(u * 130 + 5, v * 130, 130, 130) > 0.965 ? 22 : 0;
  const m = 222 + (c - 0.5) * 34 - hole;
  return [m, m * 0.992, m * 0.978];
}, 76);
const text = (x, y, size, fill, words, extra = '') => `<text x="${x}" y="${y}" font-family="Helvetica Neue, Arial" font-size="${size}" fill="${fill}" ${extra}>${words}</text>`;
await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="256"><rect width="1024" height="256" fill="#050506"/>
<g font-weight="300">${text(70, 150, 96, '#f3efe8', '220&#176;')}${text(380, 105, 34, '#c9c4bb', 'Convection')}${text(380, 160, 34, '#c9c4bb', '00:24 left')}${text(780, 150, 72, '#f3efe8', '19:42')}</g><rect x="380" y="190" width="300" height="5" rx="2" fill="#3a3734"/><rect x="380" y="190" width="170" height="5" rx="2" fill="#e0a45c"/></svg>`)).webp({ quality: 90 }).toFile(out('tex-screen.webp'));
// The dark stone photograph has a pale edge, which would show as a white line where pieces meet.
const nero = sharp(out('slab-02.webp'));
const { width: nw, height: nh } = await nero.metadata();
await nero.extract({ left: 12, top: 12, width: nw - 24, height: nh - 24 }).webp({ quality: 86 }).toFile(out('tex-nero.webp'));
