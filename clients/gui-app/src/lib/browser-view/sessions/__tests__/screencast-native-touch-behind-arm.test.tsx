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
  textFocusFrame,
  typeText,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import type { ScreencastInputTransport } from "@/lib/browser-view/sessions/screencast-controller";
import type { BrowserInputChannelLabel } from "@/lib/browser-view/tiles/webrtc-media-registry";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

function sample(
  type: "pointerdown" | "pointermove" | "pointerup",
  at: number,
  clientY: number,
  history: PointerEvent[] | undefined,
): PointerEvent {
  const event = new PointerEvent(type, {
    bubbles: true,
    pointerId: 9,
    pointerType: "touch",
    isPrimary: true,
    clientX: 200,
    clientY,
    buttons: type === "pointerup" ? 0 : 1,
  });
  Object.defineProperties(event, {
    timeStamp: { value: at },
    getCoalescedEvents: { value: history && (() => history) },
  });
  return event;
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

describe("single-finger native move history", () => {
  it("queues the real intermediate positions and their clocks once behind a held press", () => {
    const mounted = phone(true, false);
    const { overlay, sent, controller } = mounted;
    typeText(mounted, "held");
    const other = sample("pointermove", 155, 390, []);
    Object.defineProperty(other, "pointerId", { value: 10 });
    fireEvent(overlay, sample("pointerdown", 100, 540, []));
    fireEvent(
      overlay,
      sample("pointermove", 131, 480, [
        sample("pointermove", 114, 510, []),
        sample("pointermove", 131, 480, []),
      ]),
    );
    fireEvent(
      overlay,
      sample("pointermove", 194, 300, [
        sample("pointermove", 131, 480, []),
        sample("pointermove", 144, 420, []),
        sample("pointermove", 140, 450, []),
        other,
        sample("pointermove", 166.5, 360, []),
        sample("pointermove", 202, 250, []),
      ]),
    );
    fireEvent(overlay, sample("pointerup", 212, 305, []));
    expect(wire(sent)).toEqual(["arm 1"]);
    controller.noteArmed(1);
    expect(
      pointerFrames(sent).map((f) => [
        f.type,
        f.seq,
        f.touchId,
        f.clientTimeMs,
        f.normalizedY,
        f.castSequence,
      ]),
    ).toEqual([
      ["touchStart", 1, 0, 100, 0.9, 7],
      ["touchMove", 2, 0, 114, 0.85, 7],
      ["touchMove", 3, 0, 131, 0.8, 7],
      ["touchMove", 4, 0, 144, 0.7, 7],
      ["touchMove", 5, 0, 166.5, 0.6, 7],
      ["touchMove", 6, 0, 194, 0.5, 7],
      ["touchEnd", 7, 0, 212, 305 / 600, 7],
    ]);
  });

  it("keeps only outer motion when keyboard panning scrolls the image", () => {
    const { overlay, sent, keyboardPanRef, image } = phone(true, false);
    let room = 40;
    image.getBoundingClientRect = () => new DOMRect(0, room - 40, 800, 600);
    keyboardPanRef.current = (delta) => {
      const taken = Math.min(room, delta);
      room -= taken;
      return delta - taken;
    };
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    fireEvent(
      overlay,
      sample("pointermove", 180, 220, [
        sample("pointermove", 120, 280, []),
        sample("pointermove", 140, 260, []),
        sample("pointermove", 160, 240, []),
      ]),
    );
    fireEvent(overlay, sample("pointerup", 190, 220, []));
    expect(pointerFrames(sent).map((f) => [f.type, f.normalizedY])).toEqual([
      ["touchStart", 0.5],
      ["touchMove", 260 / 600],
      ["touchEnd", 260 / 600],
    ]);
  });

  it("disables history when a keyboard band absorbs a move and then disappears", () => {
    const { overlay, sent, keyboardPanRef } = phone(true, false);
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    keyboardPanRef.current = () => 0;
    fireEvent(overlay, sample("pointermove", 130, 280, []));
    keyboardPanRef.current = null;
    fireEvent(
      overlay,
      sample("pointermove", 180, 220, [sample("pointermove", 150, 260, [])]),
    );
    fireEvent(overlay, sample("pointerup", 190, 220, []));
    expect(pointerFrames(sent).map((f) => [f.type, f.clientTimeMs])).toEqual([
      ["touchStart", 100],
      ["touchMove", 180],
      ["touchEnd", 190],
    ]);
  });

  it("cancels an unmappable outer move without replaying any history", () => {
    const { overlay, sent, image } = phone(true, false);
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    image.getBoundingClientRect = () => new DOMRect();
    fireEvent(
      overlay,
      sample("pointermove", 160, 220, [
        sample("pointermove", 120, 270, []),
        sample("pointermove", 140, 240, []),
      ]),
    );
    fireEvent(overlay, sample("pointerup", 170, 220, []));
    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0", "touchCancel 1/1"]);
    expect(pointerFrames(sent).at(-1)?.clientTimeMs).toBe(160);
  });

  it("keeps just the delivered positions without a history API", () => {
    const { overlay, sent } = phone(true, false);
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    fireEvent(overlay, sample("pointermove", 194, 210, undefined));
    fireEvent(overlay, sample("pointerup", 212, 215, []));
    expect(pointerFrames(sent).map((f) => [f.type, f.clientTimeMs])).toEqual([
      ["touchStart", 100],
      ["touchMove", 194],
      ["touchEnd", 212],
    ]);
  });

  it("judges motion delivered while gated without forwarding it", () => {
    const { controller, overlay, sent } = phone(true, false);
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    controller.noteArmed(1);
    const clock = vi.spyOn(performance, "now").mockReturnValue(105);
    controller.setInputAccess("navigation");
    clock.mockReturnValue(130);
    fireEvent(
      overlay,
      sample("pointermove", 130, 300, [sample("pointermove", 120, 250, [])]),
    );
    controller.setInputAccess("all");
    fireEvent(overlay, sample("pointerup", 150, 300, []));
    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0", "touchCancel 1/1"]);
  });

  it.each([
    { start: 105, historyY: 250, outerY: 300, terminal: "touchCancel" },
    { start: 105, historyY: 300, outerY: 300, terminal: "touchEnd" },
    { start: 105, historyY: 250, outerY: 220, terminal: "touchEnd" },
    { start: 1, historyY: 250, outerY: 300, terminal: "touchCancel" },
  ])(
    "judges history at $historyY on resume at $outerY (hold clock $start)",
    ({ start, historyY, outerY, terminal }) => {
      const { controller, overlay, sent } = phone(true, false);
      fireEvent(overlay, sample("pointerdown", 100, 300, []));
      controller.noteArmed(1);
      const clock = vi.spyOn(performance, "now").mockReturnValue(start);
      controller.setInputAccess("navigation");
      const held = sample("pointermove", 120, historyY, []);
      clock.mockReturnValue(start + 25);
      controller.setInputAccess("all");
      fireEvent(overlay, sample("pointermove", 140, outerY, [held]));
      fireEvent(overlay, sample("pointerup", 150, outerY, []));
      expect(
        pointerFrames(sent).map((f) => [f.type, f.clientTimeMs, f.normalizedY]),
      ).toEqual([
        ["touchStart", 100, 0.5],
        ["touchMove", 140, outerY / 600],
        [terminal, 150, outerY / 600],
      ]);
    },
  );

  it.each([
    { historyAt: 125, terminal: "touchCancel" },
    { historyAt: 135, terminal: "touchCancel" },
    { historyAt: 137, terminal: "touchEnd" },
  ])(
    "checks sample $historyAt after a delayed move covering only part of a hold",
    ({ historyAt, terminal }) => {
      const { controller, overlay, sent } = phone(true, false);
      fireEvent(overlay, sample("pointerdown", 100, 300, []));
      controller.noteArmed(1);
      const clock = vi.spyOn(performance, "now").mockReturnValue(105);
      controller.setInputAccess("navigation");
      clock.mockReturnValue(135);
      controller.setInputAccess("all");
      clock.mockReturnValue(136);
      fireEvent(overlay, sample("pointermove", 110, 300, []));
      clock.mockReturnValue(142);
      fireEvent(
        overlay,
        sample("pointermove", 140, 300, [
          sample("pointermove", historyAt, 250, []),
        ]),
      );
      clock.mockReturnValue(150);
      fireEvent(overlay, sample("pointerup", 150, 300, []));
      expect(
        pointerFrames(sent).map((f) => [f.type, f.clientTimeMs, f.normalizedY]),
      ).toEqual([
        ["touchStart", 100, 0.5],
        ["touchMove", 110, 0.5],
        ["touchMove", 140, 0.5],
        [terminal, 150, 0.5],
      ]);
    },
  );

  it.each([
    { historyAt: 107, terminal: "touchCancel" },
    { historyAt: 183, terminal: "touchCancel" },
    { historyAt: 197, terminal: "touchCancel" },
    { historyAt: 201, terminal: "touchEnd" },
  ])(
    "preserves coverage at $historyAt when excess holds merge into the last slot",
    ({ historyAt, terminal }) => {
      const { controller, overlay, sent } = phone(true, false);
      fireEvent(overlay, sample("pointerdown", 100, 300, []));
      controller.noteArmed(1);
      const clock = vi.spyOn(performance, "now");
      // The eighth hold starts at 175. Further holds cover the gap at 183
      // conservatively, but the final reopen at 199 still ends the hold.
      for (let at = 105; at <= 195; at += 10) {
        clock.mockReturnValue(at);
        controller.setInputAccess("navigation");
        clock.mockReturnValue(at + 4);
        controller.setInputAccess("all");
      }
      clock.mockReturnValue(210);
      fireEvent(
        overlay,
        sample("pointermove", 210, 300, [
          sample("pointermove", historyAt, 250, []),
        ]),
      );
      clock.mockReturnValue(220);
      fireEvent(overlay, sample("pointerup", 220, 300, []));
      expect(wire(sent)).toEqual([
        "arm 1",
        "touchStart 1/0",
        "touchMove 1/1",
        `${terminal} 1/2`,
      ]);
    },
  );

  it("expires a hold after the delivered samples cover its end", () => {
    const { controller, overlay, sent } = phone(true, false);
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    controller.noteArmed(1);
    const clock = vi.spyOn(performance, "now").mockReturnValue(105);
    controller.setInputAccess("navigation");
    clock.mockReturnValue(135);
    controller.setInputAccess("all");
    clock.mockReturnValue(140);
    fireEvent(overlay, sample("pointermove", 140, 300, []));
    clock.mockReturnValue(170);
    fireEvent(
      overlay,
      sample("pointermove", 170, 300, [sample("pointermove", 155, 290, [])]),
    );
    fireEvent(overlay, sample("pointerup", 180, 300, []));
    expect(wire(sent)).toEqual([
      "arm 1",
      "touchStart 1/0",
      "touchMove 1/1",
      "touchMove 1/2",
      "touchEnd 1/3",
    ]);
  });

  it.each([
    { phase: "without a hold", holds: [] },
    { phase: "after reopening", holds: [[105, 110]] },
    { phase: "before a hold", holds: [[134, 137]] },
    {
      phase: "between holds",
      holds: [
        [105, 110],
        [134, 137],
      ],
    },
  ] as const)(
    "keeps tap focus and typing for jitter sampled $phase",
    ({ holds }) => {
      const media = window.matchMedia.bind(window);
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        ...media(query),
        matches: query === "(pointer: coarse)",
      }));
      const mounted = phone(true, false);
      const { controller, overlay, imeInput, sent } = mounted;
      fireEvent.focus(imeInput);
      controller.noteArmed(1);
      controller.noteTextFocusReady(true);
      const field = { armEpoch: 1, documentRevision: 1, editable: true };
      controller.noteTextFocus(
        textFocusFrame({ ...field, settledTapId: null }),
      );
      fireEvent(overlay, sample("pointerdown", 100, 300, []));
      const clock = vi.spyOn(performance, "now");
      for (const [from, until] of holds) {
        clock.mockReturnValue(from);
        controller.setInputAccess("navigation");
        clock.mockReturnValue(until);
        controller.setInputAccess("all");
      }
      clock.mockReturnValue(140);
      fireEvent(
        overlay,
        sample("pointermove", 140, 300, [sample("pointermove", 130, 290, [])]),
      );
      clock.mockReturnValue(150);
      fireEvent(overlay, sample("pointerup", 150, 300, []));
      const frames = pointerFrames(sent);
      expect(frames).toMatchObject([
        { type: "touchStart" },
        { type: "touchMove", normalizedY: 0.5 },
        { type: "touchEnd" },
      ]);
      const settledTapId = frames.at(-1)?.focusTapId;
      if (typeof settledTapId !== "number") throw new Error("missing tap id");
      controller.noteTextFocus(textFocusFrame({ ...field, settledTapId }));
      expect(document.activeElement).toBe(imeInput);
      typeText(mounted, "bay");
      expect(wire(sent).at(-1)).toBe("insertText bay");
    },
  );

  it("keeps the crossing and ordinary lift ahead of queued typing after a return drag", () => {
    const mounted = phone(true, false);
    const { overlay, sent, controller } = mounted;
    typeText(mounted, "before");
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    fireEvent(overlay, sample("pointermove", 110, 260, []));
    for (let i = 0; i < 16; i++) {
      const at = 120 + 10 * i;
      fireEvent(
        overlay,
        sample("pointermove", at, 299 + (i % 2), [
          sample("pointermove", at - 5, 300 - (i % 2), []),
        ]),
      );
    }
    fireEvent(overlay, sample("pointerup", 280, 300, []));
    typeText(mounted, "after");
    controller.noteArmed(1);
    const frames = pointerFrames(sent);
    expect(frames).toHaveLength(19);
    expect(frames[1]).toMatchObject({
      type: "touchMove",
      normalizedY: 260 / 600,
    });
    expect(wire(sent).slice(-2)).toEqual(["touchEnd 1/19", "insertText after"]);
  });

  it("bounds extras across envelopes while keeping every delivered endpoint", () => {
    const { overlay, sent } = phone(true, false);
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    for (let i = 1; i <= 12; i++) {
      const at = 100 + 10 * i;
      fireEvent(
        overlay,
        sample("pointermove", at, 300 - 20 * i, [
          sample("pointermove", at - 5, 310 - 20 * i, []),
        ]),
      );
    }
    fireEvent(overlay, sample("pointerup", 230, 60, []));
    expect(pointerFrames(sent).map((f) => f.clientTimeMs)).toEqual([
      100, 105, 110, 115, 120, 125, 130, 135, 140, 145, 150, 155, 160, 165, 170,
      175, 180, 190, 200, 210, 220, 230,
    ]);
  });

  it.each([
    ["translation", new DOMRect(40, 0, 800, 600), 240, 300],
    ["resize", new DOMRect(0, 0, 400, 300), 100, 150],
  ] as const)(
    "does not re-aim a historical point after %s on the same JPEG",
    (_, rect, x, y) => {
      const { overlay, sent, image } = phone(true, false);
      fireEvent(overlay, sample("pointerdown", 100, 300, []));
      image.getBoundingClientRect = () => rect;
      const history = sample("pointermove", 110, 300, []);
      Object.defineProperty(history, "clientX", { value: 210 });
      const move = sample("pointermove", 120, y, [history]);
      const up = sample("pointerup", 130, y, []);
      Object.defineProperty(move, "clientX", { value: x });
      Object.defineProperty(up, "clientX", { value: x });
      fireEvent(overlay, move);
      fireEvent(overlay, up);
      expect(pointerFrames(sent)).toMatchObject([
        { type: "touchStart", normalizedX: 0.25, normalizedY: 0.5 },
        { type: "touchMove", normalizedX: 0.25, normalizedY: 0.5 },
        { type: "touchCancel" },
      ]);
    },
  );

  it("checks geometry even if the outer move still clears slop", () => {
    const { overlay, sent, image, controller } = phone(true, false);
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    image.getBoundingClientRect = () => new DOMRect(0, -40, 800, 600);
    fireEvent(
      overlay,
      sample("pointermove", 140, 200, [sample("pointermove", 120, 280, [])]),
    );
    controller.setFrameSize({ width: 1600, height: 1200 });
    fireEvent(
      overlay,
      sample("pointermove", 180, 150, [sample("pointermove", 160, 180, [])]),
    );
    fireEvent(overlay, sample("pointerup", 200, 150, []));
    expect(pointerFrames(sent).map((f) => f.clientTimeMs)).toEqual([
      100, 140, 180, 200,
    ]);
  });

  it("maps genuine positions using the painted bounds on a double-density image", () => {
    const { image, overlay, sent } = phone(true, false);
    Object.defineProperties(image, {
      naturalWidth: { value: 1600 },
      naturalHeight: { value: 1200 },
    });
    image.getBoundingClientRect = () => new DOMRect(0, 50, 400, 300);
    fireEvent(overlay, sample("pointerdown", 100, 320, []));
    fireEvent(
      overlay,
      sample("pointermove", 150, 200, [sample("pointermove", 120, 260, [])]),
    );
    fireEvent(overlay, sample("pointerup", 170, 200, []));
    expect(pointerFrames(sent).map((f) => f.normalizedY)).toEqual([
      0.9, 0.7, 0.5, 0.5,
    ]);
  });
});

