import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import {
  armViaGesture,
  mountController,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  field,
  physical,
  timesTold,
  typingFrames,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "performance",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "setTimeout",
      "clearTimeout",
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A video tab that has painted nothing when `painting` is false, with no arm yet. */
function unarmed(painting: boolean): MountedController {
  const mounted = mountController({
    readHostIsMac: () => null,
    readNativeTouch: () => false,
  });
  mounted.setVideoPainting(painting);
  mounted.controller.setCaptureMode("video");
  mounted.controller.noteViewportEpoch(4);
  return mounted;
}

function armed(): MountedController {
  const mounted = unarmed(true);
  armViaGesture(mounted, 1);
  return mounted;
}

function touch(
  overlay: HTMLElement,
  type: "pointerDown" | "pointerUp" | "pointerMove",
  clientY: number,
): void {
  fireEvent[type](overlay, {
    pointerId: 3,
    pointerType: "touch",
    isPrimary: true,
    clientX: 200,
    clientY,
    button: 0,
    buttons: type === "pointerUp" ? 0 : 1,
    detail: 0,
  });
}

/** A swipe up the screen of `distance` over `ms` in 60 Hz moves, lifted 8 ms after the last. */
function swipe(overlay: HTMLElement, distance: number, ms: number): void {
  touch(overlay, "pointerDown", 400);
  const steps = Math.round(ms / 16);
  for (let step = 1; step <= steps; step += 1) {
    vi.advanceTimersByTime(16);
    touch(overlay, "pointerMove", 400 - (distance * step) / steps);
  }
  vi.advanceTimersByTime(8);
  touch(overlay, "pointerUp", 400 - distance);
}

function wheels(sent: readonly BrowserScreencastClientFrame[]): number[] {
  return sent.flatMap((frame) =>
    frame.kind === "pointer" && frame.type === "wheel" ? [frame.deltaY] : [],
  );
}

function pressFrames(sent: readonly BrowserScreencastClientFrame[]): number {
  return sent.filter(
    (frame) =>
      frame.kind === "pointer" &&
      (frame.type === "down" || frame.type === "up"),
  ).length;
}

function lastSeq(sent: readonly BrowserScreencastClientFrame[]): number {
  return sent.reduce(
    (seq, frame) => (frame.kind === "pointer" ? Math.max(seq, frame.seq) : seq),
    0,
  );
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

describe("a touch fling", () => {
  it("keeps sending decaying wheels in the drag's direction after a fast lift, and none after a slow steady drag", () => {
    const fast = armed();
    swipe(fast.overlay, 150, 100);
    const drag = wheels(fast.sent);
    expect(sum(drag)).toBe(150);
    vi.advanceTimersByTime(5000);
    const tail = wheels(fast.sent).slice(drag.length);
    expect(tail.length).toBeGreaterThan(10);
    expect(tail.every((delta) => delta > 0)).toBe(true);
    tail.slice(1).forEach((delta, index) => {
      expect(delta).toBeLessThanOrEqual(tail[index]);
    });
    expect(tail[tail.length - 1]).toBeLessThan(tail[0]);

    const slow = armed();
    swipe(slow.overlay, 150, 1000);
    const dragged = wheels(slow.sent).length;
    vi.advanceTimersByTime(5000);
    expect(wheels(slow.sent).length).toBe(dragged);
  });

  it("sends no wheel after a lift that came after the finger rested", () => {
    const { overlay, sent } = armed();
    touch(overlay, "pointerDown", 400);
    for (let step = 1; step <= 6; step += 1) {
      vi.advanceTimersByTime(16);
      touch(overlay, "pointerMove", 400 - 25 * step);
    }
    vi.advanceTimersByTime(200);
    touch(overlay, "pointerUp", 250);
    const dragged = wheels(sent).length;
    vi.advanceTimersByTime(5000);
    expect(wheels(sent).length).toBe(dragged);
  });

  it("stops at a touch-down, and the lift of that touch sends no click and no wheel", () => {
    const { overlay, sent } = armed();
    swipe(overlay, 150, 100);
    const dragged = wheels(sent).length;
    vi.advanceTimersByTime(100);
    const running = wheels(sent).length;
    expect(running).toBeGreaterThan(dragged);

    touch(overlay, "pointerDown", 300);
    vi.advanceTimersByTime(80);
    touch(overlay, "pointerUp", 302);
    vi.advanceTimersByTime(2000);

    expect(wheels(sent).length).toBe(running);
    expect(pressFrames(sent)).toBe(0);
  });

  it("adds up flicks made while the last one is still running", () => {
    const { overlay, sent } = armed();
    for (let flick = 0; flick < 3; flick += 1) {
      swipe(overlay, 150, 100);
      vi.advanceTimersByTime(150);
    }
    vi.advanceTimersByTime(5000);

    expect(sum(wheels(sent))).toBeGreaterThan(3 * 150 * 2);
    expect(pressFrames(sent)).toBe(0);
  });

  it("holds Fit's wait through the fling and until the host has the last wheel", () => {
    const { controller, overlay, sent } = armed();
    swipe(overlay, 150, 100);
    let ran = 0;
    controller.afterPressReachesHost(() => {
      ran += 1;
    });
    vi.advanceTimersByTime(200);
    controller.noteInputAck(1, lastSeq(sent));
    expect(ran).toBe(0);

    vi.advanceTimersByTime(5000);
    expect(ran).toBe(0);

    controller.noteInputAck(1, lastSeq(sent));
    expect(ran).toBe(1);
  });

  it.each([
    {
      edge: "a navigation",
      happen: (mounted: MountedController) =>
        mounted.controller.noteNavState("https://b.test/", true),
    },
    {
      edge: "a new viewport epoch",
      happen: (mounted: MountedController) =>
        mounted.controller.noteViewportEpoch(5),
    },
  ])(
    "does not fling onto what follows $edge the momentum a finger built before it",
    ({ happen }) => {
      const mounted = armed();
      mounted.controller.noteNavState("https://a.test/", false);
      touch(mounted.overlay, "pointerDown", 400);
      for (let step = 1; step <= 6; step += 1) {
        vi.advanceTimersByTime(16);
        touch(mounted.overlay, "pointerMove", 400 - 25 * step);
      }
      happen(mounted);
      vi.advanceTimersByTime(8);
      touch(mounted.overlay, "pointerUp", 250);
      const dragged = wheels(mounted.sent).length;
      vi.advanceTimersByTime(5000);

      expect(wheels(mounted.sent).length).toBe(dragged);
    },
  );

  it("flings on the motion made after a navigation", () => {
    const mounted = armed();
    mounted.controller.noteNavState("https://a.test/", false);
    touch(mounted.overlay, "pointerDown", 400);
    for (let step = 1; step <= 3; step += 1) {
      vi.advanceTimersByTime(16);
      touch(mounted.overlay, "pointerMove", 400 - 25 * step);
    }
    mounted.controller.noteNavState("https://b.test/", true);
    for (let step = 4; step <= 8; step += 1) {
      vi.advanceTimersByTime(16);
      touch(mounted.overlay, "pointerMove", 400 - 25 * step);
    }
    vi.advanceTimersByTime(8);
    touch(mounted.overlay, "pointerUp", 200);
    const dragged = wheels(mounted.sent).length;
    vi.advanceTimersByTime(5000);

    expect(sum(wheels(mounted.sent).slice(dragged))).toBeGreaterThan(300);
  });

  it("keeps no momentum when the finger rested and lifted with a pixel of jitter, and flings a lift that had no move before it", () => {
    const rested = armed();
    touch(rested.overlay, "pointerDown", 400);
    for (let step = 1; step <= 3; step += 1) {
      vi.advanceTimersByTime(16);
      touch(rested.overlay, "pointerMove", 400 - 80 * step);
    }
    vi.advanceTimersByTime(60);
    touch(rested.overlay, "pointerUp", 159);
    const dragged = wheels(rested.sent).length;
    vi.advanceTimersByTime(5000);
    expect(wheels(rested.sent).length).toBe(dragged);

    const lifted = armed();
    touch(lifted.overlay, "pointerDown", 400);
    vi.advanceTimersByTime(100);
    touch(lifted.overlay, "pointerUp", 250);
    const before = wheels(lifted.sent).length;
    vi.advanceTimersByTime(5000);
    expect(sum(wheels(lifted.sent).slice(before))).toBeGreaterThan(300);
  });

  it.each([
    { painted: false, flings: false },
    { painted: true, flings: true },
  ])(
    "keeps the momentum of a drag that scrolled the page only when it had painted (painted: $painted)",
    ({ painted, flings }) => {
      const mounted = unarmed(painted);
      armViaGesture(mounted, 1);
      touch(mounted.overlay, "pointerDown", 400);
      for (let step = 1; step <= 6; step += 1) {
        vi.advanceTimersByTime(16);
        touch(mounted.overlay, "pointerMove", 400 - 25 * step);
      }
      mounted.setVideoPainting(true);
      vi.advanceTimersByTime(8);
      touch(mounted.overlay, "pointerUp", 250);
      const dragged = wheels(mounted.sent).length;
      vi.advanceTimersByTime(5000);

      const tail = sum(wheels(mounted.sent).slice(dragged));
      if (flings) expect(tail).toBeGreaterThan(300);
      else expect(tail).toBe(0);
    },
  );

  it.each([
    { painted: false, flings: false },
    { painted: true, flings: true },
  ])(
    "flings a drag held for the grant only when it replays on a painted page (painted: $painted)",
    ({ painted, flings }) => {
      const mounted = unarmed(painted);
      touch(mounted.overlay, "pointerDown", 400);
      for (let step = 1; step <= 6; step += 1) {
        vi.advanceTimersByTime(16);
        touch(mounted.overlay, "pointerMove", 400 - 25 * step);
      }
      vi.advanceTimersByTime(8);
      touch(mounted.overlay, "pointerUp", 250);
      mounted.setVideoPainting(true);
      vi.advanceTimersByTime(30);
      expect(wheels(mounted.sent)).toEqual([]);

      mounted.controller.noteArmed(1);
      const replayed = wheels(mounted.sent);
      vi.advanceTimersByTime(5000);

      const tail = sum(wheels(mounted.sent).slice(replayed.length));
      expect(sum(replayed)).toBe(flings ? 150 : 0);
      if (flings) expect(tail).toBeGreaterThan(300);
      else expect(tail).toBe(0);
    },
  );

  it.each([
    {
      name: "fast, lifted with the move",
      steps: [80, 80, 80],
      rest: 60,
      y: 159,
      lift: 0,
    },
    {
      name: "fast, lifted shortly after the move",
      steps: [80, 80, 80],
      rest: 60,
      y: 159,
      lift: 8,
    },
    {
      name: "slower, lifted with the move",
      steps: [50, 50, 50],
      rest: 55,
      y: 249,
      lift: 0,
    },
  ])(
    "keeps no momentum when the finger rested and the last coordinate arrives as a move before the lift ($name)",
    ({ steps, rest, y, lift }) => {
      const { overlay, sent } = armed();
      touch(overlay, "pointerDown", 400);
      let at = 400;
      for (const step of steps) {
        vi.advanceTimersByTime(16);
        at -= step;
        touch(overlay, "pointerMove", at);
      }
      vi.advanceTimersByTime(rest);
      touch(overlay, "pointerMove", y);
      vi.advanceTimersByTime(lift);
      touch(overlay, "pointerUp", y);
      const dragged = wheels(sent).length;
      vi.advanceTimersByTime(5000);

      expect(wheels(sent).length).toBe(dragged);
    },
  );

  it("does not take typing's target from a finger that stopped a fling when it is abandoned mid-press", () => {
    const mounted = armed();
    mounted.controller.noteTextField(
      field({ mode: "keys", inputType: "password", sampleSeq: 1 }),
    );
    swipe(mounted.overlay, 150, 100);
    vi.advanceTimersByTime(100);
    touch(mounted.overlay, "pointerDown", 300);
    mounted.controller.abandonPointers();
    const before = mounted.sent.length;

    physical(mounted, { key: "k", code: "KeyK", value: "k", caret: 1 });

    expect(typingFrames(mounted.sent.slice(before))).toEqual([
      "key rawKeyDown KeyK",
      "key char KeyK",
      "key keyUp KeyK",
    ]);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it.each([
    {
      edge: "a reload",
      happen: (mounted: MountedController) =>
        mounted.controller.requestNav({ kind: "reload" }),
    },
    {
      edge: "the arm being displaced",
      happen: (mounted: MountedController) =>
        mounted.controller.noteArmDisplaced(),
    },
    {
      edge: "the arm being replaced by a new one",
      happen: (mounted: MountedController) => {
        mounted.controller.noteArmDisplaced();
        mounted.controller.noteArmed(2);
      },
    },
    {
      edge: "the stream being lost",
      happen: (mounted: MountedController) =>
        mounted.controller.noteStreamLost(true),
    },
    {
      edge: "input access narrowing",
      happen: (mounted: MountedController) =>
        mounted.controller.setInputAccess("navigation"),
    },
    {
      edge: "a new viewport epoch",
      happen: (mounted: MountedController) =>
        mounted.controller.noteViewportEpoch(5),
    },
  ])("ends at $edge", ({ happen }) => {
    const mounted = armed();
    swipe(mounted.overlay, 150, 100);
    const dragged = wheels(mounted.sent).length;
    vi.advanceTimersByTime(100);
    expect(wheels(mounted.sent).length).toBeGreaterThan(dragged);

    happen(mounted);
    const atEdge = wheels(mounted.sent).length;
    vi.advanceTimersByTime(2000);

    expect(wheels(mounted.sent).length).toBe(atEdge);
  });
});
