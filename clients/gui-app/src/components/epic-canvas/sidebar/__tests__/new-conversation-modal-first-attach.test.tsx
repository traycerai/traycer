import { testState } from "./new-conversation-modal-test-mocks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { openModalWindow } from "./new-conversation-modal-desktop-window";

/**
 * The in-Epic new-conversation modal in a desktop window whose preferences'
 * first open main did not answer: the modal is open when they attach on the
 * retry, and attaching is no clear.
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

it("keeps the open editor's typing and its undo history when its window's preferences first attach", async () => {
  main = await DesktopStateTestMain.create();
  const modal = await openModalWindow(
    main,
    "before-preferences-attach",
    (unmount) => {
      cleanup = unmount;
    },
  );
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  modal.type("typed before the preferences attach");
  now.mockReturnValue(61_000);

  await modal.attachPreferences();

  expect(modal.editorText()).toBe("typed before the preferences attach");
  modal.undo();
  expect(modal.editorText()).toBe("");
});
