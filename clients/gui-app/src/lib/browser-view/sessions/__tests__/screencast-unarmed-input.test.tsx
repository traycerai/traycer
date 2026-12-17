import { fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import {
  FRAME_SIZE,
  UNAIMED_CLICK,
  aimedAt,
  armRequests,
  armViaGesture,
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
import { UNAIMED_WHEEL } from "@/lib/browser-view/sessions/screencast-input-encoding";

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

  it("sends a held wheel on the frame it was made on when nothing is painted at the grant", () => {
    const mounted = unarmedTile();
    wheel(mounted, 40);

    mounted.controller.retirePresentedFrame();
    mounted.controller.noteArmed(1);

    expect(pointerFrames(mounted.sent)).toMatchObject([
      { type: "wheel", deltaY: 40, castSequence: 7 },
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

  it("replays a second aimed press behind a dropped click on a host older than @2.2", () => {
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

    expect(
      pointerFrames(mounted.sent).map((frame) => [
        frame.type,
        frame.castSequence,
      ]),
    ).toEqual([
      ["down", 8],
      ["move", 8],
      ["up", 8],
    ]);
  });
});

const PAGE = "https://example.com/a";
const NEXT_PAGE = "https://example.com/b";

/** The reports a host sends while the tab goes to another page, or reloads. */
const NAVIGATIONS = [
  ["another page", NEXT_PAGE],
  ["a reload of the same page", PAGE],
] as const;

function navigateTo(mounted: MountedController, url: string): void {
  mounted.controller.noteNavState(PAGE, true);
  mounted.controller.noteNavState(url, true);
  mounted.controller.noteNavState(url, false);
}

const PLANES = [
  ["the JPEG picture", unarmedTile, [7, null]],
  ["the video picture", unarmedVideoTile, [null, 4]],
] as const;

/** An unarmed tile painting video whose viewport epoch is 4. */
function unarmedVideoTile(): MountedController {
  const mounted = mountController(undefined);
  mounted.controller.setVisible(true);
  mounted.setVideoPainting(true);
  mounted.controller.setCaptureMode("video");
  mounted.controller.noteViewportEpoch(4);
  return mounted;
}

function swipe(mounted: MountedController): void {
  const finger = { pointerId: 2, pointerType: "touch", ...POINT };
  fireEvent.pointerDown(mounted.overlay, { ...finger, button: 0, buttons: 1 });
  fireEvent.pointerUp(mounted.overlay, {
    ...finger,
    clientY: 260,
    button: 0,
    buttons: 0,
  });
}

function pressEnter(mounted: MountedController): void {
  fireEvent.keyDown(mounted.imeInput, { key: "Enter", code: "Enter" });
  fireEvent.keyUp(mounted.imeInput, { key: "Enter", code: "Enter" });
}

function composeText(mounted: MountedController): void {
  fireEvent.compositionStart(mounted.imeInput);
  fireEvent.compositionEnd(mounted.imeInput, { data: "composed" });
}

const TYPING = [
  ["typed text", (mounted: MountedController) => typeText(mounted, "held")],
  ["a paste", (mounted: MountedController) => paste(mounted, "held")],
  ["a composition", composeText],
  ["an Enter", pressEnter],
  [
    "an Enter still held down",
    (mounted: MountedController) => {
      fireEvent.keyDown(mounted.imeInput, { key: "Enter", code: "Enter" });
    },
  ],
] as const;

/** Every input frame sent, without the claim and sequence it was counted by. */
function inputFrames(
  sent: readonly BrowserScreencastClientFrame[],
): Array<Record<string, unknown>> {
  return sent.flatMap((frame) => {
    if (
      frame.kind !== "pointer" &&
      frame.kind !== "keyboard" &&
      frame.kind !== "insertText"
    ) {
      return [];
    }
    const { armEpoch: _armEpoch, seq: _seq, ...input } = frame;
    return [input];
  });
}

/** What goes out in place of input that must not land: it only takes control. */
const CLAIM = { ...UNAIMED_WHEEL, hasBinaryPayload: false };

/**
 * A page that navigates before the grant. What was aimed at a picture goes as
 * it was made, and the host refuses it if that page is gone. Typing names no
 * place the host can always judge, so it is never sent: one unaimed wheel takes
 * control in its place.
 */
describe("input held for its grant while the page navigates", () => {
  describe.each(PLANES)("on %s", (_plane, mountTile, [frame, epoch]) => {
    it.each(
      TYPING.flatMap(([typing, type]) =>
        NAVIGATIONS.map(([to, url]) => [typing, to, type, url] as const),
      ),
    )(
      "sends no held %s into %s, takes control, and sends the typing after it",
      (_typing, _to, type, url) => {
        const mounted = mountTile();
        mounted.controller.noteNavState(PAGE, false);
        type(mounted);

        navigateTo(mounted, url);
        mounted.controller.noteArmed(1);

        expect(mounted.engaged).toEqual([1]);
        expect(inputFrames(mounted.sent)).toEqual([CLAIM]);

        typeText(mounted, "next");
        expect(inputFrames(mounted.sent).slice(1)).toMatchObject([
          { kind: "insertText", text: "next" },
        ]);
      },
    );

    it.each(TYPING)(
      "takes control with %s made while the page loads, and sends none of it",
      (_typing, type) => {
        const mounted = mountTile();
        mounted.controller.noteNavState(PAGE, true);

        type(mounted);
        mounted.controller.noteNavState(PAGE, false);
        mounted.controller.noteArmed(1);

        expect(inputFrames(mounted.sent)).toEqual([CLAIM]);
      },
    );

    it.each([
      [
        "a click",
        (held: MountedController) => firePointerPress(held.overlay, POINT),
        ["down", "up"],
      ],
      [
        "a tap",
        (held: MountedController) => fireTap(held.overlay, POINT),
        ["down", "up"],
      ],
      ["a swipe", swipe, ["wheel"]],
      ["a wheel", (held: MountedController) => wheel(held, 40), ["wheel"]],
    ] as const)(
      "sends %s as it was made, on the picture it was made on",
      (_name, act, types) => {
        const mounted = mountTile();
        mounted.controller.noteNavState(PAGE, false);
        act(mounted);

        navigateTo(mounted, NEXT_PAGE);
        const run = mounted.controller.noteFrameArrived(9, FRAME_METADATA);
        mounted.controller.notePresentedFrame({ sequence: 9, run });
        mounted.controller.noteViewportEpoch(5);
        mounted.controller.noteArmed(1);

        expect(aimedAt(mounted.sent)).toEqual(
          types.map((type) => [type, frame, epoch]),
        );
      },
    );

    // The host refuses a hover's claim only while another viewer is driving.
    // A bare arm takes nothing from that viewer, so input has to follow it.
    it.each([
      ["typing", (held: MountedController) => typeText(held, "held"), [CLAIM]],
      [
        "a scroll",
        (held: MountedController) => wheel(held, 40),
        [
          {
            type: "wheel",
            deltaY: 40,
            castSequence: frame,
            viewportEpoch: epoch,
          },
        ],
      ],
    ] as const)(
      "takes the tab from a driving viewer with %s made while the page loads",
      (_name, make, taking) => {
        const mounted = mountTile();
        mounted.controller.noteNavState(PAGE, true);
        fireEvent.pointerEnter(mounted.overlay);
        mounted.controller.notePreArmDenied();
        mounted.controller.clearLocalArm(false);

        make(mounted);
        mounted.controller.noteArmed(2);

        expect(armRequests(mounted.sent)).toEqual([
          { kind: "preArm", armEpoch: 1 },
          { kind: "arm", armEpoch: 2 },
        ]);
        expect(inputFrames(mounted.sent)).toMatchObject(taking);
      },
    );

    it("sends one claim for all the typing, and keeps the click and the scroll in their places", () => {
      const mounted = mountTile();
      mounted.controller.noteNavState(PAGE, false);
      holdEveryKind(mounted);
      paste(mounted, "more");

      navigateTo(mounted, NEXT_PAGE);
      paste(mounted, "for the next page");
      mounted.controller.noteArmed(1);

      expect(
        inputFrames(mounted.sent).map((sent) => [sent.type, sent.deltaY]),
      ).toEqual([
        ["wheel", 40],
        ["wheel", 0],
        ["down", 0],
        ["move", 0],
        ["up", 0],
        [undefined, undefined],
      ]);
      expect(inputFrames(mounted.sent).at(-1)).toMatchObject({
        text: "for the next page",
      });
    });

    it("sends none of it but a tap to a host older than @2.2", () => {
      const mounted = mountTile();
      mounted.setHostJudgesStalePress(false);
      mounted.controller.noteNavState(PAGE, false);
      holdEveryKind(mounted);
      fireTap(mounted.overlay, POINT);

      navigateTo(mounted, NEXT_PAGE);
      mounted.controller.noteArmed(1);

      expect(aimedAt(mounted.sent)).toEqual([
        ["down", frame, epoch],
        ["up", frame, epoch],
      ]);
      expect(inputKinds(mounted.sent)).toEqual(["pointer:down", "pointer:up"]);
    });

    it.each([
      ...TYPING,
      ["a wheel", (held: MountedController) => wheel(held, 40)] as const,
      ["a swipe", swipe] as const,
    ])(
      "sends a host older than @2.2 nothing of %s made while the page loads",
      (_name, make) => {
        const mounted = mountTile();
        mounted.setHostJudgesStalePress(false);
        mounted.controller.noteNavState(PAGE, true);

        make(mounted);
        mounted.controller.noteNavState(PAGE, false);
        mounted.controller.noteArmed(1);

        expect(inputFrames(mounted.sent)).toEqual([]);
      },
    );

    it("still releases a key the page already holds", () => {
      const mounted = mountTile();
      mounted.controller.noteNavState(PAGE, false);
      mounted.controller.noteArmed(1);
      fireEvent.keyDown(mounted.imeInput, { key: "Enter", code: "Enter" });

      navigateTo(mounted, NEXT_PAGE);
      fireEvent.keyUp(mounted.imeInput, { key: "Enter", code: "Enter" });

      expect(inputKinds(mounted.sent)).toEqual([
        "keyboard:rawKeyDown",
        "keyboard:keyUp",
      ]);
    });

    it("takes control with text composed across the navigation on a tile that only holds the claim", () => {
      const mounted = mountTile();
      mounted.controller.noteNavState(PAGE, false);
      mounted.controller.noteArmed(1);
      fireEvent.compositionStart(mounted.imeInput);

      navigateTo(mounted, NEXT_PAGE);
      fireEvent.compositionEnd(mounted.imeInput, { data: "composed" });

      expect(inputFrames(mounted.sent)).toEqual([CLAIM]);
    });
  });

  // The host judges no typing while it is on video, so this is the case it
  // would land in the new page. It cannot judge it either until it hears the
  // page's navigations, which looks no different from here.
  it.each(TYPING)(
    "sends no %s from the JPEG picture once the picture has switched to video",
    (_typing, type) => {
      const mounted = unarmedTile();
      mounted.controller.noteNavState(PAGE, false);
      type(mounted);

      mounted.setVideoPainting(true);
      mounted.controller.setCaptureMode("video");
      mounted.controller.noteViewportEpoch(4);
      navigateTo(mounted, NEXT_PAGE);
      mounted.controller.noteArmed(1);

      expect(inputFrames(mounted.sent)).toEqual([CLAIM]);

      typeText(mounted, "next");
      expect(inputFrames(mounted.sent).slice(1)).toMatchObject([
        { kind: "insertText", text: "next" },
      ]);
    },
  );

  it("folds the scrolls made on each page apart", () => {
    const mounted = unarmedTile();
    mounted.controller.noteNavState(PAGE, false);
    wheel(mounted, 40);
    wheel(mounted, 20);

    navigateTo(mounted, NEXT_PAGE);
    repaintInPlace(mounted);
    wheel(mounted, 5);
    wheel(mounted, 3);
    mounted.controller.noteArmed(1);

    expect(
      pointerFrames(mounted.sent).map((sent) => [
        sent.castSequence,
        sent.deltaY,
      ]),
    ).toEqual([
      [7, 60],
      [8, 8],
    ]);
  });

  it("sends each scroll made on the video picture on the layout it was made on", () => {
    const mounted = unarmedVideoTile();
    mounted.controller.noteNavState(PAGE, false);
    wheel(mounted, 40);
    mounted.controller.noteViewportEpoch(5);
    wheel(mounted, 20);

    navigateTo(mounted, NEXT_PAGE);
    mounted.controller.noteArmed(1);

    expect(
      pointerFrames(mounted.sent).map((sent) => [
        sent.viewportEpoch,
        sent.deltaY,
      ]),
    ).toEqual([
      [4, 40],
      [5, 20],
    ]);
  });

  it("folds the scrolls made while a page loads only on the frame they were made on", () => {
    const mounted = unarmedTile();
    mounted.controller.noteNavState(PAGE, true);
    wheel(mounted, 40);
    wheel(mounted, 20);
    repaintInPlace(mounted);
    wheel(mounted, 5);
    mounted.controller.noteArmed(1);

    expect(
      pointerFrames(mounted.sent).map((sent) => [
        sent.castSequence,
        sent.deltaY,
      ]),
    ).toEqual([
      [7, 60],
      [8, 5],
    ]);
  });
});

/**
 * A scroll on a tile with nothing painted has nothing to scroll. It still takes
 * control, as a press does, and the typing after it is not a lost press's.
 */
describe("a scroll with nothing painted", () => {
  const turnWheel = (mounted: MountedController): void => wheel(mounted, 40);
  const SCROLLS = [
    ["a wheel, queued for the grant", turnWheel, false],
    ["a wheel, on an armed tile", turnWheel, true],
    ["a swipe, queued for the grant", swipe, false],
    ["a swipe, on an armed tile", swipe, true],
  ] as const;

  function blankTile(): MountedController {
    const mounted = mountController(undefined);
    mounted.controller.setVisible(true);
    return mounted;
  }

  /** The next press sends a wheel still waiting for its frame ahead of it. */
  function scrollsSent(mounted: MountedController): unknown[] {
    firePointerPress(mounted.overlay, POINT);
    return inputFrames(mounted.sent).filter(({ type }) => type === "wheel");
  }

  it.each(SCROLLS)(
    "takes control with %s, and sends the text after it",
    (_name, scroll, armed) => {
      const mounted = blankTile();
      if (armed) mounted.controller.noteArmed(1);

      scroll(mounted);
      if (!armed) mounted.controller.noteArmed(1);
      typeText(mounted, "after the scroll");

      expect(inputFrames(mounted.sent)).toMatchObject([
        CLAIM,
        { kind: "insertText", text: "after the scroll" },
      ]);
    },
  );

  it.each(SCROLLS)(
    "keeps %s here on a host older than @2.2",
    (_name, scroll, armed) => {
      const mounted = blankTile();
      mounted.setHostJudgesStalePress(false);
      if (armed) mounted.controller.noteArmed(1);

      scroll(mounted);
      if (!armed) mounted.controller.noteArmed(1);

      expect(scrollsSent(mounted)).toEqual([]);
    },
  );

  it("scrolls nothing by a wheel made before the page painted, though it has by the grant", () => {
    const mounted = blankTile();

    wheel(mounted, 40);
    repaintInPlace(mounted);
    wheel(mounted, 20);
    mounted.controller.noteArmed(1);

    expect(
      pointerFrames(mounted.sent).map((sent) => [
        sent.castSequence,
        sent.deltaY,
      ]),
    ).toEqual([
      [null, 0],
      [8, 20],
    ]);
  });

  it("keeps the whole of a scroll that leaves the picture within one animation frame", () => {
    const mounted = unarmedTile();
    mounted.controller.noteArmed(1);

    wheel(mounted, 40);
    mounted.controller.setFrameSize(null);
    wheel(mounted, 20);

    expect(scrollsSent(mounted)).toMatchObject([
      { castSequence: 7, deltaY: 40 },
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

  it("tells the person that the text after it was not sent", () => {
    const mounted = blankTile();

    firePointerPress(mounted.overlay, POINT);
    mounted.controller.noteArmed(1);
    typeText(mounted, "typed after the lost press");

    expect(inputKinds(mounted.sent)).not.toContain("insertText");
    expect(mounted.fieldConflicts.at(-1)).toBe(true);
  });

  it("raises no keyboard for a tap", () => {
    const mounted = blankTile();

    fireTap(mounted.overlay, POINT);
    mounted.controller.noteArmed(1);

    expect(aimedAt(mounted.sent)).toEqual(UNAIMED_CLICK);
    expect(document.activeElement).not.toBe(mounted.imeInput);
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

  it.each([
    ["queued for the grant", false],
    ["on an armed tile", true],
  ])(
    "sends a tap there %s on the nearest edge of the frame",
    (_when, armed) => {
      const mounted = letterboxedTile();
      if (armed) mounted.controller.noteArmed(1);

      fireTap(mounted.overlay, { clientX: 200, clientY: 20 });
      if (!armed) mounted.controller.noteArmed(1);

      expect(
        pointerFrames(mounted.sent).map(
          ({ type, castSequence, normalizedX, normalizedY }) => [
            type,
            castSequence,
            normalizedX,
            normalizedY,
          ],
        ),
      ).toEqual([
        ["down", 7, 0.25, 0],
        ["up", 7, 0.25, 0],
      ]);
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

describe("chorded mouse buttons", () => {
  const mouse = {
    ...POINT,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
  };

  it.each([
    ["already granted", true],
    ["granted after the gesture", false],
  ] as const)(
    "releases the first button while the second stays down, %s",
    (_phase, armed) => {
      const mounted = unarmedTile();
      if (armed) armViaGesture(mounted, 1);
      const { controller, overlay, sent } = mounted;

      fireEvent.pointerDown(overlay, { ...mouse, button: 0, buttons: 1 });
      fireEvent.pointerMove(overlay, { ...mouse, button: 2, buttons: 3 });
      const firstRelease = { ...mouse, clientX: 250 };
      fireEvent.pointerMove(overlay, {
        ...firstRelease,
        button: -1,
        buttons: 3,
      });
      fireEvent.pointerMove(overlay, {
        ...firstRelease,
        button: 0,
        buttons: 2,
      });
      if (armed) {
        expect(pointerFrames(sent).at(-1)).toMatchObject({
          type: "up",
          button: "left",
          buttons: 2,
        });
      }
      const lastRelease = { ...mouse, clientX: 260 };
      fireEvent.pointerMove(overlay, {
        ...lastRelease,
        button: -1,
        buttons: 2,
      });
      fireEvent.pointerUp(overlay, { ...lastRelease, button: 2, buttons: 0 });
      if (!armed) controller.noteArmed(1);

      expect(
        pointerFrames(sent).map(({ type, button, buttons }) => [
          type,
          button,
          buttons,
        ]),
      ).toEqual([
        ["down", "left", 1],
        ["down", "right", 3],
        ["move", "none", 3],
        ["up", "left", 2],
        ["move", "none", 2],
        ["up", "right", 0],
      ]);
    },
  );

  it("keeps the drag and composition when a companion button is pressed before the grant", () => {
    const { controller, imeInput, overlay, sent } = unarmedTile();
    fireEvent.pointerDown(overlay, { ...mouse, button: 0, buttons: 1 });
    fireEvent.compositionStart(imeInput);
    imeInput.value = "文";

    fireEvent.pointerMove(overlay, { ...mouse, button: 1, buttons: 5 });
    fireEvent.compositionEnd(imeInput, { data: "文" });
    fireEvent.pointerMove(overlay, { ...mouse, button: 0, buttons: 4 });
    fireEvent.pointerUp(overlay, { ...mouse, button: 1, buttons: 0 });
    controller.noteArmed(1);

    expect(
      sent.filter(
        (frame) => frame.kind === "pointer" || frame.kind === "insertText",
      ),
    ).toMatchObject([
      { kind: "pointer", type: "down", button: "left", buttons: 1 },
      { kind: "pointer", type: "down", button: "middle", buttons: 5 },
      { kind: "insertText", text: "文" },
      { kind: "pointer", type: "up", button: "left", buttons: 4 },
      { kind: "pointer", type: "up", button: "middle", buttons: 0 },
    ]);
  });
});

describe("ordered input before the grant", () => {
  it.each([
    ["left mouse", 0, "mouse", "left"],
    ["middle mouse", 1, "mouse", "middle"],
    ["right mouse", 2, "mouse", "right"],
    ["back mouse", 3, "mouse", "back"],
    ["forward mouse", 4, "mouse", "forward"],
    ["pen", 0, "pen", "left"],
  ] as const)(
    "sends the %s press and release after the grant",
    (_kind, button, pointerType, wireButton) => {
      const mounted = unarmedTile();
      const pointer = { ...POINT, button, pointerType, pointerId: 1 };
      fireEvent.pointerDown(mounted.overlay, {
        ...pointer,
        buttons: [1, 4, 2, 8, 16][button],
      });
      fireEvent.pointerUp(mounted.overlay, { ...pointer, buttons: 0 });
      const arm = armRequests(mounted.sent).at(-1);
      if (arm === undefined)
        throw new Error("the press did not request control");

      mounted.controller.noteArmed(arm.armEpoch);

      expect(pointerFrames(mounted.sent)).toMatchObject([
        { type: "down", button: wireButton },
        { type: "up", button: wireButton },
      ]);
      expect(mounted.engaged).toEqual([arm.armEpoch]);
    },
  );

  function cancelPenPress(mounted: MountedController): void {
    const pen = { ...POINT, clientX: 400, pointerId: 2, pointerType: "pen" };
    fireEvent.pointerDown(mounted.overlay, { ...pen, button: 0, buttons: 1 });
    fireEvent.pointerCancel(mounted.overlay, pen);
  }

  it.each([
    [
      "tap",
      (mounted: MountedController) => fireTap(mounted.overlay, POINT),
      "pointer:down",
    ],
    ["swipe", swipe, "pointer:wheel"],
    ["a canceled press", cancelPenPress, "pointer:wheel"],
    [
      "wheel",
      (mounted: MountedController) => wheel(mounted, 40),
      "pointer:wheel",
    ],
    [
      "key",
      (mounted: MountedController) => pressEnter(mounted),
      "keyboard:rawKeyDown",
    ],
    [
      "text",
      (mounted: MountedController) => typeText(mounted, "typed"),
      "insertText",
    ],
    [
      "paste",
      (mounted: MountedController) => paste(mounted, "pasted"),
      "insertText",
    ],
    [
      "navigation",
      (mounted: MountedController) =>
        mounted.controller.requestNav({ kind: "reload" }),
      "reload",
    ],
  ] as const)(
    "sends a taking frame for %s after the grant",
    (_kind, input, takingKind) => {
      const mounted = unarmedTile();
      input(mounted);
      const arm = armRequests(mounted.sent).at(-1);
      if (arm === undefined)
        throw new Error("the input did not request control");

      mounted.controller.noteArmed(arm.armEpoch);

      const taking = mounted.sent.find(
        (frame) =>
          (frame.kind === "pointer" || frame.kind === "keyboard"
            ? `${frame.kind}:${frame.type}`
            : frame.kind) === takingKind,
      );
      expect(taking).toBeDefined();
      expect(mounted.engaged).toEqual([arm.armEpoch]);
    },
  );

  it("leaves the right-click menu to the page while waiting for the grant", () => {
    const mounted = unarmedTile();
    const rightPress = {
      ...POINT,
      pointerId: 1,
      pointerType: "mouse",
      button: 2,
    };
    fireEvent.pointerDown(mounted.overlay, { ...rightPress, buttons: 2 });
    fireEvent.pointerUp(mounted.overlay, { ...rightPress, buttons: 0 });

    expect(fireEvent.contextMenu(mounted.overlay, rightPress)).toBe(false);
  });

  it("keeps Escape between the drag steps it interrupted", () => {
    const mounted = unarmedTile();
    firePointerDown(mounted.overlay, POINT);
    dragMove(mounted.overlay, 230);
    fireEvent.keyDown(mounted.imeInput, { key: "Escape", code: "Escape" });
    fireEvent.keyUp(mounted.imeInput, { key: "Escape", code: "Escape" });
    dragMove(mounted.overlay, 260);
    firePointerUp(mounted.overlay, { ...POINT, clientX: 260 });
    typeText(mounted, "typed");
    wheel(mounted, 40);

    mounted.controller.noteArmed(1);

    expect(inputKinds(mounted.sent)).toEqual([
      "pointer:down",
      "pointer:move",
      "keyboard:rawKeyDown",
      "keyboard:keyUp",
      "pointer:move",
      "pointer:up",
      "insertText",
      "pointer:wheel",
    ]);
  });

  it.each([
    [
      "the window loses focus",
      (mounted: MountedController) => mounted.controller.abandonKeystrokes(),
    ],
    [
      "the IME loses focus",
      (mounted: MountedController) => fireEvent.blur(mounted.imeInput),
    ],
  ] as const)("releases a held key when %s", (_name, loseFocus) => {
    const mounted = unarmedTile();
    fireEvent.keyDown(mounted.imeInput, { key: "Escape", code: "Escape" });
    loseFocus(mounted);
    mounted.controller.noteArmed(1);

    expect(inputKinds(mounted.sent)).toEqual([
      "keyboard:rawKeyDown",
      "keyboard:keyUp",
    ]);
  });

  it("drops an unfinished press held for the grant when focus leaves the tile", () => {
    const mounted = unarmedTile();
    firePointerDown(mounted.overlay, POINT);
    fireEvent.blur(mounted.imeInput);
    mounted.controller.abandonKeystrokes();
    mounted.controller.noteArmed(1);
    dragMove(mounted.overlay, 260);
    firePointerUp(mounted.overlay, { ...POINT, clientX: 260 });
    typeText(mounted, "typed after the dropped press");

    expect(inputKinds(mounted.sent)).toEqual([]);
  });

  it("keeps held scroll deltas separate from Ctrl-zoom deltas", () => {
    const mounted = unarmedTile();
    wheel(mounted, 40);
    mounted.controller.handleWheel(
      new WheelEvent("wheel", { ...POINT, deltaY: 20, ctrlKey: true }),
      mounted.overlay,
    );
    mounted.controller.noteArmed(1);

    expect(
      pointerFrames(mounted.sent).map(({ deltaY, modifiers }) => [
        deltaY,
        modifiers,
      ]),
    ).toEqual([
      [40, 0],
      [20, 2],
    ]);
  });
  it("drops a finger still down before the grant when the IME loses focus", () => {
    const mounted = unarmedTile();
    const finger = { ...POINT, pointerId: 2, pointerType: "touch", button: 0 };
    fireEvent.pointerDown(mounted.overlay, { ...finger, buttons: 1 });
    fireEvent.blur(mounted.imeInput);
    mounted.controller.noteArmed(1);
    fireEvent.pointerUp(mounted.overlay, { ...finger, buttons: 0 });

    expect(pointerFrames(mounted.sent)).toEqual([]);
  });

  it("drops a canceled pen press before the grant and still sends the earlier completed click", () => {
    const mounted = unarmedTile();
    firePointerPress(mounted.overlay, POINT);
    cancelPenPress(mounted);
    typeText(mounted, "typed after the canceled press");

    mounted.controller.noteArmed(1);

    expect(inputKinds(mounted.sent)).toEqual([
      "pointer:down",
      "pointer:up",
      "pointer:wheel",
    ]);
    expect(pointerFrames(mounted.sent)).toMatchObject([
      { type: "down", castSequence: 7, normalizedX: 0.25 },
      { type: "up", castSequence: 7, normalizedX: 0.25 },
      { ...UNAIMED_WHEEL },
    ]);
  });

  it.each([false, true])(
    "judges a pre-open canceled press on the negotiated line (presented input: %s)",
    (judged) => {
      const mounted = unarmedTile();
      mounted.controller.noteStreamLost(true);
      mounted.setHostJudgesStalePress(false);
      cancelPenPress(mounted);
      mounted.setHostJudgesStalePress(judged);
      const arm = mounted.controller.noteStreamOpened(false);
      if (arm === null)
        throw new Error("the canceled press did not request control");

      mounted.controller.noteArmed(arm.armEpoch);

      expect(pointerFrames(mounted.sent)).toMatchObject(
        judged ? [{ ...UNAIMED_WHEEL }] : [],
      );
    },
  );

  it("keeps the latest adjacent move at the cap without moving it across Escape", () => {
    const mounted = unarmedTile();
    firePointerDown(mounted.overlay, POINT);
    for (let x = 201; x <= 321; x += 1) dragMove(mounted.overlay, x);
    fireEvent.keyDown(mounted.imeInput, { key: "Escape", code: "Escape" });
    dragMove(mounted.overlay, 500);
    firePointerUp(mounted.overlay, { ...POINT, clientX: 500 });
    mounted.controller.noteArmed(1);

    const moves = pointerFrames(mounted.sent).filter(
      (frame) => frame.type === "move",
    );
    expect(moves.map((frame) => frame.normalizedX)).toEqual(
      Array.from(
        { length: 120 },
        (_, index) => (index === 119 ? 321 : 201 + index) / 800,
      ),
    );
    expect(inputKinds(mounted.sent).slice(-3)).toEqual([
      "pointer:move",
      "keyboard:rawKeyDown",
      "pointer:up",
    ]);
  });

  it("keeps both scroll targets when two panes on one frame are scrolled", () => {
    const mounted = unarmedTile();
    wheel(mounted, 40);
    mounted.controller.handleWheel(
      new WheelEvent("wheel", { ...POINT, clientX: 600, deltaY: 20 }),
      mounted.overlay,
    );
    mounted.controller.noteArmed(1);

    expect(
      pointerFrames(mounted.sent).map(({ normalizedX, deltaY }) => [
        normalizedX,
        deltaY,
      ]),
    ).toEqual([
      [0.25, 40],
      [0.75, 20],
    ]);
  });

  it.each(["held", "live"] as const)(
    "aims a long %s swipe at the pane where it started",
    (timing) => {
      const mounted = unarmedTile();
      if (timing === "live") mounted.controller.noteArmed(1);
      const finger = {
        ...POINT,
        pointerId: 2,
        pointerType: "touch",
        button: 0,
      };
      fireEvent.pointerDown(mounted.overlay, { ...finger, buttons: 1 });
      const liftX = timing === "held" ? 450 : 230;
      for (let x = 201; x <= liftX; x += 1) {
        fireEvent.pointerMove(mounted.overlay, {
          ...finger,
          clientX: x,
          buttons: 1,
        });
      }
      fireEvent.pointerUp(mounted.overlay, {
        ...finger,
        clientX: liftX,
        buttons: 0,
      });
      if (timing === "held") mounted.controller.noteArmed(1);

      const frames = pointerFrames(mounted.sent);
      if (timing === "held") expect(frames).toHaveLength(1);
      expect([
        ...new Set(frames.map(({ normalizedX }) => normalizedX)),
      ]).toEqual([0.25]);
      expect(
        frames.reduce((distance, frame) => distance + frame.deltaX, 0),
      ).toBe(200 - liftX);
    },
  );

  it("keeps a separate move allowance for each drag held before the grant", () => {
    const mounted = unarmedTile();
    for (const startX of [200, 400]) {
      firePointerDown(mounted.overlay, { ...POINT, clientX: startX });
      for (let step = 1; step <= 121; step += 1)
        dragMove(mounted.overlay, startX + step);
      firePointerUp(mounted.overlay, { ...POINT, clientX: startX + 121 });
    }
    mounted.controller.noteArmed(1);

    const frames = pointerFrames(mounted.sent);
    expect(frames.map(({ type }) => type)).toEqual([
      "down",
      ...Array<string>(120).fill("move"),
      "up",
      "down",
      ...Array<string>(120).fill("move"),
      "up",
    ]);
    expect(frames[120]?.normalizedX).toBe(321 / 800);
    expect(frames[242]?.normalizedX).toBe(521 / 800);
  });

  it("keeps scrolls before and after loading apart even when they share an original stamp", () => {
    const mounted = unarmedTile();
    mounted.controller.noteNavState(PAGE, true);
    wheel(mounted, 40);
    mounted.controller.noteNavState(PAGE, false);
    wheel(mounted, 20);
    repaintInPlace(mounted);
    mounted.controller.noteArmed(1);

    expect(
      pointerFrames(mounted.sent).map(({ castSequence, deltaY }) => [
        castSequence,
        deltaY,
      ]),
    ).toEqual([
      [7, 40],
      [8, 20],
    ]);
  });
});

/**
 * A printable key whose input event has not come yet is undecided: its down
 * is held until the event says what it typed.
 */
describe("an undecided key across the edge of navigation-only access", () => {
  function armedDesktop(): MountedController {
    const mounted = unarmedTile();
    mounted.imeInput.focus();
    armViaGesture(mounted, 1);
    return mounted;
  }

  function told(conflicts: readonly boolean[]): number {
    return conflicts.filter((shown, index) => shown && !conflicts[index - 1])
      .length;
  }

  function keyFrames(sent: readonly BrowserScreencastClientFrame[]): string[] {
    const marks: string[] = [];
    for (const frame of sent) {
      if (frame.kind === "keyboard") marks.push(`${frame.type} ${frame.code}`);
    }
    return marks;
  }

  it.each(["under navigation", "after access returns"] as const)(
    "sends nothing for the key and tells once when access narrows, with its keyup coming %s",
    (when) => {
      const mounted = armedDesktop();
      const { controller, imeInput, sent, fieldConflicts } = mounted;

      fireEvent.keyDown(imeInput, { key: "k", code: "KeyK" });
      expect(told(fieldConflicts)).toBe(0);
      controller.setInputAccess("navigation");
      expect(told(fieldConflicts)).toBe(1);
      if (when === "after access returns") {
        controller.setInputAccess("all");
        expect(told(fieldConflicts)).toBe(1);
      }
      fireEvent.keyUp(imeInput, { key: "k", code: "KeyK" });
      expect(told(fieldConflicts)).toBe(1);
      controller.setInputAccess("all");

      expect(keyFrames(sent)).toEqual([]);
      expect(told(fieldConflicts)).toBe(1);
    },
  );

  it("still releases a key whose down was sent before the edge", () => {
    const mounted = armedDesktop();
    const { controller, imeInput, sent, fieldConflicts } = mounted;
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });

    controller.setInputAccess("navigation");
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });

    expect(keyFrames(sent)).toEqual([
      "rawKeyDown ArrowLeft",
      "keyUp ArrowLeft",
    ]);
    expect(told(fieldConflicts)).toBe(0);
  });
});
