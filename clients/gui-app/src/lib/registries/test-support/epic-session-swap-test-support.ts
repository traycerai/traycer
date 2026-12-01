/**
 * Real epic sessions that a test mounts and then swaps in place, as a re-point
 * of an open task does. A consumer that keeps the handle it first read is left
 * on the outgoing session.
 */
import type { ChatRecordSummaryV11 } from "@traycer/protocol/host/epic/chat-records";
import type { TuiAgentRecordSummaryV13 } from "@traycer/protocol/host/epic/tui-agent-records";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  deliverTestLegacyEpicSnapshot,
  type ControlledTestEpicStream,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/runtime/legacy-epic-stream-adapter";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

/** A session whose snapshot has landed and holds no records. Not yet mounted. */
export function openLoadedEpicSession(epicId: string): OpenedStoreForTest {
  return openLoadedEpicSessionAtHost(epicId, "test-host");
}

/** `openLoadedEpicSession`, served by the computer `hostId`. */
export function openLoadedEpicSessionAtHost(
  epicId: string,
  hostId: string,
): OpenedStoreForTest {
  const streams: ControlledTestEpicStream[] = [];
  const streamClientFactory: EpicStreamClientFactory = (_id, callbacks) => {
    streams.push({ callbacks, closeCount: 0 });
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTestAtHost(
    {
      epicId,
      userId: null,
      factories: { streamClientFactory, laneSelection: null },
      writeCommand: null,
    },
    hostId,
  );
  const stream = streams.at(0);
  if (stream === undefined) throw new Error("stream factory not invoked");
  deliverTestLegacyEpicSnapshot(stream, `room-${epicId}`);
  return handle;
}

export function mountEpicSession(handle: OpenedStoreForTest): void {
  __getOpenEpicRegistryForTests().acquire(handle.epicId, () => handle);
}

/** The registry's own in-place swap of a mounted session. */
export function replaceMountedEpicSession(
  outgoing: OpenedStoreForTest,
  successor: OpenedStoreForTest,
): void {
  const registry = __getOpenEpicRegistryForTests();
  const replaced = registry.replaceMounted(
    outgoing.epicId,
    outgoing,
    successor,
    {
      hostStamp: outgoing.hostId,
      ownerIdentityKey: "owner-1",
      editsTransferredToReplacement: false,
    },
  );
  if (!replaced || registry.peek(outgoing.epicId) !== successor) {
    throw new Error("expected the successor to be mounted");
  }
}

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
