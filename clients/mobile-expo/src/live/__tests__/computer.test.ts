import {
  groupTaskList,
  taskListEnvironments,
  tickedEnvironmentIds,
} from "../../../../gui-app/src/components/layout/tabs/side-strip/task-list-grouping";
import {
  assistantTurn,
  sendToPerson,
  userMessage,
} from "@traycer/protocol/persistence/chat-transcript/__tests__/support/focused-records";
import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import { assert, expect, it, onTestFinished, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  IDS,
  snapshotEnvelope,
} from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import {
  chatSubscribeClientFrameSchema,
  chatSubscribeWindowedClientFrameSchema,
  chatSubscribeV154,
  chatSubscribeV156,
  type ChatRunSettings,
  openChatWindowedSnapshotSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { Conversation } from "../../client";
import { readOpenTasks, restoreWorkspace } from "../../ui/openTasks";
import type { Saved } from "../../ui/startup";
import { visibleMessages } from "../transcript";
import { createComputer } from "../computer";
import { listChats, listHistory, resolveChatOwner } from "../tasks";

vi.mock("expo-secure-store", () => ({}));

const address = { ...IDS, hasBinaryPayload: false };
const sender = { type: "user", userId: "user-1" };
const settings: ChatRunSettings = {
  harnessId: "codex",
  model: "host-model",
  permissionMode: "supervised",
  reasoningEffort: "high",
  agentMode: "epic",
  profileId: "host-profile",
  serviceTier: null,
  ultracode: false,
};

function paragraph(text: string) {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function connect() {
  const session = { start: vi.fn(), close: vi.fn(), sendUnary: vi.fn() };
  const streamClient = new FakeStreamClient(true);
  const computer = createComputer(
    { session, streamClient },
    "host-1",
    sender.userId,
    "Test computer",
  );
  onTestFinished(() => computer.dispose());
  assert(computer.remote);
  return { computer, session, streamClient, remote: computer.remote };
}

function openChat(initialSettings: ChatRunSettings | null) {
  const { computer, session, streamClient } = connect();
  const states: Conversation[] = [];
  const thread = computer.open(IDS.epicId, IDS.chatId, (state) =>
    states.push(state),
  );
  const stream = streamClient.sessions[0];
  stream.negotiatedSchemaVersion = chatSubscribeV154.schemaVersion;
  const base = openChatWindowedSnapshotSchema.parse(
    snapshotEnvelope([], []).snapshot,
  );
  const snapshot = {
    ...base,
    chat: { ...base.chat, settings: initialSettings },
  };
  stream.emit({ ...address, kind: "snapshot", snapshot }, null);
  function approval() {
    const cards = states.at(-1)?.approvals;
    assert(cards && cards.length === 1);
    return cards[0];
  }
  return {
    computer,
    session,
    streamClient,
    thread,
    stream,
    states,
    approval,
    snapshot,
  };
}

it("defaults to recent account-wide epics and keeps factory metadata and pin order", async () => {
  const { computer, session } = connect();
  const light = {
    id: IDS.epicId,
    title: " Task ",
    initialUserPrompt: "",
    createdAt: 1,
    updatedAt: 5,
  };
  session.sendUnary.mockResolvedValueOnce({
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
  expect(computer.name).toBe("Test computer");
  expect(await computer.tasks()).toMatchObject([
    {
      id: "factory",
      title: "Build a widget",
      kind: "factory",
      pinned: true,
      createdAt: 1,
      updatedAt: 5,
      recentAt: 8,
    },
    {
      id: IDS.epicId,
      title: "Task",
      kind: "task",
      pinned: false,
      recentAt: 10,
    },
  ]);
  expect(session.sendUnary.mock.calls[0].slice(0, 2)).toEqual([
    "epic.listTasks",
    expect.objectContaining({
      sort: "recent",
      limit: 20,
      filters: { taskType: "epic" },
    }),
  ]);
});

it("passes explicit history filters and sort through pagination and stops a repeated cursor", async () => {
  const { remote, session } = connect();
  const filters = { query: "  widget ", chatHostIds: ["host-2"] };
  const facets = {
    repos: [],
    workspaces: [],
    ownershipScopes: [],
    chatHosts: [{ hostId: "host-2", count: 3 }],
  };
  const page = { tasks: [], hasMore: true, nextCursor: "next" };
  session.sendUnary
    .mockResolvedValueOnce({ ...page, facets })
    .mockResolvedValueOnce(page);
  const first = await listHistory(remote, { filters, sort: "last-viewed" });
  expect(first).toMatchObject({ nextCursor: "next", facets });
  const second = await listHistory(remote, {
    cursor: first.nextCursor,
    filters,
    sort: "last-viewed",
  });
  expect(session.sendUnary.mock.calls[1][1]).toMatchObject({
    cursor: "next",
    filters: { query: "widget", chatHostIds: ["host-2"], taskType: "epic" },
    sort: "last-viewed",
  });
  expect(second.nextCursor).toBeNull();
});

function chatRow() {
  return {
    chatId: IDS.chatId,
    title: " ",
    createdAt: 1,
    updatedAt: 2,
    ownerUserId: sender.userId,
    origin: "own",
    originHostId: "previous-host",
    archived: false,
    pendingMove: false,
    evicted: false,
    parentChatId: null,
  };
}

function savedWorkspace() {
  const { computer, remote, session } = connect();
  const saved: Saved = {
    account: remote.userId,
    host: remote.hostId,
    ids: ["restricted", IDS.epicId],
    focus: { taskId: IDS.epicId, chatId: IDS.chatId, panel: "bots" },
  };
  const light = {
    id: IDS.epicId,
    title: "Older task",
    createdAt: 1,
    updatedAt: 2,
  };
  session.sendUnary.mockResolvedValueOnce({
    tasks: {
      [IDS.epicId]: { status: "found", task: { epic: { light } } },
      restricted: { status: "unknown", reason: "denied" },
    },
  });
  return { computer, session, saved, light };
}

it("restores an older tab and its exact chat by ID without paging through History", async () => {
  const { computer, session, saved, light } = savedWorkspace();
  const row = chatRow();
  session.sendUnary.mockResolvedValueOnce({
    kind: "snapshot",
    chats: [
      { ...row, chatId: "newer", updatedAt: 10 },
      { ...row, title: "Saved chat", chatKind: "bot" },
    ],
  });
  expect(await restoreWorkspace(computer, saved)).toMatchObject({
    tabs: [light],
    page: {
      type: "task",
      task: light,
      chat: { id: IDS.chatId, title: "Saved chat" },
      panel: "bots",
    },
  });
  expect(session.sendUnary.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    ["epic.getTaskContexts", { taskIds: saved.ids }],
    ["epic.listChatRecords", expect.objectContaining({ epicId: IDS.epicId })],
  ]);
});

it("keeps verified tabs on a failed chat lookup", async () => {
  const { computer, session, saved, light } = savedWorkspace();
  session.sendUnary.mockRejectedValueOnce(new Error("Disconnected"));
  const restored = await restoreWorkspace(computer, saved);
  expect(restored).toMatchObject({
    tabs: [light],
    unresolved: [],
    page: { type: "create" },
  });
});

it("preserves unresolved tab ids for recovery and removes confirmed missing tabs", async () => {
  const { computer, session, remote } = connect();
  session.sendUnary.mockResolvedValueOnce({
    tasks: {
      gone: { status: "confirmed-absent" },
      slow: { status: "unknown", reason: "transport" },
    },
  });
  const result = await restoreWorkspace(computer, {
    account: remote.userId,
    host: remote.hostId,
    ids: ["gone", "slow", "unanswered"],
    focus: null,
  });
  expect(result).toMatchObject({
    tabs: [],
    unresolved: ["slow", "unanswered"],
  });
  const light = { id: "slow", title: "Recovered", createdAt: 1, updatedAt: 1 };
  session.sendUnary.mockResolvedValueOnce({
    tasks: {
      slow: { status: "found", task: { epic: { light } } },
      unanswered: { status: "confirmed-absent" },
    },
  });
  assert(result.unresolved);
  expect(await readOpenTasks(remote, result.unresolved)).toMatchObject({
    tabs: [light],
    unresolved: [],
  });
  expect(session.sendUnary.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    "epic.getTaskContexts",
    { taskIds: ["slow", "unanswered"] },
  ]);
});

it("drops an inaccessible focused tab without requesting its chats", async () => {
  const { computer, session, saved, light } = savedWorkspace();
  saved.focus = { taskId: "restricted", chatId: IDS.chatId, panel: "bots" };
  expect(await restoreWorkspace(computer, saved)).toMatchObject({
    tabs: [light],
    page: { type: "create", kind: "task", task: null },
  });
  expect(session.sendUnary).toHaveBeenCalledOnce();
});

it.each(["host", "account"] as const)(
  "skips host requests when saved tabs belong to another %s",
  async (field) => {
    const { computer, session, saved } = savedWorkspace();
    expect(
      await restoreWorkspace(computer, { ...saved, [field]: "different" }),
    ).toEqual({
      tabs: [],
      page: { type: "create", kind: "task", task: null },
    });
    expect(session.sendUnary).not.toHaveBeenCalled();
  },
);

it("keeps active personal chat records, including cold records, separate from archived and other accounts", async () => {
  const { computer, remote, session } = connect();
  const row = chatRow();
  session.sendUnary.mockResolvedValue({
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
      { ...row, chatId: "other", ownerUserId: "other-user" },
      { ...row, chatId: "replica", origin: "foreign", originHostId: "host-1" },
      { ...row, chatId: "evicted", evicted: true },
      { ...row, chatId: "moving", pendingMove: true },
    ],
  });
  expect(await listChats(remote, IDS.epicId)).toMatchObject([
    { id: "archived", archived: true, kind: "thread", title: "New thread" },
    { id: "agent", archived: false, kind: "worker", title: "Untitled worker" },
    { id: IDS.chatId, kind: "bot", title: "Chat", createdAt: 1, updatedAt: 2 },
    { id: "evicted", kind: "bot", archived: false },
  ]);
  expect((await computer.chats(IDS.epicId)).map((chat) => chat.id)).toEqual([
    "agent",
    IDS.chatId,
    "evicted",
  ]);
});

it("infers legacy workers only from parents in the same owner's chats", async () => {
  const { computer, session } = connect();
  const row = chatRow();
  session.sendUnary.mockResolvedValueOnce({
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
      { ...row, chatId: "external", ownerUserId: "other-user" },
    ],
  });
  expect(await computer.chats(IDS.epicId)).toMatchObject([
    { id: row.chatId, kind: "bot", title: "New bot" },
    { id: "thread", kind: "thread", threadOf: row.chatId },
    { id: "unknown", kind: undefined, title: "Untitled agent" },
    { id: "worker", kind: "worker", parentId: row.chatId },
  ]);
});

