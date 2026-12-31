import {
  joinText,
  PAGE_TEXT_RULES,
  SEARCHED_PAGE_MAX_CHARS,
  textDigest,
  textPiecesIn,
  type PageTextRules,
} from "@traycer/html-source";
import {
  CANVAS_LIST_SELECTOR_MAX_CHARS,
  CANVAS_PICTURE,
  CANVAS_SCROLLED_LISTS_MAX,
  CANVAS_SCROLLED_LISTS_MAX_BYTES,
  CANVAS_STYLE_PROPERTIES,
} from "./canvas-bridge";
import type {
  CanvasBox,
  CanvasElement,
  CanvasMode,
  CanvasPageError,
  CanvasTextSnapshot,
} from "./canvas-bridge";
import { drawElement, type DrawnElement } from "./draw-element";

export interface CanvasBootstrapConfig {
  readonly nonce: string;
  readonly styleProperties: readonly string[];
  readonly scrolledListsMax: number;
  readonly scrolledListsMaxBytes: number;
  readonly listSelectorMaxChars: number;
  readonly canvasLinks?: "native";
  readonly pageTextRules: PageTextRules;
  readonly readPageMaxChars: number;
  readonly picture: typeof CANVAS_PICTURE;
  readonly artifactFiles: Readonly<Record<string, number>>;
  /** Whether the page's own text makes a closed shadow: no script is told. */
  readonly hasClosedShadow: boolean;
}
/** What the script takes from other modules, serialized along with it. */
const GIVEN_FUNCTIONS = {
  textPiecesIn,
  joinText,
  textDigest,
  drawElement,
};
/**
 * Serialized into canvas documents only, with the functions it is given.
 * Keep every other runtime helper inside.
 */
