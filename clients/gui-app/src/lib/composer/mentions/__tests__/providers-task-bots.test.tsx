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
import { chatProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import { taskBotMentionEntries } from "@/components/chat/composer/picker/task-bot-mention-entries";
import { epicAgentMentionEntriesFromEpic } from "@/components/chat/composer/picker/use-mention-items";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import {
  EMPTY_PROJECTED_SLICES,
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
    agentEntries: [],
    botEntries: [],
    threadEntries: [],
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
    titleSearchRanks: new Map(),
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

function labels(entries: ReadonlyArray<MentionMenuEntry>): string[] {
  return entries.map((entry) => entry.label);
}

function ids(entries: ReadonlyArray<MentionMenuEntry>): string[] {
  return entries.map((entry) => entry.id);
}

function stepFor(providerId: "bots" | "threads" | "chat"): MentionFlowStep {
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
const AGENT_ONLY = chatEntry("agent-1", "Review agent", "Auth epic", 50);

describe("Bots and Threads root rows", () => {
  it("leads the root list with Bots, then Artifacts and Hosts, and keeps Threads before Agents", () => {
    const entries = mentionProviderRegistry.entries(
      ROOT_MENTION_STEP,
      context({
        botEntries: BOTS,
        threadEntries: THREADS,
        agentEntries: [AGENT_ONLY],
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
      "Agents",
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

describe("root search with Bots and Threads", () => {
  const BOT_ENTRY = chatEntry("bot-a", "Fix auth bot", "Auth epic", 90);
  const THREAD_ENTRY = chatEntry(
    "thread-1",
    "Fix auth thread",
    "Fix auth bot",
    80,
  );
  const OTHER_AGENT = chatEntry("agent-1", "Fix cache agent", "Auth epic", 50);

  function searched(overrides: Partial<ComposerMentionProviderContext>) {
    return mentionProviderRegistry.rootEntries(
      context({ query: "fix", ...overrides }),
    );
  }

  it("lists a bot once, under its bot name, not again as an agent", () => {
    const result = searched({
      botEntries: [BOT_ENTRY],
      agentEntries: [
        chatEntry("bot-a", "Fix auth bot (agent name)", "Auth epic", 90),
      ],
    });
    expect(labels(result.entries)).toEqual(["Fix auth bot"]);
  });

  it("lists a thread once, under its thread name, not again as an agent", () => {
    const result = searched({
      threadEntries: [THREAD_ENTRY],
      agentEntries: [
        chatEntry("thread-1", "Fix auth thread (agent name)", "x", 80),
      ],
    });
    expect(labels(result.entries)).toEqual(["Fix auth thread"]);
  });

  it("still returns chats that only Agents offers", () => {
    const result = searched({
      botEntries: [BOT_ENTRY],
      threadEntries: [THREAD_ENTRY],
      agentEntries: [BOT_ENTRY, THREAD_ENTRY, OTHER_AGENT],
    });
    expect(ids(result.entries).toSorted()).toEqual([
      "chat:epic-1:agent-1",
      "chat:epic-1:bot-a",
      "chat:epic-1:thread-1",
    ]);
    expect(labels(result.entries)).toContain("Fix cache agent");
  });

  it("excludes the box's own bot and own chat from root search and the Agents step", () => {
    const ownBot: ChatProjection = {
      ...chatProjection("bot-a", "Fix auth bot"),
      chatKind: "bot",
      createdAt: 1,
      updatedAt: 90,
    };
    const otherBot: ChatProjection = {
      ...chatProjection("bot-b", "Fix build bot"),
      chatKind: "bot",
      createdAt: 2,
      updatedAt: 80,
    };
    const ownThread: ChatProjection = {
      ...chatProjection("thread-1", "Fix auth thread"),
      chatKind: "thread",
      threadOf: "bot-a",
      createdAt: 3,
      updatedAt: 70,
    };
    const state = {
      chats: {
        byId: {
          [ownBot.id]: ownBot,
          [otherBot.id]: otherBot,
          [ownThread.id]: ownThread,
        },
        allIds: [ownBot.id, otherBot.id, ownThread.id],
      },
      artifacts: EMPTY_PROJECTED_SLICES.artifacts,
      deletedArtifacts: EMPTY_PROJECTED_SLICES.deletedArtifacts,
      chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    };

    for (const currentChatId of ["bot-a", "thread-1"]) {
      const { bots, threads } = taskBotMentionEntries({
        state,
        epicId: "epic-1",
        epicTitle: "Auth epic",
        currentChatId,
      });
      const agents = epicAgentMentionEntriesFromEpic(
        state,
        "epic-1",
        "Auth epic",
        currentChatId,
      );
      const root = searched({
        botEntries: bots,
        threadEntries: threads,
        agentEntries: agents,
      });
      const step = mentionProviderRegistry.entries(
        stepFor("chat"),
        context({
          botEntries: bots,
          threadEntries: threads,
          agentEntries: agents,
        }),
      );
      expect(ids(root.entries)).not.toContain("chat:epic-1:bot-a");
      expect(ids(step)).not.toContain("chat:epic-1:bot-a");
      expect(ids(root.entries)).not.toContain(`chat:epic-1:${currentChatId}`);
      expect(ids(step)).not.toContain(`chat:epic-1:${currentChatId}`);
      expect(ids(root.entries)).toContain("chat:epic-1:bot-b");
    }
  });

  it("keeps a chat that Bots and Threads omit when Agents still offers it (archived thread)", () => {
    const bot: ChatProjection = {
      ...chatProjection("bot-a", "Fix auth bot"),
      chatKind: "bot",
      createdAt: 1,
      updatedAt: 90,
    };
    const archivedThread: ChatProjection = {
      ...chatProjection("thread-old", "Fix archived thread"),
      chatKind: "thread",
      threadOf: "bot-a",
      createdAt: 2,
      updatedAt: 50,
      archivedAt: 100,
    };
    const state = {
      chats: {
        byId: { [bot.id]: bot, [archivedThread.id]: archivedThread },
        allIds: [bot.id, archivedThread.id],
      },
      artifacts: EMPTY_PROJECTED_SLICES.artifacts,
      deletedArtifacts: EMPTY_PROJECTED_SLICES.deletedArtifacts,
      chatMigration: EMPTY_CHAT_MIGRATION_SLICE,
    };
    const { bots, threads } = taskBotMentionEntries({
      state,
      epicId: "epic-1",
      epicTitle: "Auth epic",
      currentChatId: null,
    });
    const agents = epicAgentMentionEntriesFromEpic(
      state,
      "epic-1",
      "Auth epic",
      null,
    );
    expect(threads).toEqual([]);
    const result = searched({
      botEntries: bots,
      threadEntries: threads,
      agentEntries: agents,
    });
    expect(ids(result.entries).toSorted()).toEqual([
      "chat:epic-1:bot-a",
      "chat:epic-1:thread-old",
    ]);
  });

  it("returns every agent in the Agents step regardless of Bots and Threads", () => {
    const rows = mentionProviderRegistry.entries(
      stepFor("chat"),
      context({
        botEntries: [BOT_ENTRY],
        threadEntries: [THREAD_ENTRY],
        agentEntries: [BOT_ENTRY, THREAD_ENTRY, OTHER_AGENT],
      }),
    );
    expect(
      ids(rows)
        .filter((id) => id.startsWith("chat:"))
        .toSorted(),
    ).toEqual([
      "chat:epic-1:agent-1",
      "chat:epic-1:bot-a",
      "chat:epic-1:thread-1",
    ]);
  });
});

describe("completing a Bots or Threads row", () => {
  const AGENT_LIST = [
    chatEntry("bot-a", "Build bot", "Auth epic", 90),
    chatEntry("thread-1", "Lint thread", "Build bot", 80),
  ];

  it("inserts the same action an Agents row for the same bot inserts", () => {
    const botRows = mentionProviderRegistry.entries(
      stepFor("bots"),
      context({ botEntries: [AGENT_LIST[0]], agentEntries: AGENT_LIST }),
    );
    const agentRows = mentionProviderRegistry.entries(
      stepFor("chat"),
      context({ botEntries: [AGENT_LIST[0]], agentEntries: AGENT_LIST }),
    );
    const botAction = rowFor(botRows, "Build bot").action;
    expect(botAction).toEqual(rowFor(agentRows, "Build bot").action);
    expect(botAction).toMatchObject({
      kind: "complete",
      mention: {
        contextType: "chat",
        path: "chat:epic-1/bot-a",
        epicId: "epic-1",
        chatId: "bot-a",
      },
    });
  });

  it("inserts the same action an Agents row for the same thread inserts", () => {
    const threadRows = mentionProviderRegistry.entries(
      stepFor("threads"),
      context({ threadEntries: [AGENT_LIST[1]], agentEntries: AGENT_LIST }),
    );
    const agentRows = mentionProviderRegistry.entries(
      stepFor("chat"),
      context({ threadEntries: [AGENT_LIST[1]], agentEntries: AGENT_LIST }),
    );
    const threadAction = rowFor(threadRows, "Lint thread").action;
    expect(threadAction).toEqual(rowFor(agentRows, "Lint thread").action);
    expect(threadAction).toMatchObject({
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