it("renders an accepted prompt and accumulates only top-level assistant text", () => {
  const { stream, states } = openChat(settings);
  const content = { type: "doc", content: [paragraph("Hello")] };
  stream.emit(
    {
      ...address,
      kind: "messageAccepted",
      message: {
        role: "user",
        messageId: "prompt",
        sender,
        timestamp: 1,
        sessionAnchor: null,
        message: { kind: "user", content },
      },
    },
    null,
  );
  for (const event of [
    { type: "turn.started", turnId: "turn" },
    { type: "text.delta", delta: "Hi" },
    { type: "text.delta", delta: "hidden", parentBlockId: "tool" },
    { type: "text.delta", delta: " there" },
  ]) {
    stream.emit(
      {
        ...address,
        kind: "blockDelta",
        event: { blockId: "reply", timestamp: 2, ...event },
      },
      null,
    );
  }
  expect(states.at(-1)?.messages).toMatchObject([
    { role: "user", text: "Hello", timestamp: 1 },
    { role: "activity", text: "Hi there" },
  ]);
});

it("keeps image-only posts and files alongside their captions in Focused", () => {
  const { stream, states } = openChat(settings);
  const hash = "a".repeat(64);
  const image = {
    type: "imageAttachment",
    attrs: { hash, fileName: "result.png" },
  };
  const file = { type: "fileAttachment", attrs: { fileName: "report.pdf" } };
  const posts = [
    { type: "attachmentGroup", content: [image] },
    { type: "paragraph", content: [{ type: "text", text: "Report" }, file] },
  ];
  posts.forEach((node, index) =>
    stream.emit(
      {
        ...address,
        kind: "messageAccepted",
        message: {
          role: "user",
          messageId: "attachment-" + index,
          sender,
          timestamp: 25 + index,
          sessionAnchor: null,
          message: { kind: "user", content: { type: "doc", content: [node] } },
        },
      },
      null,
    ),
  );
  const current = states.at(-1);
  assert(current);
  expect(visibleMessages(current.messages, true)).toMatchObject([
    {
      role: "user",
      text: "",
      attachments: [{ name: "result.png", image: true, hash }],
    },
    {
      role: "user",
      text: "Report",
      attachments: [{ name: "report.pdf", image: false }],
    },
  ]);
});

