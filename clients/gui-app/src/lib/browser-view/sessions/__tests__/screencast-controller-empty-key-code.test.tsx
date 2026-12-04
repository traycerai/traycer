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
  it("sends Backspace, Enter and an arrow under their own names", () => {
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

  it("sends a printable key with no code, so the page reads the glyph typed", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);

    // A soft keyboard's "@" arrives with no Shift; a US position would make
    // the host send the page "2".
    fireEvent.keyDown(mounted.imeInput, { key: "@", code: "" });
    insertText(mounted.imeInput, "@");
    fireEvent.keyUp(mounted.imeInput, { key: "@", code: "" });

    expect(
      keyboardFrames(mounted.sent).map(({ type, code, key }) => ({
        type,
        code,
        key,
      })),
    ).toEqual([
      { type: "rawKeyDown", code: "", key: "@" },
      { type: "char", code: "", key: "@" },
      { type: "keyUp", code: "", key: "@" },
    ]);
  });

  it("releases a printable key with no code after Shift changes its glyph", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);

    // AZERTY: Shift on the key left of "é" types "1"; let go of Shift first
    // and the same key's keyup reports "&".
    fireEvent.keyDown(mounted.imeInput, { key: "1", code: "", shiftKey: true });
    insertText(mounted.imeInput, "1");
    fireEvent.keyUp(mounted.imeInput, { key: "&", code: "" });

    expect(
      keyboardFrames(mounted.sent).map(({ type, key }) => ({ type, key })),
    ).toEqual([
      { type: "rawKeyDown", key: "1" },
      { type: "char", key: "1" },
      { type: "keyUp", key: "&" },
    ]);
  });

  it("releases overlapping code-less printable keys individually", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);

    for (const key of ["a", "b"]) {
      fireEvent.keyDown(mounted.imeInput, { key, code: "" });
      insertText(mounted.imeInput, key);
    }
    fireEvent.keyUp(mounted.imeInput, { key: "a", code: "" });
    mounted.controller.releaseForwardedPageKeys();

    expect(
      keyboardFrames(mounted.sent).map(({ type, code, key }) => ({
        type,
        code,
        key,
      })),
    ).toEqual([
      { type: "rawKeyDown", code: "", key: "a" },
      { type: "char", code: "", key: "a" },
      { type: "rawKeyDown", code: "", key: "b" },
      { type: "char", code: "", key: "b" },
      { type: "keyUp", code: "", key: "a" },
      { type: "keyUp", code: "", key: "b" },
    ]);
  });

  it("matches overlapping code-less releases after Shift changes the glyphs", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);

    for (const key of ["A", "B"]) {
      fireEvent.keyDown(mounted.imeInput, { key, code: "", shiftKey: true });
      insertText(mounted.imeInput, key);
    }
    fireEvent.keyDown(mounted.imeInput, { key: "c", code: "" });
    for (const key of ["a", "b", "c"]) {
      fireEvent.keyUp(mounted.imeInput, { key, code: "" });
    }

    expect(
      keyboardFrames(mounted.sent)
        .slice(4)
        .map(({ type, key }) => ({ type, key })),
    ).toEqual([
      { type: "keyUp", key: "a" },
      { type: "keyUp", key: "b" },
      { type: "rawKeyDown", key: "c" },
      { type: "char", key: "c" },
      { type: "keyUp", key: "c" },
    ]);
  });

  it("releases a Shift-changed glyph alongside an unshifted code-less key", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);

    fireEvent.keyDown(mounted.imeInput, { key: "1", code: "", shiftKey: true });
    insertText(mounted.imeInput, "1");
    fireEvent.keyDown(mounted.imeInput, { key: "b", code: "" });
    insertText(mounted.imeInput, "b");
    for (const key of ["&", "b"]) {
      fireEvent.keyUp(mounted.imeInput, { key, code: "" });
    }

    expect(
      keyboardFrames(mounted.sent)
        .filter(({ type }) => type === "keyUp")
        .map(({ key }) => key),
    ).toEqual(["&", "b"]);
  });

  it("releases a code-less hold from its saved frame on blur, never from an unrelated document key-up", () => {
    const mounted = mountController(undefined);
    armViaGesture(mounted, 1);
    fireEvent.keyDown(mounted.imeInput, { key: "1", code: "", shiftKey: true });
    insertText(mounted.imeInput, "1");

    mounted.controller.handleDocumentKeyUp(
      new KeyboardEvent("keyup", { key: "x" }),
    );
    expect(keyboardFrames(mounted.sent).map(({ type }) => type)).toEqual([
      "rawKeyDown",
      "char",
    ]);

    fireEvent.blur(mounted.imeInput, { relatedTarget: document.body });
    expect(keyboardFrames(mounted.sent).at(-1)).toMatchObject({
      type: "keyUp",
      key: "1",
      code: "",
      modifiers: 8,
    });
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
