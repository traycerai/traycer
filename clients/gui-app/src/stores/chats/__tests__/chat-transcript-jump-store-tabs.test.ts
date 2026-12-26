/**
 * Which tile gets which parked jump: a tab's own and its whole chat's, and how
 * long each waits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatTranscriptJumpForTab,
  chatTranscriptJumpKey,
  TRANSCRIPT_JUMP_TTL_MS,
  useChatTranscriptJumpStore,
  type ChatJumpTab,
  type ChatTranscriptJumpTarget,
} from "../chat-transcript-jump-store";

const HOST_ID = "host-owner";
const SESSION_HOST_ID = "host-session";
const CHAT_ID = "chat-tabs";

function tabOf(tabInstanceId: string): ChatJumpTab {
  return { hostId: HOST_ID, chatId: CHAT_ID, tabInstanceId };
}

const FIRST = tabOf("tab-first");
const SECOND = tabOf("tab-second");

function messageTarget(messageId: string): ChatTranscriptJumpTarget {
  return { kind: "message", messageId };
}

function parkForTab(tab: ChatJumpTab, messageId: string): void {
  useChatTranscriptJumpStore
    .getState()
    .requestTileJump(tab.tabInstanceId, messageTarget(messageId));
}

function parkForChat(messageId: string): void {
  useChatTranscriptJumpStore
    .getState()
    .requestJump(HOST_ID, CHAT_ID, messageTarget(messageId));
}

/** The request `tab` would make next. */
function nextFor(tab: ChatJumpTab) {
  return chatTranscriptJumpForTab(useChatTranscriptJumpStore.getState(), tab);
}

/** `tab` makes the request it has next. */
function makeNext(tab: ChatJumpTab): void {
  const request = nextFor(tab);
  if (request === undefined) throw new Error("expected a parked request");
  useChatTranscriptJumpStore.getState().consumeJump(tab, request.requestId);
}

function chatRequest() {
  return useChatTranscriptJumpStore.getState().requestsByChatId[
    chatTranscriptJumpKey(HOST_ID, CHAT_ID)
  ];
}

beforeEach(() => {
  vi.useFakeTimers();
  useChatTranscriptJumpStore.setState(
    useChatTranscriptJumpStore.getInitialState(),
    true,
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the jumps a tab gets", () => {
  it.each([
    { order: "its own then its chat's", park: ["own", "chat"] },
    { order: "its chat's then its own", park: ["chat", "own"] },
  ])("is the newest, asked $order", ({ park }) => {
    for (const asked of park) {
      if (asked === "own") parkForTab(FIRST, asked);
      else parkForChat(asked);
    }

    expect(nextFor(FIRST)?.target).toEqual(messageTarget(park[1]));
  });

  it.each([
    { asked: "the first tab", order: [FIRST, SECOND] },
    { asked: "the second tab", order: [SECOND, FIRST] },
  ])("is its own, $asked having asked first", ({ order }) => {
    for (const tab of order) parkForTab(tab, tab.tabInstanceId);

    for (const tab of order) {
      expect(nextFor(tab)?.target).toEqual(messageTarget(tab.tabInstanceId));
    }

    makeNext(order[0]);

    expect(nextFor(order[0])).toBeUndefined();
    expect(nextFor(order[1])?.target).toEqual(
      messageTarget(order[1].tabInstanceId),
    );
  });

  it("keeps a newer one asked while the tab was busy with an older", () => {
    parkForTab(FIRST, "older");
    const older = nextFor(FIRST);
    parkForTab(FIRST, "newer");

    useChatTranscriptJumpStore
      .getState()
      .consumeJump(FIRST, older?.requestId ?? Number.NaN);

    expect(nextFor(FIRST)?.target).toEqual(messageTarget("newer"));
  });
});

describe("a whole chat's jump a tab has gone past", () => {
  it("stays for the other tabs until it expires", () => {
    parkForChat("whole");
    parkForTab(FIRST, "own");

    makeNext(FIRST);

    expect(nextFor(FIRST)).toBeUndefined();
    vi.advanceTimersByTime(TRANSCRIPT_JUMP_TTL_MS - 1);
    expect(nextFor(SECOND)?.target).toEqual(messageTarget("whole"));
    vi.advanceTimersByTime(1);
    expect(chatRequest()).toBeUndefined();
  });

  it("stays with its own computer's readers when the tab's was made on another", () => {
    parkForChat("whole");
    parkForTab(FIRST, "own");

    makeNext({ ...FIRST, hostId: SESSION_HOST_ID });

    expect(nextFor(FIRST)).toBeUndefined();
    vi.advanceTimersByTime(TRANSCRIPT_JUMP_TTL_MS);
    expect(nextFor(FIRST)).toBeUndefined();
    expect(nextFor(SECOND)?.target).toEqual(messageTarget("whole"));
  });

  it("does not take a newer one with it when its time runs out", () => {
    parkForChat("older");
    parkForTab(FIRST, "own");
    makeNext(FIRST);
    parkForChat("newer");

    vi.advanceTimersByTime(TRANSCRIPT_JUMP_TTL_MS);

    expect(chatRequest()?.target).toEqual(messageTarget("newer"));
  });
});

describe("a jump nobody has gone past", () => {
  it("does not expire", () => {
    parkForChat("whole");

    vi.advanceTimersByTime(TRANSCRIPT_JUMP_TTL_MS * 2);

    expect(nextFor(FIRST)?.target).toEqual(messageTarget("whole"));
  });

  it("stays beside one of the other kind, a tab's beside a chat's", () => {
    parkForTab(FIRST, "own");
    parkForChat("whole");

    expect(
      useChatTranscriptJumpStore.getState().requestsByTab[FIRST.tabInstanceId]
        ?.target,
    ).toEqual(messageTarget("own"));
  });

  it("stays beside one of the other kind, a chat's beside a tab's", () => {
    parkForChat("whole");
    parkForTab(FIRST, "own");

    expect(chatRequest()?.target).toEqual(messageTarget("whole"));
  });
});

describe("dropping the jumps of closed tabs", () => {
  it("drops the named tabs' only", () => {
    const third = tabOf("tab-third");
    parkForChat("whole");
    for (const tab of [FIRST, SECOND, third]) {
      parkForTab(tab, tab.tabInstanceId);
    }

    useChatTranscriptJumpStore
      .getState()
      .dropTabJumps([FIRST.tabInstanceId, SECOND.tabInstanceId]);

    expect(
      Object.keys(useChatTranscriptJumpStore.getState().requestsByTab),
    ).toEqual([third.tabInstanceId]);
    expect(chatRequest()?.target).toEqual(messageTarget("whole"));
  });
});
