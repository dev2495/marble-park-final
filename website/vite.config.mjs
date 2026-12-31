import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { defineConfig } from 'vite';
import { CATEGORIES } from './site/content.mjs';
import { enquiry, footLinks, homeSchema, rangeList } from './site/fragments.mjs';

export default defineConfig({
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
