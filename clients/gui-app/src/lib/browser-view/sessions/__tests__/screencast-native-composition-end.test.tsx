import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent } from "@testing-library/react";
import { setNativeCompositionEnd } from "@/lib/native-composition";
import {
  aimedAt,
  armViaGesture,
  mountController,
  pageInput,
  presentedAt,
  UNAIMED_CLICK,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

const PRESS_POINT = { clientX: 200, clientY: 300 } as const;

const PRESS_TYPES = ["touch", "mouse", "pen"] as const;

type PressType = (typeof PRESS_TYPES)[number];

function press(overlay: HTMLElement, pointerType: PressType): void {
  const pointer = { pointerId: 2, pointerType, ...PRESS_POINT, button: 0 };
  fireEvent.pointerDown(overlay, { ...pointer, buttons: 1, detail: 1 });
  fireEvent.pointerUp(overlay, { ...pointer, buttons: 0, detail: 1 });
}

function compose(field: HTMLInputElement, text: string): void {
  fireEvent.compositionStart(field);
  field.value = text;
  fireEvent(
    field,
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertCompositionText",
      data: text,
      isComposing: true,
    }),
  );
}

/**
 * What WebKit does when the shell unmarks the text after the press moved
 * focus away: `Editor::setComposition(ConfirmComposition)` selects the
 * composition, which focuses its input again, inserts the text
 * (`insertFromComposition`) and only then dispatches `compositionend`.
 */
function confirmCompositionNatively(
  field: HTMLInputElement,
  text: string,
): void {
  field.focus();
  field.value = text;
  fireEvent(
    field,
    new InputEvent("input", {
      bubbles: true,
      inputType: "insertFromComposition",
      data: text,
    }),
  );
  fireEvent.compositionEnd(field, { data: text });
}

/** Where focus was at each ask, one entry per ask. */
let nativeEndFocus: (Element | null)[] = [];

function mountComposing(text: string): MountedController {
  const mounted = mountController(undefined);
  armViaGesture(mounted, 1);
  mounted.controller.notePresentedFrame(presentedAt(7));
  mounted.imeInput.focus();
  compose(mounted.imeInput, text);
  return mounted;
}

describe("a press while the keyboard composes, in a shell that ends it natively", () => {
  beforeEach(() => {
    nativeEndFocus = [];
    setNativeCompositionEnd(() => {
      nativeEndFocus.push(document.activeElement);
    });
  });

  it.each(PRESS_TYPES)(
    "asks the shell once at a %s press the engine kept composing across",
    (pointerType) => {
      const { overlay, imeInput } = mountComposing("abc");

      press(overlay, pointerType);

      expect(nativeEndFocus).toHaveLength(1);
      expect(nativeEndFocus[0]).toBe(imeInput);
    },
  );

  it("does not ask when the engine ended the composition during the move", () => {
    const { overlay, imeInput, imeSpareInput, sent } = mountComposing("abc");
    imeInput.addEventListener(
      "blur",
      () => fireEvent.compositionEnd(imeInput, { data: "abc" }),
      { once: true },
    );

    press(overlay, "touch");

    expect(nativeEndFocus).toEqual([]);
    expect(document.activeElement).toBe(imeSpareInput);
    expect(pageInput(sent)).toEqual(["insertText abc", "down", "up"]);
  });

  it("does not ask when returning focus ends the composition", () => {
    const { overlay, imeInput, imeSpareInput, sent } = mountComposing("abc");
    imeSpareInput.addEventListener(
      "blur",
      () => fireEvent.compositionEnd(imeInput, { data: "abc" }),
      { once: true },
    );

    press(overlay, "touch");

    expect(nativeEndFocus).toEqual([]);
    expect(document.activeElement).toBe(imeInput);
    expect(pageInput(sent)).toEqual(["insertText abc", "down", "up"]);
  });

  it("sends the composed text once when the shell's end confirms it after the focus move", () => {
    const { overlay, imeInput, sent } = mountComposing("とうきょう");

    press(overlay, "touch");
    confirmCompositionNatively(imeInput, "とうきょう");
    compose(imeInput, "next");
    fireEvent.compositionEnd(imeInput, { data: "next" });

    expect(document.activeElement).toBe(imeInput);
    expect(pageInput(sent)).toEqual([
      "insertText とうきょう",
      "down",
      "up",
      "insertText next",
    ]);
  });

  it("sends the text once when the shell ends it after a press the page never received", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 1);
    imeInput.focus();

    compose(imeInput, "ab");
    press(overlay, "touch");
    confirmCompositionNatively(imeInput, "ab");
    controller.notePresentedFrame(presentedAt(7));
    press(overlay, "touch");

    expect(nativeEndFocus).toHaveLength(1);
    expect(pageInput(sent)).toEqual([
      "insertText ab",
      "down",
      "up",
      "down",
      "up",
    ]);
    expect(aimedAt(sent)).toEqual([
      ...UNAIMED_CLICK,
      ["down", 7, null],
      ["up", 7, null],
    ]);
  });

  it("types nothing when the shell's end confirms a composition a lost arm took", () => {
    const { controller, overlay, imeInput, sent } = mountComposing("abc");

    controller.clearLocalArm(false);
    press(overlay, "touch");
    controller.noteArmed(2);
    confirmCompositionNatively(imeInput, "abc");

    expect(nativeEndFocus).toHaveLength(1);
    expect(sent.filter((frame) => frame.kind === "insertText")).toEqual([]);
  });

  it("asks once per composition, even when two presses precede the confirm", () => {
    const { overlay, imeInput } = mountComposing("abc");

    press(overlay, "touch");
    press(overlay, "touch");
    expect(nativeEndFocus).toHaveLength(1);

    confirmCompositionNatively(imeInput, "abc");
    compose(imeInput, "next");
    press(overlay, "touch");
    expect(nativeEndFocus).toHaveLength(2);
  });

  it("sends a newer composition once when an earlier native ask confirms it", () => {
    const { overlay, imeInput, sent } = mountComposing("abc");

    press(overlay, "touch");
    fireEvent.compositionEnd(imeInput, { data: "abc" });

    compose(imeInput, "next");
    confirmCompositionNatively(imeInput, "next");
    fireEvent(
      imeInput,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: "x",
      }),
    );

    expect(nativeEndFocus).toHaveLength(1);
    expect(pageInput(sent)).toEqual([
      "insertText abc",
      "down",
      "up",
      "insertText next",
      "insertText x",
    ]);
  });

  it("does not ask at a press with no composition open", () => {
    const { overlay, imeInput } = mountComposing("abc");
    fireEvent.compositionEnd(imeInput, { data: "abc" });

    press(overlay, "touch");

    expect(nativeEndFocus).toHaveLength(0);
  });
});
