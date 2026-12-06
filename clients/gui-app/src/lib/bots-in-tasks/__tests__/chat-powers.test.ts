import { describe, expect, it } from "vitest";
import {
  chatPowers,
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

  it("keeps the earlier powers of a chat a team computer's environment owns", () => {
    expect(powers({ record: { ownerUserId: "env_team" }, result: null })).toBe(
      TEAM_COMPUTER_CHAT_POWERS,
    );
    expect(powers({ record: { ownerUserId: "env_team" }, hostId: OTHER })).toBe(
      TEAM_COMPUTER_CHAT_POWERS,
    );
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

  it("is open in the window that made it", () => {
    expect(
      powers({
        hostId: OTHER,
        facts: { hostRunsOlder: true, createdHere: true },
      }),
    ).toBe("full");
  });
});

describe("hasStatedOrKeptRole", () => {
  it("is true for a stated kind or thread origin, and false for a kind-less chat by position alone", () => {
    expect(hasStatedOrKeptRole({ ...KINDLESS, chatKind: "bot" }, false)).toBe(
      true,
    );
    expect(hasStatedOrKeptRole({ ...KINDLESS, threadOf: "bot-1" }, false)).toBe(
      true,
    );
    expect(hasStatedOrKeptRole(KINDLESS, false)).toBe(false);
    expect(hasStatedOrKeptRole(null, false)).toBe(false);
  });

  it("keeps the role of a chat this window made, or a team computer's chat as before", () => {
    expect(hasStatedOrKeptRole(KINDLESS, true)).toBe(true);
    expect(
      hasStatedOrKeptRole({ ...KINDLESS, ownerUserId: "env_team" }, false),
    ).toBe(true);
  });
});
