import { fireEvent } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import {
  armViaGesture,
  mountController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

type KeyboardFrame = Extract<
  BrowserScreencastClientFrame,
  { readonly kind: "keyboard" }
>;

function keyboardFrames(
  sent: readonly BrowserScreencastClientFrame[],
): KeyboardFrame[] {
  return sent.filter(
    (frame): frame is KeyboardFrame => frame.kind === "keyboard",
  );
}

function insertText(target: HTMLElement, data: string): void {
  fireEvent(
    target,
    new InputEvent("input", {
      bubbles: true,
      cancelable: true,
      inputType: "insertText",
      data,
    }),
  );
}

/**
 * Android's WebView reports `code: ""` for every key a soft keyboard sends.
 * The host resolves the key Chromium acts on from the frame's `code`, so a
 * frame without one edits nothing in the page.
 */
describe("a key the browser reports with no code", () => {
  it("sends Backspace, Enter and an arrow under the code that types them", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);

    for (const key of ["Backspace", "Enter", "ArrowLeft"]) {
      fireEvent.keyDown(mounted.imeInput, { key, code: "" });
      fireEvent.keyUp(mounted.imeInput, { key, code: "" });
    }

    expect(
      keyboardFrames(mounted.sent).map(({ type, code, key }) => ({
        type,
        code,
        key,
      })),
    ).toEqual([
      { type: "rawKeyDown", code: "Backspace", key: "Backspace" },
      { type: "keyUp", code: "Backspace", key: "Backspace" },
      { type: "rawKeyDown", code: "Enter", key: "Enter" },
      { type: "keyUp", code: "Enter", key: "Enter" },
      { type: "rawKeyDown", code: "ArrowLeft", key: "ArrowLeft" },
      { type: "keyUp", code: "ArrowLeft", key: "ArrowLeft" },
    ]);
  });

  it("releases a shifted letter under its down's code after Shift is let go", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);

    fireEvent.keyDown(mounted.imeInput, { key: "T", code: "", shiftKey: true });
    insertText(mounted.imeInput, "T");
    fireEvent.keyUp(mounted.imeInput, { key: "t", code: "" });

    expect(
      keyboardFrames(mounted.sent).map(({ type, code, key }) => ({
        type,
        code,
        key,
      })),
    ).toEqual([
      { type: "rawKeyDown", code: "KeyT", key: "T" },
      { type: "char", code: "KeyT", key: "T" },
      { type: "keyUp", code: "KeyT", key: "t" },
    ]);
  });

  it("sends a held letter at its keyup when nothing was typed", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);

    fireEvent.keyDown(mounted.imeInput, { key: "x", code: "" });
    fireEvent.keyUp(mounted.imeInput, { key: "x", code: "" });

    expect(
      keyboardFrames(mounted.sent).map(({ type, code }) => ({ type, code })),
    ).toEqual([
      { type: "rawKeyDown", code: "KeyX" },
      { type: "char", code: "KeyX" },
      { type: "keyUp", code: "KeyX" },
    ]);
  });

  it("keeps a code the browser does report, on any layout", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);

    // AZERTY: the key where US has Q types "a".
    fireEvent.keyDown(mounted.imeInput, { key: "a", code: "KeyQ" });
    insertText(mounted.imeInput, "a");
    fireEvent.keyUp(mounted.imeInput, { key: "a", code: "KeyQ" });

    expect(keyboardFrames(mounted.sent).map(({ code }) => code)).toEqual([
      "KeyQ",
      "KeyQ",
      "KeyQ",
    ]);
  });
});
