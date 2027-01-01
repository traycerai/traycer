// Shared by the app and the standalone loader bundle. Keep runtime imports
// limited to assets: the loader must not pull in app code.
import FIGTREE_FONT_URL from "@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2?inline";
import { PICTURE_IN_PICTURE_SETTLE_MS } from "../picture-in-picture-return";
import { PAGE_INSET_TOP_VARIABLE } from "./theme-map";

const INITIAL_DOCTYPE = /^\s*<!doctype(?:\s+[^>]*)?>/i;

export interface LoaderShortcut {
  readonly code: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export interface LoaderTheme {
  readonly appliesToRoot: boolean;
  readonly colorScheme: "light" | "dark";
  readonly background: string | null;
  readonly variables: readonly (readonly [string, string])[];
}

/**
 * A served plain-html artifact is a folder of pages: `"found"` lets a link to
 * a sibling page navigate the frame and reports which page is showing, and
 * `"missing"` is the stand-in the artifact server composes for a page the
 * folder lacks. A listed page whose bytes have yet to arrive is `"waiting"`;
 * a refusal is `"unreachable"` and only the reader may try it again.
 * `null` for loader documents and canvas boards, whose
 * links the app handles itself.
 */
export type ArtifactPageRole =
  | "found"
  | "missing"
  | "waiting"
  | "unreachable"
  | null;

export interface LoaderResource {
  readonly canvas?: boolean;
  /** Trusted served-document extension; the standalone loader supplies none. */
  readonly extraScript?: string;
  readonly html: string;
  readonly csp: string | null;
  readonly nonce: string;
  readonly theme: LoaderTheme;
  readonly shortcuts: readonly LoaderShortcut[];
  readonly artifactPage: ArtifactPageRole;
  readonly artifactPageFolders?: readonly string[];
}

interface BootstrapConfig {
  readonly canvas: boolean;
  readonly nonce: string;
  readonly shortcuts: readonly LoaderShortcut[];
  readonly paintBackground: boolean;
  /** False for an MCP App, which applies the host context's theme itself. */
  readonly applyTheme: boolean;
  readonly artifactPage: ArtifactPageRole;
  readonly artifactPageFolders: readonly string[];
  /** The page's starting `--traycer-page-inset-top`, or `""` for none. */
  readonly pageInset: string;
  readonly pictureInPictureSettleMs: number;
}

/**
 * Runs FIRST inside the written document, before any of the page's own
 * markup. It owns what the app needs from every page: size, links, the
 * forwarded app shortcuts, live theme changes, a liveness answer, and the
 * ready signal carrying the nonce the app armed its trust guard with.
 * Serialized into the document with `Function.prototype.toString`, so it may
 * not close over anything outside its own body.
 */
function bootstrapMain(config: BootstrapConfig): void {
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;
  const script = document.currentScript;
  if (script !== null) script.remove();
  const host = window.parent;
  const send = (message: Record<string, unknown>): void => {
    host.postMessage(message, "*");
  };
  const notify = (method: string, params: Record<string, unknown>): void => {
    send({ jsonrpc: "2.0", method, params });
  };
  const servedArtifact = config.artifactPage !== null || config.canvas;
  if (servedArtifact)
    notify("traycer/notifications/document-started", { nonce: config.nonce });
  // Load waits for media. Only the app knows when the load budget is paused.
  if (servedArtifact) {
    const interval = window.setInterval(tick, 5_000);
    function tick(): void {
      notify("traycer/notifications/document-loading", { nonce: config.nonce });
    }
    tick();
    window.addEventListener("load", () => window.clearInterval(interval), {
      once: true,
    });
  }
  let loaded = false;
  let lastWidth = -1;
  let lastHeight = -1;
  let lastOverflow: boolean | undefined;
  let linkRequestId = 0;
  // While the app holds the window's fullscreen, bare Escape is the host's:
  // it is how the reader (and the phone's back button) leaves.
  let fullscreen = false;

  const measureHeight = (): number => {
    // `document.body` is typed non-null but is absent in a frameset.
    const body = document.querySelector("body");
    const root = document.documentElement;
    let bodyHeight = 0;
    if (body !== null) {
      const style = window.getComputedStyle(body);
      const margins =
        (Number.parseFloat(style.marginTop) || 0) +
        (Number.parseFloat(style.marginBottom) || 0);
      bodyHeight =
        Math.max(body.offsetHeight, body.getBoundingClientRect().height) +
        margins;
    }
    const overflowHeight =
      root.scrollHeight > root.clientHeight ? root.scrollHeight : 0;
    return Math.ceil(Math.max(bodyHeight, overflowHeight));
  };

  const reportSize = (): void => {
    // A stand-in has no page content to measure.
    if (config.artifactPage !== null && config.artifactPage !== "found") return;
    const height = measureHeight();
    const width = Math.ceil(document.documentElement.scrollWidth);
    // The body box is measured before zoom. The viewport's actual scroll
    // range also accounts for zoom and the browser's pixel rounding.
    const root = document.scrollingElement ?? document.documentElement;
    const overflows =
      config.artifactPage === "found" && root.clientHeight > 0
        ? root.scrollHeight > root.clientHeight
        : undefined;
    if (
      height === lastHeight &&
      width === lastWidth &&
      overflows === lastOverflow
    )
      return;
    lastHeight = height;
    lastWidth = width;
    lastOverflow = overflows;
    notify("ui/notifications/size-changed", { width, height, overflows });
  };

  // An artifact page in a tile opens below the app's floating controls. The
  // space is padding on the page's root, so it scrolls away with the page,
  // from a rule of this script's own, `!important` so a page's own reset of
  // `html` cannot take it back.
  // - Never the root's inline style: written while the page is still parsing,
  //   that claims the root's `style` attribute, and the parser then drops the
  //   one on the page's own `<html>` tag.
  // - `border-box`, so the space comes out of a root sized to the window
  //   (`html, body { height: 100% }`) instead of pushing that page's bottom
  //   edge out of a window it may not let scroll.
  // - The rule restates the variable, so a page reading it (the viewer's
  //   scrollbar) sees 0px once the app drops it, not the first document's.
  // A page the app has no controls over gets no rule.
  const insetRule = document.createElement("style");
  const applyPageInset = (inset: string): void => {
    if (config.artifactPage === null) return;
    if (!/^\d+(?:\.\d+)?px$/.test(inset)) {
      insetRule.textContent = ":root{--traycer-page-inset-top:0px !important}";
      return;
    }
    insetRule.textContent = `:root{--traycer-page-inset-top:${inset} !important;padding-top:${inset} !important;box-sizing:border-box !important}`;
    if (!insetRule.isConnected) document.head.append(insetRule);
  };
  applyPageInset(config.pageInset);

  // A later theme change restyles the page without a reload: the same
  // variables the first paint took from the loader, applied to :root.
  const applyHostContext = (context: Record<string, unknown>): void => {
    const root = document.documentElement;
    if (
      context.displayMode === "inline" ||
      context.displayMode === "fullscreen"
    ) {
      fullscreen = context.displayMode === "fullscreen";
    }
    if (!config.applyTheme) return;
    if (context.theme === "light" || context.theme === "dark") {
      root.style.colorScheme = context.theme;
    }
    const styles = context.styles;
    if (!isObject(styles) || !isObject(styles.variables)) return;
    for (const [name, value] of Object.entries(styles.variables)) {
      if (/^--[a-z0-9-]+$/.test(name) && typeof value === "string") {
        root.style.setProperty(name, value);
      }
    }
    // The app drops the variable once its controls need no room, so its
    // absence from a full set of variables is what clears the space.
    const inset = styles.variables["--traycer-page-inset-top"];
    if (typeof inset !== "string") {
      root.style.removeProperty("--traycer-page-inset-top");
    }
    applyPageInset(typeof inset === "string" ? inset : "");
    const background = styles.variables["--color-background-primary"];
    if (config.paintBackground && typeof background === "string") {
      root.style.background = background;
    }
  };

  // A video left its floating picture-in-picture window. The window's
  // minimise and Back to tab buttons leave it playing, and the app then
  // brings the reader back to this page; its Close button pauses it a moment
  // after the leave, so the play state is read once that pause has landed.
  // Entering is reported too, so the app can tell a video that took the
  // window over from a reader leaving it. Only the browser's own events
  // count: a page script's `dispatchEvent` reports nothing, though that
  // proves no window floated, since the page can post the report itself.
  window.addEventListener(
    "enterpictureinpicture",
    (event) => {
      if (!event.isTrusted) return;
      notify("traycer/notifications/picture-in-picture-entered", {
        nonce: config.nonce,
      });
    },
    true,
  );
  window.addEventListener(
    "leavepictureinpicture",
    (event) => {
      const video = event.target;
      if (!event.isTrusted || !(video instanceof HTMLVideoElement)) return;
      window.setTimeout(() => {
        if (video.paused) return;
        notify("traycer/notifications/picture-in-picture-left", {
          nonce: config.nonce,
        });
      }, config.pictureInPictureSettleMs);
    },
    true,
  );

  window.addEventListener("error", (event) => {
    if (loaded) return;
    notify("traycer/notifications/early-error", {
      message: String(event.message).slice(0, 500),
    });
  });

  // The app is pulling its own navigation preview over this page, so nothing
  // in the page may scroll until it says otherwise.
  let heldStill = false;
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.source !== host) return;
    const data = event.data;
    if (!isObject(data)) return;
    if (data.method === "ui/notifications/host-context-changed") {
      if (isObject(data.params)) applyHostContext(data.params);
      return;
    }
    if (data.method === "traycer/history-gesture/hold") {
      heldStill = isObject(data.params) && data.params.held === true;
      return;
    }
    if (data.method !== "ping") return;
    if (typeof data.id !== "string" && typeof data.id !== "number") return;
    send({ jsonrpc: "2.0", id: data.id, result: {} });
  });

  // Capture phase, registered before any page script: a forwarded app chord
  // (and bare Escape while fullscreen) never reaches the page. Every other
  // key stays the page's.
  window.addEventListener(
    "keydown",
    (event) => {
      const match = config.shortcuts.some(
        (chord) =>
          event.code === chord.code &&
          event.ctrlKey === chord.ctrl &&
          event.metaKey === chord.meta &&
          event.altKey === chord.alt &&
          event.shiftKey === chord.shift,
      );
      // A canvas board's own script takes bare Escape in every mode and
      // decides what it does there, fullscreen included.
      const exitFullscreen =
        fullscreen &&
        !config.canvas &&
        event.code === "Escape" &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey;
      if (!match && !exitFullscreen) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      notify("traycer/notifications/shortcut", {
        key: event.key,
        code: event.code,
        alt: event.altKey,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
        shift: event.shiftKey,
      });
    },
    true,
  );

  // A wheel or swipe the page cannot use chains to the transcript that holds
  // the frame, but the transcript cannot see input in another document and
  // would take that move for layout and pull back to the latest message.
  // A wheel nothing in the page can scroll by is cancelled and handed to the
  // app, which notes the reader's gesture before it scrolls: a relayed note
  // alone can lose the race to the chained scroll. A page that handled the
  // wheel itself (`preventDefault`) keeps it. The hand-over also says whether
  // the cancel took and which way the page could still scroll, which is what
  // lets the app's back/forward swipe treat this page like its own content.
  const canScrollInside = (
    // The event's whole path: its target names only a shadow root's host, and
    // so does the path of a closed one.
    path: readonly EventTarget[],
    vertical: boolean,
    delta: number,
  ): boolean => {
    for (const element of path) {
      if (!(element instanceof Element)) continue;
      const style = window.getComputedStyle(element);
      const overflow = vertical ? style.overflowY : style.overflowX;
      if (
        element === document.scrollingElement ||
        /auto|scroll|overlay/.test(overflow)
      ) {
        const position = vertical ? element.scrollTop : element.scrollLeft;
        const room = vertical
          ? element.scrollHeight - element.clientHeight
          : element.scrollWidth - element.clientWidth;
        if (delta < 0 ? position > 0 : position < room - 1) return true;
      }
    }
    return false;
  };
  window.addEventListener(
    "wheel",
    (event) => {
      if (heldStill) {
        event.preventDefault();
        return;
      }
      if (event.defaultPrevented || event.ctrlKey) return;
      const vertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX);
      const delta = vertical ? event.deltaY : event.deltaX;
      const path = event.composedPath();
      if (delta === 0 || canScrollInside(path, vertical, delta)) {
        return;
      }
      event.preventDefault();
      notify("traycer/notifications/wheel", {
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        cancelable: event.cancelable,
        ownsBack: canScrollInside(path, false, -1),
        ownsForward: canScrollInside(path, false, 1),
      });
    },
    { passive: false },
  );
  // A swipe cannot be handed over without losing its momentum, so it chains
  // natively and only its direction is reported. The browser gives a swipe
  // to the scroller that can take its first move, for the whole contact: one
  // the page scrolls never reaches the transcript, and reporting it would
  // leave the transcript waiting for a scroll that never comes.
  let touchY: number | null = null;
  let swipeChains: boolean | null = null;
  window.addEventListener(
    "touchstart",
    (event) => {
      touchY = event.touches.item(0)?.clientY ?? null;
      swipeChains = null;
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    "touchmove",
    (event) => {
      const clientY = event.touches.item(0)?.clientY;
      const previous = touchY;
      if (clientY === undefined || previous === null) return;
      touchY = clientY;
      if (clientY === previous) return;
      swipeChains ??= !canScrollInside(
        event.composedPath(),
        true,
        previous - clientY,
      );
      if (!swipeChains) return;
      notify("traycer/notifications/scroll-gesture", {
        direction: clientY < previous ? "toward-end" : "away-from-end",
      });
    },
    { capture: true, passive: true },
  );
  const clearTouch = (): void => {
    touchY = null;
  };
  window.addEventListener("touchend", clearTouch, {
    capture: true,
    passive: true,
  });
  window.addEventListener("touchcancel", clearTouch, {
    capture: true,
    passive: true,
  });

  // The page's own reveals stay in the frame. A native reveal scrolls every
  // scroller holding the element, the transcript around the frame included,
  // and only the reader's input may move the transcript. Each reveal walks
  // this document's scrollers the way the browser does: the element's
  // scroll-margin, each scroller's scroll-padding, the caller's alignment
  // and behaviour. A canvas board keeps the native reveal: no transcript
  // holds it, and a fullscreen board's stage scrolls outside the frame.
  type Align = "start" | "center" | "end" | "nearest" | "center-if-needed";
  type Native = (this: unknown, ...args: unknown[]) => unknown;
  const isNative = (value: unknown): value is Native =>
    typeof value === "function";
  const scrollElementTo: unknown = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollTo",
  )?.value;
  const shadowMode: unknown = Reflect.get(
    Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "mode") ?? {},
    "get",
  );
  const pixels = (value: string): number =>
    value.endsWith("px") ? Number.parseFloat(value) || 0 : 0;
  // Boxes are measured on screen, while lengths in a style and a scroller's own
  // sizes and offsets count in the element's pixels. Taken as the same where a
  // browser doesn't tell an element's zoom.
  const zoomOf = (element: Element): number => {
    const zoom: unknown = element.currentCSSZoom;
    return typeof zoom === "number" && Number.isFinite(zoom) && zoom > 0
      ? zoom
      : 1;
  };
  // Spans are `[near, far]` along one axis.
  const nearestDelta = (
    [near, far]: readonly [number, number],
    [portNear, portFar]: readonly [number, number],
  ): number => {
    // Covering the port: already as far in view as it can be.
    if (near < portNear && far > portFar) return 0;
    const size = far - near;
    const port = portFar - portNear;
    if ((near < portNear && size < port) || (far > portFar && size > port))
      return near - portNear;
    if ((near < portNear && size > port) || (far > portFar && size < port))
      return far - portFar;
    return 0;
  };
  const alignDelta = (
    align: Align,
    target: readonly [number, number],
    port: readonly [number, number],
  ): number => {
    const [near, far] = target;
    const [portNear, portFar] = port;
    const center = (near + far - portNear - portFar) / 2;
    if (align === "start") return near - portNear;
    if (align === "end") return far - portFar;
    if (align === "center") return center;
    // Wholly out of view: centred. Partly: brought in at the nearer edge.
    // In view: left as it is.
    if (align === "center-if-needed" && (far <= portNear || near >= portFar))
      return center;
    return nearestDelta(target, port);
  };
  // Closed roots, kept at creation. A closed root is unreachable from its
  // host afterwards, and `assignedSlot` is null for the content slotted
  // into one, so without this the walk below cannot see the slot and misses
  // every scroller between it and the host.
  const closedRoots = new WeakMap<Element, ShadowRoot>();
  // The slot the engine assigned this element to inside its parent's closed
  // root, read from the slot's side, which a closed root does not hide.
  const slotInClosedRoot = (
    element: Element,
    parent: Element,
  ): Element | null => {
    const root = closedRoots.get(parent);
    if (root === undefined) return null;
    const slots = root.querySelectorAll<HTMLSlotElement>("slot");
    for (let i = 0; i < slots.length; i += 1) {
      if (slots[i].assignedNodes().includes(element)) return slots[i];
    }
    return null;
  };
  // The flat-tree parent, so an element in a shadow root reaches the
  // scrollers outside it, and one slotted into a shadow root reaches the
  // scrollers inside it.
  const parentOf = (element: Element): Element | null => {
    if (element.assignedSlot !== null) return element.assignedSlot;
    const parent = element.parentElement;
    if (parent !== null) return slotInClosedRoot(element, parent) ?? parent;
    const root = element.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  // Nothing inside skipped contents is scrolled to: an ancestor's
  // `content-visibility: hidden` skips what is inside it, and the engine
  // reveals nothing in there however much room the page leaves around it.
  // A target in there still has a client rect, so the rect above cannot
  // tell.
  //
  // `checkVisibility` is the engine's own answer to that, and the only one
  // worth asking. The direction relied on is one way: wherever it is false
  // the engine reveals nothing. It is true for some the engine declines to
  // scroll to anyway, a `position: fixed` target among them, which this
  // leaves exactly as it found them. Reading the ancestors' computed style
  // cannot replace it:
  // `content-visibility` applies only where layout containment can, and the
  // computed `display` does not say where that is — `<svg>` and a plain
  // `<label>` are both `inline`, and the engine skips the first and ignores
  // the second. It is also computed over the real flat tree, so it sees a
  // root no walk from here can reach, a `<details>` among them: the walk
  // enters a closed root only where the page created it through
  // `attachShadow`, and a UA root is never created that way.
  //
  // Default options are the question being asked. They answer false for a
  // box that is not generated and for skipped contents, and leave out
  // `visibility`, `opacity` and the off-screen skipping of a
  // `content-visibility: auto` ancestor, each of which the engine reveals
  // into. An element's own `hidden` skips only what is inside it, so the
  // element itself still answers true.
  //
  // Without checkVisibility, leave the decision to the client rect check.
  const isSkipped = (target: Element): boolean =>
    "checkVisibility" in target && !target.checkVisibility();
  // Containment of any kind, on the root or on the body. `contain` names it;
  // `container-type` and `content-visibility` apply it without naming it, and
  // leave `contain` itself `none`.
  //
  // `contain` is a closed grammar, so it is read by the keywords that mean
  // containment, and the empty string an engine answers for a property it
  // does not know is no containment. `container-type` is an open one, grown
  // twice already, so it is read the other way round: the values that contain
  // nothing are named, and everything else contains.
  //
  // `content-visibility: hidden` contains too, and is left out because it
  // cannot change the answer. This is asked only of the root and the body,
  // and only to decide whether the walk treats the body as a scroller of
  // its own — which matters only when the body is an ancestor of the
  // target, and a target under a `hidden` root or body is skipped contents,
  // which `isSkipped` has already turned the reveal back for. So whenever a
  // `hidden` here would matter, the reveal is over. `auto` is containment
  // the engine does reveal into, and counts.
  const contains = (element: Element | null): boolean => {
    if (element === null) return false;
    const style = window.getComputedStyle(element);
    return (
      /size|layout|style|paint|content|strict/.test(style.contain) ||
      (style.containerType !== "" &&
        !/^(?:normal|scroll-state)$/.test(style.containerType)) ||
      /auto/.test(style.contentVisibility)
    );
  };
  // With the root's overflow `visible` and containment on neither, the body's
  // overflow is the viewport's and the body is no scroller of its own. Any
  // containment on either keeps that overflow the body's.
  const bodyOverflowIsViewports = (): boolean => {
    const rootStyle = window.getComputedStyle(document.documentElement);
    return (
      rootStyle.overflowX === "visible" &&
      rootStyle.overflowY === "visible" &&
      !contains(document.documentElement) &&
      // The body or the frameset, whichever opens the document: the element
      // the engine reads this overflow and containment from. `document.body`
      // is typed non-null but is null before it parses and once it is
      // removed.
      !contains(document.body)
    );
  };
  const scrollsItself = (
    element: Element,
    style: CSSStyleDeclaration,
    bodyPropagates: boolean,
  ): boolean =>
    !(element === document.body && bodyPropagates) &&
    /auto|scroll|hidden|overlay/.test(style.overflowX + style.overflowY);
  const reveal = (
    target: Element,
    block: Align,
    inline: Align,
    behavior: ScrollBehavior,
  ): void => {
    // `isSkipped` first: it is a read of what the engine already knows,
    // while `getClientRects` lays out the subtree to answer, which for
    // skipped contents is the very work the page asked not to do.
    if (isSkipped(target) || target.getClientRects().length === 0) return;
    const margin = window.getComputedStyle(target);
    const rect = target.getBoundingClientRect();
    const targetZoom = zoomOf(target);
    let top = rect.top - pixels(margin.scrollMarginTop) * targetZoom;
    let bottom = rect.bottom + pixels(margin.scrollMarginBottom) * targetZoom;
    let left = rect.left - pixels(margin.scrollMarginLeft) * targetZoom;
    let right = rect.right + pixels(margin.scrollMarginRight) * targetZoom;
    const viewport = document.scrollingElement;
    const bodyPropagates = bodyOverflowIsViewports();
    for (
      let scroller = parentOf(target);
      scroller !== null;
      scroller = parentOf(scroller)
    ) {
      const style = window.getComputedStyle(scroller);
      if (
        scroller !== viewport &&
        !scrollsItself(scroller, style, bodyPropagates)
      ) {
        continue;
      }
      const box =
        scroller === viewport
          ? { top: 0, left: 0 }
          : scroller.getBoundingClientRect();
      const styleZoom = zoomOf(scroller);
      // The viewport's own size and offsets are on screen already.
      const zoom = scroller === viewport ? 1 : styleZoom;
      const portTop =
        box.top + (scroller === viewport ? 0 : scroller.clientTop * zoom);
      const portLeft =
        box.left + (scroller === viewport ? 0 : scroller.clientLeft * zoom);
      const deltaY = alignDelta(
        block,
        [top, bottom],
        [
          portTop + pixels(style.scrollPaddingTop) * styleZoom,
          portTop +
            scroller.clientHeight * zoom -
            pixels(style.scrollPaddingBottom) * styleZoom,
        ],
      );
      const deltaX = alignDelta(
        inline,
        [left, right],
        [
          portLeft + pixels(style.scrollPaddingLeft) * styleZoom,
          portLeft +
            scroller.clientWidth * zoom -
            pixels(style.scrollPaddingRight) * styleZoom,
        ],
      );
      const roomY = scroller.scrollHeight - scroller.clientHeight;
      const roomX = scroller.scrollWidth - scroller.clientWidth;
      // A right-to-left scroller's offsets run from -room to 0.
      const minX = style.direction === "rtl" ? -roomX : 0;
      const fromY = scroller.scrollTop;
      const fromX = scroller.scrollLeft;
      const toY = Math.max(0, Math.min(fromY + deltaY / zoom, roomY));
      const toX = Math.max(minX, Math.min(fromX + deltaX / zoom, minX + roomX));
      if ((toY === fromY && toX === fromX) || !isNative(scrollElementTo)) {
        continue;
      }
      scrollElementTo.call(scroller, { top: toY, left: toX, behavior });
      top -= (toY - fromY) * zoom;
      bottom -= (toY - fromY) * zoom;
      left -= (toX - fromX) * zoom;
      right -= (toX - fromX) * zoom;
    }
  };
  // Same name, length and descriptor as the native; only its source text
  // (`Function.prototype.toString`) tells them apart.
  const replace = (
    owner: object,
    name: string,
    wrap: (native: Native) => Native,
  ): void => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name);
    const native: unknown = descriptor?.value;
    if (descriptor === undefined || !isNative(native)) return;
    const replacement = wrap(native);
    Object.defineProperty(replacement, "name", { value: native.name });
    Object.defineProperty(replacement, "length", { value: native.length });
    Object.defineProperty(owner, name, { ...descriptor, value: replacement });
  };
  const alignOf = (value: unknown, fallback: Align): Align =>
    value === "start" ||
    value === "center" ||
    value === "end" ||
    value === "nearest"
      ? value
      : fallback;
  if (!config.canvas) {
    // Kept at creation, the only moment a closed root is in reach. The page
    // gets the engine's own root back and `shadowRoot` stays null for it,
    // so nothing it can read about its own roots changes.
    //
    // Nothing the capture does may reach the page. The root is attached by
    // the time it runs, so anything of the page's it called could answer
    // differently or throw, and a throw there would fail an `attachShadow`
    // that had already succeeded. So the mode comes from the getter taken
    // above, before the page ran, and never from the dictionary the engine
    // has already converted or from an accessor the page can replace; and
    // whatever else goes wrong, the page still gets its root.
    replace(
      Element.prototype,
      "attachShadow",
      (native) =>
        function (this: unknown, ...args: unknown[]): unknown {
          const root: unknown = native.apply(this, args);
          try {
            if (
              this instanceof Element &&
              root instanceof ShadowRoot &&
              isNative(shadowMode) &&
              shadowMode.call(root) === "closed"
            ) {
              closedRoots.set(this, root);
            }
          } catch {
            // Not kept, so the walk reaches this root's slots no better
            // than it did before any of this. The page is none the wiser.
          }
          return root;
        },
    );
    replace(
      Element.prototype,
      "scrollIntoView",
      (native) =>
        function (this: unknown, ...args: unknown[]): unknown {
          if (!(this instanceof Element)) return native.apply(this, args);
          const options = args[0];
          if (!isObject(options)) {
            reveal(
              this,
              options === false ? "end" : "start",
              "nearest",
              "auto",
            );
            return undefined;
          }
          reveal(
            this,
            alignOf(options.block, "start"),
            alignOf(options.inline, "nearest"),
            options.behavior === "smooth" || options.behavior === "instant"
              ? options.behavior
              : "auto",
          );
          return undefined;
        },
    );
    replace(
      Element.prototype,
      "scrollIntoViewIfNeeded",
      (native) =>
        function (this: unknown, ...args: unknown[]): unknown {
          if (!(this instanceof Element)) return native.apply(this, args);
          const align = args[0] === false ? "nearest" : "center-if-needed";
          reveal(this, align, align, "auto");
          return undefined;
        },
    );
    // A focus the caller lets scroll is revealed as the browser reveals it
    // (centred when out of view), inside the frame only. Focus is read from
    // the active element of the element's own document or shadow root, open
    // or closed: `:focus` matches only while the frame itself has focus, and
    // the reader may be typing in the app around it.
    const isFocused = (element: Element): boolean => {
      const root = element.getRootNode();
      return (
        (root instanceof Document || root instanceof ShadowRoot) &&
        root.activeElement === element
      );
    };
    const focusables: { readonly prototype: Element }[] = [
      HTMLElement,
      SVGElement,
    ];
    if ("MathMLElement" in window) focusables.push(MathMLElement);
    for (const focusable of focusables) {
      replace(
        focusable.prototype,
        "focus",
        (native) =>
          function (this: unknown, ...args: unknown[]): unknown {
            const options = args[0];
            if (
              !(this instanceof Element) ||
              (isObject(options) && options.preventScroll === true)
            ) {
              return native.apply(this, args);
            }
            const wasFocused = isFocused(this);
            native.apply(this, [
              { ...(isObject(options) ? options : {}), preventScroll: true },
            ]);
            if (!wasFocused && isFocused(this)) {
              reveal(this, "center-if-needed", "center-if-needed", "auto");
            }
            return undefined;
          },
      );
    }
  }

  // A site shared by an artifact's mounts (the desktop's) names the mount
  // ahead of the tree path as `/m/<mountId>`; a host that names the mount
  // itself has no such prefix.
  const mountInPath = /^\/m\/[a-z0-9]+(?=\/)/;
  const mountPrefix = location.host.includes("--")
    ? ""
    : (mountInPath.exec(location.pathname)?.[0] ?? "");

  // Links the frame follows itself: an anchor within this page, and on a
  // served artifact page a `.html` page in a folder that holds this artifact's
  // pages, which loads through the same server and prelude. Any other file
  // would load without the prelude and never prove itself to the app, and so
  // would an artifact nested inside this one, which has a folder of its own.
  const followsInFrame = (url: URL): boolean => {
    if (url.protocol !== location.protocol || url.host !== location.host) {
      return false;
    }
    if (url.pathname === location.pathname) return url.hash !== "";
    if (config.artifactPage === null) return false;
    let targetPath: string;
    try {
      targetPath = decodeURIComponent(url.pathname);
    } catch {
      return false;
    }
    const targetFolder = targetPath.slice(0, targetPath.lastIndexOf("/") + 1);
    return (
      config.artifactPageFolders.some(
        (folder) => mountPrefix + folder === targetFolder,
      ) &&
      (/\.html?$/i.test(targetPath) || targetPath.endsWith("/"))
    );
  };

  // A root-absolute link resolves against the site and drops the mount. This
  // puts it back, so the link names a place under this frame's own mount. A
  // path that already names a mount, this one or another, is left as written:
  // prefixed again it would name a place under this mount the link never did.
  const throughOwnMount = (url: URL): URL => {
    if (
      mountPrefix === "" ||
      url.protocol !== location.protocol ||
      url.host !== location.host ||
      mountInPath.test(url.pathname)
    )
      return url;
    const mounted = new URL(url.href);
    mounted.pathname = mountPrefix + url.pathname;
    return mounted;
  };

  const stayInFrame = (anchor: Element, authored: URL, target: URL): void => {
    if (target !== authored) anchor.setAttribute("href", target.href);
    // The sandbox has no popup permission. Override explicit and inherited
    // targets so a page inside this artifact always stays in its frame.
    anchor.setAttribute("target", "_self");
  };

  // Safari on a phone opens a long-pressed link by itself, outside the page's
  // service worker: its preview reads "Not found", and "Open" covers the app.
  // Only the website is served over `https:`; the app shells keep their menu.
  if (location.protocol === "https:") {
    const callout = document.createElement("style");
    callout.textContent = "a[href]{-webkit-touch-callout:none}";
    document.head.append(callout);
  }

  // A sandbox page may send a form nowhere (`form-action 'none'`), but Chrome
  // asks the framing page's `frame-src` first and paints its error page over a
  // served page that tries. So the send is refused here, before it starts.
  // `method="dialog"` sends nothing and closes its dialog. Bubble phase, as
  // for clicks below: a page's own handlers see the event untouched.
  // ponytail: a handler that stops propagation without preventing the default
  // still reaches the error page.
  const closesDialog = (method: string | null | undefined): boolean =>
    method?.toLowerCase() === "dialog";
  window.addEventListener("submit", (event: SubmitEvent) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const method =
      event.submitter?.getAttribute("formmethod") ??
      form.getAttribute("method");
    if (!closesDialog(method)) event.preventDefault();
  });
  // `form.submit()` fires no event.
  const nativeSubmit: unknown = Reflect.get(
    HTMLFormElement.prototype,
    "submit",
  );
  HTMLFormElement.prototype.submit = function (this: HTMLFormElement): void {
    if (
      closesDialog(this.getAttribute("method")) &&
      typeof nativeSubmit === "function"
    )
      Reflect.apply(nativeSubmit, this, []);
  };

  // Bubble phase on window, so a page that handles its own clicks (and calls
  // preventDefault) keeps them.
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    // By the path, as the target of a link in a shadow root is the root's host.
    const anchor = event
      .composedPath()
      .find(
        (element): element is Element =>
          element instanceof Element && element.matches("a[href]"),
      );
    if (anchor === undefined) return;
    const linkHref = anchor.getAttribute("href") ?? "";
    let authored: URL;
    try {
      authored = new URL(linkHref, document.baseURI);
    } catch {
      return;
    }
    const url = throughOwnMount(authored);
    if (followsInFrame(url)) {
      stayInFrame(anchor, authored, url);
      return;
    }
    event.preventDefault();
    // Another place in the artifacts tree, or a file of this artifact that is
    // not a page. The app answers it: it can see the tree, and the frame cannot
    // load another artifact's page with this prelude in it. The href goes as
    // authored, because the resolved URL has already lost any `../` that
    // walked above the tree's root. A link to this same page (`#`, `?tab=2`)
    // leads nowhere else and is dropped. Either way it never reaches
    // `ui/open-link`, whose `https:` it shares on Android.
    //
    // Only a trusted click is reported, so a page that calls `click()` or
    // `dispatchEvent` opens nothing; Enter on a focused link is trusted.
    // That is no proof the reader clicked: the page's own script can read
    // the nonce and post this report itself.
    if (
      config.artifactPage !== null &&
      url.protocol === location.protocol &&
      url.host === location.host
    ) {
      if (url.pathname !== location.pathname && event.isTrusted) {
        notify("traycer/notifications/artifact-link", {
          nonce: config.nonce,
          href: linkHref,
          page: location.href,
        });
      }
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    linkRequestId += 1;
    send({
      jsonrpc: "2.0",
      id: `traycer-link-${linkRequestId}`,
      method: "ui/open-link",
      params: { url: url.href },
    });
  });

  document.addEventListener(
    "DOMContentLoaded",
    () => {
      // A fixed-height wrapper can gain or lose overflow without the root
      // or body resizing. Combine every cause into one layout read per frame.
      let pending = false;
      const scheduleSize = (): void => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => {
          pending = false;
          reportSize();
        });
      };
      const page = config.artifactPage === "found";
      const observer = new ResizeObserver(page ? scheduleSize : reportSize);
      observer.observe(document.documentElement);
      const body = document.querySelector("body");
      if (body !== null) observer.observe(body);
      if (page) {
        new MutationObserver(scheduleSize).observe(document, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
        });
        document.addEventListener("load", scheduleSize, true);
        document.addEventListener("transitionend", scheduleSize);
        window.addEventListener("resize", scheduleSize);
      }
      reportSize();
    },
    { once: true },
  );

  window.addEventListener(
    "load",
    () => {
      loaded = true;
      // A served artifact page names itself, so the app can follow the
      // reader's moves between the folder's pages.
      notify(
        "traycer/notifications/document-ready",
        !servedArtifact
          ? { nonce: config.nonce, height: lastHeight }
          : {
              nonce: config.nonce,
              height: lastHeight,
              url: location.href,
              ...(config.artifactPage === "waiting" ? { waiting: true } : {}),
            },
      );
      if (config.artifactPage === "missing") {
        notify("traycer/notifications/page-missing", { nonce: config.nonce });
      }
      if (config.artifactPage === "unreachable") {
        notify("traycer/notifications/page-unreachable", {
          nonce: config.nonce,
        });
      }
      // Served frames drop size reports until the nonce proves this document.
      lastWidth = lastHeight = -1;
      reportSize();
    },
    { once: true },
  );
}

