import type { SetupWorkspaceState } from "@traycer/protocol/persistence/chat-transcript/setup-card-windows";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import type { SetupCardViewModel } from "@/components/chat/segments/setup-card-segment";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** A worktree setup row: one repository per state, in a live or closed window. */
export function setupRow(
  isActive: boolean,
  states: ReadonlyArray<SetupWorkspaceState>,
): ChatMessage {
  const model: SetupCardViewModel = {
    aggregate: {
      epicId: "epic-1",
      ownerId: "chat-1",
      ownerKind: "chat",
      state: states[0],
    },
    workspaces: states.map((state, index) => ({
      workspacePath: `/repo-${String(index)}`,
      label: `repo-${String(index)}`,
      state,
      setupExitCode: null,
      terminalSessionId: null,
      worktreePath: null,
      branch: null,
      errorMessage: null,
      retryFolderIntent: null,
    })),
    createdAt: 1,
    isActive,
  };
  return {
    ...makeMessage(0, "system"),
    segments: [
      {
        id: "setup-1",
        kind: "setup-card",
        model,
        viewTabId: "tab-1",
        anchorMessageId: null,
        isGenesisPin: false,
      },
    ],
  };
}
