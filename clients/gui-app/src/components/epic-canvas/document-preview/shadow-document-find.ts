/**
 * In-document search for shadow-DOM document viewers (Word and PowerPoint),
 * painted with the CSS Custom Highlight API (the same mechanism as
 * `lib/find-engine`, with per-viewer highlight ownership so searches never
 * repaint each other).
 *
 * Unlike `FindEngine`, matches may SPAN text nodes. Office documents split a
 * paragraph into runs at every formatting or revision boundary - "Hel" +
 * "lo world" is an ordinary paragraph, not an edge case - and both renderers
 * emit each run as its own `<span>`, so a per-node search would miss most
 * phrases. The engine flattens each block's text nodes into one string,
 * searches that, and maps hits back onto the nodes they cover. Blocks
 * (paragraphs, table cells) are separated by a newline so a phrase never
 * matches across a paragraph boundary.
 */
import { findTextMatches } from "@traycer/protocol/common/find-text";
import type { SearchablePage } from "@/components/epic-canvas/tile-find/page-find-adapter";
import {
  PAPER_HIGHLIGHT,
  RangeHighlighter,
} from "@/lib/find-engine/range-highlighter";
import type { PageFindReport } from "@/lib/sandbox/page-find-prelude";

/** Selector for the elements whose text is searched as one unit. */
const BLOCK_SELECTOR = "p, td, th, li, h1, h2, h3, h4, h5, h6";

export interface ShadowDocumentFindResult {
  readonly current: number;
  readonly total: number;
}

/** One text node's place in the flattened text: its first character's offset. */
interface TextSegment {
  readonly node: Text;
  readonly start: number;
}

interface FlattenedText {
  readonly text: string;
  readonly segments: readonly TextSegment[];
}

function flattenText(root: Node): FlattenedText {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      if (parent === null) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName;
      if (tag === "STYLE" || tag === "SCRIPT") return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const parts: string[] = [];
  const segments: TextSegment[] = [];
  let offset = 0;
  let hasPreviousBlock = false;
  let previousBlock: Element | null = null;
  let node = walker.nextNode();
  while (node !== null) {
    const textNode = node as Text;
    const block = textNode.parentElement?.closest(BLOCK_SELECTOR) ?? null;
    if (hasPreviousBlock && block !== previousBlock) {
      parts.push("\n");
      offset += 1;
    }
    hasPreviousBlock = true;
    previousBlock = block;
    segments.push({ node: textNode, start: offset });
    parts.push(textNode.data);
    offset += textNode.data.length;
    node = walker.nextNode();
  }
  return { text: parts.join(""), segments };
}

/** The segment containing `offset` - the last one starting at or before it. */
function segmentAt(
  segments: readonly TextSegment[],
  offset: number,
): TextSegment {
  let low = 0;
  let high = segments.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (segments[mid].start <= offset) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return segments[low];
}

function rangeFor(
  segments: readonly TextSegment[],
  start: number,
  end: number,
): Range {
  const startSegment = segmentAt(segments, start);
  const endSegment = segmentAt(segments, end);
  const range = new Range();
  range.setStart(startSegment.node, start - startSegment.start);
  range.setEnd(endSegment.node, end - endSegment.start);
  return range;
}

export class ShadowDocumentFindEngine {
  private readonly root: HTMLElement;
  private ranges: Range[] = [];
  private activeIndex = 0;
  private readonly highlighter = new RangeHighlighter(PAPER_HIGHLIGHT);

  constructor(root: HTMLElement) {
    this.root = root;
  }

  /** Re-scans the document for `query` and paints; returns the match count. */
  search(query: string, matchCase: boolean): number {
    this.highlighter.clear();
    this.ranges = [];
    this.activeIndex = 0;
    if (query.length === 0) return 0;

    const { text, segments } = flattenText(this.root);
    if (segments.length === 0) return 0;
    for (const match of findTextMatches(text, query, matchCase)) {
      this.ranges.push(
        rangeFor(segments, match.offset, match.offset + match.length),
      );
    }
    this.paint();
    return this.ranges.length;
  }

  next(): void {
    if (this.ranges.length === 0) return;
    this.activeIndex = (this.activeIndex + 1) % this.ranges.length;
    this.paint();
  }

  previous(): void {
    if (this.ranges.length === 0) return;
    this.activeIndex =
      (this.activeIndex - 1 + this.ranges.length) % this.ranges.length;
    this.paint();
  }

  result(): ShadowDocumentFindResult | null {
    if (this.ranges.length === 0) return null;
    return { current: this.activeIndex + 1, total: this.ranges.length };
  }

  scrollActiveIntoView(): void {
    if (this.ranges.length === 0) return;
    const range = this.ranges[this.activeIndex];
    range.startContainer.parentElement?.scrollIntoView({
      block: "center",
      inline: "nearest",
    });
  }

  dispose(): void {
    this.highlighter.dispose();
    this.ranges = [];
  }

  private paint(): void {
    this.highlighter.paint(this.root, this.ranges, this.activeIndex);
  }
}

/** Has the engine answer the tile's find bar the way a served page does. */
export function searchableShadowDocument(
  engine: ShadowDocumentFindEngine,
): SearchablePage {
  let requestId = 0;
  let report: ((position: PageFindReport) => void) | null = null;
  return {
    find: (command) => {
      if (command.kind === "clear") {
        engine.search("", false);
        return;
      }
      if (command.kind === "search") {
        requestId = command.requestId;
        engine.search(command.query, command.matchCase);
      } else if (command.direction === 1) {
        engine.next();
      } else {
        engine.previous();
      }
      engine.scrollActiveIntoView();
      const { current, total } = engine.result() ?? { current: 0, total: 0 };
      report?.({ current, total, requestId, shownAt: null });
    },
    onFindReport: (listener) => {
      report = listener;
      return () => {
        report = null;
      };
    },
  };
}
