import type { SetupWorkspaceState } from "@traycer/protocol/persistence/chat-transcript/setup-card-windows";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import type { SetupCardViewModel } from "@/components/chat/segments/setup-card-segment";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** `retrying`: setting up again after a failure in the same window. */
type SetupRowState = SetupWorkspaceState | "retrying";

function workspaceState(state: SetupRowState): SetupWorkspaceState {
  return state === "retrying" ? "setting-up" : state;
}

/** A worktree setup row: one repository per state, in a live or closed window. */
export function setupRow(
  isActive: boolean,
  states: ReadonlyArray<SetupRowState>,
): ChatMessage {
  const model: SetupCardViewModel = {
    aggregate: {
      epicId: "epic-1",
      ownerId: "chat-1",
      ownerKind: "chat",
      state: workspaceState(states[0]),
    },
    workspaces: states.map((state, index) => ({
      workspacePath: `/repo-${String(index)}`,
      label: `repo-${String(index)}`,
      state: workspaceState(state),
      failureUnsettled: state === "failed" || state === "retrying",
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
