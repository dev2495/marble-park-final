import { GraphQLError, Kind } from 'graphql';
import type { FragmentDefinitionNode, SelectionSetNode, ValidationContext } from 'graphql';

/**
 * The longest request text the API reads, in words and symbols. The largest screen sends about
 * 170, so this only stops requests built to keep the server busy. Checked while reading, before
 * anything else runs. Can be raised with GRAPHQL_MAX_TOKENS.
 */
export const graphqlMaxTokens = () => Number(process.env.GRAPHQL_MAX_TOKENS || 1500);

type Size = { depth: number; cost: number };

/**
 * Query size limits so one request cannot stall the API.
 *  - depth: how many levels of nested fields (screens use well under 10)
 *  - cost: number of fields asked for in total, fragments counted each time used
 * Introspection is skipped so schema tools keep working in development.
 * Limits can be raised with GRAPHQL_MAX_DEPTH and GRAPHQL_MAX_COST.
 *
 * Each fragment is measured once and its size reused, so the work grows with the length of the
 * request, not with how often its fragments repeat (a short request of nested fragments used to
 * double the work with every fragment and freeze the API, Dec 2026).
 */
export function graphqlLimitRule(context: ValidationContext) {
  const maxDepth = Number(process.env.GRAPHQL_MAX_DEPTH || 14);
  const maxCost = Number(process.env.GRAPHQL_MAX_COST || 2500);
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const def of context.getDocument().definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) fragments.set(def.name.value, def);
  }
  const measured = new Map<string, Size>();
  const open = new Set<string>();

  /** Levels below this point, and fields in total. */
  function measure(selectionSet: SelectionSetNode | undefined): Size {
    const size: Size = { depth: 0, cost: 0 };
    for (const selection of selectionSet?.selections || []) {
      let inner: Size;
      if (selection.kind === Kind.FIELD) {
        if (selection.name.value.startsWith('__')) continue;
        const below = measure(selection.selectionSet);
        inner = { depth: below.depth + 1, cost: below.cost + 1 };
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        inner = measure(selection.selectionSet);
      } else {
        inner = measureFragment(selection.name.value);
      }
      size.depth = Math.max(size.depth, inner.depth);
      size.cost += inner.cost;
    }
    return size;
  }

  function measureFragment(name: string): Size {
    const known = measured.get(name);
    if (known) return known;
    const fragment = fragments.get(name);
    if (!fragment || open.has(name)) return { depth: 0, cost: 0 }; // unknown names and cycles are reported by the standard rules
    open.add(name);
    const size = measure(fragment.selectionSet);
    open.delete(name);
    measured.set(name, size);
    return size;
  }

  return {
    OperationDefinition(node: any) {
      const result = measure(node.selectionSet);
      if (result.depth > maxDepth) {
        context.reportError(new GraphQLError(`This request is nested too deeply (${result.depth} levels, limit ${maxDepth}).`, { nodes: [node] }));
      } else if (result.cost > maxCost) {
        context.reportError(new GraphQLError(`This request asks for too much at once (${result.cost} fields, limit ${maxCost}).`, { nodes: [node] }));
      }
    },
  };
}

/** Names of the queries and mutations a request runs, fragments included. */
export function rootFields(document: { definitions: readonly any[] }, operation: { selectionSet: SelectionSetNode }): string[] {
  const fragments = new Map<string, FragmentDefinitionNode>(document.definitions.filter((def) => def.kind === Kind.FRAGMENT_DEFINITION).map((def) => [def.name.value, def]));
  const names = new Set<string>();
  const seen = new Set<string>();
  const read = (set: SelectionSetNode) => {
    for (const selection of set.selections) {
      if (selection.kind === Kind.FIELD) names.add(selection.name.value);
      else if (selection.kind === Kind.INLINE_FRAGMENT) read(selection.selectionSet);
      else if (!seen.has(selection.name.value)) {
        seen.add(selection.name.value);
        const fragment = fragments.get(selection.name.value);
        if (fragment) read(fragment.selectionSet);
      }
    }
  };
  read(operation.selectionSet);
  return Array.from(names);
}
