import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerTileSurfaceGeometryHost,
  registerTileSurfaceGeometryPassSentinel,
  registerTileSurfaceGeometrySlot,
  remeasureTileSurfaceGeometry,
  remeasureTileSurfaceGeometrySlot,
  requestTileSurfaceGeometryPass,
  resetTileSurfaceGeometryCoordinatorForTesting,
  type TileSurfaceRect,
} from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";

/**
 * The global `MockResizeObserver` installed by `test-browser-apis.ts` is a
 * total no-op - it never invokes its callback. Installing a controllable
 * replacement at MODULE LOAD TIME (before any test body runs, so it is in
 * place before this coordinator's lazily-constructed singleton observer is
 * ever created) lets these tests fire real RO callbacks on demand. Same
 * technique this repo already used for the height-only
 * resize pin.
 */
class ControllableResizeObserver implements ResizeObserver {
  readonly callback: ResizeObserverCallback;
  readonly observed = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    controllableInstances.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
  }
}

let controllableInstances: ControllableResizeObserver[] = [];

Object.defineProperty(globalThis, "ResizeObserver", {
  configurable: true,
  writable: true,
  value: ControllableResizeObserver,
});

function resizeEntry(target: Element): ResizeObserverEntry {
  const size: ResizeObserverSize = { inlineSize: 0, blockSize: 0 };
  return {
    target,
    contentRect: fakeRect({ left: 0, top: 0, width: 0, height: 0 }),
    borderBoxSize: [size],
    contentBoxSize: [size],
    devicePixelContentBoxSize: [size],
  };
}

/** Delivers one observer batch reporting exactly `targets`, as the browser does. */
function deliverResize(...targets: ReadonlyArray<Element>): void {
  const entries = targets.map(resizeEntry);
  for (const instance of controllableInstances) {
    instance.callback(entries, instance);
  }
}

function fakeRect(rect: {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}): DOMRect {
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => rect,
  };
}

function stubRect(
  element: Element,
  rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
): void {
  element.getBoundingClientRect = () => fakeRect(rect);
}

beforeEach(() => {
  controllableInstances = [];
  resetTileSurfaceGeometryCoordinatorForTesting();
});

afterEach(() => {
  resetTileSurfaceGeometryCoordinatorForTesting();
});

describe("registration and direct-flush application", () => {
  it("applies an initial rect synchronously on registration, without waiting for a RO callback", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);

    const slot = document.createElement("div");
    stubRect(slot, { left: 50, top: 40, width: 200, height: 100 });
    const rects: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-1", slot, (rect) => rects.push(rect));

    expect(rects).toEqual([{ left: 50, top: 40, width: 200, height: 100 }]);
  });

  it("applies a slot's rect host-relative, not viewport-relative", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 20, top: 30, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);

    const slot = document.createElement("div");
    stubRect(slot, { left: 120, top: 130, width: 200, height: 100 });
    const rects: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-1", slot, (rect) => rects.push(rect));

    expect(rects[0]).toEqual({ left: 100, top: 100, width: 200, height: 100 });
  });

  it("applies a RO callback's rect update directly and synchronously in the same task - no requestAnimationFrame dependence", () => {
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);

    const slot = document.createElement("div");
    stubRect(slot, { left: 0, top: 0, width: 100, height: 100 });
    const rects: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-1", slot, (rect) => rects.push(rect));
    rects.length = 0;

    stubRect(slot, { left: 0, top: 0, width: 400, height: 300 });
    deliverResize(slot);

    // Synchronous assertion, no await/advanceTimers/rAF flush of any kind:
    // the new rect must already be applied by the time this line runs.
    expect(rects).toEqual([{ left: 0, top: 0, width: 400, height: 300 }]);
    expect(rafSpy).not.toHaveBeenCalled();
    rafSpy.mockRestore();
  });
});

