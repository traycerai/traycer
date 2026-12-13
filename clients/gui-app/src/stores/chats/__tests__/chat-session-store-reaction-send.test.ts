import { beforeEach, describe, expect, it } from "vitest";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * A send that is not the composer's (`restore: null`: a person's reaction)
 * neither reads, takes nor waits on the worktree pick staged for the
 * composer's next message, and carries no copy to hand back.
 */

const EPIC_ID = "epic-reaction-send";
const CHAT_ID = "chat-reaction-send";
const OWNER_ID = "owner-reaction-send";
const HOST_ID = "host-a";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const CONTENT = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "hello host" }] },
  ],
};

const SEEDED_MESSAGE: Message = {
  role: "user",
  messageId: "seeded-message",
  sender: { type: "user", userId: OWNER_ID },
  message: { kind: "user", content: CONTENT, browserAnnotations: [] },
  timestamp: 1,
  sessionAnchor: null,
};

interface Harness {
  readonly handle: ChatSessionStoreHandle;
  readonly sent: ChatSubscribeClientFrame[];
  readonly resnapshots: number[];
  readonly factoryCalls: number[];
  readonly wakes: number[];
  callbacks(): ChatStreamCallbacks;
}

function createHarness(): Harness {
  const sent: ChatSubscribeClientFrame[] = [];
  const resnapshots: number[] = [];
  const factoryCalls: number[] = [];
  const wakes: number[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: () => {
      wakes.push(wakes.length);
    },
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      factoryCalls.push(factoryCalls.length);
      return {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => {
          resnapshots.push(resnapshots.length);
        },
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    sent,
    resnapshots,
    factoryCalls,
    wakes,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

function emitSnapshot(harness: Harness): void {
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
        hostId: HOST_ID,
        title: "Host Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: SETTINGS,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [SEEDED_MESSAGE],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
        lastDeliveredRolesDigest: null,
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

const REACTION_CONTENT = personReactionContent({
  onMessageId: "record-1",
  onBlockId: "block-1",
  emoji: "👍",
});

function openHarness(): Harness {
  const next = createHarness();
  next.callbacks().onConnectionStatus("open", null, null, null);
  emitSnapshot(next);
  return next;
}

const PICK: WorktreeIntent = {
  entries: [
    {
      kind: "worktree",
      scripts: null,
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
      branch: {
        type: "new",
        name: "feat-staged",
        source: "main",
        carryUncommittedChanges: false,
      },
    },
  ],
};

const STAGING_KEY: WorktreeStagingKey = {
  surface: "owner",
  hostId: HOST_ID,
  epicId: EPIC_ID,
  ownerKind: "chat",
  ownerId: CHAT_ID,
};

function staged(): WorktreeIntent | undefined {
  return useWorktreeIntentStagingStore.getState().intentByKey[
    worktreeStagingKeyString(STAGING_KEY)
  ];
}

function sendReaction(harness: Harness) {
  return harness.handle.store.getState().sendMessage({
    content: REACTION_CONTENT,
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: null,
  });
}

function sendTyped(harness: Harness) {
  return harness.handle.store.getState().sendMessage({
    content: CONTENT,
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: CONTENT, browserAnnotations: [] },
  });
}

let harness: Harness;

beforeEach(() => {
  useWorktreeIntentStagingStore.getState().resetForTests();
  harness = openHarness();
});

describe("a send with nothing of the composer's (restore: null)", () => {
  it("carries no worktree pick, and leaves the staged pick in its slot", () => {
    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, PICK);

    const action = sendReaction(harness);

    expect(action).not.toBeNull();
    const frame = harness.sent.at(-1);
    if (frame?.kind !== "send") throw new Error("expected a send frame");
    expect(frame.worktreeIntent).toBeNull();
    expect(staged()).toEqual(PICK);
    expect(
      useWorktreeIntentStagingStore.getState().consumedForDispatchByKey[
        worktreeStagingKeyString(STAGING_KEY)
      ],
    ).toBeUndefined();
  });

  it("still sends while the staged pick is suspended, and does not wait on it", () => {
    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, PICK);
    useWorktreeIntentStagingStore
      .getState()
      .setSuspendedWorkspacePaths(STAGING_KEY, ["/repo"]);

    const action = sendReaction(harness);

    expect(action).not.toBeNull();
    expect(harness.sent.at(-1)?.kind).toBe("send");
    expect(staged()).toEqual(PICK);
  });

  it("is the composer's send that takes the pick, and is dropped while it is suspended", () => {
    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, PICK);

    const taken = sendTyped(harness);
    const frame = harness.sent.at(-1);
    if (frame?.kind !== "send") throw new Error("expected a send frame");
    expect(taken).not.toBeNull();
    expect(frame.worktreeIntent).toEqual(PICK);
    expect(staged()).toBeUndefined();

    useWorktreeIntentStagingStore.getState().setIntent(STAGING_KEY, PICK);
    useWorktreeIntentStagingStore
      .getState()
      .setSuspendedWorkspacePaths(STAGING_KEY, ["/repo"]);
    const sentBefore = harness.sent.length;
    expect(sendTyped(harness)).toBeNull();
    expect(harness.sent).toHaveLength(sentBefore);
  });

  it("leaves a pending action and a pending user message that carry no restore copy", () => {
    sendReaction(harness);

    const state = harness.handle.store.getState();
    expect(state.pendingUserMessages).toHaveLength(1);
    expect(state.pendingUserMessages[0]?.restore).toBeNull();
    const actions = Object.values(state.pendingActions);
    expect(actions).toHaveLength(1);
    expect(actions[0]?.restore).toBeNull();
  });
});
