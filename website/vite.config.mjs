import { defineConfig } from 'vite';
import { CATEGORIES } from './site/content.mjs';
import { enquiry, footLinks, homeSchema, rangeList } from './site/fragments.mjs';

export default defineConfig({
  plugins: [{
    name: 'marble-park-fragments',
    transformIndexHtml: { order: 'pre', handler: (html) => html.replace('<!--enquiry-->', enquiry()).replace('<!--schema-->', homeSchema()).replace('<!--range-->', rangeList()).replace('<!--footlinks-->', `<nav class="foot__links" aria-label="Range">${footLinks()}</nav>`) },
  }],
  build: {
    chunkSizeWarningLimit: 800, // three.js, loaded on its own after the page
    rollupOptions: { input: { home: 'index.html', ...Object.fromEntries(CATEGORIES.map((c) => [c.slug, `${c.slug}/index.html`])) } },
  },
  // The enquiry form talks to the ERP's API on the same address, as Caddy arranges it on the server.
  server: { proxy: { '/api': process.env.MP_API || 'http://localhost:4170' } },
  preview: { proxy: { '/api': process.env.MP_API || 'http://localhost:4170' } },
});
