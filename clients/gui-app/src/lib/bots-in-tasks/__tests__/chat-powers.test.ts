import { describe, expect, it } from "vitest";
import {
  CHAT_POWERS_NOTICE,
  chatPowers,
  chatPowersNotice,
  SET_ASIDE_REPORT_CONTEXT,
  UNCHECKED_REPORT_CONTEXT,
  hasStatedOrKeptRole,
  TEAM_COMPUTER_CHAT_POWERS,
  type ChatPowersFacts,
  type ChatPowersRecord,
} from "@/lib/bots-in-tasks/chat-powers";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

const LANE = "host-lane";
const OTHER = "host-other";
const OWNER = "owner-1";
const CHAT = "chat-1";
const NAMED = [{ ownerUserId: OWNER, chatId: CHAT }];

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  exemptChatIds: [],
  uncheckedChatIds: [],
  setAsideChatIds: [],
  counts: { labelled: 0, unchecked: 0, setAside: 0, waiting: 0 },
};

const NONE: ChatPowersFacts = {
  createdHere: false,
  hostRunsOlder: false,
  laneHostRunsOlder: false,
};

const KINDLESS: ChatPowersRecord = {
  chatId: CHAT,
  ownerUserId: OWNER,
  chatKind: null,
  threadOf: null,
};

function powers(input: {
  readonly hostId?: string | null;
  readonly record?: Partial<ChatPowersRecord> | null;
  readonly result?: Partial<ChatMigrationResult> | null;
  readonly laneHostId?: string | null;
  readonly facts?: Partial<ChatPowersFacts>;
}) {
  return chatPowers(
    {
      chatId: CHAT,
      hostId: input.hostId === undefined ? LANE : input.hostId,
      record: input.record === null ? null : { ...KINDLESS, ...input.record },
    },
    {
      laneHostId: input.laneHostId === undefined ? LANE : input.laneHostId,
      result:
        input.result === null ? null : { ...DONE, ...(input.result ?? {}) },
    },
    { ...NONE, ...input.facts },
  );
}

describe("chatPowers", () => {
  it("opens a chat whose kind or thread origin is stated, at once, with no result", () => {
    expect(powers({ record: { chatKind: "bot" }, result: null })).toBe("full");
    expect(powers({ record: { threadOf: "bot-1" }, result: null })).toBe(
      "full",
    );
    expect(
      powers({ record: { chatKind: "bot" }, hostId: OTHER, result: null }),
    ).toBe("full");
  });

  it("sets aside a chat its lane names so, whatever kind it states", () => {
    expect(
      powers({
        record: { chatKind: "bot" },
        result: { setAsideChatIds: NAMED },
      }),
    ).toBe("set-aside");
  });

  it("opens a chat this window created, before its host says anything", () => {
    const createdHere = { createdHere: true };
    expect(powers({ result: null, facts: createdHere })).toBe("full");
    expect(
      powers({ result: { kindlessAreUpdating: true }, facts: createdHere }),
    ).toBe("full");
    expect(powers({ hostId: OTHER, facts: createdHere })).toBe("full");
  });

  it("keeps the earlier powers of a chat an environment owns on another host, and on the lane's only as its host says", () => {
    const team = { ownerUserId: "env_team" };
    expect(powers({ record: team, hostId: OTHER })).toBe(
      TEAM_COMPUTER_CHAT_POWERS,
    );
    expect(powers({ record: team, result: null })).toBe("unknown");
    expect(powers({ record: team })).toBe("updating");
  });

  describe("a kind-less chat of the lane's host", () => {
    it("is unknown until the lane has a result", () => {
      expect(powers({ result: null })).toBe("unknown");
    });

    it("is as the result says: unchecked, exempt or being updated", () => {
      expect(powers({ result: { uncheckedChatIds: NAMED } })).toBe("unchecked");
      expect(powers({ result: { exemptChatIds: NAMED } })).toBe("full");
      expect(powers({ result: { kindlessAreUpdating: true } })).toBe(
        "updating",
      );
      expect(powers({})).toBe("updating");
    });

    it("could not be checked after a run that could not finish, unless exempt", () => {
      expect(
        powers({ result: { outcome: "could-not-finish", reason: "storage" } }),
      ).toBe("unchecked");
      expect(
        powers({
          result: { outcome: "could-not-finish", exemptChatIds: NAMED },
        }),
      ).toBe("full");
    });

    it("is named by its id when no row says its owner", () => {
      expect(
        powers({ record: null, result: { uncheckedChatIds: NAMED } }),
      ).toBe("unchecked");
      expect(
        powers({
          record: { ownerUserId: "owner-2" },
          result: { uncheckedChatIds: NAMED },
        }),
      ).toBe("updating");
    });

    it("is older while the lane's host runs an older Traycer", () => {
      expect(powers({ result: null, facts: { laneHostRunsOlder: true } })).toBe(
        "older",
      );
    });
  });

  describe("a kind-less chat of another host", () => {
    it("is older when that host runs an older Traycer, else unknown", () => {
      expect(powers({ hostId: OTHER, facts: { hostRunsOlder: true } })).toBe(
        "older",
      );
      expect(powers({ hostId: OTHER })).toBe("unknown");
    });

    it("is unknown read with no lane, or on no known host", () => {
      expect(powers({ laneHostId: null, facts: { hostRunsOlder: true } })).toBe(
        "unknown",
      );
      expect(powers({ hostId: null, facts: { hostRunsOlder: true } })).toBe(
        "unknown",
      );
    });
  });
});

