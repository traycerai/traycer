import type {
  DesktopTouchEventType,
  DesktopTouchPoint,
} from "./desktop-touch-frames";

const EMBED_SCROLL_WORLD = "traycerEmbedScroll";
const EMBED_SCROLL_BINDING = "traycerEmbedScrollReport";

/** Chromium lets a page glide on after a lift unless the finger rested this long. */
export const REST_MS = 80;

/**
 * Runs in every frame of an embedded page, for the one around the finger's can
 * be the one that scrolls. It reports the finger's landing, that Chromium took
 * the finger, a scroll the finger can have caused, and that the page keeps a
 * pinch, by a script or by its style. Pages also scroll by themselves, and one
 * that handles the finger is never taken.
 */
const EMBED_SCROLL_SOURCE = `(() => {
  const report = globalThis.${EMBED_SCROLL_BINDING};
  if (typeof report !== "function" || globalThis.${EMBED_SCROLL_WORLD}) return;
  globalThis.${EMBED_SCROLL_WORLD} = true;
  const options = { capture: true, passive: true };
  const placeOf = (node) =>
    node === document
      ? { x: scrollX, y: scrollY }
      : { x: node.scrollLeft, y: node.scrollTop };
  const refusesPinch = (node) =>
    node instanceof Element &&
    !/auto|manipulation|pinch-zoom/.test(getComputedStyle(node).touchAction);
  let finger = null;
  let told = false;
  let isKept = false;
  const tellKept = (word) => {
    isKept = true;
    report(word);
  };
  // A turn is a message and not a timer: Chromium slows those of a covered page.
  const { port1, port2 } = new MessageChannel();
  const heard = [];
  port1.onmessage = () => {
    if (heard.shift()?.defaultPrevented) tellKept("kept");
  };
  const tellIfRefused = (event) => {
    heard.push(event);
    port2.postMessage(0);
  };
  const isByFinger = (node) => {
    // A frame around the finger's own doesn't hear the finger.
    if (finger === null)
      return node === document
        ? globalThis.length > 0
        : node.querySelector("iframe, frame") !== null;
    const from = finger.places.get(node);
    if (from === undefined) return false;
    const at = placeOf(node);
    const isAgainst = (way) => {
      const isSideways = Math.abs(way.x) > Math.abs(way.y);
      // Only a script scrolls a box that hides what overflows.
      const hides =
        node !== document &&
        getComputedStyle(node)[isSideways ? "overflowX" : "overflowY"] ===
          "hidden";
      return !hides && (isSideways
        ? (at.x - from.x) * way.x < 0
        : (at.y - from.y) * way.y < 0);
    };
    // Chromium's first moves after it took the finger can carry a wrong place.
    return isAgainst(finger.takenWay) || isAgainst(finger.way);
  };
  const scrolled = (event) => {
    if (told || !isByFinger(event.target)) return;
    told = true;
    report("scroll");
  };
  const ended = () => { told = false; };
  const watch = (root) => {
    root.addEventListener("scroll", scrolled, options);
    root.addEventListener("scrollend", ended, options);
  };
  watch(globalThis);
  addEventListener("touchstart", (event) => {
    if (!event.isTrusted) return;
    isKept = false;
    if (event.touches.length > 1) {
      report("joined");
      // Chromium takes no pinch where the style refuses it, and never says so.
      const around = [...(finger?.places.keys() ?? []), ...event.composedPath()];
      if (around.some(refusesPinch)) tellKept("refused");
      // A frame inside the page can't see the style around it.
      else if (globalThis.parent !== globalThis.top) tellKept("kept");
      // One refused landing keeps the pinch until the last finger has left.
      else if (finger?.landings.some((landing) => landing.defaultPrevented))
        tellKept("kept");
      else tellIfRefused(event);
      finger?.landings.push(event);
      return;
    }
    const { clientX, clientY } = event.touches[0];
    const places = new Map();
    for (const node of event.composedPath()) {
      // A scroll inside a shadow root isn't heard outside it.
      if (node instanceof ShadowRoot) watch(node);
      else if (node instanceof Element || node === document)
        places.set(node, placeOf(node));
    }
    const way = { x: 0, y: 0 };
    finger = { clientX, clientY, way, takenWay: way, places, landings: [event] };
    told = false;
    // What is still unheard belongs to the gesture before.
    heard.fill(null);
    report("landed");
  }, options);
  addEventListener("touchmove", (event) => {
    if (!event.isTrusted || finger === null) return;
    const { clientX, clientY } = event.touches[0];
    finger.way = { x: clientX - finger.clientX, y: clientY - finger.clientY };
    if (event.touches.length > 1 && !isKept) tellIfRefused(event);
  }, options);
  const left = (event) => {
    if (event.isTrusted && event.touches.length === 0) finger = null;
  };
  addEventListener("touchend", left, options);
  addEventListener("touchcancel", left, options);
  addEventListener("pointercancel", (event) => {
    if (!event.isTrusted || event.pointerType !== "touch") return;
    if (finger !== null) finger.takenWay = finger.way;
    told = false;
    report("taken");
  }, options);
})();`;

