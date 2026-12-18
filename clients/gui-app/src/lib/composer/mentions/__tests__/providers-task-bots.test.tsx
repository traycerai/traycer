import { describe, expect, it } from "vitest";
import type {
  ComposerMentionProviderContext,
  MentionFlowStep,
  MentionMenuEntry,
} from "../providers";
import {
  EMPTY_GITHUB_SECTION_CONTEXT,
  mentionProviderRegistry,
  ROOT_MENTION_STEP,
} from "../providers";
import type { EpicChatMentionEntry } from "@/lib/composer/types";
import {
  artifactProjection,
  chatProjection,
} from "@/components/chat/__tests__/agent-reference-chip-support";
import { taskBotMentionEntries } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  EMPTY_PROJECTED_SLICES,
  type ArtifactProjection,
  type ChatProjection,
} from "@/stores/epics/open-epic/types";

function context(
  overrides: Partial<ComposerMentionProviderContext>,
): ComposerMentionProviderContext {
  return {
    roots: ["/repo"],
    query: "",
    limit: 25,
    workspaceEntries: [],
    epicEntries: [],
    currentEpicId: "epic-1",
    botEntries: [],
    threadEntries: [],
    botThreadEntries:
      overrides.botThreadEntries ?? overrides.threadEntries ?? [],
    unlistedChatEntries: [],
    workerEntries: [],
    terminalEntries: [],
    browserTabEntries: [],
    epicAttachedRoots: new Set(),
    github: {
      pullRequests: EMPTY_GITHUB_SECTION_CONTEXT,
      issues: EMPTY_GITHUB_SECTION_CONTEXT,
      supported: true,
      now: 0,
    },
    recentPicks: new Map(),
    hostCount: 0,
    ...overrides,
  };
}

function chatEntry(
  chatId: string,
  label: string,
  description: string,
  updatedAt: number,
): EpicChatMentionEntry {
  return {
    kind: "epic-chat",
    id: `chat:epic-1:${chatId}`,
    token: `chat:epic-1/${chatId}`,
    epicId: "epic-1",
    epicTitle: "Auth epic",
    chatId,
    label,
    description,
    parentId: null,
    updatedAt,
    archived: false,
  };
}

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return { ...chatProjection(id, title), ...overrides };
}

function stateOf(
  chats: ReadonlyArray<ChatProjection>,
  artifacts: ReadonlyArray<ArtifactProjection>,
) {
  return {
    chats: {
      byId: Object.fromEntries(chats.map((row) => [row.id, row])),
      allIds: chats.map((row) => row.id),
    },
    artifacts: {
      byId: Object.fromEntries(artifacts.map((row) => [row.id, row])),
      allIds: artifacts.map((row) => row.id),
    },
    deletedArtifacts: EMPTY_PROJECTED_SLICES.deletedArtifacts,
    chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
  };
}

function labels(entries: ReadonlyArray<MentionMenuEntry>): string[] {
  return entries.map((entry) => entry.label);
}

function ids(entries: ReadonlyArray<MentionMenuEntry>): string[] {
  return entries.map((entry) => entry.id);
}

function stepFor(providerId: "bots" | "threads" | "workers"): MentionFlowStep {
  return { kind: "provider", providerId, stepId: "root", workspacePath: null };
}

function rowFor(
  entries: ReadonlyArray<MentionMenuEntry>,
  label: string,
): MentionMenuEntry {
  const found = entries.find((entry) => entry.label === label);
  if (found === undefined) throw new Error(`no entry labelled ${label}`);
  return found;
}

const BOTS = [
  chatEntry("bot-b", "Release bot", "Auth epic", 5),
  chatEntry("bot-a", "Build bot", "Auth epic", 90),
];
const THREADS = [
  chatEntry("thread-2", "Cache thread", "Release bot", 10),
  chatEntry("thread-1", "Lint thread", "Release bot", 80),
];
const WORKER = chatEntry("worker-1", "Review worker", "Auth epic", 50);

