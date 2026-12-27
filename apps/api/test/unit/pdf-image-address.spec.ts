import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
const { fetchImage, isPublicAddress } = require('../../../../scripts/lib/fetch-image.cjs');

describe('pictures a PDF may fetch', () => {
  let server: Server; let origin = ''; let asked: string[] = [];
  beforeAll(async () => {
    server = createServer((request, response) => { asked.push(String(request.url)); response.setHeader('content-type', 'image/png'); response.end('picture'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));
  beforeEach(() => { asked = []; });

  it('reads the app\'s own pictures', async () => {
    const image = await fetchImage(`${origin}/catalogue-images/manual/a.png`, `${origin}/x`, `${origin}/graphql`);
    expect(image.content.toString()).toBe('picture');
  });
  it('asks our own server, never the named one, for a picture path on another host', async () => {
    await fetchImage('http://10.0.0.5/catalogue-images/a.png', `${origin}/x`, `${origin}/graphql`);
    expect(asked).toEqual(['/catalogue-images/a.png']);
  });
  it.each(['/graphql', '/api/health', '/catalogue-images/../graphql'])('refuses %s on our own server', async (path) => {
    expect(await fetchImage(`${origin}${path}`, `${origin}/x`, `${origin}/graphql`)).toBeNull();
    expect(asked).toEqual([]);
  });
  it.each(['http://example.com/a.png', 'https://127.0.0.1/a.png', 'https://localhost/a.png', 'https://169.254.169.254/latest', 'https://[::1]/a.png', 'https://[::ffff:10.0.0.1]/a.png', 'file:///etc/passwd'])('refuses %s', async (address) => {
    expect(await fetchImage(address, `${origin}/x`, `${origin}/graphql`)).toBeNull();
  });
  it('tells inside addresses from public ones', () => {
    expect(['10.1.1.1', '172.18.0.2', '192.168.1.4', '127.0.0.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '2002:a00:1::'].filter(isPublicAddress)).toEqual([]);
    expect(['8.8.8.8', '2606:4700::1111'].every(isPublicAddress)).toBe(true);
  });
});
