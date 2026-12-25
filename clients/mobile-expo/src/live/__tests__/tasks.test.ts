import "./browser-globals";
import { expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { createDesk, type RemoteLink } from "../computer";
import { listChats, listHistory } from "../tasks";

const epicId = "epic";
const chatId = "chat";
const userId = "user-1";

function connect() {
  const sendUnary = vi.fn();
  const remote: RemoteLink = {
    session: { sendUnary },
    streamClient: new FakeStreamClient(true),
    hostId: "host-1",
    userId,
    signal: new AbortController().signal,
    unaryVersion: () => null,
    connection: {
      get: () => ({ state: "connected", since: 0, refusal: null }),
      retry: () => undefined,
      subscribe: () => () => undefined,
    },
  };
  return { remote, sendUnary };
}

const light = {
  id: epicId,
  title: " Task ",
  initialUserPrompt: "",
  createdAt: 1,
  updatedAt: 5,
};

function chatRow() {
  return {
    chatId,
    title: " ",
    createdAt: 1,
    updatedAt: 2,
    ownerUserId: userId,
    origin: "own",
    originHostId: "previous-host",
    archived: false,
    pendingMove: false,
    evicted: false,
    parentChatId: null,
  };
}

it("defaults to recent account-wide epics and keeps factory metadata and pin order", async () => {
  const { remote, sendUnary } = connect();
  sendUnary.mockResolvedValueOnce({
    tasks: [
      { epic: null },
      {
        epic: { light: { ...light, updatedAt: 10 } },
        kind: "task",
        recentAt: 2,
      },
      { epic: { light: { ...light, title: "Duplicate" } } },
      {
        epic: {
          light: {
            ...light,
            id: "factory",
            title: " ",
            initialUserPrompt: " Build  a\nwidget ",
          },
        },
        kind: "factory",
        pinned: true,
        recentAt: 8,
      },
    ],
  });
  expect((await listHistory(remote, {})).tasks).toMatchObject([
    {
      id: "factory",
      title: "Build a widget",
      kind: "factory",
      pinned: true,
      createdAt: 1,
      updatedAt: 5,
      recentAt: 8,
    },
    { id: epicId, title: "Task", kind: "task", pinned: false, recentAt: 10 },
  ]);
  expect(sendUnary.mock.calls[0]?.slice(0, 2)).toEqual([
    "epic.listTasks",
    expect.objectContaining({
      sort: "recent",
      limit: 20,
      filters: { taskType: "epic" },
    }),
  ]);
});

it("passes explicit history filters and sort through pagination and stops a repeated cursor", async () => {
  const { remote, sendUnary } = connect();
  const filters = { query: "  widget ", chatHostIds: ["host-2"] };
  const facets = {
    repos: [],
    workspaces: [],
    ownershipScopes: [],
    chatHosts: [{ hostId: "host-2", count: 3 }],
  };
  const page = { tasks: [], hasMore: true, nextCursor: "next" };
  sendUnary
    .mockResolvedValueOnce({ ...page, facets })
    .mockResolvedValueOnce(page);
  const first = await listHistory(remote, { filters, sort: "last-viewed" });
  expect(first).toMatchObject({ nextCursor: "next", facets });
  const second = await listHistory(remote, {
    cursor: first.nextCursor,
    filters,
    sort: "last-viewed",
  });
  expect(sendUnary.mock.calls[1]?.[1]).toMatchObject({
    cursor: "next",
    filters: { query: "widget", chatHostIds: ["host-2"], taskType: "epic" },
    sort: "last-viewed",
  });
  expect(second.nextCursor).toBeNull();
});

it("keeps active personal chat records, including cold records, separate from archived and other accounts", async () => {
  const { remote, sendUnary } = connect();
  const row = chatRow();
  sendUnary.mockResolvedValue({
    kind: "snapshot",
    chats: [
      { ...row, chatKind: "bot", title: " Chat ", parentChatId: "artifact" },
      {
        ...row,
        chatId: "archived",
        chatKind: "thread",
        archived: true,
        updatedAt: 4,
      },
      { ...row, chatId: "agent", chatKind: "agent", updatedAt: 3 },
      { ...row, chatId: "team-run", ownerUserId: "team", updatedAt: 1 },
      {
        ...row,
        chatId: "other",
        ownerUserId: "other-user",
        origin: "foreign",
      },
      { ...row, chatId: "replica", origin: "foreign", originHostId: "host-1" },
      { ...row, chatId: "evicted", evicted: true },
      { ...row, chatId: "moving", pendingMove: true },
    ],
  });
  expect(await listChats(remote, epicId)).toMatchObject([
    { id: "archived", archived: true, kind: "thread", title: "New thread" },
    { id: "agent", archived: false, kind: "worker", title: "Untitled worker" },
    { id: chatId, kind: "bot", title: "Chat", createdAt: 1, updatedAt: 2 },
    { id: "evicted", kind: "bot", archived: false },
    { id: "team-run", kind: "bot" },
  ]);
  const desk = createDesk(remote, {
    hostId: remote.hostId,
    servingHostId: remote.hostId,
    userId,
    scopeKey: remote.hostId,
    openStream: () => {
      throw new Error("Nothing is opened here.");
    },
    onAuthError: () => undefined,
  });
  expect((await desk.chats(epicId)).map((chat) => chat.id)).toEqual([
    "agent",
    chatId,
    "evicted",
    "team-run",
  ]);
});

it("infers legacy workers only from parents in the same owner's chats", async () => {
  const { remote, sendUnary } = connect();
  const row = chatRow();
  sendUnary.mockResolvedValueOnce({
    kind: "snapshot",
    chats: [
      row,
      { ...row, chatId: "worker", parentChatId: row.chatId },
      {
        ...row,
        chatId: "thread",
        threadOf: row.chatId,
        parentChatId: row.chatId,
      },
      { ...row, chatId: "unknown", parentChatId: "external" },
      {
        ...row,
        chatId: "external",
        ownerUserId: "other-user",
        origin: "foreign",
      },
    ],
  });
  expect(await listChats(remote, epicId)).toMatchObject([
    { id: row.chatId, kind: "bot", title: "New bot" },
    { id: "thread", kind: "thread", threadOf: row.chatId },
    { id: "unknown", kind: undefined, title: "Untitled agent" },
    { id: "worker", kind: "worker", parentId: row.chatId },
  ]);
});

it("lists chats of both personal computers and names the other one's", async () => {
  const { remote, sendUnary } = connect();
  sendUnary.mockResolvedValueOnce({
    kind: "snapshot",
    chats: Array.from({ length: 6 }, (_, index) => ({
      ...chatRow(),
      chatId: `bot-${index}`,
      chatKind: "bot",
      origin: index < 3 ? "own" : "foreign",
      originHostId: "host-2",
    })),
  });
  const chats = await listChats(remote, epicId);
  expect(chats.map((chat) => [chat.id, chat.remoteHostId])).toEqual([
    ["bot-0", undefined],
    ["bot-1", undefined],
    ["bot-2", undefined],
    ["bot-3", "host-2"],
    ["bot-4", "host-2"],
    ["bot-5", "host-2"],
  ]);
});

it("preserves team, local and shared placement from the host listing", async () => {
  const { remote, sendUnary } = connect();
  function row(id: string) {
    return {
      epic: {
        light: {
          id,
          title: id,
          initialUserPrompt: "",
          status: "active",
          createdAt: 1,
          updatedAt: 10,
          createdBy: userId,
        },
      },
    };
  }
  sendUnary.mockResolvedValueOnce({
    tasks: [
      { ...row("factory"), kind: "factory", ownerEnvironmentId: "team" },
      { ...row("local"), home: "local" },
      row("shared"),
    ],
  });
  const { tasks } = await listHistory(remote, {});
  expect(tasks.map((task) => task.placement)).toMatchObject([
    { kind: "factory", ownerEnvironmentId: "team" },
    { homeLocal: true, localHostId: remote.hostId },
    {},
  ]);
});
