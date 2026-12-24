import {
  queueEditStagingKey,
  openQueueEditStaging,
  closeQueueEditStaging,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  act,
  cleanup,
  renderHook,
  type RenderHookResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatMessageDeliveryV169 } from "@traycer/protocol/host/agent/gui/message-delivery";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { useChatMessageDeliveryRestoreDriver } from "@/hooks/chats/use-chat-message-delivery-restore-driver";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import type { ChatRestoreDraftTarget } from "@/hooks/chats/use-chat-restore-draft-target";
import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import {
  readComposerDraftSnapshot,
  useComposerDraftProjection,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  COMPOSER_DRAFTS_KEY,
  stampDraftKey,
} from "@traycer-clients/shared/draft-entry-operations";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import { isMobileApp } from "@/lib/mobile-app";
import {
  deliveryRestoreAckKey,
  persistKey,
  recordMapStorageKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import {
  initialChatHandoffKey,
  refreshInitialHandoff,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  clickSaveRetry,
  readZustandMap,
} from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
import * as reportableToast from "@/lib/reportable-error-toast";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";

import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "@/stores/composer/__tests__/composer-web-locks-fixture";
let locks: ComposerWebLocks;

/**
 * `useChatMessageDeliveryRestoreDriver` puts a withdrawn opening back in its
 * composer - the one restorer for that message. Covers checklist item 7 (the
 * driver) and the coordinator's reload addendum (#4): a fresh store for the
 * same chat must not merge the draft a second time, but must still resend the
 * acknowledgement.
 *
 * jsdom does NOT clear localStorage between tests in one file - the
 * acknowledgement marker is persisted, so every test resets it.
 */
const EPIC_ID = "epic-restore-driver";
const CHAT_ID = "chat-restore-driver";
const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID };
const OWNER_ID = "owner-restore-driver";
const HOST_ID = "host-restore-driver";

const RESTORED: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "restored prompt" }] },
  ],
};

function typedDraft(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function whitespaceOnlyDraft(): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "   " }] }],
  };
}

function imageOnlyDraft(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              mimeType: "image/png",
              size: 12,
              hash: "a".repeat(64),
            },
          },
        ],
      },
    ],
  };
}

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
    hostId: HOST_ID,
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

function withdrawnDelivery(
  messageId: string,
  revision: number,
  options: { readonly restore: JsonContent },
): ChatMessageDeliveryV169 {
  return {
    messageId,
    revision,
    state: {
      phase: "withdrawn",
      code: "MESSAGE_START_INTERRUPTED",
      reason: "The opening message was not sent. Retry when ready.",
      missingHashes: [],
      restore: { content: options.restore },
      restoreClaimed: false,
    },
    worktreeIntent: null,
  };
}

function emitSnapshot(
  callbacks: ChatStreamCallbacks,
  options: {
    readonly messageDelivery?: ChatMessageDeliveryV169 | null;
    readonly canAct?: boolean;
    readonly ownerUserId?: string;
  },
): void {
  callbacks.onConnectionStatus("open", null, null, null);
  const chat: Chat = {
    id: CHAT_ID,
    parentId: null,
    userId: OWNER_ID,
    hostId: HOST_ID,
    title: "Chat",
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
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat,
      access: {
        role: "owner",
        ownerUserId: options.ownerUserId ?? OWNER_ID,
        canAct: options.canAct ?? true,
      },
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
      messageDelivery: options.messageDelivery ?? null,
    },
  });
}

/** The stored row of the opening of `message-1`, sent by this account. */
function storedOpening(progress: {
  readonly committed: boolean;
  readonly withdrawn?: true;
}) {
  const scope = { hostId: HOST_ID, userId: OWNER_ID, epicId: EPIC_ID };
  return {
    key: initialChatHandoffKey(scope),
    ...scope,
    chatId: CHAT_ID,
    status: "sending",
    content: RESTORED,
    settings: {
      ultracode: false,
      harnessId: "codex",
      model: "gpt-5-codex",
      permissionMode: "supervised",
      reasoningEffort: null,
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
    },
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    clientActionId: "cai-1",
    messageId: "message-1",
    failureReason: null,
    createdAt: 1,
    updatedAt: 1,
    opening: {
      draftId: "draft-opening",
      request: {},
      intent: null,
      ...progress,
    },
  };
}

