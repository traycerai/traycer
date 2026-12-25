import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { useChildChatRequests } from "@/components/chat/use-open-chat-requests";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  inputRequest,
  permissionRequest,
  questionInput,
  settlement,
} from "@/stores/chats/__tests__/request-test-support";
import { __resetHostNotificationsStoreForTests } from "@/stores/notifications/host-notifications-store";
import {
  EPIC,
  EpicSession,
  holdSession,
  PARENT,
  requestRow,
  seedRows,
  setRequests,
  warmTree,
} from "./child-request-support";

const SCOPE = {
  epicId: EPIC,
  chatId: PARENT,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <EpicSession>
      <ChatAttachmentScopeContext.Provider value={SCOPE}>
        {props.children}
      </ChatAttachmentScopeContext.Provider>
    </EpicSession>
  );
}

function open(chatId: string, epicId: string) {
  return requestRow({
    chatId,
    requestKind: "permission",
    epicId,
    resolvedAt: null,
  });
}

beforeEach(() => {
  warmTree();
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  __resetHostNotificationsStoreForTests();
});

describe("useChildChatRequests", () => {
  it("asks only for descendant agents with an open permission row, at any depth", () => {
    seedRows([
      open("child", EPIC),
      open("grandchild", EPIC),
      open("thread", EPIC),
      open("stranger-agent", EPIC),
      open("cross", "epic-other"),
      requestRow({
        chatId: "resolved",
        requestKind: "permission",
        epicId: EPIC,
        resolvedAt: 5,
      }),
      requestRow({
        chatId: "asked-input",
        requestKind: "input",
        epicId: EPIC,
        resolvedAt: null,
      }),
    ]);
    const { result } = renderHook(() => useChildChatRequests(), {
      wrapper: Wrapper,
    });

    expect(result.current.asking).toEqual([
      { id: "child", hostId: "host-b", name: "Builder" },
      { id: "grandchild", hostId: "host-a", name: "Tester" },
    ]);
  });

  it("reads open permissions from the child's session, drops settled ones and questions, and holds steady", () => {
    seedRows([open("child", EPIC)]);
    const session = holdSession("child", "host-b", [
      permissionRequest("open-one", {}),
      permissionRequest("settled-one", { settlement: settlement({}) }),
      inputRequest("a-question", questionInput("Which?", []), {}),
    ]);
    const { result, rerender } = renderHook(() => useChildChatRequests(), {
      wrapper: Wrapper,
    });
    expect(result.current.requests.map((entry) => entry.request.id)).toEqual([
      "open-one",
    ]);
    expect(result.current.requests[0].chat.hostId).toBe("host-b");

    const before = result.current.requests;
    act(() => {
      session.store.setState({ runStatus: "running" });
    });
    rerender();
    expect(result.current.requests).toBe(before);

    setRequests(session, []);
    expect(result.current.requests).toEqual([]);
  });
});