it("shows completed replies to the person exactly once, keeping work in Detailed", () => {
  const { stream, states } = openChat(settings);
  function emit(event: object) {
    stream.emit(
      {
        ...address,
        kind: "blockDelta",
        event: { timestamp: 13, toolName: "reply", blockId: "out", ...event },
      },
      null,
    );
  }
  const send = {
    receiverAgentId: "person",
    message: "Ready",
    expectReply: false,
    responseId: null,
  };
  emit({ type: "turn.started", turnId: "session" });
  emit({ type: "text.delta", blockId: "work", delta: "Looking up the result" });
  emit({ type: "tool_call.started", agentMessageSend: send, startedAt: 10 });
  function read(focused: boolean) {
    const latest = states.at(-1);
    assert(latest);
    return visibleMessages(latest.messages, focused);
  }
  expect(read(true)).toEqual([]);
  emit({ type: "tool_call.completed", agentMessageSend: null });
  emit({ type: "tool_call.completed", agentMessageSend: send });
  emit({
    type: "tool_call.completed",
    blockId: "other",
    agentMessageSend: { ...send, receiverAgentId: "worker" },
  });
  emit({
    type: "tool_call.errored",
    blockId: "failed",
    agentMessageSend: send,
    error: "Delivery failed",
  });
  emit({
    type: "tool_call.completed",
    blockId: "second",
    parentBlockId: "child",
    agentMessageSend: { ...send, message: "Update" },
  });
  expect(read(true)).toMatchObject([
    { role: "assistant", text: "Ready", timestamp: 10 },
    { text: "Update" },
  ]);
  expect(read(false).map((m) => m.text)).toEqual([
    "Looking up the result",
    "Ready",
    "Update",
  ]);
});

it("keeps worker reports out of Focused and attributes them in Detailed", () => {
  const { stream, states } = openChat(settings);
  const reply = { expectsReply: false };
  stream.emit(
    {
      ...address,
      kind: "messageAccepted",
      message: {
        role: "user",
        messageId: "note",
        timestamp: 25,
        sessionAnchor: null,
        sender: {
          type: "agent",
          agentId: "test",
          displayName: "Tester",
          harnessId: "codex",
          reply,
        },
        message: {
          kind: "agent",
          fromAgentId: "test",
          senderTitle: "Review",
          senderHarnessId: null,
          reply,
          content: { type: "doc", content: [paragraph("Review complete")] },
        },
      },
    },
    null,
  );
  const state = states.at(-1);
  assert(state);
  expect(visibleMessages(state.messages, false)).toMatchObject([
    { role: "activity", author: "Review", text: "Review complete" },
  ]);
  expect(visibleMessages(state.messages, true)).toEqual([]);
});

it("opens a byte-limited snapshot without flashing a reply before its prompt and preserves both on refresh", () => {
  const { stream, thread, states, snapshot } = openChat(settings);
  const tail = {
    fromOrdinal: 1,
    messages: [assistantTurn([sendToPerson({ blockId: "answer" })], "turn")],
    events: [],
  };
  const frame = {
    ...address,
    kind: "snapshot",
    snapshot: {
      ...snapshot,
      transcriptEpoch: 7,
      rowCount: 2,
      indexRevision: null,
      tail,
    },
  };
  const start = states.length;
  stream.emit(frame, null);
  expect(states.slice(start).some((state) => state.messages.length === 1)).toBe(
    false,
  );
  const page = chatSubscribeWindowedClientFrameSchema.parse(
    stream.sentFrames.at(-1),
  );
  assert(page.kind === "loadRange");
  expect(page.request).toMatchObject({
    epoch: 7,
    fromOrdinal: 0,
    toOrdinal: 0,
  });
  const prompt = userMessage("first", sender, {
    type: "doc",
    content: [paragraph("Question")],
  });
  stream.emit(
    {
      ...address,
      kind: "range",
      range: {
        requestId: page.request.requestId,
        epoch: 7,
        fromOrdinal: 0,
        rowIds: ["first"],
        messages: [prompt],
        events: [],
        reachedStart: true,
        reachedEnd: false,
      },
    },
    null,
  );
  const complete = states.at(-1)?.messages;
  expect(complete?.map((m) => m.text)).toEqual(["Question", "done"]);
  thread.refresh?.();
  stream.emit(frame, null);
  expect(states.at(-1)?.messages).toEqual(complete);
  expect(stream.sentFrames.at(-1)).toMatchObject({ kind: "resnapshot" });
  stream.emit(
    {
      ...frame,
      snapshot: {
        ...frame.snapshot,
        transcriptEpoch: 8,
        rowCount: 0,
        tail: { fromOrdinal: 0, messages: [], events: [] },
      },
    },
    null,
  );
  expect(states.at(-1)?.messages).toEqual([]);
});
it("shows a complete assistant-only conversation immediately and ignores a late range from another epoch", () => {
  const { stream, states, snapshot } = openChat(settings);
  const frame = {
    ...address,
    kind: "snapshot",
    snapshot: {
      ...snapshot,
      transcriptEpoch: 7,
      indexRevision: null,
      rowCount: 1,
      tail: { fromOrdinal: 1, messages: [], events: [] },
    },
  };
  stream.emit(frame, null);
  const old = chatSubscribeWindowedClientFrameSchema.parse(
    stream.sentFrames.at(-1),
  );
  assert(old.kind === "loadRange");
  const tail = {
    fromOrdinal: 0,
    messages: [assistantTurn([sendToPerson({ blockId: "hello" })], "welcome")],
    events: [],
  };
  stream.emit(
    { ...frame, snapshot: { ...frame.snapshot, transcriptEpoch: 8, tail } },
    null,
  );
  stream.emit(
    {
      ...address,
      kind: "range",
      range: {
        requestId: old.request.requestId,
        epoch: 7,
        fromOrdinal: 0,
        rowIds: ["first"],
        messages: [
          userMessage("first", sender, {
            type: "doc",
            content: [paragraph("Old")],
          }),
        ],
        events: [],
        reachedStart: true,
        reachedEnd: true,
      },
    },
    null,
  );
  expect(states.at(-1)?.messages.map((m) => m.text)).toEqual(["done"]);
  expect(stream.sentFrames).toHaveLength(1);
});

