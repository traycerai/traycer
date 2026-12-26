import { z } from "zod";
import { recordValue, stringValue } from "../guards";
import type {
  DesktopTouchEventType,
  DesktopTouchPoint,
} from "./desktop-touch-frames";
import { SCROLL_ROOM } from "./page-scroll-room";

const EMBED_SCROLL_WORLD = "traycerEmbedScroll";
const EMBED_SCROLL_BINDING = "traycerEmbedScrollReport";

/** Chromium lets a page glide on after a lift unless the finger rested this long. */
export const REST_MS = 80;
/** By then Chromium took a finger for a scroll, in pixels of the window. */
const CHROMIUM_SLOP_DIP = 15.5;
/** How far past that the place is at which the page is asked. */
const PAST_SLOP_DIP = 0.5;
/**
 * Without the page's answer the finger's further way waits no longer. A page
 * that needs 35 ms for each frame has answered about 100 ms after the step.
 */
const ANSWER_LIMIT_MS = 150;
/** After Chromium took the finger, a scroll it causes is reported by then. */
const SCROLL_DUE_MS = 100;
/** A page's report of a landing can follow Chromium's answer to it by this much. */
const REPORT_DUE_MS = 100;

/**
 * Runs in every frame of an embedded page, for the one around the finger's can
 * be the one that scrolls. It reports the finger's landing, that the page kept
 * the finger or Chromium took it, a scroll the finger can have caused or that
 * none followed, and that the page keeps a pinch, by a script or by its style.
 * Pages also scroll by themselves, and one that handles the finger is never
 * taken. A report about a finger carries the stamp of its landing: a busy page
 * still tells of the finger before this one.
 */
