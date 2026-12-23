/** A box on screen, in CSS pixels of the app's own page. */
export interface ScreenArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * A second page of this app, the size of the app's own and drawn under it,
 * that holds the moving part of a canvas: its boards, notes, dot grid and
 * everything else that pans and zooms with it. The app's page stays on top,
 * see-through over the canvas, with the controls that stay fixed on screen.
 *
 * It exists because WebKit paints every layer of a page at one density, the
 * page's scale times the screen's, so a board the canvas shows at 20% is
 * painted at full size. A page's scale belongs to a whole web view, so a page
 * of its own can be painted at the size the canvas is shown without touching
 * the app around it. Chromium already paints at the size shown, so only the
 * iOS shell provides one.
 *
 * It shares the app's script and page process: the canvas is placed in it
 * with a React portal, so it is the same components, state and handlers as
 * in the app's page. Only its DOM lives in the other document.
 */
export interface CanvasPage {
  readonly document: Document;
  /**
   * Sends `message` to a frame in this page, from this page. A board answers
   * only to the page it is in, and a browser names the page whose script
   * made the call as the sender, so a call from the app's script is ignored.
   */
  readonly postToFrame: (frame: Window, message: unknown) => void;
  /**
   * Where a finger belongs to this page rather than the app's: inside one of
   * `areas` and on none of `exclusions`. The native shell decides each touch
   * by this before either page sees it.
   */
  readonly setTouchAreas: (
    areas: readonly ScreenArea[],
    exclusions: readonly ScreenArea[],
  ) => void;
  /**
   * The share of the screen's pixels the page is painted with: 1 is the
   * screen's own sharpness, 0.5 a quarter of the pixels. Nothing in the page
   * moves or lays out again; only how finely it is painted changes.
   */
  readonly setSharpness: (sharpness: number) => void;
  readonly close: () => void;
}

/**
 * Marks a non-modal layer of the app's page that closes on a touch anywhere
 * outside it. While one is open, the app's page keeps every touch over a
 * canvas drawn in a canvas page, as it does under a modal layer, so a touch on
 * the canvas reaches the layer's outside-press handling instead of the canvas.
 */
export const KEEPS_CANVAS_TOUCHES_ATTRIBUTE = "data-keeps-canvas-touches";

let opener: (() => CanvasPage | null) | null = null;

/** Called once at start-up by a native shell that can draw the canvas page. */
export function setCanvasPageOpener(open: (() => CanvasPage | null) | null) {
  opener = open;
}

/** Whether canvases on this device are drawn in a canvas page. */
export function canvasPageAvailable(): boolean {
  return opener !== null;
}

/** What one canvas asks of the page while it is shown; `null` while hidden. */
export interface CanvasOnScreen {
  readonly areas: ScreenArea[];
  readonly exclusions: ScreenArea[];
  readonly sharpness: number;
}

interface OpenCanvasPage {
  readonly page: CanvasPage;
  readonly canvases: Map<symbol, CanvasOnScreen | null>;
  closing: number | null;
  /** The touch areas last sent to the page, so a zoom sends none. */
  sentTouches: string;
}

let current: OpenCanvasPage | null = null;

/** One canvas's hold on the canvas page. */
export interface CanvasPageLease {
  readonly page: CanvasPage;
  readonly show: (onScreen: CanvasOnScreen | null) => void;
  readonly release: () => void;
}

/**
 * Opens the canvas page for a canvas, or shares the one already open. It
 * closes when the last canvas holding it lets go, one task later, so a canvas
 * that remounts at once keeps the same page.
 *
 * Every canvas shown adds its areas to the page's touch areas, which are sent
 * only when they change: a zoom changes the sharpness alone. The page is
 * painted as sharply as the sharpest canvas shown needs; with none shown it
 * keeps the last sharpness, which nothing is painted at.
 */
