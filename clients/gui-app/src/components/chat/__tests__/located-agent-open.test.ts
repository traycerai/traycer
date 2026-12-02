import { describe, expect, it } from "vitest";
import type {
  ReferencedAgent,
  ResolveAgentReferenceResponse,
} from "@traycer/protocol/host/agent/reference";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  decideAgentOpen,
  decideAgentChipClick,
  decideOfflineAgentChipClick,
  listedAgentRecord,
  sameAgentAddress,
  type AgentChipSource,
  type AgentOpenVerdict,
  type ListedAgentRecord,
  type OpenTaskView,
} from "@/components/chat/located-agent-open";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const TASK = "task-1";
const HOST = "host-1";
const LIST = { source: "list", legacyWinner: false } as const;

function agent(overrides: Partial<ReferencedAgent>): ReferencedAgent {
  return {
    identity: { taskId: TASK, chatId: "chat-1", ownerUserId: "owner-1" },
    ownerHostId: HOST,
    publicId: "agt-public-1",
    title: "Fix the build",
    ...overrides,
  };
}

/** The open task listing `listed`, with `tileOpen` as whether its chat tile is open. */
function openTask(listed: ListedAgentRecord, tileOpen: boolean): OpenTaskView {
  return {
    epicId: TASK,
    listedFor: () => listed,
    hasOpenChatTile: () => tileOpen,
  };
}

const LISTED_SAME: ListedAgentRecord = {
  kind: "chat",
  userId: "owner-1",
  hostId: HOST,
};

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
      listedFor: () => ({ kind: "absent" }),
      hasOpenChatTile: () => false,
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
        openTask: openTask({ kind: "absent" }, false),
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
        openTask: openTask({ kind: "absent" }, true),
        servingChatSubscribeVersion: null,
      }),
    ).toMatchObject({
      kind: "open-here",
      expected: { ownerUserId: "owner-1", publicId: "agt-public-1" },
    });
  });

  it("asks the task about the chat id and the host the answer names", () => {
    const asked: Array<readonly [string, string]> = [];
    const task: OpenTaskView = {
      epicId: TASK,
      listedFor: () => LISTED_SAME,
      hasOpenChatTile: (chatId, hostId) => {
        asked.push([chatId, hostId]);
        return false;
      },
    };

    decideAgentOpen({
      ...LIST,
      agent: agent({}),
      openTask: task,
      servingChatSubscribeVersion: null,
    });

    expect(asked).toEqual([["chat-1", HOST]]);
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
    readonly servingChatSubscribeVersion: SchemaVersion | null;
  }): AgentOpenVerdict {
    return decideAgentChipClick({
      shown: input.shown,
      source: input.source,
      legacyWinner: input.legacyWinner,
      now: input.now,
      openTask: openTask(LISTED_SAME, input.tileOpen),
      servingChatSubscribeVersion: input.servingChatSubscribeVersion,
    });
  }

  const BASE = {
    ...SHOWN_LIST,
    now: answer(agent({})),
    tileOpen: false,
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

      expect(click({ ...below, legacyWinner: true })).toMatchObject({
        kind: "open-here",
        expected: null,
      });
      expect(click({ ...below, legacyWinner: false })).toEqual({
        kind: "not-checked",
      });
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

describe("decideOfflineAgentChipClick", () => {
  const shown = agent({});

  it("opens a list chip unpinned only when the old lookup names the same chat", () => {
    expect(
      decideOfflineAgentChipClick({
        shown,
        source: "list",
        legacyWinner: true,
      }),
    ).toEqual({ kind: "open-here", agent: shown, expected: null });
    expect(
      decideOfflineAgentChipClick({
        shown,
        source: "list",
        legacyWinner: false,
      }),
    ).toEqual({ kind: "not-checked" });
  });

  it("never opens a host chip", () => {
    expect(
      decideOfflineAgentChipClick({
        shown,
        source: "host",
        legacyWinner: true,
      }),
    ).toEqual({ kind: "not-checked" });
  });
});

describe("listedAgentRecord", () => {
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
  } satisfies ChatProjection;

  it("serves a chat with no host of its own from the fallback host", () => {
    const handle = openStoreForTest({
      epicId: TASK,
      userId: null,
      factories: {
        streamClientFactory: noopStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    handle.store.setState({
      chats: { allIds: ["chat-1"], byId: { "chat-1": NO_HOST_CHAT } },
    });

    expect(
      listedAgentRecord(handle.store.getState(), "chat-1", "fallback-host"),
    ).toEqual({ kind: "chat", userId: "owner-1", hostId: "fallback-host" });
    expect(
      listedAgentRecord(handle.store.getState(), "unlisted", "fallback-host"),
    ).toEqual({ kind: "absent" });
  });
});
