import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  browserScreencastClientFrameSchema,
  type BrowserScreencastClientFrame,
} from "@traycer/protocol/host/browser/contracts";
import {
  FRAME_METADATA,
  armRequests,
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

/** A phone: a finger's contact is native, and the tile holds no arm yet. */
function phone(native: boolean, channelTouch: boolean): MountedController {
  const mounted = mountController({
    readHostIsMac: () => null,
    readNativeTouch: () => native,
    readChannelTouch: () => channelTouch,
  });
  mounted.controller.setVisible(true);
  const run = mounted.controller.noteFrameArrived(7, FRAME_METADATA);
  mounted.controller.notePresentedFrame({ sequence: 7, run });
  return mounted;
}

function finger(
  overlay: HTMLElement,
  type: "pointerDown" | "pointerMove" | "pointerUp",
  clientY: number,
): void {
  fingerWithId(overlay, type, clientY, 9);
}

function fingerWithId(
  overlay: HTMLElement,
  type: "pointerDown" | "pointerMove" | "pointerUp",
  clientY: number,
  pointerId: number,
): void {
  fireEvent[type](overlay, {
    pointerId,
    pointerType: "touch",
    isPrimary: pointerId === 9,
    clientX: 200,
    clientY,
    button: 0,
    buttons: type === "pointerUp" ? 0 : 1,
  });
}

/** What reached the socket, in order: the request and the contact's frames. */
function wire(sent: readonly BrowserScreencastClientFrame[]): string[] {
  return sent.flatMap((frame) => {
    if (frame.kind === "arm" || frame.kind === "preArm") {
      return [`${frame.kind} ${frame.armEpoch}`];
    }
    if (frame.kind === "pointer") {
      return [`${frame.type} ${frame.armEpoch}/${frame.seq}`];
    }
    if (frame.kind === "insertText") return [`insertText ${frame.text}`];
    return [];
  });
}

describe("a native touch made before the arm is granted", () => {
  it("goes out behind its arm request at once, under the requested epoch", () => {
    const { overlay, sent } = phone(true, false);

    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerMove", 260);
    finger(overlay, "pointerUp", 260);

    expect(wire(sent)).toEqual([
      "arm 1",
      "touchStart 1/0",
      "touchMove 1/1",
      "touchEnd 1/2",
    ]);
  });

  it("is sent once, as seq 0, when the grant arrives", () => {
    const { controller, overlay, sent } = phone(true, false);

    finger(overlay, "pointerDown", 300);

    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0"]);

    controller.noteArmed(1);
    finger(overlay, "pointerUp", 300);

    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0", "touchEnd 1/1"]);
  });

  it.each([
    { travel: 0, end: "touchEnd" },
    { travel: 40, end: "touchCancel" },
  ])(
    "sends $end after a native finger moves $travel px out and back under navigation-only access",
    ({ travel, end }) => {
      const { controller, overlay, sent } = phone(true, false);
      finger(overlay, "pointerDown", 300);
      controller.noteArmed(1);
      controller.setInputAccess("navigation");
      finger(overlay, "pointerMove", 300 - travel);
      finger(overlay, "pointerMove", 300);
      controller.setInputAccess("all");
      finger(overlay, "pointerUp", 300);

      expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0", `${end} 1/1`]);
    },
  );

  it.each([
    { restoredMove: false, tail: ["touchCancel 1/2"] },
    { restoredMove: true, tail: ["touchMove 1/2", "touchEnd 1/3"] },
  ])(
    "judges withheld travel by the moves sent after access returns (restoredMove=$restoredMove)",
    ({ restoredMove, tail }) => {
      const { controller, overlay, sent } = phone(true, false);
      finger(overlay, "pointerDown", 300);
      controller.noteArmed(1);
      finger(overlay, "pointerMove", 299);
      controller.setInputAccess("navigation");
      finger(overlay, "pointerMove", 260);
      controller.setInputAccess("all");
      if (restoredMove) finger(overlay, "pointerMove", 260);
      finger(overlay, "pointerUp", 260);
      expect(wire(sent)).toEqual([
        "arm 1",
        "touchStart 1/0",
        "touchMove 1/1",
        ...tail,
      ]);
    },
  );

  it("keeps a sub-slop native movement as a tap", () => {
    const { controller, overlay, sent } = phone(true, false);

    finger(overlay, "pointerDown", 300);
    controller.noteArmed(1);
    finger(overlay, "pointerMove", 299);
    finger(overlay, "pointerUp", 299);

    expect(wire(sent)).toEqual([
      "arm 1",
      "touchStart 1/0",
      "touchMove 1/1",
      "touchEnd 1/2",
    ]);
  });

  it("sends a no-move flick's lift displacement before its end", () => {
    const { controller, overlay, sent } = phone(true, false);

    finger(overlay, "pointerDown", 300);
    controller.noteArmed(1);
    finger(overlay, "pointerUp", 260);

    expect(wire(sent)).toEqual([
      "arm 1",
      "touchStart 1/0",
      "touchMove 1/1",
      "touchEnd 1/2",
    ]);
  });

  it("waits for the grant when something made before it is held", () => {
    const { controller, overlay, imeInput, sent } = phone(true, false);

    typeText({ imeInput } as MountedController, "held");
    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 300);

    expect(wire(sent)).toEqual(["arm 1"]);

    controller.noteArmed(1);

    expect(wire(sent)).toEqual([
      "arm 1",
      "insertText held",
      "touchStart 1/1",
      "touchEnd 1/2",
    ]);
  });

  it.each([
    ["none", false, true, 260],
    ["navigation", false, true, 260],
    ["none", true, true, 260],
    ["navigation", true, false, 260],
    ["none", false, false, 260],
    ["navigation", false, false, 300],
  ] as const)(
    "releases queued input lifted under %s (prior move %s, withheld move %s, lift %i)",
    (access, prior, withheld, lift) => {
      const mounted = phone(true, false);
      const { controller, overlay, sent } = mounted;
      typeText(mounted, "held");
      finger(overlay, "pointerDown", 300);
      if (prior) finger(overlay, "pointerMove", 280);
      controller.setInputAccess(access);
      if (withheld) finger(overlay, "pointerMove", 260);
      finger(overlay, "pointerUp", lift);
      controller.setInputAccess("all");
      expect(wire(sent)).toEqual(["arm 1"]);
      controller.noteArmed(1);
      expect(wire(sent)).toEqual([
        "arm 1",
        "touchStart 1/0",
        ...(prior ? ["touchMove 1/1"] : []),
        lift === 300 ? "touchEnd 1/1" : `touchCancel 1/${prior ? 2 : 1}`,
      ]);
    },
  );

  it("replays a queued native flick's real movement and lift in order", () => {
    const mounted = phone(true, false);
    const { controller, overlay, sent } = mounted;
    typeText(mounted, "held");

    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 260);
    controller.noteArmed(1);

    expect(wire(sent)).toEqual([
      "arm 1",
      "insertText held",
      "touchStart 1/1",
      "touchMove 1/2",
      "touchEnd 1/3",
    ]);
  });

  it("releases each finger independently when access narrows during a pinch", () => {
    const { controller, overlay, sent } = phone(true, false);
    finger(overlay, "pointerDown", 300);
    controller.noteArmed(1);
    fingerWithId(overlay, "pointerDown", 280, 10);
    controller.setInputAccess("navigation");
    finger(overlay, "pointerMove", 340);
    finger(overlay, "pointerUp", 340);
    fingerWithId(overlay, "pointerUp", 280, 10);
    expect(wire(sent)).toEqual([
      "arm 1",
      "touchStart 1/0",
      "touchStart 1/1",
      "touchEnd 1/2",
      "touchEnd 1/3",
    ]);
  });

  it("keeps queued two-finger lifts independent", () => {
    const mounted = phone(true, false);
    const { controller, overlay, sent } = mounted;
    typeText(mounted, "held");

    fingerWithId(overlay, "pointerDown", 300, 9);
    fingerWithId(overlay, "pointerDown", 280, 10);
    fingerWithId(overlay, "pointerUp", 300, 9);
    fingerWithId(overlay, "pointerUp", 280, 10);
    controller.noteArmed(1);

    expect(wire(sent)).toEqual([
      "arm 1",
      "insertText held",
      "touchStart 1/1",
      "touchStart 1/2",
      "touchEnd 1/3",
      "touchEnd 1/4",
    ]);
  });

  it("waits for the grant when it is translated rather than native", () => {
    const { controller, overlay, sent } = phone(false, false);

    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 300);

    expect(wire(sent)).toEqual(["arm 1"]);

    controller.noteArmed(1);

    expect(wire(sent)).toEqual(["arm 1", "down 1/0", "up 1/1"]);
  });

  it("sends a fresh native start before its grant after a refused pre-readiness tap lifts", () => {
    const { controller, overlay, sent } = phone(true, false);
    controller.setInputAccess("navigation");
    finger(overlay, "pointerDown", 300);
    controller.setInputAccess("all");
    finger(overlay, "pointerUp", 300);
    expect(wire(sent)).toEqual([]);

    finger(overlay, "pointerDown", 300);
    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0"]);

    finger(overlay, "pointerUp", 300);
    controller.noteArmed(1);
    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0", "touchEnd 1/1"]);
  });

  it("waits for the grant when the stream is not open yet", () => {
    const { controller, overlay, sent } = phone(true, false);
    controller.noteStreamLost(false);

    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 300);

    expect(pointerFrames(sent)).toEqual([]);

    controller.noteStreamOpened(false);
    const epoch = controller.desiredArmEpoch();
    expect(epoch).toEqual(expect.any(Number));
    if (epoch !== null) controller.noteArmed(epoch);

    expect(pointerFrames(sent).map((frame) => frame.type)).toEqual([
      "touchStart",
      "touchEnd",
    ]);
  });

  describe("when the arm is not granted", () => {
    function pressThenLose(lose: (mounted: MountedController) => void) {
      const mounted = phone(true, false);
      finger(mounted.overlay, "pointerDown", 300);
      lose(mounted);
      finger(mounted.overlay, "pointerMove", 240);
      finger(mounted.overlay, "pointerUp", 240);
      return mounted;
    }

    it.each([
      [
        "refused (revoked)",
        (m: MountedController) => m.controller.noteArmDisplaced(),
      ],
      ["cleared", (m: MountedController) => m.controller.clearLocalArm(false)],
      [
        "lost with its stream",
        (m: MountedController) => m.controller.noteStreamLost(false),
      ],
    ] as const)(
      "sends nothing more of that finger once it is %s",
      (_name, lose) => {
        const { sent } = pressThenLose(lose);

        expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0"]);
      },
    );

    it("treats the press as lost, so text typed after it is dropped", () => {
      const mounted = pressThenLose((m) => m.controller.noteArmDisplaced());

      expect(wire(mounted.sent)).toEqual(["arm 1", "touchStart 1/0"]);
      typeText(mounted, "typed after the lost press");
      mounted.controller.noteArmed(2);

      expect(
        mounted.sent.filter((frame) => frame.kind === "insertText"),
      ).toEqual([]);
    });

    it("sends the next press under a new epoch, from seq 0", () => {
      const mounted = pressThenLose((m) => m.controller.noteArmDisplaced());
      const before = mounted.sent.length;

      finger(mounted.overlay, "pointerDown", 300);
      finger(mounted.overlay, "pointerUp", 300);

      expect(wire(mounted.sent.slice(before))).toEqual([
        "arm 2",
        "touchStart 2/0",
        "touchEnd 2/1",
      ]);
    });

    it("sends nothing under the next grant from the finger that lost its arm", () => {
      const mounted = pressThenLose((m) => m.controller.noteArmDisplaced());
      mounted.controller.noteArmed(2);

      expect(wire(mounted.sent)).toEqual(["arm 1", "touchStart 1/0"]);
    });
  });
});

