import "../../../task/__tests__/storage";
import { describe, expect, it } from "vitest";
import type { TaskLive } from "../../../../live/directory/task";
import {
  chat,
  cloudChat,
  taskLive,
  thread,
  VIEWER,
  worker,
} from "../../../task/__tests__/fixtures";
import { type ChatLine, type Line, taskModel } from "../../../task/lists";
import { stateOf, switcherLines } from "../switcher-lines";

const NONE: ReadonlySet<string> = new Set();

function linesOf(
  live: Partial<TaskLive>,
  open: ReadonlySet<string>,
): readonly Line[] {
  return switcherLines(
    taskModel({
      taskId: "task",
      live: taskLive(live),
      viewerId: VIEWER,
      places: new Map(),
      now: 100,
    }),
    open,
  );
}

function drawn(lines: readonly Line[]): string[] {
  return lines.map((line) =>
    line.type === "heading"
      ? `# ${line.title}`
      : `${"  ".repeat(line.depth)}${line.id}`,
  );
}

describe("switcherLines", () => {
  it("lists the person's and teammates' bots in the person's order", () => {
    const lines = linesOf(
      {
        rows: [
          chat("first", { createdAt: 1 }),
          chat("second", { createdAt: 2 }),
        ],
        cloudChats: [cloudChat("guest", { createdAt: 3 })],
        botOrder: ["t:guest", "me:second"],
      },
      NONE,
    );
    expect(drawn(lines)).toEqual(["guest", "second", "first"]);
  });

  it("adds, unindented, only the threads and workers that are open or ask", () => {
    const lines = linesOf(
      {
        rows: [
          chat("bot", {}),
          thread("open-thread", "bot", {}),
          thread("asking-thread", "bot", {}),
          thread("quiet-thread", "bot", {}),
          worker("open-worker", "bot", {}),
          worker("quiet-worker", "bot", {}),
        ],
        needsYou: new Map([["asking-thread", "reply"]]),
      },
      new Set(["bot", "open-thread", "open-worker"]),
    );
    const [first, heading, ...others] = drawn(lines);
    expect([first, heading]).toEqual(["bot", "# Open chats"]);
    expect(others.sort()).toEqual([
      "asking-thread",
      "open-thread",
      "open-worker",
    ]);
  });
});

describe("stateOf", () => {
  function state(overrides: Partial<ChatLine>) {
    const [bot] = linesOf({ rows: [chat("bot", {})] }, NONE);
    if (bot.type !== "chat") throw new Error("No bot line");
    return stateOf({ ...bot, ...overrides });
  }

  it("shows the most pressing of what is true of a chat", () => {
    const busy = { activity: "working", unread: true } as const;
    expect(state({ ...busy, failed: true, asks: "Reply" })).toBe("needs-you");
    expect(state({ ...busy, failed: true })).toBe("failed");
    expect(state(busy)).toBe("working");
    expect(state({ activity: "waiting", unread: true })).toBe("waiting");
  });
});
