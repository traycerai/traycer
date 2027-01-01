import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { authQueryKeys } from "@/lib/query-keys";
import { useHostBinding } from "@/lib/host";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  ChatSearchMessageMatch,
  ChatSearchRoleFilter,
  ChatSearchTier,
} from "@traycer/protocol/host/chat-search/schemas";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { SidebarProvider } from "@/components/ui/sidebar";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { TaskPanel } from "@/components/task-bots/task-panel/task-panel";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  drawerPanelForTaskPanelView,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  railFromPanelIdOrder,
  railRegionForLeftPanelId,
} from "@/lib/layout/rail";
import { isRailPanelId, LEFT_PANEL_IDS } from "@/lib/left-panel-ids";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeSelectActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  fixtureTreeSlice,
  mountFixturePage,
  type FixtureTreeEntry,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE TASK PANEL'S TAB ROW, in real Chrome.
 *
 * The real `TaskPanel` over a task of one bot, in the two places it is drawn:
 * the desktop column (a fixed-width panel), and, with `?drawer=1`, the phone's
 * drawer (`TaskPanelDrawerContext` set, inside `data-mobile-shell-touch-scope`,
 * as `MobileTaskPanelDrawer` provides). `window.__taskPanelProbe.showPanel`
 * shows a rail panel, a More one included, and `?view=<view>` opens on the
 * panel the drawer shows for that view. `?rail=artifacts-first` puts Artifacts
 * ahead of Bots in the rail, `?hide=<panel>,<panel>` switches panels off in
 * the layout (so they sit under More), `?theme=dark` draws the dark theme,
 * `?panel=<panel>` opens on a rail panel, `?showall=1` shows File Tree too and
 * `?rail=reversed` reverses the rail. The task
 * holds two artifacts (their rows show a time and a menu) and one
 * running terminal (the Open tab).
 */

interface ActiveTileSnapshot {
  readonly viewTabId: string;
  readonly instanceId: string;
  readonly type: string;
  readonly id: string;
}

interface TaskPanelProbe {
  readonly addThreadWorker: () => void;
  readonly ready: true;
  /** Switches the visible left-rail panel. */
  readonly showPanel: (panelId: string) => void;
  /** Reverses the left-rail panel order. */
  readonly reverseRail: () => void;
  /** Number of times the fixture drawer close callback ran. */
  readonly closeCount: () => number;
  /** Reopens the fixture drawer after a row closes it. */
  readonly reopenDrawer: () => void;
  /** Tiles held by canvases in any view tab, as `type:id`. */
  readonly openedTiles: () => ReadonlyArray<string>;
  /** Tile identities held by the task panel's target view tab. */
  readonly targetTiles: () => ReadonlyArray<ActiveTileSnapshot>;
  /** Tile identity active in the target view tab's active pane. */
  readonly activeTile: () => ActiveTileSnapshot | null;
  /** The fixture's task view-tab ID. */
  readonly viewTabId: () => string;
}

declare global {
  interface Window {
    __taskPanelProbe?: TaskPanelProbe;
  }
}

const EPIC_ID = "task-panel-tabs-epic";
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_ID = AUTHENTICATED_USER_FIXTURE_ID;
const NOW = Date.now();
// The person the task's threads are "mine" for.
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
  profile: {
    userId: OWNER_ID,
    userName: "Person",
    email: "person@example.com",
  },
});

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
// The host serves the legacy terminal list: its rows rename through
// `terminal.rename`.
// `?search=1.1` is a host that searches a bot's replies to the person.
const SEARCH_MINOR =
  new URLSearchParams(window.location.search).get("search") === "1.1" ? 1 : 0;
