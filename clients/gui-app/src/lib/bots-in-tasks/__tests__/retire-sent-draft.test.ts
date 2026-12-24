import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanupBotsListAfterEach,
  openSentFirstMessage,
  setWorking,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";
import { retireSentDraftAfterTurn } from "@/lib/bots-in-tasks/retire-sent-draft";
import {
  closeSentDraft,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

const SENT = { draftId: "chat-draft:retired", chatId: "sent-chat" };

function sendAndRetire(): void {
  openSentFirstMessage(SENT);
  retireSentDraftAfterTurn(SENT.draftId);
}

function opening(): boolean {
  return useInitialChatHandoffStore.getState().sentDrafts.has(SENT.draftId);
}

afterEach(() => {
  vi.useRealTimers();
  cleanupBotsListAfterEach();
  useInitialChatHandoffStore.getState().resetForTests();
});

describe("retireSentDraftAfterTurn", () => {
  it("keeps the opening until its chat's first turn ends", () => {
    sendAndRetire();

    setWorking([]);
    expect(opening()).toBe(true);
    setWorking([SENT.chatId]);
    expect(opening()).toBe(true);
    setWorking([]);

    expect(opening()).toBe(false);
  });

  it("ends an opening whose turn is not reported within 60 seconds", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    sendAndRetire();

    vi.advanceTimersByTime(59_999);
    expect(opening()).toBe(true);
    vi.advanceTimersByTime(1);

    expect(opening()).toBe(false);
  });

  it("keeps a reported turn's opening past 60 seconds, until the turn ends", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    sendAndRetire();
    setWorking([SENT.chatId]);

    vi.advanceTimersByTime(60_000);
    expect(opening()).toBe(true);
    setWorking([]);

    expect(opening()).toBe(false);
  });

  it("is not ended by another chat's turn", () => {
    sendAndRetire();

    setWorking(["another-chat"]);
    setWorking([]);

    expect(opening()).toBe(true);
  });

  it("stops watching once the opening is closed some other way", () => {
    sendAndRetire();
    setWorking([SENT.chatId]);
    closeSentDraft(SENT.draftId);

    openSentFirstMessage(SENT);
    setWorking([]);

    expect(opening()).toBe(true);
  });
});