type SendCdp = (
  method: string,
  params: Record<string, unknown>,
  sessionId: string,
) => Promise<unknown>;

/** One step of the fingers as Chromium is to be told of it. */
interface ToldStep {
  readonly points: readonly DesktopTouchPoint[];
  readonly seconds: number | null;
}

/**
 * The phone's density reaches only the tab's own page. A page embedded from
 * another site scrolls `density` times as far as the finger goes, though its
 * touches land in the right place. So once Chromium scrolls such a page, the
 * finger's further way is told divided by the density. The glide after a lift
 * grows faster than the speed, so the times are told closer together to keep it.
 */
export class EmbedScroll {
  private readonly send: SendCdp;
  /**
   * The power of the density the times are divided by. On Windows and Linux
   * Chromium's glide grows with the square of the speed, which makes it a half.
   * A Mac has another curve, and a quarter fits it from a slow flick to a fast one.
   */
  private readonly timePower: number;
  /** The embedded pages that have the script. */
  private readonly watched = new Set<string>();
  /** The embedded page the gesture is in. */
  private sessionId: string | undefined;
  /** How far the page has told of the gesture, in this order. */
  private told: "nothing" | "landed" | "taken" | "scrolling" = "nothing";
  /** How many fingers the page has told of. */
  private landed = 0;
  private isPairTaken = false;
  private isKept = false;
  private isRefused = false;
  /** By number, the last place each finger was told at truly. */
  private origins: ReadonlyMap<number, DesktopTouchPoint> = new Map();
  private clock: { readonly at: number; readonly told: number } | null = null;

  constructor(send: SendCdp, platform: NodeJS.Platform) {
    this.send = send;
    this.timePower = platform === "darwin" ? 0.25 : 0.5;
  }

  /**
   * Not waited for: a finger has some way to go before Chromium takes it, and
   * a busy page answers only when it yields.
   */
  watch(sessionId: string): void {
    if (this.watched.has(sessionId)) return;
    this.watched.add(sessionId);
    void Promise.all([
      this.send(
        "Runtime.addBinding",
        {
          name: EMBED_SCROLL_BINDING,
          executionContextName: EMBED_SCROLL_WORLD,
        },
        sessionId,
      ),
      this.send(
        "Page.addScriptToEvaluateOnNewDocument",
        {
          source: EMBED_SCROLL_SOURCE,
          worldName: EMBED_SCROLL_WORLD,
          runImmediately: true,
        },
        sessionId,
      ),
    ]).catch(() => this.watched.delete(sessionId));
  }

  forget(sessionId: string): void {
    this.watched.delete(sessionId);
  }

  forgetAll(): void {
    this.watched.clear();
  }