recordNegotiatedHostManifest(HOST_ID, {
  "epic.listCloudChats": { major: 1, minor: 6 },
  "epic.createChat": { major: 1, minor: 6 },
  "chat.search": { major: 1, minor: SEARCH_MINOR },
  // Agent rows offer Archive only where the host can archive.
  "epic.setChatArchived": { major: 1, minor: 0 },
  // A thread's menu offers Share with task where the host can change it.
  "epic.setCloudChatVisibility": { major: 1, minor: 1 },
});
/** Archived threads the search finds by message, enough to overflow a phone's drawer. */
const MANY_HITS = 15;

function manyMatches(): ChatSearchMessageMatch[] {
  return Array.from({ length: MANY_HITS }, (_, index) => ({
    epicId: EPIC_ID,
    ownerUserId: OWNER_ID,
    chatId: `task-panel-tabs-many-${index}`,
    title: `Many hit ${index}`,
    lifecycleState: "active",
    updatedAt: NOW - 60_000 - index,
    mark: null,
    matchCount: 1,
    best: {
      messageId: `task-panel-tabs-many-message-${index}`,
      tier: "user",
      createdAt: NOW - 30_000 - index,
      interAgent: false,
      truncated: false,
      snippet: { text: `many appears in note ${index}`, highlights: [] },
    },
    messages: [],
  }));
}

function botMatch(
  best: ChatSearchMessageMatch["best"],
): ChatSearchMessageMatch {
  return {
    epicId: EPIC_ID,
    ownerUserId: OWNER_ID,
    chatId: "task-panel-tabs-bot",
    title: "Release helper",
    lifecycleState: "active",
    updatedAt: NOW - 60_000,
    mark: null,
    matchCount: 1,
    best,
    messages: [],
  };
}

function chatSearchMatches(
  query: string,
  tiers: ReadonlyArray<ChatSearchTier> | null,
  roleFilter: ChatSearchRoleFilter,
): ChatSearchMessageMatch[] {
  // What the bot said to the person is answered to the request that asks for
  // the person's conversation, replies included.
  if (query.includes("shipped")) {
    if (roleFilter !== "person" || !(tiers?.includes("reply") ?? false)) {
      return [];
    }
    return [
      botMatch({
        messageId: "task-panel-tabs-reply",
        tier: "reply",
        createdAt: NOW - 20_000,
        interAgent: false,
        truncated: false,
        snippet: {
          text: "The release shipped to every region",
          highlights: [{ start: 12, end: 19 }],
        },
      }),
    ];
  }
  // A thread is searched in the person's own words, the request that names tiers.
  if (query.includes("many")) return tiers === null ? [] : manyMatches();
  // A bot is searched in the person's own words, so its hit is answered to
  // the request that asks for them.
  if (!query.includes("needle") || !(tiers?.includes("user") ?? false)) {
    return [];
  }
  return [
    botMatch({
      messageId: "task-panel-tabs-message",
      tier: "user",
      createdAt: NOW - 30_000,
      interAgent: false,
      truncated: false,
      snippet: {
        text: "needle appears in this release note",
        highlights: [{ start: 0, end: 6 }],
      },
    }),
  ];
}

const TERMINAL_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "chat.search": (params) => ({
    chatMatches: [],
    chatNextCursor: null,
    messageMatches: chatSearchMatches(
      params.query,
      params.tiers,
      params.roleFilter,
    ),
    messageNextCursor: null,
    indexState: params.query === "indexing" ? "partial" : "complete",
  }),
  "terminal.list": () => ({
    sessions: [
      {
        sessionId: "task-panel-tabs-terminal",
        scope: { kind: "epic", epicId: EPIC_ID },
        sessionKind: "terminal",
        cwd: "/home/fixture/work",
        shellCommand: "/bin/zsh",
        shellArgs: [],
        cols: 80,
        rows: 24,
        status: "running",
        exitCode: null,
        createdAt: NOW - 90_000,
        title: "Integration test watcher running in the release worktree",
        currentCwd: "/home/fixture/work",
        lifecycleOwner: "manager",
      },
    ],
    homeCwd: "/home/fixture",
  }),
};