function mountDriver(
  handle: ChatSessionStoreHandle,
  nodeId: string,
  profileUserId: string | null,
): RenderHookResult<void, { readonly profileUserId: string | null }> {
  const draftTarget = plainRestoreTarget(handle.epicId, nodeId);
  return renderHook(
    (props: { readonly profileUserId: string | null }) =>
      useChatMessageDeliveryRestoreDriver({
        waitingForFollowUps: false,
        handle,
        draftTarget,
        profileUserId: props.profileUserId,
      }),
    { initialProps: { profileUserId } },
  );
}

function firstSentFrame(
  harness: Harness,
): Extract<
  ChatSubscribeClientFrame,
  { readonly kind: "messageDeliveryRestored" }
> {
  if (harness.sent.length === 0) {
    throw new Error("expected a frame to have gone out");
  }
  const frame = harness.sent[0];
  if (frame.kind !== "messageDeliveryRestored") {
    throw new Error(
      "expected a messageDeliveryRestored frame to have gone out",
    );
  }
  return frame;
}

// Durable keys and rows of the chat's draft, read straight from storage:
// reading through the store during a failure could enqueue recovery.
const stamped = stampDraftKey(OWNER_ID, chatDraftKey(ADDRESS));
const rowKey = phoneDraftRowKey(
  COMPOSER_DRAFTS_KEY,
  OWNER_ID,
  "drafts",
  stamped,
);
const storedRow = () => readZustandMap(rowKey, "drafts")[stamped];
const pendingKey = phoneDraftRowKey(
  COMPOSER_DRAFTS_KEY,
  OWNER_ID,
  "pending",
  "active",
);
const receiptKey = phoneDraftRowKey(
  COMPOSER_DRAFTS_KEY,
  OWNER_ID,
  "drafts",
  stampDraftKey(
    OWNER_ID,
    ":restore:" +
      JSON.stringify([
        "message-delivery",
        HOST_ID,
        EPIC_ID,
        CHAT_ID,
        "message-1",
      ]),
  ),
);

let handles: ChatSessionStoreHandle[] = [];

/** Once the writer's lock has been released and its answer has reached the driver. */
async function settleRestore(): Promise<void> {
  await act(async () => {
    await locks.idle();
  });
}

beforeEach(async () => {
  window.localStorage.clear();
  locks = installComposerWebLocks();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
    profile: {
      userId: OWNER_ID,
      userName: OWNER_ID,
      email: `${OWNER_ID}@example.test`,
    },
  });
  await useComposerDraftStore.persist.rehydrate();
  await locks.idle();
  handles = [];
});

afterEach(async () => {
  cleanup();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  for (const handle of handles) handle.dispose();
  await locks.idle();
  removeComposerWebLocks();
  window.localStorage.clear();
});

describe("useChatMessageDeliveryRestoreDriver: merges with the composer draft", () => {
  it("returns a withdrawn message when the last editor closes without another host event", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const first = queueEditStagingKey(HOST_ID, EPIC_ID, CHAT_ID, {
      queueItemId: "item-1",
      sessionId: "left",
    });
    const second = queueEditStagingKey(HOST_ID, EPIC_ID, CHAT_ID, {
      queueItemId: "item-2",
      sessionId: "right",
    });
    openQueueEditStaging(first);
    openQueueEditStaging(second);
    emitSnapshot(harness.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    mountDriver(harness.handle, CHAT_ID, OWNER_ID);
    await settleRestore();
    act(() => closeQueueEditStaging(first));
    await settleRestore();
    expect(harness.sent).toEqual([]);
    act(() => closeQueueEditStaging(second));
    await settleRestore();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(firstSentFrame(harness).messageId).toBe("message-1");
  });

  it("merges the restored prompt FIRST, the existing draft after", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const callbacks = harness.callbacks();
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, typedDraft("my typed draft"), null);
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });

    mountDriver(harness.handle, CHAT_ID, OWNER_ID);

    await settleRestore();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
      appendBlocks(RESTORED, typedDraft("my typed draft").content ?? []),
    );
    const merged = readComposerDraftSnapshot(ADDRESS).content;
    // Order, asserted directly rather than only through the equality above:
    // the restored paragraph leads, the draft's own paragraph follows.
    expect(merged.content?.at(0)).toEqual(RESTORED.content?.at(0));
    expect(merged.content?.at(1)).toEqual(
      typedDraft("my typed draft").content?.at(0),
    );
  });

  it("keeps an attachment-only draft after the restored prompt - an image cannot be retyped", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const callbacks = harness.callbacks();
    const draft = imageOnlyDraft();
    useComposerDraftStore.getState().replaceDraft(ADDRESS, draft, null);
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });

    mountDriver(harness.handle, CHAT_ID, OWNER_ID);

    await settleRestore();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(
      appendBlocks(RESTORED, draft.content ?? []),
    );
  });

  it("replaces a draft nobody typed into (the composer default) with the restored prompt alone", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });

    mountDriver(harness.handle, CHAT_ID, OWNER_ID);

    await settleRestore();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
  });

  it("replaces a whitespace-only draft with the restored prompt alone", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const callbacks = harness.callbacks();
    useComposerDraftStore
      .getState()
      .replaceDraft(ADDRESS, whitespaceOnlyDraft(), null);
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });

    mountDriver(harness.handle, CHAT_ID, OWNER_ID);

    await settleRestore();
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
  });
});

