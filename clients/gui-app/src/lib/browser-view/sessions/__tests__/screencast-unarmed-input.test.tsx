import { fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import {
  FRAME_SIZE,
  UNAIMED_CLICK,
  aimedAt,
  armRequests,
  fireDragMove,
  firePointerDown,
  firePointerPress,
  firePointerUp,
  fireTap,
  mountController,
  pointerFrames,
  typeText,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

/**
 * Any input from a viewer takes control of the tab (the host's
 * `takesControl`), so every kind of it has to reach the host from a tile that
 * holds no arm: it asks for control and is held until the grant.
 */

const POINT = { clientX: 200, clientY: 300 } as const;

/** A received JPEG frame showing the page unscrolled at the frame's size. */
const FRAME_METADATA = {
  offsetTop: 0,
  pageScaleFactor: 1,
  deviceWidth: FRAME_SIZE.width,
  deviceHeight: FRAME_SIZE.height,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
  timestamp: 8,
} as const;

function inputKinds(sent: readonly BrowserScreencastClientFrame[]): string[] {
  return sent.flatMap((frame) => {
    if (frame.kind === "pointer" || frame.kind === "keyboard") {
      return [`${frame.kind}:${frame.type}`];
    }
    return frame.kind === "insertText" ? ["insertText"] : [];
  });
}

/** An unarmed tile showing painted JPEG frame 7. */
function unarmedTile(): MountedController {
  const mounted = mountController(undefined);
  mounted.controller.setVisible(true);
  const run = mounted.controller.noteFrameArrived(7, FRAME_METADATA);
  mounted.controller.notePresentedFrame({ sequence: 7, run });
  return mounted;
}

function wheel(mounted: MountedController, deltaY: number): void {
  mounted.controller.handleWheel(
    new WheelEvent("wheel", { ...POINT, deltaY }),
    mounted.overlay,
  );
}

/** A repaint in place: a newer frame of the same run is painted. */
function repaintInPlace(mounted: MountedController): void {
  const run = mounted.controller.noteFrameArrived(8, FRAME_METADATA);
  mounted.controller.notePresentedFrame({ sequence: 8, run });
}

function dragMove(overlay: HTMLElement, clientX: number): void {
  fireDragMove(overlay, { ...POINT, clientX });
}

function paste(mounted: MountedController, text: string): void {
  fireEvent.paste(mounted.imeInput, { clipboardData: { getData: () => text } });
}

/** One of every kind of input a tile holds for the grant. */
function holdEveryKind(mounted: MountedController): void {
  wheel(mounted, 40);
  fireEvent.keyDown(mounted.imeInput, { key: "Enter", code: "Enter" });
  paste(mounted, "pasted");
  firePointerDown(mounted.overlay, POINT);
  dragMove(mounted.overlay, 260);
  firePointerUp(mounted.overlay, { ...POINT, clientX: 260 });
}

describe("input from a tile without control", () => {
  it("arms on a mouse wheel and scrolls the page by it once granted", () => {
    const mounted = unarmedTile();

    wheel(mounted, 40);
    wheel(mounted, 20);

    expect(armRequests(mounted.sent)).toEqual([{ kind: "arm", armEpoch: 1 }]);
    expect(pointerFrames(mounted.sent)).toEqual([]);

    mounted.controller.noteArmed(1);

    expect(mounted.engaged).toEqual([1]);
    expect(
      pointerFrames(mounted.sent).map((frame) => [frame.type, frame.deltaY]),
    ).toEqual([["wheel", 60]]);
  });

  it("scrolls by a wheel held across a switch to video, on the plane then painting", () => {
    const mounted = unarmedTile();
    wheel(mounted, 40);

    mounted.setVideoPainting(true);
    mounted.controller.setCaptureMode("video");
    mounted.controller.noteViewportEpoch(4);
    mounted.controller.noteArmed(1);

    expect(pointerFrames(mounted.sent)).toEqual([
      expect.objectContaining({
        type: "wheel",
        deltaY: 40,
        castSequence: null,
        viewportEpoch: 4,
      }),
    ]);
  });

  it("engages control on a pre-armed tile's wheel, as a press does", () => {
    const mounted = unarmedTile();
    fireEvent.pointerEnter(mounted.overlay);
    mounted.controller.noteArmed(1);
    expect(mounted.engaged).toEqual([]);

    wheel(mounted, 40);

    expect(mounted.engaged).toEqual([1]);
  });

  it("arms on a wheel after the host denied its hover pre-arm", () => {
    const mounted = unarmedTile();
    fireEvent.pointerEnter(mounted.overlay);
    mounted.controller.notePreArmDenied();
    mounted.controller.clearLocalArm(false);

    wheel(mounted, 40);
    mounted.controller.noteArmed(2);

    expect(armRequests(mounted.sent)).toEqual([
      { kind: "preArm", armEpoch: 1 },
      { kind: "arm", armEpoch: 2 },
    ]);
    expect(inputKinds(mounted.sent)).toEqual(["pointer:wheel"]);
  });

  it("drops what it held when the arm is refused", () => {
    const mounted = unarmedTile();
    holdEveryKind(mounted);

    // The host revoked the claim: nothing held may reach the page.
    mounted.controller.clearLocalArm(false);
    firePointerPress(mounted.overlay, POINT);
    mounted.controller.noteArmed(2);

    expect(inputKinds(mounted.sent)).toEqual(["pointer:down", "pointer:up"]);
  });

  it("holds nothing it was given across a navigation", () => {
    const mounted = unarmedTile();
    mounted.controller.noteNavState("https://example.com/a", false);
    holdEveryKind(mounted);

    mounted.controller.noteNavState("https://example.com/b", true);
    mounted.controller.noteArmed(1);

    expect(inputKinds(mounted.sent)).toEqual([]);
  });

  it("arms on a paste and sends it, stamped when it was pasted, once granted", () => {
    const mounted = unarmedTile();

    paste(mounted, "pasted");
    repaintInPlace(mounted);
    mounted.controller.noteArmed(1);

    expect(armRequests(mounted.sent)).toEqual([{ kind: "arm", armEpoch: 1 }]);
    expect(
      mounted.sent.filter((frame) => frame.kind === "insertText"),
    ).toMatchObject([{ text: "pasted", castSequence: 7 }]);
  });

  it("holds a key that types nothing, with its release, stamped when it was typed", () => {
    const mounted = unarmedTile();

    fireEvent.keyDown(mounted.imeInput, { key: "Enter", code: "Enter" });
    fireEvent.keyUp(mounted.imeInput, { key: "Enter", code: "Enter" });
    repaintInPlace(mounted);
    mounted.controller.noteArmed(1);

    expect(armRequests(mounted.sent)).toEqual([{ kind: "arm", armEpoch: 1 }]);
    const keys = mounted.sent.filter((frame) => frame.kind === "keyboard");
    expect(keys).toMatchObject([
      { type: "rawKeyDown", key: "Enter", castSequence: 7 },
      { type: "keyUp", key: "Enter" },
    ]);
  });

  it("releases a held key live when it comes up after the grant", () => {
    const mounted = unarmedTile();

    fireEvent.keyDown(mounted.imeInput, { key: "Escape", code: "Escape" });
    mounted.controller.noteArmed(1);
    fireEvent.keyUp(mounted.imeInput, { key: "Escape", code: "Escape" });

    expect(inputKinds(mounted.sent)).toEqual([
      "keyboard:rawKeyDown",
      "keyboard:keyUp",
    ]);
  });

  it.each([
    ["on the frame it was made on", false],
    ["after a newer frame was painted in place mid-drag", true],
  ])(
    "sends a drag that ended before the grant whole, every frame naming the press's frame, %s",
    (_when, repainted) => {
      const mounted = unarmedTile();

      firePointerDown(mounted.overlay, POINT);
      if (repainted) repaintInPlace(mounted);
      dragMove(mounted.overlay, 260);
      dragMove(mounted.overlay, 320);
      firePointerUp(mounted.overlay, { ...POINT, clientX: 320 });
      mounted.controller.noteArmed(1);

      const frames = pointerFrames(mounted.sent);
      expect(frames.map((frame) => frame.type)).toEqual([
        "down",
        "move",
        "move",
        "up",
      ]);
      // The host lands it on the picture the person saw, or refuses it all.
      expect(frames.map((frame) => frame.castSequence)).toEqual([7, 7, 7, 7]);
      expect(frames.map((frame) => frame.normalizedX)).toEqual([
        200 / FRAME_SIZE.width,
        260 / FRAME_SIZE.width,
        320 / FRAME_SIZE.width,
        320 / FRAME_SIZE.width,
      ]);
    },
  );

  it("sends a drag on the video plane naming the press's viewport epoch", () => {
    const mounted = mountController(undefined);
    mounted.setVideoPainting(true);
    mounted.controller.setCaptureMode("video");
    mounted.controller.noteViewportEpoch(4);

    firePointerDown(mounted.overlay, POINT);
    dragMove(mounted.overlay, 260);
    firePointerUp(mounted.overlay, { ...POINT, clientX: 260 });
    mounted.controller.noteArmed(1);

    const frames = pointerFrames(mounted.sent);
    expect(frames.map((frame) => frame.type)).toEqual(["down", "move", "up"]);
    for (const frame of frames) {
      expect(frame.viewportEpoch).toBe(4);
      expect(frame.castSequence).toBeNull();
    }
  });

  it("sends a press still held at the grant on the frame it was aimed at, and the drag goes on live", () => {
    const mounted = unarmedTile();

    firePointerDown(mounted.overlay, POINT);
    dragMove(mounted.overlay, 260);
    repaintInPlace(mounted);
    mounted.controller.noteArmed(1);

    expect(
      pointerFrames(mounted.sent).map((frame) => [
        frame.type,
        frame.castSequence,
      ]),
    ).toEqual([
      ["down", 7],
      ["move", 7],
    ]);

    firePointerUp(mounted.overlay, { ...POINT, clientX: 300 });

    expect(pointerFrames(mounted.sent).at(-1)).toMatchObject({
      type: "up",
      castSequence: 8,
    });
  });

  it("keeps a press the page moved under before the grant, still held, and its drag on the frame it was aimed at, and drops the text after it", () => {
    // The host refuses the press, and every later frame of its drag with it:
    // a page is never handed a drag's moves and release without its press.
    const mounted = unarmedTile();

    firePointerDown(mounted.overlay, POINT);
    const run = mounted.controller.noteFrameArrived(8, {
      ...FRAME_METADATA,
      scrollOffsetY: 40,
    });
    mounted.controller.notePresentedFrame({ sequence: 8, run });
    mounted.controller.noteArmed(1);
    dragMove(mounted.overlay, 260);
    firePointerUp(mounted.overlay, { ...POINT, clientX: 260 });
    typeText(mounted, "typed after the lost press");

    expect(
      pointerFrames(mounted.sent).map((frame) => [
        frame.type,
        frame.castSequence,
      ]),
    ).toEqual([
      ["down", 7],
      ["move", 7],
      ["up", 7],
    ]);
    expect(inputKinds(mounted.sent)).not.toContain("insertText");
  });

  it("drops a press the page moved under before the grant, still held, and its whole drag on a host older than @2.2", () => {
    const mounted = unarmedTile();
    mounted.setHostJudgesStalePress(false);

    firePointerDown(mounted.overlay, POINT);
    const run = mounted.controller.noteFrameArrived(8, {
      ...FRAME_METADATA,
      scrollOffsetY: 40,
    });
    mounted.controller.notePresentedFrame({ sequence: 8, run });
    mounted.controller.noteArmed(1);
    dragMove(mounted.overlay, 260);
    firePointerUp(mounted.overlay, { ...POINT, clientX: 260 });
    // The next press sends any move still waiting for its frame ahead of it.
    firePointerPress(mounted.overlay, POINT);

    expect(
      pointerFrames(mounted.sent).map((frame) => [
        frame.type,
        frame.castSequence,
      ]),
    ).toEqual([
      ["down", 8],
      ["up", 8],
    ]);
  });

  it("keeps a second press held behind a dropped click from reaching the page on a host older than @2.2", () => {
    const mounted = unarmedTile();
    mounted.setHostJudgesStalePress(false);

    firePointerPress(mounted.overlay, POINT);
    const run = mounted.controller.noteFrameArrived(8, {
      ...FRAME_METADATA,
      scrollOffsetY: 40,
    });
    mounted.controller.notePresentedFrame({ sequence: 8, run });
    firePointerDown(mounted.overlay, POINT);
    mounted.controller.noteArmed(1);
    dragMove(mounted.overlay, 260);
    firePointerUp(mounted.overlay, { ...POINT, clientX: 260 });
    // The next press sends any move still waiting for its frame ahead of it.
    firePointerPress(mounted.overlay, POINT);

    expect(
      pointerFrames(mounted.sent).map((frame) => [
        frame.type,
        frame.castSequence,
      ]),
    ).toEqual([
      ["down", 8],
      ["up", 8],
    ]);
  });
});

/**
 * A press on a tile with nothing painted has nothing to aim at. It still takes
 * control: it goes naming no surface, and here it is a lost press.
 */
describe("a press with nothing painted", () => {
  function blankTile(): MountedController {
    const mounted = mountController(undefined);
    mounted.controller.setVisible(true);
    return mounted;
  }

  it("asks for control with a click, and drops the text after it", () => {
    const mounted = blankTile();

    firePointerPress(mounted.overlay, POINT);
    mounted.controller.noteArmed(1);
    typeText(mounted, "typed after the lost press");

    expect(armRequests(mounted.sent)).toEqual([{ kind: "arm", armEpoch: 1 }]);
    expect(inputKinds(mounted.sent)).toEqual(["pointer:down", "pointer:up"]);
  });

  it("keeps an armed press's drag naming no surface after a frame paints mid-drag, and drops the text after it", () => {
    const mounted = blankTile();
    mounted.controller.noteArmed(1);

    firePointerDown(mounted.overlay, POINT);
    repaintInPlace(mounted);
    dragMove(mounted.overlay, 260);
    firePointerUp(mounted.overlay, { ...POINT, clientX: 260 });
    typeText(mounted, "typed after the lost press");
    expect(inputKinds(mounted.sent)).not.toContain("insertText");
    // The next press sends any move still waiting for its frame ahead of it.
    firePointerPress(mounted.overlay, POINT);

    expect(aimedAt(mounted.sent)).toEqual([
      ["down", null, null],
      ["move", null, null],
      ["up", null, null],
      ["down", 8, null],
      ["up", 8, null],
    ]);
  });

  const PRESSES = [
    ["a click, queued for the grant", firePointerPress, false],
    ["a click, on an armed tile", firePointerPress, true],
    ["a tap, queued for the grant", fireTap, false],
    ["a tap, on an armed tile", fireTap, true],
  ] as const;

  it.each(
    PRESSES.flatMap(([name, press, armed]) => [
      [
        `sends ${name}, naming no surface, to a host serving @2.2`,
        press,
        armed,
        true,
      ] as const,
      [
        `keeps ${name} here on a host older than @2.2`,
        press,
        armed,
        false,
      ] as const,
    ]),
  )("%s", (_name, press, armed, judges) => {
    const mounted = blankTile();
    mounted.setHostJudgesStalePress(judges);
    if (armed) mounted.controller.noteArmed(1);

    press(mounted.overlay, POINT);
    if (!armed) mounted.controller.noteArmed(1);

    expect(aimedAt(mounted.sent)).toEqual(judges ? UNAIMED_CLICK : []);
  });
});

/**
 * A press beside a painted frame, in the band the frame does not fill, has no
 * point on the page to aim at either: it goes as a press with nothing painted
 * does, naming no surface.
 */
describe("a press in the letterbox beside a painted frame", () => {
  const BAND = { clientX: 200, clientY: 50 } as const;

  /** Frame 7 painted at 800x300 in the 800x600 tile: bands above and below. */
  function letterboxedTile(): MountedController {
    const mounted = unarmedTile();
    mounted.controller.setFrameSize({ width: FRAME_SIZE.width, height: 300 });
    return mounted;
  }

  it.each([
    ["queued for the grant", false],
    ["on an armed tile", true],
  ])(
    "sends a click there %s naming no surface, and drops the text after it",
    (_when, armed) => {
      const mounted = letterboxedTile();
      if (armed) mounted.controller.noteArmed(1);

      firePointerPress(mounted.overlay, BAND);
      if (!armed) mounted.controller.noteArmed(1);
      typeText(mounted, "typed after the lost press");

      expect(aimedAt(mounted.sent)).toEqual(UNAIMED_CLICK);
      expect(inputKinds(mounted.sent)).not.toContain("insertText");
    },
  );

  it.each([
    ["queued for the grant", false],
    ["on an armed tile", true],
  ])(
    "keeps a click there %s here on a host older than @2.2",
    (_when, armed) => {
      const mounted = letterboxedTile();
      mounted.setHostJudgesStalePress(false);
      if (armed) mounted.controller.noteArmed(1);

      firePointerPress(mounted.overlay, BAND);
      if (!armed) mounted.controller.noteArmed(1);

      expect(pointerFrames(mounted.sent)).toEqual([]);
    },
  );

  it.each([
    ["queued for the grant", false],
    ["on an armed tile", true],
  ])(
    "sends a tap on a painted frame of unknown size %s naming no surface, and drops the text after it",
    (_when, armed) => {
      const mounted = unarmedTile();
      mounted.controller.setFrameSize(null);
      if (armed) mounted.controller.noteArmed(1);

      fireTap(mounted.overlay, POINT);
      if (!armed) mounted.controller.noteArmed(1);
      typeText(mounted, "typed after the lost press");

      expect(aimedAt(mounted.sent)).toEqual(UNAIMED_CLICK);
      expect(inputKinds(mounted.sent)).not.toContain("insertText");
    },
  );

  it("sends a click on the frame itself aimed at it", () => {
    const mounted = letterboxedTile();
    mounted.controller.noteArmed(1);

    firePointerPress(mounted.overlay, POINT);

    expect(aimedAt(mounted.sent)).toEqual([
      ["down", 7, null],
      ["up", 7, null],
    ]);
  });
});
