import { describe, expect, it } from "vitest";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
import {
  summariesWithRow,
  summarizeTaskBots,
  writtenThreadsOnly,
  type TaskBotSummary,
  type TaskChatRow,
} from "../task-bots-model";

function chat(id: string, overrides: Partial<TaskChatRow>): TaskChatRow {
  return {
    id,
    title: id,
    parentId: null,
    parentKind: "none",
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ownedByViewer: true,
    hostId: "host-a",
    userId: "user-1",
    starterUserId: null,
    pendingMove: false,
    ...overrides,
  };
}

const thread = (id: string, overrides: Partial<TaskChatRow>): TaskChatRow =>
  chat(id, { chatKind: "thread", threadOf: "bot", ...overrides });

const CHATS: ReadonlyArray<TaskChatRow> = [
  chat("bot", { chatKind: "bot" }),
  chat("other-bot", { chatKind: "bot" }),
  thread("newest", { updatedAt: 30 }),
  thread("middle", { updatedAt: 20 }),
  thread("oldest", { updatedAt: 10 }),
  thread("archived", { updatedAt: 5, archivedAt: 6 }),
  thread("unwritten", { updatedAt: 25, firstMessageAt: null }),
  chat("agent", { chatKind: "agent", parentId: "middle", parentKind: "chat" }),
];
const CENSUS = censusOf({
  chatIds: CHATS.map((row) => row.id),
  uncheckedChatIds: [],
});

function derived(
  chats: ReadonlyArray<TaskChatRow>,
): ReadonlyArray<TaskBotSummary> {
  return writtenThreadsOnly(
    summarizeTaskBots({
      chats,
      census: CENSUS,
      activity: EMPTY_EPIC_AGENT_ACTIVITY,
      needsYou: new Map(),
      failures: new Map(),
    }),
  );
}

/** What replacing the row alone answers, and what deriving the bots answers. */
function changed(id: string, change: Partial<TaskChatRow>) {
  const before = derived(CHATS);
  const held = CHATS.find((row) => row.id === id);
  if (held === undefined) throw new Error(`no chat ${id}`);
  const next = { ...held, ...change };
  return {
    before,
    carried: summariesWithRow(before, held, next),
    whole: derived(CHATS.map((row) => (row === held ? next : row))),
  };
}

describe("summariesWithRow", () => {
  it.each<readonly [string, string, Partial<TaskChatRow>]>([
    ["a bot's title", "bot", { title: "Renamed" }],
    ["a bot's look", "bot", { appearance: { mark: null, color: "blue" } }],
    ["a bot's time", "bot", { updatedAt: 99 }],
    ["a thread's title", "middle", { title: "Renamed" }],
    ["the newest thread's time", "newest", { updatedAt: 99 }],
    ["a thread's time between its neighbours", "middle", { updatedAt: 29 }],
    ["an archived thread's title", "archived", { title: "Renamed" }],
    ["an archived thread's time", "archived", { updatedAt: 99 }],
    ["an agent's title", "agent", { title: "Renamed" }],
    ["an unwritten thread's title", "unwritten", { title: "Renamed" }],
  ])("answers as deriving the bots does for %s", (_name, id, change) => {
    const { carried, whole } = changed(id, change);
    expect(carried).toEqual(whole);
  });

  it("keeps the summaries of the bots the chat is not listed under", () => {
    const { before, carried } = changed("middle", { title: "Renamed" });
    expect(carried?.at(0)).not.toBe(before[0]);
    expect(carried?.at(1)).toBe(before[1]);
  });

  it.each<readonly [string, string, Partial<TaskChatRow>]>([
    ["a thread passes a newer one", "oldest", { updatedAt: 99 }],
    ["a thread falls behind an older one", "newest", { updatedAt: 15 }],
    ["a thread's time equals its neighbour's", "oldest", { updatedAt: 20 }],
    ["a thread is archived", "middle", { archivedAt: 40 }],
    ["a thread gets its first message", "unwritten", { firstMessageAt: 40 }],
    ["a bot changes hosts", "bot", { hostId: "host-b" }],
  ])("leaves it to a derivation when %s", (_name, id, change) => {
    expect(changed(id, change).carried).toBeNull();
  });
});
