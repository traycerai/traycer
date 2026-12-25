import type {
  ChatSearchChatMatch,
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
  ChatSearchResponse,
} from "@traycer/protocol/host/chat-search/schemas";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  searchChats,
  searchOneChat,
  type Remote,
  type SearchBase,
} from "../run";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const base: SearchBase = {
  query: "relay",
  scope: { kind: "all-accessible-tasks" },
  tiers: null,
  roleFilter: "any",
  dateRange: null,
  harness: null,
  mode: "ranked",
};

function chat(chatId: string): ChatSearchChatMatch {
  return {
    epicId: "task",
    ownerUserId: "user",
    chatId,
    title: chatId,
    lifecycleState: "active",
    updatedAt: 1,
    mark: null,
    titleHighlights: [],
    messageMatchCount: 0,
  };
}

function hit(messageId: string): ChatSearchMessageHit {
  return {
    messageId,
    tier: "user",
    createdAt: 1,
    interAgent: false,
    truncated: false,
    snippet: { text: messageId, highlights: [] },
  };
}

function group(
  chatId: string,
  messages: ChatSearchMessageHit[],
): ChatSearchMessageMatch {
  return {
    epicId: "task",
    ownerUserId: "user",
    chatId,
    title: chatId,
    lifecycleState: "active",
    updatedAt: 1,
    mark: null,
    matchCount: 7,
    best: hit("best"),
    messages,
  };
}

function page(overrides: Partial<ChatSearchResponse>): ChatSearchResponse {
  return {
    chatMatches: [],
    chatNextCursor: null,
    messageMatches: [],
    messageNextCursor: null,
    indexState: "complete",
    ...overrides,
  };
}

function refusal(code: "FORBIDDEN" | "E_HOST_UNSUPPORTED"): HostRpcError {
  return new HostRpcError({
    code,
    message: "Refused.",
    requestId: "request",
    method: "chat.search",
    fatalDetails: null,
  });
}

