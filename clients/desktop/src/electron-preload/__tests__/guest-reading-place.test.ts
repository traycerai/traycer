import { afterEach, describe, expect, it, vi } from "vitest";
import { GUEST_READING_PLACE_KEY } from "../../ipc-contracts/guest-frames";
import { watchReadingPlace } from "../guest-reading-place";

class ScrollElement extends EventTarget {
  parentElement: ScrollElement | null = null;
  isConnected = true;
  scrollLeft = 0;
  scrollTop = 10;

  constructor(
    private readonly left: number,
    private readonly top: number,
    private readonly width: number,
    private readonly height: number,
  ) {
    super();
  }

  getBoundingClientRect() {
    return {
      left: this.left,
      right: this.left + this.width,
      top: this.top,
      bottom: this.top + this.height,
      width: this.width,
      height: this.height,
    };
  }
}

class TargetEvent extends Event {
  constructor(
    type: string,
    private readonly source: EventTarget,
  ) {
    super(type);
  }

  override get target(): EventTarget {
    return this.source;
  }
}

type ReadingPlace = {
  begin: (
    id: string,
    deadline: number,
    oldWidth: number,
    snapshot: (boxes: Element[], valid: (box: Element) => boolean) => undefined,
  ) => void;
};

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, GUEST_READING_PLACE_KEY);
});

describe("guest reading place preload", () => {
  it("keeps a visible scrolled panel after seven offscreen panels moved", () => {
    const listeners = new Map<string, EventListener[]>();
    const windowStub = {
      addEventListener: (type: string, listener: EventListener) =>
        listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    };
    const dispatch = (type: string, target: EventTarget) => {
      for (const listener of listeners.get(type) ?? [])
        listener.call(windowStub, new TargetEvent(type, target));
    };
    const offscreen = Array.from(
      { length: 7 },
      () => new ScrollElement(0, 900, 200, 100),
    );
    const visible = new ScrollElement(20, 20, 200, 100);
    const documentStub = {
      scrollingElement: new ScrollElement(0, 0, 400, 800),
      activeElement: {},
      elementFromPoint: () => visible,
    };
    vi.stubGlobal("window", windowStub);
    vi.stubGlobal("document", documentStub);
    vi.stubGlobal("Element", ScrollElement);
    vi.stubGlobal("innerWidth", 400);
    vi.stubGlobal("innerHeight", 800);
    vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible" }));
    watchReadingPlace();

    for (const panel of offscreen) {
      dispatch("scroll", panel);
      dispatch("scrollend", panel);
    }
    let captured: Element[] = [];
    const readingPlace = Reflect.get(
      globalThis,
      GUEST_READING_PLACE_KEY,
    ) as ReadingPlace;
    readingPlace.begin("place", Date.now() + 10_000, 400, (boxes) => {
      captured = boxes;
      return undefined;
    });

    expect(captured).toContain(visible);
  });
});
