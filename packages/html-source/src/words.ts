import type { HtmlChild, HtmlElement, SourceRange } from "./types";

/** The text of a page with each run of whitespace as one space. */
export interface PageWords {
  text: string;
  /** Where the text of each element is in `text`. */
  ranges: Map<HtmlElement, SourceRange>;
}

/** What differs from one plain space: another character, or more than one. */
const UNEVEN_SPACE = /[^\S ]\s*| \s+/g;

export function readWords(children: HtmlChild[]): PageWords {
  const pieces: string[] = [];
  const ranges: PageWords["ranges"] = new Map();
  const templates: HtmlElement[] = [];
  let length = 0;
  let endsInSpace = false;
  const readText = (value: string): void => {
    const even = value.replace(UNEVEN_SPACE, " ");
    const piece = endsInSpace && even.startsWith(" ") ? even.slice(1) : even;
    if (piece.length === 0) return;
    pieces.push(piece);
    length += piece.length;
    endsInSpace = piece.endsWith(" ");
  };
  const readElement = (element: HtmlElement): void => {
    const start = length;
    for (const child of element.children) read(child);
    ranges.set(element, { start, end: length });
  };
  const read = (node: HtmlChild): void => {
    if (node.kind === "text") readText(node.value);
    else if (node.kind === "element") {
      if (node.tagName === "template") templates.push(node);
      else readElement(node);
    }
  };
  for (const child of children) read(child);
  // The page doesn't show a template, so no element around it has its text.
  for (const template of templates) readElement(template);
  return { text: pieces.join(""), ranges };
}
