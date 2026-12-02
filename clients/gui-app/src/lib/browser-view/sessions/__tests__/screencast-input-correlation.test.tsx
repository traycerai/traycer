import { describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import {
  FRAME_SIZE,
  armViaGesture,
  firePointerPress,
  mountController,
  pageDialog,
  presentedAt,
  pointerFrames,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import type { ScreencastController } from "@/lib/browser-view/sessions/screencast-controller";

const CLICK_POINT = { clientX: 200, clientY: 300 } as const;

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

function fireInput(
  imeInput: HTMLInputElement,
  inputType: string,
  data: string,
): void {
  fireEvent(
    imeInput,
    new InputEvent("input", { bubbles: true, inputType, data }),
  );
}

/** Typing and frame acks, in the order they went out. */
function typingFrames(
  sent: readonly BrowserScreencastClientFrame[],
): BrowserScreencastClientFrame[] {
  return sent.filter(
    (frame) =>
      frame.kind === "keyboard" ||
      frame.kind === "insertText" ||
      frame.kind === "ack",
  );
}

/** A key typed on video, still held when the plane turns JPEG and frames 1 and 2 arrive. */
function holdVideoKeyAcrossSwitch(mounted: MountedController): void {
  mounted.controller.setCaptureMode("video");
  armViaGesture(mounted, 1);
  fireEvent.keyDown(mounted.imeInput, { key: "a", code: "KeyA" });
  mounted.controller.setCaptureMode("jpeg");
  mounted.controller.noteFrameArrived(1, FRAME_METADATA);
  mounted.controller.noteFrameArrived(2, FRAME_METADATA);
}

function typingLabel(frame: BrowserScreencastClientFrame): string {
  return frame.kind === "keyboard" ? frame.type : frame.kind;
}

function clickUnarmed(overlay: HTMLElement): void {
  firePointerPress(overlay, CLICK_POINT);
}

/** A finger's tap - translated on its own path, not through the arm buffer. */
function tapUnarmed(overlay: HTMLElement): void {
  const touch = { pointerId: 2, pointerType: "touch", ...CLICK_POINT };
  fireEvent.pointerDown(overlay, { ...touch, button: 0, buttons: 1 });
  fireEvent.pointerUp(overlay, { ...touch, button: 0, buttons: 0 });
}

describe("screencast input correlation", () => {
  it.each(["mouse", "touch"])(
    "discards a composition after a lost %s press and a new target",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      armViaGesture(mounted, 1);
      const press = pointerType === "touch" ? tapUnarmed : clickUnarmed;

      fireEvent.compositionStart(imeInput);
      press(overlay);
      controller.notePresentedFrame(presentedAt(7));
      press(overlay);
      fireEvent.compositionEnd(imeInput, { data: "old field" });

      fireEvent.compositionStart(imeInput);
      fireEvent.compositionEnd(imeInput, { data: "new field" });

      expect(pointerFrames(sent).map(({ type }) => type)).toEqual([
        "down",
        "up",
      ]);
      expect(sent.filter((frame) => frame.kind === "insertText")).toMatchObject(
        [{ text: "new field" }],
      );
    },
  );

  it.each([true, false])(
    "uses the touchdown geometry for both ends of a tap (already armed = %s)",
    (alreadyArmed) => {
      const mounted = mountController(undefined);
      const { controller, overlay, image, sent } = mounted;
      if (alreadyArmed) armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));
      const touch = { pointerId: 2, pointerType: "touch", ...CLICK_POINT };

      fireEvent.pointerDown(overlay, { ...touch, button: 0, buttons: 1 });
      image.getBoundingClientRect = () => new DOMRect(100, 0, 800, 600);
      fireEvent.pointerUp(overlay, {
        ...touch,
        button: 0,
        buttons: 0,
        shiftKey: true,
      });
      if (!alreadyArmed) controller.noteArmed(1);

      expect(pointerFrames(sent)).toMatchObject([
        { type: "down", normalizedX: 0.25, castSequence: 7, modifiers: 0 },
        { type: "up", normalizedX: 0.25, castSequence: 7, modifiers: 8 },
      ]);
    },
  );

  it("targets the painted JPEG instead of the acknowledged arrival", () => {
    const mounted = mountController(undefined);
    const { controller, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(7));

    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    expect(sent).toContainEqual({
      kind: "ack",
      sequence: 8,
      hasBinaryPayload: false,
    });

    fireEvent.keyDown(imeInput, { key: "a", code: "KeyA" });
    controller.notePresentedFrame({ sequence: 8, run });
    fireInput(imeInput, "insertText", "a");
    fireEvent.keyUp(imeInput, { key: "a", code: "KeyA" });
    fireEvent.paste(imeInput, { clipboardData: { getData: () => "paste" } });

    const [down, char, up, paste] = sent.filter(
      (frame) => frame.kind === "keyboard" || frame.kind === "insertText",
    );
    expect(down).toMatchObject({ type: "rawKeyDown", castSequence: 7 });
    expect(char).toMatchObject({ type: "char", castSequence: 7 });
    expect(up).toMatchObject({ type: "keyUp" });
    expect(up).not.toHaveProperty("castSequence");
    expect(paste).toMatchObject({
      kind: "insertText",
      text: "paste",
      castSequence: 8,
    });
  });

  it("keeps each queued text commit on its own presented JPEG", () => {
    const { controller, imeInput, sent } = mountController(undefined);
    for (const [sequence, text] of [
      [null, "blank"],
      [7, "first"],
      [8, "second"],
    ] as const) {
      if (sequence !== null)
        controller.notePresentedFrame(presentedAt(sequence));
      fireEvent.compositionStart(imeInput);
      fireEvent.compositionEnd(imeInput, { data: text });
    }

    controller.noteArmed(1);

    expect(sent.filter((frame) => frame.kind === "insertText")).toMatchObject([
      { text: "blank", castSequence: null },
      { text: "first", castSequence: 7 },
      { text: "second", castSequence: 8 },
    ]);
  });

  // The host reads an explicit `null` as a JPEG viewer with nothing painted and
  // drops the input; a video viewer's input names no frame at all.
  it("sends text held on video unstamped after the plane turns JPEG, apart from JPEG text", () => {
    const { controller, imeInput, sent } = mountController(undefined);
    controller.setCaptureMode("video");
    fireEvent.compositionStart(imeInput);
    fireEvent.compositionEnd(imeInput, { data: "video " });
    controller.setCaptureMode("jpeg");
    fireEvent.compositionStart(imeInput);
    fireEvent.compositionEnd(imeInput, { data: "jpeg" });

    controller.noteArmed(1);

    const texts = sent.filter((frame) => frame.kind === "insertText");
    expect(texts).toMatchObject([
      { text: "video " },
      { text: "jpeg", castSequence: null },
    ]);
    expect(texts[0]).not.toHaveProperty("castSequence");
  });

  it.each([
    [
      "a refused arm",
      (controller: ScreencastController) => controller.clearLocalArm(false),
    ],
    [
      "a navigation",
      (controller: ScreencastController) =>
        controller.noteNavState("https://second.test", false),
    ],
  ] as const)("drops text held on video after %s", (_cause, teardown) => {
    const { controller, imeInput, sent } = mountController(undefined);
    controller.noteNavState("https://first.test", false);
    controller.setCaptureMode("video");
    fireEvent.compositionStart(imeInput);
    fireEvent.compositionEnd(imeInput, { data: "held" });
    teardown(controller);
    controller.setCaptureMode("jpeg");

    controller.noteArmed(1);

    expect(sent.filter((frame) => frame.kind === "insertText")).toEqual([]);
  });

  // The host judges unstamped input as video only until this viewer's first
  // JPEG ack, so a key typed on video holds the acks until its keystroke ends,
  // then goes out unstamped and once, ahead of them. Nothing stays held: a
  // held ack stalls the cast.
  it.each<
    readonly [string, (mounted: MountedController) => void, readonly string[]]
  >([
    [
      "its input",
      ({ imeInput }) => fireInput(imeInput, "insertText", "a"),
      ["rawKeyDown", "char", "ack", "ack"],
    ],
    [
      "compositionstart",
      ({ imeInput }) => fireEvent.compositionStart(imeInput),
      ["ack", "ack"],
    ],
    [
      "its release",
      ({ imeInput }) => fireEvent.keyUp(imeInput, { key: "a", code: "KeyA" }),
      ["rawKeyDown", "char", "ack", "ack", "keyUp"],
    ],
    [
      "its first autorepeat",
      ({ imeInput }) =>
        fireEvent.keyDown(imeInput, { key: "a", code: "KeyA", repeat: true }),
      ["rawKeyDown", "char", "ack", "ack"],
    ],
    [
      "other committed text",
      ({ imeInput }) => fireInput(imeInput, "insertText", "b"),
      ["ack", "ack", "insertText"],
    ],
    [
      "composition text",
      ({ imeInput }) => fireInput(imeInput, "insertCompositionText", "k"),
      ["ack", "ack"],
    ],
    [
      "a beforeinput of composition text",
      ({ controller, imeInput }) => {
        imeInput.addEventListener("beforeinput", controller.handleBeforeInput);
        fireEvent(
          imeInput,
          new InputEvent("beforeinput", {
            bubbles: true,
            inputType: "insertCompositionText",
            data: "k",
          }),
        );
      },
      ["ack", "ack"],
    ],
    [
      "a press",
      ({ overlay }) => firePointerPress(overlay, CLICK_POINT),
      ["ack", "ack"],
    ],
    [
      "a page dialog",
      ({ controller }) => controller.setActiveDialog(pageDialog(1)),
      ["ack", "ack"],
    ],
    ["a disarm", ({ controller }) => controller.disarm(), ["ack", "ack"]],
    [
      "focus leaving",
      ({ imeInput }) =>
        fireEvent.blur(imeInput, { relatedTarget: document.body }),
      ["ack", "ack"],
    ],
    [
      "the tile hiding",
      ({ controller }) => controller.detachLocalArm(),
      ["ack", "ack"],
    ],
    [
      "the stream's teardown",
      ({ controller }) => controller.clearLocalArm(false),
      ["ack", "ack"],
    ],
    [
      "a navigation",
      ({ controller }) => controller.noteNavState("https://second.test", false),
      ["ack", "ack"],
    ],
    [
      "a paste",
      ({ imeInput }) =>
        fireEvent.paste(imeInput, { clipboardData: { getData: () => "p" } }),
      ["ack", "ack", "insertText"],
    ],
    [
      "the plane returning to video",
      ({ controller }) => controller.setCaptureMode("video"),
      ["ack", "ack"],
    ],
  ])(
    "releases the acks a key held on video holds when %s ends it",
    (_end, end, released) => {
      const mounted = mountController(undefined);
      const { controller, sent } = mounted;
      controller.setVisible(true);
      holdVideoKeyAcrossSwitch(mounted);
      expect(typingFrames(sent)).toEqual([]);

      end(mounted);
      controller.noteFrameArrived(3, FRAME_METADATA);

      const typing = typingFrames(sent);
      expect(typing.map(typingLabel)).toEqual([...released, "ack"]);
      expect(
        typing.flatMap((frame) =>
          frame.kind === "ack" ? [frame.sequence] : [],
        ),
      ).toEqual([1, 2, 3]);
      for (const frame of typing.filter(({ kind }) => kind === "keyboard"))
        expect(frame).not.toHaveProperty("castSequence");
    },
  );

  it("acks every JPEG frame on arrival while a key typed on JPEG is held", () => {
    const mounted = mountController(undefined);
    const { controller, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);

    fireEvent.keyDown(imeInput, { key: "a", code: "KeyA" });
    controller.noteFrameArrived(1, FRAME_METADATA);
    fireInput(imeInput, "insertText", "a");

    expect(typingFrames(sent)).toMatchObject([
      { kind: "ack", sequence: 1 },
      { type: "rawKeyDown", castSequence: null },
      { type: "char", castSequence: null },
    ]);
  });

  it("sends no key held on video that its keystroke turned into a composition", () => {
    const mounted = mountController(undefined);
    const { imeInput, sent } = mounted;
    holdVideoKeyAcrossSwitch(mounted);

    fireEvent.compositionStart(imeInput);
    fireEvent.compositionEnd(imeInput, { data: "あ" });
    fireEvent.keyUp(imeInput, { key: "a", code: "KeyA" });

    const typing = typingFrames(sent);
    expect(typing.map(typingLabel)).toEqual(["ack", "ack", "insertText"]);
    expect(typing[2]).toMatchObject({ text: "あ" });
  });

  it.each([
    ["https://second.test", false],
    ["https://first.test", true],
  ] as const)(
    "drops committed text held for an arm when navigation reports %s (loading = %s)",
    (url, loading) => {
      const { controller, imeInput, sent } = mountController(undefined);
      controller.noteNavState("https://first.test", false);

      fireEvent.compositionStart(imeInput);
      fireEvent.compositionEnd(imeInput, { data: "old page" });
      controller.noteNavState(url, loading);
      controller.noteNavState(url, false);
      fireEvent.compositionStart(imeInput);
      fireEvent.compositionEnd(imeInput, { data: "new page" });
      controller.noteNavState(url, false);

      controller.noteArmed(1);

      expect(sent.filter((frame) => frame.kind === "insertText")).toMatchObject(
        [{ text: "new page" }],
      );
    },
  );

  it("does not replay pre-arm text across an indistinguishable same-URL reload", () => {
    const { controller, imeInput, sent } = mountController(undefined);
    const url = "https://page.test";
    controller.noteNavState(url, false);
    controller.noteNavState(url, true);
    fireEvent.compositionStart(imeInput);
    fireEvent.compositionEnd(imeInput, { data: "old document" });
    controller.noteNavState(url, true);
    controller.noteArmed(1);

    expect(sent.filter((frame) => frame.kind === "insertText")).toEqual([]);
  });

  it("discards a pre-arm composition that began during a reload and ended after it", () => {
    const { controller, imeInput, sent } = mountController(undefined);
    const url = "https://page.test";
    controller.noteNavState(url, false);
    controller.noteNavState(url, true);
    fireEvent.compositionStart(imeInput);
    controller.noteNavState(url, true);
    controller.noteNavState(url, false);
    fireEvent.compositionEnd(imeInput, { data: "old document" });
    fireEvent.compositionStart(imeInput);
    fireEvent.compositionEnd(imeInput, { data: "new document" });

    controller.noteArmed(1);

    expect(sent.filter((frame) => frame.kind === "insertText")).toMatchObject([
      { text: "new document" },
    ]);
  });

  it("voids compositions when the reported page changes, keeping repeats eligible", () => {
    const mounted = mountController(undefined);
    const { controller, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    controller.noteNavState("https://first.test", false);

    fireEvent.compositionStart(imeInput);
    controller.noteNavState("https://second.test", false);
    fireEvent.compositionEnd(imeInput, { data: "old page" });

    fireEvent.compositionStart(imeInput);
    controller.noteNavState("https://second.test", false);
    fireEvent.compositionEnd(imeInput, { data: "new page" });

    expect(sent.filter((frame) => frame.kind === "insertText")).toMatchObject([
      { text: "new page" },
    ]);
  });

  it("starts a new mouse click count after an unmapped down", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(100);
    try {
      const mounted = mountController(undefined);
      const { controller, overlay, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));

      clickUnarmed(overlay);
      controller.setFrameSize(null);
      clickUnarmed(overlay);
      controller.setFrameSize(FRAME_SIZE);
      clickUnarmed(overlay);
      clickUnarmed(overlay);

      expect(pointerFrames(sent).map(({ clickCount }) => clickCount)).toEqual([
        1, 1, 1, 1, 2, 2,
      ]);
    } finally {
      clock.mockRestore();
    }
  });

  it("keeps the completed arming click after a second mouse press is discarded", () => {
    const { controller, overlay, sent } = mountController(undefined);
    controller.notePresentedFrame(presentedAt(7));

    clickUnarmed(overlay);
    firePointerPress(overlay, { clientX: 400, clientY: 300 });
    controller.noteArmed(1);

    expect(pointerFrames(sent)).toMatchObject([
      { type: "down", normalizedX: 0.25, clickCount: 1 },
      { type: "up", normalizedX: 0.25, clickCount: 1 },
    ]);
  });

  it.each(["cancel", "up"] as const)(
    "keeps an accepted pointer down across a rejected pointer's %s",
    (release) => {
      const { controller, overlay, sent } = mountController(undefined);
      controller.notePresentedFrame(presentedAt(7));
      const rejected = { pointerId: 2, pointerType: "pen", ...CLICK_POINT };
      const accepted = { pointerId: 1, pointerType: "mouse", ...CLICK_POINT };

      if (release === "cancel") {
        clickUnarmed(overlay);
        fireEvent.pointerDown(overlay, { ...rejected, button: 0, buttons: 1 });
        controller.noteArmed(1);
      } else {
        controller.startArmEpoch();
        controller.noteArmed(1);
      }
      fireEvent.pointerDown(overlay, { ...accepted, button: 0, buttons: 1 });

      if (release === "cancel") {
        fireEvent.pointerCancel(overlay, rejected);
      } else {
        controller.setFrameSize(null);
        fireEvent.pointerDown(overlay, { ...rejected, button: 0, buttons: 1 });
        controller.setFrameSize(FRAME_SIZE);
        fireEvent.pointerUp(overlay, { ...rejected, button: 0, buttons: 0 });
      }
      expect(pointerFrames(sent).at(-1)?.type).toBe("down");

      fireEvent.pointerUp(overlay, {
        ...accepted,
        button: 0,
        buttons: 0,
        clientX: 400,
      });
      expect(pointerFrames(sent).at(-1)).toMatchObject({
        type: "up",
        normalizedX: 0.5,
      });
    },
  );

  it.each(["pen", "touch"] as const)(
    "keeps a held mouse button owned by the mouse when a %s press maps",
    (pointerType) => {
      const mounted = mountController(undefined);
      const { controller, overlay, sent } = mounted;
      armViaGesture(mounted, 1);
      controller.notePresentedFrame(presentedAt(7));
      const competing = { pointerId: 2, pointerType, ...CLICK_POINT };

      fireEvent.pointerDown(overlay, {
        pointerId: 1,
        pointerType: "mouse",
        ...CLICK_POINT,
        button: 0,
        buttons: 1,
      });
      fireEvent.pointerDown(overlay, { ...competing, button: 0, buttons: 1 });
      if (pointerType === "touch") {
        fireEvent.pointerUp(overlay, { ...competing, button: 0, buttons: 0 });
      }
      expect(pointerFrames(sent).map(({ type }) => type)).toEqual(["down"]);

      fireEvent.pointerUp(overlay, {
        pointerId: 1,
        pointerType: "mouse",
        clientX: 400,
        clientY: 300,
        button: 0,
        buttons: 0,
      });
      if (pointerType === "pen") {
        fireEvent.pointerUp(overlay, { ...competing, button: 0, buttons: 0 });
      }
      expect(pointerFrames(sent)).toMatchObject([
        { type: "down", normalizedX: 0.25 },
        { type: "up", normalizedX: 0.5 },
      ]);
    },
  );

  it("restarts the queued click count after the mouse buffer expires", () => {
    vi.useFakeTimers();
    try {
      const { controller, overlay, sent } = mountController(undefined);
      controller.notePresentedFrame(presentedAt(7));

      clickUnarmed(overlay);
      tapUnarmed(overlay);
      tapUnarmed(overlay);
      vi.runOnlyPendingTimers();
      controller.noteArmed(1);

      expect(pointerFrames(sent).map(({ clickCount }) => clickCount)).toEqual([
        1, 1, 2, 2,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("replays the arming click against the viewport epoch in video mode", () => {
    const { controller, sent, overlay, setVideoPainting } =
      mountController(undefined);
    setVideoPainting(true);
    controller.setCaptureMode("video");
    controller.noteViewportEpoch(4);

    // A video tile paints no JPEG frame, so nothing ever latches a presented
    // sequence: the epoch is the only surface this click can name.
    clickUnarmed(overlay);
    expect(pointerFrames(sent)).toEqual([]);

    controller.noteArmed(1);

    expect(pointerFrames(sent).map((frame) => frame.type)).toEqual([
      "down",
      "up",
    ]);
    for (const frame of pointerFrames(sent)) {
      expect(frame.viewportEpoch).toBe(4);
      expect(frame.castSequence).toBeNull();
      expect(frame.normalizedX).toBeCloseTo(0.25);
      expect(frame.normalizedY).toBeCloseTo(0.5);
    }
  });

  it("normalizes against the video element while the video plane paints", () => {
    const { controller, sent, overlay, video, setVideoPainting } =
      mountController(undefined);
    setVideoPainting(true);
    // Deliberately a different box from the image, so a frame normalized
    // against the wrong surface is visible in the numbers.
    video.getBoundingClientRect = () =>
      new DOMRect(0, 0, FRAME_SIZE.width / 2, FRAME_SIZE.height / 2);
    controller.setCaptureMode("video");
    controller.noteViewportEpoch(4);
    // The video box is half the image's, so the same click lands at twice the
    // normalized offset - proof the video surface is the one measured.
    controller.setFrameSize({
      width: FRAME_SIZE.width / 2,
      height: FRAME_SIZE.height / 2,
    });

    clickUnarmed(overlay);
    controller.noteArmed(1);

    for (const frame of pointerFrames(sent)) {
      expect(frame.normalizedX).toBeCloseTo(0.5);
      expect(frame.normalizedY).toBeCloseTo(1);
    }
    expect(pointerFrames(sent)).toHaveLength(2);
  });

  it("sends nothing in video mode until the video plane paints", () => {
    // The host's switch to video comes before the first decoded frame, and
    // the viewer is still looking at the last JPEG then. The epoch names the
    // video the host now casts, not that picture, so a click there names
    // nothing the viewer saw.
    const { controller, sent, overlay } = mountController(undefined);
    controller.notePresentedFrame(presentedAt(7));
    controller.setCaptureMode("video");
    controller.noteViewportEpoch(4);

    clickUnarmed(overlay);
    controller.noteArmed(1);

    expect(pointerFrames(sent)).toEqual([]);
  });

  it("sends nothing while no epoch is confirmed in video mode", () => {
    const { controller, sent, overlay, setVideoPainting } =
      mountController(undefined);
    setVideoPainting(true);
    controller.setCaptureMode("video");

    clickUnarmed(overlay);
    controller.noteArmed(1);

    expect(pointerFrames(sent)).toEqual([]);
  });

  it("keeps the JPEG plane on its painted-frame correlation", () => {
    const { controller, sent, overlay } = mountController(undefined);
    // An epoch is announced on every plane; a JPEG tile must ignore it and
    // keep correlating against what it painted.
    controller.noteViewportEpoch(4);
    controller.notePresentedFrame(presentedAt(7));

    clickUnarmed(overlay);
    controller.noteArmed(1);

    expect(pointerFrames(sent).map((frame) => frame.type)).toEqual([
      "down",
      "up",
    ]);
    for (const frame of pointerFrames(sent)) {
      expect(frame.castSequence).toBe(7);
      expect(frame.viewportEpoch).toBeNull();
    }
  });

  it("keeps a buffered gesture when the mode frame repeats the current mode", () => {
    const { controller, sent, overlay } = mountController(undefined);
    controller.notePresentedFrame(presentedAt(7));

    clickUnarmed(overlay);
    controller.setCaptureMode("jpeg");
    controller.noteArmed(1);

    expect(pointerFrames(sent).map((frame) => frame.type)).toEqual([
      "down",
      "up",
    ]);
  });
});

/**
 * Every way the client's fence can trip between a press and the grant. The
 * press goes all the same, naming the surface it was aimed at - which the host
 * refuses, and which takes control there - and here it is a lost press.
 */
interface FenceTrip {
  readonly name: string;
  readonly onVideo: boolean;
  readonly trip: (mounted: MountedController) => void;
  readonly stamp: {
    readonly castSequence: number | null;
    readonly viewportEpoch: number | null;
  };
}

const ON_FRAME_7 = { castSequence: 7, viewportEpoch: null } as const;
const ON_EPOCH_7 = { castSequence: null, viewportEpoch: 7 } as const;

const FENCE_TRIPS: readonly FenceTrip[] = [
  {
    name: "a new viewport epoch on video",
    onVideo: true,
    trip: ({ controller }) => controller.noteViewportEpoch(8),
    stamp: ON_EPOCH_7,
  },
  {
    name: "the video no longer painting",
    onVideo: true,
    trip: ({ setVideoPainting }) => setVideoPainting(false),
    stamp: ON_EPOCH_7,
  },
  {
    name: "a JPEG frame of the page scrolled",
    onVideo: false,
    trip: ({ controller }) => {
      const run = controller.noteFrameArrived(8, {
        ...FRAME_METADATA,
        scrollOffsetY: 40,
      });
      controller.notePresentedFrame({ sequence: 8, run });
    },
    stamp: ON_FRAME_7,
  },
  {
    name: "a JPEG run restarted on an unchanged view (a reload at scroll 0)",
    onVideo: false,
    trip: ({ controller }) => {
      controller.retirePresentedFrame();
      const run = controller.noteFrameArrived(8, FRAME_METADATA);
      controller.notePresentedFrame({ sequence: 8, run });
    },
    stamp: ON_FRAME_7,
  },
  {
    name: "no JPEG frame painted since a reset",
    onVideo: false,
    trip: ({ controller }) => controller.retirePresentedFrame(),
    stamp: ON_FRAME_7,
  },
  {
    name: "the plane turning video, on an epoch equal to the press's frame",
    onVideo: false,
    trip: ({ controller, setVideoPainting }) => {
      setVideoPainting(true);
      controller.setCaptureMode("video");
      controller.noteViewportEpoch(7);
    },
    stamp: ON_FRAME_7,
  },
  {
    name: "the plane turning JPEG, on a frame equal to the press's epoch",
    onVideo: true,
    trip: ({ controller }) => {
      controller.setCaptureMode("jpeg");
      const run = controller.noteFrameArrived(7, FRAME_METADATA);
      controller.notePresentedFrame({ sequence: 7, run });
    },
    stamp: ON_EPOCH_7,
  },
];

/** The plane painting at the press, its surface named, and its stamp. */
function aimOn(mounted: MountedController, onVideo: boolean): void {
  if (onVideo) {
    mounted.setVideoPainting(true);
    mounted.controller.setCaptureMode("video");
    mounted.controller.noteViewportEpoch(7);
  } else {
    mounted.controller.notePresentedFrame(presentedAt(7));
  }
}

describe("a press its page moved under before the grant", () => {
  it.each(
    FENCE_TRIPS.flatMap((trip) =>
      (["click", "tap"] as const).map((press) => ({ ...trip, press })),
    ),
  )(
    "drops a $press after $name on a host older than @2.2, and the text after it",
    ({ onVideo, trip, press }) => {
      const mounted = mountController(undefined);
      mounted.setHostJudgesStalePress(false);
      aimOn(mounted, onVideo);

      (press === "tap" ? tapUnarmed : clickUnarmed)(mounted.overlay);
      trip(mounted);
      mounted.controller.noteArmed(1);
      fireInput(mounted.imeInput, "insertText", "typed after the lost press");

      expect(pointerFrames(mounted.sent)).toEqual([]);
      expect(
        mounted.sent.filter((frame) => frame.kind === "insertText"),
      ).toEqual([]);
    },
  );

  it("drops a finger held across a switch to video on a host older than @2.2", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, sent, setVideoPainting } = mounted;
    mounted.setHostJudgesStalePress(false);
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    const touch = { pointerId: 2, pointerType: "touch", ...CLICK_POINT };

    fireEvent.pointerDown(overlay, { ...touch, button: 0, buttons: 1 });
    setVideoPainting(true);
    controller.setCaptureMode("video");
    controller.noteViewportEpoch(7);
    fireEvent.pointerUp(overlay, { ...touch, button: 0, buttons: 0 });

    expect(pointerFrames(sent)).toEqual([]);
  });

  it("sends a finger held across a switch to video on the frame it landed on, raising no keyboard", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent, setVideoPainting } = mounted;
    armViaGesture(mounted, 1);
    controller.notePresentedFrame(presentedAt(7));
    const touch = { pointerId: 2, pointerType: "touch", ...CLICK_POINT };

    fireEvent.pointerDown(overlay, { ...touch, button: 0, buttons: 1 });
    setVideoPainting(true);
    controller.setCaptureMode("video");
    controller.noteViewportEpoch(7);
    fireEvent.pointerUp(overlay, { ...touch, button: 0, buttons: 0 });
    fireInput(imeInput, "insertText", "typed after the lost press");

    expect(pointerFrames(sent)).toEqual([
      expect.objectContaining({ type: "down", ...ON_FRAME_7 }),
      expect.objectContaining({ type: "up", ...ON_FRAME_7 }),
    ]);
    expect(document.activeElement).not.toBe(imeInput);
    expect(sent.filter((frame) => frame.kind === "insertText")).toEqual([]);
  });

  it.each([
    { plane: "JPEG", onVideo: false, stamp: ON_FRAME_7 },
    { plane: "video", onVideo: true, stamp: ON_EPOCH_7 },
  ])(
    "keeps the text after a press still aimed on $plane",
    ({ onVideo, stamp }) => {
      const mounted = mountController(undefined);
      aimOn(mounted, onVideo);

      tapUnarmed(mounted.overlay);
      mounted.controller.noteArmed(1);
      fireInput(mounted.imeInput, "insertText", "typed after the press");

      expect(pointerFrames(mounted.sent)).toEqual([
        expect.objectContaining({ type: "down", ...stamp }),
        expect.objectContaining({ type: "up", ...stamp }),
      ]);
      expect(
        mounted.sent.filter((frame) => frame.kind === "insertText"),
      ).toMatchObject([{ text: "typed after the press" }]);
    },
  );

  it.each(
    FENCE_TRIPS.flatMap((trip) =>
      (["click", "tap"] as const).map((press) => ({ ...trip, press })),
    ),
  )(
    "sends a $press on the surface it was aimed at after $name, and drops the text after it",
    ({ onVideo, trip, stamp, press }) => {
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      aimOn(mounted, onVideo);

      (press === "tap" ? tapUnarmed : clickUnarmed)(overlay);
      trip(mounted);
      controller.noteArmed(1);
      fireInput(imeInput, "insertText", "typed after the lost press");

      expect(pointerFrames(sent)).toEqual([
        expect.objectContaining({ type: "down", ...stamp }),
        expect.objectContaining({ type: "up", ...stamp }),
      ]);
      expect(sent.filter((frame) => frame.kind === "insertText")).toEqual([]);
    },
  );
});
