import { describe, expect, it } from "vitest";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import {
  recordedStarter,
  taskChatRowOf,
  type TaskChatRow,
  type TaskThreadSummary,
} from "../task-bots-model";
import { inMyThreads, startedByViewer } from "../task-thread-state";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

/**
 * A thread is "My threads" when its record says the signed-in person started
 * it; a record that says nothing falls back to who owns the thread.
 */

const ME = "user-me";
const OTHER = "user-other";

function chat(
  starterUserId: string | null,
  ownedByViewer: boolean,
): Pick<TaskChatRow, "starterUserId" | "ownedByViewer"> {
  return { starterUserId, ownedByViewer };
}

describe("startedByViewer", () => {
  it("is true for a thread whose record names the person", () => {
    expect(startedByViewer(chat(ME, false), ME)).toBe(true);
  });

  it("is false for a thread another person started, even one the person owns", () => {
    expect(startedByViewer(chat(OTHER, true), ME)).toBe(false);
  });

  it("is false for a thread the system started, even one the person owns", () => {
    expect(startedByViewer(chat("system", true), ME)).toBe(false);
  });

  it.each([true, false])(
    "falls back to ownership when the record names no starter: owned %s",
    (owned) => {
      expect(startedByViewer(chat(null, owned), ME)).toBe(owned);
    },
  );

  it("is false for every thread while the person is not known", () => {
    expect(startedByViewer(chat(ME, true), null)).toBe(false);
    expect(startedByViewer(chat(null, true), null)).toBe(false);
  });
});

describe("inMyThreads", () => {
  it("reads the thread's chat the same way", () => {
    const thread: TaskThreadSummary = {
      chat: taskChatRowOf(chatProjection("thread-1", { userId: "owner-a" }), {
        [chatRecordKey("owner-a", "host-a", "thread-1")]: ME,
      }),
      botId: "bot-1",
      activity: "idle",
      workerActivity: "idle",
      needsYou: null,
      failed: false,
      workerFailedHostIds: [],
      failedHostIds: [],
    };

    expect(inMyThreads(thread, ME)).toBe(true);
    expect(inMyThreads(thread, OTHER)).toBe(false);
  });
});

describe("a chat's starter from the task's records", () => {
  const starters = {
    [chatRecordKey("owner-a", "host-a", "chat-1")]: ME,
    [chatRecordKey("owner-b", "host-a", "chat-1")]: OTHER,
  };

  it("keeps one chat id under two owners apart", () => {
    expect(recordedStarter(starters, "owner-a", "host-a", "chat-1")).toBe(ME);
    expect(recordedStarter(starters, "owner-b", "host-a", "chat-1")).toBe(
      OTHER,
    );
  });

  it("is null for an owner with no record, for no owner, or when originHostId is null, empty, or another host", () => {
    expect(recordedStarter(starters, "owner-c", "host-a", "chat-1")).toBeNull();
    expect(recordedStarter(starters, null, "host-a", "chat-1")).toBeNull();
    expect(recordedStarter(starters, "", "host-a", "chat-1")).toBeNull();
    expect(recordedStarter(starters, "owner-a", null, "chat-1")).toBeNull();
    expect(recordedStarter(starters, "owner-a", "", "chat-1")).toBeNull();
    expect(
      recordedStarter(starters, "owner-a", "host-other", "chat-1"),
    ).toBeNull();
  });

  it("is what the row of each owner's chat carries", () => {
    const rowOf = (userId: string) =>
      taskChatRowOf(chatProjection("chat-1", { userId }), starters);

    expect(rowOf("owner-a").starterUserId).toBe(ME);
    expect(rowOf("owner-b").starterUserId).toBe(OTHER);
    expect(rowOf("owner-c").starterUserId).toBeNull();
    expect(
      taskChatRowOf(
        chatProjection("chat-1", { userId: "owner-a", hostId: "host-other" }),
        starters,
      ).starterUserId,
    ).toBeNull();
  });
});
