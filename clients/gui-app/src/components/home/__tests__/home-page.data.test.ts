import { describe, expect, it, vi } from "vitest";
import type {
  ListTaskLight,
  ListTaskLightPre13,
  ListTaskLightPre15,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeHostEntryV12 } from "@traycer/protocol/host/worktree-schemas";
import {
  buildHistoryItemsFromTasks,
  canDeleteHistoryItem,
  canEditHistoryItemTitle,
  EMPTY_LOCAL_HOMED_TASK_IDS,
  formatUpdatedLabel,
  collectHistoryRepos,
  filterHistoryItems,
  groupHistoryItems,
  historyPullRequestQueryNumber,
  historyPullRequestSearchEpicIds,
  historyRowTimeLabel,
  historyRowTimeMs,
  historyWorktreeSearchEpicIds,
  prioritizePinnedHistoryItems,
  sortHistoryItems,
  withHistoryItemWorktreeMetadata,
  type HistoryItem,
} from "@/components/home/data/home-page.data";
import { withHistoryRowPeer } from "@/lib/history-composition/history-row-peer";

function makeItem(
  overrides: Partial<HistoryItem> & { id: string; title: string },
): HistoryItem {
  return {
    listedByPeerId: "host-1",
    epicId: overrides.id,
    taskType: "epic",
    initialUserPrompt: "",
    createdAtMs: 1,
    updatedAtMs: 1,
    updatedLabel: "x",
    updatedBucket: "today",
    linkedRepos: [],
    chatHostIds: null,
    linkedWorkspaces: [],
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: false,
    ...overrides,
  };
}

