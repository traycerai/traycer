import { Suspense, use, useEffect, useState, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { BrowserCatalogContext } from "@/components/epic-canvas/renderers/browser-catalog-context";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { revealChatInTaskPanel } from "@/components/task-bots/task-panel/task-panel-reveal";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { TabStripContextMenu } from "@/components/epic-canvas/canvas/tab-strip-context-menu";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { useChatTreeViewStore } from "@/stores/epics/chat-tree-view-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { CHAT_ARCHIVE_VISIBILITY } from "@/stores/epics/left-panel-persisted";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { applyRail, currentLayoutArrangement } from "@/lib/layout/rail-view";
import { stackRailPanels } from "@/lib/layout/layout-arrangement";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE WORKERS PANEL, in real Chrome: the real `EpicSidebarColumn` on its
 * Workers (chats) panel over a task of two bots. "Release helper" has workers
 * four levels deep under it and under a thread, some working and one waiting
 * on an approval; "Docs writer" has two working workers. The agent-activity
 * store is seeded as a host's state frame leaves it, and the host answers the
 * indicator read with the approval. `window.__workersPanelProbe` brings a chat
 * to the front of the canvas, folds a row and reports readiness.
 */
interface WorkersPanelProbe {
  readonly ready: true;
  readonly front: (chatId: string) => void;
  readonly fold: (chatId: string) => void;
  readonly unfold: (chatId: string) => void;
  readonly width: (px: number) => void;
  readonly reveal: (chatId: string) => void;
  readonly hideBots: () => void;
  readonly suspend: () => void;
  readonly resume: () => void;
  readonly activePanel: () => string | null;
}

declare global {
  interface Window {
    __workersPanelProbe?: WorkersPanelProbe;
  }
}

const EPIC_ID = "workers-panel-epic";
const HOST_ID = "workers-panel-host";
const NOW = Date.now();
const STACKED =
  new URLSearchParams(window.location.search).get("stacked") === "1";
const NO_FAILURES =
  new URLSearchParams(window.location.search).get("no-failures") === "1";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
// The host serves the legacy terminal list: its rows rename through
// `terminal.rename`.
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 6 },
  // Archived rows are hidden only where the host can archive.
  "epic.setChatArchived": { major: 1, minor: 1 },
  "epic.listCloudChats": { major: 1, minor: 3 },
});
const TERMINAL_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "terminal.list": () => ({
    sessions: [
      {
        sessionId: "task-column-terminal",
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

const NEEDS_YOU_CHAT = "wp-anchor-check";

const INDICATOR_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "host.notifications.indicatorState": () => ({
    epics: {},
    chats: {
      [NEEDS_YOU_CHAT]: {
        pendingApproval: true,
        pendingInterview: false,
        pendingFork: false,
        unreadFailure: false,
        unreadDone: false,
        unreadCount: 1,
      },
    },
    complete: true,
    copyDelta: null,
  }),
};

// The approval the anchor check waits on, as a provider above the column
// would hand it down.
const APPROVAL_ANSWER = {
  epics: {},
  chats: {
    [NEEDS_YOU_CHAT]: {
      pendingApproval: true,
      pendingInterview: false,
      pendingFork: false,
      unreadFailure: false,
      unreadDone: false,
      unreadCount: 1,
    },
    ...(NO_FAILURES
      ? {}
      : {
          "wp-glossary": {
            pendingApproval: false,
            pendingInterview: false,
            pendingFork: false,
            unreadFailure: true,
            unreadDone: false,
            unreadCount: 1,
          },
        }),
  },
};
const INDICATORS = createNotificationIndicatorsStore({
  ...APPROVAL_ANSWER,
  byOriginHostId: { [HOST_ID]: APPROVAL_ANSWER },
});

// `?teammate=1` lists a teammate's chat that shares the archived chat's id, as
// a fork does: a live bot of its own, created at the same time and updated
// later, so it sorts first in the tree.
const TEAMMATE =
  new URLSearchParams(window.location.search).get("teammate") === "1";
const TEAMMATE_ROW: CloudChatSummaryV13 = {
  identity: {
    taskId: EPIC_ID,
    chatId: "wp-old-sweep",
    ownerUserId: "teammate-user",
  },
  ownerHostId: "teammate-host",
  createdAt: NOW - 3_600_000 + 4500,
  visibility: "task",
  title: "Team fork",
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: NOW,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: false,
  chatKind: "bot",
};
if (TEAMMATE) {
  // The cloud list is read only for a signed-in viewer.
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "viewer-user",
      userName: "Viewer",
      email: "viewer@example.com",
    },
    contextMetadata: { userId: "viewer-user", username: "Viewer" },
  });
}
// `?cloud=hold` answers the list only once `__cloudListProbe.release` is
// called; `?cloud=fail` fails its first answer and answers the teammate's row
// from the next read on (`__cloudListProbe.refetch` asks again).
const CLOUD_MODE = new URLSearchParams(window.location.search).get("cloud");
let releaseCloudList: () => void = () => undefined;
const cloudListHeld = new Promise<void>((resolve) => {
  releaseCloudList = resolve;
});
let cloudListReads = 0;
const CLOUD_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "epic.listCloudChats": () => {
    cloudListReads += 1;
    const answer = { chats: TEAMMATE ? [TEAMMATE_ROW] : [] };
    if (CLOUD_MODE === "hold") return cloudListHeld.then(() => answer);
    if (CLOUD_MODE === "fail" && cloudListReads === 1) {
      return Promise.reject(new Error("the computer did not answer"));
    }
    return Promise.resolve(answer);
  },
};