describe("useChatMessageDeliveryRestoreDriver: gated on connected and able to act", () => {
  it("does nothing while disconnected, then restores once the connection opens", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    act(() => {
      harness.handle.store.setState({ connectionStatus: "connecting" });
    });
    const before = readComposerDraftSnapshot(ADDRESS).content;

    mountDriver(harness.handle, CHAT_ID, OWNER_ID);

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(before);
    expect(harness.sent).toHaveLength(0);

    act(() => {
      harness.handle.store.setState({ connectionStatus: "open" });
    });

    await settleRestore();
    expect(harness.sent).toHaveLength(1);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
  });

  it("does nothing while the session cannot act, then restores once it can", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      canAct: false,
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    const before = readComposerDraftSnapshot(ADDRESS).content;

    mountDriver(harness.handle, CHAT_ID, OWNER_ID);

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(before);
    expect(harness.sent).toHaveLength(0);

    act(() => {
      harness.handle.store.setState((state) => ({
        access:
          state.access === null ? null : { ...state.access, canAct: true },
      }));
    });

    await settleRestore();
    expect(harness.sent).toHaveLength(1);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
  });

  it("does nothing while there is no signed-in profile, then restores once one is available", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    const before = readComposerDraftSnapshot(ADDRESS).content;

    const { rerender } = mountDriver(harness.handle, CHAT_ID, null);

    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(before);
    expect(harness.sent).toHaveLength(0);

    act(() => {
      rerender({ profileUserId: OWNER_ID });
    });

    await settleRestore();
    expect(harness.sent).toHaveLength(1);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
  });
});

describe("useChatMessageDeliveryRestoreDriver: one restoration per message, however many tiles watch it", () => {
  it("an older withdrawal cannot replace the newer started delivery or restore its prompt", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const started: ChatMessageDeliveryV169 = {
      messageId: "message-1",
      revision: 5,
      state: {
        phase: "started",
        turnId: "turn-1",
        assistantMessageId: "assistant-1",
      },
      worktreeIntent: null,
    };
    emitSnapshot(harness.callbacks(), { messageDelivery: started });
    mountDriver(harness.handle, CHAT_ID, OWNER_ID);

    act(() => {
      harness.callbacks().onMessageDeliveryChanged({
        kind: "messageDeliveryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        delivery: withdrawnDelivery("message-1", 4, { restore: RESTORED }),
      });
    });
    await locks.idle();

    expect(harness.handle.store.getState().messageDelivery).toEqual(started);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);
    expect(harness.sent).toHaveLength(0);
  });

  it("a second tile mounted after the first already restored takes nothing and sends nothing", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    const callbacks = harness.callbacks();
    emitSnapshot(callbacks, {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });

    mountDriver(harness.handle, CHAT_ID, OWNER_ID);
    await settleRestore();
    expect(harness.sent).toHaveLength(1);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);

    // A second tile on the same chat - e.g. a split pane - mounts its own
    // driver instance against the SAME handle.
    mountDriver(harness.handle, CHAT_ID, OWNER_ID);
    await settleRestore();
    expect(harness.sent).toHaveLength(1);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
  });
});

