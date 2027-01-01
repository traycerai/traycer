import { toHtmlSource, type HtmlSource } from "./html-source";
import { locateElement } from "./source";

export type CommentAnchorQuery =
  | { kind: "artifact" }
  | { kind: "element"; elementId: string }
  | { kind: "text"; elementId: string; quotedText: string };

/**
 * Anchors follow the element and quote, never the offsets of an older edit.
 * `unavailable` for a text whose tree is too large to look in.
 * Pass an `HtmlSource` for several anchors in one text: it is read once.
 */
export function commentAnchorStatus(
  source: string | HtmlSource,
  anchor: CommentAnchorQuery,
): "present" | "missing" | "unavailable" {
  if (anchor.kind === "artifact") return "present";
  try {
    const html = toHtmlSource(source);
    if (html.tooLarge) return "unavailable";
    // locateElement refuses duplicate/reconstructed ids.
    const located = locateElement(html, {
      kind: "tid",
      tid: anchor.elementId,
    });
    if (!located.ok) return "missing";
    if (anchor.kind === "element") return "present";
    const quote = anchor.quotedText.replace(/\s+/g, " ").trim();
    return quote && html.wordsOf(located.element).includes(quote)
      ? "present"
      : "missing";
  } catch {
    return "missing";
  }
}
