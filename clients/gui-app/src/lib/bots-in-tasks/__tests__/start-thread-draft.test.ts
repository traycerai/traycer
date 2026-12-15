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

describe("thread composer draft", () => {
  it("puts the quote in a newly created thread's draft", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    const quote = buildQuoteBlockquote({
      text: "Question to ask",
      fenceLanguage: null,
    });
    start.createBotThreadWithDraft(
      TASK_ID,
      BOT_ID,
      { messageId: "anchor", at: 1, text: "Question to ask" },
      quote,
    );
    await settle();
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    const chatId = app.createChatRequests[0].chatId;
    expect(readComposerDraftSnapshot(address(chatId)).content.content).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "blockquote" })]),
    );
  });
  it("reopens an existing anchored thread without changing its draft", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    const quote = buildQuoteBlockquote({
      text: "New quote",
      fenceLanguage: null,
    });
    start.createBotThreadWithDraft(
      TASK_ID,
      BOT_ID,
      { messageId: "anchor", at: 1, text: "Q" },
      quote,
    );
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    const { useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    const { readComposerDraftSnapshot } =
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
    const other = {
      type: "doc",
      content: [
        buildQuoteBlockquote({ text: "Existing draft", fenceLanguage: null }),
      ],
    };
    useComposerDraftStore.getState().replaceDraft(address(chatId), other, null);
    start.createBotThreadWithDraft(
      TASK_ID,
      BOT_ID,
      { messageId: "anchor", at: 1, text: "Q" },
      quote,
    );
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    expect(app.chatTabIds()).toEqual([chatId]);
    expect(readComposerDraftSnapshot(address(chatId)).content).toEqual(other);
  });
  it("writes no draft when none is supplied", async () => {
    const app = await boot("answer");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    start.createBotThread(TASK_ID, BOT_ID, {
      messageId: "anchor",
      at: 1,
      text: "Q",
    });
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(readComposerDraftSnapshot(address(chatId)).content.content).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);
  });

  it("seeds before a held create and preserves text and selection when its reply arrives", async () => {
    const app = await boot("held");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    const { readComposerDraftSnapshot, useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    const quote = buildQuoteBlockquote({
      text: "Question?",
      fenceLanguage: null,
    });
    const anchor = { messageId: "anchor", at: 1, text: "Question?" };

    start.createBotThreadWithDraft(TASK_ID, BOT_ID, anchor, quote);
    await settle();
    expect(app.createChatRequests).toHaveLength(1);
    const chatId = app.createChatRequests[0].chatId;
    const draftAddress = address(chatId);
    const seeded = readComposerDraftSnapshot(draftAddress).content;
    expect(seeded.content?.[0]).toEqual(quote);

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
    start.createBotThreadWithDraft(TASK_ID, BOT_ID, anchor, quote);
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
    app.answerCreates();
    await settle();

    expect(readComposerDraftSnapshot(draftAddress)).toMatchObject({
      content: typed,
      selection,
    });
  });

  it("clears a quote when the host refuses the create", async () => {
    const app = await boot("store-not-ready");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const start = await import("@/lib/bots-in-tasks/start-thread");
    const { useComposerDraftStore } =
      await import("@/stores/composer/composer-draft-store");
    const replaceDraft = vi.spyOn(
      useComposerDraftStore.getState(),
      "replaceDraft",
    );
    const quote = buildQuoteBlockquote({
      text: "Question?",
      fenceLanguage: null,
    });
    start.createBotThreadWithDraft(
      TASK_ID,
      BOT_ID,
      { messageId: "anchor", at: 1, text: "Question?" },
      quote,
    );
    expect(replaceDraft).toHaveBeenCalledTimes(1);
    expect(replaceDraft.mock.calls[0]?.[1].content).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "blockquote" })]),
    );
    await settle();
    const chatId = app.createChatRequests[0].chatId;
    const { readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    expect(readComposerDraftSnapshot(address(chatId)).content.content).toEqual([
      expect.objectContaining({ type: "paragraph" }),
    ]);
  });
});