interface CloudListProbe {
  readonly release: () => void;
  readonly refetch: () => void;
  readonly hideTree: (hidden: boolean) => void;
}

declare global {
  interface Window {
    __cloudListProbe?: CloudListProbe;
  }
}

window.__cloudListProbe = {
  release: releaseCloudList,
  refetch: () => {
    void queryClient.invalidateQueries();
  },
  // A hidden tab hides the whole column, scroller included, so the tree has
  // no layout and a reveal waits; showing it again gives the tree its layout.
  hideTree: (hidden) => {
    const column = document.querySelector(
      '[data-testid="epic-sidebar-column"]',
    );
    if (column instanceof HTMLElement) {
      column.style.display = hidden ? "none" : "";
    }
  },
};

const SESSION_HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "task-column-session",
  bearerToken: "tok-1",
  handlers: { ...TERMINAL_HANDLERS, ...INDICATOR_HANDLERS, ...CLOUD_HANDLERS },
});

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-column",
  extra: { ...TERMINAL_HANDLERS, ...INDICATOR_HANDLERS, ...CLOUD_HANDLERS },
});

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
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
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

function artifact(id: string, title: string, age: number): ArtifactProjection {
  return {
    id,
    kind: "spec",
    title,
    layout: "file",
    folderName: id,
    parentId: null,
    artifactRoomId: `${id}-room`,
    createdAt: NOW - age,
    updatedAt: NOW - age,
    status: null,
    createdManually: false,
  };
}

const ARTIFACTS = [
  artifact("task-column-plan", "Release plan", 3_600_000),
  artifact("task-column-notes", "Rollout notes", 7_200_000),
  // Nested under the plan, so the tree has a second level.
  {
    ...artifact("task-column-appendix", "Rollback appendix", 3_000_000),
    parentId: "task-column-plan",
  },
  // A skill: its file sits at `skills/<name>/SKILL.md`, which Skills lists and
  // Artifacts leaves out.
  {
    ...artifact("task-column-skill", "SKILL.md", 10_800_000),
    relativePath: "skills/greeter/SKILL.md",
  },
];

/** A chat of the fixture task, `age` ms after the task began. */
function chat(input: {
  readonly id: string;
  readonly title: string;
  readonly kind: "bot" | "thread" | "agent";
  readonly parentId: string | null;
  readonly age: number;
}) {
  return chatProjection(input.id, {
    title: input.title,
    hostId: HOST_ID,
    // No owner user: the fixture lists no computers, so an owned row would
    // draw the offline lock of a chat whose computer is away.
    userId: null,
    chatKind: input.kind,
    parentId: input.parentId,
    createdAt: NOW - 3_600_000 + input.age,
    updatedAt: NOW - input.age * 10,
  });
}

