import type { HostNotificationsCloudFeedRowV17 } from "@traycer/protocol/host/notifications/contracts";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { tabItemId, type StripItem } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import {
  FIXTURE_ORGANIZATION_OWNER_ID,
  seedTaskLabelColors,
} from "./organization-seed";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

/**
 * The tabs the real-Chrome side-strip fixtures open, written through the
 * product's own stores the way a restored window holds them: six task tabs,
 * one of them a split pair, three with a label colour, and one with an unread
 * failure so a status badge sits on its tile. The canvas fixture adds the
 * layout session's own tab and makes it the active one, which is what a
 * session holds. The labels are the account's (`organization-seed.ts`).
 *
 * Nothing here draws a row: every row, tile and badge the drivers measure is
 * the real `SideTabStrip` reading these stores.
 */

/** The tab whose tile carries the failure badge. */
const SEED_BADGED_EPIC_ID = "fixture-delta";

const SAMPLE_WORKSPACE_REF: TabRef = {
  kind: "sample-workspace",
  id: "sample-workspace",
};

function epicRef(name: string): TabRef {
  const id = `fixture-${name.split(" ")[0]?.toLowerCase() ?? name}`;
  useEpicCanvasStore.getState().seedEpic(id, { tabId: id, name }, []);
  return { kind: "epic", id };
}

function loneItem(ref: TabRef): StripItem {
  return { kind: "tab", id: tabItemId(ref), ref };
}

/**
 * Seeds the tabs store and the epic records behind it. With `sessionTab`, the
 * Customizing tab is appended and active; otherwise `Epsilon cleanup` is.
 */
export function seedSideStripTabs(sessionTab: boolean): void {
  const alpha = epicRef("Alpha rollout");
  const beta = epicRef("Beta review");
  const gamma = epicRef("Gamma notes");
  const delta = epicRef("Delta migration");
  const epsilon = epicRef("Epsilon cleanup");
  const zeta = epicRef("Zeta spike");
  const refs = [alpha, beta, gamma, delta, epsilon, zeta];
  const items: StripItem[] = [
    loneItem(alpha),
    {
      kind: "split",
      id: "fixture-split",
      left: { kind: "tab", ref: beta },
      right: { kind: "tab", ref: gamma },
      focusedSide: "left",
      routeBackingSide: "left",
      leftRatio: 0.5,
    },
    loneItem(delta),
    loneItem(epsilon),
    loneItem(zeta),
  ];
  if (sessionTab) items.push(loneItem(SAMPLE_WORKSPACE_REF));
  seedTaskLabelColors(alpha, ["#81c995"]);
  seedTaskLabelColors(gamma, ["#c58af9"]);
  seedTaskLabelColors(delta, ["#fcad70"]);
  useTabsStore.setState({
    version: 2,
    items,
    activeItemId: tabItemId(sessionTab ? SAMPLE_WORKSPACE_REF : epsilon),
    stripOrder: sessionTab ? [...refs, SAMPLE_WORKSPACE_REF] : refs,
    systemTabs: { history: null, settings: null },
  });
  seedFailureBadge();
}

/**
 * An unread renderer-local failure on `Delta migration`, which the strip's
 * indicator selector folds into that tab's `unreadFailure` and the row kit
 * turns into the failed badge on its tile.
 */
function seedFailureBadge(): void {
  const notifications = useAppLocalNotificationsStore.getState();
  notifications.activateIdentity(FIXTURE_ORGANIZATION_OWNER_ID);
  notifications.upsert({
    id: "fixture-delta-failure",
    originHostId: null,
    updatedAt: 1,
    readAt: null,
    kind: "host.error",
    sourceRef: null,
    payload: { kind: "epic", epicId: SEED_BADGED_EPIC_ID },
    message: "The agent stopped with an error",
    detail: null,
  });
}

// ── The Activity view's sections ────────────────────────────────────────────

const MINUTE_MS = 60_000;

/**
 * A row of the cloud feed, which the strip reads both for its prompts and for
 * each task's indicator once the fixture runs in the `cloud` feed mode: a task
 * waiting on an approval or a reply, or finished or failed and unread. A
 * `sibling` row is the task's second chat's, so it adds to the first chat's
 * state rather than replacing it.
 */
