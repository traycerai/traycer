import { announceChatTimelineReveal } from "@/components/chat/chat-timeline-follow-latch";
import {
  FIND_BLOCK_ATTR,
  FIND_HIT_ATTR,
  FIND_MIRROR_ATTR,
  FIND_VISIBLE_ATTR,
  type FindBlockHit,
} from "@/lib/find-engine/find-blocks";
import { drawnTextMatches } from "@/lib/find-engine/drawn-text-lines";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import {
  getHighlights,
  RangeHighlighter,
} from "@/lib/find-engine/range-highlighter";

// Inside a block's visible region the drawing itself is the text worth
// painting, buttons and svg included; what a drawing embeds but never shows
// (its own styles, accessible names) still is not.
const SKIPPED_VISIBLE_ANCESTOR_SELECTOR = [
  "script",
  "style",
  "title",
  "desc",
  "[hidden]",
  "[aria-hidden='true']",
  `[${FIND_MIRROR_ATTR}]`,
].join(",");

// Resolve a mounted find-unit anchor by scanning `[data-chat-find-unit]`
// descendants and comparing the parsed dataset value, rather than interpolating
// the unit id into a `[data-chat-find-unit="..."]` selector. Unit ids embed
// persisted message/segment ids behind a plain `string` boundary, so a quote,
// backslash, or bracket in an otherwise valid id would break (or mis-target) a
// raw attribute-selector lookup in the virtualized list. `dataset` comparison is
// selector-safe and avoids `CSS.escape`, which jsdom does not implement.
export function queryMountedChatFindUnit(
  messageRoot: ParentNode,
  unitId: string,
): HTMLElement | null {
  for (const element of messageRoot.querySelectorAll<HTMLElement>(
    "[data-chat-find-unit]",
  )) {
    if (element.dataset.chatFindUnit === unitId) return element;
  }
  return null;
}

/**
 * Resolve a mounted transcript row by comparing `dataset.messageId`, not an
 * attribute selector: persisted ids can carry quotes/brackets that would
 * break interpolation, and jsdom does not implement `CSS.escape`.
 */
export function queryMountedChatMessageRoot(
  scroller: ParentNode,
  messageId: string,
): HTMLElement | null {
  for (const row of scroller.querySelectorAll<HTMLElement>(
    "[data-message-id]",
  )) {
    if (row.dataset.messageId === messageId) return row;
  }
  return null;
}

/** Resolve the mounted list item for one part, using selector-safe comparison. */
export function queryMountedChatRowRoot(
  scroller: ParentNode,
  rowKey: string,
): HTMLElement | null {
  for (const row of scroller.querySelectorAll<HTMLElement>("[data-row-key]")) {
    if (row.dataset.rowKey === rowKey) return row;
  }
  return null;
}

/**
 * Every mounted list item of one message, in document order.
 *
 * A long assistant turn is drawn as several list items, and the list mounts
 * only the ones on screen - so anything searching INSIDE a message (a find
 * unit, a block to centre) has to look across all of them. The singular form
 * above answers a different question, "is this message on screen at all", for
 * which the first item is a complete answer.
 */
export function queryMountedChatMessageRoots(
  scroller: ParentNode,
  messageId: string,
): readonly HTMLElement[] {
  const roots: HTMLElement[] = [];
  for (const row of scroller.querySelectorAll<HTMLElement>(
    "[data-message-id]",
  )) {
    if (row.dataset.messageId === messageId) roots.push(row);
  }
  return roots;
}

/** The topmost message any of which shows in `scroller`. */
export function queryTopVisibleChatMessage(
  scroller: HTMLElement | null,
): string | null {
  if (scroller === null) return null;
  const viewTop = scroller.getBoundingClientRect().top;
  // The list does not keep its rows in reading order.
  let topmost: { readonly id: string; readonly top: number } | null = null;
  for (const row of scroller.querySelectorAll<HTMLElement>(
    "[data-message-id]",
  )) {
    const { top, bottom } = row.getBoundingClientRect();
    const id = row.dataset.messageId;
    if (id === undefined || bottom <= viewTop) continue;
    if (topmost === null || top < topmost.top) topmost = { id, top };
  }
  return topmost?.id ?? null;
}

