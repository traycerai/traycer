import "./start-thread-stubs";
import { describe, expect, it } from "vitest";
import { buildQuoteBlockquote } from "@/components/chat/quote/append-quote-to-draft";
import {
  BOT_ID,
  TASK_ID,
  boot,
  settle,
  chatRow,
  installStartThreadLifecycle,
} from "./start-thread-harness";

installStartThreadLifecycle();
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
});
