import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  openSentFirstMessage,
  setWorking,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";
import { retireSentDraftAfterTurn } from "@/lib/bots-in-tasks/retire-sent-draft";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  closeSentDraft,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

const SENT = { draftId: "chat-draft:retired", chatId: "sent-chat" };

function sendAndRetire(): void {
  openSentFirstMessage(SENT);
  retireSentDraftAfterTurn(SENT.draftId);
}

/** Opens the task with these tabs in one pane, the last one in front. */
function openTabs(
  ...tabs: ReadonlyArray<readonly ["chat" | "chat-draft", string]>
): void {
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(EPIC_ID, "Task");
  for (const [type, id] of tabs)
    canvas.openBotsPaneTileInTab(tabId, {
      type,
      id,
      instanceId: `instance-${id}`,
      hostId: HOST,
      name: "Bot",
    });
}

function runWholeTurn(): void {
  setWorking([SENT.chatId]);
  setWorking([]);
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

  it.each([
    ["draft's", "chat-draft", SENT.draftId],
    ["chat's", "chat", SENT.chatId],
  ] as const)(
    "leaves a message the %s tab in front still draws after its turn, for up to 60 seconds",
    (_name, type, id) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      openTabs([type, id]);
      sendAndRetire();
      runWholeTurn();

      vi.advanceTimersByTime(59_999);
      expect(opening()).toBe(true);
      vi.advanceTimersByTime(1);

      expect(opening()).toBe(false);
    },
  );

  it("ends with its turn behind another tab", () => {
    openTabs(["chat", SENT.chatId], ["chat", "another-chat"]);
    sendAndRetire();

    runWholeTurn();

    expect(opening()).toBe(false);
  });

  it("ends with a turn longer than 60 seconds, also in front", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    openTabs(["chat", SENT.chatId]);
    sendAndRetire();
    setWorking([SENT.chatId]);
    vi.advanceTimersByTime(60_000);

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
