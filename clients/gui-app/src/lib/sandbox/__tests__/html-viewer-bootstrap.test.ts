import { JSDOM, type DOMWindow } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildHtmlViewerPrelude } from "../html-viewer-bootstrap";

interface Posted {
  readonly method?: string;
  readonly params?: {
    readonly scale?: number;
    readonly title?: string;
    readonly scroll?: { readonly top: number; readonly left: number };
  };
}

interface Page {
  readonly window: DOMWindow;
  readonly posted: Posted[];
  /** The zoom messages the page told its host about, newest last. */
  readonly zoomReports: () => number[];
  /** Delivers a message as if the given source posted it to the page. */
  readonly deliver: (data: unknown, source: unknown) => void;
  /** Dispatches a wheel event on the page and returns it. */
  readonly wheel: (init: WheelEventInit) => WheelEvent;
  /** How many distinct listeners of this type the page holds on its window. */
  readonly listenerCount: (type: string) => number;
  /** Runs every currently queued `requestAnimationFrame` callback once. */
  readonly flushAnimationFrames: () => void;
  /** The root of the page's own scrollbars, which it keeps closed. */
  readonly scrollbars: () => ShadowRoot;
}

const windows: DOMWindow[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const window of windows.splice(0)) window.close();
});

/**
 * Runs the real viewer prelude in a jsdom window that is its own parent, so
 * what it posts to its host lands in `posted`.
 */
function runViewerPage(): Page {
  const dom = new JSDOM("<!doctype html><html><body><p>hi</p></body></html>", {
    runScripts: "dangerously",
    url: "https://sandbox.test/page.html",
  });
  const { window } = dom;
  windows.push(window);
  window.ResizeObserver = class {
    observe = (): void => undefined;
    unobserve = (): void => undefined;
  };
  // jsdom has no layout or scrolling; the page asks for both.
  Object.defineProperty(window.document, "scrollingElement", {
    value: window.document.documentElement,
    configurable: true,
  });
  let nextFrameId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  window.requestAnimationFrame = (callback: FrameRequestCallback) => {
    const id = (nextFrameId += 1);
    frames.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id: number) => {
    frames.delete(id);
  };
  window.scrollTo = () => undefined;
  window.scrollBy = () => undefined;
  const posted: Posted[] = [];
  window.postMessage = (message: Posted) => {
    posted.push(message);
  };
  // Net registrations per event type, so attach and detach are observable.
  const held = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const addListener = window.addEventListener.bind(window);
  const removeListener = window.removeEventListener.bind(window);
  window.addEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options: boolean | AddEventListenerOptions | undefined,
  ): void => {
    held.set(type, (held.get(type) ?? new Set()).add(listener));
    addListener(type, listener, options);
  };
  window.removeEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options: boolean | AddEventListenerOptions | undefined,
  ): void => {
    held.get(type)?.delete(listener);
    removeListener(type, listener, options);
  };
  const attach = vi.spyOn(window.Element.prototype, "attachShadow");
  const prelude = buildHtmlViewerPrelude();
  window.eval(prelude.slice("<script>".length, -"</script>".length));
  return {
    window,
    posted,
    zoomReports: () =>
      posted.flatMap((message) =>
        message.method === "traycer/notifications/html-view" &&
        message.params?.scale !== undefined
          ? [message.params.scale]
          : [],
      ),
    deliver: (data, source) => {
      const event = new window.MessageEvent("message", { data });
      Object.defineProperty(event, "source", { value: source });
      window.dispatchEvent(event);
    },
    listenerCount: (type) => held.get(type)?.size ?? 0,
    wheel: (init) => {
      const event = new window.WheelEvent("wheel", {
        cancelable: true,
        bubbles: true,
        ...init,
      });
      window.dispatchEvent(event);
      return event;
    },
    flushAnimationFrames: () => {
      const batch = [...frames.values()];
      frames.clear();
      for (const callback of batch) callback(0);
    },
    scrollbars: () => {
      const made = attach.mock.results.at(0);
      if (made?.type !== "return") throw new Error("Expected a scrollbar root");
      return made.value;
    },
  };
}

