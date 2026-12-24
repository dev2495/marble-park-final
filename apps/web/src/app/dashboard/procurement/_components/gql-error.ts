import { serverMessage } from "@/lib/server-errors";

/** The message the API sent (first GraphQL error), else the network or JS message. */
export function gqlErrorMessage(error: any): string {
  return String(serverMessage(error, "Something went wrong. Please try again.")).replace(/^GraphQL error:\s*/i, "");
}
