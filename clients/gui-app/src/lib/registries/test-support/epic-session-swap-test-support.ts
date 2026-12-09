/**
 * Real epic sessions that a test mounts and then swaps in place, as a re-point
 * of an open task does. A consumer that keeps the handle it first read is left
 * on the outgoing session.
 */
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

export { chatListRow } from "@/lib/registries/test-support/record-list-rows";

/** A session whose snapshot has landed and holds no records. Not yet mounted. */
export function openLoadedEpicSession(epicId: string): OpenedStoreForTest {
  return openLoadedEpicSessionAtHost(epicId, "test-host");
}

/** `openLoadedEpicSession`, served by the computer `hostId`. */
export function openLoadedEpicSessionAtHost(
  epicId: string,
  hostId: string,
): OpenedStoreForTest {
  return openLoadedEpicSessionOf(epicId, hostId, null);
}

/** `openLoadedEpicSession`, opened for the account `userId`. */
export function openLoadedEpicSessionOf(
  epicId: string,
  hostId: string,
  userId: string | null,
): OpenedStoreForTest {
  const streams: ControlledTestEpicStream[] = [];
  const handle = openStoreForTestAtHost(
    loadedSessionOptions(epicId, streams, userId),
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
    loadedSessionOptions(epicId, streams, null),
  );
  deliverFirstSnapshot(epicId, streams);
  await handle.flush();
  return handle;
}

function loadedSessionOptions(
  epicId: string,
  streams: ControlledTestEpicStream[],
  userId: string | null,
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
    userId,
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
