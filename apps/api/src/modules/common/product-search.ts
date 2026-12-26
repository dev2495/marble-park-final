// How a product search box is read, the same wherever staff pick a product.
// "onyx sky carving" finds "Onyx Sky · 1200 x 600 mm · CARVING": every word must be somewhere on the
// product, in any order. What was typed as one phrase still comes first.
const ci = (value: string) => ({ contains: value, mode: 'insensitive' as const });
const SIZE = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/;
/** "600x1200", "600 X 1200 mm" and "600×1200mm" standing on their own, not inside a code such as T-0589-1200X600-2PC. */
const TYPED_SIZE = /(?<![\p{L}\p{N}.-])(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)(?:\s*mm)?(?![\p{L}\p{N}-])/giu;
const MAX_WORDS = 12;

/** The words that count, with a size kept together ("1200x600"). A lone "x" and loose dots, commas or dashes do not count. */
export function productWords(query: unknown): string[] {
  const words = String(query ?? '').replace(TYPED_SIZE, ' $1x$2 ').split(/\s+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((word) => word && !/^x$/i.test(word));
  const seen = new Set<string>();
  return words.filter((word) => !seen.has(word.toLowerCase()) && seen.add(word.toLowerCase()));
}

const onProduct = (word: string): any[] => [
  { name: ci(word) }, { sku: ci(word) }, { internalCode: ci(word) }, { brand: ci(word) },
  { finish: ci(word) }, { dimensions: ci(word) }, { category: ci(word) },
  { aliases: { some: { normalizedValue: { contains: word.toUpperCase() }, status: 'active' } } },
];

/** The size field starts with the size, spaced or not and either side first; 60x60 is not 60x600, and 600x600 is not 1200 x 600. */
const ofSize = (word: string, a: string, b: string): any[] => [
  ...[`${a}x${b}`, `${a} x ${b}`, `${b}x${a}`, `${b} x ${a}`].flatMap((size) => [
    { dimensions: { equals: size, mode: 'insensitive' } }, { dimensions: { startsWith: `${size} `, mode: 'insensitive' } }, { dimensions: { startsWith: `${size}mm`, mode: 'insensitive' } },
  ]),
  // Fittings without a size of their own may have it in the name.
  { AND: [{ dimensions: '' }, { OR: onProduct(word) }] },
];

/** Every word somewhere on the product. Null when that says nothing more than the phrase itself, or is too long to be words. */
export function productWordsWhere(query: unknown): any | null {
  const words = productWords(query);
  if (!words.length || words.length > MAX_WORDS) return null;
  if (words.length === 1 && !SIZE.test(words[0]) && words[0] === String(query ?? '').trim()) return null;
  return { AND: words.map((word) => { const size = SIZE.exec(word); return { OR: size ? ofSize(word, size[1], size[2]) : onProduct(word) }; }) };
}

/** Products matching the typed phrase in their usual order, then those that only have all the words. */
export async function findProducts(
  find: (args: { where: any; skip: number; take: number }) => Promise<any[]>, count: (where: any) => Promise<number>,
  search: { base: any; phrase: any[]; query: unknown; skip?: number; take: number },
) {
  const skip = search.skip || 0;
  const phrase = { AND: [search.base, { OR: search.phrase }] };
  const first = await find({ where: phrase, skip, take: search.take });
  const words = productWordsWhere(search.query);
  if (!words || first.length >= search.take) return first;
  const before = first.length || !skip ? skip + first.length : await count(phrase);
  // An empty code is NULL, and NOT (… OR NULL) would drop the row, so it is said in full.
  const written = search.phrase.map((part) => (part.internalCode ? { AND: [{ internalCode: { not: null } }, part] } : part));
  const rest = await find({ where: { AND: [search.base, words, { NOT: { OR: written } }] }, skip: Math.max(0, skip - before), take: search.take - first.length });
  return [...first, ...rest];
}