describe("a native touch made before the arm is granted", () => {
  function splitPinch(lift: boolean): MountedController {
    const mounted = phone(true, false);
    const { controller, overlay, sent } = mounted;
    controller.noteStreamLost(false);
    controller.retirePresentedFrame();
    const claim = controller.noteStreamOpened(true);
    if (!claim || claim.kind !== "arm") throw Error("missing arm");
    sent.push(claim);
    controller.noteOpeningArmSent(claim.armEpoch, () => true);
    controller.noteNavState("https://example.test/a", false);
    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 8, run });
    finger(overlay, "pointerDown", 300);
    typeText(mounted, "held");
    fingerWithId(overlay, "pointerDown", 290, 10);
    if (lift) {
      finger(overlay, "pointerUp", 300);
      fingerWithId(overlay, "pointerUp", 290, 10);
    }
    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0"]);
    return mounted;
  }

  it.each([false, true])(
    "focused opening arm cancels only the sent finger on a URL change (both lifts queued: %s)",
    (lift) => {
      const { controller, overlay, sent, fieldConflicts } = splitPinch(lift);
      controller.noteNavState("https://example.test/b", false);
      const cancelled = ["arm 1", "touchStart 1/0", "touchCancel 1/1"];
      expect(wire(sent)).toEqual(cancelled);
      const [start, cancel] = pointerFrames(sent);
      expect(start.touchId).toBeDefined();
      expect(cancel.touchId).toBe(start.touchId);
      expect(fieldConflicts).toContain(true);
      controller.noteArmed(1);
      if (!lift) {
        finger(overlay, "pointerUp", 300);
        fingerWithId(overlay, "pointerUp", 290, 10);
      }
      controller.noteArmed(1);
      // Retired typing still takes control once, without naming a surface.
      expect(wire(sent)).toEqual([...cancelled, "wheel 1/2"]);
      expect(pointerFrames(sent).at(-1)).toMatchObject({
        type: "wheel",
        deltaX: 0,
        deltaY: 0,
        castSequence: null,
        viewportEpoch: null,
      });
    },
  );

  it("focused opening arm refuses typing after a split cancel until a fresh press lands", () => {
    vi.useFakeTimers();
    const mounted = splitPinch(true);
    const { controller, overlay, sent, fieldConflicts } = mounted;
    controller.noteNavState("https://example.test/b", false);
    controller.noteArmed(1);
    const before = sent.length;
    typeText(mounted, "uncertain");
    expect(sent.slice(before)).toEqual([]);
    expect(fieldConflicts.at(-1)).toBe(true);
    const run = controller.noteFrameArrived(9, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 9, run });
    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 300);
    typeText(mounted, "fresh");
    expect(wire(sent.slice(before))).toEqual([
      "touchStart 1/3",
      "touchEnd 1/4",
      "insertText fresh",
    ]);
    vi.advanceTimersByTime(2_000);
    expect(fieldConflicts.at(-1)).toBe(false);
  });

  it("focused opening arm keeps earlier typing ahead of the join on grant", () => {
    const { controller, sent, fieldConflicts } = splitPinch(true);
    controller.noteArmed(1);
    expect(wire(sent)).toEqual([
      "arm 1",
      "touchStart 1/0",
      "insertText held",
      "touchStart 1/2",
      "touchEnd 1/3",
      "touchEnd 1/4",
    ]);
    expect(fieldConflicts).not.toContain(true);
  });

  it("focused opening arm carries a pinch and a second tap before grant without channel overtaking", () => {
    const { controller, overlay, sent } = phone(true, true);
    controller.noteStreamLost(false);
    controller.retirePresentedFrame();
    const claim = controller.noteStreamOpened(true);
    if (!claim || claim.kind !== "arm") throw Error("missing arm");
    sent.push(claim);
    controller.noteOpeningArmSent(claim.armEpoch, () => true);
    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 8, run });
    const transport = vi.fn<ScreencastInputTransport>(() => true);
    controller.setInputTransport(transport);
    finger(overlay, "pointerDown", 300);
    fingerWithId(overlay, "pointerDown", 290, 10);
    finger(overlay, "pointerMove", 270);
    fingerWithId(overlay, "pointerUp", 290, 10);
    finger(overlay, "pointerUp", 270);
    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 300);
    const expected = [
      "arm 1",
      "touchStart 1/0",
      "touchStart 1/1",
      "touchMove 1/2",
      "touchEnd 1/3",
      "touchEnd 1/4",
      "touchStart 1/5",
      "touchEnd 1/6",
    ];
    expect(wire(sent)).toEqual(expected);
    controller.noteArmed(claim.armEpoch);
    expect(wire(sent)).toEqual(expected);
    expect(transport).not.toHaveBeenCalled();
  });

  it.each(["old-picture", "superseded", "not-sent", "earlier-text"] as const)(
    "focused opening arm cannot bypass %s",
    (reason) => {
      const mounted = phone(true, false);
      const { controller, overlay, sent } = mounted;
      controller.noteStreamLost(false);
      const claim = controller.noteStreamOpened(true);
      if (!claim || claim.kind !== "arm") throw Error("missing arm");
      if (reason !== "not-sent") {
        sent.push(claim);
        controller.noteOpeningArmSent(
          claim.armEpoch,
          () => reason !== "superseded",
        );
      }
      if (reason !== "old-picture") {
        controller.retirePresentedFrame();
        const run = controller.noteFrameArrived(8, FRAME_METADATA);
        controller.notePresentedFrame({ sequence: 8, run });
      }
      if (reason === "earlier-text") typeText(mounted, "held");
      finger(overlay, "pointerDown", 300);
      finger(overlay, "pointerUp", 300);
      expect(pointerFrames(sent)).toEqual([]);
      if (reason === "not-sent") return;
      controller.noteArmed(claim.armEpoch);
      expect(wire(sent)).toEqual(
        reason === "earlier-text"
          ? ["arm 1", "insertText held", "touchStart 1/1", "touchEnd 1/2"]
          : ["arm 1", "touchStart 1/0", "touchEnd 1/1"],
      );
    },
  );

  it("focused opening arm retires the early contact and its dependent typing on revocation", () => {
    const mounted = phone(true, false);
    const { controller, overlay, sent } = mounted;
    controller.noteStreamLost(false);
    controller.retirePresentedFrame();
    const claim = controller.noteStreamOpened(true);
    if (!claim || claim.kind !== "arm") throw Error("missing arm");
    sent.push(claim);
    controller.noteOpeningArmSent(claim.armEpoch, () => true);
    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 8, run });
    finger(overlay, "pointerDown", 300);
    expect(wire(sent)).toEqual(["arm 1", "touchStart 1/0"]);
    controller.noteArmDisplaced();
    finger(overlay, "pointerUp", 300);
    typeText(mounted, "stale");
    controller.noteArmed(2);
    expect(pointerFrames(sent)).toHaveLength(1);
    expect(sent.filter((frame) => frame.kind === "insertText")).toEqual([]);
  });

  it("focused opening arm releases both taps before a focus answer or grant", () => {
    const original = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...original(query),
      matches: query === "(pointer: coarse)",
    }));
    const { controller, overlay, sent } = phone(true, true);
    controller.noteStreamLost(false);
    controller.retirePresentedFrame();
    const claim = controller.noteStreamOpened(true);
    if (!claim || claim.kind !== "arm") throw Error("missing arm");
    sent.push(claim);
    controller.noteOpeningArmSent(claim.armEpoch, () => true);
    controller.noteTextFocusReady(true);
    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 8, run });
    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 300);
    expect(pointerFrames(sent)).toMatchObject([
      { type: "touchStart", seq: 0 },
      { type: "touchEnd", seq: 1, focusTapId: 1 },
    ]);
    finger(overlay, "pointerDown", 300);
    expect(pointerFrames(sent).at(-1)).toMatchObject({
      type: "touchStart",
      seq: 2,
    });
    finger(overlay, "pointerUp", 300);
    expect(pointerFrames(sent).at(-1)).toMatchObject({
      type: "touchEnd",
      seq: 3,
      focusTapId: 2,
    });
    controller.noteArmed(claim.armEpoch);
    expect(pointerFrames(sent)).toHaveLength(4);
  });

  it("focused opening arm never overtakes a queued page reload", () => {
    const { controller, overlay, sent } = phone(true, false);
    controller.noteStreamLost(false);
    controller.retirePresentedFrame();
    const claim = controller.noteStreamOpened(true);
    if (!claim || claim.kind !== "arm") throw Error("missing arm");
    sent.push(claim);
    controller.noteOpeningArmSent(claim.armEpoch, () => true);
    const run = controller.noteFrameArrived(8, FRAME_METADATA);
    controller.notePresentedFrame({ sequence: 8, run });
    controller.requestNav({ kind: "reload" });
    finger(overlay, "pointerDown", 300);
    finger(overlay, "pointerUp", 300);
    expect(pointerFrames(sent)).toEqual([]);
    controller.noteArmed(claim.armEpoch);
    expect(
      sent.filter((f) => f.kind === "reload" || f.kind === "pointer"),
    ).toMatchObject([
      { kind: "reload", seq: 0 },
      { type: "touchStart", seq: 1 },
      { type: "touchEnd", seq: 2 },
    ]);
  });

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

  it("never expands across an epoch or during and after a pinch", () => {
    const { overlay, controller, sent, sends, imeInput } = onChannels(
      true,
      "video",
    );
    fireEvent.focus(imeInput);
    controller.noteArmed(1);
    fireEvent(overlay, sample("pointerdown", 100, 300, []));
    controller.noteViewportEpoch(5);
    fireEvent(
      overlay,
      sample("pointermove", 140, 260, [sample("pointermove", 120, 280, [])]),
    );
    fireEvent(
      overlay,
      sample("pointermove", 180, 220, [sample("pointermove", 160, 240, [])]),
    );
    fingerWithId(overlay, "pointerDown", 350, 10);
    fireEvent(
      overlay,
      sample("pointermove", 220, 180, [sample("pointermove", 200, 200, [])]),
    );
    fingerWithId(overlay, "pointerUp", 350, 10);
    fireEvent(
      overlay,
      sample("pointermove", 260, 140, [sample("pointermove", 240, 160, [])]),
    );
    fireEvent(overlay, sample("pointerup", 270, 140, []));
    const frames = pointerFrames(sent);
    expect(
      frames
        .filter((f) => f.type === "touchMove")
        .map((f) => [f.clientTimeMs, f.viewportEpoch]),
    ).toEqual([
      [140, 5],
      [160, 5],
      [180, 5],
      [220, 5],
      [260, 5],
    ]);
    expect(sends.map(({ frame }) => frame)).toEqual(frames);
  });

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