describe("useChatMessageDeliveryRestoreDriver: reload (coordinator addendum #4)", () => {
  it("does not merge the draft a second time after a reload, but DOES resend the acknowledgement", async () => {
    const first = createHarness();
    handles.push(first.handle);
    emitSnapshot(first.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 4, { restore: RESTORED }),
    });
    mountDriver(first.handle, CHAT_ID, OWNER_ID);
    await settleRestore();
    expect(first.sent).toHaveLength(1);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    const firstFrame = firstSentFrame(first);

    // The tile unmounts and its store disposes - a reload.
    cleanup();
    first.handle.dispose();

    // The user kept typing after the restore; that continuation must survive
    // the reload untouched.
    useComposerDraftStore
      .getState()
      .replaceDraft(
        ADDRESS,
        appendBlocks(RESTORED, typedDraft("still typing").content ?? []),
        null,
      );
    const beforeReload = readComposerDraftSnapshot(ADDRESS).content;

    const second = createHarness();
    handles.push(second.handle);
    // The reload's first snapshot re-states the SAME still-unclaimed
    // withdrawal - the host has not seen the acknowledgement yet either.
    emitSnapshot(second.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 4, { restore: RESTORED }),
    });
    mountDriver(second.handle, CHAT_ID, OWNER_ID);
    await settleRestore();
    expect(second.sent).toHaveLength(1);

    // Not merged a second time: the composer holds exactly what it held
    // right before the reload.
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(beforeReload);
    // The acknowledgement IS resent, under a fresh clientActionId, because the
    // host's own record still shows the withdrawal unclaimed.
    expect(second.sent).toHaveLength(1);
    const secondFrame = firstSentFrame(second);
    expect(secondFrame.messageId).toBe("message-1");
    expect(secondFrame.expectedRevision).toBe(4);
    expect(secondFrame.clientActionId).not.toBe(firstFrame.clientActionId);
  });
});

/**
 * A chat on a Team computer belongs to the computer, not to the person who
 * wrote in it, and every member of the team may act in it.
 */
describe("useChatMessageDeliveryRestoreDriver: a chat a Team computer owns", () => {
  const TEAM_COMPUTER_ID = "env-restore-driver";

  afterEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });

  /** One app of the signed-in account on that chat, its delivery as `sender`'s. */
  async function openTeamChat(input: {
    readonly senderUserId?: string;
    readonly restoreClaimed: boolean;
  }): Promise<Harness> {
    const harness = createHarness();
    handles.push(harness.handle);
    const delivery = withdrawnDelivery("message-1", 4, { restore: RESTORED });
    if (delivery.state.phase !== "withdrawn") throw new Error("unreachable");
    emitSnapshot(harness.callbacks(), {
      ownerUserId: TEAM_COMPUTER_ID,
      messageDelivery: {
        ...delivery,
        state: { ...delivery.state, restoreClaimed: input.restoreClaimed },
        ...(input.senderUserId === undefined
          ? {}
          : { senderUserId: input.senderUserId }),
      },
    });
    mountDriver(harness.handle, CHAT_ID, OWNER_ID);
    await settleRestore();
    return harness;
  }

  it("gives the sender the text once, also after a reload, and forgets the unsent opening", async () => {
    const scope = { hostId: HOST_ID, userId: OWNER_ID, epicId: EPIC_ID };
    window.localStorage.setItem(
      recordMapStorageKey(
        persistKey(STORE_KEYS.initialChatHandoff),
        initialChatHandoffKey(scope),
      ),
      JSON.stringify(storedOpening({ committed: true })),
    );
    expect(refreshInitialHandoff(scope, false)).toMatchObject({
      messageId: "message-1",
    });

    const first = await openTeamChat({
      senderUserId: OWNER_ID,
      restoreClaimed: false,
    });
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(first.sent).toHaveLength(1);
    expect(firstSentFrame(first)).toMatchObject({
      messageId: "message-1",
      expectedRevision: 4,
    });
    // Nothing is left that could send the opening beside the person's Send.
    expect(refreshInitialHandoff(scope, false)).toBeNull();

    cleanup();
    first.handle.dispose();
    const reloaded = await openTeamChat({
      senderUserId: OWNER_ID,
      restoreClaimed: false,
    });
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    // The host still shows it unclaimed, so the confirmation goes again.
    expect(reloaded.sent).toHaveLength(1);
    expect(firstSentFrame(reloaded).messageId).toBe("message-1");
  });

  it("gives it on another device of the sender while nobody has taken it", async () => {
    // No record of the send here: only the host's text and its sender.
    const device = await openTeamChat({
      senderUserId: OWNER_ID,
      restoreClaimed: false,
    });
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(device.sent).toHaveLength(1);
  });

  it("leaves it alone on another device once the sender has it back", async () => {
    const device = await openTeamChat({
      senderUserId: OWNER_ID,
      restoreClaimed: true,
    });
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);
    expect(device.sent).toHaveLength(0);
  });

  it.each([
    ["another member sent it", "another-member"],
    ["an older host does not name the sender", undefined],
  ])("gives nothing and confirms nothing when %s", async (_, senderUserId) => {
    const member = await openTeamChat({
      ...(senderUserId === undefined ? {} : { senderUserId }),
      restoreClaimed: false,
    });
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);
    expect(member.sent).toHaveLength(0);
  });
});

