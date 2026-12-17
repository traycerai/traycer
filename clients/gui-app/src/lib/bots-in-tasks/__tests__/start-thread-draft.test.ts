import "./start-thread-stubs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  BOT_ID,
  TASK_ID,
  boot,
  settle,
  chatRow,
  installStartThreadLifecycle,
} from "./start-thread-harness";

installStartThreadLifecycle();
afterEach(() => vi.restoreAllMocks());
const address = (chatId: string) => ({ epicId: TASK_ID, chatId });
const anchor = { messageId: "anchor", at: 1, text: "Question?" };
const quote = buildQuoteBlockquote({ text: "Question?", fenceLanguage: null });

describe("thread composer draft", () => {
  it("writes the quote after the host confirms a new thread", async () => {
    const app = await boot("held");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    start.createBotThreadWithDraft(TASK_ID, BOT_ID, anchor, {
      draft: quote,
      fork: null,
    });
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const chatId = app.createChatRequests[0].chatId;
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(readComposerDraftSnapshot(address(chatId)).content.content).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);

    app.answerCreates();
    await settle();
    expect(readComposerDraftSnapshot(address(chatId)).content.content).toEqual([
      quote,
      expect.objectContaining({ type: "paragraph" }),
    ]);
  });

  it("keeps text typed before a held reply and opens the thread row", async () => {
    const app = await boot("held");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    const { readComposerDraftSnapshot, useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    start.createBotThreadWithDraft(TASK_ID, BOT_ID, anchor, {
      draft: quote,
      fork: null,
    });
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    const draftAddress = address(chatId);
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          chatId,
          {
            parentChatId: BOT_ID,
            threadOf: BOT_ID,
            anchorMessageId: "anchor",
            chatKind: "thread",
          },
          hostId,
        ),
    ]);
    await settle();
    start.createBotThreadWithDraft(TASK_ID, BOT_ID, anchor, {
      draft: quote,
      fork: null,
    });
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    expect(app.chatTabIds()).toEqual([chatId]);

    const typed: JsonContent = {
      type: "doc",
      content: [
        quote,
        {
          type: "paragraph",
          content: [{ type: "text", text: "Existing text" }],
        },
      ],
    };
    const selection = { from: 9, to: 9 };
    useComposerDraftStore
      .getState()
      .replaceDraft(draftAddress, typed, selection);
    const beforeReply = readComposerDraftSnapshot(draftAddress);
    app.answerCreates();
    await settle();

    expect(readComposerDraftSnapshot(draftAddress)).toEqual(beforeReply);
  });

  it("writes nothing when the host refuses the create", async () => {
    const app = await boot("store-not-ready");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    start.createBotThreadWithDraft(TASK_ID, BOT_ID, anchor, {
      draft: quote,
      fork: null,
    });
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(readComposerDraftSnapshot(address(chatId)).content.content).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);
  });

  it("writes nothing when the create transport fails", async () => {
    const app = await boot("transport-error");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    start.createBotThreadWithDraft(TASK_ID, BOT_ID, anchor, {
      draft: quote,
      fork: null,
    });
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(readComposerDraftSnapshot(address(chatId)).content.content).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);
  });

  it("reopens an existing thread without changing its draft", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    start.createBotThreadWithDraft(TASK_ID, BOT_ID, anchor, {
      draft: quote,
      fork: null,
    });
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    const { readComposerDraftSnapshot, useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    app.putRows([
      (hostId) => chatRow(BOT_ID, {}, hostId),
      (hostId) =>
        chatRow(
          chatId,
          {
            parentChatId: BOT_ID,
            threadOf: BOT_ID,
            anchorMessageId: "anchor",
            chatKind: "thread",
          },
          hostId,
        ),
    ]);
    await settle();
    app.closeChatTab(chatId);
    await settle();
    const existing: JsonContent = {
      type: "doc",
      content: [
        buildQuoteBlockquote({ text: "Existing draft", fenceLanguage: null }),
      ],
    };
    const selection = { from: 3, to: 3 };
    useComposerDraftStore
      .getState()
      .replaceDraft(address(chatId), existing, selection);
    const beforeReopen = readComposerDraftSnapshot(address(chatId));
    start.createBotThreadWithDraft(TASK_ID, BOT_ID, anchor, {
      draft: quote,
      fork: null,
    });
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    expect(app.chatTabIds()).toEqual([chatId]);
    expect(readComposerDraftSnapshot(address(chatId))).toEqual(beforeReopen);
  });

  it("writes nothing when no draft is supplied", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    start.createBotThread(TASK_ID, BOT_ID, anchor, null);
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(readComposerDraftSnapshot(address(chatId)).content.content).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);
  });
});
