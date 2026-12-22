import { buildSchema, parse, specifiedRules, validate } from 'graphql';
import { graphqlLimitRule, graphqlMaxTokens } from '../../src/modules/common/graphql-limits';

/** One short request must never keep the API busy, however its fragments are nested. */
const schema = buildSchema('type Query { a: Query b: Int }');
const check = (query: string) => {
  const started = process.hrtime.bigint();
  let errors: string[];
  try { errors = validate(schema, parse(query, { maxTokens: graphqlMaxTokens() }), [...specifiedRules, graphqlLimitRule]).map((e) => e.message); }
  catch (error: any) { errors = [error.message]; }
  return { errors, ms: Number(process.hrtime.bigint() - started) / 1e6 };
};
const chain = (n: number, body: (i: number) => string) => `{ ...F0 } ${Array.from({ length: n }, (_, i) => `fragment F${i} on Query { ${body(i)} }`).join(' ')} fragment F${n} on Query { b }`;

describe('graphql request limits', () => {
  it('refuses fragments that double at every step, quickly', () => {
    for (const query of [chain(60, (i) => `...F${i + 1} ...F${i + 1}`), chain(60, (i) => `x${i}: a { ...F${i + 1} } y${i}: a { ...F${i + 1} }`)]) {
      const result = check(query);
      expect(result.errors.join(' ')).toMatch(/too much at once|nested too deeply/);
      expect(result.ms).toBeLessThan(500);
    }
  });
  it('refuses a very long request while reading it', () => {
    const result = check(`{ ${'b '.repeat(500000)} }`);
    expect(result.errors[0]).toMatch(/more tha[nt] 1500 tokens/);
    expect(result.ms).toBeLessThan(500);
  });
  it('still counts depth, repeated fragments and cycles correctly', () => {
    expect(check(`{ ${'a { '.repeat(15)} b ${'} '.repeat(15)} }`).errors.join(' ')).toMatch(/nested too deeply \(16 levels, limit 14\)/);
    expect(check('{ ...A } fragment A on Query { a { ...B } } fragment B on Query { a { ...A } }').errors.join(' ')).toMatch(/within itself/);
    expect(check('{ one: a { ...F } two: a { ...F } } fragment F on Query { b a { b } }').errors).toEqual([]);
  });
});
