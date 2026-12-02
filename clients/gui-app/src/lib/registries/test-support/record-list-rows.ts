/**
 * Rows of the host's chat and terminal-agent lists, as a store's
 * `applyChatRecords` / `applyTuiAgentRecords` take them. Free of module side
 * effects, so a suite that mocks the canvas store can import them.
 */
import type { ChatRecordSummaryV11 } from "@traycer/protocol/host/epic/chat-records";
import type { TuiAgentRecordSummaryV13 } from "@traycer/protocol/host/epic/tui-agent-records";

/** One row of the host's chat list, as `applyChatRecords` takes it. */
export function chatListRow(
  chatId: string,
  title: string,
  revision: number,
): ChatRecordSummaryV11 {
  return {
    chatId,
    ownerUserId: "user-a",
    originHostId: "test-host",
    title,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: revision + 1,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision,
    visibility: "private",
    origin: "own",
    docResident: false,
  };
}

/** One row of the host's terminal-agent list, as `applyTuiAgentRecords` takes it. */
export function tuiAgentListRow(
  tuiAgentId: string,
  title: string,
): TuiAgentRecordSummaryV13 {
  return {
    tuiAgentId,
    ownerUserId: "user-a",
    hostId: "test-host",
    harnessId: "claude",
    harnessSessionId: null,
    parentId: null,
    title,
    isTitleEditedByUser: false,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    workspaceFolders: [],
    workspaceMode: null,
    model: null,
    reasoningEffort: null,
    agentMode: "regular",
    profileId: null,
    terminalAgentArgs: null,
    terminalShellCommand: null,
    terminalShellArgs: null,
    revision: 1,
    docResident: false,
    origin: "registry",
    sessionState: null,
    lastExit: null,
  };
}
