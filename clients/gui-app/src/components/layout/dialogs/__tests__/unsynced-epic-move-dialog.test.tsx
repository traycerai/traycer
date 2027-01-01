import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnsyncedEpicMoveDialog } from "@/components/layout/dialogs/unsynced-epic-move-dialog";
import type { EpicNewWindowFlow } from "@/components/layout/hooks/use-epic-open-in-new-window";

// The dialog dismisses itself the moment its epic reads clean, so the
// registry has to report unsynced edits or the dialog would be measured after
// it had already closed.
vi.mock("@/lib/registries/epic-session-registry", () => ({
  epicHasUnsyncedEdits: () => true,
  getOpenEpicRegistry: () => ({
    subscribe: () => () => undefined,
  }),
}));

// A plain object: `EpicNewWindowFlow` is an interface, and only `pendingMove`
// (which opens the dialog) is read on the way in.
const FLOW: EpicNewWindowFlow = {
  isAvailable: true,
  pendingMove: {
    epicId: "epic-move-focus",
    tabId: "tab-move-focus",
    title: "Rewrite the onboarding",
  },
  requestOpenInNewWindow: () => undefined,
  waitForSync: () => undefined,
  cancelMove: () => undefined,
  discardAndMove: () => undefined,
};

describe("UnsyncedEpicMoveDialog", () => {
  afterEach(() => {
    cleanup();
  });

  // Radix would focus the first tabbable control, Discard and move.
  // jsdom exposes focus through activeElement before any user input.
  it("opens focused on Wait for sync, not on Discard and move", async () => {
    render(<UnsyncedEpicMoveDialog flow={FLOW} />);

    const waitForSync = await screen.findByTestId("epic-move-unsynced-wait");
    const discardAndMove = screen.getByTestId("epic-move-unsynced-discard");

    // The premise: both buttons are in the dialog, with the destructive one
    // first in DOM order - the order that puts focus on it without the fix.
    expect(
      discardAndMove.compareDocumentPosition(waitForSync) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      "Discard and move must precede Wait for sync in DOM order, or this test no longer guards the fix",
    ).toBeGreaterThan(0);

    expect(
      document.activeElement,
      'the epic-move confirmation must open with focus on "Wait for sync"',
    ).toBe(waitForSync);
  });
});
