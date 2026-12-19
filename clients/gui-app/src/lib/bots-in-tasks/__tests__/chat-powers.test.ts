import { describe, expect, it } from "vitest";
import {
  chatPowers,
  chatPowersNotice,
  type ChatPowersFacts,
  type ChatPowersRecord,
} from "@/lib/bots-in-tasks/chat-powers";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";

const LANE = "host-lane";
const OTHER = "host-other";
const OWNER = "owner-1";
const CHAT = "chat-1";
const NAMED = [{ ownerUserId: OWNER, chatId: CHAT }];
const NAMED_UNCHECKED = [
  { ownerUserId: OWNER, chatId: CHAT, reason: "no-evidence" as const },
];

const DONE: ChatMigrationResult = {
  runId: 1,
  quiet: false,
  outcome: "done",
  reason: null,
  kindlessAreUpdating: false,
  chatCreateReadiness: "ready",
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

  it("treats a kind-less chat an environment owns like any other: unknown on another host, and as the lane says on its own", () => {
    const team = { ownerUserId: "env_team" };
    expect(powers({ record: team, hostId: OTHER })).toBe("unknown");
    expect(powers({ record: team, result: null })).toBe("unknown");
    expect(powers({ record: team })).toBe("updating");
  });

  describe("a kind-less chat of the lane's host", () => {
    it("is unknown until the lane has a result", () => {
      expect(powers({ result: null })).toBe("unknown");
    });

    it("is as the result says: unchecked or being updated", () => {
      expect(powers({ result: { uncheckedChatIds: NAMED_UNCHECKED } })).toBe(
        "unchecked",
      );
      expect(powers({ result: { kindlessAreUpdating: true } })).toBe(
        "updating",
      );
      expect(powers({})).toBe("updating");
    });

    it("opens an existing chat on a held file unless the host is updating it", () => {
      const result = { chatCreateReadiness: "file-converting" } as const;
      expect(powers({ result })).toBe("full");
      expect(powers({ result: { ...result, kindlessAreUpdating: true } })).toBe(
        "updating",
      );
    });

    it("could not be checked after a run that could not finish", () => {
      expect(
        powers({ result: { outcome: "could-not-finish", reason: "storage" } }),
      ).toBe("unchecked");
    });

    it("honors the host's unchecked reason even for a chat created in this window", () => {
      for (const reason of ["team", "no-evidence", "unreachable"] as const) {
        expect(
          powers({
            result: {
              kindlessAreUpdating: true,
              uncheckedChatIds: [{ ownerUserId: OWNER, chatId: CHAT, reason }],
            },
            facts: { createdHere: true },
          }),
        ).toBe("unchecked");
      }
    });

    it("is unknown, not being updated, while no run has written its host's result", () => {
      expect(powers({ result: { runId: 0 } })).toBe("unknown");
    });

    it("is named by its id when no row says its owner", () => {
      expect(
        powers({ record: null, result: { uncheckedChatIds: NAMED_UNCHECKED } }),
      ).toBe("unchecked");
      expect(
        powers({
          record: { ownerUserId: "owner-2" },
          result: { uncheckedChatIds: NAMED_UNCHECKED },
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
});