function feedRow(input: FeedRowInput): HostNotificationsCloudFeedRowV17 {
  return feedRowInChat(input, null);
}

function feedSummary(rows: ReadonlyArray<HostNotificationsCloudFeedRowV17>) {
  return {
    totalCount: rows.length,
    unreadCount: rows.filter((row) => row.entry.readAt === null).length,
    attentionCount: rows.filter(
      (row) =>
        row.entry.readAt === null && row.entry.severity === "needs_action",
    ).length,
  };
}

let sideStripMarkRows: HostNotificationsCloudFeedRowV17[] = [];

/** Flips a seeded completion signal to compare one row before and after unread weight. */
export function setSideStripCompletionUnread(
  epicId: string,
  unread: boolean,
): void {
  const entryId = `${epicId}-completion-row`;
  if (!sideStripMarkRows.some((row) => row.entryId === entryId)) {
    throw new Error(`no completion row seeded for ${epicId}`);
  }
  const rows = sideStripMarkRows.map((row) => {
    if (row.entryId !== entryId) return row;
    return {
      ...row,
      entry: {
        ...row.entry,
        readAt: unread ? null : row.entry.updatedAt,
      },
    };
  });
  sideStripMarkRows = rows;
  const notifications = useCloudNotificationsStore.getState();
  notifications.applySnapshot({
    rows,
    summary: feedSummary(rows),
    version: (notifications.version ?? 1) + 1,
  });
}

interface FeedRowInput {
  readonly epicId: string;
  readonly minutesAgo: number;
  readonly kind:
    | { readonly prompt: "approval" | "interview"; readonly agentTitle: string }
    | { readonly stopped: "done" | "failed" }
    | { readonly sibling: "done" };
}

/**
 * `feedRow` in the task's chat named `chat` (its own entry too), so one task
 * can hold several chats' rows; `null` for the task's first chat.
 */
export function feedRowInChat(
  input: FeedRowInput,
  chat: string | null,
): HostNotificationsCloudFeedRowV17 {
  const { epicId } = input;
  const sibling = "sibling" in input.kind;
  const kind =
    "sibling" in input.kind ? ({ stopped: "done" } as const) : input.kind;
  const own = chat ?? (sibling ? "sibling" : null);
  const entryId = own === null ? `${epicId}-row` : `${epicId}-${own}-row`;
  const chatId = `${epicId}-${own ?? "chat"}`;
  const at = Date.now() - input.minutesAgo * MINUTE_MS;
  const base = {
    id: entryId,
    updatedAt: at,
    readAt: null,
    sourceRef: entryId,
    epicId,
    chatId,
  };
  if ("stopped" in kind) {
    const failed = kind.stopped === "failed";
    return {
      entryId,
      originHostId: "host-a",
      coalesceKey: `agent.stopped:${chatId}`,
      entry: {
        ...base,
        kind: "agent.stopped",
        severity: failed ? "failure" : "done",
        outcome: failed ? "errored" : "completed",
        payload: {
          kind: "chat",
          epicId,
          chatId,
          agentName: "Agent",
          taskTitle: epicId,
          outcome: failed ? "errored" : "completed",
        },
      },
      presentation: { epicTitle: epicId, chatTitle: null },
    };
  }
  const approval = kind.prompt === "approval";
  return {
    entryId,
    originHostId: "host-a",
    coalesceKey: `${approval ? "approval" : "interview"}.requested:${chatId}`,
    entry: {
      ...base,
      kind: approval ? "approval.requested" : "interview.requested",
      severity: "needs_action",
      outcome: null,
      resolvedAt: null,
      payload: approval
        ? {
            kind: "approval",
            epicId,
            chatId,
            chatTitle: kind.agentTitle,
            taskTitle: epicId,
            approvalId: entryId,
          }
        : {
            kind: "interview",
            epicId,
            chatId,
            chatTitle: kind.agentTitle,
            taskTitle: epicId,
            interviewBlockId: "block-1",
          },
    },
    presentation: { epicTitle: epicId, chatTitle: kind.agentTitle },
  };
}

/**
 * The `replies` scene's rows: an approval and a failure, each with an unread
 * reply in the task's second chat.
 */
