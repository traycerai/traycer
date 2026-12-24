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

it("measures a record once, in the frame after the switch, and takes no frame for a still one after", () => {
  settle();
  expect(vi.getTimerCount()).toBe(0);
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

interface Fade {
  currentTime: number | null;
  playState: AnimationPlayState;
  timeline: unknown;
}

/** An animation in `tree`, 100 ms in, as an engine that draws it no further says it. */
function animate(tree: Element | ShadowRoot, endTime: number): Fade {
  const timeline = {
    get currentTime(): number {
      return performance.now();
    },
  };
  Object.defineProperty(document, "timeline", {
    configurable: true,
    value: timeline,
  });
  onTestFinished(() => {
    Reflect.deleteProperty(document, "timeline");
  });
  const fade: Fade = { currentTime: 100, playState: "running", timeline };
  const animation = Object.assign(fade, {
    effect: { getComputedTiming: () => ({ endTime }) },
    finish: () => {
      fade.currentTime = endTime;
      fade.playState = "finished";
    },
  });
  Object.defineProperty(tree, "getAnimations", {
    value: () => (fade.currentTime === null ? [] : [animation]),
  });
  return fade;
}

it.each(["the record", "a shadow root in it"])(
  "sets a fade in %s on by the time the record rested, and measures it once more at the end",
  (place) => {
    const comparison = record.appendChild(document.createElement("div"));
    const drawn = comparison.attachShadow({ mode: "open" });
    const fade = animate(place === "the record" ? record : drawn, 300);
    expect([frame(), frame()]).toEqual([false, true]);
    const rested = performance.now();
    vi.advanceTimersByTime(80);
    measureRestingTileSurface(record);
    expect(frame()).toBe(true);
    expect(fade.currentTime).toBe(100 + performance.now() - rested);

    vi.advanceTimersByTime(200);
    expect([frame(), frame(), frame()]).toEqual([true, false, false]);
    expect(fade).toMatchObject({ currentTime: 300, playState: "finished" });
  },
);

it("sets a fade on in every frame, with no layout, until it ends", () => {
  const fade = animate(record, 300);
  settle();
  const atRest = Number(fade.currentTime) - performance.now();
  for (let i = 0; i < 5; i += 1) {
    expect(frame()).toBe(false);
    expect(fade.currentTime).toBe(atRest + performance.now());
  }
  vi.advanceTimersByTime(300);
  expect([frame(), frame()]).toEqual([true, false]);
  expect(vi.getTimerCount()).toBe(0);
});

it("takes no frame more once a fading part of the record is gone", async () => {
  const fade = animate(record, 300);
  settle();
  expect(vi.getTimerCount()).toBe(1);
  await changed(record, () => {
    record.querySelector("p")?.remove();
    fade.currentTime = null;
  });
  expect(frame()).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("sets a fade on when the record is shown, and asks for no frame at its end", () => {
  const fade = animate(record, 300);
  expect([frame(), frame()]).toEqual([false, true]);
  vi.advanceTimersByTime(80);
  stop();
  expect(fade).toMatchObject({ currentTime: 180, playState: "running" });
  vi.advanceTimersByTime(200);
  expect(frame()).toBe(false);
  expect(fade.playState).toBe("running");
});

it("leaves a fade alone that was dropped while the record rested", () => {
  const fade = animate(record, 300);
  settle();
  fade.currentTime = null;
  stop();
  expect(fade).toMatchObject({ currentTime: null, playState: "running" });
});

it.each<{ which: string; endTime: number; change: Partial<Fade> }>([
  { which: "without an end", endTime: Infinity, change: {} },
  { which: "that is paused", endTime: 300, change: { playState: "paused" } },
  { which: "on another timeline", endTime: 300, change: { timeline: null } },
])("leaves an animation $which where it is", ({ endTime, change }) => {
  const animation = Object.assign(animate(record, endTime), change);
  settle();
  vi.advanceTimersByTime(400);
  expect(frame()).toBe(false);
  stop();
  expect(animation).toMatchObject({ currentTime: 100, ...change });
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
