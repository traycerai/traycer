/**
 * `stripTaskRowOf` is the assignment table of the sectioned sidebar; the
 * strip's entries and their order are `use-strip-sections.test.tsx`'s.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { AgentActivityCoverage } from "@/lib/agent-activity";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import {
  selectNeedsYouItems,
  type NeedsYouItem,
} from "@/stores/notifications/needs-you-items";
import {
  EMPTY_NOTIFICATION_INDICATOR_STATE,
  type NotificationIndicatorState,
} from "@/stores/notifications/notification-indicator-state";
import type { HeaderTab } from "@/stores/tabs/types";
import type { SideTabLiveAgents } from "../agent-meter";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  needsYouRowOf,
  promptEntriesOf,
  sectionTaskCount,
  stripTaskRowOf,
  type StripSection,
  type StripTabEntry,
} from "../strip-sections";

function indicator(
  flags: Partial<NotificationIndicatorState>,
): NotificationIndicatorState {
  return { ...EMPTY_NOTIFICATION_INDICATOR_STATE, ...flags };
}

function liveAgents(
  turn: number,
  background: number,
  coverage: AgentActivityCoverage,
): SideTabLiveAgents {
  return { turn, background, coverage };
}

function agents(turn: number, background: number): SideTabLiveAgents {
  return liveAgents(turn, background, "covered");
}

function promptRow(
  feedId: string,
  createdAt: number,
  epicId: string | null,
  kind: "approval" | "interview",
): MergedNotificationRow {
  return {
    feedId,
    source: "host",
    sourceId: feedId,
    createdAt,
    readAt: null,
    title: `Task of ${feedId}`,
    body: "",
    payload:
      kind === "interview"
        ? {
            kind: "interview",
            epicId: epicId ?? "unused",
            chatId: `chat-${feedId}`,
            interviewBlockId: undefined,
          }
        : {
            kind: "approval",
            epicId: epicId ?? undefined,
            chatId: `chat-${feedId}`,
            approvalId: feedId,
            sessionId: undefined,
            artifactId: undefined,
          },
    hostKind:
      kind === "interview" ? "interview.requested" : "approval.requested",
    appLocalKind: null,
    globalEntry: null,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    sourceRef: feedId,
    originHostId: "host-a",
    category: "task",
  };
}

/** Items newest first, the order the strip's one needs-you read gives. */
function items(rows: ReadonlyArray<MergedNotificationRow>): NeedsYouItem[] {
  return [
    ...selectNeedsYouItems(rows, (row) => `Agent ${row.feedId}`, undefined),
  ];
}

const NO_TIMES = { done: null, failed: null };

describe("stripTaskRowOf", () => {
  const CASES: ReadonlyArray<
    readonly [
      string,
      Partial<NotificationIndicatorState>,
      SideTabLiveAgents,
      StripSection,
    ]
  > = [
    [
      "a pending approval",
      { pendingApproval: true },
      agents(0, 0),
      "needs-you",
    ],
    [
      "a pending question",
      { pendingInterview: true },
      agents(0, 0),
      "needs-you",
    ],
    [
      "a pending approval over a running agent",
      { pendingApproval: true },
      agents(2, 0),
      "needs-you",
    ],
    [
      "a pending approval over an unread failure",
      { pendingApproval: true, unreadFailure: true },
      agents(0, 0),
      "needs-you",
    ],
    ["an unread failure", { unreadFailure: true }, agents(0, 0), "to-review"],
    ["an unread done", { unreadDone: true }, agents(0, 0), "to-review"],
    [
      "an unread done over a running agent",
      { unreadDone: true },
      agents(1, 0),
      "to-review",
    ],
    ["a running agent", {}, agents(1, 0), "working"],
    ["background work alone", {}, agents(0, 1), "working"],
    [
      "a pending fork, which is the host's business",
      { pendingFork: true },
      agents(0, 0),
      "idle",
    ],
    ["nothing at all", {}, agents(0, 0), "idle"],
    [
      "nothing on a plane that misses a machine",
      {},
      liveAgents(0, 0, "unserved"),
      "idle",
    ],
  ];

  it.each(CASES)("puts %s in %s", (_name, flags, live, section) => {
    expect(
      stripTaskRowOf({
        indicator: indicator(flags),
        agents: live,
        needsYou: [],
        reviewTimes: NO_TIMES,
      }).section,
    ).toBe(section);
  });

  it("names the reason the indicator gives when no prompt row is loaded, a reply first", () => {
    const row = stripTaskRowOf({
      indicator: indicator({ pendingApproval: true, pendingInterview: true }),
      agents: agents(0, 0),
      needsYou: [],
      reviewTimes: NO_TIMES,
    });

    expect(row).toEqual({
      section: "needs-you",
      reason: "reply",
      agentTitle: null,
      agentTitleKind: "chat",
      count: 0,
      createdAt: null,
    });
  });

  it("describes a task with several prompts by the oldest one and their count", () => {
    const row = stripTaskRowOf({
      indicator: indicator({ pendingApproval: true, pendingInterview: true }),
      agents: agents(0, 0),
      needsYou: items([
        promptRow("newest", 3_000, "epic-1", "interview"),
        promptRow("middle", 2_000, "epic-1", "approval"),
        promptRow("oldest", 1_000, "epic-1", "approval"),
      ]),
      reviewTimes: NO_TIMES,
    });

    expect(row).toEqual({
      section: "needs-you",
      reason: "approval",
      agentTitle: "Agent oldest",
      // Its task is not open here, so its chat's kind is not known.
      agentTitleKind: "chat",
      count: 3,
      createdAt: 1_000,
    });
  });

  it("times a failed task by its failure, not by a later done, and a done one by its done", () => {
    const reviewTimes = { done: 9_000, failed: 4_000 };

    expect(
      stripTaskRowOf({
        indicator: indicator({ unreadFailure: true, unreadDone: true }),
        agents: agents(0, 0),
        needsYou: [],
        reviewTimes,
      }),
    ).toEqual({ section: "to-review", outcome: "failed", at: 4_000 });
    expect(
      stripTaskRowOf({
        indicator: indicator({ unreadDone: true }),
        agents: agents(0, 0),
        needsYou: [],
        reviewTimes,
      }),
    ).toEqual({ section: "to-review", outcome: "done", at: 9_000 });
  });
});

