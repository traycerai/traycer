import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";
import {
  armViaGesture,
  mountController,
  type MountControllerOptions,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

export type TextField = Extract<
  BrowserScreencastServerFrame,
  { kind: "textField" }
>;

export function field(overrides: Partial<TextField> | undefined): TextField {
  return {
    kind: "textField",
    hasBinaryPayload: false,
    documentToken: "document-1",
    targetToken: "field-1",
    mode: "mirrored",
    inputType: "textarea",
    inputMode: null,
    enterKeyHint: null,
    autocapitalize: "sentences",
    autocorrect: true,
    spellcheck: true,
    multiline: true,
    text: "",
    windowStart: 0,
    selectionStart: 0,
    selectionEnd: 0,
    composingStart: null,
    composingEnd: null,
    rect: null,
    caret: null,
    appliedSeq: 0,
    refusedSeq: null,
    sampleSeq: 0,
    ...overrides,
  };
}

/** How many times the notice went from absent to shown. */
export function timesTold(conflicts: readonly boolean[]): number {
  return conflicts.filter((shown, index) => shown && !conflicts[index - 1])
    .length;
}

export function insert(
  data: string,
  inputType: string | undefined,
): InputEvent {
  return new InputEvent("input", {
    bubbles: true,
    cancelable: true,
    inputType: inputType ?? "insertText",
    data,
  });
}

export function coarsePointer(): void {
  const original = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...original(query),
    matches: query === "(pointer: coarse)",
  }));
}

export function readyMirroredField(
  options: MountControllerOptions | undefined,
) {
  coarsePointer();
  const mounted = mountController(options);
  // React reports no selection while any earlier root saw a mouse pressed and
  // not released, and test files share a worker.
  fireEvent.mouseUp(mounted.imeInput);
  mounted.controller.noteTextFieldReady(true);
  mounted.imeInput.focus();
  armViaGesture(mounted, 1);
  mounted.controller.noteTextField(field({}));
  return mounted;
}
