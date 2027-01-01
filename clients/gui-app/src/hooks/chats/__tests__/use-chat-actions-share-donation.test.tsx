import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { IShareExtensionHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { useChatActions } from "@/hooks/chats/use-chat-actions";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useSettingsStore } from "@/stores/settings/settings-store";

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

/** A chat of `epicId` on a real store, with the person's message just sent. */
function send(epicId: string) {
  const donated: string[] = [];
  const shareExtension: IShareExtensionHost = {
    setChoices: () => Promise.resolve(),
    messagedTracy: (userId) => {
      donated.push(userId);
      return Promise.resolve();
    },
  };
  const runnerHost = createFakeRunnerHost({ shareExtension });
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
    content: sendable(CONTENT),
    sender: { type: "user", userId: ME },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: CONTENT, browserAnnotations: [] },
  });
  if (sent === null) throw new Error("the store did not send the message");
  const answer = (status: "accepted" | "rejected"): void => {
    host().onActionAck({
      kind: "actionAck",
      hasBinaryPayload: false,
      epicId,
      chatId: "chat-1",
      clientActionId: sent.clientActionId,
      action: "send",
      status,
      reason: status === "accepted" ? null : "The queue is full.",
      code: null,
      token: null,
      backgroundStopTaskIds: [],
    });
  };
  return { donated, answer };
}

beforeEach(() => {
  useSettingsStore.setState({ tracyEnabled: true });
});

afterEach(() => {
  cleanup();
  for (const handle of handles.splice(0)) handle.dispose();
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("useChatActions share suggestion", () => {
  it("donates the person's own Tracy once she accepts the message, not while it is pending", () => {
    const chat = send(assistantTaskIdFor(ME));
    expect(chat.donated).toEqual([]);

    chat.answer("accepted");

    expect(chat.donated).toEqual([ME]);
  });

  it("donates nothing for a refused message", () => {
    const chat = send(assistantTaskIdFor(ME));

    chat.answer("rejected");

    expect(chat.donated).toEqual([]);
  });

  it.each([
    { where: "an ordinary task", epicId: "epic-1" },
    {
      where: "another person's Tracy",
      epicId: assistantTaskIdFor("user-other"),
    },
  ])("donates nothing for $where", ({ epicId }) => {
    const chat = send(epicId);

    chat.answer("accepted");

    expect(chat.donated).toEqual([]);
  });

  it("donates nothing when Tracy is turned off before the message is accepted", () => {
    const chat = send(assistantTaskIdFor(ME));
    useSettingsStore.setState({ tracyEnabled: false });

    chat.answer("accepted");

    expect(chat.donated).toEqual([]);
  });
});
