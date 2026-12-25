import { afterEach, describe, expect, it } from "vitest";
import type {
  ReferencedAgent,
  ResolveAgentReferenceResponse,
} from "@traycer/protocol/host/agent/reference";
import {
  CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
  type ChatOpenExpectation,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  decideAgentOpen,
  decideAgentChipClick,
  decideOfflineAgentChipClick,
  listedAgentMatch,
  listedRefusesNewOpen,
  sameAgentAddress,
  type AgentChipSource,
  type AgentOpenVerdict,
  type ListedAgentMatch,
  type OpenTaskView,
} from "@/components/chat/located-agent-open";
import { openAgreesWithHeldExpectation } from "@/lib/chats/chat-open-expectations";
import {
  HOST_ID,
  answerListWith,
  artifactProjection,
  listedRefRow,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import type { ArtifactRecord } from "@/stores/epics/open-epic/artifact-record";
import type { ChatRecordRefRow } from "@/stores/epics/open-epic/chat-record-refs";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const TASK = "task-1";
const HOST = "host-1";
const LIST = { source: "list", legacyWinner: false } as const;
/** The expectation held at the address of `agent({})`: its own owner and public id. */
const HELD_BY_AGENT: ChatOpenExpectation = {
  ownerUserId: "owner-1",
  publicId: "agt-public-1",
};

function agent(overrides: Partial<ReferencedAgent>): ReferencedAgent {
  return {
    identity: { taskId: TASK, chatId: "chat-1", ownerUserId: "owner-1" },
    ownerHostId: HOST,
    publicId: "agt-public-1",
    title: "Fix the build",
    ...overrides,
  };
}

/** The open task listing `listed`, with `tileOpen` as whether the open lands on its chat tile already open. */
function openTask(listed: ListedAgentMatch, tileOpen: boolean): OpenTaskView {
  return {
    epicId: TASK,
    matchFor: () => listed,
    opensOntoOpenTile: () => tileOpen,
    heldExpectation: () => null,
    heldByOtherOwner: () => false,
  };
}

const LISTED_SAME: ListedAgentMatch = "same";

describe("sameAgentAddress", () => {
  it("ignores the title", () => {
    expect(
      sameAgentAddress(agent({ title: "Before" }), agent({ title: "After" })),
    ).toBe(true);
  });

  it("ignores the public id, which the click compares on its own", () => {
    expect(
      sameAgentAddress(
        agent({ publicId: "agt-public-1" }),
        agent({ publicId: "agt-other" }),
      ),
    ).toBe(true);
    expect(sameAgentAddress(agent({}), agent({ publicId: null }))).toBe(true);
  });

  it("differs by task, chat, owner or host", () => {
    expect(sameAgentAddress(agent({}), agent({ ownerHostId: "host-2" }))).toBe(
      false,
    );
    expect(
      sameAgentAddress(
        agent({}),
        agent({
          identity: { taskId: TASK, chatId: "chat-1", ownerUserId: "owner-2" },
        }),
      ),
    ).toBe(false);
  });
});

describe("decideAgentOpen in another task", () => {
  it("opens elsewhere only for an answer that carries its public id", () => {
    const elsewhere: OpenTaskView = {
      epicId: "another-task",
      matchFor: () => "absent",
      opensOntoOpenTile: () => false,
      heldExpectation: () => null,
      heldByOtherOwner: () => false,
    };

    expect(
      decideAgentOpen({
        ...LIST,
        agent: agent({}),
        openTask: elsewhere,
        servingChatSubscribeVersion: null,
      }),
    ).toMatchObject({ kind: "open-elsewhere" });
    expect(
      decideAgentOpen({
        ...LIST,
        agent: agent({ publicId: null }),
        openTask: elsewhere,
        servingChatSubscribeVersion: null,
      }),
    ).toEqual({ kind: "not-checked" });
    expect(
      decideAgentOpen({
        ...LIST,
        agent: agent({ publicId: null }),
        openTask: null,
        servingChatSubscribeVersion: null,
      }),
    ).toEqual({ kind: "not-checked" });
  });
});

describe("decideAgentOpen for an agent of the open task", () => {
  it("names the stored public id when it opens elsewhere, never anything else", () => {
    const verdict = decideAgentOpen({
      ...LIST,
      agent: agent({ publicId: "Agt-Stored-Spelling" }),
      openTask: null,
      servingChatSubscribeVersion: null,
    });

    expect(verdict).toMatchObject({
      kind: "open-elsewhere",
      publicId: "Agt-Stored-Spelling",
    });
  });

  it("is not checked for an answer without a public id that the task does not list", () => {
    expect(
      decideAgentOpen({
        ...LIST,
        agent: agent({ publicId: null }),
        openTask: openTask("absent", false),
        servingChatSubscribeVersion: null,
      }),
    ).toEqual({ kind: "not-checked" });
  });

  it("opens an answer without a public id that the task lists at the whole address, stating the owner alone", () => {
    expect(
      decideAgentOpen({
        ...LIST,
        agent: agent({ publicId: null }),
        openTask: openTask(LISTED_SAME, false),
        servingChatSubscribeVersion: null,
      }),
    ).toMatchObject({
      kind: "open-here",
      expected: { ownerUserId: "owner-1", publicId: null },
    });
  });

  it("opens an agent the task lists with its tile already open as it is, stating no expectation", () => {
    expect(
      decideAgentOpen({
        ...LIST,
        agent: agent({}),
        openTask: openTask(LISTED_SAME, true),
        servingChatSubscribeVersion: null,
      }),
    ).toMatchObject({ kind: "open-here", expected: null });
  });

  it("states the owner and the public id when the listed agent's tile is not open", () => {
    expect(
      decideAgentOpen({
        ...LIST,
        agent: agent({}),
        openTask: openTask(LISTED_SAME, false),
        servingChatSubscribeVersion: null,
      }),
    ).toMatchObject({
      kind: "open-here",
      expected: { ownerUserId: "owner-1", publicId: "agt-public-1" },
    });
  });

  it("still states an expectation for an agent the task does not list, though a tile is open", () => {
    expect(
      decideAgentOpen({
        ...LIST,
        agent: agent({}),
        openTask: openTask("absent", true),
        servingChatSubscribeVersion: null,
      }),
    ).toMatchObject({
      kind: "open-here",
      expected: { ownerUserId: "owner-1", publicId: "agt-public-1" },
    });
  });

  it("asks the task whether the open lands on an open tile, about the agent the answer names", () => {
    const asked: ReferencedAgent[] = [];
    const task: OpenTaskView = {
      epicId: TASK,
      matchFor: () => LISTED_SAME,
      opensOntoOpenTile: (opened) => {
        asked.push(opened);
        return false;
      },
      heldExpectation: () => null,
      heldByOtherOwner: () => false,
    };
    const answered = agent({});

    decideAgentOpen({
      ...LIST,
      agent: answered,
      openTask: task,
      servingChatSubscribeVersion: null,
    });

    expect(asked).toEqual([answered]);
  });
});

describe("decideAgentChipClick", () => {
  const SHOWN_LIST = { ...LIST, shown: agent({}) };

  function answer(now: ReferencedAgent): ResolveAgentReferenceResponse {
    return { result: { match: "agent", agent: now } };
  }

  function click(input: {
    readonly shown: ReferencedAgent;
    readonly source: AgentChipSource;
    readonly legacyWinner: boolean;
    readonly now: ResolveAgentReferenceResponse | null;
    readonly tileOpen: boolean;
    readonly heldExpectation: ChatOpenExpectation | null;
    readonly servingChatSubscribeVersion: SchemaVersion | null;
  }): AgentOpenVerdict {
    return decideAgentChipClick({
      servingPeerIsPool: false,
      shown: input.shown,
      source: input.source,
      legacyWinner: input.legacyWinner,
      now: input.now,
      openTask: {
        ...openTask(LISTED_SAME, input.tileOpen),
        heldExpectation: () => input.heldExpectation,
      },
      servingChatSubscribeVersion: input.servingChatSubscribeVersion,
    });
  }

  const BASE = {
    ...SHOWN_LIST,
    now: answer(agent({})),
    tileOpen: false,
    heldExpectation: null,
    servingChatSubscribeVersion: null,
  };

  it("is not checked when the re-check could not answer", () => {
    expect(click({ ...BASE, now: null })).toEqual({ kind: "not-checked" });
  });

  it("is not identified when the re-check answers none or a different tuple", () => {
    expect(click({ ...BASE, now: { result: { match: "none" } } })).toEqual({
      kind: "not-identified",
    });
    const differing: ReadonlyArray<Partial<ReferencedAgent>> = [
      { ownerHostId: "host-2" },
      { identity: { taskId: TASK, chatId: "chat-2", ownerUserId: "owner-1" } },
      { identity: { taskId: TASK, chatId: "chat-1", ownerUserId: "owner-2" } },
      {
        identity: {
          taskId: "task-2",
          chatId: "chat-1",
          ownerUserId: "owner-1",
        },
      },
    ];
    for (const change of differing) {
      expect(click({ ...BASE, now: answer(agent(change)) })).toEqual({
        kind: "not-identified",
      });
    }
  });

  it("is not identified when a shown public id is lost or changed, from either source", () => {
    for (const source of ["list", "host"] as const) {
      expect(
        click({ ...BASE, source, now: answer(agent({ publicId: null })) }),
      ).toEqual({ kind: "not-identified" });
      expect(
        click({
          ...BASE,
          source,
          now: answer(agent({ publicId: "agt-other" })),
        }),
      ).toEqual({ kind: "not-identified" });
    }
  });

  it("accepts the re-check's public ID spelled in different case", () => {
    expect(
      click({
        ...BASE,
        now: answer(agent({ publicId: "AGT-PUBLIC-1" })),
        servingChatSubscribeVersion: { major: 1, minor: 49 },
      }),
    ).toMatchObject({
      kind: "open-here",
      expected: { ownerUserId: "owner-1", publicId: "AGT-PUBLIC-1" },
    });
  });

  it("carries the re-check's public id when the chip was drawn without one", () => {
    for (const source of ["list", "host"] as const) {
      expect(
        click({
          ...BASE,
          source,
          shown: agent({ publicId: null }),
          now: answer(agent({ publicId: "agt-new" })),
        }),
      ).toMatchObject({
        kind: "open-here",
        expected: { ownerUserId: "owner-1", publicId: "agt-new" },
      });
    }
  });

  it("opens owner-only for a list chip and not at all for a host chip when both answers carry no public id", () => {
    const nulls = {
      ...BASE,
      shown: agent({ publicId: null }),
      now: answer(agent({ publicId: null })),
    };

    expect(click({ ...nulls, source: "list" })).toMatchObject({
      kind: "open-here",
      expected: { ownerUserId: "owner-1", publicId: null },
    });
    expect(click({ ...nulls, source: "host" })).toEqual({
      kind: "not-checked",
    });
  });

  it("focuses an already-open listed tile with no expectation, after the re-check", () => {
    expect(click({ ...BASE, tileOpen: true })).toMatchObject({
      kind: "open-here",
      expected: null,
    });
    expect(
      click({ ...BASE, tileOpen: true, now: { result: { match: "none" } } }),
    ).toEqual({ kind: "not-identified" });
  });

  describe("on a serving host below the expectation's minor", () => {
    const BELOW: SchemaVersion = {
      major: 1,
      minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR - 1,
    };
    const AT: SchemaVersion = {
      major: 1,
      minor: CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
    };

    it("opens a list chip unpinned only when the old lookup names the same chat", () => {
      const below = { ...BASE, servingChatSubscribeVersion: BELOW };

      expect(click({ ...below, legacyWinner: true })).toEqual({
        kind: "open-here",
        agent: agent({}),
        expected: null,
        joinsHeldExpectation: false,
      });
      expect(click({ ...below, legacyWinner: false })).toEqual({
        kind: "not-checked",
      });
    });

    it("joins the expectation held at the address when the old lookup's winner opens there, stating none of its own", () => {
      const held = {
        ...BASE,
        servingChatSubscribeVersion: BELOW,
        legacyWinner: true,
        heldExpectation: HELD_BY_AGENT,
      };

      expect(click(held)).toEqual({
        kind: "open-here",
        agent: agent({}),
        expected: null,
        joinsHeldExpectation: true,
      });
      expect(click({ ...held, legacyWinner: false })).toEqual({
        kind: "not-checked",
      });
    });

    it("joins nothing when the open states its own expectation or focuses a tile, whatever the address holds", () => {
      const held = {
        ...BASE,
        legacyWinner: true,
        heldExpectation: HELD_BY_AGENT,
      };

      expect(click({ ...held, servingChatSubscribeVersion: AT })).toMatchObject(
        { kind: "open-here", joinsHeldExpectation: false },
      );
      expect(click({ ...held, tileOpen: true })).toMatchObject({
        kind: "open-here",
        expected: null,
        joinsHeldExpectation: false,
      });
    });

    it("opens nothing for the old lookup's winner once the task no longer lists that one row under the chat", () => {
      expect(
        decideAgentChipClick({
          servingPeerIsPool: false,
          shown: agent({}),
          source: "list",
          legacyWinner: true,
          now: answer(agent({})),
          openTask: openTask("absent", false),
          servingChatSubscribeVersion: BELOW,
        }),
      ).toEqual({ kind: "not-checked" });
    });

    it("never opens a host chip", () => {
      expect(
        click({
          ...BASE,
          source: "host",
          legacyWinner: true,
          servingChatSubscribeVersion: BELOW,
        }),
      ).toEqual({ kind: "not-checked" });
    });

    it("states the expectation at the minor itself", () => {
      expect(
        click({ ...BASE, legacyWinner: true, servingChatSubscribeVersion: AT }),
      ).toMatchObject({
        kind: "open-here",
        expected: { ownerUserId: "owner-1", publicId: "agt-public-1" },
      });
    });
  });
});

describe("decideAgentOpen when the task's list collides with the agent", () => {
  it("is not identified whatever the public id, source or open tile", () => {
    for (const source of ["list", "host"] as const) {
      for (const publicId of ["agt-public-1", null]) {
        expect(
          decideAgentOpen({
            source,
            legacyWinner: true,
            agent: agent({ publicId }),
            openTask: openTask("collides", true),
            servingChatSubscribeVersion: null,
          }),
        ).toEqual({ kind: "not-identified" });
      }
    }
  });
});

describe("decideAgentOpen while the task's index lane has not said whether an artifact holds the chat id", () => {
  it("is not checked whatever the public id, source or open tile", () => {
    for (const source of ["list", "host"] as const) {
      for (const publicId of ["agt-public-1", null]) {
        for (const tileOpen of [true, false]) {
          expect(
            decideAgentOpen({
              source,
              legacyWinner: true,
              agent: agent({ publicId }),
              openTask: openTask("pending", tileOpen),
              servingChatSubscribeVersion: null,
            }),
          ).toEqual({ kind: "not-checked" });
        }
      }
    }
  });
});

describe("listedRefusesNewOpen", () => {
  it("refuses a new tile for a collision and for a chat id the task has not answered", () => {
    expect(listedRefusesNewOpen("collides")).toBe(true);
    expect(listedRefusesNewOpen("pending")).toBe(true);
  });

  it("allows one where the task lists nothing, the same agent, or the agent under another public id", () => {
    expect(listedRefusesNewOpen("absent")).toBe(false);
    expect(listedRefusesNewOpen("same")).toBe(false);
    expect(listedRefusesNewOpen("public-id-changed")).toBe(false);
  });
});
describe("decideAgentOpen when the open's tab holds a tile of another owner at the agent's address", () => {
  const held: OpenTaskView = {
    ...openTask(LISTED_SAME, false),
    heldByOtherOwner: () => true,
  };

  it.each([
    ["list", agent({})],
    ["host", agent({})],
    ["host", agent({ publicId: null })],
    ["list", agent({ publicId: null })],
  ] as const)(
    "is not checked for a %s open, whatever the public id: nothing is stated and nothing opens",
    (source, answered) => {
      expect(
        decideAgentOpen({
          source,
          legacyWinner: true,
          agent: answered,
          openTask: held,
          servingChatSubscribeVersion: null,
        }),
      ).toEqual({ kind: "not-checked" });
    },
  );

  it("is not checked whether or not the task lists the agent, and whether or not the open lands on an open tile", () => {
    for (const listed of ["same", "absent"] as const) {
      for (const tileOpen of [true, false]) {
        expect(
          decideAgentOpen({
            ...LIST,
            agent: agent({}),
            openTask: {
              ...openTask(listed, tileOpen),
              heldByOtherOwner: () => true,
            },
            servingChatSubscribeVersion: null,
          }),
        ).toEqual({ kind: "not-checked" });
      }
    }
  });

  it("is still not identified when the task's list collides with the agent", () => {
    expect(
      decideAgentOpen({
        ...LIST,
        agent: agent({}),
        openTask: {
          ...openTask("collides", false),
          heldByOtherOwner: () => true,
        },
        servingChatSubscribeVersion: null,
      }),
    ).toEqual({ kind: "not-identified" });
  });

  it("asks the task about the agent the answer names, and opens as before when it holds no other owner's tile", () => {
    const asked: ReferencedAgent[] = [];
    const answered = agent({});
    const task: OpenTaskView = {
      ...openTask(LISTED_SAME, false),
      heldByOtherOwner: (opened) => {
        asked.push(opened);
        return false;
      },
    };

    const verdict = decideAgentOpen({
      ...LIST,
      agent: answered,
      openTask: task,
      servingChatSubscribeVersion: null,
    });

    expect(asked).toEqual([answered]);
    expect(verdict).toMatchObject({ kind: "open-here" });
  });

  it("is not checked on a chip click whose re-check names the agent, with the tab holding another owner's tile", () => {
    expect(
      decideAgentChipClick({
        servingPeerIsPool: false,
        ...LIST,
        shown: agent({}),
        legacyWinner: false,
        now: { result: { match: "agent", agent: agent({}) } },
        openTask: held,
        servingChatSubscribeVersion: null,
      }),
    ).toEqual({ kind: "not-checked" });
  });
});

describe("decideOfflineAgentChipClick", () => {
  const shown = agent({});

  it("opens a list chip unpinned only when the old lookup names the same chat and the task lists that one row", () => {
    expect(
      decideOfflineAgentChipClick({
        shown,
        source: "list",
        legacyWinner: true,
        listed: "same",
        heldExpectation: null,
        heldByOtherOwner: false,
      }),
    ).toEqual({
      kind: "open-here",
      agent: shown,
      expected: null,
      joinsHeldExpectation: false,
    });
    expect(
      decideOfflineAgentChipClick({
        shown,
        source: "list",
        legacyWinner: true,
        listed: "same",
        heldExpectation: HELD_BY_AGENT,
        heldByOtherOwner: false,
      }),
    ).toEqual({
      kind: "open-here",
      agent: shown,
      expected: null,
      joinsHeldExpectation: true,
    });
    expect(
      decideOfflineAgentChipClick({
        shown,
        source: "list",
        legacyWinner: false,
        listed: "same",
        heldExpectation: null,
        heldByOtherOwner: false,
      }),
    ).toEqual({ kind: "not-checked" });
  });

  it("opens nothing for the old lookup's winner when the task lists nothing under the chat or a record collides", () => {
    for (const listed of ["absent", "collides"] as const) {
      expect(
        decideOfflineAgentChipClick({
          shown,
          source: "list",
          legacyWinner: true,
          listed,
          heldExpectation: HELD_BY_AGENT,
          heldByOtherOwner: false,
        }),
      ).toEqual({ kind: "not-checked" });
    }
  });

  it("never opens a host chip", () => {
    expect(
      decideOfflineAgentChipClick({
        shown,
        source: "host",
        legacyWinner: true,
        listed: "same",
        heldExpectation: HELD_BY_AGENT,
        heldByOtherOwner: false,
      }),
    ).toEqual({ kind: "not-checked" });
  });

  it("is not checked for the old lookup's winner when a tile of another owner holds the address, whatever else would open it", () => {
    expect(
      decideOfflineAgentChipClick({
        shown,
        source: "list",
        legacyWinner: true,
        listed: "same",
        heldExpectation: null,
        heldByOtherOwner: true,
      }),
    ).toEqual({ kind: "not-checked" });
  });
});

describe("listedAgentMatch", () => {
  const OTHER_HOST = "host-other";

  const opened: OpenEpicStoreHandle[] = [];

  afterEach(() => {
    for (const handle of opened.splice(0)) handle.dispose();
  });

  function emptyStore(): OpenEpicStoreHandle {
    const handle = openStoreForTest({
      epicId: TASK,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    opened.push(handle);
    return handle;
  }

  function listing(rows: ReadonlyArray<ChatRecordRefRow>) {
    const handle = emptyStore();
    answerListWith(handle, rows);
    return handle;
  }

  const row = (ownerUserId: string) =>
    listedRefRow({
      chatId: "chat-1",
      ownerUserId,
      publicId: "agt-public-1",
      title: "Fix the build",
    });
  const served = agent({ ownerHostId: HOST_ID });

  it("is absent when nothing is listed under the chat id", () => {
    expect(
      listedAgentMatch(
        emptyStore().store.getState(),
        served,
        "fallback-host",
        null,
      ),
    ).toBe("absent");
  });

  it("is the same when the one row listed under the chat id is this agent's owner and host", () => {
    expect(
      listedAgentMatch(
        listing([row("owner-1")]).store.getState(),
        served,
        "fallback-host",
        null,
      ),
    ).toBe("same");
  });

  it("collides when another owner's row is listed under the chat id, beside this agent's or instead of it", () => {
    for (const rows of [[row("owner-1"), row("owner-2")], [row("owner-2")]]) {
      expect(
        listedAgentMatch(
          listing(rows).store.getState(),
          served,
          "fallback-host",
          null,
        ),
      ).toBe("collides");
    }
  });

  it("collides when the one row under the chat id is this agent's but the host is still converting it", () => {
    const converting = { ...row("owner-1"), pendingMove: true };

    expect(
      listedAgentMatch(
        listing([converting]).store.getState(),
        served,
        "fallback-host",
        null,
      ),
    ).toBe("collides");
  });

  it("collides when the projection's chat under the chat id is still being converted", () => {
    const handle = emptyStore();
    handle.store.setState({
      chats: {
        allIds: ["chat-1"],
        byId: {
          "chat-1": {
            id: "chat-1",
            title: "Fix the build",
            parentId: null,
            createdAt: 0,
            updatedAt: 0,
            userId: "owner-1",
            ownedByViewer: true,
            hostId: HOST_ID,
            isTitleEditedByUser: false,
            docResident: false,
            archivedAt: null,
            settings: null,
            pendingMove: true,
          },
        },
      },
    });

    expect(
      listedAgentMatch(handle.store.getState(), served, "fallback-host", null),
    ).toBe("collides");
  });

  it("collides when the row under the chat id is served from another host", () => {
    expect(
      listedAgentMatch(
        listing([
          { ...row("owner-1"), originHostId: OTHER_HOST },
        ]).store.getState(),
        served,
        "fallback-host",
        null,
      ),
    ).toBe("collides");
  });

  it("collides with an artifact under the chat id, though the chat row is this agent's", () => {
    const handle = listing([row("owner-1")]);
    handle.store.setState({
      artifacts: {
        allIds: ["chat-1"],
        byId: { "chat-1": artifactProjection("chat-1") },
      },
    });

    expect(
      listedAgentMatch(handle.store.getState(), served, "fallback-host", null),
    ).toBe("collides");
  });

  describe("while the task lists only unarchived chats", () => {
    function unarchivedStore(facts: Partial<OpenEpicState>): OpenEpicState {
      const handle = emptyStore();
      handle.store.setState({ chatListCoverage: "unarchived", ...facts });
      return handle.store.getState();
    }

    it("is pending for a chat id with no row and no removal fact", () => {
      expect(
        listedAgentMatch(unarchivedStore({}), served, "fallback-host", null),
      ).toBe("pending");
    });

    it("is absent once a read answered the id absent", () => {
      expect(
        listedAgentMatch(
          unarchivedStore({ absentIds: new Set(["chat-1"]) }),
          served,
          "fallback-host",
          null,
        ),
      ).toBe("absent");
    });

    it("stays pending when the stream only retracted another owner's or another computer's copy of the id", () => {
      expect(
        listedAgentMatch(
          unarchivedStore({
            chatRetractions: {
              "chat-1": {
                [HOST_ID]: { "owner-2": "deleted" },
                "host-other": { "owner-1": "deleted" },
              },
            },
          }),
          served,
          "fallback-host",
          null,
        ),
      ).toBe("pending");
    });

    it("is absent once a read answered the id absent, retracted or not", () => {
      expect(
        listedAgentMatch(
          unarchivedStore({
            chatRetractions: {
              "chat-1": { "host-other": { "owner-1": "deleted" } },
            },
            absentIds: new Set(["chat-1"]),
          }),
          served,
          "fallback-host",
          null,
        ),
      ).toBe("absent");
    });

    it("is absent once this app's confirmed delete of the same owner and host was made", () => {
      expect(
        listedAgentMatch(
          unarchivedStore({
            confirmedChatDeletions: [
              {
                chatId: "chat-1",
                ownerUserId: "owner-1",
                originHostId: HOST_ID,
              },
            ],
          }),
          served,
          "fallback-host",
          null,
        ),
      ).toBe("absent");
    });

    it("stays pending for another owner's confirmed delete, or another host's", () => {
      const deleted = (ownerUserId: string, originHostId: string) =>
        unarchivedStore({
          confirmedChatDeletions: [
            { chatId: "chat-1", ownerUserId, originHostId },
          ],
        });

      expect(
        listedAgentMatch(
          deleted("owner-2", HOST_ID),
          served,
          "fallback-host",
          null,
        ),
      ).toBe("pending");
      expect(
        listedAgentMatch(
          deleted("owner-1", "host-other"),
          served,
          "fallback-host",
          null,
        ),
      ).toBe("pending");
    });

    it("is the same for a row the task lists, whatever else it lacks", () => {
      const handle = listing([row("owner-1")]);
      handle.store.setState({ chatListCoverage: "unarchived" });

      expect(
        listedAgentMatch(
          handle.store.getState(),
          served,
          "fallback-host",
          null,
        ),
      ).toBe("same");
    });
  });

  describe("with the record of the chat id from the task's index lane", () => {
    const LIVE: ArtifactRecord = { state: "live", kind: "spec" };
    const DELETED: ArtifactRecord = { state: "deleted" };
    const UNKNOWN: ArtifactRecord = { state: "unknown" };
    const PENDING: ArtifactRecord = { state: "pending" };

    it("collides when the lane holds a live artifact under the chat id, though the chat row is this agent's and the projection holds none", () => {
      const state = listing([row("owner-1")]).store.getState();
      expect(Object.hasOwn(state.artifacts.byId, "chat-1")).toBe(false);

      expect(listedAgentMatch(state, served, "fallback-host", LIVE)).toBe(
        "collides",
      );
    });

    it("reads a deleted artifact as no artifact: the chat rows decide", () => {
      const state = listing([row("owner-1")]).store.getState();

      expect(listedAgentMatch(state, served, "fallback-host", DELETED)).toBe(
        "same",
      );
      expect(
        listedAgentMatch(
          emptyStore().store.getState(),
          served,
          "fallback-host",
          DELETED,
        ),
      ).toBe("absent");
    });

    it("reads an id the lane does not know as no artifact: the chat rows decide", () => {
      const state = listing([row("owner-1")]).store.getState();

      expect(listedAgentMatch(state, served, "fallback-host", UNKNOWN)).toBe(
        "same",
      );
    });

    it("is pending while the lane has not answered, with the chat row listed or with nothing listed", () => {
      expect(
        listedAgentMatch(
          listing([row("owner-1")]).store.getState(),
          served,
          "fallback-host",
          PENDING,
        ),
      ).toBe("pending");
      expect(
        listedAgentMatch(
          emptyStore().store.getState(),
          served,
          "fallback-host",
          PENDING,
        ),
      ).toBe("pending");
    });

    it("still collides on a chat row under another owner while the lane has not answered", () => {
      expect(
        listedAgentMatch(
          listing([row("owner-2")]).store.getState(),
          served,
          "fallback-host",
          PENDING,
        ),
      ).toBe("collides");
    });

    it("still collides on an artifact the projection holds while the lane has not answered", () => {
      const handle = listing([row("owner-1")]);
      handle.store.setState({
        artifacts: {
          allIds: ["chat-1"],
          byId: { "chat-1": artifactProjection("chat-1") },
        },
      });

      expect(
        listedAgentMatch(
          handle.store.getState(),
          served,
          "fallback-host",
          PENDING,
        ),
      ).toBe("collides");
    });
  });
  describe("a projection chat the list does not hold", () => {
    const NO_HOST_CHAT = {
      id: "chat-1",
      title: "Fix the build",
      parentId: null,
      createdAt: 0,
      updatedAt: 0,
      userId: "owner-1",
      ownedByViewer: true,
      hostId: null,
      isTitleEditedByUser: false,
      docResident: false,
      archivedAt: null,
      settings: null,
      pendingMove: false,
    } satisfies ChatProjection;

    it("is served from the fallback host when it has none of its own", () => {
      const handle = emptyStore();
      handle.store.setState({
        chats: { allIds: ["chat-1"], byId: { "chat-1": NO_HOST_CHAT } },
      });
      const state = handle.store.getState();

      expect(
        listedAgentMatch(
          state,
          agent({ ownerHostId: "fallback-host" }),
          "fallback-host",
          null,
        ),
      ).toBe("same");
      expect(listedAgentMatch(state, served, "fallback-host", null)).toBe(
        "collides",
      );
    });
  });
});

describe("openAgreesWithHeldExpectation", () => {
  const OWNER = "owner-1";
  const PUBLIC_ID = "agt-public-1";

  it.each([
    {
      name: "nothing is held",
      held: null,
      opened: { ownerUserId: OWNER, publicId: PUBLIC_ID },
      agrees: true,
    },
    {
      name: "the held one states no public id",
      held: { ownerUserId: OWNER, publicId: null },
      opened: { ownerUserId: OWNER, publicId: PUBLIC_ID },
      agrees: true,
    },
    {
      name: "the open states no public id",
      held: { ownerUserId: OWNER, publicId: PUBLIC_ID },
      opened: { ownerUserId: OWNER, publicId: null },
      agrees: true,
    },
    {
      name: "the owners differ and neither side states a public id",
      held: { ownerUserId: OWNER, publicId: null },
      opened: { ownerUserId: "owner-2", publicId: null },
      agrees: false,
    },
  ])("is $agrees when $name", ({ held, opened, agrees }) => {
    expect(openAgreesWithHeldExpectation(held, opened)).toBe(agrees);
  });
});