describe("a chat on a computer that runs an older Traycer", () => {
  it("is older whatever kind it states or whoever owns it, on the lane's host or another", () => {
    const stated = { chatKind: "bot" } as const;
    const team = { ownerUserId: "env_team" };
    expect(powers({ record: stated, facts: { laneHostRunsOlder: true } })).toBe(
      "older",
    );
    expect(
      powers({ record: stated, hostId: OTHER, facts: { hostRunsOlder: true } }),
    ).toBe("older");
    expect(powers({ record: team, facts: { laneHostRunsOlder: true } })).toBe(
      "older",
    );
    expect(
      powers({ record: team, hostId: OTHER, facts: { hostRunsOlder: true } }),
    ).toBe("older");
  });

  it("is older in the window that made it too", () => {
    expect(
      powers({
        hostId: OTHER,
        facts: { hostRunsOlder: true, createdHere: true },
      }),
    ).toBe("older");
    expect(
      powers({ facts: { laneHostRunsOlder: true, createdHere: true } }),
    ).toBe("older");
  });
});

describe("a kind-less chat of a team computer that is the task's own", () => {
  const NEVER_SORTS = { sortsChats: false };

  it("keeps its earlier powers, whoever owns it, once its host says it never sorts its chats", () => {
    expect(powers({ result: NEVER_SORTS })).toBe(TEAM_COMPUTER_CHAT_POWERS);
    expect(
      powers({ record: { ownerUserId: "env_team" }, result: NEVER_SORTS }),
    ).toBe(TEAM_COMPUTER_CHAT_POWERS);
  });

  it("stays closed while that host holds an update's state, and opens once it clears", () => {
    expect(
      powers({ result: { ...NEVER_SORTS, kindlessAreUpdating: true } }),
    ).toBe("updating");
    expect(
      powers({ result: { ...NEVER_SORTS, outcome: "could-not-finish" } }),
    ).toBe("unchecked");
    expect(
      powers({ result: { ...NEVER_SORTS, uncheckedChatIds: NAMED } }),
    ).toBe("unchecked");
    expect(powers({ result: { ...NEVER_SORTS, setAsideChatIds: NAMED } })).toBe(
      "set-aside",
    );
    expect(powers({ result: NEVER_SORTS })).toBe(TEAM_COMPUTER_CHAT_POWERS);
  });

  it("is older while its host runs an older Traycer", () => {
    expect(
      powers({ result: NEVER_SORTS, facts: { laneHostRunsOlder: true } }),
    ).toBe("older");
  });

  it("is as today when the host says it sorts its chats, or says nothing", () => {
    expect(powers({ result: { sortsChats: true } })).toBe("updating");
    expect(powers({})).toBe("updating");
  });

  it("is unknown, not being updated, while no run has written its host's result", () => {
    expect(powers({ result: { runId: 0 } })).toBe("unknown");
    expect(powers({ result: { runId: 0, sortsChats: true } })).toBe("unknown");
  });
});

