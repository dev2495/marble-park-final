import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { defineConfig } from 'vite';
import { CATEGORIES } from './site/content.mjs';
import { enquiry, footLinks, homeSchema, rangeList } from './site/fragments.mjs';

const print = createHash('sha256');
for (const folder of ['public/rooms', 'public/media']) for (const file of readdirSync(folder).sort()) if (folder.endsWith('rooms') || file.startsWith('tex-')) print.update(readFileSync(`${folder}/${file}`));

export default defineConfig({
  define: { __ROOMS__: JSON.stringify(print.digest('hex').slice(0, 10)) },
  plugins: [{
    name: 'marble-park-fragments',
    transformIndexHtml: { order: 'pre', handler: (html) => html.replace('<!--enquiry-->', enquiry()).replace('<!--schema-->', homeSchema()).replace('<!--range-->', rangeList()).replace('<!--footlinks-->', `<nav class="foot__links" aria-label="Range">${footLinks()}</nav>`) },
  }, {
    // The rooms travel zipped: Caddy hands out the .gz beside each file when the browser takes it.
    name: 'marble-park-zip-rooms', apply: 'build',
    closeBundle() { for (const file of readdirSync('dist/rooms')) if (file.endsWith('.glb')) writeFileSync(`dist/rooms/${file}.gz`, gzipSync(readFileSync(`dist/rooms/${file}`), { level: 9 })); },
  }],
  build: {
    chunkSizeWarningLimit: 800, // three.js, loaded on its own after the page
    rollupOptions: { input: { home: 'index.html', ...Object.fromEntries(CATEGORIES.map((c) => [c.slug, `${c.slug}/index.html`])) } },
  },
  // The enquiry form talks to the ERP's API on the same address, as Caddy arranges it on the server.
  server: { proxy: { '/api': process.env.MP_API || 'http://localhost:4170' } },
  preview: { proxy: { '/api': process.env.MP_API || 'http://localhost:4170' } },
});
