import { findTextMatches } from "@traycer/protocol/common/find-text";
import { searchableLine, searchableLineOffsets } from "./searchable-text";

/** Holds no words a reader sees, so the line it stands in runs on past it. */
const PASSED_OVER_SELECTOR = [
  "script",
  "style",
  "noscript",
  // Icons. A diagram's labels are reached through its block's visible region
  // instead, so that a hit in the diagram's source is painted once.
  "svg",
  "title",
  "[hidden]",
  "[data-slot='collapsible-content'][data-state='closed']",
  ".sr-only",
  "[aria-hidden='true']",
].join(",");

/** Holds words find leaves out. They are never lit, and end the line. */
const LEFT_OUT_SELECTOR = [
  "[data-find-skip]",
  "input",
  "textarea",
  "select",
  "button:not([data-find-include='true'])",
].join(",");

/** One text node's share of a line. */
interface LinePiece {
  readonly node: Text;
  readonly from: number;
  readonly to: number;
  /** Where in the line it begins. */
  readonly at: number;
}

/**
 * Every match of `query` drawn under `root`, in the order drawn. Lines are
 * read as `searchable-text.ts` describes them, so the nth match here is the
 * nth match of the text find counted for `root`.
 */
export function drawnTextMatches(
  root: HTMLElement,
  query: string,
  matchCase: boolean,
): ReadonlyArray<Range> {
  if (root.closest(`${PASSED_OVER_SELECTOR},${LEFT_OUT_SELECTOR}`) !== null) {
    return [];
  }
  const reader = new DrawnTextReader(query, matchCase);
  reader.read(root, getComputedStyle(root));
  reader.endLine();
  return reader.matches;
}

class DrawnTextReader {
  readonly matches: Range[] = [];
  private pieces: LinePiece[] = [];
  private line = "";

  constructor(
    private readonly query: string,
    private readonly matchCase: boolean,
  ) {}

  read(element: Element, style: CSSStyleDeclaration): void {
    const keepsLineBreaks = /^(?:pre|break-spaces)/.test(style.whiteSpace);
    // A chip lays out its icon and its label as boxes, and is still one word
    // of the sentence it stands in.
    const isChip = style.display === "inline-flex";
    for (const child of element.childNodes) {
      if (child instanceof Text) {
        if (keepsLineBreaks) this.addLines(child);
        else this.add(child, 0, child.data.length);
      } else if (child instanceof Element) {
        this.readChild(child, isChip);
      }
    }
  }

  endLine(): void {
    this.findInLine();
    this.pieces = [];
    this.line = "";
  }

  private readChild(child: Element, isPartOfChip: boolean): void {
    if (child.matches(PASSED_OVER_SELECTOR)) return;
    if (child.matches(LEFT_OUT_SELECTOR)) {
      this.endLine();
      return;
    }
    if (child.tagName === "BR") {
      this.line += " ";
      return;
    }
    const style = getComputedStyle(child);
    if (style.display === "none") return;
    const ownLine =
      !isPartOfChip && !/^(?:inline|contents|ruby)/.test(style.display);
    if (ownLine) this.endLine();
    this.read(child, style);
    if (ownLine) this.endLine();
  }

  private add(node: Text, from: number, to: number): void {
    if (from === to) return;
    this.pieces.push({ node, from, to, at: this.line.length });
    this.line += node.data.slice(from, to);
  }

  private addLines(node: Text): void {
    let from = 0;
    for (const lineBreak of node.data.matchAll(/\r\n?|\n/g)) {
      this.add(node, from, lineBreak.index);
      this.endLine();
      from = lineBreak.index + lineBreak[0].length;
    }
    this.add(node, from, node.data.length);
  }

  private findInLine(): void {
    if (this.pieces.length === 0) return;
    const found = findTextMatches(
      searchableLine(this.line),
      this.query,
      this.matchCase,
    );
    if (found.length === 0) return;
    const offsets = searchableLineOffsets(this.line);
    for (const { offset, length } of found) {
      const start = this.positionOf(offsets[offset]);
      const last = this.positionOf(offsets[offset + length - 1]);
      const range = new Range();
      range.setStart(start.node, start.offset);
      range.setEnd(last.node, Math.min(last.offset + 1, last.node.length));
      this.matches.push(range);
    }
  }

  /** Where the line's character `at` is drawn. */
  private positionOf(at: number): {
    readonly node: Text;
    readonly offset: number;
  } {
    const piece =
      this.pieces.findLast((candidate) => candidate.at <= at) ?? this.pieces[0];
    // The space a `<br>` reads as is in no text node: it is the end of the
    // text before it.
    return {
      node: piece.node,
      offset: Math.min(piece.from + (at - piece.at), piece.to),
    };
  }
}
