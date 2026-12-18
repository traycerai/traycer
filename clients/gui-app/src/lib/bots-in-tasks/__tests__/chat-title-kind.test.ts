import { describe, expect, it } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import { displayTitle } from "@/lib/display-title";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  CHAT_TITLE_KIND_LABELS,
  chatTitleKind,
  statedChatTitleKind,
} from "../chat-title-kind";
import { chatTitleKindIn, taskChatCensus } from "../task-chat-census";
import { censusOf, type TaskChatSource } from "../classify-task-chat";
import { NEW_THREAD_TITLE } from "../open-task-pane";
import {
  EMPTY_CHAT_MIGRATION_SLICE,
  type ChatMigrationResult,
} from "@/stores/epics/open-epic/runtime/chat-migration-slice";

function source(
  id: string,
  overrides: Partial<TaskChatSource>,
): TaskChatSource {
  return {
    id,
    parentId: null,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ...overrides,
  };
}

function projection(
  id: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return {
    id,
    title: "",
    parentId: null,
    createdAt: 1,
    updatedAt: 1,
    userId: null,
    ownedByViewer: true,
    hostId: "host-a",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    settings: null,
    archivedAt: null,
    ...overrides,
  };
}

function taskState(
  chats: readonly ChatProjection[],
  artifactIds: readonly string[],
  deletedArtifactIds: readonly string[],
) {
  return {
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
    artifacts: { allIds: artifactIds, byId: {} },
    deletedArtifacts: { allIds: deletedArtifactIds, byId: {} },
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
  };
}

const KNOWN_ARTIFACTS = censusOf({
  chatIds: ["root", "child"],
  artifactIds: ["art-1"],
  uncheckedChatIds: [],
});

describe("chatTitleKind", () => {
  it.each<ChatKind>(["bot", "thread", "agent"])(
    "reads a stated %s kind",
    (kind) => {
      expect(
        chatTitleKind(source("c", { chatKind: kind }), KNOWN_ARTIFACTS),
      ).toBe(kind);
    },
  );

  it("lets a stated kind win over the chat's position", () => {
    expect(
      chatTitleKind(
        source("child", { parentId: "root", chatKind: "bot" }),
        KNOWN_ARTIFACTS,
      ),
    ).toBe("bot");
  });

  it("reads a top-level chat with no stated kind as a bot", () => {
    expect(chatTitleKind(source("root", {}), KNOWN_ARTIFACTS)).toBe("bot");
  });

  it("reads a kind-less child of a chat of the task as an agent", () => {
    expect(
      chatTitleKind(source("child", { parentId: "root" }), KNOWN_ARTIFACTS),
    ).toBe("agent");
  });

  it("reads a chat carrying threadOf as a thread", () => {
    expect(
      chatTitleKind(source("t", { threadOf: "root" }), KNOWN_ARTIFACTS),
    ).toBe("thread");
  });

  it("keeps `chat` for a kind-less chat on one of the task's artifacts", () => {
    expect(
      chatTitleKind(source("c", { parentId: "art-1" }), KNOWN_ARTIFACTS),
    ).toBe("chat");
  });

  it("keeps `chat` for a chat under a parent the task does not hold yet", () => {
    expect(
      chatTitleKind(source("c", { parentId: "not-here" }), KNOWN_ARTIFACTS),
    ).toBe("chat");
  });

  it("keeps `chat` for a terminal agent still being moved in", () => {
    expect(
      chatTitleKind(
        source("c", { chatKind: "bot", pendingMove: true }),
        KNOWN_ARTIFACTS,
      ),
    ).toBe("chat");
  });
});

