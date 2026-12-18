/**
 * A hash-only refusal's inline retry carries a dispatch check: the send's
 * account write lifetime. The store reads it before dispatch, and the remote
 * transport reads it again when its scheduler first pulls the frame
 * (`OutboundChunkSource.mayBegin`, `RemoteSession.sendStreamFrame`). A Clear
 * from another desktop window landing between the two drops the frame there,
 * unsent, and the store must settle the send rather than keep it pending as
 * dispatched.
 *
 * The transport here is a queue with the remote scheduler's pull rule:
 * a frame whose `hostDispatchIsCurrent` is false when pulled is dropped.
 */
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  putDraftBlobs,
  resetDraftBlobTransportForTests,
  type DraftBlobClient,
} from "@/lib/drafts/draft-blob-transport";
import { openDesktopPreferences } from "@/lib/persist/preference-storage";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";

vi.mock("@/lib/drafts/draft-mirror-coordinator", () => ({
  draftMirrorClientForHost: () => null,
}));

const EPIC_ID = "epic-queue-drop";
const CHAT_ID = "chat-queue-drop";
const OWNER_ID = "owner-queue-drop";
const HOST_ID = "host-a";
const IMAGE_BYTES = new Uint8Array([1, 2, 3, 4]);

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const OK_CLIENT: DraftBlobClient = {
  request: ((_method, _params) =>
    Promise.resolve({
      ok: true as const,
    })) as HostRequester<HostRpcRegistry>["request"],
  requestWithOptions: ((_method, _params) =>
    Promise.resolve({
      ok: true as const,
    })) as HostRequester<HostRpcRegistry>["requestWithOptions"],
};

async function seedConfirmedImage(): Promise<string> {
  await putAndEnd(startImageWrite(), IMAGE_BYTES);
  const digest = await crypto.subtle.digest("SHA-256", IMAGE_BYTES);
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  expect(await putDraftBlobs(HOST_ID, OK_CLIENT, [hash], OWNER_ID)).toEqual([
    hash,
  ]);
  return hash;
}

function hashOnlyContent(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "image-1",
          fileName: "screenshot.png",
          mimeType: "image/png",
          size: 128,
          hash,
        },
      },
      { type: "paragraph", content: [{ type: "text", text: "look at this" }] },
    ],
  };
}

/** A remote session's outbound queue: frames wait until pulled. */
interface QueuedTransport {
  readonly queued: ChatSubscribeClientFrame[];
  readonly delivered: ChatSubscribeClientFrame[];
  readonly dropped: ChatSubscribeClientFrame[];
  /** The scheduler's pull: a frame no longer current is dropped, unsent. */
  pull(): void;
}

function createStore(transport: QueuedTransport): {
  readonly handle: ChatSessionStoreHandle;
  callbacks(): ChatStreamCallbacks;
} {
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
    streamClientFactory: (_epicId, _chatId, next) => {
      callbacks = next;
      return {
        sendAction: (frame) => {
          transport.queued.push(frame);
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
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

function createTransport(): QueuedTransport {
  const queued: ChatSubscribeClientFrame[] = [];
  const delivered: ChatSubscribeClientFrame[] = [];
  const dropped: ChatSubscribeClientFrame[] = [];
  return {
    queued,
    delivered,
    dropped,
    pull: () => {
      for (const frame of queued.splice(0)) {
        if (hostDispatchIsCurrent(frame)) delivered.push(frame);
        else dropped.push(frame);
      }
    },
  };
}

function emitOwnerSnapshot(callbacks: ChatStreamCallbacks): void {
  callbacks.onConnectionStatus("open", null, null, null);
  const chat: Chat = {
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
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat,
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

let main: DesktopStateTestMain | null = null;
let handle: ChatSessionStoreHandle | null = null;

beforeEach(() => {
  installFreshIndexedDb();
});

afterEach(async () => {
  handle?.dispose();
  handle = null;
  resetDraftBlobTransportForTests();
  await main?.close();
  main = null;
});

it("does not keep a retry pending as sent when the transport drops it at its first pull after another window's Clear", async () => {
  main = await DesktopStateTestMain.create();
  await openDesktopPreferences(main.bridge);
  const hash = await seedConfirmedImage();
  const transport = createTransport();
  const store = createStore(transport);
  handle = store.handle;
  emitOwnerSnapshot(store.callbacks());

  const content = hashOnlyContent(hash);
  const sent = handle.store.getState().sendMessage({
    content,
    sender: { type: "user", userId: OWNER_ID },
    settings: SETTINGS,
    attachments: buildAttachmentsFromJSONContent(content),
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [] },
  });
  if (sent === null) throw new Error("sendMessage was refused");
  transport.pull();
  store.callbacks().onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    clientActionId: sent.clientActionId,
    action: "send",
    status: "rejected",
    reason: "Host does not hold this digest.",
    code: "MISSING_ATTACHMENT_BYTES",
    cause: "not-on-host",
    backgroundStopTaskIds: [],
    token: null,
  });
  // The inline retry is queued: the store's own checks passed.
  await vi.waitFor(() => expect(transport.queued).toHaveLength(1));
  const retry = transport.queued[0];
  if (retry.kind !== "send") throw new Error("expected the retry's send");
  expect(retry.messageId).toBe(sent.messageId);
  expect(hostDispatchIsCurrent(retry)).toBe(true);

  await main.openWindow("window-2").clear({ requestId: "clear" });
  transport.pull();

  // The transport dropped it unsent.
  expect(transport.dropped).toEqual([retry]);
  expect(transport.delivered).toHaveLength(1);
  // The host was never sent it and no answer will come: no pending action and
  // no echo stays behind.
  const state = handle.store.getState();
  expect(Object.keys(state.pendingActions)).not.toContain(retry.clientActionId);
  expect(
    state.pendingUserMessages.map((message) => message.clientActionId),
  ).not.toContain(retry.clientActionId);
});
