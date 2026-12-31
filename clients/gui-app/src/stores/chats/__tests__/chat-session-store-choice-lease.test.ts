import { describe, expect, it } from "vitest";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { PendingFallback } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
  type ChatStreamClientHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import {
  FAILED_CLAUDE_TUPLE,
  TARGET_CODEX_TUPLE,
  pendingFallback,
} from "@/components/chat/fallback/__tests__/fallback-fixtures";

// Derive the frame from sendAction. It accepts a wider union than the
// store's private type for the frames it constructs.
type ChatOwnerActionFrame = Parameters<ChatStreamClientHandle["sendAction"]>[0];

const EPIC_ID = "epic-choice-lease";
const CHAT_ID = "chat-choice-lease";
const OWNER_ID = "owner-choice-lease";
const TRAVERSAL_ID = "traversal-choice-lease";

function fallbackDto(input: {
  readonly state: PendingFallback["state"];
  readonly revision: number;
}): PendingFallback {
  return pendingFallback({
    state: input.state,
    reason: "rate_limit",
    failedTuple: FAILED_CLAUDE_TUPLE,
    targetTuple: TARGET_CODEX_TUPLE,
    impendingAction: null,
    deadline: input.state === "hold" ? 1_700_000_012_000 : null,
    attempt: 1,
    maxAttempts: 3,
    queuedItemsMoving: 2,
    siblingSwitching: 1,
    traversalId: TRAVERSAL_ID,
    revision: input.revision,
  });
}

// The countdown is running and no menu has requested a hold.
const HOLD = fallbackDto({ state: "hold", revision: 4 });
// Reopening during the freeze must accept choosing.
const CHOOSING = fallbackDto({ state: "choosing", revision: 5 });
// Switching ends the lease.
const SWITCHING = fallbackDto({ state: "switching", revision: 6 });

/** Capture transport frames in send order to check token ownership. */
interface LeaseHarness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatOwnerActionFrame[];
  callbacks(): ChatStreamCallbacks;
}

function createLeaseHarness(): LeaseHarness {
  let callbacks: ChatStreamCallbacks | null = null;
  const sent: ChatOwnerActionFrame[] = [];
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
        sendAction: (frame) => {
          sent.push(frame);
        },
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
    sent,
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

function emitSnapshot(
  callbacks: ChatStreamCallbacks,
  pending: PendingFallback | undefined,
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
      pendingFallback: pending,
      pendingReturn: undefined,
    },
  });
}

function emitTurnState(
  callbacks: ChatStreamCallbacks,
  pending: PendingFallback | undefined,
): void {
  callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "idle",
    activeTurn: null,
    pendingFallback: pending,
    pendingReturn: undefined,
  });
}

interface AckInput {
  readonly clientActionId: string;
  readonly status: "accepted" | "rejected";
  readonly token: string | null;
}

function emitActionAck(callbacks: ChatStreamCallbacks, input: AckInput): void {
  callbacks.onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId: input.clientActionId,
    action: "fallback.holdForChoice",
    status: input.status,
    reason: input.status === "rejected" ? "traversal_advanced" : null,
    code: input.status === "rejected" ? "traversal_advanced" : null,
    backgroundStopTaskIds: [],
    token: input.token,
  });
}

function holdFrames(sent: ChatOwnerActionFrame[]): ChatOwnerActionFrame[] {
  return sent.filter((frame) => frame.kind === "fallback.holdForChoice");
}

function releaseFrames(sent: ChatOwnerActionFrame[]): ChatOwnerActionFrame[] {
  return sent.filter((frame) => frame.kind === "fallback.releaseChoice");
}

// Check length before indexing because missing elements are unchecked.
// Narrow the returned union by kind before reading a frame-specific field.