function connection(minor: number) {
  const controller = new AbortController();
  const sendUnary = vi.fn();
  const remote: Remote = {
    session: { sendUnary },
    streamClient: new FakeStreamClient(true),
    hostId: "host",
    userId: "user",
    signal: controller.signal,
    unaryVersion: () => ({ major: 1, minor }),
    connection: {
      get: () => ({ state: "connected", since: 0, refusal: null }),
      subscribe: () => () => undefined,
      retry: () => undefined,
    },
  };
  const request = (call: number): unknown => sendUnary.mock.calls[call][1];
  return { remote, controller, sendUnary, request };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

function ids(rows: readonly { readonly chatId: string }[]) {
  return rows.map((row) => row.chatId);
}

it("continues one section from its cursor and lists a chat once across pages", async () => {
  const { remote, sendUnary, request } = connection(2);
  sendUnary
    .mockResolvedValueOnce(
      page({
        chatMatches: [chat("a")],
        chatNextCursor: "c1",
        messageMatches: [group("b", [hit("1")])],
        messageNextCursor: "m1",
      }),
    )
    .mockResolvedValueOnce(
      page({
        messageMatches: [
          group("a", [hit("2")]),
          group("b", [hit("3")]),
          group("c", [hit("4")]),
        ],
      }),
    );
  const run = searchChats(remote, base);
  run.subscribe(() => undefined);
  await settle();
  run.more("messages");
  await settle();
  expect(request(1)).toMatchObject({
    chatCursor: null,
    chatLimit: null,
    messageCursor: "m1",
  });
  const state = run.get();
  if (state.kind !== "ready") throw new Error(state.kind);
  expect(ids(state.results.chatMatches)).toEqual(["a"]);
  expect(ids(state.results.messageMatches)).toEqual(["b", "c"]);
  expect(state.results.chatNextCursor).toBe("c1");
  expect(state.results.messageNextCursor).toBeNull();
});

it("asks an older computer for one row of the section it is not continuing", async () => {
  const { remote, sendUnary, request } = connection(1);
  sendUnary
    .mockResolvedValueOnce(
      page({ chatMatches: [chat("a")], chatNextCursor: "c1" }),
    )
    .mockResolvedValueOnce(page({ chatMatches: [chat("b")] }));
  const run = searchChats(remote, base);
  run.subscribe(() => undefined);
  await settle();
  run.more("chats");
  await settle();
  expect(request(1)).toMatchObject({
    chatCursor: "c1",
    messageCursor: null,
    messageLimit: 1,
  });
});

it("sends one request however often more is pressed while it is loading", async () => {
  const { remote, sendUnary } = connection(2);
  const next = Promise.withResolvers<ChatSearchResponse>();
  sendUnary
    .mockResolvedValueOnce(
      page({ chatMatches: [chat("a")], chatNextCursor: "c1" }),
    )
    .mockReturnValueOnce(next.promise);
  const run = searchChats(remote, base);
  run.subscribe(() => undefined);
  await settle();
  run.more("chats");
  run.more("chats");
  expect(sendUnary).toHaveBeenCalledTimes(2);
  expect(run.get()).toMatchObject({ kind: "ready", loadingMore: true });
  next.resolve(page({}));
  await settle();
});

it("reads past empty pages until a row turns up", async () => {
  const { remote, sendUnary } = connection(2);
  sendUnary
    .mockResolvedValueOnce(page({ messageNextCursor: "m1" }))
    .mockResolvedValueOnce(page({ messageNextCursor: "m2" }))
    .mockResolvedValueOnce(page({ messageMatches: [group("b", [hit("1")])] }));
  const run = searchChats(remote, base);
  const kinds: string[] = [];
  run.subscribe(() => kinds.push(run.get().kind));
  await settle();
  expect(kinds).toEqual(["loading", "loading", "ready"]);
  expect(sendUnary).toHaveBeenCalledTimes(3);
});

it("keeps the rows when a next page is refused, and asks for it again on demand", async () => {
  const { remote, sendUnary, request } = connection(2);
  sendUnary
    .mockResolvedValueOnce(
      page({ chatMatches: [chat("a")], chatNextCursor: "c1" }),
    )
    .mockRejectedValueOnce(refusal("FORBIDDEN"))
    .mockResolvedValueOnce(page({ chatMatches: [chat("b")] }));
  const run = searchChats(remote, base);
  run.subscribe(() => undefined);
  await settle();
  run.more("chats");
  await settle();
  const failed = run.get();
  if (failed.kind !== "ready") throw new Error(failed.kind);
  expect(failed.moreError).toBe("chats");
  expect(ids(failed.results.chatMatches)).toEqual(["a"]);

  run.more("chats");
  await settle();
  expect(request(2)).toMatchObject({ chatCursor: "c1" });
  const loaded = run.get();
  if (loaded.kind !== "ready") throw new Error(loaded.kind);
  expect(loaded.moreError).toBeNull();
  expect(ids(loaded.results.chatMatches)).toEqual(["a", "b"]);
});

it.each([
  ["FORBIDDEN", { kind: "error", message: "Refused." }],
  ["E_HOST_UNSUPPORTED", { kind: "unsupported" }],
] as const)("does not ask again after %s", async (code, expected) => {
  const { remote, sendUnary } = connection(2);
  sendUnary.mockRejectedValue(refusal(code));
  const run = searchChats(remote, base);
  run.subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(run.get()).toEqual(expected);
  expect(sendUnary).toHaveBeenCalledTimes(1);
});

it("keeps asking a computer that is out of reach, and says so after three failures", async () => {
  const { remote, sendUnary } = connection(2);
  sendUnary.mockRejectedValue(new Error("offline"));
  const run = searchChats(remote, base);
  run.subscribe(() => undefined);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(run.get()).toEqual({ kind: "loading", failing: false });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(run.get()).toEqual({ kind: "loading", failing: true });
  sendUnary.mockResolvedValue(page({ chatMatches: [chat("a")] }));
  await vi.advanceTimersByTimeAsync(4_000);
  expect(run.get()).toMatchObject({ kind: "ready" });
  expect(sendUnary).toHaveBeenCalledTimes(4);
});

it("asks a still-indexing computer again until it finds something", async () => {
  const { remote, sendUnary } = connection(2);
  sendUnary
    .mockResolvedValueOnce(page({ indexState: "partial" }))
    .mockResolvedValueOnce(page({ chatMatches: [chat("a")] }));
  const run = searchChats(remote, base);
  run.subscribe(() => undefined);
  await settle();
  expect(run.get()).toMatchObject({ kind: "ready", indexing: true });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(run.get()).toMatchObject({ kind: "ready", indexing: false });
  expect(sendUnary).toHaveBeenCalledTimes(2);
});

it("stops retrying when the last listener leaves", async () => {
  const { remote, sendUnary } = connection(2);
  sendUnary.mockRejectedValue(new Error("offline"));
  const run = searchChats(remote, base);
  const leaveFirst = run.subscribe(() => undefined);
  const leaveLast = run.subscribe(() => undefined);
  await settle();
  leaveFirst();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(sendUnary).toHaveBeenCalledTimes(2);
  leaveLast();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sendUnary).toHaveBeenCalledTimes(2);
});

it("drops an answer that arrives after the connection ends", async () => {
  const { remote, controller, sendUnary } = connection(2);
  const answer = Promise.withResolvers<ChatSearchResponse>();
  sendUnary.mockReturnValueOnce(answer.promise);
  const run = searchChats(remote, base);
  const listener = vi.fn();
  run.subscribe(listener);
  controller.abort();
  answer.resolve(page({ chatMatches: [chat("a")] }));
  await settle();
  expect(sendUnary.mock.calls[0][3].aborted).toBe(true);
  expect(listener).not.toHaveBeenCalled();
  expect(run.get()).toEqual({ kind: "loading", failing: false });
});

it("loads one chat's matches page by page and keeps them when a page fails", async () => {
  const { remote, sendUnary, request } = connection(2);
  sendUnary
    .mockResolvedValueOnce(
      page({
        messageMatches: [group("b", [hit("1"), hit("2")])],
        messageNextCursor: "m1",
      }),
    )
    .mockRejectedValueOnce(refusal("FORBIDDEN"))
    .mockResolvedValueOnce(
      page({ messageMatches: [group("b", [hit("2"), hit("3")])] }),
    );
  const run = searchOneChat(remote, base, "task", "b");
  run.subscribe(() => undefined);
  await settle();
  expect(request(0)).toMatchObject({
    scope: { kind: "chat", epicId: "task", chatId: "b" },
    messageCursor: null,
  });
  run.more();
  await settle();
  expect(run.get()).toMatchObject({ kind: "ready", moreError: true });
  run.more();
  await settle();
  const state = run.get();
  if (state.kind !== "ready") throw new Error(state.kind);
  expect(state.messages.map((message) => message.messageId)).toEqual([
    "1",
    "2",
    "3",
  ]);
  expect(state).toMatchObject({
    matchCount: 7,
    nextCursor: null,
    moreError: false,
  });
});
