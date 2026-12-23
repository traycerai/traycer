import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserScreencastClientFrameSchema,
  type BrowserScreencastClientFrame,
} from "@traycer/protocol/host/browser/contracts";
import {
  FRAME_METADATA,
  mountController,
  pointerFrames,
  typeText,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import type { ScreencastInputTransport } from "@/lib/browser-view/sessions/screencast-controller";
import type { BrowserInputChannelLabel } from "@/lib/browser-view/tiles/webrtc-media-registry";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const FIRST = 9;
const SECOND = 10;

/** A phone whose overlay has the `touchmove` listener the session hook binds. */
function phone(grouped: boolean): MountedController {
  const mounted = mountController({
    readHostIsMac: () => null,
    readNativeTouch: () => true,
    // Carries nothing until a case attaches an input transport.
    readChannelTouch: () => true,
    readGroupedTouch: () => grouped,
  });
  mounted.controller.setVisible(true);
  const run = mounted.controller.noteFrameArrived(7, FRAME_METADATA);
  mounted.controller.notePresentedFrame({ sequence: 7, run });
  mounted.overlay.addEventListener(
    "touchmove",
    mounted.controller.handleTouchMove,
  );
  return mounted;
}

function pointer(
  overlay: HTMLElement,
  type:
    | "pointerdown"
    | "pointermove"
    | "pointerup"
    | "pointercancel"
    | "lostpointercapture",
  sample: {
    readonly pointerId: number;
    readonly at: number;
    readonly clientY: number;
  },
): void {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: sample.pointerId,
    pointerType: "touch",
    isPrimary: sample.pointerId === FIRST,
    clientX: 200,
    clientY: sample.clientY,
    buttons: type === "pointerdown" || type === "pointermove" ? 1 : 0,
  });
  Object.defineProperty(event, "timeStamp", { value: sample.at });
  fireEvent(overlay, event);
}

