import { afterEach, describe, expect, it, vi } from "vitest";

import {
  GUEST_FRAME_WATCH_GLOBAL,
  type GuestFrameWatch,
} from "../../ipc-contracts/guest-frame-watch";

/** Runs the preload on `window`, as Electron does at a document's start. */
async function startWatch(window: EventTarget): Promise<GuestFrameWatch> {
  vi.resetModules();
  vi.stubGlobal("addEventListener", window.addEventListener.bind(window));
  vi.stubGlobal("dispatchEvent", (event: Event) => window.dispatchEvent(event));
  await import("../guest-frame-watch-preload");
  const watch: unknown = Reflect.get(globalThis, GUEST_FRAME_WATCH_GLOBAL);
  if (!isGuestFrameWatch(watch)) throw new Error("The preload left no watch.");
  return watch;
}

function isGuestFrameWatch(value: unknown): value is GuestFrameWatch {
  return (
    typeof value === "object" &&
    value !== null &&
    ["sequence", "scrolledSince", "inputs", "alive"].every(
      (name) => typeof Reflect.get(value, name) === "function",
    )
  );
}

describe("guest frame-watch preload", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(globalThis, GUEST_FRAME_WATCH_GLOBAL);
  });

  it.each(["scroll", "scrollend"])(
    "counts a %s the page's own capture listener stops",
    async (type) => {
      const window = new EventTarget();
      const watch = await startWatch(window);
      window.addEventListener(
        type,
        (event) => event.stopImmediatePropagation(),
        {
          capture: true,
        },
      );
      const since = watch.sequence();

      window.dispatchEvent(new Event(type));

      expect(watch.scrolledSince(window, since)).toBe(true);
      expect(watch.scrolledSince(window, watch.sequence())).toBe(false);
    },
  );

  it("counts every input that can scroll, the page's own capture listener stopping it, and nothing else", async () => {
    const window = new EventTarget();
    const watch = await startWatch(window);
    const types = [
      "wheel",
      "touchstart",
      "touchmove",
      "pointerdown",
      "keydown",
    ];
    for (const type of [...types, "click"]) {
      window.addEventListener(
        type,
        (event) => event.stopImmediatePropagation(),
        { capture: true },
      );
    }

    for (const type of [...types, "click"]) {
      window.dispatchEvent(new Event(type));
    }

    expect(watch.inputs()).toBe(types.length);
  });

  it("answers that its listeners are gone once the document is reopened", async () => {
    const window = new EventTarget();
    const watch = await startWatch(window);
    expect(watch.alive()).toBe(true);

    // `document.open()` drops every listener the window had.
    const reopened = new EventTarget();
    vi.stubGlobal("dispatchEvent", (event: Event) =>
      reopened.dispatchEvent(event),
    );

    expect(watch.alive()).toBe(false);
  });
});
