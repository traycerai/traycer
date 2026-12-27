import type { JsonContent } from "@traycer/protocol/common/registry";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { trimUrlPunctuation } from "@/lib/links/trim-url-punctuation";

/** Outside writers send plain text. Only mark web addresses for display. */
export function externalMessageLinks(doc: JsonContent): JsonContent {
  if (!doc.content || doc.type === "codeBlock") return doc;
  return {
    ...doc,
    content:
      doc.type === "paragraph"
        ? doc.content.flatMap(linkAddresses)
        : doc.content.map(externalMessageLinks),
  };
}

// Typographic quotes and CJK and full-width punctuation can separate
// sentences without a space between the address and the next word.
const WEB_ADDRESS =
  /\bhttps?:\/\/[^\s<>"`\p{Bidi_Control}\p{Pi}\p{Pf}\u3001-\u3003\u3008-\u3011\u3014-\u301f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/giu;

function messageAddress(candidate: string): string {
  // Treat unmatched closers as periods only when locating the end. This
  // trims mixed tails like "].)" in one pass and preserves IPv6 literals.
  let squares = 0;
  let braces = 0;
  const boundary = candidate.replace(/[[\]{}]/gu, (char) => {
    if (char === "[") squares++;
    if (char === "{") braces++;
    if (char === "]") {
      if (squares === 0) return ".";
      squares--;
    }
    if (char === "}") {
      if (braces === 0) return ".";
      braces--;
    }
    return char;
  });
  return candidate.slice(0, trimUrlPunctuation(boundary).length);
}

function linkAddresses(node: JsonContent): JsonContent[] {
  const { text, marks } = node;
  if (
    node.type !== "text" ||
    !text?.includes("://") ||
    marks?.some(({ type }) => type === "code" || type === "link")
  )
    return [node];

  const parts: JsonContent[] = [];
  let cursor = 0;
  for (const match of text.matchAll(WEB_ADDRESS)) {
    const href = messageAddress(match[0]);
    if (!parseHttpUrl(href)) continue;
    if (match.index > cursor) {
      parts.push({ ...node, text: text.slice(cursor, match.index) });
    }
    parts.push({
      ...node,
      text: href,
      marks: [...(marks ?? []), { type: "link", attrs: { href } }],
    });
    cursor = match.index + href.length;
  }
  if (cursor === 0) return [node];
  if (cursor < text.length) parts.push({ ...node, text: text.slice(cursor) });
  return parts;
}