describe("host-root movement invalidates every registered slot", () => {
  it("re-applies every live slot's rect when the host root itself moves, not only a slot named in the triggering batch", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);

    const slotA = document.createElement("div");
    stubRect(slotA, { left: 100, top: 100, width: 50, height: 50 });
    const rectsA: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-a", slotA, (rect) =>
      rectsA.push(rect),
    );

    const slotB = document.createElement("div");
    stubRect(slotB, { left: 300, top: 300, width: 50, height: 50 });
    const rectsB: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-b", slotB, (rect) =>
      rectsB.push(rect),
    );

    rectsA.length = 0;
    rectsB.length = 0;
    const hostRectRead = vi.spyOn(host, "getBoundingClientRect");

    // Simulate a real host-root resize (e.g. the sidebar toggling) - only
    // the HOST's own observed element changed; neither slot moved.
    hostRectRead.mockReturnValue(
      fakeRect({ left: 0, top: 0, width: 400, height: 300 }),
    );
    deliverResize(host);

    expect(rectsA).toEqual([{ left: 100, top: 100, width: 50, height: 50 }]);
    expect(rectsB).toEqual([{ left: 300, top: 300, width: 50, height: 50 }]);
    expect(hostRectRead).toHaveBeenCalledTimes(1);
  });
});

describe("explicit remeasure (position-only move)", () => {
  it("re-applies every registered slot's rect on an explicit remeasure when only its position changed and no RO callback fired", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 1000, height: 600 });
    registerTileSurfaceGeometryHost(host);

    const slotA = document.createElement("div");
    stubRect(slotA, { left: 0, top: 0, width: 500, height: 600 });
    const rectsA: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-a", slotA, (rect) =>
      rectsA.push(rect),
    );

    const slotB = document.createElement("div");
    stubRect(slotB, { left: 500, top: 0, width: 500, height: 600 });
    const rectsB: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-b", slotB, (rect) =>
      rectsB.push(rect),
    );

    rectsA.length = 0;
    rectsB.length = 0;

    // Position-only move: ONLY `left` changes, width/height stay identical -
    // exactly the "Reverse views" swap condition (`swapSplitSides`) that a
    // ResizeObserver cannot see, since it only fires on a SIZE change.
    stubRect(slotA, { left: 500, top: 0, width: 500, height: 600 });
    stubRect(slotB, { left: 0, top: 0, width: 500, height: 600 });

    // No RO callback is triggered here - proves the RO path alone cannot see
    // a position-only move: nothing has been delivered yet.
    expect(rectsA).toEqual([]);
    expect(rectsB).toEqual([]);

    remeasureTileSurfaceGeometry();

    expect(rectsA).toEqual([{ left: 500, top: 0, width: 500, height: 600 }]);
    expect(rectsB).toEqual([{ left: 0, top: 0, width: 500, height: 600 }]);
  });
});

describe("explicit remeasure (a slot without area)", () => {
  function twoSlots() {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 1000, height: 600 });
    registerTileSurfaceGeometryHost(host);
    const sentinel = document.createElement("div");
    registerTileSurfaceGeometryPassSentinel(sentinel);
    const slotOf = (key: string, left: number) => {
      const slot = document.createElement("div");
      stubRect(slot, { left, top: 0, width: 500, height: 600 });
      const rects: TileSurfaceRect[] = [];
      registerTileSurfaceGeometrySlot(key, slot, (rect) => rects.push(rect));
      rects.length = 0;
      return { slot, rects };
    };
    return { sentinel, left: slotOf("left", 0), right: slotOf("right", 500) };
  }
  const NO_AREA = { left: 0, top: 0, width: 0, height: 0 };

  it("delivers a slot with an area at once and one without only in the frame's own delivery", () => {
    const { sentinel, left, right } = twoSlots();
    stubRect(left.slot, NO_AREA);
    stubRect(right.slot, { left: 0, top: 0, width: 1000, height: 600 });

    remeasureTileSurfaceGeometry();

    expect(right.rects).toEqual([
      { left: 0, top: 0, width: 1000, height: 600 },
    ]);
    expect(left.rects).toEqual([]);

    // Only the sentinel reports: neither slot changed size since the observer
    // last looked.
    deliverResize(sentinel);

    expect(left.rects).toEqual([NO_AREA]);
    expect(right.rects).toHaveLength(1);
  });

  it("the frame's delivery reads the slot afresh: one that has its box back by then is delivered with it", () => {
    const { sentinel, left } = twoSlots();
    stubRect(left.slot, NO_AREA);
    remeasureTileSurfaceGeometry();
    stubRect(left.slot, { left: 0, top: 0, width: 500, height: 600 });

    deliverResize(sentinel);

    expect(left.rects).toEqual([{ left: 0, top: 0, width: 500, height: 600 }]);
  });
});

