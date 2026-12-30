/**
 * Opens an .xlsx that a person uploaded. Every import reads its file through here.
 *
 * The Excel library stops with "Cannot read properties of undefined (reading 'comments')" when a sheet's cell notes
 * are kept under another name than Excel gives them (Python tools and some spreadsheet apps do that), and our own
 * templates carry notes on their headings. No import reads notes, so a link to notes that the library did not load
 * is left out instead of stopping the whole file. Links written from the top of the file ("/xl/tables/table1.xml")
 * are turned into the form the library looks for.
 */
const NOTES = /\/(comments|vmlDrawing)$/;

function readableLinks(model: any) {
  for (const [sheet, links] of Object.entries<any>(model.worksheetRels || {})) {
    if (!Array.isArray(links)) continue;
    model.worksheetRels[sheet] = links
      .map((link) => (String(link.Target || '').startsWith('/xl/') ? { ...link, Target: `../${link.Target.slice(4)}` } : link))
      .filter((link) => !NOTES.test(String(link.Type || '')) || (model.comments?.[link.Target] || model.vmlDrawings?.[link.Target]));
  }
}

export async function openWorkbook(source: Buffer | string): Promise<any> {
  const ExcelJS = require('exceljs');
  const workbook = new ExcelJS.Workbook();
  const reconcile = workbook.xlsx.reconcile;
  workbook.xlsx.reconcile = function (model: any, options: any) {
    readableLinks(model);
    return reconcile.call(this, model, options);
  };
  if (typeof source === 'string') await workbook.xlsx.readFile(source);
  else await workbook.xlsx.load(source);
  return workbook;
}
