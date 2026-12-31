import { readFileSync } from 'fs';
import { join } from 'path';
import { openWorkbook } from '../../src/modules/imports/open-workbook';

/** Our tile design template, saved again by a tool that keeps cell notes under xl/comments/ instead of xl/. */
const FILE = join(__dirname, '../fixtures/tile-designs-notes-from-another-app.xlsx');
const ExcelJS = require('exceljs');

describe('opening an uploaded workbook', () => {
  it('the library alone stops on notes kept by another app', async () => {
    await expect(new ExcelJS.Workbook().xlsx.load(readFileSync(FILE))).rejects.toThrow(/comments/);
  });
  it('opens it, from memory and from disk, with every value', async () => {
    for (const source of [readFileSync(FILE), FILE]) {
      const sheet = (await openWorkbook(source)).getWorksheet('Tile Designs');
      expect(sheet.getRow(1).values.slice(1)).toEqual(['Permanent Design Code', 'Design Name', 'Brand', 'Image URL']);
      expect(sheet.getRow(2).values.slice(1, 4)).toEqual(['D1', 'Bone', 'Simero']);
    }
  });
  it('a file saved by Excel keeps its notes and tables; one that is not a workbook is still refused', async () => {
    const made = new ExcelJS.Workbook(); const sheet = made.addWorksheet('A');
    sheet.getCell('A1').value = 'x'; sheet.getCell('A1').note = 'Required';
    sheet.addTable({ name: 'T', ref: 'C1', headerRow: true, columns: [{ name: 'c' }], rows: [['1']] });
    const read = (await openWorkbook(Buffer.from(await made.xlsx.writeBuffer()))).getWorksheet('A');
    expect(JSON.stringify(read.getCell('A1').note)).toContain('Required');
    expect(read.getTables()).toHaveLength(1);
    await expect(openWorkbook(Buffer.from('PK not a workbook'))).rejects.toThrow();
  });
});
