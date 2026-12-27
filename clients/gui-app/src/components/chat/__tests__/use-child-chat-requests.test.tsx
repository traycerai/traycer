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
  approvalRow,
  EPIC,
  EpicSession,
  holdSession,
  PARENT,
  requestRow,
  seedRows,
  setApprovals,
  setRequests,
  waitingCommand,
  waitingEdit,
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

  it("lists a child whose chat is open here before its notice arrives, once it holds something to answer", () => {
    const child = holdSession("child", "host-b", [
      inputRequest("a-question", questionInput("Which?", []), {}),
    ]);
    holdSession("stranger-agent", "host-a", [permissionRequest("theirs", {})]);
    const { result } = renderHook(() => useChildChatRequests(), {
      wrapper: Wrapper,
    });
    const asking = () => result.current.asking.map((chat) => chat.id);
    setApprovals(
      child,
      [waitingCommand("judged", { reviewing: "checking" })],
      [],
    );
    expect(asking()).toEqual([]);

    setApprovals(child, [waitingCommand("command", {})], []);
    expect(asking()).toEqual(["child"]);
    expect(result.current.approvals.map(({ card }) => card.approvalId)).toEqual(
      ["command"],
    );

    setApprovals(child, [], []);
    expect(asking()).toEqual([]);
    setRequests(child, [permissionRequest("open-one", {})]);
    expect(asking()).toEqual(["child"]);
  });

  it("reads the approvals a child's turn waits on, but not a plan or a call still with the judge", () => {
    seedRows([approvalRow("child"), approvalRow("stranger-agent")]);
    const session = holdSession("child", "host-b", []);
    setApprovals(
      session,
      [
        waitingCommand("command", {}),
        waitingCommand("plan", { kind: "plan", planId: "plan-1" }),
        waitingCommand("judged", { reviewing: "checking" }),
      ],
      [waitingEdit("edit", ["/repo/a.ts"])],
    );
    const { result, rerender } = renderHook(() => useChildChatRequests(), {
      wrapper: Wrapper,
    });

    expect(result.current.asking.map((chat) => chat.id)).toEqual(["child"]);
    expect(result.current.requests).toEqual([]);
    expect(
      result.current.approvals.map(({ kind, card, chat }) => [
        kind,
        card.approvalId,
        chat.hostId,
      ]),
    ).toEqual([
      ["tool", "command", "host-b"],
      ["fileEdit", "edit", "host-b"],
    ]);

    const before = result.current.approvals;
    act(() => {
      session.store.setState({ runStatus: "running" });
    });
    rerender();
    expect(result.current.approvals).toBe(before);

    setApprovals(session, [], []);
    expect(result.current.approvals).toEqual([]);
  });
});