export function canvasBootstrap(
  config: CanvasBootstrapConfig,
  given: typeof GIVEN_FUNCTIONS,
): void {
  document.currentScript?.remove();
  const host = window.parent;
  let ready = false;
  // An html page a reader comments on (`canvasLinks: "native"`) opens for
  // reading, in Play, where this script keeps out of the page's way entirely.
  // In Edit nothing covers that page, unlike a board: it keeps its own wheel,
  // touch and pinch, and this script takes its presses instead.
  const page = config.canvasLinks === "native";
  let mode: CanvasMode = page ? "play" : "edit";
  // Whether the app has a shield over this board while it plays (comment
  // mode): a covered board is not being tried out.
  let covered = false;
  const isRead = (): boolean => page && mode === "play";
  let textTarget: Element | null = null;
  let hasTextTarget = false;
  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  // What the page's scripts make that no script can ask for later. A drawing
  // would miss it: a property of their own, and a closed shadow. The page gets
  // what it called for, whatever it named its own things: all that is used here
  // is the browser's, and is taken before a script of the page can change it.
  let hasUnseen = config.hasClosedShadow;
  const { apply } = Reflect;
  const noteCalls = (
    owner: object,
    name: string,
    isUnseen: (made: unknown) => boolean,
  ): void => {
    const call: unknown = Reflect.get(owner, name);
    if (typeof call !== "function") return;
    const noted = new Proxy(call, {
      apply: (target, self, args: unknown[]): unknown => {
        const made: unknown = apply(target, self, args);
        try {
          hasUnseen ||= isUnseen(made);
        } catch {
          // The page has its answer, whatever comes of looking at it.
          hasUnseen = true;
        }
        return made;
      },
    });
    Reflect.set(owner, name, noted);
  };
  noteCalls(CSS, "registerProperty", () => true);
  const modeOf = Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "mode");
  const readMode: unknown = Reflect.get(modeOf ?? {}, "get");
  noteCalls(
    Element.prototype,
    "attachShadow",
    (shadow) =>
      typeof readMode !== "function" ||
      apply(readMode, shadow, []) === "closed",
  );
  const notify = (method: string, params: Record<string, unknown>): void => {
    if (ready)
      host.postMessage(
        { jsonrpc: "2.0", method, params: { ...params, nonce: config.nonce } },
        "*",
      );
  };
  const boxOf = (box: DOMRect): CanvasBox => ({
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
  });
  const hasOwnBox = (element: Element): boolean =>
    getComputedStyle(element).display !== "contents";
  const contentsRect = (element: Element): DOMRect => {
    const contents = document.createRange();
    contents.selectNodeContents(element);
    return contents.getBoundingClientRect();
  };
  // One with no box of its own goes by the nearest around it that has one.
  const isVisible = (
    element: Element,
    options: CheckVisibilityOptions,
  ): boolean => {
    let boxed: Element | null = element;
    while (boxed !== null && !hasOwnBox(boxed)) boxed = boxed.parentElement;
    return (
      boxed === null ||
      !("checkVisibility" in boxed) ||
      boxed.checkVisibility(options)
    );
  };
  const rectOf = (element: Element): DOMRect => {
    // What a closed fold holds keeps a rectangle, with nothing drawn there.
    if (!isVisible(element, {})) return new DOMRect();
    // An element with no box of its own is where what it contains is.
    return hasOwnBox(element)
      ? element.getBoundingClientRect()
      : contentsRect(element);
  };
  const rectOfWords = (words: Range): DOMRect => {
    const { startContainer: start } = words;
    const holder = start instanceof Element ? start : start.parentElement;
    return holder === null || isVisible(holder, {})
      ? words.getBoundingClientRect()
      : new DOMRect();
  };
  const hasSize = ({ width, height }: DOMRect): boolean =>
    width > 0 || height > 0;
  const isDrawn = (element: Element): boolean =>
    // One of no size can hold what is drawn outside it.
    (hasSize(rectOf(element)) || hasSize(contentsRect(element))) &&
    // Inherited, so what an element with no box contains goes by its own.
    getComputedStyle(element).visibility === "visible" &&
    isVisible(element, { opacityProperty: true });
  const clipsItsContent = (drawing: SVGElement): boolean => {
    const style = getComputedStyle(drawing);
    return (
      !style.overflow.includes("visible") &&
      // A margin of any length but none. On a drawing the browser shows what lies
      // in it with every kind of clipping, not with `clip` alone as on a box.
      !/[1-9]/.test(style.getPropertyValue("overflow-clip-margin"))
    );
  };
  // What to look at for whether any of the element is to be seen. None where
  // that says nothing of what the element shows, which can stand anywhere: one
  // with no box or size of its own, or in a drawing that does not clip.
  const sightBoxOf = (element: Element): Element | null => {
    if (!hasOwnBox(element) || !hasSize(rectOf(element))) return null;
    // A shape goes by its whole drawing, as WebKit 17 mistakes the shape.
    let boxed = element;
    while (boxed instanceof SVGElement && boxed.ownerSVGElement !== null)
      boxed = boxed.ownerSVGElement;
    return boxed instanceof SVGElement && !clipsItsContent(boxed)
      ? null
      : boxed;
  };
  // The one element whose sight is watched, for the line of the comment being
  // written on it: what the app asked by, what that named then, and the answer
  // the app has. It is cut off if the panels around it, or the page's own edge,
  // leave none of it to see, whatever lies on top of it. The browser says so with
  // the next picture it draws, and a page that is not drawn has to wait for that.
  // Until then it is not cut off: what a reader can see must not be called out of
  // view.
  interface WatchedSight {
    readonly locator: Record<string, unknown>;
    readonly element: Element;
    /** What the browser looks at. */
    readonly boxed: Element;
    /** The answer the app has. */
    readonly isCutOff: boolean;
    /**
     * What speaks for it: that the browser has seen `boxed`, or had seen the
     * element whose place that took, or nothing.
     */
    readonly basis: "seen" | "carried" | "none";
  }
  let sight: WatchedSight | null = null;
  // The answer stands until the browser has seen the next element, but only for
  // one: a list drawn anew at each picture never lets it see any.
  const carriedFrom = (before: WatchedSight | null): "carried" | "none" =>
    before?.basis === "seen" ? "carried" : "none";
  const watchSight = (next: WatchedSight | null): WatchedSight | null => {
    // What was seen before can still be on its way.
    sightObserver.disconnect();
    sightObserver.takeRecords();
    sight = next;
    if (next !== null) sightObserver.observe(next.boxed);
    return next;
  };
  const sightObserver = new IntersectionObserver(
    (entries) => {
      if (sight === null) return;
      const element = locate(sight.locator);
      const boxed = element === null ? null : sightBoxOf(element);
      if (element === null || boxed === null) {
        watchSight(null);
        return;
      }
      if (boxed !== sight.boxed) {
        // A script has put another element there since, or has given this one
        // another id. What was seen is not of that one, which is watched now. But
        // not on and on in a list drawn anew at each picture: there the app's
        // next question starts it again.
        if (sight.basis !== "none")
          watchSight({ ...sight, element, boxed, basis: carriedFrom(sight) });
        return;
      }
      const isCutOff = entries.at(-1)?.intersectionRatio === 0;
      const isNews = isCutOff !== sight.isCutOff;
      sight = { ...sight, element, isCutOff, basis: "seen" };
      if (isNews) notify("traycer/canvas/sight", {});
    },
    // The second threshold tells an element that only touches the edge from one
    // with some of it in view.
    { root: document, threshold: [0, Number.EPSILON] },
  );
  // An element that a script has written anew under its id, or that has been
  // given one, is the same to the reader.
  const watchedSightOf = (
    element: Element,
    { tid, marker }: Record<string, unknown>,
  ): WatchedSight | null =>
    sight !== null &&
    (sight.element === element ||
      (sight.locator.tid === tid && sight.locator.marker === marker))
      ? sight
      : null;
  const watchNamed = (
    element: Element | null,
    params: Record<string, unknown>,
  ): WatchedSight | null => {
    const boxed = element === null ? null : sightBoxOf(element);
    if (element === null || boxed === null) return watchSight(null);
    const locator = { tid: params.tid, marker: params.marker };
    const before = watchedSightOf(element, params);
    const isSame = before?.boxed === boxed;
    const basis = isSame ? before.basis : carriedFrom(before);
    const isCutOff = basis !== "none" && before?.isCutOff === true;
    const now = { locator, element, boxed, isCutOff, basis };
    if (!isSame) return watchSight(now);
    sight = now;
    return now;
  };
  const normalize = (value: string): string =>
    value.replace(/\s+/g, " ").trim();
  const pathOf = (element: Element, maxDepth: number): string => {
    const parts: string[] = [];
    let node: Element | null = element;
    for (let depth = 0; node !== null && depth < maxDepth; depth += 1) {
      if (node.id) {
        const selector = `#${CSS.escape(node.id)}`;
        if (document.querySelectorAll(selector).length === 1) {
          parts.unshift(selector);
          break;
        }
      }
      let part = node.tagName.toLowerCase();
      const parent: Element | null = node.parentElement;
      if (parent !== null) {
        const same = Array.from(parent.children).filter(
          (child) => child.tagName === node?.tagName,
        );
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      if (parent === document.documentElement) break;
      node = parent;
    }
    return parts.join(" > ");
  };
  const selectorOf = (element: Element): string =>
    pathOf(element, 8).slice(0, 1000);
  const roleOf = (element: Element): string | null => {
    const explicit = element.getAttribute("role");
    if (explicit !== null) return explicit.slice(0, 64);
    const tag = element.tagName.toLowerCase();
    if (tag === "a" && element.hasAttribute("href")) return "link";
    if (tag === "button") return "button";
    if (tag === "img") return "img";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "textarea") return "textbox";
    if (tag === "select") return "combobox";
    if (tag === "input") {
      const type = element.getAttribute("type") ?? "text";
      if (["button", "submit", "reset", "image"].includes(type))
        return "button";
      if (type === "checkbox" || type === "radio") return type;
      if (type === "range") return "slider";
      if (type === "search") return "searchbox";
      return "textbox";
    }
    return null;
  };
  // An element by a name of its own, which starts with that of this document.
  const documentName = `${crypto.getRandomValues(new Uint32Array(4)).join("-")}:`;
  const nodeNames = new WeakMap<Element, string>();
  const namedNodes = new Map<string, WeakRef<Element>>();
  const nameOf = (element: Element): string => {
    const known = nodeNames.get(element);
    if (known !== undefined) return known;
    const name = `${documentName}${String(namedNodes.size)}`;
    nodeNames.set(element, name);
    namedNodes.set(name, new WeakRef(element));
    return name;
  };
  const capture = (element: Element): CanvasElement => {
    const rawMarker = element.getAttribute("data-traycer-pos");
    const number =
      rawMarker === null || !/^\d+$/.test(rawMarker) ? NaN : Number(rawMarker);
    const marker = Number.isSafeInteger(number) && number >= 0 ? number : null;
    const styles = getComputedStyle(element);
    const labels = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    const name =
      element.getAttribute("aria-label") ||
      labels ||
      element.getAttribute("alt") ||
      element.getAttribute("title");
    return {
      node: nameOf(element),
      marker,
      tid: element.getAttribute("data-tid")?.slice(0, 300) ?? null,
      tagName: element.tagName.toLowerCase().slice(0, 40),
      selector: selectorOf(element),
      elementId: element.id ? element.id.slice(0, 300) : null,
      classNames: Array.from(element.classList)
        .slice(0, 30)
        .map((name) => name.slice(0, 120)),
      textPreview: normalize(element.textContent).slice(0, 200),
      ariaRole: roleOf(element),
      accessibleName: name ? normalize(name).slice(0, 300) : null,
      box: boxOf(rectOf(element)),
      computedStyles: config.styleProperties.map((property) => ({
        property,
        value: styles.getPropertyValue(property).trim().slice(0, 300),
      })),
      generated: marker === null,
    };
  };
  const locate = (params: Record<string, unknown>): Element | null => {
    let selector: string;
    if (
      typeof params.marker === "number" &&
      Number.isSafeInteger(params.marker) &&
      params.marker >= 0
    ) {
      selector = `[data-traycer-pos="${params.marker}"]`;
    } else if (typeof params.tid === "string" && params.tid.length <= 300) {
      selector = `[data-tid="${CSS.escape(params.tid)}"]`;
    } else if (
      typeof params.selector === "string" &&
      params.selector.length <= 1000
    ) {
      selector = params.selector;
    } else return null;
    try {
      const elements = document.querySelectorAll(selector);
      return elements.length === 1 ? elements.item(0) : null;
    } catch {
      // A selector cut at its longest length can be no selector any more.
      return null;
    }
  };
  /**
   * An element that was picked. In the document of the pick only the node itself
   * counts: whatever names or describes it can fit another by now. In one loaded
   * anew it goes by what names it in the file.
   */
  const locatePicked = (params: Record<string, unknown>): Element | null => {
    const { node, marker, tid } = params;
    if (typeof node !== "string" || !node.startsWith(documentName))
      return locate({ marker, tid });
    // One taken out of the page is not drawn, wherever it is now.
    return namedNodes.get(node)?.deref() ?? null;
  };
  const textSnapshot = (element: Element): CanvasTextSnapshot | null => {
    const content = element.textContent;
    if (content.length > 65_536) return null;
    let bytes = new TextEncoder().encode(content).length;
    const nodes: string[] = [];
    let textOnly = true;
    for (const child of element.childNodes) {
      if (child.nodeType !== Node.TEXT_NODE) {
        textOnly = false;
        continue;
      }
      const value = child.textContent ?? "";
      if (value.length > 65_536 || nodes.length >= 1024) return null;
      bytes += new TextEncoder().encode(value).length;
      if (bytes > 65_536) return null;
      nodes.push(value);
    }
    return bytes <= 65_536 ? { content, nodes, textOnly } : null;
  };
  const hitTest = (
    params: Record<string, unknown>,
  ): { element: CanvasElement | null } | null => {
    if (
      typeof params.x !== "number" ||
      !Number.isFinite(params.x) ||
      typeof params.y !== "number" ||
      !Number.isFinite(params.y)
    )
      return null;
    const element = document.elementFromPoint(params.x, params.y);
    return { element: element === null ? null : capture(element) };
  };
  const literalAncestor = (
    params: Record<string, unknown>,
  ): { element: CanvasElement | null } => {
    let element = locate(params)?.parentElement ?? null;
    while (element !== null) {
      const captured = capture(element);
      if (captured.marker !== null || captured.tid !== null)
        return { element: captured };
      element = element.parentElement;
    }
    return { element: null };
  };
  const commentRangeOffsets = (
    element: Element,
    params: Record<string, unknown>,
  ): { start: number; end: number } | null => {
    const { start, end } = params;
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start
    )
      return null;
    if (
      typeof params.quotedText !== "string" ||
      params.quotedText.length > 16_000
    )
      return { start, end };
    const quote = normalize(params.quotedText);
    const text = normalize(element.textContent);
    if (quote.length === 0) return null;
    const found =
      text.slice(start, end) === quote ? start : text.indexOf(quote);
    return found < 0 ? null : { start: found, end: found + quote.length };
  };
  const commentTextRange = (
    element: Element,
    start: number,
    end: number,
  ): Range | null => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let index = 0;
    let seenText = false;
    let whitespace = false;
    let first: { node: Node; offset: number } | null = null;
    let last: { node: Node; offset: number } | null = null;
    let node = walker.nextNode();
    while (node !== null && index < end) {
      const text = node.textContent ?? "";
      for (let i = 0; i < text.length && index < end; i++) {
        if (/\s/.test(text[i])) {
          whitespace = seenText;
          continue;
        }
        if (whitespace) {
          index++;
          whitespace = false;
        }
        if (index === start) first = { node, offset: i };
        index++;
        if (index === end) last = { node, offset: i + 1 };
        seenText = true;
      }
      node = walker.nextNode();
    }
    if (first === null || last === null) return null;
    const range = document.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(last.node, last.offset);
    return range;
  };
  const textRangeRect = (
    params: Record<string, unknown>,
  ): { box: CanvasBox | null } => {
    const element = locate(params);
    if (element === null) return { box: null };
    const offsets = commentRangeOffsets(element, params);
    const range =
      offsets === null
        ? null
        : commentTextRange(element, offsets.start, offsets.end);
    return {
      box: boxOf(range === null ? rectOf(element) : rectOfWords(range)),
    };
  };
  // The page's text and where in it the text of each node and of each element
  // is, read again only once a text has changed.
  let shownText: {
    readonly text: string;
    readonly nodes: readonly Text[];
    readonly starts: readonly number[];
    readonly elementStarts: ReadonlyMap<Element, number>;
    readonly elementEnds: ReadonlyMap<Element, number>;
    readonly digests: Map<string, number>;
  } | null = null;
  const textChanges = new MutationObserver(() => {
    shownText = null;
  });
  let watchesText = false;
  const readShownText = () => {
    if (!watchesText) {
      watchesText = true;
      textChanges.observe(document, {
        characterData: true,
        childList: true,
        subtree: true,
      });
    }
    if (shownText !== null) return shownText;
    const page = given.joinText(
      given.textPiecesIn(document, config.pageTextRules),
      config.readPageMaxChars,
    );
    const nodes = Array.from(page.starts.keys(), ({ node }) => node);
    const starts = Array.from(page.starts.values());
    const elementStarts = new Map<Element, number>();
    const elementEnds = new Map<Element, number>();
    // An element that has its place has given the elements around it theirs.
    const placeAround = (
      places: Map<Element, number>,
      node: Text,
      place: number,
    ): void => {
      let around = node.parentElement;
      while (around !== null && !places.has(around)) {
        places.set(around, place);
        around = around.parentElement;
      }
    };
    for (let index = 0; index < nodes.length; index += 1)
      placeAround(elementStarts, nodes[index], starts[index]);
    for (let index = nodes.length - 1; index >= 0; index -= 1)
      placeAround(
        elementEnds,
        nodes[index],
        starts[index] + nodes[index].length,
      );
    shownText = {
      text: page.text,
      nodes,
      starts,
      elementStarts,
      elementEnds,
      digests: new Map(),
    };
    return shownText;
  };
  /**
   * A passage of the page's file, in the page as it is now: in the element that
   * was served for it, while that and the words beside the passage are as they
   * were. It is looked for nowhere else, as a script can put a copy anywhere.
   */
  const passageRange = (params: Record<string, unknown>): Range | null => {
    const { marker, length, digest, elementStart, elementEnd, start, end } =
      params;
    if (
      typeof length !== "number" ||
      typeof elementStart !== "number" ||
      typeof elementEnd !== "number" ||
      typeof start !== "number" ||
      typeof end !== "number" ||
      start < elementStart ||
      end > elementEnd
    )
      return null;
    const element = marker === null ? document.body : locate({ marker });
    if (element === null) return null;
    const shown = readShownText();
    const { text, nodes, starts, digests } = shown;
    const ownStart = shown.elementStarts.get(element);
    if (ownStart === undefined) return null;
    const textStart = ownStart - elementStart;
    // All of the element's own text, and none of what is beside it.
    if (
      textStart < 0 ||
      shown.elementEnds.get(element) !== textStart + elementEnd
    )
      return null;
    const key = `${String(textStart)}:${String(length)}`;
    const shownDigest =
      digests.get(key) ??
      given.textDigest(text.slice(textStart, textStart + length));
    digests.set(key, shownDigest);
    if (shownDigest !== digest) return null;
    const placeAt = (offset: number): { node: Text; at: number } => {
      const place = textStart + offset;
      const index = starts.findLastIndex((from) => from <= place);
      return { node: nodes[index], at: place - starts[index] };
    };
    const from = placeAt(start);
    const to = placeAt(end - 1);
    const range = document.createRange();
    range.setStart(from.node, from.at);
    range.setEnd(to.node, to.at + 1);
    return range;
  };
  const scrollToRange = (range: Range): void => {
    // Typed as HTML alone, and in a drawing it is not.
    const element: Element | null = range.startContainer.parentElement;
    if (!(element instanceof HTMLElement || element instanceof SVGElement))
      return;
    const around = element.getBoundingClientRect();
    const inside = range.getBoundingClientRect();
    // What scrolls its own text is not scrolled by what brings it into view.
    // To the middle, or to the start of what is longer than that has room for.
    // Boxes are measured on screen, but an element scrolls in its own pixels:
    // taken as the same where a browser doesn't tell an element's zoom.
    const ownZoom: unknown = element.currentCSSZoom;
    const zoom =
      typeof ownZoom === "number" && Number.isFinite(ownZoom) && ownZoom > 0
        ? ownZoom
        : 1;
    element.scrollBy({
      top:
        (inside.top -
          around.top -
          Math.max(0, (around.height - inside.height) / 2)) /
        zoom,
      left:
        (inside.left -
          around.left -
          Math.max(0, (around.width - inside.width) / 2)) /
        zoom,
      behavior: "instant",
    });
    // Only an element can be brought into view, and one longer than the view
    // can be in it without the range: its margins cut it down to the range. The
    // frame's own `scrollIntoView` counts those on screen too.
    const box = range.getBoundingClientRect();
    const { cssText } = element.style;
    element.style.scrollMargin = [
      around.top - box.top,
      box.right - around.right,
      box.bottom - around.bottom,
      around.left - box.left,
    ]
      .map((margin) => `${String(margin)}px`)
      .join(" ");
    element.scrollIntoView({
      block: box.height > window.innerHeight ? "start" : "center",
      inline: "nearest",
    });
    element.style.cssText = cssText;
  };
  const passageBox = (
    params: Record<string, unknown>,
  ): { box: CanvasBox | null } => {
    const range = passageRange(params);
    if (range === null) return { box: null };
    if (params.reveal === true) scrollToRange(range);
    return { box: boxOf(rectOfWords(range)) };
  };
  const describeElement = (
    params: Record<string, unknown>,
  ): { element: CanvasElement | null } => {
    const element = locate(params);
    if (element === null) return { element: null };
    return {
      element: { ...capture(element), textSnapshot: textSnapshot(element) },
    };
  };
  const retypeTarget = (target: Element | null): Element | null => {
    let element = target;
    while (
      element !== null &&
      element !== document.body &&
      element !== document.documentElement
    ) {
      const literal = element.hasAttribute("data-traycer-pos");
      const block =
        /^(P|H[1-6]|LI|TD|TH|LABEL|BUTTON|PRE|BLOCKQUOTE)$/.test(
          element.tagName,
        ) ||
        (element.tagName === "DIV" &&
          getComputedStyle(element).display !== "inline");
      if (literal && block && element.textContent.trim().length > 0)
        return element;
      element = element.parentElement;
    }
    return target;
  };
  const beginRetype = (target: Element | null): void => {
    if (mode !== "edit") return;
    const element = retypeTarget(target);
    if (
      element === null ||
      element === document.body ||
      element === document.documentElement
    )
      return;
    notify("traycer/canvas/double-click", {
      element: { ...capture(element), textSnapshot: textSnapshot(element) },
    });
  };
  const point = (value: unknown): value is { x: number; y: number } =>
    record(value) &&
    typeof value.x === "number" &&
    Number.isFinite(value.x) &&
    typeof value.y === "number" &&
    Number.isFinite(value.y);
  const caretAt = (value: {
    x: number;
    y: number;
  }): { node: Node; offset: number } | null => {
    if (typeof document.caretPositionFromPoint !== "function") return null;
    const caret = document.caretPositionFromPoint(value.x, value.y);
    return caret === null
      ? null
      : { node: caret.offsetNode, offset: caret.offset };
  };
  const selectTextRange = (params: Record<string, unknown>): void => {
    if (
      mode !== "edit" ||
      textTarget === null ||
      !textTarget.isConnected ||
      !point(params.start) ||
      !point(params.end)
    )
      return;
    const start = caretAt(params.start);
    const end = caretAt(params.end);
    if (
      start === null ||
      end === null ||
      !textTarget.contains(start.node) ||
      !textTarget.contains(end.node)
    )
      return;
    window
      .getSelection()
      ?.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
    reportSelection();
  };
  const setTextSelectionTarget = (
    params: Record<string, unknown>,
  ): Record<string, unknown> | null => {
    if (params.target !== null && !record(params.target)) return null;
    hasTextTarget = params.target !== null;
    textTarget = params.target === null ? null : locate(params.target);
    if (params.target === null) window.getSelection()?.removeAllRanges();
    reportSelection();
    return {};
  };
  const retypeAt = (
    params: Record<string, unknown>,
  ): Record<string, unknown> => {
    if (point(params))
      beginRetype(document.elementFromPoint(params.x, params.y));
    return {};
  };
  // What a page scrolls to for an element: only what has a box.
  const boxedIn = (element: Element): Element | undefined =>
    hasOwnBox(element)
      ? element
      : Array.from(element.querySelectorAll("*")).find(
          (inside) => inside.getClientRects().length > 0,
        );
  // Scrolled into view, an element is not what the browser last saw of it.
  const forgetSightOf = (
    element: Element,
    params: Record<string, unknown>,
  ): void => {
    const watched = watchedSightOf(element, params);
    if (watched !== null)
      watchSight({ ...watched, isCutOff: false, basis: "none" });
  };
  const revealElement = (params: Record<string, unknown>) => {
    const element = locate(params);
    if (element === null) return { revealed: false };
    boxedIn(element)?.scrollIntoView({ block: "center", inline: "nearest" });
    forgetSightOf(element, params);
    return { revealed: true };
  };
  // Where what scrolls the element starts: a panel around it, or the page.
  const scrollportTop = (element: Element): number => {
    let around = element.parentElement;
    while (around !== null) {
      if (
        around.scrollHeight > around.clientHeight &&
        getComputedStyle(around).overflowY !== "visible"
      )
        return Math.max(around.getBoundingClientRect().top, 0);
      around = around.parentElement;
    }
    return 0;
  };
  // The height of a bar kept over the top of what scrolls the element, such as
  // a sticky header. Asked a little below the edge, where a bar set off from it
  // is and a reading-progress line is not.
  const pinnedBarHeight = (element: Element): number => {
    const { left, width } = element.getBoundingClientRect();
    const middle = Math.min(
      Math.max(left + width / 2, 0),
      window.innerWidth - 1,
    );
    const top = scrollportTop(element);
    let over = document.elementFromPoint(middle, top + 12);
    while (over !== null && !over.contains(element)) {
      const { position } = getComputedStyle(over);
      if (position === "sticky" || position === "fixed")
        return over.getBoundingClientRect().bottom - top;
      over = over.parentElement;
    }
    return 0;
  };
  // Moves the page only for an element that is out of view, or partly so: one
  // the reader can see stays where they pressed it.
  const scrollIntoClearView = (element: HTMLElement | SVGElement) => {
    const { scrollMarginTop, scrollMarginBottom } = element.style;
    element.style.scrollMarginTop = `${String(pinnedBarHeight(element) + 12)}px`;
    element.style.scrollMarginBottom = "12px";
    element.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: "instant",
    });
    element.style.scrollMarginTop = scrollMarginTop;
    element.style.scrollMarginBottom = scrollMarginBottom;
  };
  const placeOf = (params: Record<string, unknown>) => {
    const element = locate(params);
    const watched =
      params.watchesSight === true ? watchNamed(element, params) : null;
    return {
      box: element === null ? null : boxOf(rectOf(element)),
      drawn: element !== null && isDrawn(element),
      cutOff: watched?.isCutOff === true,
    };
  };
  /** Answers with the element's place as that has left it. */
  const keepElementInView = (params: Record<string, unknown>) => {
    const commented = locate(params);
    const element = commented === null ? undefined : boxedIn(commented);
    if (element instanceof HTMLElement || element instanceof SVGElement) {
      scrollIntoClearView(element);
      // That scroll can itself bring a sticky bar to the top.
      scrollIntoClearView(element);
      forgetSightOf(element, params);
    }
    return placeOf(params);
  };
  // Adopts a source-side tid insertion into the live document, so a first
  // comment resolves its pin here without reloading the board.
  const validStampParams = (
    params: Record<string, unknown>,
  ): params is Record<string, unknown> & { tid: string; tagName: string } =>
    typeof params.tid === "string" &&
    params.tid.length > 0 &&
    params.tid.length <= 300 &&
    typeof params.tagName === "string";
  // Keeps the live markers aligned with the adopted source: every element
  // whose start tag sits after the splice moves by the splice's length delta.
  const shiftMarkers = (params: Record<string, unknown>) => {
    if (
      typeof params.at !== "number" ||
      typeof params.delta !== "number" ||
      !Number.isSafeInteger(params.at) ||
      !Number.isSafeInteger(params.delta)
    )
      return { shifted: false };
    for (const element of document.querySelectorAll("[data-traycer-pos]")) {
      const raw = element.getAttribute("data-traycer-pos");
      const marker = raw !== null && /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isSafeInteger(marker) || marker <= params.at) continue;
      element.setAttribute("data-traycer-pos", String(marker + params.delta));
    }
    drawImageWordsSoon();
    return { shifted: true };
  };
  const stampTid = (params: Record<string, unknown>) => {
    if (!validStampParams(params)) return { stamped: false };
    const element = locate(params);
    const current = element?.getAttribute("data-tid") ?? null;
    if (
      element === null ||
      element.tagName.toLowerCase() !== params.tagName.toLowerCase() ||
      (current !== null && current !== params.tid)
    )
      return { stamped: false };
    element.setAttribute("data-tid", params.tid);
    return { stamped: true };
  };
  /** Changes one of an element's own texts as its file has it by now, with the
   * element's id and the place of everything after it. */
  const setText = (params: Record<string, unknown>) => {
    const { index, before, after, tid, shifts } = params;
    const element = locate(params);
    // An emptied element gets its text back in a node of its own.
    const isEmptied = before === "" && element?.childNodes.length === 0;
    const node = isEmptied
      ? document.createTextNode("")
      : Array.from(element?.childNodes ?? [])
          .filter((child) => child.nodeType === Node.TEXT_NODE)
          .find((_child, place) => place === index);
    if (
      node === undefined ||
      node.textContent !== before ||
      typeof after !== "string" ||
      typeof tid !== "string" ||
      !Array.isArray(shifts)
    )
      return { changed: false };
    // The file has no text node where there is no text.
    if (after === "") node.remove();
    else node.textContent = after;
    if (isEmptied) element.append(node);
    element?.setAttribute("data-tid", tid);
    shifts.filter(record).forEach(shiftMarkers);
    return { changed: true };
  };
  // The page's script can have copied the element since, with its id.
  const unstampTid = (params: Record<string, unknown>) => {
    if (typeof params.tid !== "string") return { unstamped: false };
    for (const element of document.querySelectorAll(
      `[data-tid="${CSS.escape(params.tid)}"]`,
    ))
      element.removeAttribute("data-tid");
    return { unstamped: true };
  };
  const navigate = (
    params: Record<string, unknown>,
  ): Record<string, unknown> | null => {
    if (
      typeof params.search !== "string" ||
      typeof params.hash !== "string" ||
      (params.search !== "" && !params.search.startsWith("?")) ||
      (params.hash !== "" && !params.hash.startsWith("#")) ||
      params.search.includes("#") ||
      params.search.length + params.hash.length > 8192
    )
      return null;
    // Only suffixes of this already-proven document may change. Queries
    // need a load so authored startup code sees location.search; hashes
    // stay in the same document and deliver the ordinary hashchange event.
    if (location.search !== params.search) {
      const destination = new URL(location.href);
      destination.search = params.search;
      destination.hash = params.hash;
      window.setTimeout(() => location.replace(destination.href), 0);
    } else if (location.hash !== params.hash) {
      location.hash = params.hash;
    }
    return {};
  };

  // Pictures that failed. Their words are rules in a style sheet of our own:
  // the board's elements stay as they are, so nothing is copied or saved.
  const failedImages = new Set<HTMLImageElement>();
  const imageWords = new Map<string, string>();
  /** For files that are there: said only if the browser can't draw them. */
  const wordsIfBroken = new Map<string, string>();
  /** Per file that is there, the images that asked for it once more. */
  const askedAgain = new Map<string, WeakSet<HTMLImageElement>>();
  const wordsSheet =
    page || !("adoptedStyleSheets" in document) ? null : new CSSStyleSheet();
  if (wordsSheet !== null)
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, wordsSheet];
  /** Without query and hash, as the file server names a file. */
  const addressOf = (url: string, base: string): string => {
    try {
      const { href } = new URL(url, base);
      return decodeURIComponent(href.replace(/[?#].*$/, ""));
    } catch {
      return url;
    }
  };
  const imageAddress = (image: HTMLImageElement): string =>
    addressOf(image.currentSrc || image.src, document.baseURI);
  const wordsRule = (
    image: HTMLImageElement,
    display: string,
    [width, height]: readonly [number, number],
    words: string,
  ): string => {
    const text = words.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="display:flex;height:100%;align-items:center;justify-content:center;text-align:center;font:13px/18px system-ui,sans-serif;color:${getComputedStyle(image).color}">${text}</div></foreignObject></svg>`;
    const source = image.hasAttribute("src") ? "src" : "srcset";
    return `${selectorOf(image)}[${source}="${CSS.escape(image.getAttribute(source) ?? "")}"]{${display}content:url("data:image/svg+xml,${encodeURIComponent(svg)}")!important}`;
  };
  const drawImageWords = (): void => {
    if (wordsSheet === null) return;
    wordsSheet.replaceSync("");
    const shown = Array.from(failedImages).flatMap((image) => {
      const words = imageWords.get(imageAddress(image));
      if (
        words === undefined ||
        !image.isConnected ||
        !(image.hasAttribute("src") || image.hasAttribute("srcset"))
      )
        return [];
      // A failed picture in a line of text drops the size it declares.
      const display =
        getComputedStyle(image).display === "inline"
          ? "display:inline-block!important;"
          : "";
      return [{ image, words, display }];
    });
    wordsSheet.replaceSync(
      shown
        .map(({ image, display }) => wordsRule(image, display, [0, 0], ""))
        .join(""),
    );
    const rules = shown.flatMap(({ image, words, display }) => {
      const style = getComputedStyle(image);
      const width = Math.floor(parseFloat(style.width));
      const height = Math.floor(parseFloat(style.height));
      // Without a size of its own the place stays as the browser left it.
      if (!(width > 0 && height > 0)) return [];
      const lines = Math.ceil((words.length * 7) / width);
      const fits = width >= 100 && lines * 18 <= height;
      // So does one that is too small for the words and has its own text.
      if (!fits && image.alt !== "") return [];
      return [wordsRule(image, display, [width, height], fits ? words : "")];
    });
    wordsSheet.replaceSync(rules.join(""));
  };
  /** Once per frame, however many pictures fail in it. */
  let isDrawingDue = false;
  const drawImageWordsSoon = (): void => {
    if (isDrawingDue) return;
    isDrawingDue = true;
    requestAnimationFrame(() => {
      isDrawingDue = false;
      drawImageWords();
    });
  };
  // A style asks again for a file it did not get only when it is set anew. Set
  // to what it was, it leaves no trace: the page's HTML stays the same.
  const arrived = new Set<string>();
  let restyled = Promise.resolve();
  // A style set again while a request for its file is on its way takes that
  // request's answer, a failure too, and nothing says so. An image that asks
  // for the same address does say, and the styles are then set once more.
  const watched = new Set<string>();
  const watch = (address: string, file: string): void => {
    if (watched.has(address)) return;
    watched.add(address);
    // A board's script may have an `Image` of its own.
    const image = document.createElement("img");
    image.onerror = () => {
      arrived.add(file);
      restyled = restyled.then(setStylesAgain, setStylesAgain);
    };
    image.src = address;
  };
  /** Watches each address it finds that names one of the files. */
  const holds = (text: string, base: string, files: Set<string>): boolean => {
    let found = false;
    for (const match of text.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)) {
      const file = addressOf(match[2], base);
      if (!files.has(file)) continue;
      found = true;
      watch(new URL(match[2], base).href, file);
    }
    return found;
  };
  /** Null for a file of another origin, which every linked one is here. */
  const rulesOf = (sheet: CSSStyleSheet): CSSRule[] | null => {
    try {
      return Array.from(sheet.cssRules);
    } catch {
      return null;
    }
  };
  /**
   * Sets only what names a file, each in its place. The rule's whole text will
   * not do: it leaves out a shorthand with a variable once a part of it is also
   * set by itself.
   */
  const setAgain = (
    style: CSSStyleDeclaration,
    base: string,
    files: Set<string>,
  ): boolean => {
    const names = Array.from(style, (part) => {
      let name = part;
      // With a variable in it, only the shorthand itself has a value.
      while (style.getPropertyValue(name) === "" && name.includes("-", 1))
        name = name.slice(0, name.lastIndexOf("-"));
      return name;
    });
    const naming = Array.from(new Set(names)).filter((name) =>
      holds(style.getPropertyValue(name), base, files),
    );
    for (const name of naming) {
      const value = style.getPropertyValue(name);
      const priority = style.getPropertyPriority(name);
      style.setProperty(name, "initial", priority);
      style.setProperty(name, value, priority);
    }
    return naming.length > 0;
  };
  const setRulesAgain = (sheet: CSSStyleSheet, files: Set<string>) => {
    const seen = { file: false, unreadable: false };
    const inRules = (rules: readonly CSSRule[], base: string): void => {
      for (const rule of rules) {
        if (rule instanceof CSSImportRule && rule.styleSheet !== null)
          inSheet(rule.styleSheet);
        if (
          "style" in rule &&
          rule.style instanceof CSSStyleDeclaration &&
          setAgain(rule.style, base, files)
        )
          seen.file = true;
        if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList)
          inRules(Array.from(rule.cssRules), base);
      }
    };
    const inSheet = (current: CSSStyleSheet): void => {
      const rules = rulesOf(current);
      if (rules === null) seen.unreadable = true;
      else inRules(rules, current.href ?? document.baseURI);
    };
    inSheet(sheet);
    return seen;
  };
  /** False as well once a script takes the node out: it would never load. */
  const loaded = (node: Element): Promise<boolean> =>
    new Promise((resolve) => {
      const done = (isLoaded: boolean): void => {
        removals.disconnect();
        resolve(isLoaded);
      };
      const removals = new MutationObserver(() => {
        if (!node.isConnected) done(false);
      });
      removals.observe(document, { childList: true, subtree: true });
      node.addEventListener("load", () => done(true), { once: true });
      node.addEventListener("error", () => done(false), { once: true });
    });
  /** No script changed the rules. It cannot change those it may not read. */
  const isAsWritten = (sheet: CSSStyleSheet, written: CSSStyleSheet) => {
    // Only a sheet that belongs to an element has its imports.
    const hasImports = written.ownerNode !== null;
    const [now, first] = [sheet, written].map((one) =>
      rulesOf(one)
        ?.filter((rule) => hasImports || !(rule instanceof CSSImportRule))
        .map((rule) => rule.cssText)
        .join(),
    );
    return now === undefined || now === first;
  };
  /** No script switched the sheet off or to another medium. */
  const isInUse = (
    sheet: CSSStyleSheet,
    { media }: HTMLLinkElement | HTMLStyleElement,
  ): boolean =>
    !sheet.disabled &&
    sheet.media.mediaText === new CSSStyleSheet({ media }).media.mediaText;
  const mayLoadAgain = async (
    sheet: CSSStyleSheet,
    node: HTMLLinkElement | HTMLStyleElement,
    files: Set<string>,
  ): Promise<boolean> => {
    if (!isInUse(sheet, node)) return false;
    if (node instanceof HTMLStyleElement) {
      const written = new CSSStyleSheet();
      written.replaceSync(node.textContent);
      return isAsWritten(sheet, written);
    }
    // Asked for this way, the page may read the file, though not its imports.
    const probe = document.createElement("link");
    probe.rel = "stylesheet";
    probe.crossOrigin = "anonymous";
    probe.media = "not all";
    probe.href = node.href;
    const isLoaded = loaded(probe);
    document.head.append(probe);
    const written = (await isLoaded) ? probe.sheet : null;
    let may = false;
    if (written !== null) {
      const seen = setRulesAgain(written, files);
      may = (seen.file || seen.unreadable) && isAsWritten(sheet, written);
    }
    probe.remove();
    return may;
  };
  /** Taken out alone, it would show the page unstyled: a copy stands in. */
  const loadAgain = async (
    sheet: CSSStyleSheet,
    node: HTMLLinkElement | HTMLStyleElement,
  ): Promise<void> => {
    if (sheet.ownerNode !== node) return;
    const copy = document.importNode(node, true);
    const isCopyLoaded = loaded(copy);
    node.after(copy);
    // The board's scripts went on meanwhile, and what they did stays.
    const mayReplace =
      (await isCopyLoaded) &&
      copy.isConnected &&
      copy.sheet !== null &&
      sheet.ownerNode === node &&
      isInUse(sheet, node) &&
      isAsWritten(sheet, copy.sheet);
    if (!mayReplace) {
      copy.remove();
      return;
    }
    const isLoaded = loaded(node);
    node.remove();
    copy.before(node);
    ((await isLoaded) || !node.isConnected ? copy : node).remove();
  };
  const setStylesAgain = async (): Promise<void> => {
    const files = new Set(arrived);
    arrived.clear();
    if (files.size === 0 || wordsSheet === null) return;
    // A sheet the page may not read names its files out of sight.
    for (const file of files) watch(file, file);
    for (const element of document.querySelectorAll("[style]")) {
      const text = element.getAttribute("style") ?? "";
      if (!holds(text, document.baseURI, files)) continue;
      element.removeAttribute("style");
      element.setAttribute("style", text);
    }
    const sheets = [...document.styleSheets, ...document.adoptedStyleSheets];
    for (const sheet of sheets) {
      const { unreadable } = setRulesAgain(sheet, files);
      const node = sheet.ownerNode;
      const isFromElement =
        node instanceof HTMLStyleElement || node instanceof HTMLLinkElement;
      if (!unreadable || !isFromElement) continue;
      if (await mayLoadAgain(sheet, node, files)) await loadAgain(sheet, node);
    }
  };
  /** The same address again: the browser asks for it once more. */
  const askAgain = (image: HTMLImageElement, src: string): boolean => {
    const asked = askedAgain.get(src);
    if (asked === undefined || asked.has(image)) return false;
    asked.add(image);
    for (const name of ["src", "srcset"]) {
      const value = image.getAttribute(name);
      if (value !== null) image.setAttribute(name, value);
    }
    return true;
  };
  const showImages = (params: Record<string, unknown>) => {
    if (!Array.isArray(params.images)) return null;
    for (const image of params.images) {
      if (
        !record(image) ||
        typeof image.src !== "string" ||
        typeof image.words !== "string"
      )
        continue;
      const src = addressOf(image.src, document.baseURI);
      if (image.isThere !== true) {
        imageWords.set(src, image.words);
        wordsIfBroken.delete(src);
        askedAgain.delete(src);
        continue;
      }
      wordsIfBroken.set(src, image.words);
      askedAgain.set(src, new WeakSet());
      for (const failed of failedImages)
        if (imageAddress(failed) === src) askAgain(failed, src);
      arrived.add(src);
    }
    drawImageWordsSoon();
    watched.clear();
    restyled = restyled.then(setStylesAgain, setStylesAgain);
    return {};
  };
  if (!page) {
    document.addEventListener(
      "error",
      ({ target }) => {
        if (!(target instanceof HTMLImageElement)) return;
        failedImages.add(target);
        const src = imageAddress(target);
        // The browser can report the first failure after the file has come.
        const words = askAgain(target, src)
          ? undefined
          : wordsIfBroken.get(src);
        if (words !== undefined) imageWords.set(src, words);
        drawImageWordsSoon();
      },
      true,
    );
    document.addEventListener(
      "load",
      ({ target }) => {
        if (target instanceof HTMLImageElement && failedImages.delete(target))
          drawImageWordsSoon();
      },
      true,
    );
    window.addEventListener("resize", drawImageWordsSoon);
  }

  // The lists inside the board that were scrolled. The page's own scroll has
  // the document as its target, and is not one of them.
  const scrolledLists = new Set<Element>();
  document.addEventListener(
    "scroll",
    (event) => {
      if (page || !(event.target instanceof Element)) return;
      if (scrolledLists.size >= config.scrolledListsMax)
        for (const list of scrolledLists)
          if (!list.isConnected) scrolledLists.delete(list);
      if (scrolledLists.size < config.scrolledListsMax)
        scrolledLists.add(event.target);
    },
    { capture: true, passive: true },
  );
  const scrollPosition = () => {
    let bytes = 0;
    const lists = Array.from(scrolledLists)
      .filter(
        (list) =>
          list.isConnected && (list.scrollLeft !== 0 || list.scrollTop !== 0),
      )
      .map((list) => ({
        selector: pathOf(list, 200),
        x: list.scrollLeft,
        y: list.scrollTop,
      }))
      .filter((list) => {
        if (list.selector.length > config.listSelectorMaxChars) return false;
        bytes += new TextEncoder().encode(JSON.stringify(list)).length;
        return bytes <= config.scrolledListsMaxBytes;
      });
    return { x: window.scrollX, y: window.scrollY, lists };
  };
  const scrollList = (scrolled: unknown): void => {
    if (
      !record(scrolled) ||
      typeof scrolled.selector !== "string" ||
      typeof scrolled.x !== "number" ||
      typeof scrolled.y !== "number"
    )
      return;
    let found: NodeListOf<Element>;
    try {
      found = document.querySelectorAll(scrolled.selector);
    } catch {
      return;
    }
    // The file changed, so the selector can fit another list as well.
    if (found.length !== 1) return;
    const list = found.item(0);
    list.scrollTo({ left: scrolled.x, top: scrolled.y, behavior: "instant" });
    // Its scroll event can come after the next question.
    scrolledLists.add(list);
  };
  const POLICY = 'meta[http-equiv="content-security-policy" i]';
  const appPolicies = document.querySelectorAll(POLICY).length;
  /** `null` for a file that is not the artifact's, or that the page can refuse. */
  const sizeOfOwnFile = (address: string): number | null => {
    if (document.querySelectorAll(POLICY).length > appPolicies) return null;
    const { protocol, host, pathname } = new URL(address);
    if (protocol !== location.protocol || host !== location.host) return null;
    // Where the host does not name the mount, the path begins with it.
    const mount = host.includes("--")
      ? ""
      : (/^\/m\/[a-z0-9]+(?=\/)/.exec(location.pathname)?.[0] ?? "");
    const path = decodeURIComponent(pathname);
    const file = path.slice(mount.length);
    return path.startsWith(mount) && Object.hasOwn(config.artifactFiles, file)
      ? config.artifactFiles[file]
      : null;
  };
  const drawPicture = async (
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const { tagName, backdrop, colorScheme } = params;
    const element = locatePicked(params);
    if (
      element === null ||
      element.tagName.toLowerCase() !== tagName ||
      typeof backdrop !== "string" ||
      (colorScheme !== "light" && colorScheme !== "dark")
    )
      return { picture: null };
    const { maxChars, timeoutMs, mostParts, margin, ...size } = config.picture;
    if (hasUnseen || document.querySelectorAll("*").length > mostParts)
      return { picture: null };
    const timeLimit = AbortSignal.timeout(timeoutMs);
    // One that is too heavy for a drawing is so for the next, and long to read.
    const heavyCanvases = new Set<HTMLCanvasElement>();
    const fileOfCanvas = (canvas: HTMLCanvasElement): string | null => {
      if (heavyCanvases.has(canvas)) return null;
      const file = canvas.toDataURL();
      if (file.length > size.mostBytes) heavyCanvases.add(canvas);
      return file;
    };
    const drawWithin = async (around: number): Promise<DrawnElement | null> => {
      const attempt = new AbortController();
      try {
        const drawn = await given.drawElement(element, {
          ...size,
          isDrawn,
          sizeOfOwnFile,
          fileOfCanvas,
          backdrop,
          colorScheme,
          signal: AbortSignal.any([timeLimit, attempt.signal]),
          margin: around,
        });
        // The page can make such a thing while its files are read.
        return hasUnseen ? null : drawn;
      } catch {
        return null;
      } finally {
        // Files still on their way would keep those of the next one waiting.
        attempt.abort();
      }
    };
    // What cannot be drawn can be beside the element, not in it.
    const drawn = (await drawWithin(margin)) ?? (await drawWithin(0));
    return drawn === null || drawn.picture.length > maxChars
      ? { picture: null }
      : { ...drawn };
  };
  const handlers: Record<
    string,
    (
      params: Record<string, unknown>,
    ) => Record<string, unknown> | Promise<Record<string, unknown>> | null
  > = {
    "traycer/canvas/hit-test": hitTest,
    "traycer/canvas/select-text-range": (params) => {
      selectTextRange(params);
      return {};
    },
    "traycer/canvas/clear-text-selection": () => {
      window.getSelection()?.removeAllRanges();
      return {};
    },
    "traycer/canvas/retype-at": retypeAt,
    "traycer/canvas/set-text-selection-target": setTextSelectionTarget,
    "traycer/canvas/describe-element": describeElement,
    "traycer/canvas/literal-ancestor": literalAncestor,
    "traycer/canvas/text-range-rect": textRangeRect,
    "traycer/canvas/passage-box": passageBox,
    "traycer/canvas/element-box": placeOf,
    "traycer/canvas/draw-element": drawPicture,
    "traycer/canvas/reveal-element": revealElement,
    "traycer/canvas/keep-element-in-view": keepElementInView,
    "traycer/canvas/stamp-tid": stampTid,
    "traycer/canvas/unstamp-tid": unstampTid,
    "traycer/canvas/set-text": setText,
    "traycer/canvas/shift-markers": shiftMarkers,
    "traycer/canvas/show-images": showImages,
    "traycer/canvas/navigate": navigate,
    "traycer/canvas/set-mode": (params) => {
      if (params.mode !== "edit" && params.mode !== "play") return null;
      mode = params.mode;
      if (page) pageModeChanged();
      return {};
    },
    "traycer/canvas/set-covered": (params) => {
      if (typeof params.covered !== "boolean") return null;
      covered = params.covered;
      return {};
    },
    "traycer/canvas/scroll-position": scrollPosition,
    "traycer/canvas/scroll-to": ({ x, y, lists }) => {
      if (typeof x !== "number" || typeof y !== "number") return null;
      window.scrollTo({ left: x, top: y, behavior: "instant" });
      if (Array.isArray(lists)) lists.forEach(scrollList);
      return {};
    },
  };
  const answer = (
    method: unknown,
    params: Record<string, unknown>,
  ): Record<string, unknown> | Promise<Record<string, unknown>> | null =>
    typeof method === "string" && Object.hasOwn(handlers, method)
      ? handlers[method](params)
      : null;
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.source !== host || !ready) return;
    const data = event.data;
    if (
      !record(data) ||
      data.jsonrpc !== "2.0" ||
      !record(data.params) ||
      data.params.nonce !== config.nonce
    )
      return;
    // It wants no answer, and comes without an id for one.
    if (data.method === "traycer/canvas/stop-watching-sight") watchSight(null);
    if (typeof data.id !== "string" && typeof data.id !== "number") return;
    const post = (result: Record<string, unknown>): void =>
      host.postMessage(
        {
          jsonrpc: "2.0",
          id: data.id,
          result: { ...result, nonce: config.nonce },
        },
        "*",
      );
    const result = answer(data.method, data.params);
    if (result instanceof Promise) void result.then(post);
    else if (result !== null) post(result);
  });
  // The zoom script's scrollbar thumbs sit in their own root on a page; they
  // stay draggable, and are not part of the page, while the reader comments.
  const zoomControl = (target: EventTarget | null): boolean =>
    page &&
    target instanceof Element &&
    target.closest("[data-traycer-html-scrollbars]") !== null;
  // Click/submit activation never reaches authored handlers in Edit. A page
  // has no shield over it, so its own click is the reader's pick; a click a
  // key made (no pointer, so `detail` 0) picks nothing.
  const blockEdit = (event: Event): void => {
    if (mode !== "edit" || zoomControl(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (
      page &&
      event.type === "click" &&
      event instanceof MouseEvent &&
      event.button === 0 &&
      event.detail > 0
    )
      notify("traycer/canvas/pick", { x: event.clientX, y: event.clientY });
  };
  window.addEventListener(
    "dblclick",
    (event) => {
      if (
        page ||
        mode !== "edit" ||
        textTarget === null ||
        !textTarget.isConnected ||
        !(event.target instanceof Element) ||
        !textTarget.contains(event.target)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      beginRetype(event.target);
    },
    true,
  );
  window.addEventListener("click", blockEdit, true);
  window.addEventListener("auxclick", blockEdit, true);
  window.addEventListener("submit", blockEdit, true);
  // The rest of a press, which a board's shield keeps from it, is kept from
  // a page's own handlers here. Mouse-down is cancelled too, so a press moves
  // no focus, starts no text selection, opens no select and drags nothing.
  // A touch's start and end are kept from the page but never cancelled:
  // scrolling and pinching are the browser's own, and the zoom script's pinch
  // listens ahead of this. A touch's moves pass, as no page control saw it
  // begin.
  const swallowPagePress = (event: Event): void => {
    if (!page || mode !== "edit" || zoomControl(event.target)) return;
    event.stopImmediatePropagation();
    if (event.type === "mousedown") event.preventDefault();
  };
  for (const type of [
    "pointerdown",
    "pointerup",
    "mousedown",
    "mouseup",
    "dblclick",
    "contextmenu",
  ])
    window.addEventListener(type, swallowPagePress, true);
  for (const type of ["touchstart", "touchend", "touchcancel"])
    window.addEventListener(type, swallowPagePress, {
      capture: true,
      passive: true,
    });
  // What is under a page's pointer, for the app's hover outline, reported at
  // most once a frame and only when it changed. Touch has no hover. The
  // pointer is kept in Play too, so entering Edit under a still pointer asks
  // at once. A scroll moves the page under a still pointer, so it asks again;
  // and it, a resize or a zoom moves every box, so the app measures its
  // outlines and pins again on `layout`.
  let pointer: { x: number; y: number } | null = null;
  let hovered: { element: Element; box: CanvasBox } | null = null;
  let hoverFrame = 0;
  let layoutFrame = 0;
  const sameBox = (a: CanvasBox, b: CanvasBox): boolean =>
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  const reportHover = (): void => {
    hoverFrame = 0;
    if (!page || mode !== "edit") return;
    const found =
      pointer === null ? null : document.elementFromPoint(pointer.x, pointer.y);
    const element = zoomControl(found) ? null : found;
    if (element === null) {
      if (hovered === null) return;
      hovered = null;
      notify("traycer/canvas/hover", { element: null });
      return;
    }
    const box = boxOf(rectOf(element));
    if (hovered?.element === element && sameBox(hovered.box, box)) return;
    hovered = { element, box };
    notify("traycer/canvas/hover", { element: capture(element) });
  };
  const askHover = (): void => {
    if (hoverFrame === 0) hoverFrame = requestAnimationFrame(reportHover);
  };
  const layoutMoved = (): void => {
    if (!page || mode !== "edit") return;
    askHover();
    if (layoutFrame !== 0) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      if (mode === "edit") notify("traycer/canvas/layout", {});
    });
  };
  window.addEventListener(
    "pointermove",
    (event) => {
      if (!page || event.pointerType === "touch") return;
      pointer = { x: event.clientX, y: event.clientY };
      if (mode === "edit") askHover();
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    "pointerout",
    (event) => {
      if (!page || event.relatedTarget !== null) return;
      pointer = null;
      askHover();
    },
    { passive: true },
  );
  window.addEventListener("scroll", layoutMoved, {
    capture: true,
    passive: true,
  });
  window.addEventListener("resize", layoutMoved, { passive: true });
  // The crosshair says a press picks rather than acts; the page's own cursors
  // come back with Play.
  const crosshair = document.createElement("style");
  crosshair.textContent =
    "*, *::before, *::after { cursor: crosshair !important; }";
  const pageModeChanged = (): void => {
    if (mode === "edit") {
      document.head.appendChild(crosshair);
      askHover();
      return;
    }
    crosshair.remove();
    hovered = null;
  };
  const bare = (event: KeyboardEvent): boolean =>
    !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  const forwardShortcut = (event: KeyboardEvent): void =>
    notify("traycer/notifications/shortcut", {
      key: event.key,
      code: event.code,
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
    });
  // Whether this board is the fullscreen one: the app says so in the host
  // context it sends every framed page, and only then does Escape take two
  // steps.
  let fullscreen = false;
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (
      event.source !== host ||
      !record(data) ||
      data.method !== "ui/notifications/host-context-changed" ||
      !record(data.params)
    )
      return;
    const displayMode = data.params.displayMode;
    if (displayMode === "inline" || displayMode === "fullscreen")
      fullscreen = displayMode === "fullscreen";
  });
  // A control that reads arrows itself: it keeps the arrows, and in
  // fullscreen Escape first lets go of it. Of the inputs, only the kinds an
  // arrow moves inside count; a checkbox, a button or a file input that was
  // clicked holds no key.
  const ARROW_INPUT_TYPES = new Set([
    "text",
    "search",
    "url",
    "tel",
    "email",
    "password",
    "number",
    "date",
    "time",
    "datetime-local",
    "month",
    "week",
    "range",
    "radio",
  ]);
  const ARROW_OWNERS =
    "textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],[role=slider],[role=spinbutton],[role=listbox],[role=option],[role=menu],[role=menubar],[role=menuitem],[role=radiogroup],[role=radio],[role=tablist],[role=tab],[role=grid],[role=tree]";
  const ownsArrows = (
    target: EventTarget | null,
  ): target is HTMLElement | SVGElement =>
    (target instanceof HTMLElement || target instanceof SVGElement) &&
    ((target instanceof HTMLInputElement &&
      ARROW_INPUT_TYPES.has(target.type)) ||
      target.closest(ARROW_OWNERS) !== null);
  // Whether the page used a key, read in the task after dispatch. A handler
  // signals use by cancelling the key (`defaultPrevented`); native controls
  // such as a dialog, popover or search field act without a handler and
  // report it through `cancel`, `beforetoggle` or `input` (a dialog's
  // `cancel` fires after dispatch, which is why the verdict waits a task).
  const ANSWER_EVENTS = ["input", "cancel", "beforetoggle"] as const;
  const watchAnswer = (event: KeyboardEvent): (() => boolean) => {
    let heard = false;
    const hear = (): void => {
      heard = true;
    };
    for (const type of ANSWER_EVENTS) window.addEventListener(type, hear, true);
    return () => {
      for (const type of ANSWER_EVENTS)
        window.removeEventListener(type, hear, true);
      return heard || event.defaultPrevented;
    };
  };
  // A bare Escape on a board that is not being tried out is the board's: it
  // steps selection out while editing and leaves comment mode, so the page
  // never keeps it. A page being read keeps its own; one being commented on
  // gives it up to leave the mode. A board being tried out asks its page
  // first, and treats the key as used only on a browser signal (a cancelled
  // key or a native `input`, `cancel` or `beforetoggle` event); otherwise
  // the key goes on to the board. A fullscreen board takes it in two steps:
  // while a control that reads arrows has the keyboard, Escape only lets go
  // of it, so the next arrow steps the board and the next Escape leaves.
  window.addEventListener(
    "keydown",
    (event) => {
      if (isRead() || event.code !== "Escape" || !bare(event)) return;
      const settle = (): void => {
        if (fullscreen && mode === "play" && ownsArrows(event.target)) {
          event.target.blur();
          return;
        }
        forwardShortcut(event);
      };
      if (mode !== "play" || covered) {
        event.preventDefault();
        event.stopImmediatePropagation();
        settle();
        return;
      }
      const answered = watchAnswer(event);
      setTimeout(() => {
        if (!answered()) settle();
      }, 0);
    },
    true,
  );
  // Bare left and right arrows step a fullscreen board through the canvas,
  // but the playing page is asked first: a control that reads arrows itself
  // keeps them, and so does any handler that cancels the key, including a
  // window listener the page added after this prelude ran. The verdict is
  // read in a task, once the whole dispatch is over, so the key is never
  // cancelled here: a page that scrolls on arrows keeps scrolling.
  window.addEventListener("keydown", (event) => {
    if (
      page ||
      mode !== "play" ||
      (event.code !== "ArrowLeft" && event.code !== "ArrowRight") ||
      !bare(event) ||
      ownsArrows(event.target)
    )
      return;
    setTimeout(() => {
      if (!event.defaultPrevented) forwardShortcut(event);
    }, 0);
  });
  // Pinch/modified-wheel belongs to the canvas; ordinary wheel scrolling
  // remains inside the prototype. Coordinates are local CSS pixels.
  document.addEventListener(
    "wheel",
    (event) => {
      if (
        config.canvasLinks === "native" ||
        !event.ctrlKey ||
        event.defaultPrevented
      )
        return;
      event.preventDefault();
      notify("traycer/canvas/zoom", {
        delta: event.deltaY * ([1, 16, innerHeight][event.deltaMode] ?? 1),
        x: event.clientX,
        y: event.clientY,
      });
    },
    { passive: false },
  );
  // A playing board keeps the wheel only while something under the cursor can
  // still scroll in the gesture's direction; otherwise the gesture pans the
  // canvas. One continuous gesture (wheel events under 250ms apart) keeps the
  // target it started with, so momentum never flips a scroll into a fling.
  // True when the element still has room to move by delta on that axis; null
  // when it has nothing to scroll there at all.
  const scrollRoom = (
    target: Element,
    vertical: boolean,
    delta: number,
  ): boolean | null => {
    const size = vertical
      ? target.scrollHeight - target.clientHeight
      : target.scrollWidth - target.clientWidth;
    if (size <= 1) return null;
    const position = vertical ? target.scrollTop : target.scrollLeft;
    // scrollLeft runs 0..size in LTR but -size..0 in an RTL container;
    // scrollTop is 0..size either way.
    const max =
      !vertical && getComputedStyle(target).direction === "rtl" ? 0 : size;
    return delta > 0 ? position < max - 1 : position > max - size + 1;
  };
  // Whether native wheel scroll may act on this element's axis at all: an
  // inner element needs auto/scroll; the viewport scrolls with the root's
  // overflow - or the body's, when the root leaves it visible - and
  // hidden/clip there turns it off however much the content overflows.
  const wheelScrollAllowed = (
    el: Element,
    root: boolean,
    axis: "overflowY" | "overflowX",
  ): boolean => {
    if (!root) {
      const overflow = getComputedStyle(el)[axis];
      return overflow === "auto" || overflow === "scroll";
    }
    const rootOverflow = getComputedStyle(document.documentElement)[axis];
    const effective =
      rootOverflow === "visible"
        ? getComputedStyle(document.body)[axis]
        : rootOverflow;
    return effective !== "hidden" && effective !== "clip";
  };
  const scrollableHere = (start: Element | null, dx: number, dy: number) => {
    const vertical = Math.abs(dy) >= Math.abs(dx);
    const delta = vertical ? dy : dx;
    if (delta === 0) return false;
    for (
      let el: Element | null = start;
      el !== null;
      el =
        el.parentElement ??
        (el === document.documentElement ? null : document.documentElement)
    ) {
      const axis = vertical ? ("overflowY" as const) : ("overflowX" as const);
      // The body is the viewport's scroller only while the root propagates
      // its overflow (root computed visible); under a hidden root a
      // constrained body is an ordinary scroll container judged by its own
      // box.
      const root =
        el === document.documentElement ||
        (el === document.body &&
          getComputedStyle(document.documentElement)[axis] === "visible");
      if (!wheelScrollAllowed(el, root, axis)) continue;
      const room = scrollRoom(
        root ? (document.scrollingElement ?? el) : el,
        vertical,
        delta,
      );
      if (room === true) return true;
      if (root && room === false) return false;
    }
    return false;
  };
  let wheelTarget: "page" | "canvas" | null = null;
  let wheelAt = 0;
  document.addEventListener(
    "wheel",
    (event) => {
      if (
        config.canvasLinks === "native" ||
        mode !== "play" ||
        event.ctrlKey ||
        // A page handler that took the wheel (a map, a carousel) keeps it.
        event.defaultPrevented
      )
        return;
      // Shift turns a one-axis vertical wheel into a horizontal gesture -
      // natively here, and in the canvas outside the frame - so the scroll
      // check and the forwarded pan use the same normalized axes.
      const sideways = event.shiftKey && event.deltaX === 0;
      const dx = sideways ? event.deltaY : event.deltaX;
      const dy = sideways ? 0 : event.deltaY;
      const now = Date.now();
      if (wheelTarget === null || now - wheelAt > 250)
        wheelTarget = scrollableHere(
          event.target instanceof Element ? event.target : null,
          dx,
          dy,
        )
          ? "page"
          : "canvas";
      wheelAt = now;
      if (wheelTarget !== "canvas") return;
      event.preventDefault();
      const unit = [1, 16, innerHeight][event.deltaMode] ?? 1;
      notify("traycer/canvas/pan", { dx: dx * unit, dy: dy * unit });
    },
    { passive: false },
  );
  // Before the ordinary bootstrap's window-bubble link handler drops custom
  // schemes. Page target handlers still get their normal turn in Play.
  document.addEventListener("click", (event) => {
    if (config.canvasLinks === "native") return;
    if (mode !== "play" || event.defaultPrevented || event.button !== 0) return;
    const anchor =
      event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (anchor === null) return;
    const href = anchor.getAttribute("href") ?? "";
    let url: URL;
    try {
      url = new URL(href, document.baseURI);
    } catch {
      return;
    }
    if (url.protocol !== location.protocol || url.host !== location.host)
      return;
    // Native navigation is only the same document's own fragment: a changed
    // query needs the bridge's authorized reload, never a raw load.
    if (
      url.pathname === location.pathname &&
      url.search === location.search &&
      url.hash !== ""
    )
      return;
    event.preventDefault();
    notify("traycer/canvas/relative-link", { href: href.slice(0, 8192) });
  });
  const selectionElement = (range: Range): Element | null => {
    if (hasTextTarget) {
      return textTarget !== null &&
        textTarget.isConnected &&
        textTarget.contains(range.startContainer) &&
        textTarget.contains(range.endContainer)
        ? textTarget
        : null;
    }
    const ancestor = range.commonAncestorContainer;
    const element =
      ancestor instanceof Element ? ancestor : ancestor.parentElement;
    return element === document.body || element === document.documentElement
      ? null
      : element;
  };
  let selectionQueued = false;
  let selectedElement: Element | null = null;
  // A page being read keeps its text selection to itself.
  const reportSelection = (): void => {
    if (selectionQueued || isRead()) return;
    selectionQueued = true;
    requestAnimationFrame(() => {
      selectionQueued = false;
      const selection = window.getSelection();
      if (
        selection === null ||
        selection.isCollapsed ||
        selection.rangeCount !== 1
      ) {
        if (hasTextTarget)
          notify("traycer/canvas/text-selection", { selection: null });
        return;
      }
      const range = selection.getRangeAt(0);
      const element = selectionElement(range);
      if (element === null) {
        if (hasTextTarget)
          notify("traycer/canvas/text-selection", { selection: null });
        return;
      }
      if (selectedElement !== element) {
        if (selectedElement !== null)
          selectionObserver.unobserve(selectedElement);
        selectedElement = element;
        selectionObserver.observe(element);
      }
      const quote = range.toString();
      if (quote.length > 16_000) return;
      const prefix = document.createRange();
      prefix.selectNodeContents(element);
      prefix.setEnd(range.startContainer, range.startOffset);
      const start = prefix.toString().length;
      notify("traycer/canvas/text-selection", {
        element: capture(element),
        start,
        end: start + quote.length,
        quote,
        rects: Array.from(range.getClientRects()).slice(0, 256).map(boxOf),
      });
    });
  };
  const selectionObserver = new ResizeObserver(reportSelection);
  document.addEventListener("selectionchange", reportSelection);
  window.addEventListener("scroll", reportSelection, true);
  window.addEventListener("resize", reportSelection);
  const startupErrors: CanvasPageError[] = [];
  const reportError = (message: string, stack: string | null): void => {
    const error = {
      message: message.slice(0, 2000),
      stack: stack?.slice(0, 8000) ?? null,
    };
    if (!ready) {
      if (startupErrors.length < 8) startupErrors.push(error);
      return;
    }
    notify("traycer/canvas/page-error", error);
  };
  window.addEventListener("error", (event) => {
    const error: unknown = event.error;
    reportError(
      String(event.message),
      error instanceof Error ? (error.stack ?? null) : null,
    );
  });
  window.addEventListener("unhandledrejection", (event) => {
    const error: unknown = event.reason;
    reportError(
      error instanceof Error ? error.message : String(error),
      error instanceof Error ? (error.stack ?? null) : null,
    );
  });
  window.addEventListener(
    "load",
    () => {
      ready = true;
      // The ordinary bootstrap registered its load listener first, so its
      // nonce proof precedes these diagnostics on the same message channel.
      for (const error of startupErrors.splice(0))
        notify("traycer/canvas/page-error", { ...error });
      selectionObserver.observe(document.documentElement);
      // A board that waits out of sight paints nothing. The browser hands out
      // this entry once the first paint is on the screen, however long a large
      // board takes to draw, which no animation frame can tell.
      new PerformanceObserver((_entries, observer) => {
        observer.disconnect();
        notify("traycer/canvas/painted", {});
      }).observe({ type: "paint", buffered: true });
    },
    { once: true },
  );
}

const PRELUDE_LIMITS = {
  scrolledListsMax: CANVAS_SCROLLED_LISTS_MAX,
  scrolledListsMaxBytes: CANVAS_SCROLLED_LISTS_MAX_BYTES,
  listSelectorMaxChars: CANVAS_LIST_SELECTOR_MAX_CHARS,
  pageTextRules: PAGE_TEXT_RULES,
  readPageMaxChars: SEARCHED_PAGE_MAX_CHARS,
  picture: CANVAS_PICTURE,
} as const;

/** Only the artifact composer imports this; the ordinary loader stays small. */
export function buildCanvasPrelude(
  nonce: string,
  artifactFiles: Readonly<Record<string, number>>,
  hasClosedShadow: boolean,
): string {
  return renderCanvasPrelude({
    nonce,
    artifactFiles,
    hasClosedShadow,
    ...PRELUDE_LIMITS,
    styleProperties: CANVAS_STYLE_PROPERTIES,
  });
}

export function buildHtmlSelectionPrelude(
  nonce: string,
  artifactFiles: Readonly<Record<string, number>>,
  hasClosedShadow: boolean,
): string {
  return renderCanvasPrelude({
    nonce,
    artifactFiles,
    hasClosedShadow,
    ...PRELUDE_LIMITS,
    styleProperties: CANVAS_STYLE_PROPERTIES,
    canvasLinks: "native",
  });
}

function renderCanvasPrelude(config: CanvasBootstrapConfig): string {
  const json = JSON.stringify(config)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  const given = Object.entries(GIVEN_FUNCTIONS)
    .map(([name, source]) => `${name}:${source.toString()}`)
    .join(",");
  return `<script>(${canvasBootstrap.toString()})(${json},{${given}});</script>`;
}
