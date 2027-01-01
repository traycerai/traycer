import { readHtml, type HtmlReading } from "./source-tree";
import type { HtmlElement, HtmlSourceDocument } from "./types";
import { readWords, type PageWords } from "./words";

/**
 * One text and its parsed tree. The text is read on first use and only once, so
 * the steps of an edit pass this along instead of the text.
 */
export class HtmlSource {
  private cached: HtmlReading | null = null;
  private byTid: Map<string, HtmlElement[]> | null = null;
  private words: PageWords | null = null;

  constructor(readonly text: string) {}

  get reading(): HtmlReading {
    this.cached ??= readHtml(this.text, "data-tid");
    return this.cached;
  }

  /** Lets go of the tree. Another use reads the text again. */
  release(): void {
    this.cached = null;
    this.byTid = null;
    this.words = null;
  }

  /** Whether the text has too large a tree. The document is empty then. */
  get tooLarge(): boolean {
    return this.reading.tooLarge;
  }

  get document(): HtmlSourceDocument {
    return this.reading.document;
  }

  /** Every element with an id, in source order. */
  elementsWithTid(tid: string): HtmlElement[] {
    this.byTid ??= groupByTid(this.document.elements);
    return this.byTid.get(tid) ?? [];
  }

  /**
   * The text of an element of this tree, with each run of whitespace as one
   * space. One at its start or end can be missing.
   */
  wordsOf(element: HtmlElement): string {
    this.words ??= readWords(this.document.children);
    const range = this.words.ranges.get(element);
    return range ? this.words.text.slice(range.start, range.end) : "";
  }
}

function groupByTid(elements: HtmlElement[]): Map<string, HtmlElement[]> {
  const byTid = new Map<string, HtmlElement[]>();
  for (const element of elements) {
    const tid = element.effectiveTid;
    if (tid === null) continue;
    const others = byTid.get(tid);
    if (others) others.push(element);
    else byTid.set(tid, [element]);
  }
  return byTid;
}

export function toHtmlSource(source: string | HtmlSource): HtmlSource {
  return typeof source === "string" ? new HtmlSource(source) : source;
}