it("keeps the old frame during a gapped foreground refresh and requests the missing recent rows", () => {
  const { stream, states, thread, snapshot } = openChat(settings);
  const message = userMessage("old", sender, {
    type: "doc",
    content: [paragraph("Before sleep")],
  });
  const frame = {
    ...address,
    kind: "snapshot",
    snapshot: {
      ...snapshot,
      indexRevision: null,
      rowCount: 1,
      tail: { fromOrdinal: 0, messages: [message], events: [] },
    },
  };
  stream.emit(frame, null);
  thread.refresh?.();
  const reply = assistantTurn([sendToPerson({ blockId: "new" })], "after");
  stream.emit(
    {
      ...frame,
      snapshot: {
        ...frame.snapshot,
        rowCount: 3,
        tail: { fromOrdinal: 2, messages: [reply], events: [] },
      },
    },
    null,
  );
  expect(states.at(-1)?.messages.map((m) => m.text)).toEqual(["Before sleep"]);
  const page = chatSubscribeWindowedClientFrameSchema.parse(
    stream.sentFrames.at(-1),
  );
  assert(page.kind === "loadRange");
  expect(page.request).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
  stream.emit(
    {
      ...address,
      kind: "range",
      range: {
        requestId: page.request.requestId,
        epoch: 0,
        fromOrdinal: 1,
        rowIds: ["p"],
        messages: [
          userMessage("p", sender, {
            type: "doc",
            content: [paragraph("While away")],
          }),
        ],
        events: [],
        reachedStart: false,
        reachedEnd: false,
      },
    },
    null,
  );
  expect(states.at(-1)?.messages.map((m) => m.text)).toEqual([
    "Before sleep",
    "While away",
    "done",
  ]);
});

it("accepts the continuing host revision after a rebuild and does not skip a missing row after a live write", () => {
  const { stream, thread, states, snapshot } = openChat(settings);
  const live = userMessage("live", sender, {
    type: "doc",
    content: [paragraph("Already accepted")],
  });
  const confirmed = {
    ...address,
    kind: "snapshot",
    snapshot: {
      ...snapshot,
      transcriptEpoch: 12,
      indexRevision: 65,
      rowCount: 1,
      tail: { fromOrdinal: 0, messages: [live], events: [] },
    },
  };
  stream.emit(confirmed, null);
  thread.refresh?.();
  stream.emit(
    { ...confirmed, snapshot: { ...confirmed.snapshot, indexRevision: null } },
    null,
  );
  stream.emit({ ...address, kind: "messageAccepted", message: live }, null);
  const entry = {
    rowId: "from-phone",
    role: "user",
    createdAt: 15,
    byteLength: 14,
    bodyDigest: "d",
  };
  const delta = {
    ...address,
    kind: "indexChanged",
    epoch: 12,
    indexRevision: 66,
    rowCount: 2,
    changes: [{ type: "appended", entries: [entry] }],
  };
  stream.emit(delta, null);
  const page = chatSubscribeWindowedClientFrameSchema.parse(
    stream.sentFrames.at(-1),
  );
  assert(page.kind === "loadRange");
  expect(page.request).toMatchObject({ fromOrdinal: 1, toOrdinal: 1 });
  stream.emit(
    {
      ...address,
      kind: "range",
      range: {
        requestId: page.request.requestId,
        epoch: 12,
        fromOrdinal: 1,
        rowIds: ["from-phone"],
        messages: [
          userMessage("reply", sender, {
            type: "doc",
            content: [paragraph("From another device")],
          }),
        ],
        events: [],
        reachedStart: false,
        reachedEnd: true,
      },
    },
    null,
  );
  stream.emit(delta, null);
  expect(states.at(-1)?.messages.map((m) => m.text)).toEqual([
    "Already accepted",
    "From another device",
  ]);
  expect(stream.sentFrames).toMatchObject([
    { kind: "resnapshot" },
    { kind: "loadRange" },
  ]);
});