const BASE_CHATS = [
  chat({
    id: "wp-release-bot",
    title: "Release helper",
    kind: "bot",
    parentId: null,
    age: 1000,
  }),
  chat({
    id: "wp-reviewer",
    title: "Release reviewer",
    kind: "agent",
    parentId: "wp-release-bot",
    age: 2000,
  }),
  chat({
    id: "wp-changelog",
    title: "Changelog checker",
    kind: "agent",
    parentId: "wp-reviewer",
    age: 3000,
  }),
  chat({
    id: "wp-links",
    title: "Link validator for every page the release notes mention",
    kind: "agent",
    parentId: "wp-changelog",
    age: 4000,
  }),
  chat({
    id: NEEDS_YOU_CHAT,
    title: "Anchor slug check",
    kind: "agent",
    parentId: "wp-links",
    age: 5000,
  }),
  chat({
    id: "wp-migration",
    title: "Migration planner",
    kind: "agent",
    parentId: "wp-release-bot",
    age: 6000,
  }),
  chat({
    id: "wp-deps",
    title: "Dependency audit",
    kind: "agent",
    parentId: "wp-release-bot",
    age: 7000,
  }),
  chat({
    id: "wp-thread",
    title: "Rollout timing question",
    kind: "thread",
    parentId: "wp-release-bot",
    age: 8000,
  }),
  chat({
    id: "wp-rehearsal",
    title: "Rollback rehearsal",
    kind: "agent",
    parentId: "wp-thread",
    age: 9000,
  }),
  chat({
    id: "wp-docs-bot",
    title: "Docs writer",
    kind: "bot",
    parentId: null,
    age: 500,
  }),
  chat({
    id: "wp-api-ref",
    title: "API reference pass",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 1500,
  }),
  chat({
    id: "wp-screens",
    title: "Screenshot refresh",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 2500,
  }),
  chat({
    id: "wp-glossary",
    title: "Glossary tidy",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 3500,
  }),
];

// `?long=1` gives the first bot 120 more workers and the second one a last
// worker far below them, for a reveal that has to scroll.
const LONG = new URLSearchParams(window.location.search).get("long") === "1";
const STACKED_BOTS = Array.from({ length: 120 }, (_, index) => {
  const botId = `wp-stack-bot-${String(index).padStart(3, "0")}`;
  return [
    chat({
      id: botId,
      title: `Stacked bot ${String(index).padStart(3, "0")}`,
      kind: "bot",
      parentId: null,
      age: 20_000 + index * 1_000,
    }),
    chat({
      id: `wp-stack-agent-${String(index).padStart(3, "0")}`,
      title: `Stacked worker ${String(index).padStart(3, "0")}`,
      kind: "agent",
      parentId: botId,
      age: 20_500 + index * 1_000,
    }),
  ];
}).flat();
// `?archived=1` adds an archived worker and its tab menu.
const ARCHIVED =
  new URLSearchParams(window.location.search).get("archived") === "1";
const ARCHIVED_CHAT_ID = "wp-old-sweep";
const ARCHIVED_CHAT_TITLE = "Old screenshot sweep";
const ARCHIVED_CHATS = ARCHIVED
  ? [
      {
        ...chat({
          id: ARCHIVED_CHAT_ID,
          title: ARCHIVED_CHAT_TITLE,
          kind: "agent",
          parentId: "wp-docs-bot",
          age: 4500,
        }),
        archivedAt: NOW - 86_400_000,
      },
    ]
  : [];
const LONG_CHATS =
  LONG && !STACKED
    ? [
        ...Array.from({ length: 120 }, (_, index) =>
          chat({
            id: `wp-extra-${String(index)}`,
            title: `Extra worker ${String(index)}`,
            kind: "agent",
            parentId: "wp-release-bot",
            age: 20_000 + index * 10,
          }),
        ),
        chat({
          id: "wp-late",
          title: "Late worker",
          kind: "agent",
          parentId: "wp-docs-bot",
          age: 99_000,
        }),
      ]
    : [];
const CHATS = [
  ...BASE_CHATS,
  ...LONG_CHATS,
  ...(STACKED ? STACKED_BOTS : []),
  ...ARCHIVED_CHATS,
];

const WORKING = new Set([
  "wp-changelog",
  "wp-links",
  "wp-deps",
  "wp-api-ref",
  "wp-screens",
  ...(STACKED
    ? Array.from(
        { length: 120 },
        (_, index) => `wp-stack-agent-${String(index).padStart(3, "0")}`,
      )
    : []),
]);