describe("promptEntriesOf", () => {
  it("makes one entry per task with no row, each by its oldest prompt, then one per prompt naming no task", () => {
    const entries = promptEntriesOf(
      items([
        promptRow("orphan-new", 5_000, "epic-orphan", "approval"),
        promptRow("epic-less", 4_000, null, "approval"),
        promptRow("orphan-old", 1_000, "epic-orphan", "interview"),
      ]),
    );

    expect(
      entries.map(({ item, row }) => ({
        feedId: item.row.feedId,
        reason: row.reason,
        count: row.count,
      })),
    ).toEqual([
      { feedId: "orphan-old", reason: "reply", count: 2 },
      { feedId: "epic-less", reason: "approval", count: 1 },
    ]);
  });
});

describe("sectionTaskCount", () => {
  function epicTab(epicId: string): HeaderTab {
    return {
      kind: "epic",
      id: `tab-${epicId}`,
      epicId,
      hostId: null,
      route: `/epics/${epicId}`,
      name: epicId,
      icon: null,
      canClose: true,
      canDuplicate: true,
      canOpenInNewWindow: true,
    };
  }

  function tabEntry(
    epicId: string,
    stripIndex: number,
    section: StripSection,
    state: {
      readonly flags: Partial<NotificationIndicatorState>;
      readonly live: SideTabLiveAgents;
    },
  ): StripTabEntry {
    return {
      kind: "tabs",
      itemId: `tab-${epicId}`,
      stripIndex,
      section,
      group: null,
      members: [
        {
          tab: epicTab(epicId),
          row: stripTaskRowOf({
            indicator: indicator(state.flags),
            agents: state.live,
            needsYou: [],
            reviewTimes: NO_TIMES,
          }),
        },
      ],
    };
  }

  it("counts a Needs you entry only when a member waits on the person, and every entry of another section", () => {
    const waiting = tabEntry("waiting", 0, "needs-you", {
      flags: { pendingApproval: true },
      live: agents(0, 0),
    });
    // A row `holdInPlace` keeps in Needs you after its wait ended.
    const held = tabEntry("held", 1, "needs-you", {
      flags: {},
      live: agents(1, 0),
    });

    expect(
      sectionTaskCount({ section: "needs-you", entries: [waiting, held] }),
    ).toBe(1);
    expect(
      sectionTaskCount({
        section: "working",
        entries: [
          { ...waiting, section: "working" },
          { ...held, section: "working" },
        ],
      }),
    ).toBe(2);
  });
});

describe("needsYouRowOf, the kind its chat is named by", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });

  function untitledChat(
    id: string,
    overrides: Partial<ChatProjection>,
  ): ChatProjection {
    return {
      id,
      title: "",
      parentId: null,
      createdAt: 0,
      updatedAt: 0,
      userId: null,
      ownedByViewer: true,
      hostId: "host-a",
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      archivedAt: null,
      settings: null,
      ...overrides,
    };
  }

  function holdChats(epicId: string, rows: readonly ChatProjection[]): void {
    const session = newEmptyEpicSession(epicId, "host-a");
    session.store.setState({
      chats: {
        allIds: rows.map((row) => row.id),
        byId: Object.fromEntries(rows.map((row) => [row.id, row])),
      },
    });
  }

  it("is chat for a prompt of a task that is not open", () => {
    const row = needsYouRowOf(
      items([promptRow("p1", 1_000, "epic-closed", "approval")]),
      "approval",
    );
    expect(row.agentTitleKind).toBe("chat");
  });

  it("is chat when there is no prompt to read it from", () => {
    expect(needsYouRowOf([], "reply").agentTitleKind).toBe("chat");
  });

  it("is chat for a prompt that names no task", () => {
    const row = needsYouRowOf(
      items([promptRow("p1", 1_000, null, "approval")]),
      "approval",
    );
    expect(row.agentTitleKind).toBe("chat");
  });

  it.each([
    ["bot", {}],
    ["thread", { chatKind: "thread" as const }],
    ["agent", { parentId: "chat-root" }],
  ] as const)(
    "is %s for a prompt of an open task whose chat is one",
    (kind, overrides) => {
      holdChats("epic-open", [
        untitledChat("chat-root", {}),
        untitledChat("chat-p1", overrides),
      ]);
      const row = needsYouRowOf(
        items([promptRow("p1", 1_000, "epic-open", "approval")]),
        "approval",
      );
      expect(row.agentTitleKind).toBe(kind);
    },
  );

  it("reads the kind of the oldest prompt's chat", () => {
    holdChats("epic-open", [
      untitledChat("chat-old", { chatKind: "thread" }),
      untitledChat("chat-new", {}),
    ]);
    const row = needsYouRowOf(
      items([
        promptRow("new", 2_000, "epic-open", "approval"),
        promptRow("old", 1_000, "epic-open", "approval"),
      ]),
      "approval",
    );
    // `promptRow` names the chat `chat-<feedId>`.
    expect(row.agentTitle).toBe("Agent old");
    expect(row.agentTitleKind).toBe("thread");
  });
});