export function queryMountedChatBlock(
  root: ParentNode,
  blockId: string,
): HTMLElement | null {
  for (const element of root.querySelectorAll<HTMLElement>("[data-block-id]")) {
    if (element.dataset.blockId === blockId) return element;
  }
  return null;
}

/**
 * Paints one chat find unit. Fence matches are counted on source, exactly like
 * ordinary code fences. Their block is the active target; visible diagram
 * labels are supplementary highlights, never mapped to source ordinals.
 */
export class ChatFindHighlighter {
  private readonly highlighter = new RangeHighlighter();
  private markedBlocks: HTMLElement[] = [];
  private wholeLines: ReadonlyArray<HTMLElement> = [];
  private lastNavigatedBlock: HTMLElement | null = null;
  private pulseTarget: HTMLElement | null = null;
  private pulseAnimation: Animation | null = null;

  paint(input: {
    readonly root: HTMLElement;
    readonly query: string;
    readonly matchCase: boolean;
    readonly activeMatchIndex: number;
    readonly scrollActiveIntoView: boolean;
  }): boolean {
    if (getHighlights() === null) {
      this.clear();
      return false;
    }
    const aligned = drawnTextMatches(input.root, input.query, input.matchCase);
    if (aligned.at(input.activeMatchIndex) === undefined) {
      this.clear();
      return false;
    }

    const painted: Range[] = [];
    let activeRange: Range | null = null;
    let activeBlock: HTMLElement | null = null;
    const blocks = new Set<HTMLElement>();
    for (const [index, range] of aligned.entries()) {
      const isActive = index === input.activeMatchIndex;
      const block = mirrorBlockOf(range);
      if (block === null) {
        painted.push(range);
        if (isActive) activeRange = range;
      } else {
        blocks.add(block);
        if (isActive) activeBlock = block;
      }
    }

    if (this.pulseTarget !== activeBlock) this.stopPulse();
    this.unmarkBlocks();
    for (const block of blocks) {
      this.markBlock(block, block === activeBlock ? "active" : "match");
      // A label may appear several times in a drawing or share its text with
      // source syntax. Tint every drawn match as context; only the block
      // identifies the active source occurrence, so no ordinal pairing is needed.
      painted.push(
        ...collectVisibleRanges(block, input.query, input.matchCase),
      );
    }

    this.showWholeLine(activeRange);
    this.highlighter.paintRanges(input.root, painted, activeRange);
    if (input.scrollActiveIntoView) {
      if (activeBlock !== null) {
        this.pulseBlock(activeBlock);
        announceChatTimelineReveal(activeBlock);
        activeBlock.scrollIntoView({
          block: this.lastNavigatedBlock === activeBlock ? "nearest" : "center",
          inline: "nearest",
        });
      } else if (activeRange !== null) {
        bringIntoClearView(activeRange);
      }
      this.lastNavigatedBlock = activeBlock;
    }
    return true;
  }

  clear(): void {
    this.stopPulse();
    this.lastNavigatedBlock = null;
    this.unmarkBlocks();
    this.showWholeLine(null);
    this.highlighter.clear();
  }

  dispose(): void {
    this.clear();
    this.highlighter.dispose();
  }

