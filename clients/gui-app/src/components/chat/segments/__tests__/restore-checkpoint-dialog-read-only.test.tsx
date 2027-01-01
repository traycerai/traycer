import userEvent from "@testing-library/user-event";
import {
  disposeArtifactEpicSessions,
  withArtifactEpicSession,
} from "./artifact-epic-session";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TurnCheckpointManifest } from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import { ChatRestoreProvider } from "@/components/chat/chat-restore-context";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { RestoreCheckpointDialog } from "@/components/chat/segments/restore-checkpoint-dialog";

const MANIFEST: TurnCheckpointManifest = {
  schemaVersion: 1,
  checkpointId: "checkpoint-1",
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

afterEach(() => {
  cleanup();
  disposeArtifactEpicSessions();
});

function renderDialog(
  overrides: Partial<ChatRestoreContextValue>,
  manifest: TurnCheckpointManifest,
) {
  const restoreCheckpoint = vi.fn().mockReturnValue(null);
  render(
    withArtifactEpicSession(
      [],
      <ChatRestoreProvider
        value={{
          accessRole: "owner",
          activeHostId: "host-1",
          activeTurnStatus: null,
          localSnapshotsClearedAt: null,
          restore: null,
          restoreActionPending: false,
          restoreCheckpoint,
          accumulatedFileChanges: [],
          undeliveredChangeCount: 0,
          accumulatedSetComplete: true,
          revertFileChanges: vi.fn().mockReturnValue(null),
          ...overrides,
        }}
      >
        <RestoreCheckpointDialog
          open
          onOpenChange={vi.fn()}
          manifest={manifest}
          hasLaterOverlappingChanges={false}
        />
      </ChatRestoreProvider>,
    ),
  );
  return restoreCheckpoint;
}

function confirm(): HTMLButtonElement {
  const button = screen.getByTestId("restore-confirm");
  if (!(button instanceof HTMLButtonElement)) throw new Error("not a button");
  return button;
}

it("disables Restore until the only artifact is selected again", async () => {
  const user = userEvent.setup();
  renderDialog(
    {},
    {
      ...MANIFEST,
      entries: [
        {
          ...MANIFEST.entries[0],
          artifact: { artifactId: "board", kind: "canvas", title: "Board" },
        },
      ],
    },
  );
  const checkbox = screen.getByRole("checkbox", {
    name: "Also revert 1 artifact",
  });
  await user.click(checkbox);
  expect(screen.getByTestId("restore-summary").textContent).toBe(
    "No files selected.",
  );
  expect(confirm().disabled).toBe(true);

  await user.click(checkbox);
  expect(screen.getByTestId("restore-summary").textContent).toContain(
    "Restoring 1 file ",
  );
  expect(confirm().disabled).toBe(false);
});

describe("the restore dialog's confirm on a chat that takes no person's write", () => {
  it("is disabled while the chat is read-only, and confirms nothing", () => {
    const restore = renderDialog(
      {
        readOnlyNotice: "This chat is read-only until its update finishes.",
      },
      MANIFEST,
    );

    expect(confirm().disabled).toBe(true);
    confirm().click();
    expect(restore).not.toHaveBeenCalled();
  });

  it("is enabled while nothing refuses the chat, with the field null or absent", () => {
    for (const overrides of [{ readOnlyNotice: null }, {}]) {
      renderDialog(overrides, MANIFEST);

      expect(confirm().disabled).toBe(false);
      cleanup();
    }
  });

  it("confirms the restore when enabled", () => {
    const restore = renderDialog({}, MANIFEST);

    confirm().click();

    expect(restore).toHaveBeenCalledWith("checkpoint-1", true);
  });
});
