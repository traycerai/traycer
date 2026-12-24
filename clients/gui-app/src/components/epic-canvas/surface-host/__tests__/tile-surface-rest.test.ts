import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import {
  measureRestingTileSurface,
  restTileSurface,
} from "@/components/epic-canvas/surface-host/tile-surface-rest";
import { DeliverableResizeObserver } from "@/__tests__/deliverable-resize-observer";

let record: HTMLElement;
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", DeliverableResizeObserver);
  record = document.body.appendChild(document.createElement("div"));
  record.innerHTML = "<p>A reply</p>";
  stop = restTileSurface(record);
});

afterEach(() => {
  stop();
  record.remove();
  DeliverableResizeObserver.instances.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** One frame; whether the record was laid out in its size step, and rested again. */
function frame(): boolean {
  vi.advanceTimersToNextFrame();
  expect(record.style.contentVisibility).toBe("");
  DeliverableResizeObserver.deliver();
  const measured = record.style.contentVisibility === "visible";
  DeliverableResizeObserver.deliver();
  expect(record.style.contentVisibility).toBe("");
  return measured;
}

/** The frame that shows the switch, and the one measuring frame after it. */
function settle(): void {
  expect([frame(), frame(), frame()]).toEqual([false, true, false]);
}

/** Applies a change and waits until every observer of `target` has heard it. */
async function changed(target: Node, change: () => void): Promise<void> {
  const heard = new Promise<void>((resolve) => {
    const last = new MutationObserver(() => {
      last.disconnect();
      resolve();
    });
    last.observe(target, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });
  change();
  await heard;
}

it("measures a record once, in the frame after the switch, and a still one no more", () => {
  settle();
  expect([frame(), frame(), frame()]).toEqual([false, false, false]);
});

it("measures it once for each change in it", async () => {
  settle();
  const text = record.querySelector("p");
  if (text === null) throw new Error("the reply is missing");
  await changed(record, () => text.append(" that goes on"));
  expect([frame(), frame()]).toEqual([true, false]);
  await changed(record, () => text.classList.add("folded"));
  expect([frame(), frame()]).toEqual([true, false]);
});

it("measures it for a change in a shadow root, one that was there and one that arrives", async () => {
  const comparison = record.appendChild(document.createElement("div"));
  const drawn = comparison.attachShadow({ mode: "open" });
  settle();
  await changed(drawn, () => drawn.append("a changed line"));
  expect([frame(), frame()]).toEqual([true, false]);

  const row = document.createElement("div");
  const late = row
    .appendChild(document.createElement("div"))
    .attachShadow({ mode: "open" });
  await changed(record, () => record.append(row));
  expect([frame(), frame()]).toEqual([true, false]);
  await changed(late, () => late.append("another line"));
  expect([frame(), frame()]).toEqual([true, false]);
});

it.each(["load", "error"])("measures it for a picture's %s", (type) => {
  const picture = record.appendChild(document.createElement("img"));
  settle();
  picture.dispatchEvent(new Event(type));
  expect([frame(), frame()]).toEqual([true, false]);
});

it("measures it for a new size, and not for the style that size is written in", async () => {
  settle();
  await changed(record, () => {
    record.style.width = "300px";
  });
  expect(frame()).toBe(false);
  measureRestingTileSurface(record);
  expect([frame(), frame()]).toEqual([true, false]);
});

it.each(["class", "style", "data-theme"])(
  "measures it for the page's %s",
  async (attribute) => {
    const page = document.documentElement;
    onTestFinished(() => page.removeAttribute(attribute));
    settle();
    await changed(page, () => page.setAttribute(attribute, "--size: 16px"));
    expect([frame(), frame()]).toEqual([true, false]);
  },
);

it("measures it for a font that arrives", () => {
  stop();
  const fonts = new EventTarget();
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: fonts,
  });
  onTestFinished(() => {
    Reflect.deleteProperty(document, "fonts");
  });
  stop = restTileSurface(record);
  settle();
  fonts.dispatchEvent(new Event("loadingdone"));
  expect([frame(), frame()]).toEqual([true, false]);
});

/** Says that an animation runs in `tree` until `end`, as an engine says it. */
function animate(
  tree: Element | ShadowRoot,
  endTime: number,
): { readonly end: () => Promise<unknown> } {
  const { promise, resolve } = Promise.withResolvers<void>();
  const running = new Set([
    {
      playState: "running",
      finished: promise,
      effect: { getComputedTiming: () => ({ endTime }) },
    },
  ]);
  Object.defineProperty(tree, "getAnimations", { value: () => [...running] });
  return {
    end: () => {
      running.clear();
      resolve();
      return Promise.allSettled([promise]);
    },
  };
}

it.each(["the record", "a shadow root in it"])(
  "keeps a record laid out until a fade in %s is over, and measures it once more",
  async (place) => {
    const comparison = record.appendChild(document.createElement("div"));
    const drawn = comparison.attachShadow({ mode: "open" });
    const fade = animate(place === "the record" ? record : drawn, 300);
    expect(frame()).toBe(false);
    vi.advanceTimersToNextFrame();
    DeliverableResizeObserver.deliver();
    DeliverableResizeObserver.deliver();
    expect(record.style.contentVisibility).toBe("visible");

    await fade.end();
    vi.advanceTimersToNextFrame();
    DeliverableResizeObserver.deliver();
    DeliverableResizeObserver.deliver();
    expect(record.style.contentVisibility).toBe("");
    expect(frame()).toBe(false);
  },
);

it("does not wait for an animation without an end", () => {
  animate(record, Infinity);
  settle();
});

it("gives the focus back that a part of the record takes in the size step", () => {
  const button = record.appendChild(document.createElement("button"));
  const typing = document.body.appendChild(document.createElement("input"));
  onTestFinished(() => typing.remove());
  settle();
  typing.focus();
  measureRestingTileSurface(record);
  vi.advanceTimersToNextFrame();
  DeliverableResizeObserver.deliver();
  button.focus();
  DeliverableResizeObserver.deliver();
  expect(document.activeElement).toBe(typing);
});

it("drops an open request when the record is shown", () => {
  settle();
  measureRestingTileSurface(record);
  stop();
  expect(frame()).toBe(false);
  measureRestingTileSurface(record);
  expect(frame()).toBe(false);
});

it("leaves a record shown in the middle of its size step laid out", () => {
  settle();
  measureRestingTileSurface(record);
  vi.advanceTimersToNextFrame();
  DeliverableResizeObserver.deliver();
  stop();
  expect(record.style.contentVisibility).toBe("");
  DeliverableResizeObserver.deliver();
  expect([frame(), frame()]).toEqual([false, false]);
});
