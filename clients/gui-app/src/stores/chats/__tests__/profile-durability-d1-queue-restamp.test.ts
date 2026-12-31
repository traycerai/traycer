import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatQueuedManagedCommandItem,
  ChatQueuedPromptItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * This probes the actual restamp funnel wired to a composer settings change:
 * `handleComposerSettingsChange` (use-chat-queue-actions.ts) always calls
 * `chatActions.restampQueuedItemSettings(settings, excludeQueueItemId)` on
 * every settings emit, including a pure profile switch. The store action
 * gates restamping on chatRunSettingsEqual, which must notice a profile
 * change even when the harness and model stay the same.
 */

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const OWNER_ID = "owner-1";

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
};

const PROFILE_A_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet-4.5",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: "profile-a",
};

// Same harness/model/permission/reasoning/tier/agentMode as PROFILE_A_SETTINGS
// - only `profileId` differs. This is the common "switch to another
// subscription on the same harness" case a rate-limit switch prompt drives.
const PROFILE_B_SETTINGS: ChatRunSettings = {
  ...PROFILE_A_SETTINGS,
  profileId: "profile-b",
};

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  callbacks(): ChatStreamCallbacks;
}

function createHarness(): Harness {
  const sent: ChatSubscribeClientFrame[] = [];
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
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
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

function emitSnapshot(harness: Harness): void {
  harness.callbacks().onConnectionStatus("open", null, null, null);
  harness.callbacks().onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: {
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
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

function queuedItem(
  queueItemId: string,
  settings: ChatRunSettings,
): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId,
    messageId: `m-${queueItemId}`,
    message: {
      kind: "user" as const,
      content: CONTENT,
      browserAnnotations: [],
    },
    sender: { type: "user" as const, userId: OWNER_ID },
    settings,
    accountContext: { type: "PERSONAL" as const },
    sentFromHostId: null,
    delivery: "next_turn" as const,
    status: "pending" as const,
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function managedCommandItem(queueItemId: string): ChatQueuedManagedCommandItem {
  return {
    kind: "managed-command",
    queueItemId,
    commandId: `${queueItemId}-command`,
    hostId: null,
    description: "bun test --watch",
    monitoring: true,
    delivery: "next_turn" as const,
    targetTurnId: null,
    status: "pending" as const,
    createdAt: 1,
    updatedAt: 1,
  };
}

describe("D1: queued messages + profile switch (restamp path)", () => {
  it("a same-harness/same-model profile-only switch restamps an already-queued message to the new profile", () => {
    const harness = createHarness();
    emitSnapshot(harness);

    harness.callbacks().onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      queue: {
        status: "running",
        items: [queuedItem("queue-1", PROFILE_A_SETTINGS)],
      },
    });

    harness.handle.store
      .getState()
      .restampQueuedItemSettings(PROFILE_B_SETTINGS, null);

    expect(harness.sent).toHaveLength(1);
    const frame = harness.sent[0];
    if (frame.kind !== "queueSettingsRestamp") {
      throw new Error("Expected queueSettingsRestamp frame");
    }
    expect(frame.settings.profileId).toBe("profile-b");
  });

  it("a no-op re-commit of the SAME profile still sends nothing (chatRunSettingsEqual correctly reports equal)", () => {
    const harness = createHarness();
    emitSnapshot(harness);

    harness.callbacks().onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      queue: {
        status: "running",
        items: [queuedItem("queue-1", PROFILE_A_SETTINGS)],
      },
    });

    harness.handle.store
      .getState()
      .restampQueuedItemSettings(PROFILE_A_SETTINGS, null);

    expect(harness.sent).toHaveLength(0);
  });

  it("control: a harness/model change on top of the same profile DOES restamp (chatRunSettingsEqual still catches non-profile fields)", () => {
    const harness = createHarness();
    emitSnapshot(harness);

    harness.callbacks().onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      queue: {
        status: "running",
        items: [queuedItem("queue-1", PROFILE_A_SETTINGS)],
      },
    });

    const differentModelSameProfile: ChatRunSettings = {
      ...PROFILE_A_SETTINGS,
      model: "opus-4",
    };
    harness.handle.store
      .getState()
      .restampQueuedItemSettings(differentModelSameProfile, null);

    expect(harness.sent).toHaveLength(1);
    const frame = harness.sent[0];
    if (frame.kind !== "queueSettingsRestamp") {
      throw new Error("Expected queueSettingsRestamp frame");
    }
    expect(frame.settings.profileId).toBe("profile-a");
  });

  it("a queue holding only a managed-command item sends no restamp frame at all", () => {
    const harness = createHarness();
    emitSnapshot(harness);

    harness.callbacks().onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      queue: {
        status: "running",
        items: [managedCommandItem("queue-managed")],
      },
    });

    harness.handle.store
      .getState()
      .restampQueuedItemSettings(PROFILE_B_SETTINGS, null);

    // A managed-command chip carries no settings stamp - it dispatches on the
    // chat's settings at delivery time - so a profile switch has nothing to
    // restamp and must not wake the wire.
    expect(harness.sent).toHaveLength(0);
  });

  it("restamps a stale prompt sibling without counting the managed-command item", () => {
    const harness = createHarness();
    emitSnapshot(harness);

    harness.callbacks().onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      queue: {
        status: "running",
        items: [
          managedCommandItem("queue-managed"),
          queuedItem("queue-1", PROFILE_A_SETTINGS),
        ],
      },
    });

    harness.handle.store
      .getState()
      .restampQueuedItemSettings(PROFILE_B_SETTINGS, null);

    // The prompt sibling alone trips the gate; the frame is all-or-nothing per
    // `excludeQueueItemId`, so the chip is never named in it either.
    expect(harness.sent).toHaveLength(1);
    const frame = harness.sent[0];
    if (frame.kind !== "queueSettingsRestamp") {
      throw new Error("Expected queueSettingsRestamp frame");
    }
    expect(frame.settings.profileId).toBe("profile-b");
    expect(frame.excludeQueueItemId).toBeNull();
  });

  it("documents the mixed-queue contract: the GUI has no per-item scoping, only excludeQueueItemId - a profile-only item now trips the gate on its own, and a sibling with an unrelated field change rides along in the SAME frame", () => {
    const harness = createHarness();
    emitSnapshot(harness);

    harness.callbacks().onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      queue: {
        status: "running",
        items: [
          // Only profileId differs.
          queuedItem("queue-profile-only", PROFILE_A_SETTINGS),
          // Also differs in model, so it independently trips the check too.
          queuedItem("queue-model-stale", {
            ...PROFILE_A_SETTINGS,
            model: "opus-4",
          }),
        ],
      },
    });

    harness.handle.store
      .getState()
      .restampQueuedItemSettings(PROFILE_B_SETTINGS, null);

    // One frame carries the full settings for the queue, scoped only by
    // excludeQueueItemId.
    expect(harness.sent).toHaveLength(1);
    const frame = harness.sent[0];
    if (frame.kind !== "queueSettingsRestamp") {
      throw new Error("Expected queueSettingsRestamp frame");
    }
    expect(frame.settings).toEqual(PROFILE_B_SETTINGS);
    expect(frame.excludeQueueItemId).toBeNull();
  });
});
