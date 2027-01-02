import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  taskChatRowOf,
  type TaskBotState,
  type TaskThreadSummary,
} from "../task-bots-model";
import {
  agentCountWords,
  botActivityParts,
  botCardActivityParts,
  botStateParts,
  botStateWord,
  needsYouAsk,
  newestStartedFirst,
  panelTimeLabel,
} from "../task-thread-state";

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
    activity: "idle",
    workerActivity: "idle",
    needsYou: null,
    failed: false,
    workerFailedHostIds: [],
    failedHostIds: [],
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

const NOW = Date.UTC(2026, 5, 1, 12, 0);
const BOT_ROW = taskChatRowOf(
  chatProjection("bot-1", {
    title: "A bot",
    chatKind: "bot",
    updatedAt: NOW - 60_000,
  }),
  {},
);
const NEVER_SEEN = { byChatId: {} };
const SEEN_BEFORE = {
  byChatId: {
    "bot-1": { lastSeenAt: BOT_ROW.updatedAt - 1 },
  },
};
function state(overrides: Partial<TaskBotState>): TaskBotState {
  return {
    activity: "idle",
    needsYou: null,
    failed: false,
    activeWorkers: 0,
    ...overrides,
    ownFailed: overrides.ownFailed ?? overrides.failed ?? false,
  };
}

describe("botActivityParts", () => {
  it.each(["working", "waiting"] as const)(
    "says %s with no detail, whatever else holds and however recently it moved",
    (activity) => {
      const parts = botActivityParts(
        state({ activity, needsYou: "reply", failed: true, activeWorkers: 3 }),
        BOT_ROW,
        true,
        NOW,
      );
      expect(parts).toEqual({
        word: activity === "working" ? "Working" : "Waiting",
        detail: null,
      });
    },
  );

  it("shows the time and says Replied only for an unread reply", () => {
    const time = panelTimeLabel(BOT_ROW.updatedAt, NOW);
    expect(botActivityParts(state({}), BOT_ROW, false, NOW)).toEqual({
      word: "Idle",
      detail: time,
    });
    expect(botActivityParts(state({}), BOT_ROW, true, NOW)).toEqual({
      word: "Replied",
      detail: time,
    });
  });

  it("keeps the resting word and time with Needs you and Failed set", () => {
    expect(
      botActivityParts(
        state({ needsYou: "approval", failed: true }),
        BOT_ROW,
        true,
        NOW,
      ).word,
    ).toBe("Replied");
  });
});

describe("botStateWord, the hover card's word", () => {
  it("is Working, Waiting, Idle or Replied with the time, and never Needs you or Failed", () => {
    const time = panelTimeLabel(BOT_ROW.updatedAt, NOW);
    expect(
      botStateWord(
        state({ activity: "working", failed: true }),
        BOT_ROW,
        NEVER_SEEN,
        NOW,
      ),
    ).toBe("Working");
    expect(
      botStateWord(
        state({ activity: "waiting", needsYou: "reply" }),
        BOT_ROW,
        NEVER_SEEN,
        NOW,
      ),
    ).toBe("Waiting");
    expect(
      botStateWord(
        state({ needsYou: "reply", failed: true }),
        BOT_ROW,
        NEVER_SEEN,
        NOW,
      ),
    ).toBe("Idle");
    expect(botStateWord(state({}), BOT_ROW, SEEN_BEFORE, NOW)).toBe(
      `Replied \u00b7 ${time}`,
    );
  });
});

describe("the words a Tasks-list slot keeps", () => {
  it("says a working bot's workers, a needs-you ask and a bare Failed", () => {
    expect(
      botStateParts(
        { kind: "working", agents: 2 },
        BOT_ROW,
        { readState: NEVER_SEEN, offer: "link" },
        NOW,
      ),
    ).toEqual({ word: "Working", detail: "2 workers" });
    expect(
      botStateParts(
        { kind: "working", agents: 0 },
        BOT_ROW,
        { readState: NEVER_SEEN, offer: "link" },
        NOW,
      ),
    ).toEqual({ word: "Working", detail: null });
    expect(
      botStateParts(
        { kind: "needs-you", reason: "approval" },
        BOT_ROW,
        { readState: NEVER_SEEN, offer: "link" },
        NOW,
      ),
    ).toEqual({ word: "Needs you", detail: needsYouAsk("approval", "link") });
    expect(
      botStateParts(
        { kind: "failed" },
        BOT_ROW,
        { readState: NEVER_SEEN, offer: "link" },
        NOW,
      ),
    ).toEqual({ word: "Failed", detail: null });
    expect(agentCountWords(1)).toBe("1 worker");
  });
});

describe("a wait over credits", () => {
  it.each([
    { offer: "link" as const, ask: "add credits" },
    { offer: "words" as const, ask: "out of credits" },
    { offer: "nothing" as const, ask: "out of credits" },
  ])("asks '$ask' for $offer", ({ offer, ask }) => {
    expect(needsYouAsk("credits", offer)).toBe(ask);
    expect(
      botStateParts(
        { kind: "needs-you", reason: "credits" },
        BOT_ROW,
        { readState: NEVER_SEEN, offer },
        NOW,
      ),
    ).toEqual({ word: "Needs you", detail: ask });
  });
});

describe("botCardActivityParts, the hover card's words in two parts", () => {
  it("says Idle with no time, and Replied with its time once the bot moved after being seen", () => {
    expect(botCardActivityParts(state({}), BOT_ROW, NEVER_SEEN, NOW)).toEqual({
      word: "Idle",
      detail: null,
    });
    expect(botCardActivityParts(state({}), BOT_ROW, SEEN_BEFORE, NOW)).toEqual({
      word: "Replied",
      detail: panelTimeLabel(BOT_ROW.updatedAt, NOW),
    });
  });

  it("says Working or Waiting with no time, whatever else holds", () => {
    expect(
      botCardActivityParts(
        state({ activity: "working", needsYou: "reply", failed: true }),
        BOT_ROW,
        SEEN_BEFORE,
        NOW,
      ),
    ).toEqual({ word: "Working", detail: null });
    expect(
      botCardActivityParts(
        state({ activity: "waiting" }),
        BOT_ROW,
        SEEN_BEFORE,
        NOW,
      ).detail,
    ).toBeNull();
  });
});