const EMBED_SCROLL_SOURCE = `(() => {
  const report = globalThis.${EMBED_SCROLL_BINDING};
  if (typeof report !== "function" || globalThis.${EMBED_SCROLL_WORLD}) return;
  const options = { capture: true, passive: true };
  const placeOf = (node) =>
    node === document
      ? { x: scrollX, y: scrollY }
      : { x: node.scrollLeft, y: node.scrollTop };
  const refusesPinch = (node) =>
    node instanceof Element &&
    !/auto|manipulation|pinch-zoom/.test(getComputedStyle(node).touchAction);
  let finger = null;
  // What is around it in closed shadow roots, which no event names.
  let closedPlaces = new Map();
  let told = false;
  let isKept = false;
  const tell = (what) => { report(finger === null ? what : what + " " + finger.stamp); };
  const tellKept = (word) => {
    isKept = true;
    report(word);
  };
  const tellFingerKept = () => {
    if (finger === null || finger.isKept) return;
    finger.isKept = true;
    tell("fingerKept");
  };
  // Goes before the page's own turns, or a busy page tells of it only after the
  // fingers' next move. And Chromium slows the timers of a covered page.
  const heard = [];
  const ifRefused = (event, tellIt) => {
    heard.push(() => { if (event.defaultPrevented) tellIt(); });
    scheduler.postTask(() => heard.shift()?.(), { priority: "user-blocking" });
  };
  const isByFinger = (node) => {
    // A frame around the finger's own doesn't hear the finger.
    if (finger === null)
      return node === document
        ? globalThis.length > 0
        : node.querySelector("iframe, frame") !== null;
    const from = finger.places.get(node) ?? closedPlaces.get(node);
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
    tell("scroll");
  };
  const ended = () => { told = false; };
  const watch = (root) => {
    root.addEventListener("scroll", scrolled, options);
    root.addEventListener("scrollend", ended, options);
  };
  watch(globalThis);
  globalThis.${EMBED_SCROLL_WORLD} = (under, closedRoots) => {
    closedPlaces = new Map();
    // An element's slot, where a script isn't shown it.
    const slotOf = (node) => {
      const root = closedRoots.find(({ host }) => host === node.parentNode);
      return [...(root?.querySelectorAll("slot") ?? [])]
        .find((slot) => slot.assignedNodes().includes(node));
    };
    for (let node = under; node; node = node.assignedSlot ?? slotOf(node) ?? node.parentNode ?? node.host) {
      if (node instanceof ShadowRoot) watch(node);
      else if (node instanceof Element) closedPlaces.set(node, placeOf(node));
    }
    return slotOf;
  };
  addEventListener("touchstart", (event) => {
    if (!event.isTrusted) return;
    isKept = false;
    if (event.touches.length > 1) {
      tell("joined");
      // Chromium takes no pinch where the style refuses it, and never says so.
      const around = [...(finger?.places.keys() ?? []), ...event.composedPath()];
      if (around.some(refusesPinch)) tellKept("refused");
      // A frame inside the page can't see the style around it.
      else if (globalThis.parent !== globalThis.top) tellKept("unseen");
      // One refused landing keeps the pinch until the last finger has left.
      else if (finger?.landings.some((landing) => landing.defaultPrevented))
        tellKept("kept");
      else ifRefused(event, () => tellKept("kept"));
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
    const stamp = performance.timeOrigin + " " + event.timeStamp;
    finger = { clientX, clientY, way, takenWay: way, places, landings: [event], stamp, isKept: false };
    told = false;
    // What is still unheard belongs to the gesture before.
    heard.fill(null);
    tell("landed");
    ifRefused(event, tellFingerKept);
  }, options);
  addEventListener("touchmove", (event) => {
    if (!event.isTrusted || finger === null) return;
    const { clientX, clientY } = event.touches[0];
    finger.way = { x: clientX - finger.clientX, y: clientY - finger.clientY };
    if (event.touches.length > 1) {
      if (!isKept) ifRefused(event, () => tellKept("kept"));
    } else if (!finger.isKept) ifRefused(event, tellFingerKept);
  }, options);
  const left = (event) => {
    if (!event.isTrusted || event.touches.length > 0) return;
    finger = null;
    closedPlaces = new Map();
  };
  addEventListener("touchend", left, options);
  addEventListener("touchcancel", left, options);
  addEventListener("pointercancel", (event) => {
    if (!event.isTrusted || event.pointerType !== "touch") return;
    if (finger !== null) finger.takenWay = finger.way;
    told = false;
    tell("taken");
    if (finger === null) return;
    const { stamp } = finger;
    // About 100 ms, but in frames: a busy page shows its scroll with a late one.
    let frames = 6;
    const look = () => {
      if (told) return;
      frames -= 1;
      if (frames > 0) requestAnimationFrame(look);
      else report("still " + stamp);
    };
    requestAnimationFrame(look);
  }, options);
})();`;

/**
 * First the ways of a finger on which something under it scrolls, none when a
 * box around it is turned. They are certain unless one of the elements after
 * them hides a shadow root: a script isn't told of that, and can be asked again
 * with those roots. It also lets the page's script hear the scrolls in them, and
 * in a closed root the finger is inside of.
 */
const FIND_WAYS = String.raw`function (...closedRoots) {
  ${SCROLL_ROOM}
  const slotOf = globalThis.${EMBED_SCROLL_WORLD}(this, closedRoots);
  const hosts = [];
  const boxes = [];
  let isCertain = !isFrame(this);
  for (let node = this, slot; node; node = slot || outOf(node)) {
    const host = unsureHost(node);
    slot = host && slotOf(node);
    if (closedRoots.some((root) => root.host === host)) isCertain &&= slot !== undefined;
    else if (host) hosts.push(host);
    if (node.nodeType !== 1) continue;
    const view = node.ownerDocument.defaultView;
    isCertain &&= view !== null && isPlain(view.getComputedStyle(node));
    boxes.push([node, view]);
  }
  const ways = [["up", true, true], ["down", true, false], ["left", false, true], ["right", false, false]]
    .filter(([, vertical, forward]) => {
      if (!isCertain) return false;
      // A slider, and a box that refuses the drag, end the way for the boxes around them.
      const ends = ([box, view]) =>
        (box.localName === "input" && box.type === "range") ||
        !takesPan(view.getComputedStyle(box), vertical, forward) ||
        mayKeep(box, view, vertical, forward);
      const first = boxes.find(ends);
      return first !== undefined && isSureToScroll(...first, vertical, forward);
    })
    .map(([way]) => way);
  return [ways.join(" "), ...hosts];
}`;

