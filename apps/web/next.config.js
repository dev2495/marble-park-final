const catalogueOrigin = (() => {
  try { return new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/graphql'); }
  catch { return new URL('http://localhost:4000/graphql'); }
})();
const managedImageOrigin = (() => {
  try { return new URL(process.env.NEXT_PUBLIC_CATALOGUE_IMAGE_ORIGIN || catalogueOrigin.origin); }
  catch { return catalogueOrigin; }
})();

const imagePattern = (url) => ({
  protocol: url.protocol.replace(':', ''),
  hostname: url.hostname,
  port: url.port,
  pathname: '/catalogue-images/manual/**',
});

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: {
    remotePatterns: [imagePattern(catalogueOrigin), imagePattern(managedImageOrigin)],
    // Next 16 refuses private addresses, and in production product photos come from the API on the inner
    // network (http://api:4000). remotePatterns above still allows only that host and that one folder.
    dangerouslyAllowLocalIP: true,
  },
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/graphql',
    NEXT_PUBLIC_CATALOGUE_IMAGE_ORIGIN: managedImageOrigin.origin,
  },
  // Managed uploads live on the API. Caddy routes them first in production;
  // this rewrite lets same-site paths work where the web app runs alone.
  async rewrites() {
    return [{ source: '/api/document-vault/delivery/:name', destination: `${managedImageOrigin.origin}/api/document-vault/delivery/:name` }, { source: '/catalogue-images/manual/:path*', destination: `${managedImageOrigin.origin}/catalogue-images/manual/:path*` }];
  },
  async redirects() {
    return [{ source: '/guide', destination: '/guide/index.html', permanent: false }];
  },
  async headers() {
    return [
      {
        source: '/login',
        headers: [{ key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, max-age=0' }],
      },
      {
        source: '/reset-password',
        headers: [{ key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, max-age=0' }],
      },
    ];
  },
};

module.exports = nextConfig;
