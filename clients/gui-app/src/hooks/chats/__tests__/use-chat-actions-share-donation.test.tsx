import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { IShareExtensionHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { useChatActions } from "@/hooks/chats/use-chat-actions";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useSettingsStore } from "@/stores/settings/settings-store";

const ME = "user-me";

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

/** Sends one message from a chat of `epicId`, and reports what was donated. */
function send(options: {
  readonly epicId: string;
  readonly goesOut: boolean;
}): readonly string[] {
  const donated: string[] = [];
  const shareExtension: IShareExtensionHost = {
    setChoices: () => Promise.resolve(),
    messagedTracy: (userId) => {
      donated.push(userId);
      return Promise.resolve();
    },
  };
  const runnerHost = createFakeRunnerHost({ shareExtension });
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-1",
    epicId: options.epicId,
    chatId: "chat-1",
    userId: ME,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: () => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }),
  });
  handle.store.setState({
    sendMessage: () =>
      options.goesOut
        ? { clientActionId: "action-1", messageId: "message-1" }
        : null,
  });
  const { result } = renderHook(() => useChatActions(handle), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <RunnerHostProvider runnerHost={runnerHost}>
        {props.children}
      </RunnerHostProvider>
    ),
  });
  result.current.sendMessage({
    content: sendable(CONTENT),
    sender: { type: "user", userId: ME },
    settings: SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content: CONTENT, browserAnnotations: [] },
  });
  handle.dispose();
  return donated;
}

beforeEach(() => {
  useSettingsStore.setState({ tracyEnabled: true });
});

afterEach(() => {
  cleanup();
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("useChatActions share suggestion", () => {
  it("donates the person's own Tracy once a message to her goes out", () => {
    expect(send({ epicId: assistantTaskIdFor(ME), goesOut: true })).toEqual([
      ME,
    ]);
  });

  it.each([
    { where: "an ordinary task", epicId: "epic-1", goesOut: true },
    {
      where: "another person's Tracy",
      epicId: assistantTaskIdFor("user-other"),
      goesOut: true,
    },
    {
      where: "a message that did not go out",
      epicId: assistantTaskIdFor(ME),
      goesOut: false,
    },
  ])("donates nothing for $where", ({ epicId, goesOut }) => {
    expect(send({ epicId, goesOut })).toEqual([]);
  });

  it("donates nothing while Tracy is off", () => {
    useSettingsStore.setState({ tracyEnabled: false });

    expect(send({ epicId: assistantTaskIdFor(ME), goesOut: true })).toEqual([]);
  });
});