useAgentActivityStore.setState((state) => {
  const next = new Map(state.byHost);
  next.set(HOST_ID, {
    servedBy: null,
    connectionStatus: "open",
    cloudSyncStatus: null,
    byEpic: new Map([
      [EPIC_ID, { working: WORKING, turn: WORKING, doing: new Map() }],
    ]),
    stateFrameSeenThisEpoch: true,
    settled: true,
  });
  return { byHost: next };
});

interface TreeEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly title: string;
  readonly type: "chat" | "spec";
  readonly createdAt: number;
  readonly updatedAt: number;
}

// The Artifacts and Agents panels' trees read the tree index, which the
// projector derives from the task's documents: the plain artifacts and the
// chats, each under its parent.
const TREE_ENTRIES: ReadonlyArray<TreeEntry> = [
  ...ARTIFACTS.filter((entry) => entry.relativePath === undefined).map(
    (entry): TreeEntry => ({
      id: entry.id,
      parentId: entry.parentId,
      title: entry.title,
      type: "spec",
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    }),
  ),
  ...CHATS.map((chat): TreeEntry => ({
    id: chat.id,
    parentId: chat.parentId,
    title: chat.title,
    type: "chat",
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
  })),
];

function childIdsOf(parentId: string | null): ReadonlyArray<string> {
  return TREE_ENTRIES.filter((entry) => entry.parentId === parentId).map(
    (entry) => entry.id,
  );
}

SESSION.store.setState({
  tree: {
    rootIds: childIdsOf(null),
    childrenByParent: Object.fromEntries(
      TREE_ENTRIES.filter((entry) => childIdsOf(entry.id).length > 0).map(
        (entry) => [entry.id, childIdsOf(entry.id)],
      ),
    ),
    nodeById: Object.fromEntries(
      TREE_ENTRIES.map((entry) => [entry.id, { ...entry, status: null }]),
    ),
  },
  artifacts: {
    allIds: ARTIFACTS.map((entry) => entry.id),
    byId: Object.fromEntries(ARTIFACTS.map((entry) => [entry.id, entry])),
  },
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
});

// One open browser, so the Browsers panel has something to search: the header's
// search button waits for a row.
const BROWSER_SESSIONS: BrowserSessionsState = {
  hostId: HOST_ID,
  lifecycle: "live",
  inventoryReady: false,
  canMaterializeElectron: false,
  remoteDesktopAcceptance: null,
  remoteDesktopPlacementPending: false,
  reopenTabHere: null,
  openTabOnWindow: () => Promise.reject(new Error("not used")),
  prepareOpenTabOnWindow: () => {
    throw new Error("not used");
  },
  connectionGeneration: 0,
  items: [],
  viewports: {},
  setViewport: () => Promise.reject(new Error("not used")),
  reportViewport: () => undefined,
  errorMessage: null,
  retry: () => undefined,
  openTab: () => Promise.reject(new Error("not used")),
  prepareOpenTab: () => {
    throw new Error("not used");
  },
  closeTab: () => Promise.reject(new Error("not used")),
  attachTab: () => Promise.reject(new Error("not used")),
  moveTab: () => Promise.reject(new Error("not used")),
};

const BROWSER_CATALOG = {
  status: "ready" as const,
  scope: "cloud" as const,
  records: [
    {
      epicId: EPIC_ID,
      hostId: HOST_ID,
      sessionId: "task-column-browser-session",
      inventoryRevision: 1,
      lastActivityAt: 1,
      tabs: [
        {
          tabId: "task-column-docs",
          title: "Docs",
          url: "https://docs.example.com",
        },
      ],
    },
  ],
  refetch: () => undefined,
};

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
// The header's chip and title read the task's tab from the strip's own store.
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
if (STACKED) {
  applyRail(
    stackRailPanels(currentLayoutArrangement(), "chats", "bots", "stack").rail,
  );
  useLeftPanelStore.setState({
    activePanelIdByTabId: { [VIEW_TAB_ID]: "bots" },
    mainCollapsedByTabId: { [VIEW_TAB_ID]: false },
    panelSectionCollapsedByPanelId: { bots: false, chats: false },
  });
}

const SUSPENDED = new Promise<never>(() => {});

function SuspendColumn(props: { readonly active: boolean }): null {
  if (props.active) use(SUSPENDED);
  return null;
}

