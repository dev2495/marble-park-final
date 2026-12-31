import { readFileSync } from 'fs';
import { join } from 'path';
import { Harness, Session } from '../harness';

/** 30 Dec 2026: a tile design file saved by another program failed with "reading 'comments'". */
describe('tile design import: a file whose notes are kept by another app', () => {
  let h: Harness; let admin: Session;
  beforeAll(async () => { h = await Harness.boot(); admin = await h.as('admin'); });
  afterAll(async () => { await h.close(); });
  const preview = (content: Buffer) => admin.gqlRaw(`mutation($filename: String!, $contentBase64: String!) { previewTileDesignImport(filename: $filename, contentBase64: $contentBase64) { result } }`, { filename: 'designs.xlsx', contentBase64: content.toString('base64') });

  it('is read like any other', async () => {
    const got = await preview(readFileSync(join(__dirname, '../fixtures/tile-designs-notes-from-another-app.xlsx')));
    expect(got.errors).toBeUndefined();
    expect(JSON.stringify(got.data.previewTileDesignImport.result)).toMatch(/"designCode":"D1"/);
  });
  it('a file that cannot be read says what to do', async () => {
    expect((await preview(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(200)]))).errors?.[0]?.message).toMatch(/save it again as \.xlsx/);
  });
});
