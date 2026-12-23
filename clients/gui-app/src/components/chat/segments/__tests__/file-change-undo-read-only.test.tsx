import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TurnCheckpointManifest } from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import type { ChatAccess } from "@traycer/protocol/host/agent/gui/subscribe";
import { ChatRestoreProvider } from "@/components/chat/chat-restore-context";
import { FileChangeGroupSegment } from "@/components/chat/segments/file-change-group-segment";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { FileChangeSegment as FileChangeSegmentModel } from "@/stores/composer/chat-store";

/**
 * A turn's Undo is blocked, with the chat's own read-only sentence as its
 * tooltip, while the chat takes no person's write. A viewer is still told only
 * the owner may restore, and an open chat keeps Undo.
 */

const NOTICE = "This chat is read-only for now.";

const FILES: ReadonlyArray<FileChangeSegmentModel> = [
  {
    id: "file-1",
    kind: "file_change",
    filePath: "/repo/src/app.ts",
    operation: "edit",
    diffSource: "snapshot",
    beforeHash: "a".repeat(64),
    afterHash: "b".repeat(64),
    additions: 1,
    deletions: 1,
    sourceBlockIds: ["file-1"],
    reason: "snapshot",
    isStreaming: false,
    endState: null,
    parentId: null,
  },
];

const MANIFEST: TurnCheckpointManifest = {
  schemaVersion: 1,
  checkpointId: "turn-1",
  capturingUserId: "owner-1",
  capturingHostId: "host-1",
  allowedRoots: ["/repo"],
  workingDirectory: "/repo",
  capturedAt: 1,
  entries: [
    {
      filePath: "/repo/src/app.ts",
      operation: "edit",
      beforeHash: "before-1",
      afterHash: "after-1",
      undoable: true,
      reason: null,
    },
  ],
};

afterEach(cleanup);

function renderSegment(input: {
  readonly accessRole: ChatAccess["role"] | null;
  readonly readOnlyNotice?: string | null;
}) {
  render(
    <TooltipProvider delayDuration={0}>
      <ChatRestoreProvider
        value={{
          accessRole: input.accessRole,
          activeHostId: "host-1",
          activeTurnStatus: null,
          localSnapshotsClearedAt: null,
          restore: null,
          restoreActionPending: false,
          restoreCheckpoint: vi.fn().mockReturnValue(null),
          accumulatedFileChanges: [],
          undeliveredChangeCount: 0,
          accumulatedSetComplete: true,
          revertFileChanges: vi.fn().mockReturnValue(null),
          ...(input.readOnlyNotice === undefined
            ? {}
            : { readOnlyNotice: input.readOnlyNotice }),
        }}
      >
        <FileChangeGroupSegment
          findUnitId={null}
          files={FILES}
          artifacts={[]}
          checkpointManifest={MANIFEST}
          hasLaterOverlappingChanges={false}
        />
      </ChatRestoreProvider>
    </TooltipProvider>,
  );
}

function undoButton(): HTMLElement {
  return screen.getByTestId("checkpoint-undo-button");
}

async function tooltipOf(control: HTMLElement): Promise<string> {
  fireEvent.focus(control);
  const tip = await screen.findByRole("tooltip");
  return tip.textContent;
}

describe("a turn's Undo on a chat that takes no person's write", () => {
  it("is blocked, with the chat's read-only sentence as its tooltip", async () => {
    renderSegment({ accessRole: "owner", readOnlyNotice: NOTICE });

    expect(undoButton().getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(undoButton())).toBe(NOTICE);
  });

  it("is blocked from opening the restore dialog", () => {
    renderSegment({ accessRole: "owner", readOnlyNotice: NOTICE });

    fireEvent.click(undoButton());

    expect(screen.queryByTestId("restore-checkpoint-dialog")).toBeNull();
  });

  it("stays available while nothing refuses the chat, with the field null or absent", () => {
    for (const readOnlyNotice of [null, undefined]) {
      renderSegment({ accessRole: "owner", readOnlyNotice });

      expect(undoButton().getAttribute("aria-disabled")).not.toBe("true");
      cleanup();
    }
  });

  it("still tells a viewer that only the agent owner can restore, whatever the chat says", async () => {
    renderSegment({ accessRole: "viewer", readOnlyNotice: NOTICE });

    expect(undoButton().getAttribute("aria-disabled")).toBe("true");
    expect(await tooltipOf(undoButton())).toBe(
      "Only the agent owner can restore files.",
    );
  });
});
