import { assert, expect, it, onTestFinished, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  IDS,
  snapshotEnvelope,
} from "@traycer-clients/shared/host-transport/__tests__/chat-stream-client-test-support";
import {
  chatSubscribeClientFrameSchema,
  openChatWindowedSnapshotSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { Conversation } from "../../client";
import { createComputer } from "../computer";

const address = { ...IDS, hasBinaryPayload: false };
const sender = { type: "user", userId: "user-1" };
const settings = {
  harnessId: "codex",
  model: "host-model",
  permissionMode: "supervised",
  reasoningEffort: "high",
  agentMode: "epic",
  profileId: "host-profile",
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
  );
  onTestFinished(() => computer.dispose());
  return { computer, session, streamClient };
}

function openChat() {
  const { computer, session, streamClient } = connect();
  const states: Conversation[] = [];
  const thread = computer.open(IDS.epicId, IDS.chatId, (state) =>
    states.push(state),
  );
  const stream = streamClient.sessions[0];
  stream.negotiatedSchemaVersion =
    streamClient.subscribesAtVersion[0].schemaVersion;
  const snapshot = openChatWindowedSnapshotSchema.parse(
    snapshotEnvelope([], []).snapshot,
  );
  stream.emit(
    {
      ...address,
      kind: "snapshot",
      snapshot: { ...snapshot, chat: { ...snapshot.chat, settings } },
    },
    null,
  );
  return { computer, session, thread, stream, states };
}

it("lists tasks for this host and only the user's active, locally owned chats", async () => {
  const { computer, session } = connect();
  session.sendUnary.mockResolvedValueOnce({
    tasks: [
      { epic: null },
      { epic: { light: { id: IDS.epicId, title: " Task " } } },
    ],
  });
  expect(await computer.tasks()).toEqual([{ id: IDS.epicId, title: "Task" }]);
  expect(session.sendUnary.mock.calls[0].slice(0, 2)).toMatchObject([
    "epic.listTasks",
    { filters: { chatHostIds: ["host-1"] } },
  ]);

  const row = {
    chatId: IDS.chatId,
    title: " Chat ",
    updatedAt: 1,
    ownerUserId: sender.userId,
    origin: "own",
    originHostId: "previous-host",
    archived: false,
    pendingMove: false,
    evicted: false,
  };
  session.sendUnary.mockResolvedValueOnce({
    kind: "snapshot",
    chats: [
      row,
      { ...row, chatId: "new", updatedAt: 2, title: " " },
      { ...row, ownerUserId: "other" },
      { ...row, origin: "foreign", originHostId: "host-1" },
      { ...row, archived: true },
      { ...row, evicted: true },
      { ...row, pendingMove: true },
    ],
  });
  expect(await computer.chats(IDS.epicId)).toEqual([
    { id: "new", title: "Untitled chat" },
    { id: IDS.chatId, title: "Chat" },
  ]);
});

it("renders an accepted prompt and accumulates only top-level assistant text", () => {
  const { stream, states } = openChat();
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
    { role: "user", text: "Hello" },
    { role: "assistant", text: "Hi there" },
  ]);
});

it("keeps a send pending across a held connection until the matching ack", async () => {
  const { thread, stream, states } = openChat();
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
  const ack = {
    ...address,
    kind: "actionAck",
    action: "send",
    status: "accepted",
    reason: null,
    code: null,
  };
  stream.emit({ ...ack, clientActionId: globalThis.crypto.randomUUID() }, null);
  await expect(thread.send("duplicate")).rejects.toThrow(/last message/);
  stream.emit({ ...ack, clientActionId: frame.clientActionId }, null);
  await expect(sent).resolves.toBeUndefined();
});

it("requires a new snapshot after a cold reconnect and cancels outstanding work on disposal", async () => {
  const { thread, computer, session, stream } = openChat();
  const first = thread.send("first");
  stream.emitStatus("reconnecting");
  await expect(first).rejects.toThrow(/unconfirmed/);
  stream.emitStatus("open");
  await expect(thread.send("too early")).rejects.toThrow(/reconnect/);
  stream.emit(snapshotEnvelope([], []), null);
  await expect(thread.send("no settings")).rejects.toThrow(/read-only/);
  session.sendUnary.mockResolvedValueOnce({ tasks: [] });
  const tasks = computer.tasks();
  computer.dispose();
  await expect(tasks).rejects.toThrow(/Reconnect/);
  expect(stream.closed).toBe(true);
  expect(session.close).toHaveBeenCalledOnce();
});