  /** A gesture's first finger is on its way to `sessionId`, or the tab's page. */
  begin(sessionId: string | undefined): void {
    this.sessionId = sessionId;
    this.told = "nothing";
    this.landed = 0;
    this.isPairTaken = false;
    this.isKept = false;
    this.isRefused = false;
    this.origins = new Map();
    this.clock = null;
  }

  /** The same page is about to hear the gesture's fingers land once more. */
  landAnew(): void {
    this.begin(this.sessionId);
  }

  /** Whether Chromium took the gesture's fingers from their page. */
  hasTaken(): boolean {
    return this.told === "taken" || this.told === "scrolling";
  }

  /**
   * Whether Chromium may scroll an embedded page with the fingers. A busy page
   * can answer only after they have left.
   */
  mayScroll(): boolean {
    return this.sessionId !== undefined && (this.hasTaken() || !this.isKept);
  }

  /** Whether the finger scrolls something in the embedded page. */
  isScrolling(): boolean {
    return this.told === "scrolling";
  }

  /**
   * Whether it took two together, which it does only if the page, and every
   * one around it, leaves a pinch to the browser.
   */
  hasTakenPair(): boolean {
    return this.isPairTaken;
  }

  /** Whether the page keeps a pinch from Chromium, or can't tell. */
  hasKept(): boolean {
    return this.isKept;
  }

  /**
   * Whether its style keeps it, and no finger scrolled before the second one
   * landed: Chromium then scrolls nothing for these fingers either.
   */
  hasRefused(): boolean {
    return this.isRefused && !this.hasTaken();
  }

  bindingCalled(sessionId: string, params: Record<string, unknown>): void {
    if (params["name"] !== EMBED_SCROLL_BINDING || sessionId !== this.sessionId)
      return;
    const { payload } = params;
    if (payload === "landed" || payload === "joined") {
      this.landed += 1;
      this.isPairTaken = false;
      this.isKept = false;
      this.isRefused = false;
    } else if (payload === "taken") this.isPairTaken = this.landed > 1;
    else if (payload === "kept" || payload === "refused") {
      this.isKept = this.landed > 1;
      this.isRefused = this.isKept && payload === "refused";
    }
    // A busy page can still be telling of the gesture before this one.
    if (payload === "landed") this.told = "landed";
    else if (payload === "taken" && this.told === "landed") this.told = "taken";
    else if (payload === "scroll" && this.told === "taken")
      this.told = "scrolling";
  }

  /** `points` carry Chromium's numbers and are places in the page. */
  tell(
    type: DesktopTouchEventType,
    points: readonly DesktopTouchPoint[],
    seconds: number | null,
    density: number,
  ): ToldStep {
    if (this.sessionId === undefined) return { points, seconds };
    const isScrolling = this.isScrolling();
    const origins = new Map(this.origins);
    // A finger that lands during the scroll is told truly first.
    for (const point of points)
      if (!isScrolling || !origins.has(point.id)) origins.set(point.id, point);
    const told = points.map((point) => {
      const origin = origins.get(point.id) ?? point;
      return {
        id: point.id,
        x: origin.x + (point.x - origin.x) / density,
        y: origin.y + (point.y - origin.y) / density,
      };
    });
    if (type === "touchEnd" || type === "touchCancel")
      for (const { id } of points) origins.delete(id);
    this.origins = origins;
    if (seconds === null) return { points: told, seconds };
    const gap = this.clock === null ? 0 : seconds - this.clock.at;
    const toldSeconds =
      this.clock === null || !isScrolling || Math.round(gap * 1000) >= REST_MS
        ? seconds
        : this.clock.told + gap / density ** this.timePower;
    this.clock = { at: seconds, told: toldSeconds };
    return { points: told, seconds: toldSeconds };
  }

  /** Returns what puts the fingers back for a step Chromium refused. */
  undo(): () => void {
    const { origins, clock } = this;
    return () => {
      this.origins = origins;
      this.clock = clock;
    };
  }
}
