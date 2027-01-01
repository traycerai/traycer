import { describe, expect, it } from "vitest";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { NO_TRANSCRIPT_BASELINE } from "@/stores/chats/chat-announcements";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * `connectionEpoch` - the closure generation counter mirrored into state so
 * it is SUBSCRIBABLE (`ChatSessionState.connectionEpoch`), and its partner
 * `transcriptBaselineEpoch`.
 */

const EPIC_ID = "epic-epoch";
const CHAT_ID = "chat-epoch";
const OWNER_ID = "owner-epoch";

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  readonly factoryCalls: number;
  callbacks(): ChatStreamCallbacks;
}

function createHarness(): Harness {
  let callbacks: ChatStreamCallbacks | null = null;
  let factoryCalls = 0;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-a",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      factoryCalls += 1;
      callbacks = nextCallbacks;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    get factoryCalls() {
      return factoryCalls;
    },
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

function emptyChat(): Chat {
  return {
    id: CHAT_ID,
    parentId: null,
    userId: OWNER_ID,
    hostId: "test-host",
    title: "Host Chat",
    createdAt: 1,
    updatedAt: 1,
    isTitleEditedByUser: false,
    settings: null,
    activeSessionChain: null,
    claudePendingWakes: [],
    messages: [],
    events: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
}

function emitSnapshot(callbacks: ChatStreamCallbacks): void {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: emptyChat(),
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      pendingFallback: undefined,
      pendingReturn: undefined,
      lastFallbackOutcome: undefined,
    },
  });
}

describe("chat-session-store connectionEpoch", () => {
  it("is UNEQUAL to transcriptBaselineEpoch at cold mount (-1 vs 0), and equal once a snapshot seats", () => {
    const harness = createHarness();
    try {
      // Equal epochs at cold mount would look like a warm remount.
      expect(NO_TRANSCRIPT_BASELINE).toBe(-1);
      const cold = harness.handle.store.getState();
      expect(cold.transcriptBaselineEpoch).toBe(NO_TRANSCRIPT_BASELINE);
      expect(cold.connectionEpoch).toBe(0);

      emitSnapshot(harness.callbacks());
      const seated = harness.handle.store.getState();
      expect(seated.transcriptBaselineEpoch).toBe(seated.connectionEpoch);
    } finally {
      harness.handle.dispose();
    }
  });

  it("increments on reconnecting AND on closed, each visible in state", () => {
    const harness = createHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks);
      const afterSnapshot = harness.handle.store.getState().connectionEpoch;

      callbacks.onConnectionStatus("reconnecting", null, null, null);
      expect(harness.handle.store.getState().connectionEpoch).toBe(
        afterSnapshot + 1,
      );

      callbacks.onConnectionStatus("closed", null, null, null);
      // Closing bumps the epoch even after a reconnecting event.
      expect(harness.handle.store.getState().connectionEpoch).toBe(
        afterSnapshot + 2,
      );

      callbacks.onConnectionStatus("open", null, null, null);
      expect(harness.handle.store.getState().connectionEpoch).toBe(
        afterSnapshot + 2,
      );
    } finally {
      harness.handle.dispose();
    }
  });

  it("a held reconnecting keeps the epoch and a continued open does not move it; a null reconnect after held still bumps", () => {
    const harness = createHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks);
      const seated = harness.handle.store.getState();

      // Held: the host keeps the subscription and its frames continue, so
      // the frames stamped in this epoch are still answerable.
      callbacks.onConnectionStatus("reconnecting", null, null, "held");
      expect(harness.handle.store.getState().connectionEpoch).toBe(
        seated.connectionEpoch,
      );
      expect(harness.handle.store.getState().connectionStatus).toBe(
        "reconnecting",
      );

      callbacks.onConnectionStatus("open", null, null, "continued");
      const continued = harness.handle.store.getState();
      expect(continued.connectionEpoch).toBe(seated.connectionEpoch);
      expect(continued.connectionStatus).toBe("open");
      expect(continued.transcriptBaselineEpoch).toBe(
        seated.transcriptBaselineEpoch,
      );

      // The hold ending is an ordinary reconnect.
      callbacks.onConnectionStatus("reconnecting", null, null, "held");
      callbacks.onConnectionStatus("reconnecting", null, null, null);
      expect(harness.handle.store.getState().connectionEpoch).toBe(
        seated.connectionEpoch + 1,
      );
    } finally {
      harness.handle.dispose();
    }
  });

  it("increments on a stream-client replacement (retry), and the mirror is what a subscriber actually observes", () => {
    const harness = createHarness();
    try {
      emitSnapshot(harness.callbacks());
      const before = harness.handle.store.getState().connectionEpoch;
      expect(harness.factoryCalls).toBe(1);

      const observed: number[] = [];
      const unsubscribe = harness.handle.store.subscribe((state) => {
        observed.push(state.connectionEpoch);
      });
      try {
        harness.handle.store.getState().retry();
      } finally {
        unsubscribe();
      }

      expect(harness.factoryCalls).toBe(2);
      // Replacement suppresses the old client's closed event, so the
      // store must bump the epoch itself.
      expect(harness.handle.store.getState().connectionEpoch).toBe(before + 1);
      // Subscribers must observe the transition.
      expect(observed).toContain(before + 1);
    } finally {
      harness.handle.dispose();
    }
  });
});

/**
 * A status that settles INSIDE `streamClientFactory`, i.e. inside the store's
 * own zustand initializer, before `create()` has returned and bound `store`.
 *
 * Not hypothetical and not test-only: `LogicalStream.onStatusChange`
 * (`protocol/src/host-transport/remote/logical-stream.ts`) REPLAYS a terminal
 * `closed` synchronously to a handler installed after the transition, and
 * installing one after the transition is exactly what `ChatStreamClient`'s
 * constructor does. So a REMOTE chat dialled against an already-closed logical
 * stream reaches the store's status handler from construction.
 *
 * Defer until the store exists. A caller close writes the epoch, while a
 * non-retryable fatal close first reads activeTurn for notification.
 * Either access during initialization can abort construction.
 */
describe("chat-session-store - a connection status that settles during construction", () => {
  function createWithSynchronousClose(
    reason: StreamCloseReason,
  ): ChatSessionStoreHandle {
    return createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: "host-a",
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      userId: OWNER_ID,
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
        nextCallbacks.onConnectionStatus("closed", reason, null, null);
        return {
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => false,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        };
      },
    });
  }

  it("THE REDDENING ONE - a caller close replayed inside the factory still builds a store", async () => {
    const handle = createWithSynchronousClose({ kind: "caller" });
    try {
      // The status waits one microtask for initialization to finish.
      expect(handle.store.getState().connectionStatus).toBe("connecting");

      await Promise.resolve();

      expect(handle.store.getState().connectionStatus).toBe("closed");
      expect(handle.store.getState().connectionEpoch).toBe(1);
    } finally {
      handle.dispose();
    }
  });

  it("a non-retryable fatal close replayed inside the factory still builds a store", async () => {
    const handle = createWithSynchronousClose({
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code: "CLIENT_CLOSED",
        reason: "stream client was already closed",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    try {
      await Promise.resolve();

      const settled = handle.store.getState();
      expect(settled.connectionStatus).toBe("closed");
      // Preserve the reason so the tile can explain the closure.
      expect(settled.fatalClose?.code).toBe("CLIENT_CLOSED");
    } finally {
      handle.dispose();
    }
  });
});