describe("Bots and Threads root rows", () => {
  it("leads the root list with Bots, then Artifacts and Hosts, and keeps Threads before Workers", () => {
    const entries = mentionProviderRegistry.entries(
      ROOT_MENTION_STEP,
      context({
        botEntries: BOTS,
        threadEntries: THREADS,
        workerEntries: [WORKER],
        hostCount: 2,
      }),
    );
    expect(labels(entries)).toEqual([
      "Bots",
      "Artifacts",
      "Hosts",
      "Files",
      "Folders",
      "Worktrees",
      "Git",
      "Pull requests",
      "Issues",
      "Task",
      "Threads",
      "Workers",
      "Terminals",
    ]);
    expect(ids(entries)).toContain("provider:bots");
    expect(ids(entries)).toContain("provider:threads");
  });

  it("drills the Bots row into the bots step", () => {
    const entries = mentionProviderRegistry.entries(
      ROOT_MENTION_STEP,
      context({ botEntries: BOTS }),
    );
    const row = rowFor(entries, "Bots");
    expect(row.action).toEqual({ kind: "navigate", step: stepFor("bots") });
  });

  it("drills the Threads row into the threads step", () => {
    const entries = mentionProviderRegistry.entries(
      ROOT_MENTION_STEP,
      context({ threadEntries: THREADS }),
    );
    const row = rowFor(entries, "Threads");
    expect(row.action).toEqual({ kind: "navigate", step: stepFor("threads") });
  });

  it("hides the Bots row when there are no bots", () => {
    const entries = mentionProviderRegistry.entries(
      ROOT_MENTION_STEP,
      context({ threadEntries: THREADS }),
    );
    expect(labels(entries)).not.toContain("Bots");
    expect(labels(entries)).toContain("Threads");
  });

  it("hides the Threads row when there are no threads", () => {
    const entries = mentionProviderRegistry.entries(
      ROOT_MENTION_STEP,
      context({ botEntries: BOTS }),
    );
    expect(labels(entries)).not.toContain("Threads");
    expect(labels(entries)).toContain("Bots");
  });

  it("hides both rows outside a task even when lists are given", () => {
    const entries = mentionProviderRegistry.entries(
      ROOT_MENTION_STEP,
      context({
        currentEpicId: null,
        botEntries: BOTS,
        threadEntries: THREADS,
      }),
    );
    expect(labels(entries)).not.toContain("Bots");
    expect(labels(entries)).not.toContain("Threads");
  });
});

describe("Bots and Threads steps", () => {
  it("starts the Bots step with Back and keeps the given order with an empty query", () => {
    const rows = mentionProviderRegistry.entries(
      stepFor("bots"),
      context({ botEntries: BOTS }),
    );
    expect(labels(rows)).toEqual(["Back", "Release bot", "Build bot"]);
  });

  it("starts the Threads step with Back and keeps the given order with an empty query", () => {
    const rows = mentionProviderRegistry.entries(
      stepFor("threads"),
      context({ threadEntries: THREADS }),
    );
    expect(labels(rows)).toEqual(["Back", "Cache thread", "Lint thread"]);
  });

  it("reports no real-match count for a step", () => {
    const result = mentionProviderRegistry.entriesWithMatches(
      stepFor("bots"),
      context({ botEntries: BOTS }),
    );
    expect(result.matchedCount).toBeNull();
  });

  it("ranks the Bots step by label match when there is a query", () => {
    const bots = [
      chatEntry("bot-1", "Rebuild helper", "Auth epic", 1),
      chatEntry("bot-2", "Build bot", "Auth epic", 2),
      chatEntry("bot-3", "Release bot", "Auth epic", 3),
    ];
    const rows = mentionProviderRegistry.entries(
      stepFor("bots"),
      context({ botEntries: bots, query: "build" }),
    );
    expect(labels(rows)).toEqual(["Back", "Build bot", "Rebuild helper"]);
  });

  it("keeps the given order for rows that match equally", () => {
    const bots = [
      chatEntry("bot-2", "Build two", "Auth epic", 1),
      chatEntry("bot-1", "Build one", "Auth epic", 99),
    ];
    const rows = mentionProviderRegistry.entries(
      stepFor("bots"),
      context({ botEntries: bots, query: "build" }),
    );
    expect(labels(rows)).toEqual(["Back", "Build two", "Build one"]);
  });

  it("ranks the Threads step by label match and keeps the given order on a tie", () => {
    const threads = [
      chatEntry("thread-3", "Old lint pass", "Release bot", 1),
      chatEntry("thread-2", "Lint b", "Release bot", 2),
      chatEntry("thread-1", "Lint a", "Release bot", 3),
    ];
    const rows = mentionProviderRegistry.entries(
      stepFor("threads"),
      context({ threadEntries: threads, query: "lint" }),
    );
    expect(labels(rows)).toEqual(["Back", "Lint b", "Lint a", "Old lint pass"]);
  });

  it("drops rows that do not match the query", () => {
    const rows = mentionProviderRegistry.entries(
      stepFor("bots"),
      context({ botEntries: BOTS, query: "zzzz" }),
    );
    expect(labels(rows)).toEqual(["Back"]);
  });

  it("lists nothing in a step outside a task", () => {
    const rows = mentionProviderRegistry.entries(
      stepFor("bots"),
      context({ currentEpicId: null, botEntries: BOTS }),
    );
    expect(labels(rows)).toEqual(["Back"]);
  });

  it("titles the steps", () => {
    expect(mentionProviderRegistry.menuCopy(stepFor("bots"))).toEqual({
      header: "Bots",
      empty: "No bots available",
    });
    expect(mentionProviderRegistry.menuCopy(stepFor("threads"))).toEqual({
      header: "Threads",
      empty: "No threads available",
    });
  });
});