describe("chat-session-store fallbackChoiceLease", () => {
  it("releases the eventual token when the menu closes before the hold ack", () => {
    const harness = createLeaseHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks, HOLD);

      const clientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);
      expect(clientActionId).not.toBeNull();
      if (clientActionId === null) throw new Error("unreachable");

      harness.handle.store.getState().fallbackReleaseChoice();
      // Keep the lease until the ack supplies the token to release.
      expect(releaseFrames(harness.sent)).toHaveLength(0);
      expect(
        harness.handle.store.getState().fallbackChoiceLease,
      ).not.toBeNull();

      emitActionAck(callbacks, {
        clientActionId,
        status: "accepted",
        token: "tok-1",
      });

      expect(releaseFrames(harness.sent)).toHaveLength(1);
      const release = releaseFrames(harness.sent)[0];
      if (release.kind !== "fallback.releaseChoice") {
        throw new Error("expected a release frame");
      }
      expect(release.token).toBe("tok-1");
      expect(release.traversalId).toBe(TRAVERSAL_ID);
      expect(harness.handle.store.getState().fallbackChoiceLease).toBeNull();
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps a pending lease across a same-connection snapshot and releases it on the later ack", () => {
    const harness = createLeaseHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks, HOLD);

      const clientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);
      if (clientActionId === null) throw new Error("expected a clientActionId");

      // On the same connection and traversal, choosing preserves the lease.
      emitSnapshot(callbacks, CHOOSING);
      expect(
        harness.handle.store.getState().fallbackChoiceLease,
      ).not.toBeNull();

      harness.handle.store.getState().fallbackReleaseChoice();
      expect(releaseFrames(harness.sent)).toHaveLength(0);

      emitActionAck(callbacks, {
        clientActionId,
        status: "accepted",
        token: "tok-2",
      });

      expect(releaseFrames(harness.sent)).toHaveLength(1);
      const release = releaseFrames(harness.sent)[0];
      if (release.kind !== "fallback.releaseChoice") {
        throw new Error("expected a release frame");
      }
      expect(release.token).toBe("tok-2");
    } finally {
      harness.handle.dispose();
    }
  });

  it("keeps a held lease across a same-connection snapshot and releases its token on close", () => {
    const harness = createLeaseHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks, HOLD);

      const clientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);
      if (clientActionId === null) throw new Error("expected a clientActionId");

      emitActionAck(callbacks, {
        clientActionId,
        status: "accepted",
        token: "tok-3",
      });
      expect(harness.handle.store.getState().fallbackChoiceLease?.status).toBe(
        "held",
      );

      emitSnapshot(callbacks, CHOOSING);
      expect(harness.handle.store.getState().fallbackChoiceLease?.token).toBe(
        "tok-3",
      );

      harness.handle.store.getState().fallbackReleaseChoice();

      expect(releaseFrames(harness.sent)).toHaveLength(1);
      const release = releaseFrames(harness.sent)[0];
      if (release.kind !== "fallback.releaseChoice") {
        throw new Error("expected a release frame");
      }
      expect(release.token).toBe("tok-3");
      expect(harness.handle.store.getState().fallbackChoiceLease).toBeNull();
    } finally {
      harness.handle.dispose();
    }
  });

  it("reopening during a pending release reuses the in-flight hold instead of minting a second one", () => {
    const harness = createLeaseHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks, HOLD);

      const firstClientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);
      if (firstClientActionId === null) {
        throw new Error("expected a clientActionId");
      }

      // Close before the ack lands.
      harness.handle.store.getState().fallbackReleaseChoice();
      expect(
        harness.handle.store.getState().fallbackChoiceLease?.releaseRequested,
      ).toBe(true);

      // The DTO moves to `choosing` - the host already took the freeze.
      emitSnapshot(callbacks, CHOOSING);

      const reopenClientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);

      // Rejecting a reopen in choosing stalls the menu. Reuse the in-flight
      // request so a second hold cannot orphan the first token.
      expect(reopenClientActionId).toBe(firstClientActionId);
      expect(holdFrames(harness.sent)).toHaveLength(1);
      expect(
        harness.handle.store.getState().fallbackChoiceLease?.releaseRequested,
      ).toBe(false);

      emitActionAck(callbacks, {
        clientActionId: firstClientActionId,
        status: "accepted",
        token: "tok-4",
      });

      // The menu wants the hold again - the ack must NOT trigger a release
      // now that the reopen withdrew the obligation.
      expect(releaseFrames(harness.sent)).toHaveLength(0);
      expect(harness.handle.store.getState().fallbackChoiceLease?.status).toBe(
        "held",
      );
      expect(harness.handle.store.getState().fallbackChoiceLease?.token).toBe(
        "tok-4",
      );
    } finally {
      harness.handle.dispose();
    }
  });

  it("drops the lease when the connection epoch moves and sends no release", () => {
    const harness = createLeaseHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks, HOLD);

      const clientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);
      if (clientActionId === null) throw new Error("expected a clientActionId");

      emitActionAck(callbacks, {
        clientActionId,
        status: "accepted",
        token: "tok-5",
      });
      expect(harness.handle.store.getState().fallbackChoiceLease?.status).toBe(
        "held",
      );

      callbacks.onConnectionStatus("reconnecting", null, null, null);
      emitSnapshot(callbacks, CHOOSING);

      // A new connection invalidates the lease even on the same traversal.
      expect(harness.handle.store.getState().fallbackChoiceLease).toBeNull();

      harness.handle.store.getState().fallbackReleaseChoice();
      expect(releaseFrames(harness.sent)).toHaveLength(0);
    } finally {
      harness.handle.dispose();
    }
  });

  it("clears the lease when the traversal settles through turnStateChanged", () => {
    const harness = createLeaseHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks, HOLD);

      const clientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);
      if (clientActionId === null) throw new Error("expected a clientActionId");
      emitActionAck(callbacks, {
        clientActionId,
        status: "accepted",
        token: "tok-6",
      });

      emitTurnState(callbacks, undefined);

      expect(harness.handle.store.getState().fallbackChoiceLease).toBeNull();
    } finally {
      harness.handle.dispose();
    }
  });

  it("clears the lease when turnStateChanged reports the traversal has moved past the window", () => {
    const harness = createLeaseHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks, HOLD);

      const clientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);
      if (clientActionId === null) throw new Error("expected a clientActionId");
      emitActionAck(callbacks, {
        clientActionId,
        status: "accepted",
        token: "tok-7",
      });

      emitTurnState(callbacks, SWITCHING);

      expect(harness.handle.store.getState().fallbackChoiceLease).toBeNull();
    } finally {
      harness.handle.dispose();
    }
  });

  it("sends no release frame for a refused hold", () => {
    const harness = createLeaseHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks, HOLD);

      const clientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);
      if (clientActionId === null) throw new Error("expected a clientActionId");

      emitActionAck(callbacks, {
        clientActionId,
        status: "rejected",
        token: null,
      });
      expect(harness.handle.store.getState().fallbackChoiceLease?.status).toBe(
        "refused",
      );

      harness.handle.store.getState().fallbackReleaseChoice();

      // A refused lease has no token to send.
      expect(releaseFrames(harness.sent)).toHaveLength(0);
      expect(harness.handle.store.getState().fallbackChoiceLease).toBeNull();
    } finally {
      harness.handle.dispose();
    }
  });

  it("sends no release frame when the menu closes before a rejected ack arrives", () => {
    const harness = createLeaseHarness();
    try {
      const callbacks = harness.callbacks();
      emitSnapshot(callbacks, HOLD);

      const clientActionId = harness.handle.store
        .getState()
        .fallbackHoldForChoice(TRAVERSAL_ID);
      if (clientActionId === null) throw new Error("expected a clientActionId");

      harness.handle.store.getState().fallbackReleaseChoice();
      expect(
        harness.handle.store.getState().fallbackChoiceLease?.releaseRequested,
      ).toBe(true);

      emitActionAck(callbacks, {
        clientActionId,
        status: "rejected",
        token: null,
      });

      // Refusal after close clears the slot without sending a release.
      expect(harness.handle.store.getState().fallbackChoiceLease).toBeNull();
      expect(releaseFrames(harness.sent)).toHaveLength(0);
    } finally {
      harness.handle.dispose();
    }
  });
});
