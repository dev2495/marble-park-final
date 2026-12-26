/** The sales order PDF really draws the photo, also a WebP one, which the PDF library cannot draw by itself. */
import { createServer, Server } from 'http';
import { execFile } from 'child_process';
import * as path from 'path';

const sharp = require('sharp');
const SCRIPT = path.resolve(__dirname, '../../../../scripts/render-sales-order-pdf.cjs');

describe('photos on the sales order PDF', () => {
  let server: Server; let base = ''; let lines: any[] = [];
  beforeAll(async () => {
    const plain = (color: string) => sharp({ create: { width: 40, height: 40, channels: 3, background: color } });
    const files: Record<string, Buffer> = { '/catalogue-images/manual/tile.webp': await plain('#a03020').webp().toBuffer(), '/catalogue-images/manual/tap.png': await plain('#2030a0').png().toBuffer() };
    server = createServer((req, res) => {
      if (req.method === 'POST') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ data: { salesOrder: { id: 'o', orderNumber: 'SO/2026/0001', createdAt: '2026-12-26', customer: { name: 'A customer' }, owner: { name: 'Seller' }, lines, reservations: [], documents: {}, totalAmount: 100 }, documentSettings: { data: {} } } })); }
      const file = files[String(req.url)];
      res.statusCode = file ? 200 : 404; if (file) res.setHeader('content-type', String(req.url).endsWith('.webp') ? 'image/webp' : 'image/png');
      res.end(file || '');
    });
    await new Promise<void>((done) => { server.listen(0, '127.0.0.1', () => done()); });
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(async () => { await new Promise((done) => { server.close(done); }); });

  /** How many pictures the PDF holds when printed with these lines. */
  async function pictures(next: any[]) {
    lines = next.map((line, index) => ({ sku: `CODE-${index}`, name: `Item ${index}`, qty: 1, quantity: 1, unit: 'PC', ...line }));
    const pdf = await new Promise<Buffer>((done, fail) => { execFile(process.execPath, [SCRIPT, 'o', `${base}/`, `${base}/graphql`], { encoding: 'buffer', maxBuffer: 20e6, env: { ...process.env, NODE_OPTIONS: '', PDF_SESSION_TOKEN: 't', PORT: String((server.address() as any).port) } }, (error, out, err) => (error ? fail(new Error(String(err).slice(0, 800))) : done(out as Buffer))); });
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    return (pdf.toString('latin1').match(/\/Subtype \/Image/g) || []).length;
  }
  const webp = '/catalogue-images/manual/tile.webp'; const png = '/catalogue-images/manual/tap.png'; const gone = '/catalogue-images/manual/gone.webp';

  it('draws PNG and WebP photos, and takes the next picture when the first file is gone', async () => {
    const [none, one, other, second, missing] = [await pictures([{}]), await pictures([{ quoteImage: png }]), await pictures([{ quoteImage: webp }]), await pictures([{ quoteImage: gone, media: { primaryUrl: gone, gallery: [gone, { url: webp }] } }]), await pictures([{ quoteImage: gone }])];
    expect([one, other, second, missing].map((count) => count - none)).toEqual([1, 1, 1, 0]);
  });
});
