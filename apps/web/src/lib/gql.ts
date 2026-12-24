import { gql as parse, type TypedDocumentNode } from '@apollo/client';

/**
 * The pages read replies without generated types. Apollo 4 calls such data "unknown", so this one place
 * says "any". scripts/check-web-gql.mjs checks every gql`...` against the API's schema instead.
 */
export const gql = parse as (strings: TemplateStringsArray, ...values: any[]) => TypedDocumentNode<any, any>;