const foundWaysSchema = z.object({
  result: z.object({
    deepSerializedValue: z.object({
      value: z.tuple([z.object({ value: z.string() })]).rest(
        z.object({
          value: z.object({
            shadowRoot: z
              .object({ value: z.object({ backendNodeId: z.number() }) })
              .nullable(),
          }),
        }),
      ),
    }),
  }),
});

/** Only the worlds of this name are the script's. */
const createdWorldSchema = z.object({
  context: z.object({
    id: z.number(),
    name: z.literal(EMBED_SCROLL_WORLD),
    auxData: z.object({ frameId: z.string() }),
  }),
});

/** What is under a finger in the page it landed on. */
export interface NodeUnderFinger {
  readonly backendNodeId: number;
  readonly frameId: string;
}

type SendCdp = (
  method: string,
  params: Record<string, unknown>,
  sessionId: string,
) => Promise<unknown>;

interface ToldFinger {
  readonly at: DesktopTouchPoint;
  readonly told: DesktopTouchPoint;
}

/** A finger's landing that an embedded page was sent. */
interface SentLanding {
  readonly sessionId: string;
  readonly number: number;
  readonly atMs: number | null;
  /** When Chromium said that the page has handled it. */
  answeredAtMs: number | null;
}

/** One step of the fingers as Chromium is to be told of it. */
export interface ToldStep {
  readonly points: readonly DesktopTouchPoint[];
  readonly seconds: number | null;
}

/** Where in a step two fingers that go one way pass Chromium's slop. */
export interface SlopPassing {
  /** The share of the step's way that is gone by then. */
  readonly share: number;
  /** The number of the finger that passes it alone, or null when both do. */
  readonly leader: number | null;
}

