/** One cell of a file that opens in Excel. A text that starts like a formula gets a ' in front, so it is shown and never run. */
export function sheetCell(value: unknown) {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && /^\s*[=+\-@]|^[\t\r\n]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}
