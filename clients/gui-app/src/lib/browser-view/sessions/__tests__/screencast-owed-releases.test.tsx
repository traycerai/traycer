import { fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import {
  armViaGesture,
  mountController,
  pointerFrames,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import type { MountedController } from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import type { ScreencastDialog } from "@/lib/browser-view/sessions/screencast-controller";

type KeyboardFrame = Extract<
  BrowserScreencastClientFrame,
  { readonly kind: "keyboard" }
>;

function keyboardFrames(
  frames: readonly BrowserScreencastClientFrame[],
): KeyboardFrame[] {
  return frames.filter(
    (frame): frame is KeyboardFrame => frame.kind === "keyboard",
  );
}

function pageDialog(armEpoch: number): ScreencastDialog {
  const frame: Extract<
    BrowserScreencastServerFrame,
    { readonly kind: "dialogOpened" }
  > = {
    kind: "dialogOpened",
    hasBinaryPayload: false,
    generation: 1,
    type: "alert",
    message: "Continue?",
    defaultValue: "",
  };
  return { ...frame, armEpoch };
}

function forwardKey(
  mounted: MountedController,
  code: string,
  key: string,
): void {
  fireEvent.keyDown(mounted.imeInput, {
    code,
    key,
    ctrlKey: true,
  });
}

describe("screencast owed input releases", () => {
  it("sends a forwarded key-up through a page dialog but refuses new presses", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);
    forwardKey(mounted, "KeyA", "a");

    mounted.controller.setActiveDialog(pageDialog(1));
    forwardKey(mounted, "KeyB", "b");
    expect(
      keyboardFrames(mounted.sent).some(
        (frame) => frame.type === "rawKeyDown" && frame.code === "KeyB",
      ),
    ).toBe(false);

    fireEvent.keyUp(mounted.imeInput, {
      code: "KeyA",
      key: "a",
      ctrlKey: true,
    });

    expect(keyboardFrames(mounted.sent)).toMatchObject([
      { type: "rawKeyDown", code: "KeyA" },
      { type: "keyUp", code: "KeyA" },
    ]);
  });

  it("sends a forwarded key-up when its release arrives during composition", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);
    forwardKey(mounted, "KeyA", "a");

    fireEvent.compositionStart(mounted.imeInput);
    fireEvent.keyUp(mounted.imeInput, {
      code: "KeyA",
      key: "a",
      isComposing: true,
    });

    expect(keyboardFrames(mounted.sent)).toMatchObject([
      { type: "rawKeyDown", code: "KeyA" },
      { type: "keyUp", code: "KeyA" },
    ]);
  });

  it("keeps a pointer release aimed at its press when the surface disappears", () => {
    const mounted = mountController(undefined);
    mounted.controller.notePresentedFrame({ sequence: 9, run: 0 });
    armViaGesture(mounted, 1);
    fireEvent.pointerDown(mounted.overlay, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 1,
      detail: 1,
    });

    mounted.controller.setFrameSize({ width: 0, height: 0 });
    fireEvent.pointerUp(mounted.overlay, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 240,
      clientY: 330,
      button: 0,
      buttons: 0,
      detail: 1,
    });

    expect(pointerFrames(mounted.sent)).toMatchObject([
      {
        type: "down",
        castSequence: 9,
        normalizedX: 0.25,
        normalizedY: 0.5,
      },
      {
        type: "up",
        castSequence: 9,
        normalizedX: 0.25,
        normalizedY: 0.5,
      },
    ]);
  });

  it("releases a pointer with the modifiers held at the release, not at the press", () => {
    const mounted = mountController(undefined);
    mounted.controller.notePresentedFrame({ sequence: 9, run: 0 });
    armViaGesture(mounted, 1);
    const press = {
      pointerType: "mouse",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 1,
      detail: 1,
      shiftKey: true,
    };
    fireEvent.pointerDown(mounted.overlay, { ...press, pointerId: 1 });
    fireEvent.pointerCancel(mounted.overlay, {
      ...press,
      pointerId: 1,
      shiftKey: false,
    });

    fireEvent.pointerDown(mounted.overlay, { ...press, pointerId: 2 });
    mounted.controller.setFrameSize({ width: 0, height: 0 });
    fireEvent.pointerUp(mounted.overlay, {
      ...press,
      pointerId: 2,
      buttons: 0,
      shiftKey: false,
    });

    expect(
      pointerFrames(mounted.sent)
        .filter((frame) => frame.type === "up")
        .map((frame) => frame.modifiers),
    ).toEqual([0, 0]);
  });
});