const SESSION_HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "task-panel-tabs-session",
  bearerToken: "tok-1",
  handlers: {
    ...TERMINAL_HANDLERS,
    "epic.listCloudChats": () => ({ chats: CLOUD_THREADS }),
  },
});

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-tabs",
  extra: TERMINAL_HANDLERS,
});

function makeMeta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
  };
}

const SESSION = openFixtureSessionAtHost(
  {
    epicId: EPIC_ID,
    userId: null,
    context: makeMeta(),
  },
  HOST_ID,
);
handleHostIds.set(SESSION, HOST_ID);

interface ArtifactShape {
  readonly age: number;
  readonly kind: ArtifactProjection["kind"];
  readonly parentId: string | null;
  readonly layout: "folder" | "file";
}

function artifact(
  id: string,
  title: string,
  shape: ArtifactShape,
): ArtifactProjection {
  const { age, kind, parentId, layout } = shape;
  return {
    id,
    kind,
    title,
    layout,
    folderName: id,
    parentId,
    artifactRoomId: `${id}-room`,
    createdAt: NOW - age,
    updatedAt: NOW - age,
    status: null,
    createdManually: false,
  };
}

const ARTIFACTS = [
  artifact("task-panel-tabs-plan", "Release plan", {
    age: 3_600_000,
    kind: "spec",
    parentId: null,
    layout: "folder",
  }),
  artifact("task-panel-tabs-notes", "Rollout notes", {
    age: 7_200_000,
    kind: "spec",
    parentId: null,
    layout: "folder",
  }),
];

// `?tree=1` nests the task: three levels of artifacts (a spec, its ticket, the
// ticket's sub-item) and a title too long for a row, and two bots that each
// hold a worker, for the drawer's Artifacts and Bots trees.
const WITH_TREE =
  new URLSearchParams(window.location.search).get("tree") === "1";
const TREE_ARTIFACTS = [
  artifact("task-panel-tabs-ticket", "Ship checklist", {
    age: 3_000_000,
    kind: "ticket",
    parentId: "task-panel-tabs-plan",
    layout: "folder",
  }),
  artifact("task-panel-tabs-sub", "Verify the staging build", {
    age: 2_900_000,
    kind: "ticket",
    parentId: "task-panel-tabs-ticket",
    layout: "folder",
  }),
  artifact(
    "task-panel-tabs-long",
    "A very long artifact title that has to be cut well before the row's controls begin",
    { age: 9_000_000, kind: "spec", parentId: null, layout: "folder" },
  ),
];
const WITH_SCROLL_TREE =
  new URLSearchParams(window.location.search).get("scrolltree") === "1";
const SCROLL_TREE_ARTIFACTS = Array.from({ length: 24 }, (_, index) => {
  const id = `task-panel-tabs-scroll-${String(index + 1)}`;
  return artifact(id, `Scrollable artifact ${String(index + 1)}`, {
    age: 10_000_000 + index,
    kind: "ticket",
    parentId: null,
    layout: "folder",
  });
});
const TREE_CHATS = {
  "task-panel-tabs-bot-docs": chatProjection("task-panel-tabs-bot-docs", {
    title: "Docs helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 110_000,
    updatedAt: NOW - 55_000,
  }),
  "task-panel-tabs-worker": chatProjection("task-panel-tabs-worker", {
    title: "Run the migration",
    hostId: HOST_ID,
    userId: OWNER_ID,
    parentId: "task-panel-tabs-bot",
    chatKind: "agent",
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
  }),
  "task-panel-tabs-worker-docs": chatProjection("task-panel-tabs-worker-docs", {
    title: "Write the changelog",
    hostId: HOST_ID,
    userId: OWNER_ID,
    parentId: "task-panel-tabs-bot-docs",
    chatKind: "agent",
    createdAt: NOW - 90_000,
    updatedAt: NOW - 45_000,
  }),
};