describe("hasStatedOrKeptRole", () => {
  const ON_LANE = { onLane: true, result: DONE };
  const ELSEWHERE = { onLane: false, result: DONE };

  it("is true for a stated kind or thread origin, and false for a kind-less chat by position alone", () => {
    expect(
      hasStatedOrKeptRole({ ...KINDLESS, chatKind: "bot" }, false, ON_LANE),
    ).toBe(true);
    expect(
      hasStatedOrKeptRole({ ...KINDLESS, threadOf: "bot-1" }, false, ON_LANE),
    ).toBe(true);
    expect(hasStatedOrKeptRole(KINDLESS, false, ON_LANE)).toBe(false);
    expect(hasStatedOrKeptRole(null, false, ON_LANE)).toBe(false);
  });

  it("keeps the role of a chat this window made, and a team computer's chat as before", () => {
    const team = { ...KINDLESS, ownerUserId: "env_team" };
    expect(hasStatedOrKeptRole(KINDLESS, true, ON_LANE)).toBe(true);
    expect(hasStatedOrKeptRole(team, false, ELSEWHERE)).toBe(true);
    expect(hasStatedOrKeptRole(team, false, ON_LANE)).toBe(false);
    expect(
      hasStatedOrKeptRole(KINDLESS, false, {
        onLane: true,
        result: { ...DONE, sortsChats: false },
      }),
    ).toBe(true);
    expect(
      hasStatedOrKeptRole(KINDLESS, false, {
        onLane: true,
        result: { ...DONE, sortsChats: false, kindlessAreUpdating: true },
      }),
    ).toBe(false);
  });
});

describe("chatPowersNotice", () => {
  it.each([
    ["unknown", "This bot is read-only until Traycer has checked it."],
    [
      "older",
      "This bot is on another computer, which runs an older Traycer. Update Traycer there to use it from here.",
    ],
    [
      "unchecked",
      "We couldn't finish checking this bot. It's read-only for now.",
    ],
    ["updating", "This bot is read-only until its update finishes."],
    [
      "set-aside",
      "This bot couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.",
    ],
  ] as const)("names a bot in the %s notice", (powers, text) => {
    expect(chatPowersNotice(powers, "bot")).toBe(text);
  });

  it("names a thread, and swaps nothing but the noun", () => {
    for (const powers of [
      "unknown",
      "older",
      "unchecked",
      "updating",
      "set-aside",
    ] as const) {
      expect(chatPowersNotice(powers, "thread")).toBe(
        chatPowersNotice(powers, "bot").replace("bot", "thread"),
      );
    }
    expect(chatPowersNotice("updating", "thread")).toBe(
      "This thread is read-only until its update finishes.",
    );
  });

  it("reads the table of notices as an agent, the word for a chat of unsettled kind", () => {
    expect(CHAT_POWERS_NOTICE.unknown).toBe(
      "This agent is read-only until Traycer has checked it.",
    );
    expect(CHAT_POWERS_NOTICE.unchecked).toBe(
      "We couldn't finish checking this agent. It's read-only for now.",
    );
    expect(CHAT_POWERS_NOTICE.updating).toBe(
      "This agent is read-only until its update finishes.",
    );
    expect(CHAT_POWERS_NOTICE["set-aside"]).toBe(
      "This agent couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.",
    );
    expect(CHAT_POWERS_NOTICE.older).toBe(chatPowersNotice("older", "agent"));
  });

  it("titles the two reports with the agent word", () => {
    expect(SET_ASIDE_REPORT_CONTEXT.title).toBe(
      "This agent couldn't be updated",
    );
    expect(UNCHECKED_REPORT_CONTEXT.title).toBe(
      "Couldn't finish checking this agent",
    );
  });
});
