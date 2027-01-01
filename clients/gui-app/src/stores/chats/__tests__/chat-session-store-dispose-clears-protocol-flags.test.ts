import { describe, expect, it } from "vitest";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * Disposal retires the stream guard before closing the client, suppressing
 * the callback that recomputes capabilities. Clear them as retry does so
 * tiles cannot steer, send by hash or retry delivery on a dead stream.
 */

const EPIC_ID = "epic-dispose-flags";
const CHAT_ID = "chat-dispose-flags";
const OWNER_ID = "owner-dispose-flags";

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  callbacks(): ChatStreamCallbacks;
}

function createHarness(): Harness {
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
        draftBlobBridgeSupported: () => true,
        interviewSettlementActionsProtocolSupported: () => true,
        autoPermissionModeProtocolSupported: () => true,
        ultracodeProtocolSupported: () => true,
        queuePauseReasonProtocolSupported: () => true,
        queuedWorktreeIntentProtocolSupported: () => true,
        requestsProtocolSupported: () => true,
        deferredTriggerProtocolSupported: () => true,
        historyFactProtocolSupported: () => true,
        spokenSendProtocolSupported: () => true,
        editCommentsProtocolSupported: () => true,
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

/** Discover flags by suffix so new capabilities get both teardown checks. */
function capabilityFlags(
  state: ChatSessionState,
): Record<string, boolean | null> {
  // Spread into an index-signature local first. `Object.entries` on a declared
  // interface yields `any` values, which the lint rightly refuses; through this
  // local every value reads as `unknown` and is narrowed below.
  const record: Record<string, unknown> = { ...state };
  const flags: Record<string, boolean | null> = {};
  for (const key of Object.keys(record)) {
    if (!/Supported$/.test(key)) continue;
    const value = record[key];
    if (typeof value !== "boolean" && value !== null) continue;
    flags[key] = value;
  }
  return flags;
}

describe("chat session store - dispose clears every per-stream capability flag", () => {
  it("leaves no capability advertised after dispose", () => {
    const harness = createHarness();
    harness.callbacks().onConnectionStatus("open", null, null, null);

    const open = capabilityFlags(harness.handle.store.getState());
    expect(Object.keys(open).length).toBeGreaterThanOrEqual(4);
    expect(Object.values(open).every((value) => value === true)).toBe(true);

    harness.handle.dispose();

    // Nothing still reads as advertised. `false` and `null` are both retired -
    // the auto flag's `null` means "cannot say", which is what a disposed store
    // is - so the assertion is that no capability remains TRUE.
    const closed = capabilityFlags(harness.handle.store.getState());
    expect(Object.keys(closed)).toEqual(Object.keys(open));
    expect(
      Object.entries(closed).filter(([, value]) => value === true),
    ).toEqual([]);
  });

  it("agrees with retry(), flag for flag, whatever the set is", () => {
    const harness = createHarness();
    harness.callbacks().onConnectionStatus("open", null, null, null);
    harness.handle.store.getState().retry();
    const afterRetry = capabilityFlags(harness.handle.store.getState());

    harness.callbacks().onConnectionStatus("open", null, null, null);
    harness.handle.dispose();

    expect(capabilityFlags(harness.handle.store.getState())).toEqual(
      afterRetry,
    );
  });

  it("remembers whether spoken messages were taken across a lost connection, not across a close for good", () => {
    const harness = createHarness();
    const { store } = harness.handle;
    harness.callbacks().onConnectionStatus("open", null, null, null);

    harness.callbacks().onConnectionStatus("reconnecting", null, null, null);
    store.getState().retryKeepingTranscript();
    expect(store.getState().spokenSendProtocolSupported).toBe(true);

    harness.callbacks().onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "UNAUTHORIZED",
          retryable: false,
          reason: "signed out",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
    expect(store.getState().fatalClose).not.toBeNull();
    store.getState().retryKeepingTranscript();
    expect(store.getState().fatalClose).toBeNull();
    expect(store.getState().spokenSendProtocolSupported).toBeNull();
  });
});
