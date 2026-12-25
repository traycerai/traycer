import "./browser-globals";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TypedMessage } from "../../client";
import { chatStreams } from "../sample/chat-feed";
import { createSampleChat } from "../sample/chat-host";
import { openSampleStream } from "../sample/host/streams";
import {
  paragraphs,
  sampleModel,
  sampleSettings,
  sampleUserId,
} from "../sample/records";
import { nothingOpen } from "../sample/waits";
import { endChats, type ChatLine } from "../sessions";
import { openThread } from "../thread";

const epicId = "task";
const otherModel = "claude-sonnet-5-6";

const typed = (words: string, model: string): TypedMessage => ({
  content: paragraphs(words),
  typed: paragraphs(words),
  settings: { ...sampleSettings, model },
  source: "enter",
  detailed: false,
});

/** A bot's chat over a line that takes 150 ms each way. */
function open(chatId: string) {
  const chat = createSampleChat({
    epicId,
    chatId,
    hostId: "sample",
    title: chatId,
    kind: "bot",
    createdAt: 1,
    history: () => [],
    reply: () => () => undefined,
    open: nothingOpen,
  });
  const line: ChatLine = {
    hostId: "sample",
    servingHostId: "sample",
    userId: sampleUserId,
    scopeKey: "sample",
    openStream() {
      const wsStreamClient = openSampleStream({
        hostId: "sample",
        userId: sampleUserId,
        delayMs: 150,
        streams: chatStreams(() => chat),
      });
      return {
        wsStreamClient,
        close: () => wsStreamClient.close("chat-closed"),
      };
    },
    onAuthError: () => undefined,
    locateRow: (_epic, _chat, target) => Promise.resolve(chat.locate(target)),
  };
  return openThread(line, epicId, chatId, () => undefined);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  endChats();
  await vi.runOnlyPendingTimersAsync();
  vi.useRealTimers();
});

it.each([
  ["while the turn runs", 1_000, sampleModel],
  ["with another model", 1_000, otherModel],
  // The computer has not said yet that the first message started a turn.
  ["straight after the first", 100, sampleModel],
])("never queues a follow-up to a bot: %s", async (name, after, model) => {
  const thread = open(name);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(thread.submit(typed("First", sampleModel))).not.toBeNull();
  await vi.advanceTimersByTimeAsync(after);
  expect(thread.submit(typed("Second", model))).not.toBeNull();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(thread.session.store.getState().queue.items).toHaveLength(0);
});
