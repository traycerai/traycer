import { describe, expect, it } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  chatPowersIn,
  statedKindOn,
} from "@/lib/bots-in-tasks/use-chat-powers";
import {
  hasStatedOrKeptRole,
  type ChatPowers,
  type ChatPowersFacts,
} from "@/lib/bots-in-tasks/chat-powers";
import {
  EMPTY_CHAT_MIGRATION_SLICE,
  type ChatMigrationResult,
} from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The one answer per chat, row by row of the ticket's table of states, through
 * the task's own rows and result: what a person may do with a chat that no
 * stated kind has opened. Each case names its row. The order of the rule's
 * clauses is `chat-powers.test.ts`'s.
 */

const LANE = "host-lane";
const ELSEWHERE = "host-elsewhere";
const RETIRED = "host-retired";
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

const NO_FACTS: ChatPowersFacts = {
  createdHere: false,
  hostRunsOlder: false,
  laneHostRunsOlder: false,
};

type Situation = {
  /** The task's row of the chat, or `none` for no row. */
  readonly row?: Partial<ChatProjection> | "none";
  readonly result?: Partial<ChatMigrationResult> | "none";
  readonly laneHostId?: string | null;
  readonly hostId?: string | null;
  readonly facts?: Partial<ChatPowersFacts>;
};

/** What the person may do with the chat in this situation. */
function answer(situation: Situation): ChatPowers {
  const hostId = situation.hostId === undefined ? LANE : situation.hostId;
  const rows: Record<string, ChatProjection> =
    situation.row === "none"
      ? {}
      : {
          [CHAT]: chatProjection(CHAT, {
            hostId,
            userId: OWNER,
            ...situation.row,
          }),
        };
  const result =
    situation.result === "none"
      ? null
      : { ...DONE, ...(situation.result ?? {}) };
  return chatPowersIn(
    {
      epicId: "epic-answer",
      chats: { byId: rows, allIds: Object.keys(rows) },
      chatMigration: {
        generation: result === null ? null : "generation-1",
        seq: result === null ? null : 1,
        result,
        lastFinished: null,
      },
    },
    { chatId: CHAT, hostId },
    situation.laneHostId === undefined ? LANE : situation.laneHostId,
    { ...NO_FACTS, ...situation.facts },
  );
}

describe("the rows that open a chat at once", () => {
  it("row 1: a chat labelled bot or thread is open on any host, with or without a result", () => {
    for (const chatKind of ["bot", "thread"] as const) {
      for (const hostId of [LANE, ELSEWHERE]) {
        for (const result of ["none", {}] as const) {
          expect(
            answer({ row: { chatKind }, hostId, result }),
            `${chatKind} on ${hostId}`,
          ).toBe("full");
        }
      }
    }
  });

  it("row 14: a chat of another computer labelled there is open, from its record's kind", () => {
    expect(answer({ hostId: ELSEWHERE, row: { chatKind: "bot" } })).toBe(
      "full",
    );
  });

  it("row 22: the person's own new chat is open before its record lands, with no row and no result", () => {
    expect(
      answer({ row: "none", result: "none", facts: { createdHere: true } }),
    ).toBe("full");
    expect(
      answer({
        hostId: ELSEWHERE,
        row: "none",
        facts: { createdHere: true },
      }),
    ).toBe("full");
  });

  it("row 8a: a new bot on a held file is open from the exempt list, with no stated kind", () => {
    expect(
      answer({ result: { kindlessAreUpdating: true, exemptChatIds: NAMED } }),
    ).toBe("full");
  });
});

describe("a kind-less chat of the lane's host", () => {
  it("row 3: is neutral before the first result", () => {
    expect(answer({ result: "none" })).toBe("unknown");
  });

  it("row 4: is neutral again once the status connection is lost and the slice is cleared", () => {
    expect(answer({ result: {} })).toBe("updating");
    expect(answer({ result: "none" })).toBe("unknown");
  });

  it("row 5: is being updated on a held file or under a run", () => {
    expect(answer({ result: { kindlessAreUpdating: true } })).toBe("updating");
  });

  it("row 6: is unchecked when the result names it, including a chat that can never be proved", () => {
    expect(answer({ result: { uncheckedChatIds: NAMED } })).toBe("unchecked");
  });

  it("row 7: is set aside when the result names it", () => {
    expect(answer({ result: { setAsideChatIds: NAMED } })).toBe("set-aside");
  });

  it("row 9: after a done run, a chat it never named (moved in, or arrived after) is being updated, not open", () => {
    expect(answer({ result: { outcome: "done" } })).toBe("updating");
  });

  it("row 10: a restored tile with no row is being updated under a done result, neutral with none", () => {
    expect(answer({ row: "none", result: {} })).toBe("updating");
    expect(answer({ row: "none", result: "none" })).toBe("unknown");
  });
});

