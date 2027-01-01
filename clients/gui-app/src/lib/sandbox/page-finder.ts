/** 1-based; both 0 when nothing matches. */
export interface PageFindPosition {
  readonly current: number;
  readonly total: number;
  /**
   * After a `search` or `step` that brought its hit into view: the middle of
   * that hit, in px from the top of the window. `null` when nothing was to be
   * brought into view.
   */
  readonly shownAt: number | null;
}

export interface PageFinder {
  /**
   * Highlights every hit of `query`, which is never empty. With `resumeAt`
   * null the first hit becomes current and is brought into view. A number
   * means the page was reloaded under the search: that hit (1-based, held to
   * the last one) is current, and nothing scrolls or opens.
   */
  readonly search: (
    query: string,
    matchCase: boolean,
    resumeAt: number | null,
  ) => PageFindPosition;
  /** 1 next, -1 previous, both wrap. Brings the hit into view. */
  readonly step: (direction: 1 | -1) => PageFindPosition;
  /** Removes every highlight and stops watching the page. */
  readonly clear: () => void;
}

/**
 * Search inside an agent's page. The page's readable text is laid out as one
 * string, the query is matched on that string, and each match is mapped back
 * to the text nodes it came from. Hits are painted with CSS highlights, so the
 * page's own elements and text selection stay as they are.
 *
 * A hit is a place the reader can get to and see, and search moves only what
 * the reader can move: a box that hides its overflow is never scrolled, and
 * text it cuts off is not searched.
 *
 * It is serialized with `toString()` into the page, so everything it uses must
 * be declared inside it.
 */