describe("a tap's claim", () => {
  it.each(["mouse", "pen"] as const)(
    "is pre-armed once on a %s entering",
    (pointerType) => {
      const { overlay, sent } = phone(true, false);

      fireEvent.pointerEnter(overlay, { pointerType });
      fireEvent.pointerEnter(overlay, { pointerType });

      expect(armRequests(sent)).toEqual([{ kind: "preArm", armEpoch: 1 }]);
    },
  );

  it("is its arm alone when a finger enters and presses", () => {
    const { overlay, sent } = phone(true, false);

    fireEvent.pointerEnter(overlay, { pointerType: "touch" });
    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 300);

    expect(armRequests(sent)).toEqual([{ kind: "arm", armEpoch: 1 }]);
  });
});

describe("the input channel after an early press", () => {
  function onChannels(
    channelTouch: boolean,
    mode: "video" | "jpeg",
  ): MountedController & {
    readonly sends: {
      readonly label: BrowserInputChannelLabel;
      readonly frame: BrowserScreencastClientFrame;
    }[];
  } {
    const mounted = phone(true, channelTouch);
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
    if (mode === "video") {
      mounted.setVideoPainting(true);
      mounted.controller.setCaptureMode("video");
      mounted.controller.noteViewportEpoch(4);
    }
    mounted.controller.setInputTransport(transport);
    return { ...mounted, sends };
  }

  function staleOverlay({
    overlay,
    video,
    controller,
  }: MountedController): void {
    // The overlay is still portrait while the page paints in landscape.
    overlay.getBoundingClientRect = () => new DOMRect(0, 0, 400, 640);
    video.getBoundingClientRect = () => new DOMRect(0, 207.5, 400, 225);
    controller.setFrameSize({ width: 640, height: 360 });
  }

  it.each([
    ["already armed", true],
    ["arm pending", false],
  ] as const)(
    "refuses native starts in a stale overlay's blank band (%s)",
    (_state, armed) => {
      const mounted = onChannels(true, "video");
      const { controller, overlay, sent, sends } = mounted;
      staleOverlay(mounted);
      fireEvent.focus(mounted.imeInput);
      if (armed) controller.noteArmed(1);

      finger(overlay, "pointerDown", 60);
      finger(overlay, "pointerUp", 60);
      finger(overlay, "pointerDown", 60);
      finger(overlay, "pointerMove", 320);
      finger(overlay, "pointerUp", 320);
      if (!armed) controller.noteArmed(1);
      expect(wire(sent)).toEqual(["arm 1"]);
      expect(sends).toEqual([]);

      finger(overlay, "pointerDown", 320);
      finger(overlay, "pointerUp", 320);
      expect(pointerFrames(sent)).toMatchObject([
        { type: "touchStart", normalizedX: 0.5, normalizedY: 0.5 },
        { type: "touchEnd", normalizedX: 0.5, normalizedY: 0.5 },
      ]);
      expect(sends.map(({ frame }) => frame)).toEqual(pointerFrames(sent));
    },
  );

  it("keeps a pinch when the second finger starts in the blank band", () => {
    const mounted = onChannels(true, "video");
    const { controller, overlay, sent, sends } = mounted;
    staleOverlay(mounted);
    fireEvent.focus(mounted.imeInput);
    controller.noteArmed(1);

    finger(overlay, "pointerDown", 320);
    fingerWithId(overlay, "pointerDown", 60, 10);
    fingerWithId(overlay, "pointerMove", 250, 10);
    fingerWithId(overlay, "pointerUp", 250, 10);
    finger(overlay, "pointerUp", 320);

    const frames = pointerFrames(sent);
    expect(frames).toMatchObject([
      { type: "touchStart", normalizedY: 0.5 },
      { type: "touchStart", normalizedY: 0 },
      { type: "touchMove", touchId: frames[1].touchId },
      { type: "touchEnd", touchId: frames[1].touchId },
      { type: "touchEnd", touchId: frames[0].touchId },
    ]);
    expect(frames[0].touchId).not.toBe(frames[1].touchId);
    expect(sends.map(({ frame }) => frame)).toEqual(frames);
  });

  it("is not used for the press, and is taken up only once the host acknowledges it", () => {
    const { controller, overlay, imeInput, sent, sends } = onChannels(
      false,
      "video",
    );

    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 300);

    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0", "touchEnd 1/1"]);
    expect(sends).toEqual([]);

    controller.noteArmed(1);
    fireEvent.keyDown(imeInput, { key: "Backspace", code: "Backspace" });
    fireEvent.keyUp(imeInput, { key: "Backspace", code: "Backspace" });

    expect(sends).toEqual([]);
    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0", "touchEnd 1/1"]);
    expect(sent.map((frame) => frame.kind)).toContain("keyboard");

    controller.noteInputAck(1, 3);
    fireEvent.keyDown(imeInput, { key: "Backspace", code: "Backspace" });
    fireEvent.keyUp(imeInput, { key: "Backspace", code: "Backspace" });

    expect(sends.map(({ frame }) => frame.kind)).toContain("keyboard");
  });

  it.each(["video", "jpeg"] as const)(
    "keeps 2.9 channelTouch frames mux-only behind the arm on %s, then dual-sends touches on input-reliable + mux once armed and acked",
    (mode) => {
      const { controller, overlay, sent, sends } = onChannels(true, mode);

      finger(overlay, "pointerDown", 300);
      finger(overlay, "pointerUp", 300);

      expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0", "touchEnd 1/1"]);
      expect(sends).toEqual([]);

      // Grant arrives, but seq 1 on the mux has not been acknowledged yet.
      controller.noteArmed(1);
      finger(overlay, "pointerDown", 280);
      finger(overlay, "pointerUp", 280);

      expect(sends).toEqual([]);
      expect(wire(sent)).toEqual([
        "arm 1",
        "touchStart 1/0",
        "touchEnd 1/1",
        "touchStart 1/2",
        "touchEnd 1/3",
      ]);

      // Once the host acks the mux watermark, 2.9 touches take input-reliable + mux.
      controller.noteInputAck(1, 3);
      finger(overlay, "pointerDown", 260);
      finger(overlay, "pointerUp", 260);

      expect(
        sends.map(({ label, frame }) =>
          frame.kind === "pointer"
            ? `${label}:${frame.type} ${frame.armEpoch}/${frame.seq}`
            : label,
        ),
      ).toEqual([
        "input-reliable:touchStart 1/4",
        "input-reliable:touchEnd 1/5",
      ]);
      expect(wire(sent)).toEqual([
        "arm 1",
        "touchStart 1/0",
        "touchEnd 1/1",
        "touchStart 1/2",
        "touchEnd 1/3",
        "touchStart 1/4",
        "touchEnd 1/5",
      ]);
    },
  );
});
