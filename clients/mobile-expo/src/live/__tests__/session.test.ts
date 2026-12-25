import "./browser-globals";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import type { TypedMessage } from "../../client";
import { nameChatKind } from "../reference/chat-title-kinds";
import { createSampleChat, type SampleReply } from "../sample/chat-host";
import {
  paragraphs,
  personRecord,
  sampleModel,
  sampleSettings,
  sampleUserId,
  text,
  turnRecord,
} from "../sample/records";
import { writes } from "../sample/replies";
import { chatStreams } from "../sample/chat-feed";
import { openSampleStream } from "../sample/host/streams";
import { nothingOpen } from "../sample/waits";
import { sampleClient } from "../sample/workspace";
import { endChats, heldChatCount, type ChatLine } from "../sessions";
import { openThread } from "../thread";

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  Linking: {},
  Platform: { OS: "ios" },
}));

const epicId = "task";
const silent: SampleReply = () => () => undefined;

/** `count` questions and their answers, large enough to overflow the first window. */
function exchanges(count: number): readonly Message[] {
  return Array.from({ length: count }, (_, index) => {
    const at = 1_000 + index * 1_000;
    return [
      personRecord(`ask-${index}`, at, paragraphs(`Question ${index}`)),
      turnRecord(`turn-${index}`, at + 1, at + 2, [
        text(`answer-${index}`, at + 2, `${index} ${"word ".repeat(400)}`),
      ]),
    ];
  }).flat();
}

function openChat(options: {
  readonly chatId: string;
  readonly kind: "bot" | "agent";
  readonly history: readonly Message[];
  readonly reply: SampleReply;
}) {
  const { chatId, history } = options;
  const chat = createSampleChat({
    epicId,
    chatId,
    hostId: "sample",
    title: chatId,
    kind: options.kind,
    createdAt: 1,
    history: () => history,
    reply: options.reply,
    open: nothingOpen,
  });
  const frames: StreamFrameEnvelope[] = [];
  const counted = {
    ...chat,
    receive: (...[viewer, envelope]: Parameters<typeof chat.receive>) => {
      frames.push(envelope);
      chat.receive(viewer, envelope);
    },
  };
  const line: ChatLine = {
    hostId: "sample",
    servingHostId: "sample",
    userId: sampleUserId,
    scopeKey: "sample",
    openStream() {
      const wsStreamClient = openSampleStream({
        hostId: "sample",
        userId: sampleUserId,
        delayMs: 0,
        streams: chatStreams(() => counted),
      });
      return {
        wsStreamClient,
        close: () => wsStreamClient.close("chat-closed"),
      };
    },
    onAuthError: () => undefined,
    locateRow: (_epic, _chat, target) => Promise.resolve(chat.locate(target)),
  };
  nameChatKind(epicId, chatId, options.kind);
  const thread = openThread(line, epicId, chatId, () => undefined);
  return {
    thread,
    chat,
    frames,
    reopen: () => openThread(line, epicId, chatId, () => undefined),
  };
}

const flush = () => vi.advanceTimersByTimeAsync(200);

function typed(words: string, model: string, detailed: boolean): TypedMessage {
  const content = paragraphs(words);
  return {
    content,
    typed: content,
    settings: { ...sampleSettings, model },
    source: "enter",
    detailed,
  };
}

function spyOnSends(thread: ReturnType<typeof openChat>["thread"]) {
  const real = thread.session.store.getState().sendMessage;
  const sendMessage = vi.fn(real);
  thread.session.store.setState({ sendMessage });
  return sendMessage;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  endChats();
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
});

it("first shows the newest answer together with the message it answers", async () => {
  const { thread } = openChat({
    chatId: "first",
    kind: "bot",
    history: exchanges(150),
    reply: silent,
  });
  const shown: string[][] = [];
  thread.records.subscribe(() => {
    const { messages } = thread.records.getSnapshot();
    if (messages.length > 0)
      shown.push(messages.map((message) => message.messageId));
  });
  await flush();
  expect(shown[0]?.slice(-2)).toEqual(["ask-149", "turn-149:record"]);
});

it.each([
  ["a bot chat", "bot", sampleModel, false, "after_safe_point"],
  ["another model", "bot", "claude-sonnet-5-6", false, "after_safe_point"],
  ["the Detailed view", "bot", sampleModel, true, "auto"],
  ["a worker chat", "agent", sampleModel, false, "auto"],
] as const)(
  "picks how a follow-up joins a running turn: %s",
  async (_name, kind, model, detailed, policy) => {
    const { thread } = openChat({
      chatId: `follow-${kind}-${model}-${detailed}`,
      kind,
      history: [],
      reply: silent,
    });
    await flush();
    thread.submit(typed("First", sampleModel, detailed));
    await flush();
    const sendMessage = spyOnSends(thread);
    thread.submit(typed("Second", model, detailed));
    expect(sendMessage.mock.calls[0]?.[0].deliveryPolicy).toBe(policy);
  },
);

