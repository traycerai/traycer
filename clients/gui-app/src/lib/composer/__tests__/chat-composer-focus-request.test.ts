import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatComposerFocusRequested,
  FOCUS_REQUEST_LIFETIME_MS,
  requestChatComposerFocus,
  settleChatComposerFocusRequest,
  subscribeChatComposerFocusRequests,
} from "../chat-composer-focus-request";

const BOT = { epicId: "epic-1", chatId: "bot-1" };
const OTHER_BOT = { epicId: "epic-1", chatId: "bot-2" };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  settleChatComposerFocusRequest(BOT);
  settleChatComposerFocusRequest(OTHER_BOT);
  vi.useRealTimers();
});

describe("a request to focus a chat's message box", () => {
  it("waits for the box of its own chat to take it, then is settled", () => {
    expect(chatComposerFocusRequested(BOT)).toBe(false);

    requestChatComposerFocus(BOT);
    expect(chatComposerFocusRequested(BOT)).toBe(true);
    expect(chatComposerFocusRequested(OTHER_BOT)).toBe(false);

    settleChatComposerFocusRequest(BOT);
    expect(chatComposerFocusRequested(BOT)).toBe(false);
  });

  it("lapses once its lifetime has passed, so a box that mounts later takes no focus", () => {
    requestChatComposerFocus(BOT);

    vi.advanceTimersByTime(FOCUS_REQUEST_LIFETIME_MS);
    expect(chatComposerFocusRequested(BOT)).toBe(true);

    vi.advanceTimersByTime(1);
    expect(chatComposerFocusRequested(BOT)).toBe(false);
  });

  it("starts its lifetime again when the same chat is asked again", () => {
    requestChatComposerFocus(BOT);
    vi.advanceTimersByTime(FOCUS_REQUEST_LIFETIME_MS - 100);
    requestChatComposerFocus(BOT);

    vi.advanceTimersByTime(FOCUS_REQUEST_LIFETIME_MS - 100);
    expect(chatComposerFocusRequested(BOT)).toBe(true);
  });

  it("calls a listener of the asked chat on each new ask for it until it unsubscribes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeChatComposerFocusRequests(BOT, listener);

    requestChatComposerFocus(BOT);
    requestChatComposerFocus(BOT);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    requestChatComposerFocus(BOT);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("does not call the listener of one chat for an ask about another", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeChatComposerFocusRequests(BOT, listener);

    requestChatComposerFocus(OTHER_BOT);
    expect(listener).not.toHaveBeenCalled();

    unsubscribe();
  });

  it.each([
    [
      "a key",
      () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })),
    ],
    ["press", () => window.dispatchEvent(new Event("pointerdown"))],
  ])("drops every waiting ask at the person's next %s", (_name, act) => {
    requestChatComposerFocus(BOT);
    requestChatComposerFocus(OTHER_BOT);

    act();

    expect(chatComposerFocusRequested(BOT)).toBe(false);
    expect(chatComposerFocusRequested(OTHER_BOT)).toBe(false);
  });

  it("keeps an ask made after the person's last key or press", () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));

    requestChatComposerFocus(BOT);

    expect(chatComposerFocusRequested(BOT)).toBe(true);
  });
});