export function leaseCanvasPage(): CanvasPageLease | null {
  if (current === null) {
    const page = opener?.() ?? null;
    if (page === null) return null;
    current = {
      page,
      canvases: new Map(),
      closing: null,
      sentTouches: JSON.stringify({ areas: [], exclusions: [] }),
    };
  }
  const open = current;
  if (open.closing !== null) window.clearTimeout(open.closing);
  open.closing = null;
  const key = Symbol("canvas");
  const publish = (): void => {
    const shown = [...open.canvases.values()].filter(
      (canvas) => canvas !== null,
    );
    const touches = {
      areas: shown.flatMap((canvas) => canvas.areas),
      exclusions: shown.flatMap((canvas) => canvas.exclusions),
    };
    const sending = JSON.stringify(touches);
    if (sending !== open.sentTouches) {
      open.sentTouches = sending;
      open.page.setTouchAreas(touches.areas, touches.exclusions);
    }
    if (shown.length > 0)
      open.page.setSharpness(
        Math.max(...shown.map((canvas) => canvas.sharpness)),
      );
  };
  open.canvases.set(key, null);
  return {
    page: open.page,
    // A lease let go stays let go: a measurement still on its way from the
    // canvas that held it must not put it back and keep the page open.
    show: (onScreen) => {
      if (!open.canvases.has(key)) return;
      open.canvases.set(key, onScreen);
      publish();
    },
    release: () => {
      if (!open.canvases.delete(key)) return;
      publish();
      if (open.canvases.size > 0) return;
      open.closing = window.setTimeout(() => {
        if (current !== open || open.canvases.size > 0) return;
        current = null;
        open.page.close();
      }, 0);
    },
  };
}

/**
 * Posts to a frame as the page the frame is in: directly for a frame in the
 * app's own page, through the canvas page for one there.
 */
export function postToFrame(iframe: HTMLIFrameElement, message: unknown) {
  const frame = iframe.contentWindow;
  if (frame === null) return;
  if (current !== null && iframe.ownerDocument === current.page.document)
    current.page.postToFrame(frame, message);
  else frame.postMessage(message, "*");
}

/** Each canvas page box, and the hole it stands in for in the app's page. */
const holes = new Map<HTMLElement, Element>();

/** Each key listener of the app's page, and the element it listens at. */
const keyListeners = new Map<(event: KeyboardEvent) => void, Element>();

/**
 * Registers a canvas page box and its hole; returns the unregister. A key
 * pressed in the box goes to the key listeners of every element around the
 * hole (`listenForKeys`), before the canvas page's own handlers, as in one
 * page, where React's handlers run at the root after them.
 */
export function standInForCanvasPageBox(
  box: HTMLElement,
  hole: Element,
): () => void {
  holes.set(box, hole);
  const hear = (event: KeyboardEvent): void => {
    for (const [listener, element] of [...keyListeners])
      if (element.contains(hole)) listener(event);
  };
  box.addEventListener("keydown", hear, true);
  return () => {
    holes.delete(box);
    box.removeEventListener("keydown", hear, true);
  };
}

/**
 * Listens for the keys pressed at `element` of the app's page. Where the
 * canvas inside it is drawn in a canvas page, a touch there gives that page
 * the keyboard (iOS sends the keys to the web view touched last), and its
 * keys land on that page's DOM, which a listener here never hears: React's
 * handlers hear them through the portal, a listener added to the DOM does
 * not. So `listener` also hears every key pressed in a canvas page box that
 * stands in for a hole inside `element`. Returns the removal.
 */
export function listenForKeys(
  element: HTMLElement,
  listener: (event: KeyboardEvent) => void,
): () => void {
  element.addEventListener("keydown", listener);
  keyListeners.set(listener, element);
  return () => {
    element.removeEventListener("keydown", listener);
    keyListeners.delete(listener);
  };
}

/**
 * Goes with a move of the focus to `element` of the app's page or inside it.
 * While a canvas page has the keyboard, that move cannot take it: the app's
 * page cannot take the keyboard from that page (iOS sends the keys to the web
 * view touched last). So there the box standing in for a hole inside
 * `element` takes it, the keys pressed there reach the listeners at `element`
 * (`listenForKeys`), and whatever that page held, a board's frame or a box on
 * the canvas, lets go of it as in one page. A page goes on naming the element
 * it focused last after another page has taken the focus, so nothing moves
 * while that page does not have it.
 */
