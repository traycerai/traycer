import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Editor } from "@tiptap/core";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ComposerArea } from "@/components/home/composer/composer-shell";
import {
  DEFAULT_PULL_REQUEST_MENTION_FILTER,
  type MentionFlowStep,
} from "@/lib/composer/mentions";
import { EMPTY_STEP_CHROME } from "@/lib/composer/mentions/step-chrome";
import { setMobileApp } from "@/lib/mobile-app";
import { setNativeKeyboardState } from "@/lib/native-keyboard";
import { answerClaimedSystemBack } from "@/lib/system-back-claims";

import { typeInto } from "../../__tests__/composer-editor-dom-support";
import { buildComposerExtensions } from "../../editor/editor-config";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../../picker/composer-picker-store";

const editors: Editor[] = [];

/** A message box as the app frames it: what holds its text, and its list. */
function renderBox(pickerStore: ComposerPickerStore, editor: ReactNode): void {
  render(
    <ComposerArea
      pickerStore={pickerStore}
      overlay={null}
      utilityRail={null}
      attachmentsStrip={null}
      editor={editor}
      toolbar={null}
      expansion={null}
    />,
  );
}

/** A message box with the editor, on the store the editor and the list share. */
function renderMessageBox() {
  const pickerStore = createComposerPickerStore();
  const mount = document.createElement("div");
  const editor = new Editor({
    element: mount,
    extensions: buildComposerExtensions({
      pickerStore,
      getPlaceholder: () => "",
      onSubmit: { current: () => {} },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
  });
  editors.push(editor);
  const input = editor.view.dom;
  // jsdom does not compute `isContentEditable`, which is how the app tells a
  // focused editor from a focused button.
  Object.defineProperty(input, "isContentEditable", { value: true });
  renderBox(
    pickerStore,
    <div
      ref={(slot) => {
        slot?.append(mount);
      }}
    />,
  );
  act(() => editor.view.focus());
  return { editor, input, pickerStore };
}

/** Lets the editor's plugins, and a dismissal's deferred exit, run. */
async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function type(input: HTMLElement, text: string): Promise<void> {
  typeInto(input, text);
  await settle();
}

function setKeyboardOpen(open: boolean): void {
  act(() => setNativeKeyboardState({ open, transitioning: false }));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  editors.splice(0).forEach((editor) => editor.destroy());
  setMobileApp(false);
  setNativeKeyboardState({ open: false, transitioning: false });
  vi.useRealTimers();
});

describe.each(["@", "/"])("the %s list on a phone", (trigger) => {
  beforeEach(() => {
    setMobileApp(true);
  });

  it("closes on Back, keeps what was typed, and opens again for a new trigger only", async () => {
    const { editor, input } = renderMessageBox();
    await type(input, `${trigger}pl`);
    expect(screen.getByRole("listbox")).toBeTruthy();

    act(() => {
      expect(answerClaimedSystemBack()).toBe(true);
    });
    await settle();

    expect(screen.queryByRole("listbox")).toBeNull();
    expect(editor.getText()).toBe(`${trigger}pl`);
    // The list gives Back up as it goes: the next one is the screen's.
    expect(answerClaimedSystemBack()).toBe(false);

    await type(input, "an");
    expect(screen.queryByRole("listbox")).toBeNull();

    await type(input, ` ${trigger}`);
    expect(screen.getByRole("listbox")).toBeTruthy();
  });

  it("closes on a tap outside it, not on a tap inside it, in its own text or a touch that scrolls", async () => {
    const { input } = renderMessageBox();
    renderBox(
      createComposerPickerStore(),
      <div
        role="textbox"
        aria-label="Another message box"
        contentEditable
        suppressContentEditableWarning
      />,
    );
    await type(input, trigger);

    fireEvent.pointerUp(screen.getByRole("listbox"));
    fireEvent.pointerDown(document.body);
    fireEvent.pointerCancel(document.body);
    // Its own text, once a flicked-away keyboard has taken the focus with it.
    act(() => input.blur());
    fireEvent.pointerUp(input);
    expect(screen.getByRole("listbox")).toBeTruthy();

    fireEvent.pointerUp(
      screen.getByRole("textbox", { name: "Another message box" }),
    );
    expect(screen.queryByRole("listbox")).toBeNull();

    await type(input, ` ${trigger}`);
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.pointerUp(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes when the keyboard goes while the editor keeps the focus", async () => {
    const { input } = renderMessageBox();
    setKeyboardOpen(true);
    await type(input, trigger);
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("listbox")).toBeTruthy();

    setKeyboardOpen(false);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

// A tap in the text is let through to move the caret, on the strength of this.
it("closes by itself when the caret leaves the word", async () => {
  const { editor, input } = renderMessageBox();
  await type(input, "@");
  expect(screen.getByRole("listbox")).toBeTruthy();

  act(() => {
    editor.commands.setTextSelection(1);
  });
  await settle();

  expect(screen.queryByRole("listbox")).toBeNull();
});

it("leaves the list open on a click outside on a computer", async () => {
  const { input } = renderMessageBox();
  await type(input, "@");

  fireEvent.pointerUp(document.body);

  expect(screen.getByRole("listbox")).toBeTruthy();
});

it("keeps the list while its pull request filter is used and holds the focus", async () => {
  setMobileApp(true);
  const { input, pickerStore } = renderMessageBox();
  setKeyboardOpen(true);
  await type(input, "@");
  const step: MentionFlowStep = {
    kind: "provider",
    providerId: "pull-requests",
    stepId: "pull-requests",
    workspacePath: null,
  };
  act(() => {
    const { sessionId, setStep, setStepChrome } = pickerStore.getState();
    if (sessionId === null) throw new Error("expected an open picker session");
    setStep(step);
    setStepChrome({
      sessionId,
      step,
      chrome: {
        ...EMPTY_STEP_CHROME,
        filter: {
          section: "pull-requests",
          epicId: "epic-1",
          repositories: [],
          selected: DEFAULT_PULL_REQUEST_MENTION_FILTER,
        },
      },
    });
  });
  fireEvent.click(screen.getByRole("button", { name: "Filter" }));
  await settle();
  expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(
    true,
  );

  fireEvent.pointerUp(screen.getByRole("radiogroup", { name: "State" }));
  setKeyboardOpen(false);

  expect(screen.getByRole("listbox")).toBeTruthy();
});
