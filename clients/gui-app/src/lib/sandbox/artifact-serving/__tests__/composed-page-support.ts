import { JSDOM, type DOMWindow } from "jsdom";
import type { SandboxTheme } from "../../theme-map";
import type { ArtifactDocumentOptions } from "../artifact-document";

export const NONCE = "canvas-doc-nonce";
const THEME: SandboxTheme = {
  appliesToRoot: true,
  colorScheme: "light",
  background: null,
  variables: {},
};

export function optionsFor(
  canvas: boolean | undefined,
): ArtifactDocumentOptions {
  return {
    policySource: "traycer-sandbox:",
    csp: null,
    theme: THEME,
    nonce: NONCE,
    shortcuts: [],
    ...(canvas === undefined ? {} : { canvas }),
  };
}

const attributedDiv = (count: number) =>
  `<div${Array.from({ length: count }, (_, index) => ` a${index}="v"`).join("")}></div>`;

/** What, added to a page, has it served without position markers. */
export const UNMARKED_PAGES = [
  { which: "whose tree is too large to read", rest: attributedDiv(257) },
  // A marker on the tag would be its 257th attribute.
  { which: "too large to carry position markers", rest: attributedDiv(256) },
];

/** Every inline `<script>` a composed document carries, in document order. */
export function scriptsOf(composed: string): string[] {
  return [...composed.matchAll(/<script>[\s\S]*?<\/script>/g)].map(
    (match) => match[0],
  );
}

export interface Posted {
  readonly jsonrpc?: string;
  readonly id?: unknown;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
}

export const windows: DOMWindow[] = [];

export function closeComposedPages(): void {
  for (const window of windows.splice(0)) window.close();
}

export interface Page {
  readonly window: DOMWindow;
  readonly posted: Posted[];
  /** Deliver a message as if the app had posted it to the page. */
  readonly deliver: (data: unknown) => void;
  /** Deliver a message whose `event.source` is something else. */
  readonly deliverFrom: (data: unknown, source: unknown) => void;
  readonly canvasPosts: () => Posted[];
  /** Every ResizeObserver the page's scripts built, in construction order. */
  readonly observers: ObserverRecord[];
  /** Runs the animation frames the page asked for, once each. */
  readonly flushFrames: () => void;
  /** The browser records a paint entry. */
  readonly paint: () => void;
  /** The browser says how much of an element it was asked to watch is in view. */
  readonly see: (target: Element, intersectionRatio: number) => void;
  /** The same, not said until the answer is called. */
  readonly queueSight: QueueSight;
  /** The elements it is now asked to watch. */
  readonly watched: () => Element[];
}

type QueueSight = (target: Element, intersectionRatio: number) => () => void;

/**
 * jsdom has no `PerformanceObserver`. This one hands out paint entries as a
 * browser does: an observer that asks for buffered ones also gets those
 * recorded before it began, and a disconnected one gets no more.
 */
export function installPaintObserver(window: DOMWindow): () => void {
  const observers = new Set<() => void>();
  let painted = false;
  Object.defineProperty(window, "PerformanceObserver", {
    value: class {
      private readonly deliver: () => void;
      constructor(callback: (entries: null, observer: unknown) => void) {
        this.deliver = () => callback(null, this);
      }
      observe(options: { type: string; buffered: boolean }): void {
        if (options.type !== "paint") return;
        observers.add(this.deliver);
        if (painted && options.buffered) this.deliver();
      }
      disconnect(): void {
        observers.delete(this.deliver);
      }
    },
  });
  return () => {
    painted = true;
    for (const deliver of [...observers]) deliver();
  };
}

/**
 * jsdom has no `IntersectionObserver`. It draws nothing either, so this one
 * queues how much of an element is in view when asked to, and reports what is
 * still queued when the answer is called, as a browser does in a later task.
 */