  private pulseBlock(block: HTMLElement): void {
    // A fresh animation on every deliberate navigation makes consecutive hits
    // in the SAME block perceptible. Passive redraws preserve an ongoing pulse.
    this.stopPulse();
    if (
      typeof block.animate !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    this.pulseTarget = block;
    this.pulseAnimation = block.animate(
      [
        {
          outlineOffset: "2px",
          outlineColor: "color-mix(in srgb, var(--primary) 75%, transparent)",
        },
        { outlineOffset: "5px", outlineColor: "var(--primary)" },
        {
          outlineOffset: "2px",
          outlineColor: "color-mix(in srgb, var(--primary) 75%, transparent)",
        },
      ],
      { duration: 280, easing: "ease-out" },
    );
  }

  private stopPulse(): void {
    this.pulseAnimation?.cancel();
    this.pulseAnimation = null;
    this.pulseTarget = null;
  }

  /**
   * A line cut by an ellipsis shows whole for as long as the active match is
   * in it: the match can be in the part that is cut.
   */
  private showWholeLine(active: Range | null): void {
    const cut = cutLinesAround(active);
    for (const line of this.wholeLines) {
      if (!cut.includes(line)) line.removeAttribute(FIND_WHOLE_LINE_ATTR);
    }
    for (const line of cut) line.setAttribute(FIND_WHOLE_LINE_ATTR, "");
    this.wholeLines = cut;
  }

  private markBlock(block: HTMLElement, mark: FindBlockHit): void {
    block.setAttribute(FIND_HIT_ATTR, mark);
    this.markedBlocks.push(block);
  }

  private unmarkBlocks(): void {
    for (const block of this.markedBlocks) block.removeAttribute(FIND_HIT_ATTR);
    this.markedBlocks = [];
  }
}

/** See `index.css`, which lets a line marked with it wrap. */
const FIND_WHOLE_LINE_ATTR = "data-find-whole-line";

function cutLinesAround(range: Range | null): ReadonlyArray<HTMLElement> {
  const lines: HTMLElement[] = [];
  let element = range?.startContainer.parentElement ?? null;
  while (element !== null) {
    const { textOverflow, webkitLineClamp } = getComputedStyle(element);
    const isCut =
      element.hasAttribute(FIND_WHOLE_LINE_ATTR) ||
      textOverflow === "ellipsis" ||
      /^\d/.test(webkitLineClamp);
    if (isCut) lines.push(element);
    element = element.parentElement;
  }
  return lines;
}

/**
 * What floats over a transcript, in px: the find bar at its top, and the button
 * to the latest message above the room its scroll padding keeps for the
 * message box.
 */
const FLOATING_ROOM = { top: 64, bottom: 48 };

/**
 * Scrolls a match to where it can be read: out of a closed `<details>`, inside
 * a card's own scroller, and clear of what floats over the transcript.
 */
function bringIntoClearView(range: Range): void {
  const element = range.startContainer.parentElement;
  if (element === null) return;
  for (
    let fold = element.closest<HTMLDetailsElement>("details:not([open])");
    fold !== null;
    fold = fold.parentElement?.closest("details:not([open])") ?? null
  ) {
    fold.open = true;
  }
  announceChatTimelineReveal(element);
  element.scrollIntoView({ block: "nearest", inline: "nearest" });
  // The element can be taller than the view, and the match in the rest of it.
  for (
    let scroller = scrollerOf(element);
    scroller !== null;
    scroller = scrollerOf(scroller)
  ) {
    const match = range.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    const { scrollPaddingBottom } = getComputedStyle(scroller);
    const messageBox = Number.parseFloat(scrollPaddingBottom) || 0;
    const top = view.top + FLOATING_ROOM.top;
    const bottom = view.bottom - messageBox - FLOATING_ROOM.bottom;
    if (match.top >= top && match.bottom <= bottom) continue;
    scroller.scrollBy({ top: (match.top + match.bottom - top - bottom) / 2 });
  }
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
  let candidate = element.parentElement;
  while (candidate !== null) {
    const { overflowY } = getComputedStyle(candidate);
    const scrolls = overflowY === "auto" || overflowY === "scroll";
    if (scrolls && candidate.scrollHeight > candidate.clientHeight) break;
    candidate = candidate.parentElement;
  }
  return candidate;
}

/** The block whose mirror holds this range, or `null` for ordinary text. */
function mirrorBlockOf(range: Range): HTMLElement | null {
  const mirror = range.startContainer.parentElement?.closest<HTMLElement>(
    `[${FIND_MIRROR_ATTR}]`,
  );
  return mirror?.closest<HTMLElement>(`[${FIND_BLOCK_ATTR}]`) ?? null;
}

/** The words a block draws for its hits, in document order. */
function collectVisibleRanges(
  block: HTMLElement,
  query: string,
  matchCase: boolean,
): ReadonlyArray<Range> {
  const region = block.querySelector<HTMLElement>(`[${FIND_VISIBLE_ATTR}]`);
  if (region === null) return [];
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement === null ||
      node.parentElement.closest(SKIPPED_VISIBLE_ANCESTOR_SELECTOR) !== null
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });

  let node = walker.nextNode() as Text | null;
  while (node !== null) {
    for (const match of findTextMatches(node.data, query, matchCase)) {
      const range = new Range();
      range.setStart(node, match.offset);
      range.setEnd(node, match.offset + match.length);
      ranges.push(range);
    }
    node = walker.nextNode() as Text | null;
  }
  return ranges;
}
