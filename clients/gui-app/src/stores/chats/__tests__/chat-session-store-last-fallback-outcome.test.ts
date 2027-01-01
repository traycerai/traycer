import { describe, expect, it } from "vitest";
import type { Chat, Message } from "@traycer/protocol/persistence/epic/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { LastFallbackOutcome } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatLoadRangeRequest,
  ChatTranscriptDerived,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { isTailHydrated } from "@/stores/chats/transcript-window";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * The store assigns `lastFallbackOutcome` as a whole object and reads no
 * fields from it, so these tests check reference identity and clearing rather
 * than pinning wire field names.
 */

const EPIC_ID = "epic-outcome";
const CHAT_ID = "chat-outcome";
const OWNER_ID = "owner-outcome";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

function outcome(input: {
  readonly blockId: string;
  readonly kind: LastFallbackOutcome["kind"];
  readonly sequence: number;
}): LastFallbackOutcome {
  return {
    blockId: input.blockId,
    assistantMessageId: `assistant-${input.blockId}`,
    kind: input.kind,
    title: `Outcome ${input.blockId}`,
    message: null,
    details: [],
    sequence: input.sequence,
  };
}

const OUTCOME_A = outcome({ blockId: "block-a", kind: "applied", sequence: 1 });
const OUTCOME_B = outcome({ blockId: "block-b", kind: "settled", sequence: 2 });

function userMessage(messageId: string, timestamp: number): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: { kind: "user", content: CONTENT, browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

interface LegacyHarness {
  readonly handle: ChatSessionStoreHandle;
  callbacks(): ChatStreamCallbacks;
}

function createLegacyHarness(): LegacyHarness {
  let callbacks: ChatStreamCallbacks | null = null;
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
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

interface WindowedHarness {
  readonly handle: ChatSessionStoreHandle;
  readonly rangeRequests: ChatLoadRangeRequest[];
  callbacks(): ChatStreamCallbacks;
  lastRangeRequestId(): string;
}

function createWindowedHarness(): WindowedHarness {
  const rangeRequests: ChatLoadRangeRequest[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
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
      callbacks = nextCallbacks;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: (request) => {
          rangeRequests.push(request);
        },
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    rangeRequests,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
    lastRangeRequestId: () => {
      const last = rangeRequests.at(-1);
      if (last === undefined) throw new Error("Expected an outstanding range");
      return last.requestId;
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

function emitLegacySnapshot(
  callbacks: ChatStreamCallbacks,
  lastFallbackOutcome: LastFallbackOutcome | undefined,
): void {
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
      lastFallbackOutcome,
    },
  });
}

function emitTurnState(
  callbacks: ChatStreamCallbacks,
  lastFallbackOutcome: LastFallbackOutcome | undefined,
): void {
  callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "idle",
    activeTurn: null,
    pendingFallback: undefined,
    pendingReturn: undefined,
    lastFallbackOutcome,
  });
}

const WINDOWED_DERIVED: ChatTranscriptDerived = {
  latestAssistantUsage: null,
  pinnedTodo: null,
  pinnedTaskTodoItems: [],
  latestForkableAssistantMessageId: "assistant-9",
  restorableSetupInterruption: null,
  interviewAnswerability: [],
  latestAssistantAuthFailureTurnKey: null,
  setupCardWindows: [],
};

function deferredWindowedSnapshot(
  lastFallbackOutcome: LastFallbackOutcome | undefined,
): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: "host-a",
        title: "Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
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
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      // Unhydrated tail - `isTailHydrated` reads this false - so every case
      // below drives the DEFERRAL branch, not the ordinary fold.
      transcriptEpoch: 4,
      rowCount: 2,
      indexRevision: null,
      tail: { fromOrdinal: 2, messages: [], events: [] },
      derived: WINDOWED_DERIVED,
      pendingFallback: undefined,
      pendingReturn: undefined,
      lastFallbackOutcome,
    },
  };
}

function completeTail(harness: WindowedHarness): void {
  harness.callbacks().onRange({
    kind: "range",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    range: {
      requestId: harness.lastRangeRequestId(),
      epoch: 4,
      fromOrdinal: 0,
      rowIds: ["row-0", "row-1"],
      messages: [userMessage("m-0", 0), userMessage("m-1", 1)],
      events: [],
      rowContext: {},
      reachedStart: true,
      reachedEnd: true,
    },
  });
}