// `?thread=1` adds a thread of the bot and an agent the thread started, for the
// Bots search; without it the Threads tab is empty, as its copy specs need.
const WITH_THREAD =
  new URLSearchParams(window.location.search).get("thread") === "1";
// `?many=0` leaves out the archived search-overflow threads.
const WITH_MANY =
  new URLSearchParams(window.location.search).get("many") !== "0";
const MANY_THREAD_CHATS = Object.fromEntries(
  Array.from({ length: MANY_HITS }, (_, index) => {
    const id = `task-panel-tabs-many-${index}`;
    return [
      id,
      chatProjection(id, {
        title: `Many hit ${index}`,
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "thread",
        threadOf: "task-panel-tabs-bot",
        archivedAt: NOW - 10_000,
        createdAt: NOW - 70_000 - index,
        updatedAt: NOW - 60_000 - index,
      }),
    ];
  }),
);
const THREAD_CHATS = {
  ...(WITH_MANY ? MANY_THREAD_CHATS : {}),
  "task-panel-tabs-thread": chatProjection("task-panel-tabs-thread", {
    title:
      new URLSearchParams(window.location.search).get("longThreadTitle") === "1"
        ? "Review thread with a title long enough to truncate in the delete confirmation"
        : "Review thread",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "thread",
    threadOf: "task-panel-tabs-bot",
    createdAt: NOW - 50_000,
    updatedAt: NOW - 40_000,
  }),
  "task-panel-tabs-agent": chatProjection("task-panel-tabs-agent", {
    title: "Release reviewer",
    hostId: HOST_ID,
    userId: OWNER_ID,
    parentId: "task-panel-tabs-thread",
    chatKind: "agent",
    createdAt: NOW - 30_000,
    updatedAt: NOW - 20_000,
  }),
};

// `?archived=1` adds an archived thread of the bot and shows what was archived,
// for the Bots panel's archived thread rows.
const WITH_ARCHIVED =
  new URLSearchParams(window.location.search).get("archived") === "1";
const ARCHIVED_CHATS = {
  "task-panel-tabs-archived-thread": chatProjection(
    "task-panel-tabs-archived-thread",
    {
      title: "Old review thread",
      hostId: HOST_ID,
      userId: OWNER_ID,
      chatKind: "thread",
      threadOf: "task-panel-tabs-bot",
      createdAt: NOW - 45_000,
      updatedAt: NOW - 35_000,
      archivedAt: NOW - 10_000,
    },
  ),
};

// `?conductors=N` adds N bots titled "Conductor 0000", "Conductor 0001", ... for
// a search with hundreds of title matches.
const CONDUCTOR_COUNT = Number(
  new URLSearchParams(window.location.search).get("conductors") ?? "0",
);
const CONDUCTOR_CHATS = Object.fromEntries(
  Array.from({ length: CONDUCTOR_COUNT }, (_, index) => {
    const id = `task-panel-tabs-conductor-${String(index).padStart(4, "0")}`;
    return [
      id,
      chatProjection(id, {
        title: `Conductor ${String(index).padStart(4, "0")}`,
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "bot",
        createdAt: NOW - 200_000 - index,
        updatedAt: NOW - 200_000 - index,
      }),
    ];
  }),
);

const SEEDED_ARTIFACTS = WITH_TREE
  ? [
      ...ARTIFACTS,
      ...TREE_ARTIFACTS,
      ...(WITH_SCROLL_TREE ? SCROLL_TREE_ARTIFACTS : []),
    ]
  : ARTIFACTS;
const SEEDED_CHATS = {
  "task-panel-tabs-bot": chatProjection("task-panel-tabs-bot", {
    title: "Release helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
  }),
  ...(WITH_TREE ? TREE_CHATS : {}),
  ...(WITH_THREAD ? THREAD_CHATS : {}),
  ...(WITH_ARCHIVED ? ARCHIVED_CHATS : {}),
  ...CONDUCTOR_CHATS,
};