function setViewport(
  page: Page,
  width: number,
  height: number,
  hasBox: boolean,
): void {
  Object.defineProperty(page.window, "innerWidth", {
    value: width,
    configurable: true,
  });
  Object.defineProperty(page.window, "innerHeight", {
    value: height,
    configurable: true,
  });
  Object.defineProperty(
    page.window.document.documentElement,
    "getClientRects",
    {
      value: () => ({ length: hasBox ? 1 : 0 }),
      configurable: true,
    },
  );
}

function viewMessage(enabled: boolean, scale: number) {
  return {
    jsonrpc: "2.0",
    method: "traycer/html/view",
    params: { enabled, scale },
  };
}

describe("the plain-page viewer prelude", () => {
  it("maps negative RTL horizontal scroll positions onto the scrollbar track", () => {
    const page = runViewerPage();
    setViewport(page, 800, 600, true);
    const root = page.window.document.documentElement;
    page.window.document.dispatchEvent(
      new page.window.Event("DOMContentLoaded"),
    );
    const shadow = page.scrollbars();
    root.style.direction = "rtl";
    Object.defineProperty(root, "scrollWidth", {
      value: 1600,
      configurable: true,
    });
    Object.defineProperty(root, "scrollHeight", {
      value: 600,
      configurable: true,
    });
    const horizontal = shadow.querySelector<HTMLButtonElement>(
      '[aria-label="Scroll page horizontally"]',
    );
    if (horizontal === null)
      throw new Error("Expected the horizontal scrollbar");

    const cases = [
      { scrollLeft: 0, position: 800, offset: 394 },
      { scrollLeft: -400, position: 400, offset: 197 },
      { scrollLeft: -800, position: 0, offset: 0 },
    ];
    for (const current of cases) {
      Object.defineProperty(root, "scrollLeft", {
        value: current.scrollLeft,
        configurable: true,
      });
      page.window.document.dispatchEvent(new page.window.Event("scroll"));
      page.flushAnimationFrames();

      expect(horizontal.getAttribute("aria-valuemax")).toBe("800");
      expect(horizontal.getAttribute("aria-valuenow")).toBe(
        String(current.position),
      );
      expect(horizontal.style.transform).toBe(
        `translateX(${String(current.offset)}px)`,
      );
    }
  });

  it("leaves Ctrl-wheel to the browser until the host enables zoom", () => {
    const page = runViewerPage();

    const before = page.wheel({ ctrlKey: true, deltaY: -100 });
    expect(before.defaultPrevented).toBe(false);

    page.deliver(viewMessage(true, 1), page.window);
    page.deliver(viewMessage(false, 1), page.window);
    const after = page.wheel({ ctrlKey: true, deltaY: -100 });

    expect(after.defaultPrevented).toBe(false);
    expect(page.window.document.body.style.zoom).toBe("");
  });

  it("zooms around the pinch on Ctrl-wheel once enabled, and tells the host the new scale", () => {
    const page = runViewerPage();
    page.deliver(viewMessage(true, 1), page.window);

    const event = page.wheel({ ctrlKey: true, deltaY: -100 });

    expect(event.defaultPrevented).toBe(true);
    const [, scale] = page.zoomReports();
    expect(scale).toBeCloseTo(Math.exp(0.5), 5);
    expect(Number(page.window.document.body.style.zoom)).toBeCloseTo(
      Math.exp(0.5),
      5,
    );
  });

  it("keeps the pinch's content point under its moving center", () => {
    const page = runViewerPage();
    let scrollX = 200;
    Object.defineProperties(page.window, {
      scrollX: { get: () => scrollX },
      scrollTo: {
        value: ({ left }: ScrollToOptions) => {
          scrollX = left ?? scrollX;
        },
      },
      scrollBy: {
        value: ({ left }: ScrollToOptions) => {
          scrollX += left ?? 0;
        },
      },
    });
    page.deliver(viewMessage(true, 1), page.window);

    const touch = (clientX: number) => ({ clientX, clientY: 10 });
    const dispatchPinch = (
      type: "touchstart" | "touchmove",
      center: number,
      distance: number,
    ) => {
      const event = new page.window.Event(type, {
        bubbles: true,
        cancelable: true,
      });
      const touches = [
        touch(center - distance / 2),
        touch(center + distance / 2),
      ];
      Object.defineProperty(event, "touches", {
        value: { length: 2, item: (index: number) => touches[index] ?? null },
      });
      page.window.dispatchEvent(event);
    };

    dispatchPinch("touchstart", 100, 10);
    dispatchPinch("touchmove", 120, 20);

    expect(page.zoomReports().at(-1)).toBe(2);
    expect(page.window.scrollX).toBe(480);

    dispatchPinch("touchmove", 120, 50);
    expect(page.zoomReports().at(-1)).toBe(4);
    dispatchPinch("touchmove", 140, 60);
    expect(page.window.scrollX).toBe(1060);
  });

  it("does not hijack an ordinary wheel scroll while zoom is enabled", () => {
    const page = runViewerPage();
    page.deliver(viewMessage(true, 1), page.window);

    const event = page.wheel({ ctrlKey: false, deltaY: 120 });

    expect(event.defaultPrevented).toBe(false);
    expect(page.window.document.body.style.zoom).toBe("");
  });

  it("clamps a host-chosen scale to the supported range", () => {
    const page = runViewerPage();

    page.deliver(viewMessage(true, 100), page.window);
    page.deliver(viewMessage(true, 0.001), page.window);

    expect(page.zoomReports()).toEqual([4, 4, 0.25, 0.25]);
  });

  it("ignores view messages that did not come from its host", () => {
    const page = runViewerPage();

    page.deliver(viewMessage(true, 2), { not: "the host" });
    const event = page.wheel({ ctrlKey: true, deltaY: -100 });

    expect(event.defaultPrevented).toBe(false);
    expect(page.zoomReports()).toEqual([]);
  });

  it("holds its wheel and touch-move listeners only while zoom is enabled, however often the host repeats itself", () => {
    const page = runViewerPage();
    const held = () => [
      page.listenerCount("wheel"),
      page.listenerCount("touchmove"),
    ];
    expect(held()).toEqual([0, 0]);

    page.deliver(viewMessage(true, 1), page.window);
    // A reloaded page is told its view state again on every ready.
    page.deliver(viewMessage(true, 1.5), page.window);
    expect(held()).toEqual([1, 1]);

    page.deliver(viewMessage(false, 1.5), page.window);
    page.deliver(viewMessage(false, 1.5), page.window);
    expect(held()).toEqual([0, 0]);
    expect(page.wheel({ ctrlKey: true, deltaY: -100 }).defaultPrevented).toBe(
      false,
    );

    page.deliver(viewMessage(true, 1.5), page.window);
    expect(held()).toEqual([1, 1]);
    expect(page.wheel({ ctrlKey: true, deltaY: -100 }).defaultPrevented).toBe(
      true,
    );
  });

  it("tells its host when the page takes another title, and not for another change in its head", async () => {
    const page = runViewerPage();
    const { document, MutationObserver } = page.window;
    await new Promise((resolve) => {
      document.addEventListener("DOMContentLoaded", resolve);
    });
    // Observers hear a change in the order they started watching, so once this
    // one has, the page's own already has.
    const headChanged = (change: () => void): Promise<void> =>
      new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          observer.disconnect();
          resolve();
        });
        observer.observe(document.head, { childList: true, subtree: true });
        change();
      });
    const alreadyPosted = page.posted.length;
    const newTitles = () =>
      page.posted
        .slice(alreadyPosted)
        .flatMap((message) =>
          message.method === "traycer/notifications/html-view"
            ? [message.params?.title]
            : [],
        );

    await headChanged(() => {
      document.title = "Findings";
    });
    expect(newTitles()).toEqual(["Findings"]);

    await headChanged(() => {
      document.head.appendChild(document.createElement("style"));
    });
    expect(newTitles()).toEqual(["Findings"]);
  });

  it("suppresses scroll reports when the layout box collapses, including pending debounced reports", () => {
    vi.useFakeTimers();
    const page = runViewerPage();
    page.window.document.elementFromPoint = () => null;
    const scrollReports = () =>
      page.posted.flatMap((message) =>
        message.method === "traycer/notifications/html-view" &&
        message.params?.scroll !== undefined
          ? [message.params.scroll]
          : [],
      );

    setViewport(page, 800, 600, true);
    Object.defineProperty(page.window, "scrollY", {
      value: 420,
      configurable: true,
    });
    page.window.dispatchEvent(new page.window.Event("scroll"));
    vi.advanceTimersByTime(150);
    expect(scrollReports()).toEqual([
      expect.objectContaining({ top: 420, left: 0 }),
    ]);

    // Collapse the layout box (matching Chromium under display:none, where
    // innerWidth/innerHeight stay non-zero) while a debounced report is pending.
    Object.defineProperty(page.window, "scrollY", {
      value: 0,
      configurable: true,
    });
    page.window.dispatchEvent(new page.window.Event("scroll"));
    setViewport(page, 800, 600, false);
    vi.advanceTimersByTime(150);
    expect(scrollReports()).toHaveLength(1);

    // A scroll event that fires while collapsed schedules nothing.
    page.window.dispatchEvent(new page.window.Event("scroll"));
    vi.advanceTimersByTime(150);
    expect(scrollReports()).toHaveLength(1);
  });

  it("defers traycer/html/scroll arriving while collapsed until layout returns, and honours onlyIfAtTop", () => {
    const page = runViewerPage();
    page.window.document.dispatchEvent(
      new page.window.Event("DOMContentLoaded"),
    );
    const scrollTo = vi.fn();
    page.window.scrollTo = scrollTo;
    const sendRestore = (onlyIfAtTop: boolean, top: number): void => {
      page.deliver(
        {
          jsonrpc: "2.0",
          method: "traycer/html/scroll",
          params: onlyIfAtTop
            ? { top, left: 0, anchor: null, onlyIfAtTop: true }
            : { top, left: 0, anchor: null },
        },
        page.window,
      );
    };

    // Collapsed viewport queues restore until a non-collapsed resize arrives.
    setViewport(page, 0, 0, false);
    sendRestore(false, 750);
    expect(scrollTo).not.toHaveBeenCalled();

    setViewport(page, 800, 600, true);
    page.window.dispatchEvent(new page.window.Event("resize"));
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({
      left: 0,
      top: 750,
      behavior: "instant",
    });
    scrollTo.mockClear();

    // Same-size return from display:none (no resize event) flushes on the next
    // non-collapsed animation frame.
    setViewport(page, 800, 600, false);
    sendRestore(true, 1100);
    expect(scrollTo).not.toHaveBeenCalled();
    setViewport(page, 800, 600, true);
    page.flushAnimationFrames();
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({
      left: 0,
      top: 1100,
      behavior: "instant",
    });
    scrollTo.mockClear();

    // Non-collapsed viewport with live scroll > 0 skips onlyIfAtTop restore.
    Object.defineProperty(page.window, "scrollY", {
      value: 500,
      configurable: true,
    });
    sendRestore(true, 900);
    expect(scrollTo).not.toHaveBeenCalled();

    // Non-collapsed viewport reset to (0, 0) applies onlyIfAtTop restore.
    Object.defineProperty(page.window, "scrollY", {
      value: 0,
      configurable: true,
    });
    sendRestore(true, 900);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({
      left: 0,
      top: 900,
      behavior: "instant",
    });
  });
});
