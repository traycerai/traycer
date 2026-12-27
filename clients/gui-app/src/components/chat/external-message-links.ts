import type { JsonContent } from "@traycer/protocol/common/registry";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { trimUrlPunctuation } from "@/lib/links/trim-url-punctuation";

/** Outside writers send plain text. Only mark web addresses for display. */
export function externalMessageLinks(doc: JsonContent): JsonContent {
  if (!doc.content) return doc;
  return {
    ...doc,
    content: doc.content.map((block) =>
      block.type === "paragraph" && block.content
        ? { ...block, content: block.content.flatMap(linkAddresses) }
        : block,
    ),
  };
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
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"]+/giu)) {
    const href = trimUrlPunctuation(match[0]);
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