// These threads are already published but private. Seed the viewer's list
// before the panel mounts so even the first press sees the same sharing state.
const CLOUD_THREADS = Object.values(SEEDED_CHATS)
  .filter((chat) => chat.chatKind === "thread")
  .map((chat): CloudChatSummaryV17 => ({
    ...cloudRowOwnedBy({
      taskId: EPIC_ID,
      chatId: chat.id,
      ownerUserId: OWNER_ID,
      isOwnedByViewer: true,
      ownerHostId: HOST_ID,
    }),
    chatKind: "thread",
    threadOf: chat.threadOf,
    title: chat.title,
    createdAt: chat.createdAt,
    metadataUpdatedAt: chat.updatedAt,
    isArchived: chat.archivedAt !== null,
    visibility: "private",
    headSha256: "a".repeat(64),
    publishedAt: chat.updatedAt,
    throughRecordSeq: 1,
    publicId: null,
  }));
queryClient.setQueryData(
  cloudChatListQueryKey({
    hostId: HOST_ID,
    taskId: EPIC_ID,
    viewerUserId: OWNER_ID,
  }),
  { chats: CLOUD_THREADS },
);

const TREE_ENTRIES: ReadonlyArray<FixtureTreeEntry> = [
  ...SEEDED_ARTIFACTS.map((entry): FixtureTreeEntry => ({
    id: entry.id,
    parentId: entry.parentId,
    title: entry.title,
    type: entry.kind,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  })),
  ...Object.values(SEEDED_CHATS).map((entry): FixtureTreeEntry => ({
    id: entry.id,
    parentId: entry.parentId,
    title: entry.title,
    type: "chat",
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  })),
];

SESSION.store.setState({
  chatRecordListAuthoritative: true,
  snapshotLoaded: true,
  artifacts: {
    allIds: SEEDED_ARTIFACTS.map((entry) => entry.id),
    byId: Object.fromEntries(
      SEEDED_ARTIFACTS.map((entry) => [entry.id, entry]),
    ),
  },
  chats: {
    allIds: Object.keys(SEEDED_CHATS),
    byId: SEEDED_CHATS,
  },
  tree: fixtureTreeSlice(TREE_ENTRIES),
});

if (WITH_ARCHIVED) {
  useLeftPanelStore
    .getState()
    .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
}

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
// `?font=15` sets the root font to the app's default 15px interface size, in
// which rem-based padding is smaller than at the page's 16px.
const ROOT_FONT_PX = new URLSearchParams(window.location.search).get("font");
if (ROOT_FONT_PX !== null) {
  document.documentElement.style.fontSize = `${ROOT_FONT_PX}px`;
}