export function focusCanvasPageBox(element: Element): void {
  const page = current?.page.document;
  if (page === undefined || !page.hasFocus()) return;
  for (const [box, hole] of holes)
    if (box.ownerDocument === page && element.contains(hole)) {
      box.focus({ preventScroll: true });
      return;
    }
}

/**
 * Where the app's page hears about `element`. The app listens for some
 * things a canvas does at the canvas, natively: a board's forwarded keys
 * reach its keyboard shortcuts there, and a press into a board counts as an
 * outside press there for every open menu. For an element in the app's page
 * that is the element itself. For one in a canvas page it is the hole its
 * canvas leaves in the app's page, which is inside every one of those
 * listeners' elements.
 */
export function inAppPage(element: Element): Element {
  if (element.ownerDocument === document) return element;
  for (const [box, hole] of holes) if (box.contains(element)) return hole;
  return element;
}

/**
 * Moves the focus to `element` for a press on `pressed`. In one page that
 * takes the focus from wherever it was, a board's field included, and the
 * board's keyboard goes. A press in a canvas page is answered in the app's
 * page, which cannot take the focus from the canvas page: so the canvas page
 * also lets go of what it holds, to the box the press was in, whose keys
 * reach the app's page (`listenForKeys`).
 */
export function focusForPress(
  element: HTMLElement,
  pressed: EventTarget | null,
): void {
  element.focus({ preventScroll: true });
  if (!isElement(pressed)) return;
  const page = pressed.ownerDocument;
  if (page === element.ownerDocument) return;
  for (const box of holes.keys())
    if (box.contains(pressed)) {
      box.focus({ preventScroll: true });
      return;
    }
  page.defaultView?.focus();
}

/**
 * Gives the keyboard to the canvas around `target`, for a key that takes
 * `target` away or ends the typing in it: the browser would leave the keyboard
 * on the page's body, where the canvas hears no key, undo among them. A field
 * is left by it as by `blur()`, which is all a field without a canvas gets.
 */
export function focusCanvasAround(target: EventTarget | null): void {
  if (!isElement(target)) return;
  const canvas = inAppPage(target).closest<HTMLElement>(
    "[data-canvas-surface]",
  );
  if (canvas !== null) focusForPress(canvas, target);
  else if (target instanceof HTMLElement) target.blur();
}

/** Wheels handed on from a canvas page, and the element each happened on. */
const wheelOrigins = new WeakMap<Event, Element>();

/**
 * Hands a wheel that happened in a canvas page on to `hole`, the hole its
 * canvas leaves in the app's page, as the same wheel at the same place on
 * screen: the canvas pans and zooms by wheel from a listener in the app's
 * page. Returns whether a listener there cancelled it.
 */
export function handOnWheel(wheel: WheelEvent, hole: Element): boolean {
  const handed = new WheelEvent("wheel", {
    bubbles: true,
    cancelable: true,
    deltaX: wheel.deltaX,
    deltaY: wheel.deltaY,
    deltaZ: wheel.deltaZ,
    deltaMode: wheel.deltaMode,
    clientX: wheel.clientX,
    clientY: wheel.clientY,
    screenX: wheel.screenX,
    screenY: wheel.screenY,
    ctrlKey: wheel.ctrlKey,
    shiftKey: wheel.shiftKey,
    altKey: wheel.altKey,
    metaKey: wheel.metaKey,
  });
  if (isElement(wheel.target)) wheelOrigins.set(handed, wheel.target);
  return !hole.dispatchEvent(handed);
}

/**
 * The element a wheel happened on. For a wheel handed on from a canvas page
 * that is the element there, not the hole it was handed to.
 */
export function wheelOrigin(wheel: WheelEvent): Element | null {
  const origin = wheelOrigins.get(wheel);
  if (origin !== undefined) return origin;
  return isElement(wheel.target) ? wheel.target : null;
}

/** Realm-free: `instanceof Element` is false for an element of the other page. */
export function isElement(target: EventTarget | null): target is Element {
  return (
    target !== null &&
    "nodeType" in target &&
    target.nodeType === Node.ELEMENT_NODE
  );
}
