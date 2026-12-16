import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useFirstTaskBot } from "../use-first-task-bot";

const EPIC_ID = "epic-first-bot";
const CHAT_ID = "chat-first-bot";
const USER_ID = "owner-1";
const HOST_ID = "host-a";

const CONTENT = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Start" }] }],
} satisfies JsonContent;
const SETTINGS = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-test",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
} satisfies ChatRunSettings;

beforeEach(() => {
  useInitialChatHandoffStore.getState().resetForTests();
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER_ID, userName: "Owner", email: "owner@example.com" },
    contextMetadata: { userId: USER_ID, username: "Owner" },
  });
  registerInitialChatHandoff({
    hostId: HOST_ID,
    userId: USER_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    content: CONTENT,
    settings: SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: true,
    messageId: "msg-first-bot",
    clientActionId: "cai-first-bot",
    createdAt: 1,
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  useInitialChatHandoffStore.getState().resetForTests();
  useAuthStore.setState(useAuthStore.getInitialState());
});

function renderFirstBot(listedOn: string) {
  warmEpic(EPIC_ID, [chatProjection(CHAT_ID, { hostId: listedOn })]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  function Session(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  }
  return renderHook(() => useFirstTaskBot(EPIC_ID), { wrapper: Session });
}

describe("the first bot's placeholder", () => {
  it("stays while only another computer lists a chat under its id", () => {
    const { result } = renderFirstBot("host-b");

    expect(result.current?.chat.id).toBe(CHAT_ID);
    expect(result.current?.chat.hostId).toBe(HOST_ID);
  });

  it("goes once the same computer lists a chat under its id", () => {
    const { result } = renderFirstBot(HOST_ID);

    expect(result.current).toBeNull();
  });
});