describe("chat-session-store lastFallbackOutcome D215", () => {
  it("sets an outcome through a legacy snapshot, and clears it back to undefined through one", () => {
    const harness = createLegacyHarness();
    try {
      const callbacks = harness.callbacks();
      emitLegacySnapshot(callbacks, OUTCOME_A);
      expect(harness.handle.store.getState().lastFallbackOutcome).toBe(
        OUTCOME_A,
      );

      emitLegacySnapshot(callbacks, undefined);
      // undefined clears the prior report on a fresh traversal. Both
      // settlement and cancellation carry outcomes of their own.
      expect(
        harness.handle.store.getState().lastFallbackOutcome,
      ).toBeUndefined();
    } finally {
      harness.handle.dispose();
    }
  });

  it("sets and clears an outcome through turnStateChanged", () => {
    const harness = createLegacyHarness();
    try {
      const callbacks = harness.callbacks();
      emitLegacySnapshot(callbacks, undefined);
      emitTurnState(callbacks, OUTCOME_A);
      expect(harness.handle.store.getState().lastFallbackOutcome).toBe(
        OUTCOME_A,
      );

      emitTurnState(callbacks, undefined);
      expect(
        harness.handle.store.getState().lastFallbackOutcome,
      ).toBeUndefined();
    } finally {
      harness.handle.dispose();
    }
  });

  it("seats an outcome-bearing windowed snapshot IMMEDIATELY, before the tail hydrates", () => {
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      callbacks.onWindowedSnapshot(deferredWindowedSnapshot(OUTCOME_A));

      expect(
        isTailHydrated(harness.handle.store.getState().transcriptWindow),
      ).toBe(false);

      // appendFallbackNoticeBlock publishes a snapshot. A follow-up
      // turnStateChanged is not guaranteed.
      // Apply the outcome immediately, before the tail hydrates.
      expect(harness.handle.store.getState().lastFallbackOutcome).toBe(
        OUTCOME_A,
      );
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps the SUPERSEDING outcome, not the held snapshot's original, once the tail hydrates", () => {
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      callbacks.onWindowedSnapshot(deferredWindowedSnapshot(OUTCOME_A));
      expect(harness.handle.store.getState().lastFallbackOutcome).toBe(
        OUTCOME_A,
      );

      // advanceDeferredSnapshotAux updates the held aux while deferred.
      emitTurnState(callbacks, OUTCOME_B);
      expect(harness.handle.store.getState().lastFallbackOutcome).toBe(
        OUTCOME_B,
      );

      completeTail(harness);

      expect(harness.handle.store.getState().lastFallbackOutcome).toBe(
        OUTCOME_B,
      );
    } finally {
      harness.handle.dispose();
    }
  });

  it("does not resurrect a superseded outcome on RE-ENTRY of the deferral branch", () => {
    const harness = createWindowedHarness();
    try {
      const callbacks = harness.callbacks();
      const snapshot = deferredWindowedSnapshot(OUTCOME_A);
      callbacks.onWindowedSnapshot(snapshot);
      expect(harness.handle.store.getState().lastFallbackOutcome).toBe(
        OUTCOME_A,
      );

      emitTurnState(callbacks, OUTCOME_B);

      // Send ordinal 0 only: with rowCount 2, isTailHydrated checks whether
      // ordinal 1 is covered (ignoring reachedEnd), so re-entry defers again
      // and must keep heldAux instead of re-reading the original snapshot.
      callbacks.onRange({
        kind: "range",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        range: {
          requestId: harness.lastRangeRequestId(),
          epoch: 4,
          fromOrdinal: 0,
          rowIds: ["row-0"],
          messages: [userMessage("m-0", 0)],
          events: [],
          rowContext: {},
          reachedStart: false,
          reachedEnd: false,
        },
      });

      // emitTurnState already updated live state to OUTCOME_B, so confirm
      // the range left the tail unhydrated. A full fold could also keep B.
      expect(
        isTailHydrated(harness.handle.store.getState().transcriptWindow),
      ).toBe(false);

      expect(harness.handle.store.getState().lastFallbackOutcome).toBe(
        OUTCOME_B,
      );

      completeTail(harness);
      expect(harness.handle.store.getState().lastFallbackOutcome).toBe(
        OUTCOME_B,
      );
    } finally {
      harness.handle.dispose();
    }
  });
});