function mountWithTarget(
  handle: ChatSessionStoreHandle,
  initial: ChatRestoreDraftTarget,
): RenderHookResult<void, { readonly target: ChatRestoreDraftTarget }> {
  return renderHook(
    (props: { readonly target: ChatRestoreDraftTarget }) =>
      useChatMessageDeliveryRestoreDriver({
        waitingForFollowUps: false,
        handle,
        draftTarget: props.target,
        profileUserId: OWNER_ID,
      }),
    { initialProps: { target: initial } },
  );
}

function targetAt(address: ChatDraftAddress | null): ChatRestoreDraftTarget {
  return { resolve: () => address };
}

describe("useChatMessageDeliveryRestoreDriver: waits for a composer that takes the restore", () => {
  it("takes nothing, writes nothing and acknowledges nothing while the target is null, then restores once when it resolves", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    emitSnapshot(harness.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    const view = mountWithTarget(harness.handle, targetAt(null));

    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);
    expect(harness.sent).toHaveLength(0);
    expect(harness.handle.store.getState().errorNotices).toEqual([]);
    expect(
      harness.handle.store.getState().peekMessageDeliveryRestoration(),
    ).not.toBeNull();

    view.rerender({ target: targetAt(ADDRESS) });

    await settleRestore();
    expect(harness.sent).toHaveLength(1);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(RESTORED);
    expect(firstSentFrame(harness).messageId).toBe("message-1");
  });

  it("leaves a withdrawal untouched when a target belongs to another chat", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    emitSnapshot(harness.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    const elsewhere: ChatDraftAddress = {
      ...ADDRESS,
      chatId: "another-chat",
    };

    mountWithTarget(harness.handle, targetAt(elsewhere));

    await locks.idle();
    expect(harness.sent).toHaveLength(0);
    expect(readComposerDraftSnapshot(elsewhere).content).not.toEqual(RESTORED);
    expect(readComposerDraftSnapshot(ADDRESS).content).not.toEqual(RESTORED);
  });
});

it.each(["admission", "receipt", "predecessor"])(
  "leaves a withdrawal unacknowledged when the browser cannot save it at %s, then restores it once on Retry",
  async (failure) => {
    const harness = createHarness();
    handles.push(harness.handle);
    const typed = typedDraft("my typed draft");
    const refusedKey = failure === "receipt" ? receiptKey : pendingKey;
    const merged = appendBlocks(RESTORED, typed.content ?? []);
    const notices = vi.spyOn(reportableToast, "reportableErrorToast");
    const local = localStorage.setItem.bind(localStorage);
    const session = sessionStorage.setItem.bind(sessionStorage);
    let refuse = failure === "predecessor";
    let refusals = 0;
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, name, value) {
        if (refuse && this === window.localStorage && name === refusedKey) {
          refusals += 1;
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === window.localStorage ? local : session)(name, value);
      });
    let unsubscribe: (() => void) | undefined;
    try {
      useComposerDraftStore.getState().replaceDraft(ADDRESS, typed, null);
      await settleRestore();
      if (failure === "predecessor") {
        expect(refusals).toBeGreaterThan(0);
        expect(storedRow()).toBeUndefined();
        expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(typed);
      } else {
        expect(storedRow()).toMatchObject({ content: typed });
      }
      const refusedBeforeMount = refusals;
      emitSnapshot(harness.callbacks(), {
        messageDelivery: withdrawnDelivery("message-1", 1, {
          restore: RESTORED,
        }),
      });
      refuse = true;
      // An append refusal needs a wake before the driver can write the row.
      // Break a feedback loop by disconnecting only after an extra projection.
      const expectedProjections =
        failure === "receipt" ? [merged] : [typed, merged];
      const projections: JsonContent[] = [];
      unsubscribe = useComposerDraftProjection.subscribe(() => {
        projections.push(readComposerDraftSnapshot(ADDRESS).content);
        if (projections.length > expectedProjections.length)
          harness.handle.store.setState({ connectionStatus: "connecting" });
      });
      mountDriver(harness.handle, CHAT_ID, OWNER_ID);
      await settleRestore();

      // A failed seed alone must not satisfy the withdrawal refusal.
      expect(refusals).toBeGreaterThan(refusedBeforeMount);
      expect(harness.sent).toHaveLength(0);
      expect(
        harness.handle.store.getState().peekMessageDeliveryRestoration(),
      ).not.toBeNull();
      expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(typed);
      // Only a receipt failure leaves a durable batch and a merged row.
      expect(window.localStorage.getItem(pendingKey) !== null).toBe(
        failure === "receipt",
      );
      expect(window.localStorage.getItem(receiptKey)).toBeNull();
      if (failure === "predecessor") {
        expect(storedRow()).toBeUndefined();
      } else {
        expect(storedRow()).toMatchObject({
          content: failure === "admission" ? typed : merged,
        });
      }
      expect(projections).toHaveLength(0);

      const notice = notices.mock.calls.find(
        ([message]) => message === "Your draft hasn't been saved.",
      );
      refuse = false;
      act(() => clickSaveRetry(notice?.[1]?.action));
      await settleRestore();

      expect(window.localStorage.getItem(pendingKey)).toBeNull();
      expect(window.localStorage.getItem(receiptKey)).not.toBeNull();
      expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(merged);
      expect(storedRow()).toMatchObject({ content: merged });
      expect(harness.sent).toHaveLength(1);
      expect(firstSentFrame(harness)).toMatchObject({
        messageId: "message-1",
        expectedRevision: 1,
      });
      expect(
        harness.handle.store.getState().peekMessageDeliveryRestoration(),
      ).toBeNull();
      expect(projections).toEqual(expectedProjections);
    } finally {
      unsubscribe?.();
      write.mockRestore();
      notices.mockRestore();
    }
  },
);