it("requests preceding rows, joins truncated ranges and keeps a newer live message at the seam", () => {
  const { stream, thread, states, snapshot } = openChat(settings);
  function prompt(id: string, text: string) {
    return {
      role: "user",
      messageId: id,
      sender,
      timestamp: 1,
      sessionAnchor: null,
      message: {
        kind: "user",
        content: { type: "doc", content: [paragraph(text)] },
      },
    };
  }
  stream.emit(
    {
      ...address,
      kind: "snapshot",
      snapshot: {
        ...snapshot,
        transcriptEpoch: 2,
        indexRevision: null,
        rowCount: 4,
        tail: {
          fromOrdinal: 3,
          messages: [prompt("four", "Last")],
          events: [],
        },
      },
    },
    null,
  );
  thread.loadEarlier?.();
  const first = chatSubscribeWindowedClientFrameSchema.parse(
    stream.sentFrames.at(-1),
  );
  assert(first.kind === "loadRange");
  expect(first.request).toMatchObject({
    epoch: 2,
    fromOrdinal: 0,
    toOrdinal: 2,
  });
  function frame(
    requestId: string,
    fromOrdinal: number,
    rowIds: string[],
    messages: object[],
  ) {
    stream.emit(
      {
        ...address,
        kind: "range",
        range: {
          requestId,
          epoch: 2,
          fromOrdinal,
          rowIds,
          messages,
          events: [],
          reachedStart: fromOrdinal === 0,
          reachedEnd: false,
        },
      },
      null,
    );
  }
  frame(first.request.requestId, 0, ["one"], [prompt("one", "First")]);
  const second = chatSubscribeWindowedClientFrameSchema.parse(
    stream.sentFrames.at(-1),
  );
  assert(second.kind === "loadRange");
  expect(second.request).toMatchObject({ fromOrdinal: 1, toOrdinal: 2 });
  frame(first.request.requestId, 0, ["one"], [prompt("one", "Stale")]);
  frame(
    second.request.requestId,
    1,
    ["two", "three"],
    [
      prompt("two", "Second"),
      prompt("three", "Third"),
      prompt("four", "Outdated"),
    ],
  );
  expect(states.at(-1)?.messages.map((m) => m.text)).toEqual([
    "First",
    "Second",
    "Third",
    "Last",
  ]);
  expect(states.at(-1)?.earlier).toBeNull();
});
const sendAck = {
  ...address,
  kind: "actionAck",
  action: "send",
  status: "accepted",
  reason: null,
  code: null,
};

it("keeps a send pending across a held connection until the matching ack", async () => {
  const { thread, stream, states } = openChat(settings);
  expect(states.at(-1)).toMatchObject({ settings, readOnly: false });
  const sent = thread.send("Hello\r\nthere");
  const frame = chatSubscribeClientFrameSchema.parse(stream.sentFrames[0]);
  assert(frame.kind === "send");
  expect(frame).toMatchObject({
    ...address,
    sender,
    settings,
    content: { type: "doc", content: [paragraph("Hello"), paragraph("there")] },
  });
  stream.emitContinuityStatus("reconnecting", "held");
  expect(states.at(-1)?.status).toBe("reconnecting");
  stream.emitContinuityStatus("open", "continued");
  expect(states.at(-1)?.status).toBe("ready");
  stream.emit(
    { ...sendAck, clientActionId: globalThis.crypto.randomUUID() },
    null,
  );
  await expect(thread.send("duplicate")).rejects.toThrow(/last message/);
  stream.emit({ ...sendAck, clientActionId: frame.clientActionId }, null);
  await expect(sent).resolves.toBeUndefined();
});

it("keeps the first model selection across a repeated empty snapshot and sends its full settings", async () => {
  const { thread, stream, states } = openChat(null);
  expect(states.at(-1)).toMatchObject({
    status: "ready",
    readOnly: false,
    settings: null,
    error: null,
  });
  await expect(thread.send("before selection")).rejects.toThrow(
    /Choose a model/,
  );
  const selected: ChatRunSettings = {
    ...settings,
    model: "gpt-5.4",
    serviceTier: "fast",
    permissionMode: "auto",
    agentMode: "regular",
    profileId: null,
  };
  thread.selectSettings?.(selected);
  stream.emit(snapshotEnvelope([], []), null);
  expect(states.at(-1)?.settings).toEqual(selected);
  const sent = thread.send("First message");
  const frame = chatSubscribeClientFrameSchema.parse(stream.sentFrames[0]);
  assert(frame.kind === "send");
  expect(frame.settings).toEqual(selected);
  stream.emit({ ...sendAck, clientActionId: frame.clientActionId }, null);
  await expect(sent).resolves.toBeUndefined();
});

const requestBase = {
  id: "question",
  blockId: "block",
  responders: "owner",
  settlement: null,
};

it("answers a single choice once and ignores obsolete cards and unlisted options", () => {
  const { stream, thread, approval, states } = openChat(settings);
  const field = {
    fieldId: "format",
    type: "choice",
    label: "Which format?",
    allowsCustomAnswer: false,
    pick: null,
    options: [
      { id: "csv", label: "CSV" },
      { id: "text", label: "Text" },
    ],
  };
  const request = {
    ...requestBase,
    kind: "input",
    payload: { title: "Export", fields: [field] },
  };
  stream.emit({ ...address, kind: "requestOpened", request }, null);
  const stale = approval();
  stream.emit(
    {
      ...address,
      kind: "requestChanged",
      request: { ...request, responders: "members" },
    },
    null,
  );
  const current = approval();
  expect(current).toMatchObject({
    title: "Export",
    detail: field.label,
    options: field.options,
  });
  thread.answerApproval?.(stale.id, "csv");
  thread.answerApproval?.(current.id, "other");
  thread.answerApproval?.(current.id, "text");
  thread.answerApproval?.(current.id, "csv");
  expect(states.at(-1)?.approvals).toEqual([]);
  expect(stream.sentFrames).toMatchObject([
    {
      ...address,
      kind: "requestAnswer",
      requestId: request.id,
      answers: [
        { fieldId: "format", value: { optionIds: ["text"], text: null } },
      ],
    },
  ]);
  expect(hostDispatchIsCurrent(stream.sentFrames[0])).toBe(true);
  stream.emit(
    { ...address, kind: "requestClosed", requestId: request.id },
    null,
  );
  expect(hostDispatchIsCurrent(stream.sentFrames[0])).toBe(false);
});

