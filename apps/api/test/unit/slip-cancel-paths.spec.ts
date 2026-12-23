import { readFileSync, readdirSync } from 'fs';
import { join, relative } from 'path';

/**
 * A slip that is cancelled gives its part of the trip's freight back to the others (cancelSlipsTx). A path
 * that writes the status itself leaves freight to pay for a vehicle that never went, so there may be none.
 */
const SRC = join(__dirname, '../../src');
const HOME = 'modules/dispatch/cancel-slips.ts';
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith('.ts') ? [join(dir, entry.name)] : []));

/** The whole call from its opening bracket to the matching one. */
function call(text: string, from: number): string {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === '(') depth += 1;
    if (text[at] === ')' && (depth -= 1) === 0) return text.slice(from, at + 1);
  }
  return text.slice(from);
}
export function slipsCancelledIn(text: string): string[] {
  const written = Array.from(text.matchAll(/dispatchChallan\s*(?:as any\))?\s*\.\s*(?:update|updateMany|upsert|create|createMany)\s*(?=\()/g)).map((match) => call(text, match.index! + match[0].length)).flatMap((code) => {
    const data = code.slice(Math.max(0, code.search(/\b(data|update|create)\b\s*[:,}]/)));
    // Cancelled by name, or a status that is worked out and so could be cancelled.
    return Array.from(data.matchAll(/\bstatus\b\s*(?::\s*([^,}\n]+))?/g)).map((found) => (found[1] || 'status').trim()).filter((value) => !/^'(?!cancelled')[a-z_]+'$/.test(value));
  });
  const raw = Array.from(text.matchAll(/UPDATE\s+"DispatchChallan"[\s\S]{0,400}?"status"/g)).map(() => 'raw SQL');
  return [...written, ...raw];
}

describe('cancelling a slip', () => {
  it('is written in one place only', () => {
    const found = files(SRC).map((file) => ({ file: relative(SRC, file), cancels: slipsCancelledIn(readFileSync(file, 'utf8')) })).filter((row) => row.cancels.length);
    expect(found.map((row) => row.file)).toEqual([HOME]);
  });

  it('this check sees each way it could be written', () => {
    expect(slipsCancelledIn(`tx.dispatchChallan.updateMany({ where: { id, status: 'pending' }, data: { status: 'cancelled' } })`)).toHaveLength(1);
    expect(slipsCancelledIn(`tx.dispatchChallan.update({\n where: { id },\n data: {\n remarks: say(a, b), status: 'cancelled',\n } })`)).toHaveLength(1);
    expect(slipsCancelledIn(`tx.dispatchChallan.update({ where: { id }, data: { status } })`)).toHaveLength(1);
    expect(slipsCancelledIn(`tx.dispatchChallan.update({ where: { id }, data: { status: next } })`)).toHaveLength(1);
    expect(slipsCancelledIn('tx.$executeRaw`UPDATE "DispatchChallan" SET "status" = ${x}`')).toHaveLength(1);
    expect(slipsCancelledIn(`tx.dispatchChallan.update({ where: { id, status: 'cancelled' }, data: { status: 'delivered' } })`)).toEqual([]);
  });
});
