/* eslint-disable */
// Fetches a picture for a PDF. Our own pictures come from the app itself; anything else must be a public
// HTTPS address. The address is checked at the moment of connecting, so a name that points inside our own
// network is refused, also after a redirect.
const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');

const OWN_PICTURES = /^\/(?:catalogue-images|catalogue-art|brand)\//;
const TIMEOUT_MS = 8000;
const MAX_BYTES = 15 * 1024 * 1024;
const MAX_REDIRECTS = 3;

const inside = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) inside.addSubnet(address, bits, 'ipv4');
// Only 2000::/3 is public IPv6; of that, 6to4 and NAT64-like ranges can carry an inside IPv4 address.
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const tunnelV6 = new net.BlockList();
tunnelV6.addSubnet('2002::', 16, 'ipv6');
tunnelV6.addSubnet('2001::', 32, 'ipv6');

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !inside.check(address, 'ipv4');
  if (family === 6) return publicV6.check(address, 'ipv6') && !tunnelV6.check(address, 'ipv6');
  return false;
}

function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some((row) => !isPublicAddress(row.address))) return callback(new Error('Picture address is not public'));
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

function getPublic(url, redirects = 0) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || (net.isIP(host) && !isPublicAddress(host))) return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = https.get(url, { lookup: publicLookup, signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'image/webp,image/png,image/jpeg;q=0.9' } }, (response) => {
      const status = Number(response.statusCode);
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        const next = (() => { try { return new URL(response.headers.location, url); } catch { return null; } })();
        resolve(next && redirects < MAX_REDIRECTS ? getPublic(next, redirects + 1) : null);
        return;
      }
      if (status !== 200) { response.resume(); resolve(null); return; }
      const chunks = []; let size = 0;
      response.on('data', (chunk) => { size += chunk.length; if (size > MAX_BYTES) { request.destroy(); resolve(null); } else chunks.push(chunk); });
      response.on('end', () => resolve({ content: Buffer.concat(chunks), contentType: response.headers['content-type'] || '' }));
      response.on('error', () => resolve(null));
    });
    request.on('error', () => resolve(null));
  });
}

async function getOwn(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok || Number(response.headers.get('content-length') || 0) > MAX_BYTES) return null;
  return { content: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get('content-type') || '' };
}

/** The picture at an absolute address as { content, contentType }, or null when it may not or cannot be read. */
async function fetchImage(absoluteUrl, requestUrl, apiUrl) {
  let url;
  try { url = new URL(absoluteUrl); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)) return null;
  if (OWN_PICTURES.test(url.pathname)) {
    const base = url.pathname.startsWith('/catalogue-images/') ? new URL(apiUrl).origin : `http://127.0.0.1:${process.env.PORT || 3000}`;
    const origins = [base, ...(url.origin === new URL(requestUrl).origin ? [url.origin] : [])];
    for (const origin of origins) {
      try {
        const own = await getOwn(`${origin}${url.pathname}${url.search}`);
        if (own?.content.length) return own;
      } catch { /* try the next place */ }
    }
  }
  const found = await getPublic(url);
  return found?.content.length ? found : null;
}

module.exports = { fetchImage, isPublicAddress };