const tool = {
  approvalId: "tool-1",
  kind: "tool",
  planId: null,
  actions: [],
  toolName: "Bash",
  description: "Show the folder",
  input: { command: "pwd" },
  requestedAt: 1,
  reason: null,
  reviewing: null,
};

it("offers only one-time permission when the host includes that scope", () => {
  const { stream, thread, approval } = openChat(settings);
  const payload = {
    approval: { kind: "tool", card: tool },
    allowScopes: ["chat", "always"],
    linkedRequestId: null,
  };
  const request = { ...requestBase, kind: "permission", payload };
  stream.emit({ ...address, kind: "requestOpened", request }, null);
  const restricted = approval();
  expect(restricted.options.map((option) => option.id)).toEqual(["deny"]);
  thread.answerApproval?.(restricted.id, "allowOnce");
  stream.emit(
    {
      ...address,
      kind: "requestChanged",
      request: {
        ...request,
        payload: { ...payload, allowScopes: ["once", ...payload.allowScopes] },
      },
    },
    null,
  );
  const card = approval();
  expect(card.detail).toContain("pwd");
  expect(card.options.map((option) => option.id)).toEqual([
    "deny",
    "allowOnce",
  ]);
  thread.answerApproval?.(card.id, "allowAlways");
  thread.answerApproval?.(card.id, "allowInChat");
  thread.answerApproval?.(card.id, "allowOnce");
  expect(stream.sentFrames).toMatchObject([
    {
      ...address,
      kind: "requestDecide",
      requestId: request.id,
      decision: "allowOnce",
      note: null,
    },
  ]);
});

it("blocks answers and sends when the owner loses write access", async () => {
  const { stream, thread, approval, states } = openChat(settings);
  stream.emit({ ...address, kind: "approvalRequested", approval: tool }, null);
  const card = approval();
  stream.emit(
    {
      ...address,
      kind: "personWriteChanged",
      chatKind: "agent",
      personWriteRefusal: null,
    },
    null,
  );
  expect(states.at(-1)).toMatchObject({ readOnly: true, approvals: [] });
  thread.answerApproval?.(card.id, "allowOnce");
  await expect(thread.send("blocked")).rejects.toThrow(/read-only/);
  expect(stream.sentFrames).toEqual([]);
  stream.emit(
    {
      ...address,
      kind: "personWriteChanged",
      chatKind: "bot",
      personWriteRefusal: null,
    },
    null,
  );
  thread.answerApproval?.(approval().id, "allowOnce");
  expect(stream.sentFrames).toMatchObject([
    {
      kind: "approvalDecision",
      approvalId: tool.approvalId,
      decision: { approved: true },
    },
  ]);
});

it("keeps an owner without action rights read-only after a write update", async () => {
  const { stream, thread, states, snapshot } = openChat(settings);
  stream.emit(
    {
      ...address,
      kind: "snapshot",
      snapshot: {
        ...snapshot,
        access: { ...snapshot.access, canAct: false },
        pendingApprovals: [tool],
      },
    },
    null,
  );
  stream.emit(
    {
      ...address,
      kind: "personWriteChanged",
      chatKind: "bot",
      personWriteRefusal: null,
    },
    null,
  );
  thread.selectSettings?.({ ...settings, model: "other" });
  expect(states.at(-1)).toMatchObject({
    readOnly: true,
    approvals: [],
    settings,
  });
  await expect(thread.send("blocked")).rejects.toThrow(/read-only/);
});

it("requires a new snapshot after a cold reconnect and cancels outstanding work on disposal", async () => {
  const { thread, computer, session, stream, states } = openChat(settings);
  const first = thread.send("first");
  stream.emitStatus("reconnecting");
  await expect(first).rejects.toThrow(/unconfirmed/);
  stream.emitStatus("open");
  await expect(thread.send("too early")).rejects.toThrow(/reconnect/);
  stream.emit(snapshotEnvelope([], []), null);
  expect(states.at(-1)).toMatchObject({
    status: "ready",
    settings: null,
    readOnly: false,
  });
  session.sendUnary.mockResolvedValueOnce({ tasks: [] });
  const tasks = computer.tasks();
  computer.dispose();
  await expect(tasks).rejects.toThrow(/Reconnect/);
  expect(stream.closed).toBe(true);
  expect(session.close).toHaveBeenCalledOnce();
});

it("includes bots from both personal computers and confirms the owner before opening a remote chat", async () => {
  const { computer, session, streamClient } = connect();
  const second = { start: vi.fn(), sendUnary: vi.fn(), close: vi.fn() };
  const other = new FakeStreamClient(true);
  const peer = createComputer(
    { session: second, streamClient: other },
    "host-2",
    sender.userId,
    "Other",
  );
  onTestFinished(() => peer.dispose());
  const rows = Array.from({ length: 6 }, (_, index) => ({
    ...chatRow(),
    chatId: "bot-" + index,
    chatKind: "bot",
    origin: index < 3 ? "own" : "foreign",
    originHostId: "host-2",
  }));
  session.sendUnary.mockResolvedValue({ kind: "snapshot", chats: rows });
  second.sendUnary.mockResolvedValue({
    kind: "snapshot",
    chats: rows.slice(3).map((r) => ({ ...r, origin: "own" })),
  });
  const chats = await computer.chats(IDS.epicId);
  expect(chats.map((c) => [c.id, c.remoteHostId])).toEqual([
    ["bot-0", undefined],
    ["bot-1", undefined],
    ["bot-2", undefined],
    ["bot-3", "host-2"],
    ["bot-4", "host-2"],
    ["bot-5", "host-2"],
  ]);
  const client = { ...computer, peer: vi.fn(async () => peer) };
  const selected = chats[4];
  assert(selected.remoteHostId);
  const owner = await resolveChatOwner(
    client,
    selected.remoteHostId,
    IDS.epicId,
    selected.id,
  );
  owner.open(IDS.epicId, selected.id, () => undefined);
  expect(other.sessions).toHaveLength(1);
  expect(streamClient.sessions).toHaveLength(0);
  second.sendUnary.mockResolvedValue({
    kind: "snapshot",
    chats: [{ ...rows[4], originHostId: "host-3" }],
  });
  await expect(
    resolveChatOwner(client, selected.remoteHostId, IDS.epicId, selected.id),
  ).rejects.toThrow("Chat unavailable.");
});