describe("unregister and re-registration", () => {
  it("stops delivering rect updates after unregister", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);

    const slot = document.createElement("div");
    stubRect(slot, { left: 0, top: 0, width: 100, height: 100 });
    const rects: TileSurfaceRect[] = [];
    const unregister = registerTileSurfaceGeometrySlot("chat-1", slot, (rect) =>
      rects.push(rect),
    );
    rects.length = 0;
    unregister();

    stubRect(slot, { left: 0, top: 0, width: 999, height: 999 });
    deliverResize(slot);

    expect(rects).toEqual([]);
  });

  it("a stale unregister from a displaced registration cannot clobber a fresh registration under the same key", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);

    const slot = document.createElement("div");
    stubRect(slot, { left: 0, top: 0, width: 100, height: 100 });
    const rectsFirst: TileSurfaceRect[] = [];
    const unregisterFirst = registerTileSurfaceGeometrySlot(
      "chat-1",
      slot,
      (rect) => rectsFirst.push(rect),
    );
    const rectsSecond: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-1", slot, (rect) =>
      rectsSecond.push(rect),
    );
    rectsSecond.length = 0;

    // The first registration's own cleanup fires late, after the second
    // registration has already replaced it under the identical key -
    // exactly the StrictMode double-invoke ordering the sentinel
    // bug got wrong ("cleanup cancelled but didn't clear").
    unregisterFirst();

    stubRect(slot, { left: 0, top: 0, width: 250, height: 250 });
    deliverResize(slot);

    expect(rectsSecond).toEqual([{ left: 0, top: 0, width: 250, height: 250 }]);
  });

  it("stops all slot updates and unobserves the host after host unregister", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    const unregisterHost = registerTileSurfaceGeometryHost(host);

    const slot = document.createElement("div");
    stubRect(slot, { left: 0, top: 0, width: 100, height: 100 });
    const rects: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-1", slot, (rect) => rects.push(rect));
    rects.length = 0;

    unregisterHost();
    const observer = controllableInstances.at(0);
    expect(observer?.observed.has(host)).toBe(false);
    stubRect(slot, { left: 0, top: 0, width: 250, height: 250 });
    deliverResize(slot);

    expect(rects).toEqual([]);
  });

  it("late cleanup after a test reset does not construct a replacement observer", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    const unregisterHost = registerTileSurfaceGeometryHost(host);
    const slot = document.createElement("div");
    stubRect(slot, { left: 0, top: 0, width: 100, height: 100 });
    const unregisterSlot = registerTileSurfaceGeometrySlot(
      "chat-1",
      slot,
      () => {},
    );
    expect(controllableInstances).toHaveLength(1);

    resetTileSurfaceGeometryCoordinatorForTesting();
    unregisterHost();
    unregisterSlot();

    expect(controllableInstances).toHaveLength(1);
  });
});

