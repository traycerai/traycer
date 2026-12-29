import { PAGE_TEXT_RULES, type TextPiece } from "./passages";
import type { HtmlChild, HtmlTextNode } from "./types";

export interface PageTextPiece extends TextPiece {
  readonly node: HtmlTextNode;
  /** Where it starts in all the text that is read. */
  readonly start: number;
}

const OUTSIDE = new Set(PAGE_TEXT_RULES.outside);
const LINES = new Set(PAGE_TEXT_RULES.lines);

/**
 * The running text under a node of a page's file, as `textPiecesIn` reads it of
 * the page on show.
 */
export function* pageText({
  children,
}: {
  readonly children: readonly HtmlChild[];
}): Generator<PageTextPiece> {
  let start = 0;
  let onNewLine = true;
  const open = [{ nodes: children, next: 0, isLine: false }];
  for (let parent = open.at(-1); parent; parent = open.at(-1)) {
    if (parent.next === parent.nodes.length) {
      if (parent.isLine) onNewLine = true;
      open.pop();
      continue;
    }
    const node = parent.nodes[parent.next];
    parent.next += 1;
    if (node.kind === "text") {
      const text = node.value;
      yield { text, onNewLine, node, start };
      start += text.length;
      onNewLine = false;
    } else if (node.kind === "element" && !OUTSIDE.has(node.tagName)) {
      const isLine = LINES.has(node.tagName);
      if (isLine) onNewLine = true;
      open.push({ nodes: node.children, next: 0, isLine });
    }
  }
}
