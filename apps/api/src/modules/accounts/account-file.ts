import { indiaCalendarDay } from '../common/india-day';

/** One table of a management report: the Excel file and the PDF are both made from this. */
export type FileColumn = { key: string; label: string; kind?: 'text' | 'inr' | 'num' | 'pct' | 'date'; width?: number };
export type FileTable = { title: string; columns: FileColumn[]; rows: Array<Record<string, any>>; totals?: Record<string, any> };
export type FileData = { title: string; fileName: string; notes: Array<[string, string]>; tables: FileTable[] };

const sheetName = (name: string) => name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);

export async function toWorkbook(data: FileData) {
  const ExcelJS = require('exceljs');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Marble Park';
  for (const table of data.tables) {
    const sheet = workbook.addWorksheet(sheetName(table.title));
    sheet.addRow([`Marble Park · ${data.title}`]).font = { bold: true, size: 14 };
    for (const [label, value] of data.notes) sheet.addRow([label, value]).getCell(1).font = { bold: true, color: { argb: 'FF555555' } };
    sheet.addRow([]);
    const header = sheet.addRow(table.columns.map((column) => column.label));
    header.eachCell((cell: any) => { cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }; cell.alignment = { wrapText: true, vertical: 'middle' }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7F2925' } }; });
    const cell = (column: FileColumn, value: any) => {
      if (value === undefined || value === null || value === '') return null;
      if (column.kind === 'date') return new Date(`${indiaCalendarDay(new Date(value))}T00:00:00Z`);
      if (column.kind === 'pct') return Number(value) / 100;
      return value;
    };
    for (const row of table.rows) sheet.addRow(table.columns.map((column) => cell(column, row[column.key])));
    if (table.totals) {
      const total = sheet.addRow(table.columns.map((column, index) => (index === 0 ? 'Total' : cell(column, table.totals![column.key]))));
      total.font = { bold: true };
      total.eachCell((item: any) => { item.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3ECE6' } }; });
    }
    table.columns.forEach((column, index) => {
      const col = sheet.getColumn(index + 1);
      col.width = column.width || (column.kind === 'inr' ? 17 : column.kind === 'date' ? 13 : column.kind ? 12 : 24);
      if (column.kind === 'inr') col.numFmt = '"₹"#,##,##0.00;[Red]-"₹"#,##,##0.00';
      if (column.kind === 'pct') col.numFmt = '0.##%';
      if (column.kind === 'date') col.numFmt = 'dd mmm yyyy';
    });
    sheet.views = [{ state: 'frozen', ySplit: header.number }];
    if (table.rows.length) sheet.autoFilter = { from: { row: header.number, column: 1 }, to: { row: header.number + table.rows.length, column: table.columns.length } };
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return { filename: `${data.fileName}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', contentBase64: Buffer.from(buffer).toString('base64') };
}