/** The `touchmove` that closes a browser event's `pointermove`s. */
function touchMove(overlay: HTMLElement, at: number): void {
  const event = new TouchEvent("touchmove", {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "timeStamp", { value: at });
  fireEvent(overlay, event);
}

/** Both fingers down and granted; `sent` then holds only what follows. */
function twoFingersDown(grouped: boolean): MountedController {
  const mounted = phone(grouped);
  pointer(mounted.overlay, "pointerdown", {
    pointerId: FIRST,
    at: 100,
    clientY: 300,
  });
  mounted.controller.noteArmed(1);
  pointer(mounted.overlay, "pointerdown", {
    pointerId: SECOND,
    at: 110,
    clientY: 360,
  });
  mounted.sent.splice(0);
  return mounted;
}

/** Each pointer frame as its type, height and what it says of a partner. */
function summary(
  mounted: MountedController,
): Array<readonly [string, number, boolean | undefined | "no key"]> {
  return pointerFrames(mounted.sent).map((frame) => [
    frame.type,
    frame.normalizedY,
    "moreTouches" in frame ? frame.moreTouches : "no key",
  ]);
}

/** Moves both fingers in one browser event whose `touchmove` never comes. */
function moveBothUnclosed(overlay: HTMLElement): void {
  pointer(overlay, "pointermove", { pointerId: FIRST, at: 200, clientY: 240 });
  pointer(overlay, "pointermove", { pointerId: SECOND, at: 200, clientY: 420 });
}

const BOTH_MOVES = [
  ["touchMove", 0.4, true],
  ["touchMove", 0.7, "no key"],
] as const;

describe("two native fingers moving in one browser event", () => {
  it.each([
    { order: "first then second", ids: [FIRST, SECOND], heights: [0.4, 0.7] },
    { order: "second then first", ids: [SECOND, FIRST], heights: [0.7, 0.4] },
  ])(
    "leave together at the touchmove, $order, the first marked",
    ({ ids, heights }) => {
      const mounted = twoFingersDown(true);
      const { overlay, sent } = mounted;
      const moveTo = (id: number): void =>
        pointer(overlay, "pointermove", {
          pointerId: id,
          at: 200,
          clientY: id === FIRST ? 240 : 420,
        });

      moveTo(ids[0]);
      expect(sent).toEqual([]);
      moveTo(ids[1]);
      expect(sent).toEqual([]);
      touchMove(overlay, 200);

      expect(summary(mounted)).toEqual([
        ["touchMove", heights[0], true],
        ["touchMove", heights[1], "no key"],
      ]);
      const [first, second] = pointerFrames(sent);
      expect(first.clientTimeMs).toBe(200);
      expect(second.clientTimeMs).toBe(200);
      expect(second.seq).toBe(first.seq + 1);
      expect(second.touchId).not.toBe(first.touchId);
    },
  );

  it("sends one unmarked move when only one finger of the two moved", () => {
    const mounted = twoFingersDown(true);

    pointer(mounted.overlay, "pointermove", {
      pointerId: FIRST,
      at: 200,
      clientY: 240,
    });
    expect(mounted.sent).toEqual([]);
    touchMove(mounted.overlay, 200);

    expect(summary(mounted)).toEqual([["touchMove", 0.4, "no key"]]);
  });

  it("leaves a single finger's move to its pointermove", () => {
    const mounted = phone(true);
    pointer(mounted.overlay, "pointerdown", {
      pointerId: FIRST,
      at: 100,
      clientY: 300,
    });
    mounted.controller.noteArmed(1);
    mounted.sent.splice(0);

    pointer(mounted.overlay, "pointermove", {
      pointerId: FIRST,
      at: 200,
      clientY: 240,
    });
    const atPointerMove = summary(mounted);
    touchMove(mounted.overlay, 200);

    expect(atPointerMove).toEqual([["touchMove", 0.4, "no key"]]);
    expect(summary(mounted)).toEqual(atPointerMove);
  });

  it("sends a browser event's moves before keeping the next one's, when no touchmove closed it", () => {
    const mounted = twoFingersDown(true);
    moveBothUnclosed(mounted.overlay);

    pointer(mounted.overlay, "pointermove", {
      pointerId: FIRST,
      at: 210,
      clientY: 180,
    });
    expect(summary(mounted)).toEqual(BOTH_MOVES);
    touchMove(mounted.overlay, 210);

    expect(summary(mounted)).toEqual([
      ...BOTH_MOVES,
      ["touchMove", 0.3, "no key"],
    ]);
  });

  it.each([
    {
      next: "a lift",
      fire: (overlay: HTMLElement) =>
        pointer(overlay, "pointerup", {
          pointerId: FIRST,
          at: 210,
          clientY: 240,
        }),
      after: [["touchEnd", 0.4, "no key"]],
    },
    {
      next: "a cancel",
      fire: (overlay: HTMLElement) =>
        pointer(overlay, "pointercancel", {
          pointerId: FIRST,
          at: 210,
          clientY: 240,
        }),
      after: [["touchCancel", 0.4, "no key"]],
    },
    {
      next: "a lost capture",
      fire: (overlay: HTMLElement) =>
        pointer(overlay, "lostpointercapture", {
          pointerId: FIRST,
          at: 210,
          clientY: 240,
        }),
      after: [["touchCancel", 0.4, "no key"]],
    },
    {
      next: "a third finger",
      fire: (overlay: HTMLElement) =>
        pointer(overlay, "pointerdown", {
          pointerId: 11,
          at: 210,
          clientY: 480,
        }),
      after: [],
    },
  ])("sends unclosed moves, in order, ahead of $next", ({ fire, after }) => {
    const mounted = twoFingersDown(true);
    moveBothUnclosed(mounted.overlay);
    expect(mounted.sent).toEqual([]);

    fire(mounted.overlay);

    expect(summary(mounted)).toEqual([...BOTH_MOVES, ...after]);
  });

  it("sends a kept move unmarked when its partner leaves the painted frame", () => {
    const mounted = twoFingersDown(true);
    pointer(mounted.overlay, "pointermove", {
      pointerId: FIRST,
      at: 200,
      clientY: 240,
    });
    mounted.image.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);

    pointer(mounted.overlay, "pointermove", {
      pointerId: SECOND,
      at: 200,
      clientY: 420,
    });

    expect(summary(mounted)).toEqual([
      ["touchMove", 0.4, "no key"],
      ["touchCancel", 0.4, "no key"],
    ]);
  });

  it("still sends both at the touchmove, unmarked, to a host that reads no mark", () => {
    const mounted = twoFingersDown(false);

    moveBothUnclosed(mounted.overlay);
    expect(mounted.sent).toEqual([]);
    touchMove(mounted.overlay, 200);

    expect(summary(mounted)).toEqual([
      ["touchMove", 0.4, "no key"],
      ["touchMove", 0.7, "no key"],
    ]);
  });

  it("sends the input channel and the mux the same copy of each, the first marked", () => {
    const mounted = phone(true);
    const { overlay, sent, controller, imeInput } = mounted;
    const sends: {
      readonly label: BrowserInputChannelLabel;
      readonly frame: BrowserScreencastClientFrame;
    }[] = [];
    const transport: ScreencastInputTransport = (label, payload) => {
      sends.push({
        label,
        frame: browserScreencastClientFrameSchema.parse(JSON.parse(payload)),
      });
      return true;
    };
    mounted.setVideoPainting(true);
    controller.setCaptureMode("video");
    controller.noteViewportEpoch(4);
    controller.setInputTransport(transport);
    fireEvent.focus(imeInput);
    controller.noteArmed(1);
    pointer(overlay, "pointerdown", {
      pointerId: FIRST,
      at: 100,
      clientY: 300,
    });
    pointer(overlay, "pointerdown", {
      pointerId: SECOND,
      at: 110,
      clientY: 360,
    });
    sent.splice(0);
    sends.splice(0);

    moveBothUnclosed(overlay);
    touchMove(overlay, 200);

    const mux = pointerFrames(sent);
    expect(summary(mounted)).toEqual(BOTH_MOVES);
    expect(mux[1].seq).toBe(mux[0].seq + 1);
    expect(sends.map(({ label }) => label)).toEqual([
      "input-reliable",
      "input-reliable",
    ]);
    expect(sends.map(({ frame }) => frame)).toEqual(mux);
  });

  it("keeps the pair marked through the wait for the grant", () => {
    const mounted = phone(true);
    const { overlay, sent, controller } = mounted;
    typeText(mounted, "held");
    pointer(overlay, "pointerdown", {
      pointerId: FIRST,
      at: 100,
      clientY: 300,
    });
    pointer(overlay, "pointerdown", {
      pointerId: SECOND,
      at: 110,
      clientY: 360,
    });
    moveBothUnclosed(overlay);
    touchMove(overlay, 200);
    expect(pointerFrames(sent)).toEqual([]);

    controller.noteArmed(1);

    expect(summary(mounted)).toEqual([
      ["touchStart", 0.5, "no key"],
      ["touchStart", 0.6, "no key"],
      ...BOTH_MOVES,
    ]);
  });
});