function bringToFront(chatId: string): void {
  const chatRecord = CHATS.find((entry) => entry.id === chatId);
  if (chatRecord === undefined) return;
  const instanceId = `front-${chatId}`;
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [VIEW_TAB_ID]: {
        root: {
          kind: "pane",
          id: "workers-panel-pane",
          tabInstanceIds: [instanceId],
          activeTabId: instanceId,
          previewTabId: null,
          activationHistory: [instanceId],
        },
        activePaneId: "workers-panel-pane",
        tilesByInstanceId: {
          [instanceId]: {
            id: chatId,
            instanceId,
            type: "chat",
            name: chatRecord.title,
            hostId: HOST_ID,
          },
        },
        sizesByGroupId: {},
      },
    },
  }));
}

if (ARCHIVED) {
  // The archived chat's tab is open, as the tab menu's chat is, with another
  // bot picked and Working on: its row is out of the tree until the reveal.
  bringToFront(ARCHIVED_CHAT_ID);
  useChatTreeViewStore.getState().pickBot(VIEW_TAB_ID, "wp-release-bot");
  useChatTreeViewStore.getState().setWorking(VIEW_TAB_ID, true);
  // `?archive=all` shows archived rows without a reveal.
  if (new URLSearchParams(window.location.search).get("archive") === "all") {
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
  }
}

function ArchivedChatTab(): ReactNode {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid="archived-chat-tab"
          className="m-4 inline-block rounded-md border border-border px-3 py-1.5 text-sm"
        >
          {ARCHIVED_CHAT_TITLE}
        </div>
      </ContextMenuTrigger>
      <TabStripContextMenu
        groupId="workers-panel-pane"
        tabId={`front-${ARCHIVED_CHAT_ID}`}
        canCloseRight={false}
        onClose={() => undefined}
        onCloseOthers={() => undefined}
        onCloseRight={() => undefined}
        onCloseAll={() => undefined}
        onSplit={() => undefined}
        onRevealInSidebar={() => {
          revealChatInTaskPanel(SESSION, VIEW_TAB_ID, ARCHIVED_CHAT_ID);
        }}
        revealRow={{ kind: "chat", id: ARCHIVED_CHAT_ID, published: false }}
        onCopyFilePath={null}
        onRename={() => undefined}
        canRename={false}
        onEditTitle={null}
        onOpenUsage={null}
        chatRouting={null}
      />
    </ContextMenu>
  );
}

export function Column(): ReactNode {
  const [suspended, setSuspended] = useState(false);
  useEffect(() => {
    window.__workersPanelProbe = {
      ready: true,
      reveal: (chatId) => {
        revealChatInTaskPanel(SESSION, VIEW_TAB_ID, chatId);
      },
      hideBots: () => {
        useLayoutStore
          .getState()
          .setRegionValues("railBots", { shown: "hidden" });
      },
      suspend: () => setSuspended(true),
      resume: () => setSuspended(false),
      activePanel: () =>
        useLeftPanelStore.getState().activePanelIdByTabId[VIEW_TAB_ID] ?? null,
      front: bringToFront,
      width: (px) => {
        useLeftPanelStore.getState().setSidebarWidthPx(px);
      },
      unfold: (chatId) => {
        useEpicSidebarExpansionStore
          .getState()
          .expand(VIEW_TAB_ID, "chats", chatId);
      },
      fold: (chatId) => {
        useEpicSidebarExpansionStore
          .getState()
          .collapse(VIEW_TAB_ID, "chats", chatId);
      },
    };
    return () => {
      window.__workersPanelProbe = undefined;
    };
  }, []);
  return (
    <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
      <RootDndProvider>
        <Suspense fallback={<div data-testid="suspended-column">Loading</div>}>
          <SuspendColumn active={suspended} />
          <EpicSidebarColumn epicId={EPIC_ID} tabId={VIEW_TAB_ID} side="left" />
        </Suspense>
        <main data-testid="workers-panel-main" className="min-w-0 flex-1">
          {ARCHIVED ? <ArchivedChatTab /> : null}
        </main>
      </RootDndProvider>
    </div>
  );
}

export function ColumnFixture(): ReactNode {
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
                <BrowserCatalogContext.Provider value={BROWSER_CATALOG}>
                  <BrowserSessionsContext.Provider value={BROWSER_SESSIONS}>
                    <NotificationIndicatorsContext value={INDICATORS}>
                      <Column />
                    </NotificationIndicatorsContext>
                  </BrowserSessionsContext.Provider>
                </BrowserCatalogContext.Provider>
              </BrowserSessionsProvider>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <ColumnFixture />);