function replyRows(): HostNotificationsCloudFeedRowV17[] {
  return [
    feedRow({
      epicId: "fixture-react",
      minutesAgo: 9,
      kind: { prompt: "approval", agentTitle: "Profiler pass" },
    }),
    feedRow({
      epicId: "fixture-react",
      minutesAgo: 4,
      kind: { sibling: "done" },
    }),
    feedRow({
      epicId: "fixture-launch",
      minutesAgo: 40,
      kind: { stopped: "failed" },
    }),
    feedRow({
      epicId: "fixture-launch",
      minutesAgo: 22,
      kind: { sibling: "done" },
    }),
  ];
}

/**
 * The Activity view with every section: two tasks waiting on the person (an
 * approval and a reply), one finished and one failed and unread, three working
 * (the current one, one with two agents, one with one) and three idle. GUI
 * sidebar redesign and Launch notes each have a label colour.
 * Written through the product's own stores, as `seedSideStripTabs` is: the
 * strip draws all of it, reading the cloud feed, so the fixture mounts it in
 * the `cloud` feed mode. With `longTitles`, Staging's title and the agent its
 * request names are longer than an expanded strip's row. With `replies`, two
 * more tasks hold an unread reply in a second chat beside a prompt or a
 * failure: React UI performance an approval, Launch notes a failure.
 */
