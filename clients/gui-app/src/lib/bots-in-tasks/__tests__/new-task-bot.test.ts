import { afterEach, describe, expect, it } from "vitest";
import {
  clearNewTaskBots,
  isNewTaskBotPending,
  MAX_NEW_TASK_BOTS,
  noteNewTaskBot,
  retireListedNewTaskBots,
  retireNewTaskBotsOf,
} from "@/lib/bots-in-tasks/new-task-bot";

afterEach(() => {
  clearNewTaskBots();
});

describe("new-task-bot", () => {
  it("caps pending notes at MAX_NEW_TASK_BOTS, dropping the oldest first", () => {
    expect(MAX_NEW_TASK_BOTS).toBeGreaterThan(0);
    const total = MAX_NEW_TASK_BOTS + 1;
    for (let index = 0; index < total; index += 1) {
      noteNewTaskBot(
        "host-a",
        `epic-${String(index)}`,
        `chat-${String(index)}`,
      );
    }

    expect(isNewTaskBotPending("host-a", "epic-0", "chat-0")).toBe(false);
    for (let index = 1; index < total; index += 1) {
      expect(
        isNewTaskBotPending(
          "host-a",
          `epic-${String(index)}`,
          `chat-${String(index)}`,
        ),
      ).toBe(true);
    }
  });

  it("retires only matching notes of the named task and leaves other tasks' notes pending", () => {
    noteNewTaskBot("host-a", "epic-2", "chat-x");

    // Retiring epic-1 when it has no notes leaves epic-2's same-id note alone.
    retireListedNewTaskBots("epic-1", {
      "chat-x": { hostId: "host-a" },
    });
    expect(isNewTaskBotPending("host-a", "epic-2", "chat-x")).toBe(true);

    noteNewTaskBot("host-a", "epic-1", "chat-x");
    noteNewTaskBot("host-a", "epic-1", "chat-y");

    retireListedNewTaskBots("epic-1", {
      "chat-x": { hostId: "host-a" },
    });
    expect(isNewTaskBotPending("host-a", "epic-1", "chat-x")).toBe(false);
    expect(isNewTaskBotPending("host-a", "epic-1", "chat-y")).toBe(true);
    expect(isNewTaskBotPending("host-a", "epic-2", "chat-x")).toBe(true);
  });

  it("retires every note of a closing task without touching other tasks", () => {
    noteNewTaskBot("host-a", "epic-1", "chat-1");
    noteNewTaskBot("host-b", "epic-1", "chat-2");
    noteNewTaskBot("host-a", "epic-2", "chat-1");

    retireNewTaskBotsOf("epic-1");

    expect(isNewTaskBotPending("host-a", "epic-1", "chat-1")).toBe(false);
    expect(isNewTaskBotPending("host-b", "epic-1", "chat-2")).toBe(false);
    expect(isNewTaskBotPending("host-a", "epic-2", "chat-1")).toBe(true);
  });
});