describe("the @ menu of a real task", () => {
  const BOT = chat("bot-a", "Build bot", { chatKind: "bot", createdAt: 1 });
  const ARCHIVED_BOT = chat("bot-z", "Zeta bot", {
    chatKind: "bot",
    createdAt: 2,
    archivedAt: 50,
  });
  const WORKER_OF_BOT = chat("worker-1", "Review worker", {
    chatKind: "agent",
    parentId: "bot-a",
    createdAt: 3,
    updatedAt: 30,
  });
  const NO_ARTIFACTS: ReadonlyArray<ArtifactProjection> = [];

  function taskMenuContext(input: {
    readonly chats: ReadonlyArray<ChatProjection>;
    readonly artifacts: ReadonlyArray<ArtifactProjection>;
    readonly currentChatId: string | null;
    readonly query: string;
  }): ComposerMentionProviderContext {
    const { bots, threads, botThreads, unlisted, workers } =
      taskBotMentionEntries({
        state: stateOf(input.chats, input.artifacts),
        epicId: "epic-1",
        epicTitle: "Auth epic",
        currentChatId: input.currentChatId,
      });
    return context({
      query: input.query,
      botEntries: bots,
      threadEntries: threads,
      botThreadEntries: botThreads,
      unlistedChatEntries: unlisted,
      workerEntries: workers,
    });
  }

  function rootRowLabels(chats: ReadonlyArray<ChatProjection>): string[] {
    return labels(
      mentionProviderRegistry.entries(
        ROOT_MENTION_STEP,
        taskMenuContext({
          chats,
          artifacts: NO_ARTIFACTS,
          currentChatId: null,
          query: "",
        }),
      ),
    );
  }

  function rootSearchIds(
    chats: ReadonlyArray<ChatProjection>,
    query: string,
  ): string[] {
    return ids(
      mentionProviderRegistry.rootEntries(
        taskMenuContext({
          chats,
          artifacts: NO_ARTIFACTS,
          currentChatId: null,
          query,
        }),
      ).entries,
    );
  }

  function workersStep(
    chats: ReadonlyArray<ChatProjection>,
    artifacts: ReadonlyArray<ArtifactProjection>,
  ): ReadonlyArray<MentionMenuEntry> {
    return mentionProviderRegistry.entries(
      stepFor("workers"),
      taskMenuContext({ chats, artifacts, currentChatId: null, query: "" }),
    );
  }

  it("shows no Workers row in a task whose only chats are bots, archived ones included", () => {
    expect(rootRowLabels([BOT, ARCHIVED_BOT])).not.toContain("Workers");
    expect(rootRowLabels([BOT, ARCHIVED_BOT, WORKER_OF_BOT])).toContain(
      "Workers",
    );
  });

  it.each([
    ["an archived bot", [ARCHIVED_BOT], "bot-z", "zeta"],
    [
      "an archived thread",
      [
        chat("thread-old", "Old thread", {
          chatKind: "thread",
          threadOf: "bot-a",
          archivedAt: 100,
        }),
      ],
      "thread-old",
      "old thread",
    ],
    [
      "a thread under an archived bot",
      [
        ARCHIVED_BOT,
        chat("thread-z", "Zeta thread", {
          chatKind: "thread",
          threadOf: "bot-z",
        }),
      ],
      "thread-z",
      "zeta thread",
    ],
    [
      "a thread nobody has written in",
      [chat("thread-new", "", { chatKind: "thread", threadOf: "bot-a" })],
      "thread-new",
      "new thread",
    ],
  ])(
    "finds %s at the root, and leaves it out of Workers",
    (_name, unlisted, foundId, query) => {
      const chats = [BOT, WORKER_OF_BOT, ...unlisted];
      expect(rootSearchIds(chats, query)).toEqual([`chat:epic-1:${foundId}`]);
      expect(labels(workersStep(chats, NO_ARTIFACTS))).toEqual([
        "Back",
        "Review worker",
      ]);
    },
  );

  it("lists a worker by its stated kind and a chat under another chat of the task by its place", () => {
    const nested = chat("worker-2", "Nested worker", {
      parentId: "worker-1",
      createdAt: 4,
      updatedAt: 20,
    });
    const rows = workersStep([BOT, WORKER_OF_BOT, nested], NO_ARTIFACTS);
    expect(labels(rows)).toEqual(["Back", "Review worker", "Nested worker"]);
    expect(rowFor(rows, "Review worker").action).toMatchObject({
      kind: "complete",
      mention: {
        contextType: "chat",
        path: "chat:epic-1/worker-1",
        chatId: "worker-1",
      },
    });
  });

  it("lists a chat whose kind is not settled, as the palette's Workers page does", () => {
    const artifactChat = chat("chat-spec", "Spec discussion", {
      parentId: "spec-1",
      createdAt: 4,
      updatedAt: 10,
    });
    const rows = workersStep(
      [BOT, WORKER_OF_BOT, artifactChat],
      [artifactProjection("spec-1")],
    );
    expect(labels(rows)).toEqual(["Back", "Review worker", "Spec discussion"]);
  });

  it("offers each chat once in root search", () => {
    const thread = chat("thread-1", "Fix auth thread", {
      chatKind: "thread",
      threadOf: "bot-a",
      createdAt: 5,
    });
    const chats = [
      chat("bot-a", "Fix auth bot", { chatKind: "bot", createdAt: 1 }),
      chat("bot-z", "Fix old bot", {
        chatKind: "bot",
        createdAt: 2,
        archivedAt: 50,
      }),
      thread,
      chat("worker-1", "Fix cache worker", {
        chatKind: "agent",
        parentId: "bot-a",
        createdAt: 6,
      }),
    ];
    expect(rootSearchIds(chats, "fix").toSorted()).toEqual([
      "chat:epic-1:bot-a",
      "chat:epic-1:bot-z",
      "chat:epic-1:thread-1",
      "chat:epic-1:worker-1",
    ]);
  });

  it("finds a thread's parent bot by part of its name in root search", () => {
    const chats = [
      chat("bot-a", "Release helper", { chatKind: "bot", createdAt: 1 }),
      chat("thread-1", "Release notes", {
        chatKind: "thread",
        threadOf: "bot-a",
        createdAt: 2,
      }),
    ];
    const menu = taskMenuContext({
      chats,
      artifacts: NO_ARTIFACTS,
      currentChatId: "thread-1",
      query: "Release h",
    });
    const found = mentionProviderRegistry
      .rootEntries(menu)
      .entries.find((entry) => entry.id === "chat:epic-1:bot-a");
    expect(found?.label).toBe("Release helper");
  });

  it("keeps the box's own chat out while its bot remains in root search", () => {
    const chats = [
      chat("bot-a", "Fix auth bot", { chatKind: "bot", createdAt: 1 }),
      chat("bot-b", "Fix build bot", { chatKind: "bot", createdAt: 2 }),
      chat("thread-1", "Fix auth thread", {
        chatKind: "thread",
        threadOf: "bot-a",
        createdAt: 3,
      }),
      chat("worker-1", "Fix auth worker", {
        chatKind: "agent",
        parentId: "bot-a",
        createdAt: 4,
      }),
      chat("worker-2", "Fix build worker", {
        chatKind: "agent",
        parentId: "bot-b",
        createdAt: 5,
      }),
    ];

    for (const currentChatId of ["thread-1", "worker-1"]) {
      const menu = taskMenuContext({
        chats,
        artifacts: NO_ARTIFACTS,
        currentChatId,
        query: "fix",
      });
      const root = ids(mentionProviderRegistry.rootEntries(menu).entries);
      expect(root).toContain("chat:epic-1:bot-a");
      expect(root).not.toContain(`chat:epic-1:${currentChatId}`);
      expect(root).toContain("chat:epic-1:bot-b");
    }

    const ownBox = taskMenuContext({
      chats,
      artifacts: NO_ARTIFACTS,
      currentChatId: "bot-a",
      query: "fix",
    });
    const ownRoot = ids(mentionProviderRegistry.rootEntries(ownBox).entries);
    expect(ownRoot).not.toContain("chat:epic-1:bot-a");
    expect(ownRoot).toContain("chat:epic-1:bot-b");
  });

  it("scopes Threads and Workers steps while root search still finds other chats", () => {
    const chats = [
      BOT,
      ARCHIVED_BOT,
      chat("bot-b", "Review bot", { chatKind: "bot", createdAt: 2 }),
      chat("thread-1", "Current thread", {
        chatKind: "thread",
        threadOf: "bot-a",
        createdAt: 3,
      }),
      chat("thread-a2", "Another bot thread", {
        chatKind: "thread",
        threadOf: "bot-b",
        createdAt: 4,
      }),
      chat("worker-1", "Current worker", {
        chatKind: "agent",
        parentId: "thread-1",
        createdAt: 5,
      }),
      chat("worker-other", "Other bot worker", {
        chatKind: "agent",
        parentId: "bot-b",
        createdAt: 6,
      }),
      chat("worker-old", "Archived worker", {
        chatKind: "agent",
        parentId: "bot-a",
        archivedAt: 7,
        createdAt: 7,
      }),
    ];
    const menu = taskMenuContext({
      chats,
      artifacts: NO_ARTIFACTS,
      currentChatId: "thread-1",
      query: "",
    });
    expect(
      labels(mentionProviderRegistry.entries(stepFor("threads"), menu)),
    ).toEqual(["Back"]);
    expect(
      labels(mentionProviderRegistry.entries(stepFor("workers"), menu)),
    ).toEqual(["Back", "Current worker"]);
    for (const [query, id] of [
      ["another bot thread", "thread-a2"],
      ["other bot worker", "worker-other"],
      ["archived worker", "worker-old"],
    ] as const) {
      const root = taskMenuContext({
        chats,
        artifacts: NO_ARTIFACTS,
        currentChatId: "thread-1",
        query,
      });
      expect(ids(mentionProviderRegistry.rootEntries(root).entries)).toContain(
        `chat:epic-1:${id}`,
      );
    }
  });

  it("hides an empty Threads group for a bot with only its current thread", () => {
    const chats = [
      BOT,
      chat("bot-b", "Other bot", { chatKind: "bot", createdAt: 2 }),
      chat("thread-1", "Only bot-a thread", {
        chatKind: "thread",
        threadOf: "bot-a",
        createdAt: 3,
      }),
      chat("thread-b", "Other bot thread", {
        chatKind: "thread",
        threadOf: "bot-b",
        createdAt: 4,
      }),
    ];
    const menu = taskMenuContext({
      chats,
      artifacts: NO_ARTIFACTS,
      currentChatId: "thread-1",
      query: "",
    });
    expect(
      labels(mentionProviderRegistry.entries(ROOT_MENTION_STEP, menu)),
    ).not.toContain("Threads");
  });
});

