import { describe, expect, it } from "vitest";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import {
  decideAgentOpen,
  decideLocatedAgentClick,
  listedAgentRecord,
  sameAgentAddress,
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

  it("compares the public id letter for letter when both answers carry one", () => {
    expect(
      sameAgentAddress(
        agent({ publicId: "agt-public-1" }),
        agent({ publicId: "AGT-PUBLIC-1" }),
      ),
    ).toBe(false);
  });

  it("is not a difference when either answer carries no public id", () => {
    expect(sameAgentAddress(agent({}), agent({ publicId: null }))).toBe(true);
    expect(sameAgentAddress(agent({ publicId: null }), agent({}))).toBe(true);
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
        agent: agent({}),
        openTask: elsewhere,
        servingChatSubscribeVersion: null,
      }),
    ).toMatchObject({ kind: "open-elsewhere" });
    expect(
      decideAgentOpen({
        agent: agent({ publicId: null }),
        openTask: elsewhere,
        servingChatSubscribeVersion: null,
      }),
    ).toEqual({ kind: "not-checked" });
    expect(
      decideAgentOpen({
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
        agent: agent({ publicId: null }),
        openTask: openTask({ kind: "absent" }, false),
        servingChatSubscribeVersion: null,
      }),
    ).toEqual({ kind: "not-checked" });
  });

  it("opens an answer without a public id that the task lists at the whole address, stating the owner alone", () => {
    expect(
      decideAgentOpen({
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
        agent: agent({}),
        openTask: openTask(LISTED_SAME, true),
        servingChatSubscribeVersion: null,
      }),
    ).toMatchObject({ kind: "open-here", expected: null });
  });

  it("states the owner and the public id when the listed agent's tile is not open", () => {
    expect(
      decideAgentOpen({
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
      agent: agent({}),
      openTask: task,
      servingChatSubscribeVersion: null,
    });

    expect(asked).toEqual([["chat-1", HOST]]);
  });
});

describe("decideLocatedAgentClick", () => {
  it("is not checked when the re-ask could not be asked, and not identified when it answers none", () => {
    const base = {
      shown: agent({}),
      openTask: openTask({ kind: "absent" }, false),
      servingChatSubscribeVersion: null,
    };

    expect(decideLocatedAgentClick({ ...base, now: null })).toEqual({
      kind: "not-checked",
    });
    expect(
      decideLocatedAgentClick({
        ...base,
        now: { result: { match: "none" } },
      }),
    ).toEqual({ kind: "not-identified" });
  });

  it("opens here with the owner alone for an answer without a public id that the task lists at the whole address", () => {
    const listed = openTask(LISTED_SAME, false);

    expect(
      decideLocatedAgentClick({
        shown: agent({}),
        now: {
          result: {
            match: "agent",
            agent: agent({ publicId: null }),
          },
        },
        openTask: listed,
        servingChatSubscribeVersion: null,
      }),
    ).toMatchObject({
      kind: "open-here",
      expected: { ownerUserId: "owner-1", publicId: null },
    });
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