const OPENING_VIEW = new URLSearchParams(window.location.search).get("view");
if (OPENING_VIEW !== null) {
  useLeftPanelStore
    .getState()
    .setActivePanelId(
      VIEW_TAB_ID,
      drawerPanelForTaskPanelView(OPENING_VIEW as TaskPanelView),
    );
}
const PAGE_PARAMS = new URLSearchParams(window.location.search);
const OPENING_PANEL = PAGE_PARAMS.get("panel");
if (OPENING_PANEL !== null && isRailPanelId(OPENING_PANEL)) {
  useLeftPanelStore.getState().setActivePanelId(VIEW_TAB_ID, OPENING_PANEL);
}
function setRailOrder(order: ReadonlyArray<string>): void {
  useLayoutStore.setState({
    arrangement: {
      ...useLayoutStore.getState().arrangement,
      rail: railFromPanelIdOrder(order),
    },
  });
}
if (PAGE_PARAMS.get("rail") === "reversed") {
  setRailOrder([...LEFT_PANEL_IDS].reverse());
}
// `?showall=1` shows File Tree too, which the shipped layout leaves off, for
// the rail's twelve panels.
if (PAGE_PARAMS.get("showall") === "1") {
  useLayoutStore.getState().setRegionValues("railFileTree", {
    shown: "shown",
  });
}
// `?lastopen=1` leaves two artifact tiles open on the phone, one on screen and
// the other with no room: the drawer heads its list with that one.
if (PAGE_PARAMS.get("lastopen") === "1") {
  const tile = (artifactId: string, name: string, instanceId: string) => ({
    id: artifactId,
    instanceId,
    type: "spec" as const,
    name,
    hostId: HOST_ID,
  });
  const onScreen = tile("task-panel-tabs-notes", "Rollout notes", "inst-notes");
  const lastOpen = tile("task-panel-tabs-plan", "Release plan", "inst-plan");
  useEpicCanvasStore.setState({
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: {
          kind: "pane",
          id: "pane-A",
          tabInstanceIds: [onScreen.instanceId, lastOpen.instanceId],
          activeTabId: onScreen.instanceId,
          previewTabId: null,
          activationHistory: [onScreen.instanceId],
        },
        activePaneId: "pane-A",
        tilesByInstanceId: {
          [onScreen.instanceId]: onScreen,
          [lastOpen.instanceId]: lastOpen,
        },
        sizesByGroupId: {},
      },
    },
  });
  useEpicCanvasStore.getState().setMobileSecondaryTile(VIEW_TAB_ID, {
    instanceId: lastOpen.instanceId,
    transient: false,
  });
}
if (PAGE_PARAMS.get("rail") === "artifacts-first") {
  const order = [
    "artifacts",
    ...LEFT_PANEL_IDS.filter((id) => id !== "artifacts"),
  ];
  useLayoutStore.setState({
    arrangement: {
      ...useLayoutStore.getState().arrangement,
      rail: railFromPanelIdOrder(order),
    },
  });
}
for (const panelId of (PAGE_PARAMS.get("hide") ?? "").split(",")) {
  if (!isRailPanelId(panelId)) continue;
  useLayoutStore.getState().setRegionValues(railRegionForLeftPanelId(panelId), {
    shown: "hidden",
  });
}
if (PAGE_PARAMS.get("theme") === "dark") {
  useSettingsStore.getState().setTheme("dark");
}
const DRAWER =
  new URLSearchParams(window.location.search).get("drawer") === "1";
const SHEET =
  DRAWER && new URLSearchParams(window.location.search).get("sheet") === "1";

function openedTiles(): ReadonlyArray<string> {
  const tiles: string[] = [];
  for (const canvas of Object.values(
    useEpicCanvasStore.getState().canvasByTabId,
  )) {
    if (canvas === undefined) continue;
    for (const ref of Object.values(canvas.tilesByInstanceId)) {
      if (ref !== undefined) tiles.push(`${ref.type}:${ref.id}`);
    }
  }
  return tiles;
}

function targetTiles(): ReadonlyArray<ActiveTileSnapshot> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
  if (canvas === undefined) return [];
  return Object.entries(canvas.tilesByInstanceId).flatMap(([instanceId, ref]) =>
    ref === undefined
      ? []
      : [{ viewTabId: VIEW_TAB_ID, instanceId, type: ref.type, id: ref.id }],
  );
}

function activeTile(): ActiveTileSnapshot | null {
  const ref = makeSelectActiveTileRef(VIEW_TAB_ID)(
    useEpicCanvasStore.getState(),
  );
  return ref === null
    ? null
    : {
        viewTabId: VIEW_TAB_ID,
        instanceId: ref.instanceId,
        type: ref.type,
        id: ref.id,
      };
}

let closeCount = 0;