it("sends a reaction into the running turn with the chat's saved settings", async () => {
  const { thread } = openChat({
    chatId: "react",
    kind: "bot",
    history: exchanges(1),
    reply: silent,
  });
  await flush();
  thread.submit(typed("Go on", sampleModel, false));
  await flush();
  thread.session.store
    .getState()
    .setCurrentComposerSettings({ ...sampleSettings, model: "other-model" });
  const sendMessage = spyOnSends(thread);
  const refusal = thread.sendContent(
    personReactionContent({
      onMessageId: "turn-0:record",
      onBlockId: "answer-0",
      emoji: "👍",
    }),
  );
  await flush();
  expect(await refusal).toBeNull();
  expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({
    deliveryPolicy: "after_safe_point",
    restore: null,
    settings: sampleSettings,
  });
});

it("reads one contiguous page of older rows and tells the transcript", async () => {
  const history = exchanges(150);
  const ids = history.map((message) => message.messageId);
  const { thread, frames } = openChat({
    chatId: "earlier",
    kind: "bot",
    history,
    reply: silent,
  });
  await flush();
  const before = thread.records.getSnapshot();
  expect(before.earlier).toBe("available");
  const seen: (readonly [string | null, number])[] = [];
  thread.records.subscribe(() => {
    const { earlier, messages } = thread.records.getSnapshot();
    seen.push([earlier, messages.length]);
  });
  frames.length = 0;
  thread.loadEarlier();
  await flush();
  const after = thread.records.getSnapshot();
  expect(seen[0]).toEqual(["loading", before.messages.length]);
  expect(after.earlier).toBe("available");
  expect(after.messages.length).toBeGreaterThan(before.messages.length);
  expect(after.messages.map((message) => message.messageId)).toEqual(
    ids.slice(-after.messages.length),
  );
  expect(frames.filter((frame) => frame.kind === "loadRange")).toHaveLength(1);
});

it("reads in a message outside the window and names its row", async () => {
  const { thread, chat } = openChat({
    chatId: "locate",
    kind: "bot",
    history: exchanges(150),
    reply: silent,
  });
  await flush();
  const target = { kind: "message", messageId: "ask-3" } as const;
  const held = () =>
    thread.records.getSnapshot().messages.map((message) => message.messageId);
  expect(held()).not.toContain("ask-3");
  const found = thread.locate(target);
  await flush();
  const at = chat.locate(target);
  assert(at.found);
  const row =
    thread.records.getSnapshot().window?.skeleton[at.ordinal]?.rowId ?? null;
  expect(row).not.toBeNull();
  expect(await found).toBe(row);
  expect(held()).toContain("ask-3");
});

it("keeps older records' identity while a reply streams", async () => {
  const { thread } = openChat({
    chatId: "stream",
    kind: "agent",
    history: exchanges(3),
    reply: writes((index) => `piece ${index} `, 100),
  });
  await flush();
  const older = thread.records.getSnapshot().messages;
  thread.submit(typed("Write", sampleModel, false));
  await vi.advanceTimersByTimeAsync(500);
  const early = thread.records.getSnapshot().messages.at(-1);
  await vi.advanceTimersByTimeAsync(3_000);
  const { messages } = thread.records.getSnapshot();
  expect(messages.at(-1)).not.toBe(early);
  older.forEach((message, index) => expect(messages[index]).toBe(message));
});

it("reuses a closed chat's session and drops it on sign-out", async () => {
  const account = await sampleClient(false, () => ({
    tasks: [],
    reply: silent,
    delayMs: 0,
    chats: () => [
      {
        chat: { id: "kept", title: "Kept", kind: "bot" },
        history: () => exchanges(1),
        reply: silent,
        open: nothingOpen,
      },
    ],
  })).signIn(() => undefined, new AbortController().signal);
  const computer = await account.connect("sample");
  const first = computer.open(epicId, "kept");
  await flush();
  first.close();
  const second = computer.open(epicId, "kept");
  expect(second.session).toBe(first.session);
  second.close();
  expect(heldChatCount()).toBe(1);
  await account.signOut();
  expect(heldChatCount()).toBe(0);
});