describe("taskChatCensus", () => {
  it("holds every chat and the live and deleted artifacts", () => {
    const census = taskChatCensus(
      taskState(
        [projection("a", {}), projection("b", {})],
        ["art-1"],
        ["art-gone"],
      ),
    );
    expect([...census.chatIds]).toEqual(["a", "b"]);
    expect([...(census.artifactIds ?? [])].sort()).toEqual([
      "art-1",
      "art-gone",
    ]);
  });

  describe("sharing", () => {
    const chats = [projection("a", {}), projection("b", {})];

    function stateOf() {
      return taskState(chats, ["art-1"], ["art-gone"]);
    }

    it("returns one census for the same id arrays", () => {
      const state = stateOf();
      const first = taskChatCensus(state);
      // Other slices and the chat rows may change; the ids did not.
      const second = taskChatCensus({
        ...state,
        chats: {
          allIds: state.chats.allIds,
          byId: { ...state.chats.byId, a: projection("a", { title: "T" }) },
        },
      });
      expect(second).toBe(first);
      expect(taskChatCensus(state)).toBe(first);
    });

    it("builds a fresh census for a new chats.allIds array", () => {
      const state = stateOf();
      const first = taskChatCensus(state);
      const next = taskChatCensus({
        ...state,
        chats: {
          allIds: [...state.chats.allIds, "c"],
          byId: { ...state.chats.byId, c: projection("c", {}) },
        },
      });
      expect(next).not.toBe(first);
      expect([...next.chatIds]).toEqual(["a", "b", "c"]);
      expect([...first.chatIds]).toEqual(["a", "b"]);
    });

    it("builds a fresh census for a new artifacts.allIds array", () => {
      const state = stateOf();
      const first = taskChatCensus(state);
      const next = taskChatCensus({
        ...state,
        artifacts: { allIds: ["art-1", "art-2"], byId: {} },
      });
      expect(next).not.toBe(first);
      expect(next.artifactIds?.has("art-2")).toBe(true);
      expect(first.artifactIds?.has("art-2")).toBe(false);
    });

    it("builds a fresh census for a new deletedArtifacts.allIds array", () => {
      const state = stateOf();
      const first = taskChatCensus(state);
      const next = taskChatCensus({
        ...state,
        deletedArtifacts: { allIds: [], byId: {} },
      });
      expect(next).not.toBe(first);
      expect(next.artifactIds?.has("art-gone")).toBe(false);
      expect(first.artifactIds?.has("art-gone")).toBe(true);
    });

    it("builds a fresh census when the chats its computer could not check change", () => {
      const state = stateOf();
      const first = taskChatCensus(state);
      const result: ChatMigrationResult = {
        runId: 1,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        chatCreateReadiness: "ready",
        uncheckedChatIds: [
          { chatId: "a", ownerUserId: "user-1", reason: "no-evidence" },
        ],
        setAsideChatIds: [],
        counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
      };
      const next = taskChatCensus({
        ...state,
        chatMigration: { ...EMPTY_CHAT_MIGRATION_SLICE, result },
      });
      expect(next).not.toBe(first);
      expect([...next.uncheckedChatIds]).toEqual(["a"]);
      expect(first.uncheckedChatIds.size).toBe(0);
    });

    it("keeps answers right after the id lists change and change back", () => {
      const state = stateOf();
      const before = taskChatCensus(state);
      taskChatCensus({
        ...state,
        artifacts: { allIds: [], byId: {} },
      });
      // The cache holds one entry per chat id list: the original lists are
      // rebuilt, never served the other artifacts' census.
      const again = taskChatCensus(state);
      expect([...(again.artifactIds ?? [])].sort()).toEqual([
        "art-1",
        "art-gone",
      ]);
      expect([...again.chatIds]).toEqual([...before.chatIds]);
    });
  });
});

describe("chatTitleKindIn", () => {
  it("reads `chat` for a chat the task holds no row for", () => {
    expect(
      chatTitleKindIn(taskState([projection("a", {})], [], []), "missing"),
    ).toBe("chat");
  });

  it("reads the role of a chat the task holds", () => {
    const state = taskState(
      [
        projection("root", {}),
        projection("child", { parentId: "root" }),
        projection("thr", { chatKind: "thread" }),
        projection("on-artifact", { parentId: "art-1" }),
      ],
      ["art-1"],
      [],
    );
    expect(chatTitleKindIn(state, "root")).toBe("bot");
    expect(chatTitleKindIn(state, "child")).toBe("agent");
    expect(chatTitleKindIn(state, "thr")).toBe("thread");
    expect(chatTitleKindIn(state, "on-artifact")).toBe("chat");
  });

  it("does not read an own-property name off the prototype", () => {
    expect(
      chatTitleKindIn(taskState([projection("a", {})], [], []), "toString"),
    ).toBe("chat");
  });
});

const BASE_ROW: CloudChatSummary = {
  identity: { taskId: "task-1", chatId: "chat-1", ownerUserId: "user-1" },
  ownerHostId: "host-1",
  createdAt: 1,
  visibility: "task",
  title: null,
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 2,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: true,
};

describe("statedChatTitleKind", () => {
  it.each<ChatKind>(["bot", "thread", "agent"])(
    "reads the kind its owning computer stated: %s",
    (kind) => {
      const row: CloudChatSummaryV13 = { ...BASE_ROW, chatKind: kind };
      expect(statedChatTitleKind(row)).toBe(kind);
    },
  );

  it("lets a stated kind win over a row that looks like a child", () => {
    const row: CloudChatSummaryV13 = {
      ...BASE_ROW,
      parentChatId: "chat-0",
      chatKind: "bot",
    };
    expect(statedChatTitleKind(row)).toBe("bot");
  });

  it("reads `chat` for a row that states no kind, even a top-level one", () => {
    expect(statedChatTitleKind(BASE_ROW)).toBe("chat");
    expect(
      statedChatTitleKind({ ...BASE_ROW } satisfies CloudChatSummaryV13),
    ).toBe("chat");
  });

  it("reads `chat` for a stated-less child row too, never by position", () => {
    expect(statedChatTitleKind({ ...BASE_ROW, parentChatId: "chat-0" })).toBe(
      "chat",
    );
  });
});

describe("CHAT_TITLE_KIND_LABELS", () => {
  it("names each kind, a bot's chat a Worker and an unsettled chat an Agent", () => {
    expect(CHAT_TITLE_KIND_LABELS).toEqual({
      bot: "Bot",
      thread: "Thread",
      agent: "Worker",
      chat: "Agent",
    });
  });
});

describe("displayTitle by chat kind", () => {
  it.each([
    ["bot", "New bot"],
    ["thread", "New thread"],
    ["agent", "Untitled worker"],
    ["chat", "Untitled agent"],
  ] as const)("names an untitled %s %s", (kind, expected) => {
    expect(displayTitle("", kind)).toBe(expected);
  });

  it.each(["bot", "thread", "agent", "chat"] as const)(
    "returns a non-empty %s title as it is",
    (kind) => {
      expect(displayTitle("Fix the build", kind)).toBe("Fix the build");
    },
  );

  it("names the pane's new thread by its kind", () => {
    expect(NEW_THREAD_TITLE).toBe("New thread");
    expect(NEW_THREAD_TITLE).toBe(displayTitle("", "thread"));
  });
});