export function Panel(): ReactNode {
  const auth = useHostBinding()?.auth ?? null;
  useEffect(() => {
    installHostConnectionRegistrySource({
      directory: {
        findById: (id) => (id === HOST_ID ? mockLocalHostEntry : null),
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    queryClient.setQueryData(
      authQueryKeys.hostOwnership(auth, OWNER_ID, HOST_ID),
      {
        hostId: HOST_ID,
        owner: { kind: "user", id: OWNER_ID },
        kind: "personal",
      },
    );
  }, [auth]);
  // The drawer's own close: the real drawer unmounts its panel, so the fixture
  // does too and leaves a marker the specs can wait on.
  const [drawerOpen, setDrawerOpen] = useState(true);
  const sheetContentRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    window.__taskPanelProbe = {
      ready: true,
      addThreadWorker: () => {
        const worker = {
          ...THREAD_CHATS["task-panel-tabs-agent"],
          id: "late-worker",
          title: "Second reviewer",
        };
        SESSION.store.setState({
          chats: {
            allIds: [...Object.keys(SEEDED_CHATS), worker.id],
            byId: { ...SEEDED_CHATS, [worker.id]: worker },
          },
          tree: fixtureTreeSlice([
            ...TREE_ENTRIES,
            { ...worker, type: "chat" },
          ]),
        });
      },
      reverseRail: () => {
        setRailOrder([...LEFT_PANEL_IDS].reverse());
      },
      showPanel: (panelId) => {
        if (isRailPanelId(panelId)) {
          useLeftPanelStore.getState().setActivePanelId(VIEW_TAB_ID, panelId);
        }
      },
      closeCount: () => closeCount,
      reopenDrawer: () => {
        setDrawerOpen(true);
      },
      openedTiles,
      targetTiles,
      activeTile,
      viewTabId: () => VIEW_TAB_ID,
    };
    return () => {
      window.__taskPanelProbe = undefined;
    };
  }, []);
  const panel = (
    <ColumnEdgeContext.Provider value={DRAWER ? null : "left"}>
      <SidebarProvider defaultOpen className="h-full min-h-0 w-full flex-col">
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <TaskPanel epicId={EPIC_ID} tabId={VIEW_TAB_ID} />
        </SnapshotLoadingProvider>
      </SidebarProvider>
    </ColumnEdgeContext.Provider>
  );
  if (!DRAWER) {
    return (
      <div
        data-testid="task-panel-column"
        className="flex h-full w-[260px] flex-col overflow-hidden border-e bg-background"
      >
        {panel}
      </div>
    );
  }
  if (!drawerOpen) return <div data-testid="task-panel-drawer-closed" />;
  if (SHEET) {
    return (
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent
          side="right"
          showCloseButton={false}
          className="gap-0 pb-safe-bottom data-[side=right]:w-[87%]"
          data-testid="mobile-task-panel-drawer"
          data-mobile-shell-touch-scope=""
          ref={sheetContentRef}
          onOpenAutoFocus={(event) => {
            const content = sheetContentRef.current;
            if (content === null) return;
            event.preventDefault();
            content.focus({ preventScroll: true });
          }}
        >
          <SheetTitle className="sr-only">In this task</SheetTitle>
          <TaskPanelDrawerContext
            value={() => {
              closeCount += 1;
              setDrawerOpen(false);
            }}
          >
            {panel}
          </TaskPanelDrawerContext>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <div
      data-testid="task-panel-column"
      data-mobile-shell-touch-scope=""
      className="flex h-full w-[87%] flex-col overflow-hidden bg-background pb-safe-bottom"
    >
      <TaskPanelDrawerContext
        value={() => {
          closeCount += 1;
          setDrawerOpen(false);
        }}
      >
        {panel}
      </TaskPanelDrawerContext>
    </div>
  );
}

export function TabsFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicSessionHostClientContext value={SESSION_HOST_CLIENT}>
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <BrowserSessionsProvider epicId={EPIC_ID}>
                <div className="h-safe-dvh w-full bg-canvas text-canvas-foreground">
                  <Panel />
                </div>
              </BrowserSessionsProvider>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <TabsFixture />);
