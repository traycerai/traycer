import type { Element, Root, Text } from "hast";
import { SKIP, visit } from "unist-util-visit";

/**
 * A bare `http(s)` URL whose host is a bracketed IPv6 literal, such as
 * `http://[::]:5173/`. GFM's autolink literal accepts only a domain after the
 * scheme, so these stay plain text; a server listening on every IPv6 address
 * prints exactly this shape.
 */
const BRACKETED_HOST_URL =
  /\bhttps?:\/\/\[[0-9a-f.]*:[0-9a-f:.]*(?:%25[0-9a-z._~-]+)?\](?::\d{1,5})?(?:[/?#][^\s<>"]*)?/gi;

/**
 * The bracketed host of a written link (`<http://[::1]/>`, `[x](http://[::1]/)`)
 * as the markdown parser hands it on: with `[` and `]` percent-encoded, which
 * no longer parses as a host.
 */
const ENCODED_BRACKETED_HOST = /^(https?:\/\/)%5B([0-9a-f:.]+)%5D/i;

/** The characters GFM leaves off the end of an autolink literal. */
const TRAILING_PUNCTUATION = "?!.,:;*_~'\"";

/** Elements whose text is never linked: an existing link, and code. */
const SKIPPED_TAGS = new Set(["a", "code", "pre"]);

/**
 * Links each bare `http(s)://[ipv6]…` in a message's text, as GFM links a bare
 * URL with a domain, and gives a written link to such a host its brackets back.
 * Code and existing links keep their text as written.
 */
export function rehypeBracketedHostLinks() {
  return (tree: Root) => {
    visit(tree, (node, index, parent) => {
      if (node.type === "element" && SKIPPED_TAGS.has(node.tagName)) {
        const href = node.properties.href;
        if (node.tagName === "a" && typeof href === "string") {
          node.properties.href = href.replace(ENCODED_BRACKETED_HOST, "$1[$2]");
        }
        return SKIP;
      }
      if (node.type !== "text" || parent === undefined || index === undefined) {
        return;
      }
      const parts = splitBracketedHostUrls(node.value);
      if (parts === null) return;
      parent.children.splice(index, 1, ...parts);
      return index + parts.length;
    });
    return tree;
  };
}

function splitBracketedHostUrls(value: string): Array<Text | Element> | null {
  if (!value.includes("://[")) return null;
  const nodes: Array<Text | Element> = [];
  let cursor = 0;
  for (const match of value.matchAll(BRACKETED_HOST_URL)) {
    const url = trimTrailing(match[0]);
    if (!isBracketedHostUrl(url)) continue;
    const start = match.index;
    if (start > cursor) {
      nodes.push({ type: "text", value: value.slice(cursor, start) });
    }
    nodes.push({
      type: "element",
      tagName: "a",
      properties: { href: url },
      children: [{ type: "text", value: url }],
    });
    cursor = start + url.length;
  }
  if (nodes.length === 0) return null;
  if (cursor < value.length) {
    nodes.push({ type: "text", value: value.slice(cursor) });
  }
  return nodes;
}

/**
 * GFM's rule for where a literal ends: trailing punctuation belongs to the
 * sentence, and so does a `)` the URL did not open. Each step looks at one
 * character, so a tail of any length is trimmed in one pass.
 */
function trimTrailing(candidate: string): string {
  // `(` minus `)` before `end`: below zero, the `)` at `end - 1` is one the
  // URL did not open.
  let depth = 0;
  for (const char of candidate) {
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
  }
  let end = candidate.length;
  for (;;) {
    const last = candidate.charAt(end - 1);
    if (last !== "" && TRAILING_PUNCTUATION.includes(last)) {
      end -= 1;
    } else if (last === ")" && depth < 0) {
      end -= 1;
      depth += 1;
    } else {
      return candidate.slice(0, end);
    }
  }
}

/** The match parses as a URL, and its host is the bracketed literal. */
function isBracketedHostUrl(url: string): boolean {
  try {
    return new URL(url).hostname.startsWith("[");
  } catch {
    return false;
  }
}