export function installSightObserver(
  window: DOMWindow,
): Pick<Page, "queueSight" | "watched"> {
  type Entry = {
    readonly target: Element;
    readonly intersectionRatio: number;
  };
  type Observed = {
    readonly report: (entries: readonly Entry[]) => void;
    readonly targets: Set<Element>;
    readonly queued: Entry[];
  };
  const observers: Observed[] = [];
  Object.defineProperty(window, "IntersectionObserver", {
    value: class {
      private readonly observed: Observed;
      constructor(report: Observed["report"]) {
        this.observed = { report, targets: new Set(), queued: [] };
        observers.push(this.observed);
      }
      observe(target: Element): void {
        this.observed.targets.add(target);
      }
      disconnect(): void {
        this.observed.targets.clear();
      }
      takeRecords(): Entry[] {
        return this.observed.queued.splice(0);
      }
    },
  });
  return {
    queueSight: (target, intersectionRatio) => {
      const watching = observers.filter(({ targets }) => targets.has(target));
      for (const { queued } of watching)
        queued.push({ target, intersectionRatio });
      return () => {
        for (const { report, queued } of watching) {
          const entries = queued.splice(0);
          if (entries.length > 0) report(entries);
        }
      };
    },
    watched: () => observers.flatMap(({ targets }) => [...targets]),
  };
}

export interface ObserverRecord {
  readonly callback: () => void;
  readonly observed: Set<Element>;
}

/**
 * Runs a composed canvas document's real scripts in an isolated jsdom window.
 * The window is its own parent, so what it posts to its parent lands here.
 */
export function runComposedPage(composed: string): Page {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    runScripts: "dangerously",
    url: "https://sandbox.test/page.html",
  });
  const { window } = dom;
  windows.push(window);
  const observers: ObserverRecord[] = [];
  window.ResizeObserver = class {
    private readonly record: ObserverRecord;
    constructor(callback: () => void) {
      this.record = { callback, observed: new Set() };
      observers.push(this.record);
    }
    observe(target: Element): void {
      this.record.observed.add(target);
    }
    unobserve(target: Element): void {
      this.record.observed.delete(target);
    }
  };
  const { queueSight, watched } = installSightObserver(window);
  const paint = installPaintObserver(window);
  // The page's frames are driven by the test, not a clock.
  const frames: FrameRequestCallback[] = [];
  window.requestAnimationFrame = (callback) => frames.push(callback);
  // jsdom has no layout, so a range has no rectangles, unless a test lays the
  // page out itself.
  Object.defineProperties(window.Range.prototype, {
    getClientRects: { value: () => [] },
    getBoundingClientRect: { value: () => new DOMRect(), configurable: true },
  });
  // jsdom has neither; the page's own bootstrap relies on both.
  Object.defineProperty(window, "CSS", {
    value: { escape: (value: string) => value },
  });
  const posted: Posted[] = [];
  window.postMessage = (message: Posted) => {
    posted.push(message);
  };
  // The stamped markup is what a real canvas page would parse.
  const stamped = composed.slice(
    composed.lastIndexOf("</script>") + "</script>".length,
  );
  window.document.body.innerHTML = stamped;
  for (const script of scriptsOf(composed)) {
    window.eval(script.slice("<script>".length, -"</script>".length));
  }
  const dispatchFrom = (data: unknown, source: unknown): void => {
    const event = new window.MessageEvent("message", { data });
    Object.defineProperty(event, "source", { value: source });
    window.dispatchEvent(event);
  };
  return {
    window,
    posted,
    deliver: (data) => {
      dispatchFrom(data, window);
    },
    deliverFrom: dispatchFrom,
    observers,
    paint,
    see: (target, intersectionRatio) => queueSight(target, intersectionRatio)(),
    queueSight,
    watched,
    flushFrames: () => {
      for (const frame of frames.splice(0)) frame(0);
    },
    canvasPosts: () =>
      posted.filter(
        (message) =>
          message.method?.startsWith("traycer/canvas/") === true ||
          (message.result !== undefined && "nonce" in message.result),
      ),
  };
}

export function request(
  id: number,
  method: string,
  params: Record<string, unknown>,
) {
  return {
    jsonrpc: "2.0",
    id,
    method: `traycer/canvas/${method}`,
    params: { ...params, nonce: NONCE },
  };
}

export function loaded(page: Page): void {
  page.window.dispatchEvent(new page.window.Event("load"));
}