it("recovers a missing live body from an index-only append and rebases on a lost revision", () => {
  const { stream, states } = openChat(settings);
  const entry = {
    rowId: "r1",
    role: "user",
    createdAt: 12,
    byteLength: 56,
    bodyDigest: "a",
  };
  const append = {
    ...address,
    kind: "indexChanged",
    epoch: 0,
    indexRevision: 1,
    rowCount: 1,
    changes: [{ type: "appended", entries: [entry] }],
  };
  stream.emit(append, null);
  const request = chatSubscribeWindowedClientFrameSchema.parse(
    stream.sentFrames.at(-1),
  );
  assert(request.kind === "loadRange");
  expect(request.request).toMatchObject({
    epoch: 0,
    fromOrdinal: 0,
    toOrdinal: 0,
  });
  stream.emit(
    {
      ...address,
      kind: "range",
      range: {
        requestId: request.request.requestId,
        epoch: 0,
        fromOrdinal: 0,
        rowIds: ["r1"],
        events: [],
        reachedStart: true,
        reachedEnd: true,
        messages: [
          {
            role: "user",
            messageId: "m1",
            timestamp: 12,
            sender,
            sessionAnchor: null,
            message: {
              kind: "user",
              content: { type: "doc", content: [paragraph("From desktop")] },
            },
          },
        ],
      },
    },
    null,
  );
  expect(states.at(-1)?.messages.map((m) => m.text)).toEqual(["From desktop"]);
  stream.emit(
    {
      ...append,
      indexRevision: 3,
      changes: [{ type: "updated", entries: [{ ordinal: 0, entry }] }],
    },
    null,
  );
  expect(stream.sentFrames.at(-1)).toMatchObject({ kind: "resnapshot" });
});

it("restores missed notices after foregrounding and keeps the live notification once", () => {
  const { stream, thread, states, snapshot } = openChat(settings);
  thread.refresh?.();
  thread.refresh?.();
  expect(stream.sentFrames).toMatchObject([{ kind: "resnapshot" }]);
  const event = {
    type: "send.failed",
    timestamp: 33,
    severity: "error",
    message: "Send failed",
    eventId: "e1",
    metadata: { notificationAnchor: true },
    messageId: null,
    queueItemId: null,
    approvalId: null,
    blockId: null,
    turnId: null,
    clientActionId: null,
    actor: null,
  };
  stream.emit(
    {
      ...address,
      kind: "snapshot",
      snapshot: {
        ...snapshot,
        rowCount: 1,
        tail: { fromOrdinal: 0, messages: [], events: [event] },
      },
    },
    null,
  );
  stream.emit({ ...address, kind: "eventAppended", event }, null);
  stream.emit(
    {
      ...address,
      kind: "eventAppended",
      event: {
        ...event,
        eventId: "e2",
        message: "Paused",
        type: "queue.paused",
      },
    },
    null,
  );
  const state = states.at(-1);
  assert(state);
  expect(visibleMessages(state.messages, true)).toMatchObject([
    { text: "Send failed", card: "alert-circle" },
  ]);
  expect(visibleMessages(state.messages, false).map((m) => m.text)).toEqual([
    "Send failed",
    "Paused",
  ]);
});

it("reacts to a persisted bot reply on a capable host and refuses an older host", async () => {
  const { thread, stream, streamClient, states, snapshot } = openChat(settings);
  stream.negotiatedSchemaVersion = chatSubscribeV156.schemaVersion;
  const negotiated = vi
    .spyOn(streamClient, "getMethodSchemaVersion")
    .mockReturnValue(chatSubscribeV156.schemaVersion);
  const turn = assistantTurn([sendToPerson({ blockId: "target" })], "turn");
  stream.emit(
    {
      ...address,
      kind: "snapshot",
      snapshot: {
        ...snapshot,
        rowCount: 1,
        tail: { fromOrdinal: 0, messages: [turn], events: [] },
      },
    },
    null,
  );
  const first = states.at(-1);
  assert(first?.reactions && thread.react);
  const reply = first.messages[0];
  thread.selectSettings?.({ ...settings, model: "other" });
  const sent = thread.react(reply.id, "🎉");
  const frame = chatSubscribeClientFrameSchema.parse(stream.sentFrames.at(-1));
  assert(frame.kind === "send");
  expect(frame.settings).toEqual(settings);
  expect(personReactionOfContent(frame.content)).toEqual({
    onMessageId: turn.messageId,
    onBlockId: "target",
    emoji: "🎉",
  });
  stream.emit(
    {
      ...address,
      kind: "messageAccepted",
      message: userMessage(frame.messageId, sender, frame.content),
    },
    null,
  );
  await sent;
  expect(states.at(-1)?.messages).toMatchObject([
    { text: "done", reaction: "🎉" },
  ]);
  negotiated.mockReturnValue(chatSubscribeV154.schemaVersion);
  await expect(thread.react(reply.id, null)).rejects.toThrow(/available/);
  expect(stream.sentFrames).toHaveLength(1);
});

