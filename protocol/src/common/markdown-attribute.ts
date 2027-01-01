import type { Token } from "markdown-it";

/** Keep the text representation used in transcripts and connector messages.
 * markdown-it also stores numeric attributes such as ordered list starts. */
export function markdownAttribute(
  token: Pick<Token, "attrGet">,
  name: string,
): string | null {
  const value = token.attrGet(name);
  return value === null ? null : String(value);
}
