import { readHtml, type HtmlReading } from "./source-tree";
import type { HtmlSourceDocument } from "./types";

/**
 * One text and its parsed tree. The text is read on first use and only once, so
 * the steps of an edit pass this along instead of the text.
 */
export class HtmlSource {
  private cached: HtmlReading | null = null;

  constructor(readonly text: string) {}

  get reading(): HtmlReading {
    this.cached ??= readHtml(this.text, "data-tid");
    return this.cached;
  }

  /** Lets go of the tree. Another use reads the text again. */
  release(): void {
    this.cached = null;
  }

  get document(): HtmlSourceDocument {
    return this.reading.document;
  }
}

export function toHtmlSource(source: string | HtmlSource): HtmlSource {
  return typeof source === "string" ? new HtmlSource(source) : source;
}