describe("home-page history helpers", () => {
  it("labels under-a-minute activity as just now", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      expect(formatUpdatedLabel(100_000)).toBe("just now");
      expect(formatUpdatedLabel(40_000)).toBe("1 minute ago");
    } finally {
      vi.useRealTimers();
    }
  });
  it("collects unique repos across items", () => {
    const items: ReadonlyArray<HistoryItem> = [
      makeItem({ id: "a", title: "A", linkedRepos: ["gui-app", "mobile"] }),
      makeItem({ id: "b", title: "B", linkedRepos: ["mobile"] }),
      makeItem({ id: "c", title: "C", linkedRepos: ["host"] }),
    ];
    expect(collectHistoryRepos(items)).toEqual(["gui-app", "host", "mobile"]);
  });

  it("supports repo filtering in any and all modes", () => {
    const items: ReadonlyArray<HistoryItem> = [
      makeItem({ id: "a", title: "A", linkedRepos: ["gui-app", "mobile"] }),
      makeItem({ id: "b", title: "B", linkedRepos: ["mobile"] }),
      makeItem({ id: "c", title: "C", linkedRepos: ["host"] }),
    ];
    expect(
      filterHistoryItems(items, {
        repoNames: ["mobile"],
        repoMatchMode: "any",
        workspaces: [],
        workspaceMatchMode: "any",
        chatHosts: [],
        chatHostMatchMode: "any",
        ownershipScopes: [],
      }),
    ).toHaveLength(2);

    expect(
      filterHistoryItems(items, {
        repoNames: ["gui-app", "mobile"],
        repoMatchMode: "all",
        workspaces: [],
        workspaceMatchMode: "any",
        chatHosts: [],
        chatHostMatchMode: "any",
        ownershipScopes: [],
      }),
    ).toHaveLength(1);
  });

  it("groups filtered items into recency sections", () => {
    const items: ReadonlyArray<HistoryItem> = [
      makeItem({ id: "a", title: "A", updatedBucket: "today" }),
      makeItem({ id: "c", title: "C", updatedBucket: "earlier" }),
    ];
    const groups = groupHistoryItems(items);
    expect(groups.map((g) => g.bucket)).toEqual(["today", "earlier"]);
  });

  it("keeps pinned items first in arrival order while preserving the active sort among unpinned items", () => {
    const items = [
      makeItem({ id: "a", title: "Alpha", isPinned: false }),
      makeItem({ id: "z", title: "Zulu", isPinned: true }),
      makeItem({ id: "b", title: "Bravo", isPinned: true }),
      makeItem({ id: "c", title: "Charlie", isPinned: false }),
    ];

    expect(sortHistoryItems(items, "title-asc").map((item) => item.id)).toEqual(
      ["z", "b", "a", "c"],
    );
  });

  it.each([
    "recent",
    "last-viewed",
    "created-desc",
    "oldest",
    "title-asc",
    "title-desc",
  ] as const)(
    "keeps pinned arrival order with local pins after cloud pins under %s",
    (sort) => {
      const items = [
        makeItem({
          id: "unpinned",
          title: "Alpha",
          createdAtMs: 500,
          updatedAtMs: 500,
          recentAtMs: 500,
          isPinned: false,
        }),
        makeItem({
          id: "local-pin",
          title: "Aardvark",
          createdAtMs: 999,
          updatedAtMs: 999,
          recentAtMs: 999,
          isPinned: true,
          isLocalHome: true,
        }),
        makeItem({
          id: "cloud-first",
          title: "Zulu",
          createdAtMs: 10,
          updatedAtMs: 10,
          recentAtMs: 10,
          isPinned: true,
          isLocalHome: false,
        }),
        makeItem({
          id: "cloud-second",
          title: "Bravo",
          createdAtMs: 200,
          updatedAtMs: 200,
          recentAtMs: 200,
          isPinned: true,
          isLocalHome: false,
        }),
      ];

      expect(sortHistoryItems(items, sort).map((item) => item.id)).toEqual([
        "cloud-first",
        "cloud-second",
        "local-pin",
        "unpinned",
      ]);
    },
  );

  it("orders created-desc by creation, pinned first, id descending on a tie, ignoring activity", () => {
    const items = [
      makeItem({
        id: "old-but-active",
        title: "Old but active",
        createdAtMs: 10,
        updatedAtMs: 900,
        recentAtMs: 900,
      }),
      makeItem({ id: "tie-a", title: "Tie A", createdAtMs: 50 }),
      makeItem({ id: "tie-b", title: "Tie B", createdAtMs: 50 }),
      makeItem({
        id: "pinned-old",
        title: "Pinned old",
        createdAtMs: 5,
        isPinned: true,
      }),
      makeItem({ id: "newest", title: "Newest", createdAtMs: 100 }),
    ];

    expect(
      sortHistoryItems(items, "created-desc").map((item) => item.id),
    ).toEqual(["pinned-old", "newest", "tie-b", "tie-a", "old-but-active"]);
  });

  it("describes a created-desc row by its creation time", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      const item = makeItem({
        id: "a",
        title: "A",
        createdAtMs: 40_000,
        updatedAtMs: 99_000,
        recentAtMs: 99_000,
        recentLabel: "just now",
      });

      expect(historyRowTimeLabel(item, "created-desc")).toBe(
        "created 1 minute ago",
      );
      expect(historyRowTimeMs(item, "created-desc")).toBe(40_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves server last-viewed order while keeping pins first", () => {
    const items = [
      makeItem({ id: "unseen-new", title: "Unseen new", updatedAtMs: 40 }),
      makeItem({ id: "viewed-old", title: "Viewed old", updatedAtMs: 30 }),
      makeItem({ id: "pinned", title: "Pinned", isPinned: true }),
      makeItem({ id: "viewed-new", title: "Viewed new", updatedAtMs: 10 }),
      makeItem({ id: "unseen-old", title: "Unseen old", updatedAtMs: 20 }),
    ];

    expect(
      sortHistoryItems(items, "last-viewed").map((item) => item.id),
    ).toEqual([
      "pinned",
      "unseen-new",
      "viewed-old",
      "viewed-new",
      "unseen-old",
    ]);
  });

  it("stably promotes pinned items in relevance-ranked results with local pins after cloud pins", () => {
    const items = [
      makeItem({ id: "best", title: "Best match", isPinned: false }),
      makeItem({
        id: "local-pin",
        title: "Local pin",
        isPinned: true,
        isLocalHome: true,
      }),
      makeItem({
        id: "pinned-1",
        title: "Pinned one",
        isPinned: true,
        isLocalHome: false,
      }),
      makeItem({ id: "next", title: "Next match", isPinned: false }),
      makeItem({
        id: "pinned-2",
        title: "Pinned two",
        isPinned: true,
        isLocalHome: false,
      }),
    ];

    expect(prioritizePinnedHistoryItems(items).map((item) => item.id)).toEqual([
      "pinned-1",
      "pinned-2",
      "local-pin",
      "best",
      "next",
    ]);
  });

  it("projects distinct superproject and submodule PR numbers for a task", () => {
    const items = [makeItem({ id: "history-1", title: "History task" })];
    const worktreesByEpicId = new Map([
      [
        "history-1",
        [
          worktreeWithPullRequests({
            prNumber: 84,
            submodulePrNumbers: [85, null],
          }),
          worktreeWithPullRequests({
            prNumber: 84,
            submodulePrNumbers: [85],
          }),
        ],
      ],
    ]);

    expect(
      withHistoryItemWorktreeMetadata(items, worktreesByEpicId)[0]
        .pullRequestNumbers,
    ).toEqual(["84", "#84", "PR #84", "85", "#85", "PR #85"]);
  });

  it("projects distinct branch names and worktree paths for a task", () => {
    const items = [makeItem({ id: "history-1", title: "History task" })];
    const worktreesByEpicId = new Map([
      [
        "history-1",
        [
          worktreeWithPullRequests({
            prNumber: 84,
            submodulePrNumbers: [85, null],
          }),
          worktreeWithPullRequests({
            prNumber: 84,
            submodulePrNumbers: [85],
          }),
        ],
      ],
    ]);

    const [projected] = withHistoryItemWorktreeMetadata(
      items,
      worktreesByEpicId,
    );
    expect(projected.worktreeBranches).toEqual([
      "task-history",
      "submodule-0",
      "submodule-1",
    ]);
    expect(projected.worktreePaths).toEqual(["/worktrees/84"]);
  });

  it("collects owner epic ids for branch and worktree-directory queries", () => {
    const worktrees = [
      {
        ...worktreeWithPullRequests({
          prNumber: null,
          submodulePrNumbers: [85],
        }),
        owners: [worktreeOwner("epic-a"), worktreeOwner("epic-b")],
      },
    ];

    // Case-insensitive branch substring.
    expect(historyWorktreeSearchEpicIds("Task-Hist", worktrees)).toEqual([
      "epic-a",
      "epic-b",
    ]);
    // Owned-submodule branches are NOT matched on this path: callers feed it
    // the cheap host index, whose `submodules` is contractually `[]`, so a
    // fixture that populates them (as this one does) cannot occur in
    // production. Those branches reach search via `worktreeBranches` instead.
    expect(historyWorktreeSearchEpicIds("submodule-0", worktrees)).toEqual([]);
    // Worktree leaf directory name ("/worktrees/none" -> "none").
    expect(historyWorktreeSearchEpicIds("none", worktrees)).toEqual([
      "epic-a",
      "epic-b",
    ]);
    // Path-shaped query matches anywhere in the full worktree path.
    expect(historyWorktreeSearchEpicIds("/worktrees/no", worktrees)).toEqual([
      "epic-a",
      "epic-b",
    ]);
    // A plain word matching only a path ancestor must NOT union unrelated
    // tasks into a cloud title search.
    expect(historyWorktreeSearchEpicIds("worktrees", worktrees)).toEqual([]);
    expect(historyWorktreeSearchEpicIds("Alpha workbench", worktrees)).toEqual(
      [],
    );
    // Single characters match too broadly to act on.
    expect(historyWorktreeSearchEpicIds("t", worktrees)).toEqual([]);
    expect(historyWorktreeSearchEpicIds("task-hist", [])).toEqual([]);
  });

  it("matches a pasted Windows path but ignores plain ancestor names", () => {
    const worktreePath = "C:\\repo\\feature";
    const worktrees = [
      {
        ...worktreeWithPullRequests({ prNumber: null, submodulePrNumbers: [] }),
        worktreePath,
        owners: [worktreeOwner("epic-a")],
      },
    ];
    expect(historyWorktreeSearchEpicIds(worktreePath, worktrees)).toEqual([
      "epic-a",
    ]);
    expect(historyWorktreeSearchEpicIds("repo", worktrees)).toEqual([]);
  });

  it("parses PR-shaped queries and collects owner epic ids by PR number", () => {
    expect(historyPullRequestQueryNumber("84")).toBe(84);
    expect(historyPullRequestQueryNumber("#84")).toBe(84);
    expect(historyPullRequestQueryNumber("PR #84")).toBe(84);
    expect(historyPullRequestQueryNumber("pr84")).toBe(84);
    expect(historyPullRequestQueryNumber("84 fix")).toBe(null);
    expect(historyPullRequestQueryNumber("fix")).toBe(null);

    const worktrees = [
      {
        ...worktreeWithPullRequests({ prNumber: 84, submodulePrNumbers: [85] }),
        owners: [worktreeOwner("epic-a")],
      },
    ];
    expect(historyPullRequestSearchEpicIds(84, worktrees)).toEqual(["epic-a"]);
    // Submodule PR numbers match too.
    expect(historyPullRequestSearchEpicIds(85, worktrees)).toEqual(["epic-a"]);
    expect(historyPullRequestSearchEpicIds(86, worktrees)).toEqual([]);
  });

  it("builds history items from cloud task lights and extracts real repo identifiers", () => {
    const tasks: ReadonlyArray<ListTaskLightPre13> = [
      {
        epic: {
          light: {
            id: "epic-real",
            title: "Real epic",
            initialUserPrompt: "Ship it",
            ticketCount: 0,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "draft",
            createdAt: Date.parse("2026-04-21T09:00:00.000Z"),
            updatedAt: Date.parse("2026-04-22T09:00:00.000Z"),
            createdBy: "user-1",
            version: "1",
          },
          permission: null,
          repos: [
            {
              task: null,
              repoIdentifier: { owner: "traycerai", repo: "gui-app" },
              createdAt: 0,
              createdBy: "user-1",
            },
            {
              task: null,
              repoIdentifier: { owner: "traycerai", repo: "host" },
              createdAt: 0,
              createdBy: "user-1",
            },
          ],
          workspaces: [],
          roomInfo: null,
        },
        phase: null,
        pinned: true,
      },
      {
        epic: null,
        phase: {
          light: {
            id: "phase-real",
            title: "Real phase",
            userQuery: "Do phase work",
            phaseLength: 2,
            status: "ready",
            createdAt: Date.parse("2026-04-20T09:00:00.000Z"),
            updatedAt: Date.parse("2026-04-22T10:00:00.000Z"),
            createdBy: "user-1",
            version: "1.0.0",
          },
          permission: null,
          repos: [
            {
              task: null,
              repoIdentifier: { owner: "traycerai", repo: "gui-app" },
              createdAt: 0,
              createdBy: "user-1",
            },
          ],
          workspaces: [],
          roomInfo: null,
        },
        // A phase can never legitimately be pinned - the raw task carries
        // `pinned: true` here to prove the projection ignores it rather
        // than merely happening to see `false`.
        pinned: true,
      },
    ];

    const items = buildHistoryItemsFromTasks(
      tasks.map((task) => withHistoryRowPeer(task, "host-1")),
      Date.parse("2026-04-22T12:00:00.000Z"),
      "user-1",
      EMPTY_LOCAL_HOMED_TASK_IDS,
    );

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      epicId: "epic-real",
      taskType: "epic",
      title: "Real epic",
      // Raw prompt is threaded through so render sites can derive the
      // empty-title fallback from it.
      initialUserPrompt: "Ship it",
      updatedBucket: "today",
      linkedRepos: ["traycerai/gui-app", "traycerai/host"],
      ownership: "mine",
      permissionRole: "owner",
      isPinned: true,
      // Cloud-backed rows stay without a local-home mark (legacy fixtures
      // and callers treat missing as cloud).
      isLocalHome: false,
    });
    expect(items[1]).toMatchObject({
      id: "phase-phase-real",
      epicId: "phase-real",
      taskType: "phase",
      title: "Real phase",
      // Phases have no user prompt.
      initialUserPrompt: "",
      updatedBucket: "today",
      linkedRepos: ["traycerai/gui-app"],
      isPinned: false,
      isLocalHome: false,
    });
  });

  it("marks host-synthesized local-home task rows for cloud-only pin gating", () => {
    // `home` is carried on listTasks@1.4 rows; the history builder reads it
    // off the task light the host actually returns. Annotated rather than
    // asserted so the literal is checked structurally against the wire type.
    const tasks: ReadonlyArray<ListTaskLightPre15> = [
      {
        home: "local" as const,
        epic: {
          light: {
            id: "epic-local",
            title: "Local home",
            initialUserPrompt: "local only",
            ticketCount: 1,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "active",
            createdAt: Date.parse("2026-04-21T09:00:00.000Z"),
            updatedAt: Date.parse("2026-04-22T09:00:00.000Z"),
            createdBy: "user-1",
            version: "1",
          },
          permission: {
            role: "owner" as const,
            accessType: "direct" as const,
            userId: "user-1",
            grantedBy: "user-1",
            grantedAt: 1,
          },
          repos: [],
          workspaces: [],
          roomInfo: null,
        },
        phase: null,
        pinned: false,
      },
    ];

    const items = buildHistoryItemsFromTasks(
      tasks.map((task) => withHistoryRowPeer(task, "host-1")),
      Date.parse("2026-04-22T12:00:00.000Z"),
      "user-1",
      EMPTY_LOCAL_HOMED_TASK_IDS,
    );

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      epicId: "epic-local",
      isLocalHome: true,
      isPinned: false,
    });
  });

  it("projects a shared task granted the viewer role as holding the editor role", () => {
    const sharedTask = (
      id: string,
      role: "viewer" | "editor",
    ): ListTaskLightPre15 => ({
      epic: {
        light: {
          id,
          title: id,
          initialUserPrompt: "",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: 1,
          updatedAt: 1,
          createdBy: "user-2",
          version: "1",
        },
        permission: {
          role,
          accessType: "direct" as const,
          userId: "user-1",
          grantedBy: "user-2",
          grantedAt: 1,
        },
        repos: [],
        workspaces: [],
        roomInfo: null,
      },
      phase: null,
      pinned: false,
    });

    const items = buildHistoryItemsFromTasks(
      [
        sharedTask("epic-viewer", "viewer"),
        sharedTask("epic-editor", "editor"),
      ].map((task) => withHistoryRowPeer(task, "host-1")),
      Date.parse("2026-04-22T12:00:00.000Z"),
      "user-1",
      EMPTY_LOCAL_HOMED_TASK_IDS,
    );

    const byId = new Map(items.map((item) => [item.epicId, item]));
    const viewer = byId.get("epic-viewer");
    const editor = byId.get("epic-editor");
    if (viewer === undefined || editor === undefined) {
      throw new Error("expected both shared tasks to project");
    }
    expect(viewer.permissionRole).toBe("editor");
    expect(canDeleteHistoryItem(viewer, true)).toBe(
      canDeleteHistoryItem(editor, true),
    );
    expect(canEditHistoryItemTitle(viewer, true)).toBe(true);
    expect(editor.permissionRole).toBe("editor");
    expect(canEditHistoryItemTitle(editor, true)).toBe(true);
  });

  it("labels a task updated under a minute ago as just now", () => {
    const nowMs = Date.now();
    const taskUpdatedAt = (
      id: string,
      updatedAt: number,
    ): ListTaskLightPre15 => ({
      epic: {
        light: {
          id,
          title: id,
          initialUserPrompt: "",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: updatedAt,
          updatedAt,
          createdBy: "user-1",
          version: "1",
        },
        permission: {
          role: "owner" as const,
          accessType: "direct" as const,
          userId: "user-1",
          grantedBy: "user-1",
          grantedAt: 1,
        },
        repos: [],
        workspaces: [],
        roomInfo: null,
      },
      phase: null,
      pinned: false,
    });

    const items = buildHistoryItemsFromTasks(
      [
        taskUpdatedAt("epic-fresh", nowMs - 5_000),
        taskUpdatedAt("epic-older", nowMs - 5 * 60_000),
      ].map((task) => withHistoryRowPeer(task, "host-1")),
      nowMs,
      "user-1",
      EMPTY_LOCAL_HOMED_TASK_IDS,
    );

    expect(items.map((item) => item.updatedLabel)).toEqual([
      "just now",
      "5 minutes ago",
    ]);
  });

  it("threads factory kind and parsed badgeColor onto epics while clearing both on phases", () => {
    const epicRow = (
      id: string,
      extra: Pick<ListTaskLight, "kind" | "appearance">,
    ): ListTaskLight => ({
      epic: {
        light: {
          id,
          title: id,
          initialUserPrompt: "",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "active",
          createdAt: 1,
          updatedAt: 1,
          createdBy: "user-1",
          version: "1",
        },
        permission: null,
        repos: [],
        workspaces: [],
        roomInfo: null,
      },
      phase: null,
      pinned: false,
      ...extra,
    });
    const phaseRowWithFactoryMeta: ListTaskLight = {
      epic: null,
      phase: {
        light: {
          id: "phase-factory",
          title: "Legacy phase",
          userQuery: "Do phase work",
          phaseLength: 1,
          status: "ready",
          createdAt: 1,
          updatedAt: 1,
          createdBy: "user-1",
          version: "1.0.0",
        },
        permission: null,
        repos: [],
        workspaces: [],
        roomInfo: null,
      },
      pinned: false,
      kind: "factory",
      appearance: { color: "green", mascot: null },
    };

    const items = buildHistoryItemsFromTasks(
      [
        epicRow("factory-green", {
          kind: "factory",
          appearance: { color: "green", mascot: null },
        }),
        epicRow("factory-unknown-color", {
          kind: "factory",
          appearance: { color: "chartreuse", mascot: null },
        }),
        epicRow("factory-no-color", {
          kind: "factory",
          appearance: null,
        }),
        epicRow("plain-task", {
          kind: "task",
          appearance: null,
        }),
        epicRow("legacy-task", {}),
        phaseRowWithFactoryMeta,
      ].map((task) => withHistoryRowPeer(task, "host-1")),
      Date.parse("2026-04-22T12:00:00.000Z"),
      "user-1",
      EMPTY_LOCAL_HOMED_TASK_IDS,
    );

    expect(
      items.map((item) => ({
        epicId: item.epicId,
        taskType: item.taskType,
        kind: item.kind,
        badgeColor: item.badgeColor,
      })),
    ).toEqual([
      {
        epicId: "factory-green",
        taskType: "epic",
        kind: "factory",
        badgeColor: "green",
      },
      {
        epicId: "factory-unknown-color",
        taskType: "epic",
        kind: "factory",
        badgeColor: null,
      },
      {
        epicId: "factory-no-color",
        taskType: "epic",
        kind: "factory",
        badgeColor: null,
      },
      {
        epicId: "plain-task",
        taskType: "epic",
        kind: "task",
        badgeColor: null,
      },
      {
        epicId: "legacy-task",
        taskType: "epic",
        kind: null,
        badgeColor: null,
      },
      {
        epicId: "phase-factory",
        taskType: "phase",
        kind: null,
        badgeColor: null,
      },
    ]);
  });

  describe("chat-host filter", () => {
    const hostItems: ReadonlyArray<HistoryItem> = [
      makeItem({ id: "a", title: "A", chatHostIds: ["host-1"] }),
      makeItem({ id: "b", title: "B", chatHostIds: ["host-1", "host-2"] }),
      makeItem({ id: "c", title: "C", chatHostIds: [] }),
      // No `chatHostIds` at all - served by a peer too old to report them.
      makeItem({ id: "d", title: "D", chatHostIds: null }),
    ];

    function filterByHosts(
      chatHosts: ReadonlyArray<string>,
      chatHostMatchMode: "any" | "all",
    ): ReadonlyArray<string> {
      return filterHistoryItems(hostItems, {
        repoNames: [],
        repoMatchMode: "any",
        workspaces: [],
        workspaceMatchMode: "any",
        chatHosts,
        chatHostMatchMode,
        ownershipScopes: [],
      }).map((item) => item.id);
    }

    it("matches any selected host and excludes a row with none of them", () => {
      // "c" reports an empty set - a truthful negative. "d" cannot answer, and
      // is excluded too: nothing has checked it against the filter.
      expect(filterByHosts(["host-2"], "any")).toEqual(["b"]);
    });

    it("requires every selected host under `all`", () => {
      // "a" has host-1 only, so `all` drops it where `any` keeps it.
      expect(filterByHosts(["host-1", "host-2"], "any")).toEqual(["a", "b"]);
      expect(filterByHosts(["host-1", "host-2"], "all")).toEqual(["b"]);
    });

    it("excludes a row that cannot report its hosts", () => {
      // "d" reaches this predicate only from a source the server never
      // filtered - an id-fetched worktree/PR match, or a cached row mid
      // request. Keeping it would render an unfiltered row as a filtered one.
      // A peer too old to report the field never gets this far: the version
      // gate withholds the whole list with an explicit explanation.
      expect(filterByHosts(["host-9"], "any")).toEqual([]);
    });

    it("is inert when no host is selected", () => {
      expect(filterByHosts([], "any")).toEqual(["a", "b", "c", "d"]);
    });
  });

  // `canDeleteHistoryItem` now ANDs the cloud-authorization verdict into
  // every non-local-home row, with the preserved-orphan refusal outranking it
  // (a row that can never be deleted stays refused regardless of the
  // verdict).
  describe("canDeleteHistoryItem", () => {
    it("refuses a cloud row under an unverified session", () => {
      const item = makeItem({
        id: "cloud-row",
        title: "Cloud row",
        permissionRole: "owner",
        isLocalHome: false,
      });
      expect(canDeleteHistoryItem(item, false)).toBe(false);
    });

    it("keeps a local-home row deletable under an unverified session - it reclaims this machine's own disk and spends nothing", () => {
      const item = makeItem({
        id: "local-home-row",
        title: "Local home row",
        permissionRole: "owner",
        isLocalHome: true,
      });
      expect(canDeleteHistoryItem(item, false)).toBe(true);
    });

    it("refuses a preserved orphan under either verdict", () => {
      const orphan = makeItem({
        id: "orphan-row",
        title: "Orphan row",
        permissionRole: "owner",
        isPreservedOrphan: true,
      });
      expect(canDeleteHistoryItem(orphan, true)).toBe(false);
      expect(canDeleteHistoryItem(orphan, false)).toBe(false);
      // Not exempted by local-home either - a row can be both, and the
      // undeletable-regardless-of-verdict fact outranks the spends-nothing one.
      const localHomeOrphan = makeItem({
        id: "local-home-orphan-row",
        title: "Local home orphan row",
        permissionRole: "owner",
        isPreservedOrphan: true,
        isLocalHome: true,
      });
      expect(canDeleteHistoryItem(localHomeOrphan, true)).toBe(false);
    });

    it("keeps signed-in behaviour unchanged for every role", () => {
      const owner = makeItem({
        id: "owner-row",
        title: "Owner row",
        permissionRole: "owner",
      });
      const editor = makeItem({
        id: "editor-row",
        title: "Editor row",
        permissionRole: "editor",
      });
      const noRole = makeItem({
        id: "no-role-row",
        title: "No role row",
        permissionRole: null,
      });
      expect(canDeleteHistoryItem(owner, true)).toBe(true);
      expect(canDeleteHistoryItem(editor, true)).toBe(true);
      expect(canDeleteHistoryItem(noRole, true)).toBe(false);
    });
  });

  // Renaming is the same cloud write class as deletion (`epic.updateTitle`
  // carries the CloudData `epic.update` contract), so it admits on the same
  // rule - with the same local-home exemption.
  describe("canEditHistoryItemTitle", () => {
    it("refuses a cloud row under an unverified session", () => {
      const item = makeItem({
        id: "cloud-row",
        title: "Cloud row",
        permissionRole: "owner",
        isLocalHome: false,
      });
      // RED before the fix: role-only, so a demoted History page kept
      // offering a rename that mutated cloud data on a withdrawn verdict.
      expect(canEditHistoryItemTitle(item, false)).toBe(false);
      expect(canEditHistoryItemTitle(item, true)).toBe(true);
    });

    it("keeps a local-home row renamable under an unverified session", () => {
      const item = makeItem({
        id: "local-home-row",
        title: "Local home row",
        permissionRole: "owner",
        isLocalHome: true,
      });
      expect(canEditHistoryItemTitle(item, false)).toBe(true);
    });

    it("still refuses by role and by task type whatever the verdict", () => {
      const noRole = makeItem({
        id: "no-role-row",
        title: "No role row",
        permissionRole: null,
      });
      const phase = makeItem({
        id: "phase-row",
        title: "Phase row",
        taskType: "phase",
        permissionRole: "owner",
      });
      expect(canEditHistoryItemTitle(noRole, true)).toBe(false);
      expect(canEditHistoryItemTitle(phase, true)).toBe(false);
    });
  });
});