describe("host re-registration", () => {
  it("a later host registration replaces the coordinate origin outright", () => {
    const hostOne = document.createElement("div");
    stubRect(hostOne, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(hostOne);

    const hostTwo = document.createElement("div");
    stubRect(hostTwo, { left: 500, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(hostTwo);

    const slot = document.createElement("div");
    stubRect(slot, { left: 600, top: 0, width: 50, height: 50 });
    const rects: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("chat-1", slot, (rect) => rects.push(rect));

    expect(rects).toEqual([{ left: 100, top: 0, width: 50, height: 50 }]);
  });
});

describe("displaced-element unobserve (design-review F2)", () => {
  function soleObserver(): ControllableResizeObserver {
    const observer = controllableInstances.at(0);
    if (observer === undefined) {
      throw new Error("expected the shared observer to already be constructed");
    }
    return observer;
  }

  it("re-registering a different slot under the same key survives AND stops observing the displaced slot element", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);

    const oldSlot = document.createElement("div");
    stubRect(oldSlot, { left: 0, top: 0, width: 100, height: 100 });
    registerTileSurfaceGeometrySlot("chat-1", oldSlot, () => {});
    expect(soleObserver().observed.has(oldSlot)).toBe(true);

    const newSlot = document.createElement("div");
    stubRect(newSlot, { left: 0, top: 0, width: 200, height: 200 });
    registerTileSurfaceGeometrySlot("chat-1", newSlot, () => {});

    // New registration survives...
    expect(soleObserver().observed.has(newSlot)).toBe(true);
    // ...and the displaced target is no longer observed.
    expect(soleObserver().observed.has(oldSlot)).toBe(false);
  });

  it("a later host registration stops observing the displaced host element", () => {
    const hostOne = document.createElement("div");
    stubRect(hostOne, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(hostOne);
    expect(soleObserver().observed.has(hostOne)).toBe(true);

    const hostTwo = document.createElement("div");
    stubRect(hostTwo, { left: 500, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(hostTwo);

    expect(soleObserver().observed.has(hostTwo)).toBe(true);
    expect(soleObserver().observed.has(hostOne)).toBe(false);
  });
});

describe("a sweep reads before it delivers", () => {
  function sweepFixture() {
    const events: string[] = [];
    const host = document.createElement("div");
    host.getBoundingClientRect = () => {
      events.push("read:host");
      return fakeRect({ left: 0, top: 0, width: 800, height: 600 });
    };
    registerTileSurfaceGeometryHost(host);
    for (const key of ["a", "b", "c"]) {
      const slot = document.createElement("div");
      slot.getBoundingClientRect = () => {
        events.push(`read:${key}`);
        return fakeRect({ left: 0, top: 0, width: 10, height: 10 });
      };
      registerTileSurfaceGeometrySlot(key, slot, () => {
        events.push(`deliver:${key}`);
      });
    }
    events.length = 0;
    return { events, host };
  }

  const expectedOrder = [
    "read:host",
    "read:a",
    "read:b",
    "read:c",
    "deliver:a",
    "deliver:b",
    "deliver:c",
  ];

  it("a host-root delivery reads the host and every slot before the first delivery", () => {
    const { events, host } = sweepFixture();
    deliverResize(host);
    expect(events).toEqual(expectedOrder);
  });

  it("an explicit remeasure reads the host and every slot before the first delivery", () => {
    const { events } = sweepFixture();
    remeasureTileSurfaceGeometry();
    expect(events).toEqual(expectedOrder);
  });
});

describe("requestTileSurfaceGeometryPass", () => {
  function passFixture() {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);
    const sentinel = document.createElement("div");
    registerTileSurfaceGeometryPassSentinel(sentinel);
    const slots = new Map<string, HTMLElement>();
    const rects = new Map<string, TileSurfaceRect[]>();
    for (const [index, key] of ["a", "b", "c"].entries()) {
      const slot = document.createElement("div");
      stubRect(slot, { left: index * 20, top: 0, width: 10, height: 10 });
      const delivered: TileSurfaceRect[] = [];
      registerTileSurfaceGeometrySlot(key, slot, (rect) =>
        delivered.push(rect),
      );
      delivered.length = 0;
      slots.set(key, slot);
      rects.set(key, delivered);
    }
    function slotOf(key: string): HTMLElement {
      const slot = slots.get(key);
      if (slot === undefined) throw new Error(`no slot ${key}`);
      return slot;
    }
    function rectsOf(key: string): TileSurfaceRect[] {
      const delivered = rects.get(key);
      if (delivered === undefined) throw new Error(`no rects ${key}`);
      return delivered;
    }
    return { host, sentinel, slotOf, rectsOf };
  }

  it("watches the sentinel with the shared observer and reads nothing when asked", () => {
    const { sentinel, slotOf, rectsOf } = passFixture();
    const read = vi.spyOn(slotOf("a"), "getBoundingClientRect");
    requestTileSurfaceGeometryPass("a");
    expect(controllableInstances.at(0)?.observed.has(sentinel)).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(rectsOf("a")).toEqual([]);
  });

  it("resizes the sentinel once for two requests before a delivery, and again after a delivery", () => {
    const { sentinel } = passFixture();
    const widths: string[] = [];
    requestTileSurfaceGeometryPass("a");
    widths.push(sentinel.style.width);
    requestTileSurfaceGeometryPass("b");
    widths.push(sentinel.style.width);
    expect(widths).toEqual(["1px", "1px"]);

    deliverResize(sentinel);
    requestTileSurfaceGeometryPass("a");
    expect(sentinel.style.width).toBe("0px");
  });

  it("the delivery reads and applies every requested slot and no other", () => {
    const { sentinel, slotOf, rectsOf } = passFixture();
    const readC = vi.spyOn(slotOf("c"), "getBoundingClientRect");
    requestTileSurfaceGeometryPass("a");
    requestTileSurfaceGeometryPass("b");
    stubRect(slotOf("a"), { left: 5, top: 0, width: 10, height: 10 });
    stubRect(slotOf("b"), { left: 25, top: 0, width: 10, height: 10 });

    deliverResize(sentinel);

    expect(rectsOf("a")).toEqual([{ left: 5, top: 0, width: 10, height: 10 }]);
    expect(rectsOf("b")).toEqual([{ left: 25, top: 0, width: 10, height: 10 }]);
    expect(rectsOf("c")).toEqual([]);
    expect(readC).not.toHaveBeenCalled();
  });

  it("a request is spent by its delivery: a later sentinel delivery reads no slot", () => {
    const { sentinel, slotOf, rectsOf } = passFixture();
    requestTileSurfaceGeometryPass("a");
    deliverResize(sentinel);
    rectsOf("a").length = 0;
    const readA = vi.spyOn(slotOf("a"), "getBoundingClientRect");

    deliverResize(sentinel);

    expect(readA).not.toHaveBeenCalled();
    expect(rectsOf("a")).toEqual([]);
  });
});

describe("a delivery reads only what it reports", () => {
  function threeSlots() {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);
    const slots = ["a", "b", "c"].map((key, index) => {
      const slot = document.createElement("div");
      stubRect(slot, { left: index * 20, top: 0, width: 10, height: 10 });
      const rects: TileSurfaceRect[] = [];
      registerTileSurfaceGeometrySlot(key, slot, (rect) => rects.push(rect));
      rects.length = 0;
      return { slot, rects, read: vi.spyOn(slot, "getBoundingClientRect") };
    });
    return { host, slots };
  }

  it("a delivery reporting one slot reads and applies that slot only", () => {
    const { slots } = threeSlots();
    const [first, second, third] = slots;
    second.read.mockReturnValue(
      fakeRect({ left: 40, top: 0, width: 30, height: 10 }),
    );

    deliverResize(second.slot);

    expect(second.rects).toEqual([{ left: 40, top: 0, width: 30, height: 10 }]);
    expect(first.rects).toEqual([]);
    expect(third.rects).toEqual([]);
    expect(second.read).toHaveBeenCalled();
    expect(first.read).not.toHaveBeenCalled();
    expect(third.read).not.toHaveBeenCalled();
  });

  it("a host-root entry re-reads every slot", () => {
    const { host, slots } = threeSlots();
    deliverResize(host);
    for (const { rects, read } of slots) {
      expect(read).toHaveBeenCalledTimes(1);
      expect(rects).toHaveLength(1);
    }
  });
});

describe("remeasureTileSurfaceGeometrySlot", () => {
  it("reads and delivers the named slot only", () => {
    const host = document.createElement("div");
    stubRect(host, { left: 0, top: 0, width: 800, height: 600 });
    registerTileSurfaceGeometryHost(host);
    const slotA = document.createElement("div");
    const slotB = document.createElement("div");
    stubRect(slotA, { left: 0, top: 0, width: 10, height: 10 });
    stubRect(slotB, { left: 20, top: 0, width: 10, height: 10 });
    const rectsA: TileSurfaceRect[] = [];
    const rectsB: TileSurfaceRect[] = [];
    registerTileSurfaceGeometrySlot("a", slotA, (rect) => rectsA.push(rect));
    registerTileSurfaceGeometrySlot("b", slotB, (rect) => rectsB.push(rect));
    rectsA.length = 0;
    rectsB.length = 0;
    const readB = vi.spyOn(slotB, "getBoundingClientRect");
    stubRect(slotA, { left: 7, top: 0, width: 10, height: 10 });

    remeasureTileSurfaceGeometrySlot("a");

    expect(rectsA).toEqual([{ left: 7, top: 0, width: 10, height: 10 }]);
    expect(rectsB).toEqual([]);
    expect(readB).not.toHaveBeenCalled();
  });
});
