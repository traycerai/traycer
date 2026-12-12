import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { taskChatRowOf, type TaskThreadSummary } from "../task-bots-model";
import { newestStartedFirst } from "../task-thread-state";

function thread(
  id: string,
  createdAt: number,
  updatedAt: number,
): TaskThreadSummary {
  return {
    chat: taskChatRowOf(
      chatProjection(id, { chatKind: "thread", createdAt, updatedAt }),
      {},
    ),
    botId: "bot",
    working: false,
    needsYou: false,
  };
}

describe("newestStartedFirst", () => {
  it("orders threads by when each was started, newest first, whatever its last activity", () => {
    const ordered = newestStartedFirst([
      thread("started-first-active-last", 100, 900),
      thread("started-last-quiet", 300, 100),
      thread("started-between", 200, 500),
    ]);

    expect(ordered.map((entry) => entry.chat.id)).toEqual([
      "started-last-quiet",
      "started-between",
      "started-first-active-last",
    ]);
  });

  it("breaks a tie by id, and leaves the list it was given as it was", () => {
    const given = [thread("b", 100, 1), thread("a", 100, 2)];

    expect(newestStartedFirst(given).map((entry) => entry.chat.id)).toEqual([
      "a",
      "b",
    ]);
    expect(given.map((entry) => entry.chat.id)).toEqual(["b", "a"]);
  });
});