function worktreeOwner(epicId: string): WorktreeHostEntryV12["owners"][number] {
  return { epicId, ownerKind: "chat", ownerId: `chat-${epicId}`, updatedAt: 1 };
}

function worktreeWithPullRequests(args: {
  readonly prNumber: number | null;
  readonly submodulePrNumbers: ReadonlyArray<number | null>;
}): WorktreeHostEntryV12 {
  return {
    worktreePath: `/worktrees/${args.prNumber ?? "none"}`,
    repoLabel: "traycer/gui-app",
    repoIdentifier: { owner: "traycer", repo: "gui-app" },
    branch: "task-history",
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: null,
    owners: [],
    branchStatus: null,
    createdAt: null,
    prState: args.prNumber === null ? "none" : "open",
    prNumber: args.prNumber,
    prUrl:
      args.prNumber === null
        ? null
        : `https://github.com/traycer/gui-app/pull/${args.prNumber}`,
    mergedHeadShaMatches: false,
    submodules: args.submodulePrNumbers.map((prNumber, index) => ({
      repoIdentifier: { owner: "traycer", repo: `submodule-${index}` },
      branch: `submodule-${index}`,
      prState: prNumber === null ? "none" : "open",
      prNumber,
      prUrl:
        prNumber === null
          ? null
          : `https://github.com/traycer/submodule-${index}/pull/${prNumber}`,
      mergedHeadShaMatches: false,
      mergedIntoDefault: false,
      atPinnedCommit: false,
      unmergedCommitCount: null,
      unmergedCommitSubjects: null,
    })),
    atBaseCommit: false,
  };
}
