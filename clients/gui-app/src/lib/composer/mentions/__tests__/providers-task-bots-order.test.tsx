import { describe, expect, it } from "vitest";
import type {
  ComposerMentionProviderContext,
  MentionFlowStep,
  MentionMenuEntry,
} from "../providers";
import { mentionProviderRegistry } from "../providers";
import type { EpicChatMentionEntry } from "@/lib/composer/types";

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
    teamMembers: [],
    botEntries: [],
    botPageEntries: null,
    threadEntries: [],
    unlistedChatEntries: [],
    workerEntries: [],
    terminalEntries: [],
    browserTabEntries: [],
    epicAttachedRoots: new Set(),
    github: {
      pullRequests: { rows: [], rowsHeld: false, repositories: null },
      issues: { rows: [], rowsHeld: false, repositories: null },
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
  updatedAt: number,
): EpicChatMentionEntry {
  return {
    kind: "epic-chat",
    id: `chat:epic-1:${chatId}`,
    token: `chat:epic-1/${chatId}`,
    epicId: "epic-1",
    epicTitle: "Epic",
    chatId,
    label,
    description: "Epic",
    parentId: null,
    updatedAt,
    archived: false,
    cloudRole: null,
  };
}

function step(): MentionFlowStep {
  return {
    kind: "provider",
    providerId: "bots",
    stepId: "root",
    workspacePath: null,
  };
}

function labels(entries: ReadonlyArray<MentionMenuEntry>): string[] {
  return entries.map((entry) => entry.label);
}

const page = [
  chatEntry("page-late", "Page late", 1),
  chatEntry("page-early", "Page early", 2),
];
const base = [
  chatEntry("base-two", "Build two", 1),
  chatEntry("base-one", "Build one", 99),
];

describe("Bots provider task order", () => {
  it("uses botPageEntries on the empty-query Bots page", () => {
    expect(
      labels(
        mentionProviderRegistry.entries(
          step(),
          context({ botEntries: base, botPageEntries: page }),
        ),
      ),
    ).toEqual(["Back", "Page late", "Page early"]);
  });

  it("ranks the Bots page query against botEntries and preserves tied input order", () => {
    expect(
      labels(
        mentionProviderRegistry.entries(
          step(),
          context({ botEntries: base, botPageEntries: page, query: "build" }),
        ),
      ),
    ).toEqual(["Back", "Build two", "Build one"]);
  });

  it("uses botEntries for root search", () => {
    const result = mentionProviderRegistry.rootEntries(
      context({ botEntries: base, botPageEntries: page, query: "build" }),
    );
    expect(result.entries.map((entry) => entry.label)).toEqual([
      "Build two",
      "Build one",
    ]);
  });

  it("finds a bot by its words in any order, ahead of one that only resembles them", () => {
    const query = "routing debug";
    const botEntries = [
      chatEntry("resembles", "Rework outing deb ugly", 1),
      chatEntry("named", "Debug Agent Routing Failure", 2),
      chatEntry("unrelated", "Build one", 3),
    ];

    expect(
      labels(
        mentionProviderRegistry.entries(step(), context({ botEntries, query })),
      ),
    ).toEqual([
      "Back",
      "Debug Agent Routing Failure",
      "Rework outing deb ugly",
    ]);
    expect(
      labels(
        mentionProviderRegistry.rootEntries(context({ botEntries, query }))
          .entries,
      ),
    ).toContain("Debug Agent Routing Failure");
  });

  it("falls back to botEntries on an empty-query Bots page when botPageEntries is null", () => {
    expect(
      labels(
        mentionProviderRegistry.entries(
          step(),
          context({ botEntries: base, botPageEntries: null }),
        ),
      ),
    ).toEqual(["Back", "Build two", "Build one"]);
  });
});