describe("completing a Bots or Threads row", () => {
  const AGENT_LIST = [
    chatEntry("bot-a", "Build bot", "Auth epic", 90),
    chatEntry("thread-1", "Lint thread", "Build bot", 80),
  ];

  it("inserts the chat mention of the bot", () => {
    const rows = mentionProviderRegistry.entries(
      stepFor("bots"),
      context({ botEntries: [AGENT_LIST[0]] }),
    );
    expect(rowFor(rows, "Build bot").action).toMatchObject({
      kind: "complete",
      mention: {
        contextType: "chat",
        path: "chat:epic-1/bot-a",
        epicId: "epic-1",
        chatId: "bot-a",
      },
    });
  });

  it("inserts the chat mention of the thread", () => {
    const rows = mentionProviderRegistry.entries(
      stepFor("threads"),
      context({ threadEntries: [AGENT_LIST[1]] }),
    );
    expect(rowFor(rows, "Lint thread").action).toMatchObject({
      kind: "complete",
      mention: { path: "chat:epic-1/thread-1", chatId: "thread-1" },
    });
  });

  it("gives the Bots row the id of the chat mention", () => {
    const rows = mentionProviderRegistry.entries(
      stepFor("bots"),
      context({ botEntries: [AGENT_LIST[0]] }),
    );
    expect(ids(rows).slice(1)).toEqual(["chat:epic-1:bot-a"]);
  });
});
