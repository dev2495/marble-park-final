/** The message the API sent (first GraphQL error), else the network or JS message. */
export function gqlErrorMessage(error: any): string {
  const first = error?.graphQLErrors?.[0]?.message || error?.cause?.result?.errors?.[0]?.message;
  return String(first || error?.message || "Something went wrong. Please try again.").replace(/^GraphQL error:\s*/i, "");
}
