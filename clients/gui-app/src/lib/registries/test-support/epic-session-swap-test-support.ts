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
  openStoreForTestWithQueuedBridge,
  type OpenedStoreForTest,
  type OpenStoreForTestOptions,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ReplacedHandleDisposition } from "@/stores/epics/open-epic/session-registry";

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
  const handle = openStoreForTestAtHost(
    loadedSessionOptions(epicId, streams),
    hostId,
  );
  deliverFirstSnapshot(epicId, streams);
  return handle;
}

/**
 * `openLoadedEpicSession` over a QUEUED bridge: a command main sends, and the
 * projection the worker publishes back, move only on `flush()`.
 */
export async function openLoadedQueuedEpicSession(
  epicId: string,
): Promise<OpenedStoreForTest> {
  const streams: ControlledTestEpicStream[] = [];
  const handle = openStoreForTestWithQueuedBridge(
    loadedSessionOptions(epicId, streams),
  );
  deliverFirstSnapshot(epicId, streams);
  await handle.flush();
  return handle;
}

function loadedSessionOptions(
  epicId: string,
  streams: ControlledTestEpicStream[],
): OpenStoreForTestOptions {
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
  return {
    epicId,
    userId: null,
    factories: { streamClientFactory, laneSelection: null },
    writeCommand: null,
  };
}

function deliverFirstSnapshot(
  epicId: string,
  streams: readonly ControlledTestEpicStream[],
): void {
  const stream = streams.at(0);
  if (stream === undefined) throw new Error("stream factory not invoked");
  deliverTestLegacyEpicSnapshot(stream, `room-${epicId}`);
}

export function mountEpicSession(handle: OpenedStoreForTest): void {
  __getOpenEpicRegistryForTests().acquire(handle.epicId, () => handle);
}

/** The registry's own in-place swap of a mounted session. */
export function replaceMountedEpicSession(
  outgoing: OpenedStoreForTest,
  successor: OpenedStoreForTest,
): void {
  replaceMountedWith(outgoing, successor, swapDisposition(outgoing));
}

/**
 * The swap the session controller makes when the outgoing session holds a
 * pending chat creation: read the creations from its worker, then swap with
 * that read. Over a queued bridge the read moves only when the caller flushes
 * the outgoing session, so a test can interleave inputs with it.
 */
export async function replaceMountedEpicSessionCarryingChats(
  outgoing: OpenedStoreForTest,
  successor: OpenedStoreForTest,
): Promise<void> {
  const read = await outgoing.store.getState().readPendingChatCreations();
  replaceMountedWith(outgoing, successor, {
    ...swapDisposition(outgoing),
    ...(read === null ? {} : { pendingChatCreations: read }),
  });
}

function swapDisposition(
  outgoing: OpenedStoreForTest,
): ReplacedHandleDisposition {
  return {
    hostStamp: outgoing.hostId,
    ownerIdentityKey: "owner-1",
    editsTransferredToReplacement: false,
  };
}

function replaceMountedWith(
  outgoing: OpenedStoreForTest,
  successor: OpenedStoreForTest,
  disposition: ReplacedHandleDisposition,
): void {
  const registry = __getOpenEpicRegistryForTests();
  const replaced = registry.replaceMounted(
    outgoing.epicId,
    outgoing,
    successor,
    disposition,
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