/**
 * The phone's density reaches only the tab's own page. A page embedded from
 * another site scrolls `density` times as far as the finger goes, though its
 * touches land in the right place. So once Chromium scrolls such a page, the
 * finger's further way is told divided by the density. The glide after a lift
 * grows faster than the speed, so the times are told closer together to keep it.
 *
 * The page tells of its scroll late, and what the finger went until then would
 * count too much. So where something under the finger has room, the page first
 * hears of a place just past Chromium's slop. The rest waits until it says who
 * has the finger, and goes divided once Chromium does, unless no scroll follows.
 *
 * Two fingers that go one way don't wait. Chromium scrolls with them past its
 * slop, so from there they go divided. Should the page keep them after all, or
 * nothing in it scroll, they are told where they are again.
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
  /**
   * The script's worlds by page and frame, only as long as Chromium names them:
   * after a change of process an old number can be another world's.
   */
  private readonly worlds = new Map<string, Map<string, number>>();
  /** The embedded page the gesture is in. */
  private sessionId: string | undefined;
  /** The embedded pages around that one. */
  private around: ReadonlySet<string> = new Set();
  private hasAroundScrolled = false;
  /** How far the page has told of the gesture, in this order. */
  private told: "nothing" | "landed" | "taken" | "scrolling" = "nothing";
  /** How many fingers the page has told of. */
  private landed = 0;
  private isPairTaken = false;
  private isKept = false;
  private isRefused = false;
  /** Whether it keeps a pinch only because it can't see all styles. */
  private isUnseen = false;
  /** By number, where each finger was last, and where it was told to be. */
  private fingers: ReadonlyMap<number, ToldFinger> = new Map();
  private clock: { readonly at: number; readonly told: number } | null = null;
  private landing: SentLanding | null = null;
  /** The stamp the page gives that landing. */
  private stamp: string | null = null;
  /** Landings no page has reported yet, in the order they were sent. */
  private unreported: readonly SentLanding[] = [];
  private landingsSent = 0;
  /**
   * How far the clock of the document that reported last is off ours. A document
   * sets its clock once, so the two drift apart, and by hours when a Mac sleeps.
   */
  private pageClock: {
    readonly origin: string;
    readonly aheadMs: number;
  } | null = null;
  /**
   * The ways of the finger on which something under it scrolls. Null until the
   * page has been asked.
   */
  private ways: { open: readonly string[] | null } = { open: [] };
  /** The way the lone finger goes. */
  private way: string | null = null;
  /** Set once the page was asked. False if its answer no longer matters. */
  private answer: PromiseWithResolvers<boolean> | null = null;
  /** Until when a scroll has to follow that is only expected so far. */
  private scrollDueBy: number | null = null;
  /** Whether two fingers go divided before the page has told of their scroll. */
  private isAhead = false;
  /** Where fingers are that were divided for nothing, until the next step. */
  private owed: readonly DesktopTouchPoint[] | null = null;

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

  /** Chromium says which worlds the page of `sessionId` has, and which left. */
  noteWorld(
    method: string,
    sessionId: string,
    params: Record<string, unknown>,
  ): void {
    if (method === "Runtime.executionContextCreated") {
      const created = createdWorldSchema.safeParse(params);
      if (!created.success) return;
      const { id, auxData } = created.data.context;
      const worlds = this.worlds.get(sessionId) ?? new Map<string, number>();
      this.worlds.set(sessionId, worlds.set(auxData.frameId, id));
    } else if (method === "Runtime.executionContextsCleared")
      this.worlds.delete(sessionId);
    else if (method === "Runtime.executionContextDestroyed") {
      const worlds = this.worlds.get(sessionId);
      for (const [frameId, id] of worlds ?? [])
        if (id === params["executionContextId"]) worlds?.delete(frameId);
    }
  }

  forget(sessionId: string): void {
    this.watched.delete(sessionId);
    this.worlds.delete(sessionId);
    this.unreported = this.unreported.filter(
      (landing) => landing.sessionId !== sessionId,
    );
    if (sessionId === this.sessionId) this.dropWait();
  }

  forgetAll(): void {
    this.watched.clear();
    this.worlds.clear();
    this.unreported = [];
    this.dropWait();
  }

  /** A gesture's first finger is on its way to `sessionId`, or the tab's page. */
  begin(sessionId: string | undefined, under: NodeUnderFinger | null): void {
    this.sessionId = sessionId;
    this.hasAroundScrolled = false;
    this.told = "nothing";
    this.landed = 0;
    this.isPairTaken = false;
    this.isKept = false;
    this.isRefused = false;
    this.fingers = new Map();
    this.clock = null;
    this.landing = null;
    this.stamp = null;
    const asks = sessionId !== undefined && under !== null;
    this.ways = { open: asks ? null : [] };
    this.way = null;
    this.dropWait();
    this.answer = null;
    this.scrollDueBy = null;
    this.isAhead = false;
    this.owed = null;
    if (asks) void this.learnWays(sessionId, under, this.ways);
  }

  /** The gesture's page is embedded in these, and one of them can scroll. */
  watchAround(sessionIds: ReadonlySet<string>): void {
    this.around = sessionIds;
    for (const sessionId of sessionIds) this.watch(sessionId);
  }

  /** A step past the slop waits for this, so a quick flick can't outrun it. */
  private async learnWays(
    sessionId: string,
    under: NodeUnderFinger,
    ways: { open: readonly string[] | null },
  ): Promise<void> {
    ways.open = await this.findWays(sessionId, under);
    if (this.ways === ways) this.noteWays();
  }

  /** The page has said on which ways something under the finger has room. */
  private noteWays(): void {
    // Chromium can take the finger before the page has said that.
    if (this.told === "taken" && this.landed === 1 && this.hasRoom())
      this.expectScroll();
    if (this.hasTaken() || !this.hasRoom()) this.answer?.resolve(true);
  }

  /**
   * None when the page doesn't say. Each question can cost a busy page a frame,
   * so there are few of them.
   */
  private async findWays(
    sessionId: string,
    { backendNodeId, frameId }: NodeUnderFinger,
  ): Promise<readonly string[]> {
    const objectGroup = EMBED_SCROLL_WORLD;
    // What the finger before this one was asked about.
    void this.ask("Runtime.releaseObjectGroup", { objectGroup }, sessionId);
    const known = this.worlds.get(sessionId)?.get(frameId);
    const executionContextId =
      known ?? (await this.askWorld(sessionId, frameId));
    if (typeof executionContextId !== "number") return [];
    // Its number can be another world's by now, which is shown no closed root.
    const hasLeft = () =>
      known !== undefined && this.worlds.get(sessionId)?.get(frameId) !== known;
    const resolve = async (id: number): Promise<string | null> => {
      const node = await this.ask(
        "DOM.resolveNode",
        { backendNodeId: id, executionContextId, objectGroup },
        sessionId,
      );
      return stringValue(recordValue(node?.["object"])?.["objectId"]);
    };
    const objectId = await resolve(backendNodeId);
    if (objectId === null || hasLeft()) return [];
    const roots: { readonly objectId: string }[] = [];
    for (;;) {
      const found = foundWaysSchema.safeParse(
        await this.ask(
          "Runtime.callFunctionOn",
          {
            objectId,
            functionDeclaration: FIND_WAYS,
            arguments: roots,
            objectGroup,
            // Only this names the shadow roots a script isn't shown.
            serializationOptions: { serialization: "deep", maxDepth: 1 },
          },
          sessionId,
        ),
      );
      if (!found.success || hasLeft()) return [];
      const [ways, ...hosts] = found.data.result.deepSerializedValue.value;
      const hidden = hosts.flatMap(({ value: { shadowRoot } }) =>
        shadowRoot === null ? [] : [shadowRoot.value.backendNodeId],
      );
      if (hidden.length === 0) return ways.value.split(" ");
      for (const root of await Promise.all(hidden.map(resolve))) {
        if (root === null || hasLeft()) return [];
        roots.push({ objectId: root });
      }
    }
  }

  private async askWorld(sessionId: string, frameId: string): Promise<unknown> {
    const world = await this.ask(
      "Page.createIsolatedWorld",
      { frameId, worldName: EMBED_SCROLL_WORLD },
      sessionId,
    );
    return world?.["executionContextId"];
  }

  private readonly ask = async (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<Record<string, unknown> | null> => {
    if (sessionId === undefined) return null;
    try {
      return recordValue(await this.send(method, params, sessionId));
    } catch {
      return null;
    }
  };

  /** The step that waits for the page's answer has nowhere to go any more. */
  dropWait(): void {
    this.answer?.resolve(false);
  }

  /** The step that waits goes at once, without the page's answer. */
  endWait(): void {
    this.answer?.resolve(true);
  }

  /** The same page is about to hear the gesture's fingers land once more. */
  landAnew(): void {
    this.begin(this.sessionId, null);
  }

  /** A second finger lands while Chromium scrolls the page with the first. */
  join(): void {
    this.isPairTaken = false;
    this.landed = 1;
  }

  /**
   * Whether Chromium scrolls with a finger its page was not asked about, and the
   * page has told of that finger: with it comes whether its style keeps a pinch.
   */
  hasJoined(): boolean {
    return (
      this.hasTaken() && this.landed > 1 && !this.isPairTaken && !this.isKept
    );
  }

  /** Whether Chromium took the gesture's fingers from their page. */
  hasTaken(): boolean {
    return this.told === "taken" || this.told === "scrolling";
  }

  /** Whether the page said that the finger scrolls something in it. */
  isScrolling(): boolean {
    return this.told === "scrolling" && this.scrollDueBy === null;
  }

  /** Whether a lone finger scrolls an embedded page around that one. */
  isScrollingAround(): boolean {
    return (
      this.told === "taken" && this.hasAroundScrolled && this.fingers.size === 1
    );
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

  /** Whether Chromium scrolls nothing with two fingers, as the page has them. */
  hasPair(): boolean {
    return this.isKept && !this.isUnseen;
  }

  /**
   * Whether its style keeps it, and no finger scrolled before the second one
   * landed: Chromium then scrolls nothing for these fingers either.
   */
  hasRefused(): boolean {
    return this.isRefused && !this.hasTaken();
  }

  bindingCalled(sessionId: string, params: Record<string, unknown>): void {
    if (params["name"] !== EMBED_SCROLL_BINDING) return;
    const report = stringValue(params["payload"])?.split(" ") ?? [];
    const [payload, origin, sinceOrigin] = report;
    let isSure = false;
    if (origin !== undefined && sinceOrigin !== undefined) {
      const stamp = `${origin} ${sinceOrigin}`;
      if (payload === "landed") {
        const landing = this.reportedLanding(
          sessionId,
          origin,
          Number(sinceOrigin),
        );
        if (landing !== "unknown" && landing !== this.landing) return;
        isSure = landing !== "unknown";
        if (sessionId === this.sessionId) this.stamp = stamp;
      } else if (stamp !== this.stamp) return;
    }
    // It can tell so before the finger's own page tells that it was taken.
    if (
      payload === "scroll" &&
      this.told !== "nothing" &&
      this.around.has(sessionId)
    )
      this.hasAroundScrolled = true;
    if (sessionId !== this.sessionId) return;
    if (payload === "landed" || payload === "joined") {
      this.landed += 1;
      this.isPairTaken = false;
      this.isKept = false;
      this.isRefused = false;
    } else if (payload === "taken") this.isPairTaken = this.landed > 1;
    else if (
      payload === "kept" ||
      payload === "refused" ||
      payload === "unseen"
    ) {
      this.isKept = this.landed > 1;
      this.isUnseen = payload === "unseen";
      this.isRefused = this.isKept && payload === "refused";
      if (this.isKept) this.giveBack();
    } else if (payload === "still") this.giveBack();
    // A busy page can still be telling of the gesture before this one.
    if (payload === "landed") {
      this.told = "landed";
      if (!isSure) {
        this.ways = { open: [] };
        this.answer?.resolve(true);
      }
    } else if (payload === "fingerKept") {
      this.ways = { open: [] };
      this.answer?.resolve(true);
    } else if (payload === "taken" && this.told === "landed") {
      this.told = "taken";
      if (this.landed === 1 && this.hasRoom()) this.expectScroll();
      // The ways still to come say whether the step goes divided.
      if (this.landed !== 1 || this.ways.open !== null)
        this.answer?.resolve(true);
    } else if (payload === "scroll") {
      if (this.told === "taken") {
        this.told = "scrolling";
        this.isAhead = false;
      }
      this.scrollDueBy = null;
    }
  }

  private expectScroll(): void {
    this.told = "scrolling";
    this.scrollDueBy = performance.now() + SCROLL_DUE_MS;
  }

  /**
   * The page around has the scroll, which goes by the true way. What was left
   * out of it stays so: told at once, it would throw that page.
   */
  noteAround(): void {
    this.isAhead = false;
  }

  /** The two fingers scroll nothing: their page keeps them, or has no room. */
  private giveBack(): void {
    if (!this.isAhead) return;
    this.isAhead = false;
    const fingers = [...this.fingers.values()].map(({ at }) => at);
    this.fingers = new Map(fingers.map((at) => [at.id, { at, told: at }]));
    this.owed = fingers;
  }

  /** Where the fingers are, if a lift has to tell it before they leave. */
  dueBeforeLift(): readonly DesktopTouchPoint[] | null {
    return this.owed;
  }

  /** Whether it is certain that a lone finger's way scrolls something here. */
  scrollsUnder(): boolean {
    return this.landed === 1 && this.hasRoom();
  }

  private hasRoom(): boolean {
    return this.way !== null && this.ways.open?.includes(this.way) === true;
  }

  /**
   * Which landing the page tells of, null for one that no longer waits. With
   * several waiting the clocks decide, once they have been compared.
   */
  private reportedLanding(
    sessionId: string,
    origin: string,
    sinceOriginMs: number,
  ): SentLanding | "unknown" | null {
    const waiting = this.unreported.filter(
      (landing) => landing.sessionId === sessionId,
    );
    const [only] = waiting;
    if (only === undefined) return null;
    const reportedMs = Number(origin) + sinceOriginMs;
    let reported = only;
    if (waiting.length > 1) {
      const { pageClock } = this;
      if (pageClock === null || pageClock.origin !== origin) return "unknown";
      const atMs = reportedMs - pageClock.aheadMs;
      const offBy = (landing: SentLanding): number =>
        landing.atMs === null ? Infinity : Math.abs(landing.atMs - atMs);
      for (const landing of waiting)
        if (offBy(landing) < offBy(reported)) reported = landing;
    } else if (only.atMs !== null)
      this.pageClock = { origin, aheadMs: reportedMs - only.atMs };
    this.unreported = this.unreported.filter(
      (landing) =>
        landing.sessionId !== sessionId || landing.number > reported.number,
    );
    return reported;
  }

  /** The number of the last landing sent. */
  lastLanding(): number {
    return this.landingsSent;
  }

  /** The page of `sessionId` has handled all up to landing `number`. */
  noteAnswered(sessionId: string | undefined, number: number): void {
    const now = performance.now();
    for (const landing of this.unreported)
      if (landing.sessionId === sessionId && landing.number <= number)
        landing.answeredAtMs ??= now;
  }

  /**
   * How much of a lone finger's way since it landed the page hears first, so
   * that it can say who has the finger. `x` and `y` are that way as the page
   * sees it. `travel` is its length in pixels of the window, and `gone` how much
   * of that the page has heard. Null when nothing there has room on that way, or
   * the page heard or knows too much already. A busy page may not have told of
   * the landing or the room yet, and the step waits for that too.
   */
  shareAhead(
    x: number,
    y: number,
    travel: number,
    gone: number,
  ): number | null {
    this.way = wayOf(x, y);
    if (gone > CHROMIUM_SLOP_DIP) return null;
    if (this.hasTaken() || this.landed > 1 || this.answer !== null) return null;
    if (travel <= CHROMIUM_SLOP_DIP) return null;
    if (this.ways.open !== null && !this.hasRoom()) return null;
    this.answer = Promise.withResolvers<boolean>();
    return Math.min(1, (CHROMIUM_SLOP_DIP + PAST_SLOP_DIP) / travel);
  }

  /**
   * Settles once the page said who has the finger, or did not in time. False
   * when the finger or its page went away meanwhile.
   */
  async whenAnswered(): Promise<boolean> {
    const { answer } = this;
    if (answer === null) return true;
    const timer = setTimeout(() => {
      answer.resolve(true);
    }, ANSWER_LIMIT_MS);
    const goesOn = await answer.promise;
    clearTimeout(timer);
    return goesOn;
  }

  /**
   * The step to tell before the one to `points`, with which two fingers pass
   * Chromium's slop, or null if they go as they are. From there they go divided.
   *
   * Chromium leaves the slop out of the way of the finger that passes it, and
   * then scrolls by half of what the other one goes. So the leader passes it
   * alone. Told past it too, the other would put the page ahead of the fingers.
   */
  pass(
    points: readonly DesktopTouchPoint[],
    { share, leader }: SlopPassing,
    seconds: number | null,
    density: number,
  ): ToldStep | null {
    if (this.sessionId === undefined || this.isKept) return null;
    if (this.told === "scrolling" || this.isAhead) return null;
    this.isAhead = true;
    const fingers = new Map(this.fingers);
    const passed = points.map((point) => {
      const last = fingers.get(point.id) ?? { at: point, told: point };
      const at = {
        id: point.id,
        x: last.at.x + (point.x - last.at.x) * share,
        y: last.at.y + (point.y - last.at.y) * share,
      };
      const told = leader === null || leader === point.id ? at : last.told;
      fingers.set(point.id, { at, told });
      return told;
    });
    this.fingers = fingers;
    if (seconds === null || this.clock === null)
      return { points: passed, seconds };
    // As fast as they go from there on, but not later than they are.
    const { at, told } = this.clock;
    const gap = seconds - at;
    const rest = (gap * (1 - share)) / density ** this.timePower;
    const taken = gap * share * density ** (1 - this.timePower);
    const toldSeconds = told + Math.min(taken, gap - rest);
    this.clock = { at: at + gap * share, told: toldSeconds };
    return { points: passed, seconds: toldSeconds };
  }

  /** `points` carry Chromium's numbers and are places in the page. */
  tell(
    type: DesktopTouchEventType,
    points: readonly DesktopTouchPoint[],
    seconds: number | null,
    density: number,
  ): ToldStep {
    if (this.sessionId === undefined) return { points, seconds };
    this.owed = null;
    if (type === "touchStart" && this.landing === null)
      this.noteLanding(this.sessionId, seconds);
    if (this.scrollDueBy !== null && performance.now() > this.scrollDueBy) {
      // The page around has the scroll, and that one goes by the true way.
      this.told = "taken";
      this.scrollDueBy = null;
    }
    const isScrolling = this.told === "scrolling" || this.isAhead;
    const isAnyScrolling = isScrolling || this.isScrollingAround();
    const fingers = new Map(this.fingers);
    const told = points.map((point) => {
      const last = fingers.get(point.id);
      const told = placeToTell(point, last, isScrolling ? density : 1);
      fingers.set(point.id, { at: point, told });
      return told;
    });
    if (type === "touchEnd" || type === "touchCancel")
      for (const { id } of points) fingers.delete(id);
    this.fingers = fingers;
    if (seconds === null) return { points: told, seconds };
    const gap = this.clock === null ? 0 : seconds - this.clock.at;
    const toldSeconds =
      this.clock === null ||
      !isAnyScrolling ||
      Math.round(gap * 1000) >= REST_MS
        ? seconds
        : this.clock.told + gap / density ** this.timePower;
    this.clock = { at: seconds, told: toldSeconds };
    return { points: told, seconds: toldSeconds };
  }

  private noteLanding(sessionId: string, seconds: number | null): void {
    this.landingsSent += 1;
    this.landing = {
      sessionId,
      number: this.landingsSent,
      atMs: seconds === null ? null : seconds * 1000,
      answeredAtMs: null,
    };
    const now = performance.now();
    this.unreported = [
      ...this.unreported.filter(
        (landing) =>
          landing.sessionId !== sessionId ||
          landing.answeredAtMs === null ||
          now - landing.answeredAtMs < REPORT_DUE_MS,
      ),
      this.landing,
    ];
  }

  /** Returns what puts the fingers back for a step Chromium refused. */
  undo(): () => void {
    const { fingers, clock, isAhead, owed } = this;
    return () => {
      this.fingers = fingers;
      this.clock = clock;
      this.isAhead = isAhead;
      this.owed = owed;
    };
  }
}

/** A finger is told at its own place until its way was divided once. */
function placeToTell(
  point: DesktopTouchPoint,
  last: ToldFinger | undefined,
  divisor: number,
): DesktopTouchPoint {
  if (last === undefined || (divisor === 1 && last.told === last.at))
    return point;
  return {
    id: point.id,
    x: last.told.x + (point.x - last.at.x) / divisor,
    y: last.told.y + (point.y - last.at.y) / divisor,
  };
}

/** The finger's main way. */
function wayOf(x: number, y: number): string {
  if (Math.abs(y) >= Math.abs(x)) return y < 0 ? "up" : "down";
  return x < 0 ? "left" : "right";
}