describe("a kind-less chat the lane does not speak for", () => {
  it("row 11: a chat under a retired host id is neutral until its host labels it", () => {
    expect(answer({ hostId: RETIRED, row: { hostId: RETIRED } })).toBe(
      "unknown",
    );
    // Labelled by its host, the record states the kind and it is open.
    expect(
      answer({
        hostId: RETIRED,
        row: { hostId: RETIRED, chatKind: "bot" },
      }),
    ).toBe("full");
  });

  it("row 12: a row with no host keeps a stated kind, and a kind-less one is neutral", () => {
    expect(
      answer({ hostId: null, row: { hostId: null, chatKind: "bot" } }),
    ).toBe("full");
    expect(answer({ hostId: null, row: { hostId: null } })).toBe("unknown");
  });

  it.each([
    ["15: an old server dropped the kind", ELSEWHERE],
    ["16: not labelled there yet", ELSEWHERE],
    ["17: being updated, unchecked or set aside there", ELSEWHERE],
    ["18: offline and never connected in this run", ELSEWHERE],
  ])("row %s: is neutral in the list", (_row, hostId) => {
    expect(answer({ hostId })).toBe("unknown");
  });

  it("rows 13 and 19: another computer known to run an older Traycer is older, kind-less or labelled", () => {
    const older = { hostRunsOlder: true };
    expect(answer({ hostId: ELSEWHERE, facts: older })).toBe("older");
    expect(
      answer({ hostId: ELSEWHERE, row: { chatKind: "bot" }, facts: older }),
    ).toBe("older");
  });
});

describe("the task's own computer and a team's", () => {
  it("row 21: every chat on a lane host that runs an older Traycer is older, with no result ever", () => {
    expect(answer({ result: "none", facts: { laneHostRunsOlder: true } })).toBe(
      "older",
    );
    expect(
      answer({
        result: "none",
        row: { chatKind: "bot" },
        facts: { laneHostRunsOlder: true },
      }),
    ).toBe("older");
  });

  it("row 20: a team computer's chat keeps the powers it had, on the task's own once its host says it never sorts its chats, and elsewhere when an environment owns it", () => {
    expect(answer({ result: { sortsChats: false } })).toBe("full");
    expect(
      answer({ row: { userId: "env_team" }, result: { sortsChats: false } }),
    ).toBe("full");
    expect(answer({ row: { userId: "env_team" } })).toBe("updating");
    expect(
      answer({
        row: { userId: "env_team" },
        hostId: ELSEWHERE,
        result: "none",
      }),
    ).toBe("full");
  });
});

describe("a chat the lane's host names, wherever its kind is stated", () => {
  it("set aside outranks a stated kind and a stale open", () => {
    expect(
      answer({ row: { chatKind: "bot" }, result: { setAsideChatIds: NAMED } }),
    ).toBe("set-aside");
  });
});

describe("what a row's position alone decides", () => {
  it("is where a kind-less chat is listed, never whether it is open", () => {
    const record = {
      chatId: CHAT,
      ownerUserId: OWNER,
      chatKind: null,
      threadOf: null,
    } as const;
    expect(
      hasStatedOrKeptRole(record, false, { onLane: true, result: DONE }),
    ).toBe(false);
    expect(answer({ row: { parentId: null } })).toBe("updating");
    expect(answer({ row: { parentId: "bot-1" } })).toBe("updating");
  });

  it("reads the kind a chat states on its own host, never a same-id chat's of another", () => {
    const state = {
      chats: {
        byId: {
          [CHAT]: chatProjection(CHAT, {
            hostId: ELSEWHERE,
            userId: OWNER,
            chatKind: "agent",
          }),
        },
        allIds: [CHAT],
      },
      chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    };

    expect(statedKindOn(state, { chatId: CHAT, hostId: ELSEWHERE }, LANE)).toBe(
      "agent",
    );
    expect(
      statedKindOn(state, { chatId: CHAT, hostId: LANE }, LANE),
    ).toBeNull();
  });
});