export function seedSideStripSections(
  longTitles: boolean,
  replies: boolean,
): void {
  const staging = epicRef(
    longTitles
      ? "Staging CDP verification across every regional cluster"
      : "Staging CDP verification",
  );
  const onboarding = epicRef("Onboarding copy");
  const release = epicRef("Release checklist");
  const migration = epicRef("Migration dry run");
  const gui = epicRef("GUI sidebar redesign");
  const cookie = epicRef("Cookie sync perf");
  const hostWatcher = epicRef("Host watcher fix");
  const layout = epicRef("Layout persist schema");
  const launch = epicRef("Launch notes");
  const react = epicRef("React UI performance");
  const refs = [
    staging,
    onboarding,
    release,
    migration,
    gui,
    cookie,
    hostWatcher,
    layout,
    launch,
    react,
  ];
  seedTaskLabelColors(gui, ["#f07a6a"]);
  seedTaskLabelColors(launch, ["#3fb8a8"]);
  useTabsStore.setState({
    version: 2,
    items: refs.map(loneItem),
    activeItemId: tabItemId(gui),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
  __setAgentActivityStateForTests(
    {
      "fixture-gui": { working: ["gui-a"], turn: ["gui-a"] },
      "fixture-cookie": {
        working: ["cookie-a", "cookie-b"],
        turn: ["cookie-a", "cookie-b"],
      },
      "fixture-host": { working: ["host-a"], turn: ["host-a"] },
    },
    "local",
    "connected",
  );
  useCloudNotificationsStore.getState().applySnapshot({
    rows: [
      feedRow({
        epicId: "fixture-staging",
        minutesAgo: 2,
        kind: {
          prompt: "approval",
          agentTitle: longTitles
            ? "CDP verification pass for every regional cluster"
            : "CDP verification pass",
        },
      }),
      feedRow({
        epicId: "fixture-onboarding",
        minutesAgo: 14,
        kind: { prompt: "interview", agentTitle: "Copy agent" },
      }),
      feedRow({
        epicId: "fixture-release",
        minutesAgo: 6,
        kind: { stopped: "done" },
      }),
      feedRow({
        epicId: "fixture-migration",
        minutesAgo: 31,
        kind: { stopped: "failed" },
      }),
      ...(replies ? replyRows() : []),
    ],
    summary: replies
      ? { totalCount: 8, unreadCount: 8, attentionCount: 4 }
      : { totalCount: 4, unreadCount: 4, attentionCount: 2 },
    version: 1,
  });
}

/** A split pair of two tabs, `focused` its focused half. */
function splitItem(
  id: string,
  left: TabRef,
  right: TabRef,
  focused: "left" | "right",
): StripItem {
  return {
    kind: "split",
    id,
    left: { kind: "tab", ref: left },
    right: { kind: "tab", ref: right },
    focusedSide: focused,
    routeBackingSide: focused,
    leftRatio: 0.5,
  };
}

/**
 * The split pairs' boards: GUI Sidebar Redesign, the current pair (Cookie Sync
 * Performance and React UI Performance Audit, its left half focused), a second
 * pair (Release checklist and Host watcher fix) and Start Page, all idle. The
 * History tab is open as a non-task tab a pair can take.
 */
export function seedSideStripPairs(): void {
  const gui = epicRef("GUI Sidebar Redesign");
  const cookie = epicRef("Cookie Sync Performance");
  const react = epicRef("React UI Performance Audit");
  const release = epicRef("Release checklist");
  const host = epicRef("Host watcher fix");
  const start = epicRef("Start Page");
  const refs = [gui, cookie, react, release, host, start];
  useTabsStore.setState({
    version: 2,
    items: [
      loneItem(gui),
      splitItem("split-current", cookie, react, "left"),
      splitItem("split-other", release, host, "left"),
      loneItem(start),
    ],
    activeItemId: "split-current",
    stripOrder: refs,
    systemTabs: {
      history: {
        id: "history",
        kind: "history",
        name: "All tasks",
        lastPath: null,
      },
      settings: null,
    },
  });
  __setAgentActivityStateForTests({}, "local", "connected");
  useCloudNotificationsStore.getState().applySnapshot({
    rows: [],
    summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
    version: 1,
  });
}

/**
 * The pairs' live statuses: Cookie Sync Performance working, React UI
 * Performance Audit waiting on an approval from its Perf agent.
 */
export function seedSideStripPairStatuses(): void {
  __setAgentActivityStateForTests(
    { "fixture-cookie": { working: ["c-bench"], turn: ["c-bench"] } },
    "local",
    "connected",
  );
  useCloudNotificationsStore.getState().applySnapshot({
    rows: [
      feedRow({
        epicId: "fixture-react",
        minutesAgo: 3,
        kind: { prompt: "approval", agentTitle: "Perf agent" },
      }),
    ],
    summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
    version: 2,
  });
}

/** The second pair's outcomes: Release checklist done, Host watcher fix failed, both unread. */
export function seedSideStripPairOutcomes(): void {
  useCloudNotificationsStore.getState().applySnapshot({
    rows: [
      feedRow({
        epicId: "fixture-release",
        minutesAgo: 4,
        kind: { stopped: "done" },
      }),
      feedRow({
        epicId: "fixture-host",
        minutesAgo: 8,
        kind: { stopped: "failed" },
      }),
    ],
    summary: { totalCount: 2, unreadCount: 2, attentionCount: 0 },
    version: 4,
  });
}

/** A session for `epicId` holding `chats` (id, title), so the strip names its agents. */
function warmEpic(
  epicId: string,
  chats: ReadonlyArray<readonly [string, string]>,
) {
  const startedAt = Date.now() - 4 * MINUTE_MS;
  warmEpicChats(
    epicId,
    chats.map(([id, title]) => ({
      id,
      title,
      parentId: null,
      createdAt: startedAt,
      updatedAt: startedAt,
      userId: null,
      ownedByViewer: true,
      hostId: "host-a",
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      archivedAt: null,
      settings: null,
    })),
  );
}

/** A session for `epicId` holding `chats` as its projection has them. */
export function warmEpicChats(
  epicId: string,
  chats: ReadonlyArray<ChatProjection>,
): void {
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handle.store.setState({
    chats: {
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    },
  });
  // The serving host, as the session provider stamps it: the strip asks it,
  // and the cloud feed, what each chat waits on.
  handleHostIds.set(handle, "host-a");
  getOpenEpicRegistry().acquire(epicId, () => handle);
}

/**
 * A session for `epicId` that its person may edit, as Edit Title asks of a
 * task: the row's name can be swapped for its rename input.
 */
function openEditableSession(epicId: string): void {
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handle.store.setState({
    permissionRole: "editor",
    durabilityStatus: "local",
  });
  handleHostIds.set(handle, "host-a");
  getOpenEpicRegistry().acquire(epicId, () => handle);
}

/**
 * Named agents under the current pair: Cookie Sync's Sync agent and Bench
 * runner, and React UI's Perf agent, all working, so both halves are Working.
 */
export function seedSideStripPairAgents(): void {
  warmEpic("fixture-cookie", [
    ["c-sync", "Sync agent"],
    ["c-bench", "Bench runner"],
  ]);
  warmEpic("fixture-react", [["r-perf", "Perf agent"]]);
  __setAgentActivityStateForTests(
    {
      "fixture-cookie": {
        working: ["c-sync", "c-bench"],
        turn: ["c-sync", "c-bench"],
      },
      "fixture-react": { working: ["r-perf"], turn: ["r-perf"] },
    },
    "local",
    "connected",
  );
}

/**
 * Names the agent behind each waiting prompt, so its task can expand to it:
 * the sections' CDP verification pass (an approval) and Copy agent (a reply),
 * or on the pairs' boards React UI Performance Audit's Perf agent, waiting on
 * an approval while Cookie Sync Performance works.
 */
export function seedSideStripWaitingAgents(pairs: boolean): void {
  if (pairs) {
    seedSideStripPairStatuses();
    warmEpic("fixture-react", [["fixture-react-chat", "Perf agent"]]);
    return;
  }
  warmEpic("fixture-staging", [
    ["fixture-staging-chat", "CDP verification pass"],
  ]);
  warmEpic("fixture-onboarding", [["fixture-onboarding-chat", "Copy agent"]]);
}

// ── Movement and long lists ─────────────────────────────────────────────────

/** Where a task of the long list sits: which Activity-view section the stores put it in. */
export type SeededSection = "needs-you" | "to-review" | "working" | "idle";

const LONG_LIST_TASKS: ReadonlyArray<readonly [string, SeededSection]> = [
  ["Staging CDP verification", "needs-you"],
  ["Onboarding copy", "needs-you"],
  ["Release checklist", "to-review"],
  ["Migration dry run", "to-review"],
  ["Sidebar redesign", "working"],
  ["Cookie sync perf", "working"],
  ["Watcher fix", "working"],
  ["Layout persist schema", "working"],
  ["Telemetry rollup", "working"],
  ["Keyboard shortcuts", "working"],
  ["Launch notes", "idle"],
  ["React UI performance", "idle"],
  ["Billing export", "idle"],
  ["Search indexing", "idle"],
  ["Inspector polish", "idle"],
  ["Terminal resize", "idle"],
  ["Worktree cleanup", "idle"],
  ["Checkout flow", "idle"],
  ["Docs refresh", "idle"],
  ["Dependency audit", "idle"],
];

const longListSections = new Map<string, SeededSection>();
let longListVersion = 0;

/** Writes the stores so every task of the long list is in the section it is assigned. */
function writeLongList(): void {
  const working: Record<string, { working: string[]; turn: string[] }> = {};
  const rows: HostNotificationsCloudFeedRowV17[] = [];
  let minutesAgo = 0;
  for (const [epicId, section] of longListSections) {
    minutesAgo += 3;
    if (section === "working") {
      working[epicId] = { working: [`${epicId}-a`], turn: [`${epicId}-a`] };
    } else if (section === "needs-you") {
      rows.push(
        feedRow({
          epicId,
          minutesAgo,
          kind: { prompt: "approval", agentTitle: "CDP pass" },
        }),
      );
    } else if (section === "to-review") {
      rows.push(feedRow({ epicId, minutesAgo, kind: { stopped: "done" } }));
    }
  }
  __setAgentActivityStateForTests(working, "local", "connected");
  longListVersion += 1;
  useCloudNotificationsStore.getState().applySnapshot({
    rows,
    summary: {
      totalCount: rows.length,
      unreadCount: rows.length,
      attentionCount: rows.filter(
        (row) => row.entry.severity === "needs_action",
      ).length,
    },
    version: longListVersion,
  });
}

/**
 * Twenty tasks, two in each of Needs you and To review, six working and ten
 * idle, the current one working: enough to overflow a short window. Written
 * through the product's own stores, like `seedSideStripSections`.
 */
export function seedSideStripLongList(): void {
  longListSections.clear();
  const refs = LONG_LIST_TASKS.map(([name, section]) => {
    const ref = epicRef(name);
    longListSections.set(ref.id, section);
    return ref;
  });
  useTabsStore.setState({
    version: 2,
    items: refs.map(loneItem),
    activeItemId: tabItemId(refs[4] ?? refs[0]),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
  writeLongList();
}

/** Moves one task of the long list to a section, as its state changing would. */
export function moveSideStripLongListTask(
  epicId: string,
  section: SeededSection,
): void {
  longListSections.set(epicId, section);
  writeLongList();
}

/**
 * The task list with every combination of marks a row can hold, none of its
 * tasks open in a session: a meter of one turn dot, of one background dot,
 * of both tiers, of more than four agents; Needs you alone; Failed alone; the
 * meter with Needs you; all three on the selected row; and a task with
 * nothing. Written through the product's own stores; the rows are the real
 * list reading them, in the `cloud` feed mode. With `named`, three more
 * rows carry Needs you and Failed under names of different lengths: `Ab`,
 * and two long ones.
 */
export function seedSideStripMarks(named: boolean, unreadName: boolean): void {
  const turn = epicRef("Turn only");
  const background = epicRef("Background only");
  const both = epicRef("Both tiers");
  const many = epicRef("Many agents");
  const needs = epicRef("Needs the person");
  const failed = epicRef("Failed alone");
  const meter = epicRef("Meter and needs");
  const everything = epicRef("Everything at once");
  const quiet = epicRef("Quiet task");
  const namedRefs = named
    ? [
        epicRef("Ab"),
        epicRef("Renamed long task name here"),
        epicRef("Untouched long task name here"),
      ]
    : [];
  const refs = [
    turn,
    background,
    both,
    many,
    needs,
    failed,
    meter,
    everything,
    quiet,
    ...namedRefs,
  ];
  const namedIds = namedRefs.map((ref) => ref.id);
  if (named) openEditableSession("fixture-renamed");
  useTabsStore.setState({
    version: 2,
    items: refs.map(loneItem),
    activeItemId: tabItemId(everything),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
  const agents = (
    prefix: string,
    inTurn: number,
    inBackground: number,
  ): { working: string[]; turn: string[] } => {
    const running = Array.from(
      { length: inTurn },
      (_, index) => `${prefix}-t${String(index)}`,
    );
    const resting = Array.from(
      { length: inBackground },
      (_, index) => `${prefix}-b${String(index)}`,
    );
    return { working: [...running, ...resting], turn: running };
  };
  __setAgentActivityStateForTests(
    {
      "fixture-turn": agents("turn", 1, 0),
      "fixture-background": agents("background", 0, 1),
      "fixture-both": agents("both", 1, 2),
      "fixture-many": agents("many", 3, 3),
      "fixture-meter": agents("meter", 1, 0),
      "fixture-everything": agents("everything", 2, 1),
    },
    "local",
    "connected",
  );
  const rows = [
    "fixture-needs",
    "fixture-meter",
    "fixture-everything",
    ...namedIds,
  ].map((epicId, index) =>
    feedRow({
      epicId,
      minutesAgo: 2 + index,
      kind: { prompt: "approval", agentTitle: "Deploy agent" },
    }),
  );
  if (unreadName) {
    rows.push(
      feedRowInChat(
        {
          epicId: "fixture-renamed",
          minutesAgo: 1,
          kind: { stopped: "done" },
        },
        "completion",
      ),
    );
    const readDone = feedRowInChat(
      {
        epicId: "fixture-untouched",
        minutesAgo: 1,
        kind: { stopped: "done" },
      },
      "completion",
    );
    rows.push({
      ...readDone,
      entry: { ...readDone.entry, readAt: readDone.entry.updatedAt },
    });
  }
  sideStripMarkRows = rows;
  const feed = useCloudNotificationsStore.getState();
  // Past the store's own version, so the probe's reset replaces a toggled feed.
  feed.applySnapshot({
    rows,
    summary: feedSummary(rows),
    version: (feed.version ?? 0) + 1,
  });
  const notifications = useAppLocalNotificationsStore.getState();
  notifications.activateIdentity(FIXTURE_ORGANIZATION_OWNER_ID);
  for (const epicId of ["fixture-failed", "fixture-everything", ...namedIds]) {
    notifications.upsert({
      id: `${epicId}-failure`,
      originHostId: null,
      updatedAt: 1,
      readAt: null,
      kind: "host.error",
      sourceRef: null,
      payload: { kind: "epic", epicId },
      message: "The agent stopped with an error",
      detail: null,
    });
  }
}