describe("useChatMessageDeliveryRestoreDriver: a plain browser without Web Locks, one writer document", () => {
  const ackKey = deliveryRestoreAckKey({
    accountId: OWNER_ID,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
  });
  const handoffScope = { hostId: HOST_ID, userId: OWNER_ID, epicId: EPIC_ID };
  const handoffKey = recordMapStorageKey(
    persistKey(STORE_KEYS.initialChatHandoff),
    initialChatHandoffKey(handoffScope),
  );
  const typed = typedDraft("original text");
  const merged = appendBlocks(RESTORED, typed.content ?? []);

  // The document queue is the only barrier: no Web Locks, and not the phone
  // app, whose own one-writer guard this must not borrow.
  beforeEach(async () => {
    removeComposerWebLocks();
    expect(navigator.locks).toBeUndefined();
    expect(isMobileApp()).toBe(false);
    useInitialChatHandoffStore.getState().resetForTests();
    await useComposerDraftStore.persist.rehydrate();
    await locks.idle();
  });

  afterEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });

  /** A first tile restores the withdrawal over the user's own text. */
  async function restoreOnce() {
    const harness = createHarness();
    handles.push(harness.handle);
    useComposerDraftStore.getState().replaceDraft(ADDRESS, typed, null);
    await settleRestore();
    emitSnapshot(harness.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    // The durable record at the instant the frame really goes out.
    const atSend: { receipt: string | null; row: unknown }[] = [];
    const send = harness.sent.push.bind(harness.sent);
    harness.sent.push = (...frames) => {
      atSend.push({
        receipt: window.localStorage.getItem(receiptKey),
        row: storedRow(),
      });
      return send(...frames);
    };
    mountDriver(harness.handle, CHAT_ID, OWNER_ID);
    await settleRestore();
    return { harness, atSend };
  }

  /** A reload: the store is gone, only the scoped ACK marker is cleared. */
  function reload(first: Harness): Harness {
    cleanup();
    first.handle.dispose();
    window.localStorage.removeItem(ackKey);
    const second = createHarness();
    handles.push(second.handle);
    emitSnapshot(second.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    return second;
  }

  it("restores an ordinary withdrawal once and acknowledges it after the journal holds it, then a replay of the receipt never merges again", async () => {
    const { harness, atSend } = await restoreOnce();

    expect(atSend).toHaveLength(1);
    expect(atSend[0].receipt).not.toBeNull();
    expect(atSend[0].row).toMatchObject({ content: merged });
    expect(firstSentFrame(harness)).toMatchObject({
      messageId: "message-1",
      expectedRevision: 1,
    });
    expect(harness.sent).toHaveLength(1);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(merged);
    expect(window.localStorage.getItem(pendingKey)).toBeNull();

    const receipt = window.localStorage.getItem(receiptKey);
    const row = window.localStorage.getItem(rowKey);
    const second = reload(harness);
    mountDriver(second.handle, CHAT_ID, OWNER_ID);
    await settleRestore();

    expect(second.sent).toHaveLength(1);
    expect(firstSentFrame(second)).toMatchObject({
      messageId: "message-1",
      expectedRevision: 1,
    });
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(merged);
    expect(window.localStorage.getItem(rowKey)).toBe(row);
    expect(window.localStorage.getItem(receiptKey)).toBe(receipt);
  });

  it("sends no acknowledgement when the journal cannot be written", async () => {
    const harness = createHarness();
    handles.push(harness.handle);
    useComposerDraftStore.getState().replaceDraft(ADDRESS, typed, null);
    await settleRestore();
    const row = window.localStorage.getItem(rowKey);
    emitSnapshot(harness.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    const local = localStorage.setItem.bind(localStorage);
    const session = sessionStorage.setItem.bind(sessionStorage);
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, name, value) {
        if (this === window.localStorage && name === pendingKey)
          throw new DOMException("quota", "QuotaExceededError");
        (this === window.localStorage ? local : session)(name, value);
      });
    try {
      mountDriver(harness.handle, CHAT_ID, OWNER_ID);
      await settleRestore();
      expect(write).toHaveBeenCalledWith(pendingKey, expect.any(String));
      expect(harness.sent).toHaveLength(0);
      expect(
        harness.handle.store.getState().peekMessageDeliveryRestoration(),
      ).not.toBeNull();
      expect(window.localStorage.getItem(rowKey)).toBe(row);
    } finally {
      write.mockRestore();
    }
  });

  it.each([
    ["matching", "before the first merge"],
    ["unknown", "before the first merge"],
    ["matching", "on a journal receipt replay"],
    ["unknown", "on a journal receipt replay"],
  ])(
    "a %s protected opening handoff blocks the restore %s: nothing is merged, consumed or acknowledged",
    async (kind, stage) => {
      let second: Harness;
      let expected: JsonContent;
      if (stage === "before the first merge") {
        second = createHarness();
        handles.push(second.handle);
        useComposerDraftStore.getState().replaceDraft(ADDRESS, typed, null);
        await settleRestore();
        emitSnapshot(second.callbacks(), {
          messageDelivery: withdrawnDelivery("message-1", 1, {
            restore: RESTORED,
          }),
        });
        expected = typed;
      } else {
        const { harness } = await restoreOnce();
        // A missing receipt would make the replay vacuous.
        expect(window.localStorage.getItem(receiptKey)).not.toBeNull();
        second = reload(harness);
        expected = merged;
      }
      const receipt = window.localStorage.getItem(receiptKey);
      const row = window.localStorage.getItem(rowKey);
      if (kind === "matching") {
        // The stored row of an opening already frozen as withdrawn, which a
        // replay would otherwise consume.
        window.localStorage.setItem(
          handoffKey,
          JSON.stringify(storedOpening({ committed: true, withdrawn: true })),
        );
        // The driver's own read recognizes it, so the block below is its guard
        // and not an unreadable row.
        expect(refreshInitialHandoff(handoffScope, false)).toMatchObject({
          chatId: CHAT_ID,
          messageId: "message-1",
          status: "sending",
          opening: { committed: true, withdrawn: true },
        });
      } else {
        window.localStorage.setItem(handoffKey, "{malformed");
        expect(refreshInitialHandoff(handoffScope, false)).toBeUndefined();
      }
      const stored = window.localStorage.getItem(handoffKey);

      mountDriver(second.handle, CHAT_ID, OWNER_ID);
      await settleRestore();

      expect(second.sent).toHaveLength(0);
      expect(
        second.handle.store.getState().peekMessageDeliveryRestoration(),
      ).not.toBeNull();
      expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(expected);
      expect(window.localStorage.getItem(rowKey)).toBe(row);
      expect(window.localStorage.getItem(receiptKey)).toBe(receipt);
      expect(window.localStorage.getItem(handoffKey)).toBe(stored);
      if (kind === "matching")
        expect(
          selectInitialChatHandoff(
            useInitialChatHandoffStore.getState(),
            handoffScope,
          ),
        ).not.toBeNull();
    },
  );

  it("restores an ordinary withdrawal once a non-opening handoff's follow-up is restored and consume fails", async () => {
    const baseHandoff = {
      key: initialChatHandoffKey(handoffScope),
      ...handoffScope,
      chatId: CHAT_ID,
      status: "waitingChat" as const,
      content: RESTORED,
      settings: {
        ultracode: false,
        harnessId: "codex" as const,
        model: "gpt-5-codex",
        permissionMode: "supervised" as const,
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular" as const,
        profileId: null,
      },
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      clientActionId: "cai-ordinary-settled",
      messageId: "message-1",
      failureReason: null,
      createdAt: 1,
      updatedAt: 1,
      followUps: [
        {
          text: "queued follow-up",
          messageId: "follow-1",
          clientActionId: "action-follow-1",
          deliveryPolicy: "after_safe_point" as const,
        },
      ],
    };

    useComposerDraftStore.getState().replaceDraft(ADDRESS, typed, null);
    await settleRestore();
    window.localStorage.setItem(handoffKey, JSON.stringify(baseHandoff));
    const hydrated = refreshInitialHandoff(handoffScope, false);
    if (!hydrated) throw new Error("expected hydrated handoff");
    useInitialChatHandoffStore
      .getState()
      .markFollowUpsSettled(hydrated, ["action-follow-1"]);

    // Refuse the handoff delete so the stored row still holds the settled follow-up.
    const localRemove = localStorage.removeItem.bind(localStorage);
    const sessionRemove = sessionStorage.removeItem.bind(sessionStorage);
    const localSet = localStorage.setItem.bind(localStorage);
    const sessionSet = sessionStorage.setItem.bind(sessionStorage);
    let deleteRefused = false;
    const refuseRemove = vi
      .spyOn(Storage.prototype, "removeItem")
      .mockImplementation(function (this: Storage, name) {
        if (this === window.localStorage && name === handoffKey) {
          deleteRefused = true;
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === window.localStorage ? localRemove : sessionRemove)(name);
      });
    const refuseSet = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, name, value) {
        if (this === window.localStorage && name === handoffKey) {
          deleteRefused = true;
          throw new DOMException("quota", "QuotaExceededError");
        }
        (this === window.localStorage ? localSet : sessionSet)(name, value);
      });
    try {
      expect(useInitialChatHandoffStore.getState().consume(handoffScope)).toBe(
        false,
      );
    } finally {
      refuseRemove.mockRestore();
      refuseSet.mockRestore();
    }
    expect(deleteRefused).toBe(true);
    expect(window.localStorage.getItem(handoffKey)).not.toBeNull();

    const harness = createHarness();
    handles.push(harness.handle);
    emitSnapshot(harness.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    mountDriver(harness.handle, CHAT_ID, OWNER_ID);
    await settleRestore();

    expect(harness.sent).toHaveLength(1);
    expect(firstSentFrame(harness)).toMatchObject({
      messageId: "message-1",
      expectedRevision: 1,
    });
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(merged);
  });

  it("blocks an ordinary withdrawal while a non-opening handoff has an unsettled or newly added follow-up in storage", async () => {
    const firstFollowUp = {
      text: "queued follow-up",
      messageId: "follow-1",
      clientActionId: "action-follow-1",
      deliveryPolicy: "after_safe_point" as const,
    };
    const baseHandoff = {
      key: initialChatHandoffKey(handoffScope),
      ...handoffScope,
      chatId: CHAT_ID,
      status: "waitingChat" as const,
      content: RESTORED,
      settings: {
        ultracode: false,
        harnessId: "codex" as const,
        model: "gpt-5-codex",
        permissionMode: "supervised" as const,
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular" as const,
        profileId: null,
      },
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      clientActionId: "cai-ordinary-blocked",
      messageId: "message-1",
      failureReason: null,
      createdAt: 1,
      updatedAt: 1,
      followUps: [firstFollowUp],
    };

    useComposerDraftStore.getState().replaceDraft(ADDRESS, typed, null);
    await settleRestore();
    window.localStorage.setItem(handoffKey, JSON.stringify(baseHandoff));

    // Unsettled follow-up blocks restore.
    const unsettled = createHarness();
    handles.push(unsettled.handle);
    emitSnapshot(unsettled.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    mountDriver(unsettled.handle, CHAT_ID, OWNER_ID);
    await settleRestore();
    expect(unsettled.sent).toHaveLength(0);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(typed);
    cleanup();
    unsettled.handle.dispose();

    // Settling follow-1 does not bypass a newly added follow-2 written in storage.
    const hydrated = refreshInitialHandoff(handoffScope, false);
    if (!hydrated) throw new Error("expected hydrated handoff");
    useInitialChatHandoffStore
      .getState()
      .markFollowUpsSettled(hydrated, ["action-follow-1"]);
    window.localStorage.setItem(
      handoffKey,
      JSON.stringify({
        ...baseHandoff,
        followUps: [
          firstFollowUp,
          {
            text: "second follow-up from sibling",
            messageId: "follow-2",
            clientActionId: "action-follow-2",
            deliveryPolicy: "after_safe_point" as const,
          },
        ],
      }),
    );

    const newlyAdded = createHarness();
    handles.push(newlyAdded.handle);
    emitSnapshot(newlyAdded.callbacks(), {
      messageDelivery: withdrawnDelivery("message-1", 1, { restore: RESTORED }),
    });
    mountDriver(newlyAdded.handle, CHAT_ID, OWNER_ID);
    await settleRestore();
    expect(newlyAdded.sent).toHaveLength(0);
    expect(readComposerDraftSnapshot(ADDRESS).content).toEqual(typed);
  });
});
