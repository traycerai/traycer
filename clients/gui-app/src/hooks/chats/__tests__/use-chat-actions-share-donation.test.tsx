import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type {
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { IShareExtensionHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { useChatActions } from "@/hooks/chats/use-chat-actions";
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  chatSendSettled,
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useSettingsStore } from "@/stores/settings/settings-store";

// Keep live mirror sessions out of the image recovery.
vi.mock("@/lib/drafts/draft-mirror-coordinator", () => ({
  draftMirrorClientForHost: () => null,
}));

const ME = "user-me";

const handles: ChatSessionStoreHandle[] = [];

/** The host's first word on a chat the person may write in. */
function openChat(callbacks: ChatStreamCallbacks, epicId: string): void {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId,
    chatId: "chat-1",
    snapshot: {
      chat: {
        id: "chat-1",
        parentId: null,
        userId: ME,
        hostId: "host-1",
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
      },
      access: { role: "owner", ownerUserId: ME, canAct: true },
      // Stated, or an image resend has no verdict to go out on.
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      missingWorktreePaths: [],
      heldUpdates: [],
      portForwards: [],
      managedCommands: [],
      pendingRequests: [],
    },
  });
}

const CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

interface SentChat {
  readonly donated: string[];
  readonly frames: ChatSubscribeClientFrame[];
  readonly sent: { readonly clientActionId: string };
  ack(
    clientActionId: string,
    status: "accepted" | "rejected",
    code: "MISSING_ATTACHMENT_BYTES" | null,
  ): void;
  settled(): Promise<"accepted" | "refused">;
}

/** A chat of `epicId` on a real store, with the person's message just sent. */
function send(epicId: string, content: JsonContent): SentChat {
  const donated: string[] = [];
  const shareExtension: IShareExtensionHost = {
    setChoices: () => Promise.resolve(),
    messagedTracy: (userId) => {
      donated.push(userId);
      return Promise.resolve();
    },
  };
  const runnerHost = createFakeRunnerHost({ shareExtension });
  const frames: ChatSubscribeClientFrame[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-1",
    epicId,
    chatId: "chat-1",
    userId: ME,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: (frame) => {
          frames.push(frame);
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
  handles.push(handle);
  const host = (): ChatStreamCallbacks => {
    if (callbacks === null) throw new Error("the store opened no stream");
    return callbacks;
  };
  openChat(host(), epicId);
  const { result } = renderHook(() => useChatActions(handle), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <RunnerHostProvider runnerHost={runnerHost}>
        {props.children}
      </RunnerHostProvider>
    ),
  });
  const sent = result.current.sendMessage({
    content: sendable(content),
    sender: { type: "user", userId: ME },
    settings: SETTINGS,
    attachments: buildAttachmentsFromJSONContent(content),
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [] },
  });
  if (sent === null) throw new Error("the store did not send the message");
  const ack = (
    clientActionId: string,
    status: "accepted" | "rejected",
    code: "MISSING_ATTACHMENT_BYTES" | null,
  ): void => {
    host().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId,
      chatId: "chat-1",
      clientActionId,
      action: "send",
      status,
      reason: status === "accepted" ? null : "The message was not taken.",
      code,
      ...(code === null ? {} : { cause: "not-on-host" as const }),
      token: null,
      backgroundStopTaskIds: [],
    });
  };
  /** Resolves after the hook has heard the same outcome: it subscribed first. */
  const settled = (): Promise<"accepted" | "refused"> =>
    chatSendSettled(handle.store, sent.messageId, "custody");
  return { donated, frames, sent, ack, settled };
}

/** Answers the sent message and waits until the send is settled. */
async function answer(
  chat: SentChat,
  status: "accepted" | "rejected",
): Promise<void> {
  const settled = chat.settled();
  chat.ack(chat.sent.clientActionId, status, null);
  await settled;
}

beforeEach(() => {
  installFreshIndexedDb();
  useSettingsStore.setState({ tracyEnabled: true });
});

afterEach(() => {
  cleanup();
  for (const handle of handles.splice(0)) handle.dispose();
  resetDraftBlobTransportForTests();
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("useChatActions share suggestion", () => {
  it("donates the person's own Tracy once she accepts the message, not while it is pending", async () => {
    const chat = send(assistantTaskIdFor(ME), CONTENT);
    expect(chat.donated).toEqual([]);

    await answer(chat, "accepted");

    expect(chat.donated).toEqual([ME]);
  });

  it("donates nothing for a refused message", async () => {
    const chat = send(assistantTaskIdFor(ME), CONTENT);

    await answer(chat, "rejected");

    expect(chat.donated).toEqual([]);
  });

  it("donates once for a message resent with its image after the computer lacked it", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    await putAndEnd(startImageWrite(), bytes);
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const chat = send(assistantTaskIdFor(ME), {
      type: "doc",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "image-1",
            fileName: "screenshot.png",
            mimeType: "image/png",
            size: bytes.length,
            hash,
          },
        },
      ],
    });
    const settled = chat.settled();

    chat.ack(chat.sent.clientActionId, "rejected", "MISSING_ATTACHMENT_BYTES");
    await vi.waitFor(() => {
      expect(chat.frames).toHaveLength(2);
    });
    const retry = chat.frames[1];
    if (retry.kind !== "send") throw new Error("expected the message again");
    expect(retry.clientActionId).not.toBe(chat.sent.clientActionId);
    expect(chat.donated).toEqual([]);

    chat.ack(retry.clientActionId, "accepted", null);

    await expect(settled).resolves.toBe("accepted");
    expect(chat.donated).toEqual([ME]);
  });

  it.each([
    { where: "an ordinary task", epicId: "epic-1" },
    {
      where: "another person's Tracy",
      epicId: assistantTaskIdFor("user-other"),
    },
  ])("donates nothing for $where", async ({ epicId }) => {
    const chat = send(epicId, CONTENT);

    await answer(chat, "accepted");

    expect(chat.donated).toEqual([]);
  });

  it("donates nothing when Tracy is turned off before the message is accepted", async () => {
    const chat = send(assistantTaskIdFor(ME), CONTENT);
    useSettingsStore.setState({ tracyEnabled: false });

    await answer(chat, "accepted");

    expect(chat.donated).toEqual([]);
  });
});
