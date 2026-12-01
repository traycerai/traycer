import { fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import {
  firePointerMove,
  firePointerPress,
  mountController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

type ArmRequestFrame = Extract<
  BrowserScreencastClientFrame,
  { readonly kind: "arm" | "preArm" }
>;

function armFrames(
  sent: readonly BrowserScreencastClientFrame[],
): ReadonlyArray<{ readonly kind: string; readonly armEpoch: number }> {
  return sent
    .filter(
      (frame): frame is ArmRequestFrame =>
        frame.kind === "arm" || frame.kind === "preArm",
    )
    .map((frame) => ({ kind: frame.kind, armEpoch: frame.armEpoch }));
}

/** The pointer frames that actually reached the wire, in order. */
function pointerTypes(
  sent: readonly BrowserScreencastClientFrame[],
): readonly string[] {
  return sent
    .filter((frame) => frame.kind === "pointer")
    .map((frame) => frame.type);
}

function press(overlay: HTMLElement): void {
  firePointerPress(overlay, { clientX: 200, clientY: 300 });
}

interface EngageTarget {
  readonly overlay: HTMLElement;
  readonly imeInput: HTMLElement;
}

const LETTERBOX_POINT = { clientX: 900, clientY: 300 } as const;

/** Gestures that engage an acked pre-arm but build no pointer `down`. */
const SILENT_ENGAGES: ReadonlyArray<
  readonly [string, number | null, (target: EngageTarget) => void]
> = [
  [
    "a press while the tile is still loading",
    null,
    ({ overlay }) => press(overlay),
  ],
  [
    "a press in the letterbox",
    7,
    ({ overlay }) => firePointerPress(overlay, LETTERBOX_POINT),
  ],
  ["keyboard focus", 7, ({ imeInput }) => fireEvent.focus(imeInput)],
];

describe("screencast arm path", () => {
  it("pre-arms once on hover and stays idempotent across a storm", () => {
    const { controller, overlay, sent } = mountController(undefined);
    controller.notePresentedSequence(7);

    fireEvent.pointerEnter(overlay);
    fireEvent.pointerEnter(overlay);
    fireEvent.pointerEnter(overlay);

    expect(armFrames(sent)).toEqual([{ kind: "preArm", armEpoch: 1 }]);

    // Once the claim lands, hovering has nothing left to ask for.
    controller.noteArmed(1);
    fireEvent.pointerEnter(overlay);

    expect(armFrames(sent)).toEqual([{ kind: "preArm", armEpoch: 1 }]);
  });

  it("supersedes an in-flight pre-arm with a real arm on a press", () => {
    const { controller, overlay, sent } = mountController(undefined);
    controller.notePresentedSequence(7);

    fireEvent.pointerEnter(overlay);
    press(overlay);

    // The press cannot wait on a claim that may be refused: it is itself the
    // authorization to take control.
    expect(armFrames(sent)).toEqual([
      { kind: "preArm", armEpoch: 1 },
      { kind: "arm", armEpoch: 2 },
    ]);

    controller.noteArmed(2);

    expect(pointerTypes(sent)).toEqual(["down", "up"]);
  });

  it("stops hovering from re-claiming after the host denied one", () => {
    const { controller, overlay, sent } = mountController(undefined);
    controller.notePresentedSequence(7);

    fireEvent.pointerEnter(overlay);
    controller.notePreArmDenied();
    controller.clearLocalArm(false);
    fireEvent.pointerEnter(overlay);
    fireEvent.pointerEnter(overlay);

    expect(armFrames(sent)).toEqual([{ kind: "preArm", armEpoch: 1 }]);

    // A click is a deliberate claim and still steals, exactly as before
    // pre-arm existed.
    press(overlay);

    expect(armFrames(sent)).toEqual([
      { kind: "preArm", armEpoch: 1 },
      { kind: "arm", armEpoch: 2 },
    ]);
  });

  it("holds the claim but drives nothing until a gesture engages control", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, sent, engaged } = mounted;
    controller.notePresentedSequence(7);

    fireEvent.pointerEnter(overlay);
    controller.noteArmed(1);
    firePointerMove(overlay, { clientX: 200, clientY: 120 });

    // The host claim is real - that is the whole point of pre-arm - but the
    // pointer crossing the tile must not drive the remote cursor, and nothing
    // in the render may say "Controlling".
    expect(controller.activeArmEpoch()).toBe(1);
    expect(engaged).toEqual([]);
    expect(pointerTypes(sent)).toEqual([]);

    press(overlay);
    firePointerMove(overlay, { clientX: 200, clientY: 160 });

    // A move is rAF-coalesced; the next discrete flushes it.
    press(overlay);

    // The press engages control with no further round trip - the claim was
    // already granted - and moves flow from there.
    expect(engaged).toEqual([1]);
    expect(armFrames(sent)).toEqual([
      { kind: "preArm", armEpoch: 1 },
      { kind: "arm", armEpoch: 1 },
    ]);
    expect(pointerTypes(sent)).toEqual(["down", "up", "move", "down", "up"]);
  });

  it.each(SILENT_ENGAGES)(
    "tells the host an acked pre-arm is deliberate on %s",
    (_gesture, presentedSequence, engage) => {
      const { controller, overlay, imeInput, sent, engaged } =
        mountController(undefined);
      if (presentedSequence !== null)
        controller.notePresentedSequence(presentedSequence);

      fireEvent.pointerEnter(overlay);
      controller.noteArmed(1);
      engage({ overlay, imeInput });

      expect(pointerTypes(sent)).toEqual([]);
      expect(armFrames(sent)).toEqual([
        { kind: "preArm", armEpoch: 1 },
        { kind: "arm", armEpoch: 1 },
      ]);
      expect(engaged).toEqual([1]);
    },
  );

  it("sends one same-epoch arm for focus then a press", () => {
    const { controller, overlay, imeInput, sent, engaged } =
      mountController(undefined);
    controller.notePresentedSequence(7);

    fireEvent.pointerEnter(overlay);
    controller.noteArmed(1);
    fireEvent.focus(imeInput);
    press(overlay);

    expect(armFrames(sent)).toEqual([
      { kind: "preArm", armEpoch: 1 },
      { kind: "arm", armEpoch: 1 },
    ]);
    expect(engaged).toEqual([1]);
  });

  it("keeps the arm across a focus exit", () => {
    const { controller, overlay, imeInput, sent } = mountController(undefined);
    controller.notePresentedSequence(7);

    fireEvent.focus(imeInput);
    controller.noteArmed(1);
    fireEvent.blur(imeInput, { relatedTarget: document.body });
    fireEvent.blur(overlay, { relatedTarget: document.body });

    expect(sent.filter((frame) => frame.kind === "disarm")).toEqual([]);
    expect(controller.activeArmEpoch()).toBe(1);
  });
});