it("hydrates an oversized active turn alongside newer streamed blocks and keeps both after another delta", () => {
  const { thread, stream, states, snapshot } = openChat(settings);
  stream.emit(
    {
      ...address,
      kind: "snapshot",
      snapshot: {
        ...snapshot,
        transcriptEpoch: 4,
        rowCount: 1,
        tail: { fromOrdinal: 1, messages: [], events: [] },
      },
    },
    null,
  );
  thread.loadEarlier?.();
  const page = chatSubscribeWindowedClientFrameSchema.parse(
    stream.sentFrames.at(-1),
  );
  assert(page.kind === "loadRange");
  function emit(event: object) {
    stream.emit(
      {
        ...address,
        kind: "blockDelta",
        event: { blockId: "new", timestamp: 4, ...event },
      },
      null,
    );
  }
  emit({ type: "turn.started", turnId: "large" });
  emit({ type: "text.delta", delta: "later" });
  const turn = assistantTurn([sendToPerson({ blockId: "old" })], "large");
  stream.emit(
    {
      ...address,
      kind: "range",
      range: {
        requestId: page.request.requestId,
        epoch: 4,
        fromOrdinal: 0,
        rowIds: ["large"],
        messages: [turn],
        events: [],
        reachedStart: true,
        reachedEnd: true,
      },
    },
    null,
  );
  emit({ type: "text.delta", delta: " still" });
  expect(states.at(-1)?.messages.map((m) => m.text)).toEqual([
    "done",
    "later still",
  ]);
});

it("preserves team, local and shared placement through the host listing and desktop filter", async () => {
  const { remote, session } = connect();
  function row(id: string, createdBy: string) {
    return {
      epic: {
        light: {
          id,
          title: id,
          initialUserPrompt: "",
          status: "active",
          createdAt: 1,
          updatedAt: 10,
          createdBy,
        },
      },
    };
  }
  session.sendUnary.mockResolvedValueOnce({
    tasks: [
      row("personal", sender.userId),
      {
        ...row("factory", sender.userId),
        kind: "factory",
        ownerEnvironmentId: "team",
      },
      { ...row("local", sender.userId), home: "local" },
      row("shared", "other"),
      { ...row("filtered", sender.userId), ownerEnvironmentId: "team" },
    ],
  });
  const { tasks } = await listHistory(remote, {});
  const environments = taskListEnvironments(
    [
      {
        environmentId: "team",
        kind: "team",
        ownerId: "group",
        ownerKind: "organization",
        roomId: "room",
        label: "Team",
        hostCount: 0,
        providerHandle: null,
        effectiveRole: "viewer",
      },
    ],
    [{ hostId: remote.hostId, label: "Laptop" }],
  );
  const rows = tasks.map((t) => {
    assert(t.placement);
    return t.placement;
  });
  const { sections } = groupTaskList({
    rows,
    environments,
    viewerId: sender.userId,
    tickedIds: tickedEnvironmentIds(environments, ["team"]),
    openTaskId: "factory",
  });
  expect(
    sections.map((group) => [
      group.heading,
      group.factories.map((t) => t.id),
      group.tasks.map((t) => t.id),
    ]),
  ).toEqual([
    ["Personal", [], ["personal"]],
    ["Team", ["factory"], []],
    ["Laptop", [], ["local"]],
    ["Shared with me", [], ["shared"]],
  ]);
});

it("steers follow-ups from the initial snapshot and live turn changes until the bot settles", async () => {
  const { stream, thread, snapshot } = openChat(settings);
  const activeTurn = {
    ...settings,
    turnId: "active",
    status: "starting",
    userMessageId: null,
    startedAt: 1,
    updatedAt: 2,
    sameTurnSteeringSupported: true,
  };
  stream.emit(
    {
      ...address,
      kind: "snapshot",
      snapshot: { ...snapshot, runStatus: "running", activeTurn },
    },
    null,
  );
  async function sendPolicy() {
    const sent = thread.send("Follow up");
    const frame = chatSubscribeClientFrameSchema.parse(
      stream.sentFrames.at(-1),
    );
    assert(frame.kind === "send");
    stream.emit({ ...sendAck, clientActionId: frame.clientActionId }, null);
    await sent;
    return frame.deliveryPolicy;
  }
  expect(await sendPolicy()).toBe("after_safe_point");
  stream.emit(
    {
      ...address,
      kind: "turnStateChanged",
      runStatus: "idle",
      activeTurn: null,
    },
    null,
  );
  expect(await sendPolicy()).toBe("auto");
  stream.emit(
    {
      ...address,
      kind: "turnStateChanged",
      runStatus: "running",
      activeTurn: { ...activeTurn, status: "running", turnId: "second" },
    },
    null,
  );
  expect(await sendPolicy()).toBe("after_safe_point");
  thread.selectSettings?.({ ...settings, model: "different" });
  expect(await sendPolicy()).toBe("auto");
  thread.selectSettings?.(settings);
  stream.negotiatedSchemaVersion = null;
  expect(await sendPolicy()).toBe("auto");
});

it("shows the host's steer, fallback and pause states on pending prompts", () => {
  const { stream, states } = openChat(settings);
  function item(id: string, delivery: string, status: string) {
    return {
      kind: "prompt",
      queueItemId: id,
      messageId: id,
      sender,
      settings,
      message: {
        kind: "user",
        content: { type: "doc", content: [paragraph(id)] },
      },
      delivery,
      status,
      createdAt: 1,
      updatedAt: 2,
    };
  }
  stream.emit(
    {
      ...address,
      kind: "queueChanged",
      queue: {
        status: "running",
        items: [
          item("immediate", "same_turn", "pending"),
          item("routing", "next_turn", "steering"),
          item("later", "next_turn", "fallback"),
          item("hold", "next_turn", "paused"),
        ],
      },
    },
    null,
  );
  expect(states.at(-1)?.messages.map((m) => [m.text, m.delivery])).toEqual([
    ["immediate", "Steering"],
    ["routing", "Steering"],
    ["later", "Queued"],
    ["hold", "Paused"],
  ]);
});
