import { afterEach, expect, it, vi } from "vitest";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import {
  keepUnsentMessage,
  readUnsentMessage,
  useUnsentMessageStore,
  type UnsentMessage,
} from "@/stores/chats/unsent-message-store";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { installBrowserDraftOwner } from "@/stores/home/__tests__/browser-draft-storage.fixture";
import { windowedSnapshotWith } from "./request-test-support";

const EPIC_ID = "epic-moved-unsent";
const CHAT_ID = "chat-moved-unsent";
const OWNER_ID = "owner-moved-unsent";
const HOST_X = "host-x";
const HOST_Y = "host-y";

const CONTENT = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "A" }] }],
};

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

function savedFromX(
  messageId: string,
  options: { readonly chatId?: string; readonly userId?: string },
): UnsentMessage {
  const userId = options.userId ?? OWNER_ID;
  return {
    unconfirmedActionId: `action-${messageId}`,
    messageId,
    userId,
    hostId: HOST_X,
    epicId: EPIC_ID,
    chatId: options.chatId ?? CHAT_ID,
    content: CONTENT,
    restoreContent: CONTENT,
    browserAnnotations: [],
    sender: { type: "user", userId },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: HOST_X,
    deliveryPolicy: "auto",
    worktreeIntent: null,
    sentAt: 1,
    reason: null,
  };
}

interface Case {
  readonly name: string;
  readonly servingHostId: string;
  readonly canAct: boolean;
  readonly chatId?: string;
  readonly userId?: string;
  readonly expectCheck: boolean;
}

const cases: readonly Case[] = [
  {
    name: "same-owner move from X to Y",
    servingHostId: HOST_Y,
    canAct: true,
    expectCheck: true,
  },
  {
    name: "same-computer X to X control",
    servingHostId: HOST_X,
    canAct: true,
    expectCheck: true,
  },
  {
    name: "no active send permission",
    servingHostId: HOST_Y,
    canAct: false,
    expectCheck: false,
  },
  {
    name: "a different chat",
    servingHostId: HOST_Y,
    canAct: true,
    chatId: "other-chat",
    expectCheck: false,
  },
  {
    name: "a different viewer",
    servingHostId: HOST_Y,
    canAct: true,
    userId: "other-viewer",
    expectCheck: false,
  },
];

let dispose: (() => void) | null = null;
const callbackSets: ChatStreamCallbacks[] = [];

afterEach(() => {
  dispose?.();
  dispose = null;
  useUnsentMessageStore.setState(useUnsentMessageStore.getInitialState());
  callbackSets.length = 0;
});

it.each(cases)(
  "$name: receipt handling respects owner and permission",
  async (testCase) => {
    installBrowserDraftOwner(OWNER_ID);
    const messageId = `message-${testCase.name.replaceAll(" ", "-")}`;
    const sentMessage = savedFromX(messageId, testCase);
    expect(keepUnsentMessage(sentMessage)).toBe(true);
    const persistedFromX = readUnsentMessage(messageId);
    if (persistedFromX === null) throw new Error("Expected the saved X send");

    const sent: ChatSubscribeClientFrame[] = [];
    const handle = createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: testCase.servingHostId,
      servingHostId: testCase.servingHostId,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      userId: OWNER_ID,
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: () => undefined,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: (_epicId, _chatId, callbacks) => {
        callbackSets.push(callbacks);
        return {
          sendAction: (frame) => sent.push(frame),
          sendCheckProtocolSupported: () => true,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        };
      },
    });
    dispose = () => handle.dispose();

    const stream = callbackSets[0];
    stream.onConnectionStatus("open", null, null, null);
    const frame = windowedSnapshotWith(
      { epicId: EPIC_ID, chatId: CHAT_ID, userId: OWNER_ID },
      { role: "owner", canAct: testCase.canAct },
      [],
    );
    stream.onWindowedSnapshot({
      ...frame,
      snapshot: {
        ...frame.snapshot,
        chat: { ...frame.snapshot.chat, hostId: testCase.servingHostId },
        chatRole: { kind: "bot" },
        accessVerdict: testCase.canAct
          ? { kind: "allowed" }
          : { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      },
    });
    expect(handle.store.getState().chat?.hostId).toBe(testCase.servingHostId);
    expect(handle.store.getState().chat?.userId).toBe(OWNER_ID);
    expect(handle.store.getState().access).toMatchObject({
      ownerUserId: OWNER_ID,
      role: "owner",
      canAct: testCase.canAct,
    });

    handle.sendChecks?.checkRows([persistedFromX]);
    const checks = sent.filter((frame) => frame.kind === "checkSend");
    expect(checks).toHaveLength(testCase.expectCheck ? 1 : 0);
    expect(sent.filter((frame) => frame.kind === "send")).toEqual([]);
    if (!testCase.expectCheck) return;

    const [check] = checks;
    expect(check).toMatchObject({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      target: {
        messageId,
        clientActionId: `action-${messageId}`,
      },
    });
    stream.onSendStatus?.({
      kind: "sendStatus",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      requestId: check.requestId,
      target: check.target,
      status: "accepted",
    });
    await vi.waitFor(() => expect(readUnsentMessage(messageId)).toBeNull());
    expect(sent.filter((action) => action.kind === "send")).toEqual([]);
  },
);
