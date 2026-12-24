import { describe, expect, it } from "vitest";
import {
  notificationLines,
  type NotificationFilter,
} from "../notification-lines";
import { notificationRow, TITLES } from "./notification-row-test-support";

const EVERYTHING: NotificationFilter = {
  kinds: null,
  categories: null,
  unreadOnly: false,
  excludedTaskId: null,
};

function printed(text: string): Record<string, unknown>[] {
  const lines = text.split("\n").filter((line) => line.length > 0);
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("notificationLines", () => {
  it("writes one row as one line of the documented fields, in order", () => {
    const at = Date.UTC(2026, 11, 24, 9);
    const row = notificationRow("entry-1", { updatedAt: at }, TITLES);

    const text = notificationLines([row], EVERYTHING);

    expect(text.indexOf("\n")).toBe(text.length - 1);
    expect(Object.entries(printed(text)[0] ?? {})).toEqual(
      Object.entries({
        kind: "done",
        category: "task",
        event: "agent.stopped",
        task: "Checkout flow",
        chat: "Fix tests",
        title: "Checkout flow",
        body: "Fix checkout • Done",
        taskId: "task-1",
        chatId: "chat-1",
        hostId: "host-origin",
        entryId: "entry-1",
        at: "2026-12-24T09:00:00.000Z",
        unread: true,
      }),
    );
  });

  it("puts long text on one line, cut between characters", () => {
    const row = notificationRow(
      "entry-1",
      {},
      {
        epicTitle: `${"a".repeat(38)}😀tail`,
        chatTitle: `  first\n\n  ${"b".repeat(100)}`,
      },
    );

    expect(printed(notificationLines([row], EVERYTHING))[0]).toMatchObject({
      task: `${"a".repeat(38)}😀…`,
      chat: `first ${"b".repeat(33)}…`,
    });
  });

  const rows = [
    notificationRow("plain", {}, TITLES),
    notificationRow("failed", { severity: "failure" }, TITLES),
    notificationRow("read", { readAt: 2_000 }, TITLES),
    notificationRow("moved", { kind: "task.move.ended" }, TITLES),
    notificationRow("own", { epicId: "task-own" }, TITLES),
  ];

  it.each<[string, Partial<NotificationFilter>, string]>([
    ["kinds", { kinds: new Set(["failure"]) }, "failed"],
    ["task", { categories: new Set(["task"]) }, "plain failed read own"],
    ["collaboration", { categories: new Set(["collaboration"]) }, "moved"],
    ["unread only", { unreadOnly: true }, "plain failed moved own"],
    [
      "excluded task",
      { excludedTaskId: "task-own" },
      "plain failed read moved",
    ],
  ])("keeps only what passes: %s", (_name, filter, kept) => {
    const lines = notificationLines(rows, { ...EVERYTHING, ...filter });

    expect(printed(lines).map((line) => line.entryId)).toEqual(kept.split(" "));
  });

  it("writes the oldest row first", () => {
    const unordered = [3, 1, 2].map((updatedAt) =>
      notificationRow(`at-${updatedAt}`, { updatedAt }, TITLES),
    );

    const lines = printed(notificationLines(unordered, EVERYTHING));

    expect(lines.map((line) => line.entryId)).toEqual(["at-1", "at-2", "at-3"]);
  });
});