export function createPageFinder(
  onRecount: (position: PageFindPosition) => void,
): PageFinder {
  // Stands between two blocks in the page's text. No query matches it, so no
  // match runs from one paragraph into the next.
  const BLOCK_BREAK = "\uFFFC";
  // Form fields, and a drawing's own description: not text of the page.
  const UNREAD_ELEMENTS = "select, textarea, svg title, svg desc";
  const RECOUNT_DELAY_MS = 80;

  let pattern = /$^/g;
  // Live ranges: a hit stays a valid place while the page changes under it.
  let hits: Range[] = [];
  let currentIndex = 0;
  let recountTimer = 0;

  // People type straight quotes, and pages are often set with curly ones.
  const straightenQuotes = (text: string): string =>
    text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');

  const canScroll = (element: Element, axis: "X" | "Y"): boolean => {
    const overflow = getComputedStyle(element)[`overflow${axis}`];
    if (element === document.documentElement) {
      // The window scrolls unless the root or the body hides its overflow.
      const bodyOverflow = getComputedStyle(document.body)[`overflow${axis}`];
      return !/hidden|clip/.test(overflow + bodyOverflow);
    }
    const size = axis === "X" ? "Width" : "Height";
    const hasMore = element[`scroll${size}`] > element[`client${size}`];
    return hasMore && /auto|scroll/.test(overflow);
  };

  const readPage = () => {
    const pieces: { node: Text; start: number }[] = [];
    const frames = new Map<Element, DOMRect>();
    let text = "";
    const readElement = (element: Element): void => {
      const style = getComputedStyle(element);
      if (style.display === "none" || element.matches(UNREAD_ELEMENTS)) return;
      if (style.overflow !== "visible" && element !== document.body)
        frames.set(element, element.getBoundingClientRect());
      const isInline =
        style.display.startsWith("inline") || style.display === "contents";
      if (!isInline || element.matches("br")) text += BLOCK_BREAK;
      for (const child of element.childNodes) {
        if (child instanceof Element) readElement(child);
        else if (child instanceof Text && style.visibility === "visible") {
          pieces.push({ node: child, start: text.length });
          text += child.data;
        }
      }
      if (!isInline) text += BLOCK_BREAK;
    };
    readElement(document.body);
    // A window that cannot scroll some way cuts off what lies beyond it there.
    const root = document.documentElement;
    if (!canScroll(root, "X") || !canScroll(root, "Y"))
      frames.set(root, new DOMRect(0, 0, root.clientWidth, root.clientHeight));
    return { pieces, frames, text: straightenQuotes(text) };
  };

  /** The next box that can cut this one off: its parent, or for a placed one what it is placed against, a box or the window. */
  const nextBoxOut = (element: Element): Element | null => {
    const { position } = getComputedStyle(element);
    const isPlaced = position === "absolute" || position === "fixed";
    const root = document.documentElement;
    return isPlaced && element instanceof HTMLElement && element !== root
      ? (element.offsetParent ?? root)
      : element.parentElement;
  };

  /** Whether scrolling can bring the middle of the hit inside each frame around it. */
  const isReachable = (hit: Range, frames: Map<Element, DOMRect>): boolean => {
    if (frames.size === 0) return true;
    const { left, right, top, bottom } = hit.getBoundingClientRect();
    let x = (left + right) / 2;
    let y = (top + bottom) / 2;
    let element: Element | null = hit.startContainer.parentElement;
    while (element !== null) {
      // What a closed fold holds gets its place on the page when it opens.
      if (element instanceof HTMLDetailsElement && !element.open) return true;
      const box = frames.get(element);
      if (box !== undefined) {
        if (canScroll(element, "X")) x = (box.left + box.right) / 2;
        if (canScroll(element, "Y")) y = (box.top + box.bottom) / 2;
        if (x < box.left || x > box.right || y < box.top || y > box.bottom)
          return false;
      }
      element = nextBoxOut(element);
    }
    return true;
  };

  const findHits = (): Range[] => {
    const { pieces, frames, text } = readPage();
    let index = 0;
    const pieceAt = (offset: number) => {
      while (index + 1 < pieces.length && pieces[index + 1].start <= offset)
        index += 1;
      return pieces[index];
    };
    const found = Array.from(text.matchAll(pattern), (match) => {
      const first = pieceAt(match.index);
      const lastCharacter = match.index + match[0].length - 1;
      const last = pieceAt(lastCharacter);
      const hit = new Range();
      hit.setStart(first.node, match.index - first.start);
      hit.setEnd(last.node, lastCharacter - last.start + 1);
      return hit;
    });
    return found.filter((hit) => isReachable(hit, frames));
  };

  const position = (shownAt: number | null): PageFindPosition => ({
    current: hits.length === 0 ? 0 : currentIndex + 1,
    total: hits.length,
    shownAt,
  });

  const paint = (): void => {
    // The website also runs where there are no highlights (Firefox before
    // 140): the search still counts and scrolls there.
    if (typeof Highlight === "undefined") return;
    const others = new Highlight();
    const current = new Highlight();
    hits.forEach((hit, index) => {
      (index === currentIndex ? current : others).add(hit);
    });
    CSS.highlights.set("traycer-find-match", others);
    CSS.highlights.set("traycer-find-current", current);
  };

  /** Brings the current hit to the middle, and returns where that put it. */
  const showCurrent = (): number | null => {
    if (hits.length === 0) return null;
    const current = hits[currentIndex];
    let inner = current.startContainer;
    while (inner.parentElement !== null) {
      const outer = inner.parentElement;
      // The summary of a closed fold is already on screen.
      if (outer.matches("details:not([open])") && inner.nodeName !== "SUMMARY")
        outer.setAttribute("open", "");
      inner = outer;
    }

    let hit = current.getBoundingClientRect();
    let scroller = current.startContainer.parentElement;
    while (scroller !== null) {
      const isPage = scroller === document.documentElement;
      const box = isPage ? new DOMRect() : scroller.getBoundingClientRect();
      // Boxes are measured on screen, but a scroller counts in its own pixels.
      // Its client size leaves out the scrollbars, which can cover a hit.
      const zoom = scroller.currentCSSZoom;
      const right = box.left + scroller.clientWidth * zoom;
      const bottom = box.top + scroller.clientHeight * zoom;
      const down = canScroll(scroller, "Y")
        ? (hit.top + hit.bottom - box.top - bottom) / 2
        : 0;
      const across = canScroll(scroller, "X")
        ? Math.max(0, hit.right - right) + Math.min(0, hit.left - box.left)
        : 0;
      const { scrollLeft: left, scrollTop: top } = scroller;
      scroller.scrollBy({
        top: down / zoom,
        left: across / zoom,
        behavior: "instant",
      });
      const moved = current.getBoundingClientRect();
      // Text stuck to the screen stays where it is however far the page goes.
      if (moved.top === hit.top && moved.left === hit.left)
        scroller.scrollTo({ top, left, behavior: "instant" });
      hit = moved;
      scroller = scroller.parentElement;
    }
    return (hit.top + hit.bottom) / 2;
  };

  const recount = (): void => {
    recountTimer = 0;
    const before = position(null);
    const kept = hits.at(currentIndex);
    hits = findHits();
    const keptIndex = hits.findIndex(
      (hit) =>
        hit.startContainer === kept?.startContainer &&
        hit.startOffset === kept.startOffset,
    );
    currentIndex =
      keptIndex === -1
        ? Math.min(currentIndex, Math.max(0, hits.length - 1))
        : keptIndex;
    paint();
    const after = position(null);
    if (after.current !== before.current || after.total !== before.total)
      onRecount(after);
  };

  const scheduleRecount = (): void => {
    if (recountTimer === 0)
      recountTimer = window.setTimeout(recount, RECOUNT_DELAY_MS);
  };
  const pageObserver = new MutationObserver(scheduleRecount);

  const clear = (): void => {
    pageObserver.disconnect();
    window.removeEventListener("resize", scheduleRecount);
    window.clearTimeout(recountTimer);
    recountTimer = 0;
    hits = [];
    if (typeof Highlight === "undefined") return;
    CSS.highlights.delete("traycer-find-match");
    CSS.highlights.delete("traycer-find-current");
  };

  return {
    search: (query, matchCase, resumeAt) => {
      clear();
      const words = straightenQuotes(query)
        .replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")
        .replace(/\s+/g, "\\s+")
        // Text copied from an app with an inline picture can hold this character.
        .replaceAll(BLOCK_BREAK, "(?!)");
      pattern = new RegExp(words, matchCase ? "gu" : "giu");
      hits = findHits();
      currentIndex = Math.max(0, Math.min(resumeAt ?? 1, hits.length) - 1);
      paint();
      const shownAt = resumeAt === null ? showCurrent() : null;
      pageObserver.observe(document.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      // A new width changes what an ellipsis or a line clamp cuts off.
      window.addEventListener("resize", scheduleRecount);
      return position(shownAt);
    },
    step: (direction) => {
      if (hits.length === 0) return position(null);
      currentIndex = (currentIndex + direction + hits.length) % hits.length;
      paint();
      return position(showCurrent());
    },
    clear,
  };
}
