import { testState } from "./new-conversation-modal-test-mocks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { openModalWindow } from "./new-conversation-modal-desktop-window";

/**
 * The in-Epic new-conversation modal in a desktop window that hears another
 * window's Clear local app state. Owner rulings: "All windows show the
 * clear" and, for unsent drafts, "Clear them in every window". Served by a
 * main process the clear runs in.
 */

let main: DesktopStateTestMain | null = null;
let cleanup: () => void = () => {};

beforeEach(() => {
  window.localStorage.clear();
  testState.editorRef = null;
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await main?.close();
  main = null;
});

async function openModal() {
  const clearing = await DesktopStateTestMain.create();
  main = clearing;
  return openModalWindow(clearing, "preferences-open", (unmount) => {
    cleanup = unmount;
  });
}

it("empties the open editor when its window hears another window's Clear, and neither undo nor its next keystroke brings the draft back", async () => {
  const modal = await openModal();
  // History groups edits made close together: a minute apart, the typing
  // and the clear are separate undo steps.
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  modal.type("before the clear");
  expect(modal.draftText()).toBe("before the clear");
  now.mockReturnValue(61_000);

  await modal.clearInAnotherWindow();

  expect(modal.draftText()).toBeNull();
  expect(modal.editorText()).toBe("");
  modal.undo();
  expect(modal.editorText()).toBe("");
  expect(modal.draftText()).toBeNull();
  modal.redo();
  expect(modal.editorText()).toBe("");
  expect(modal.draftText()).toBeNull();
  modal.type("after");
  expect(modal.draftText()).toBe("after");
});
