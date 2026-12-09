import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccumulatedChangeRow } from "@/lib/chat/accumulated-change-rows";
import { ChatAccumulatedChangesPanel } from "@/components/chat/chat-accumulated-changes-panel";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * The changes panel's revert controls (Undo all, and each file's Undo)
 * are closed, with the chat's own read-only sentence as their tooltip, while
 * the chat takes no person's write. A viewer is still told only the owner may
 * revert, and an open chat keeps both enabled.
 */

const NOTICE = "This chat is read-only until its update finishes.";
const FILE = "/repo/src/app.ts";

afterEach(cleanup);

function change(filePath: string): AccumulatedChangeRow {
  return {
    filePath,
    operation: "edit",
    diffSource: "snapshot",
    reason: "snapshot",
    undoable: true,
    artifact: null,
    counts: { additions: 1, deletions: 1 },
    hasContents: true,
    digest: null,
    liveDiff: null,
  };
}

function renderPanel(overrides: Partial<ChatRestoreContextValue>) {
  const revertFileChanges = vi.fn().mockReturnValue(null);
  render(
    <TooltipProvider delayDuration={0}>
      <ChatAccumulatedChangesPanel
        restore={{
          accessRole: "owner",
          activeHostId: "host-1",
          activeTurnStatus: null,
          accumulatedSetComplete: true,
          localSnapshotsClearedAt: null,
          restore: null,
          restoreActionPending: false,
          restoreCheckpoint: vi.fn().mockReturnValue(null),
          accumulatedFileChanges: [change(FILE)],
          undeliveredChangeCount: 0,
          revertFileChanges,
          ...overrides,
        }}
        separated={false}
        scrollRegionMaxHeightClass="max-h-96"
      />
    </TooltipProvider>,
  );
  return revertFileChanges;
}

function undoAll(): HTMLElement {
  return screen.getByTestId("accumulated-undo-all");
}

function fileUndo(): HTMLElement {
  // The rows sit under the header, which expands them.
  fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
  return screen.getByRole("button", { name: `Undo changes to ${FILE}` });
}

async function tooltipOf(control: HTMLElement): Promise<string> {
  fireEvent.focus(control.closest("span") ?? control);
  fireEvent.focus(control);
  const tip = await screen.findByRole("tooltip");
  return tip.textContent;
}

describe("the changes panel's revert controls on a chat that takes no person's write", () => {
  it("disables Undo all and says why in its tooltip, and a click opens nothing", async () => {
    const revert = renderPanel({ readOnlyNotice: NOTICE });

    expect(undoAll().hasAttribute("disabled")).toBe(true);
    fireEvent.click(undoAll());
    expect(screen.queryByTestId("undo-all-dialog")).toBeNull();
    expect(revert).not.toHaveBeenCalled();
    expect(await tooltipOf(undoAll())).toBe(NOTICE);
  });

  it("disables each file's Undo", () => {
    const revert = renderPanel({ readOnlyNotice: NOTICE });

    const undo = fileUndo();

    expect(undo.hasAttribute("disabled")).toBe(true);
    fireEvent.click(undo);
    expect(revert).not.toHaveBeenCalled();
  });

  it("keeps both enabled while nothing refuses the chat, with or without the field", () => {
    for (const readOnlyNotice of [null, undefined]) {
      renderPanel(readOnlyNotice === undefined ? {} : { readOnlyNotice });

      expect(undoAll().hasAttribute("disabled")).toBe(false);
      expect(fileUndo().hasAttribute("disabled")).toBe(false);
      cleanup();
    }
  });

  it("still tells a viewer that only the agent owner can revert, whatever the chat says", async () => {
    renderPanel({ accessRole: "viewer", readOnlyNotice: NOTICE });

    expect(undoAll().hasAttribute("disabled")).toBe(true);
    expect(await tooltipOf(undoAll())).toBe(
      "Only the agent owner can revert files.",
    );
  });
});