const escapeAttribute = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// `<` is the only character that can end a <style> element early.
const escapeStyleText = (text: string): string => text.replace(/</g, "\\3c ");

const escapeScriptJson = (json: string): string =>
  json
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

const themeStyle = (theme: LoaderTheme): string => {
  const font =
    "@font-face{font-family:'Figtree Variable';font-style:normal;" +
    "font-display:swap;font-weight:300 900;" +
    `src:url("${FIGTREE_FONT_URL}") format("woff2-variations")}`;
  // An app that applies no theme gets the canvas of the scheme it is in,
  // light unless it says otherwise, never the transcript showing through
  // behind text it colored for white. `:where` keeps any app rule ahead.
  if (!theme.appliesToRoot) {
    return escapeStyleText(`:where(:root){background-color:Canvas}${font}`);
  }
  const declarations = [`color-scheme:${theme.colorScheme}`];
  if (theme.background !== null) {
    declarations.push(`background:${theme.background}`);
  }
  for (const [name, value] of theme.variables) {
    declarations.push(`${name}:${value}`);
  }
  return escapeStyleText(`:root{${declarations.join(";")}}${font}`);
};

// Both paths share this prelude; compiled bundles may format the serialized bootstrap differently.
export const buildDocument = (resource: LoaderResource): string => {
  // Always standards mode, as a srcdoc frame is: the page's own doctype
  // would land after the bootstrap and be ignored, so it is lifted out.
  const doctype = INITIAL_DOCTYPE.exec(resource.html);
  const body =
    doctype === null ? resource.html : resource.html.slice(doctype[0].length);
  const policy =
    resource.csp === null
      ? ""
      : `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(resource.csp)}">`;
  const config: BootstrapConfig = {
    canvas: resource.canvas === true,
    nonce: resource.nonce,
    shortcuts: resource.shortcuts,
    paintBackground:
      resource.theme.appliesToRoot && resource.theme.background !== null,
    applyTheme: resource.theme.appliesToRoot,
    artifactPage: resource.artifactPage,
    artifactPageFolders: resource.artifactPageFolders ?? [],
    pageInset:
      resource.theme.variables.find(
        ([name]) => name === PAGE_INSET_TOP_VARIABLE,
      )?.[1] ?? "",
    pictureInPictureSettleMs: PICTURE_IN_PICTURE_SETTLE_MS,
  };
  return (
    "<!doctype html>" +
    policy +
    `<style>${themeStyle(resource.theme)}</style>` +
    `<script>(${bootstrapMain.toString()})(${escapeScriptJson(JSON.stringify(config))});</` +
    "script>" +
    (resource.extraScript ?? "") +
    body
  );
};
