import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatMention } from "@/components/chat/composer/__tests__/chat-mention-fixture";
import {
  COMPOSER_MENTION_LIFETIME_MS,
  requestComposerMention,
  subscribeComposerMentions,
  takeComposerMention,
} from "../composer-mention-request";

const BOT = { epicId: "epic-1", chatId: "bot-1" };
const OTHER_BOT = { epicId: "epic-1", chatId: "bot-2" };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  takeComposerMention(BOT);
  takeComposerMention(OTHER_BOT);
  vi.useRealTimers();
});

describe("a chip left for a chat's message box", () => {
  it("is handed over once, to the chat it was left for", () => {
    requestComposerMention(BOT, chatMention("worker-1"));

    expect(takeComposerMention(OTHER_BOT)).toBeNull();
    expect(takeComposerMention(BOT)).toEqual(chatMention("worker-1"));
    expect(takeComposerMention(BOT)).toBeNull();
  });

  it("is replaced by a newer one for the same chat", () => {
    requestComposerMention(BOT, chatMention("worker-1"));
    requestComposerMention(BOT, chatMention("worker-2"));

    expect(takeComposerMention(BOT)).toEqual(chatMention("worker-2"));
    expect(takeComposerMention(BOT)).toBeNull();
  });

  it("lapses once its lifetime has passed", () => {
    requestComposerMention(BOT, chatMention("worker-1"));
    vi.advanceTimersByTime(COMPOSER_MENTION_LIFETIME_MS + 1);

    expect(takeComposerMention(BOT)).toBeNull();
  });

  it("is still there at the end of its lifetime", () => {
    requestComposerMention(BOT, chatMention("worker-1"));
    vi.advanceTimersByTime(COMPOSER_MENTION_LIFETIME_MS);

    expect(takeComposerMention(BOT)).toEqual(chatMention("worker-1"));
  });

  it("drops what has lapsed for another chat when a new one is left", () => {
    requestComposerMention(OTHER_BOT, chatMention("worker-1"));
    vi.advanceTimersByTime(COMPOSER_MENTION_LIFETIME_MS + 1);
    requestComposerMention(BOT, chatMention("worker-2"));
    vi.setSystemTime(Date.now() - COMPOSER_MENTION_LIFETIME_MS - 1);

    // Were it still held, taking it with the clock put back would hand it over.
    expect(takeComposerMention(OTHER_BOT)).toBeNull();
  });

  it("calls the listeners of its own chat only, until they unsubscribe", () => {
    const own = vi.fn();
    const other = vi.fn();
    const unsubscribe = subscribeComposerMentions(BOT, own);
    const unsubscribeOther = subscribeComposerMentions(OTHER_BOT, other);

    requestComposerMention(BOT, chatMention("worker-1"));
    expect(own).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();

    unsubscribe();
    unsubscribeOther();
    requestComposerMention(BOT, chatMention("worker-2"));
    expect(own).toHaveBeenCalledTimes(1);
  });
});
