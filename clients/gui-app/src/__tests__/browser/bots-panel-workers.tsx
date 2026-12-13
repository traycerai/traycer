import { useEffect, type ReactNode } from "react";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { SidebarProvider } from "@/components/ui/sidebar";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { TaskPanel } from "@/components/task-bots/task-panel/task-panel";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import { CHAT_ARCHIVE_VISIBILITY } from "@/stores/epics/left-panel-store";
import { QueryClient } from "@tanstack/react-query";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import * as Y from "yjs";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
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
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { TabStripContextMenu } from "@/components/epic-canvas/canvas/tab-strip-context-menu";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { revealChatInTaskPanel } from "@/components/task-bots/task-panel/task-panel-reveal";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useTabsStore } from "@/stores/tabs/store";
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
import { useAuthStore } from "@/stores/auth/auth-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE BOTS PANEL WITH WORKERS, in real Chrome: the real `EpicSidebarColumn` on
 * its Bots panel (`?drawer=1`: the real `TaskPanel` in the phone's drawer)
 * over a task of two bots. "Release helper" has workers three levels deep
 * under it and under two threads (one the person started, one another person
 * did), one worker waiting on an approval; "Docs writer" has workers three
 * levels deep too. Some workers and a thread are archived, and archived bots
 * hold two workers and none. The agent-activity store is seeded as a host's
 * state frame leaves it. `window.__botsPanelProbe` sets the panel's filter and
 * which workers have an unread failure.
 *
 * `?tab=<chatId>` adds a tab-like trigger in the main area, whose context
 * menu is the real tab menu for that chat. `?teammate=1` lists a teammate's
 * worker that shares that chat's id, as a fork does, and `?cloud=hold|fail`
 * holds or fails the cloud list's first answer (`__cloudListProbe`).
 * `?teammate=search` lists a teammate's bot with a worker under it.
 */
interface BotsPanelProbe {
  readonly ready: true;
  readonly view: (showWorkers: boolean, archived: boolean) => void;
  readonly failed: (chatIds: ReadonlyArray<string>) => void;
  /** The task's "Reveal in Sidebar" for a chat, which is open as a tile. */
  readonly reveal: (chatId: string) => void;
  /** The chats open as tiles on the task's canvas. */
  readonly openedChatIds: () => ReadonlyArray<string>;
  /** Switches the Threads panel off in the layout, as the person can. */
  readonly threadsOff: () => void;
  /** Whether a reveal request is still waiting to be served. */
  readonly revealPending: () => boolean;
}

declare global {
  interface Window {
    __botsPanelProbe?: BotsPanelProbe;
  }
}

useSettingsStore.getState().setTheme("dark");
const EPIC_ID = "workers-panel-epic";
const HOST_ID = "workers-panel-host";
const NOW = Date.now();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
// The host serves the legacy terminal list: its rows rename through
// `terminal.rename`.
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 6 },
  "epic.setChatArchived": { major: 1, minor: 0 },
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
const SEARCH = new URLSearchParams(window.location.search);
/** `?tab=<chatId>`: the chat whose tab menu the main area offers. */
const TAB_CHAT_ID = SEARCH.get("tab");
/** `?teammate=1` | `?teammate=search`: a teammate's rows in the cloud list. */
const TEAMMATE = SEARCH.get("teammate");

/** The workers with an unread failure; the probe changes it. */
let failedChatIds: ReadonlySet<string> = new Set(["wp-glossary"]);

function indicatorAnswer() {
  const flags = (chatId: string) => ({
    pendingApproval: chatId === NEEDS_YOU_CHAT,
    pendingInterview: false,
    pendingFork: false,
    unreadFailure: failedChatIds.has(chatId),
    unreadDone: false,
    unreadCount: 1,
  });
  return {
    epics: {},
    chats: Object.fromEntries(
      [NEEDS_YOU_CHAT, ...failedChatIds].map((chatId) => [
        chatId,
        flags(chatId),
      ]),
    ),
  };
}

const INDICATOR_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "host.notifications.indicatorState": () => ({
    ...indicatorAnswer(),
    complete: true,
    copyDelta: null,
  }),
};

function indicatorState() {
  const answer = indicatorAnswer();
  return { ...answer, byOriginHostId: { [HOST_ID]: answer } };
}
const INDICATORS = createNotificationIndicatorsStore(indicatorState());

function cloudRow(
  chatId: string,
  title: string,
  kind: "bot" | "agent",
  parentChatId: string | null,
): CloudChatSummaryV13 {
  return {
    identity: {
      taskId: EPIC_ID,
      chatId,
      ownerUserId: "teammate-user",
    },
    ownerHostId: "teammate-host",
    createdAt: NOW - 3_600_000 + 4500,
    visibility: "task",
    title,
    isTitleEditedByUser: false,
    parentChatId,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: NOW,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    chatKind: kind,
  };
}

// A teammate's rows. `?teammate=1`: a worker that shares the tab chat's id, as
// a fork does, so it sorts above it under no bot. `?teammate=search`: a bot
// with a worker under it.
function teammateRows(): ReadonlyArray<CloudChatSummaryV13> {
  if (TEAMMATE === "1" && TAB_CHAT_ID !== null) {
    return [cloudRow(TAB_CHAT_ID, "Team fork", "agent", null)];
  }
  if (TEAMMATE === "search") {
    return [
      cloudRow("wp-their-bot", "Dana's helper", "bot", null),
      cloudRow("wp-their-worker", "Pelican fixer", "agent", "wp-their-bot"),
    ];
  }
  return [];
}
const TEAMMATE_ROWS = teammateRows();
if (TEAMMATE !== null) {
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
// called; `?cloud=fail` fails its first answer and answers the teammate's rows
// from the next read on (`__cloudListProbe.refetch` asks again).
const CLOUD_MODE = SEARCH.get("cloud");
let releaseCloudList: () => void = () => undefined;
const cloudListHeld = new Promise<void>((resolve) => {
  releaseCloudList = resolve;
});
let cloudListReads = 0;
const CLOUD_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "epic.listCloudChats": () => {
    cloudListReads += 1;
    const answer = { chats: [...TEAMMATE_ROWS] };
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
  extra: { ...TERMINAL_HANDLERS, ...INDICATOR_HANDLERS },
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

// A thread row is the person's once someone is signed in. The chats name no
// owner and no starter, so each counts as theirs through the viewer owning it.
useAuthStore.setState({
  profile: {
    userId: "bots-panel-viewer",
    userName: "Person",
    email: "person@example.com",
  },
});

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

function runSettings(harnessId: "claude" | "codex"): ChatRunSettings {
  return {
    ultracode: false,
    harnessId,
    model: "fixture-model",
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
}

/** A chat of the fixture task, `age` ms after the task began. */
function chat(input: {
  readonly id: string;
  readonly title: string;
  readonly kind: "bot" | "thread" | "agent";
  readonly parentId: string | null;
  readonly age: number;
  readonly archived?: boolean;
  /** The harness that runs the chat; none when absent. */
  readonly harness?: "claude" | "codex";
  /** Whether the person started the chat: false for another person's. */
  readonly mine?: boolean;
}) {
  return chatProjection(input.id, {
    ownedByViewer: input.mine ?? true,
    archivedAt: input.archived === true ? NOW - input.age : null,
    title: input.title,
    hostId: HOST_ID,
    // No owner user: the fixture lists no computers, so an owned row would
    // draw the offline lock of a chat whose computer is away.
    userId: null,
    chatKind: input.kind,
    threadOf:
      input.kind === "thread" ? (input.parentId ?? undefined) : undefined,
    settings: input.harness === undefined ? null : runSettings(input.harness),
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
    harness: "claude",
    title: "Release reviewer",
    kind: "agent",
    parentId: "wp-release-bot",
    age: 2000,
  }),
  chat({
    id: "wp-changelog",
    harness: "codex",
    title: "Changelog checker",
    kind: "agent",
    parentId: "wp-reviewer",
    age: 3000,
  }),
  chat({
    id: "wp-links",
    harness: "claude",
    title: "Link validator for every page the release notes mention",
    kind: "agent",
    parentId: "wp-changelog",
    age: 4000,
  }),
  chat({
    id: NEEDS_YOU_CHAT,
    harness: "codex",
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
    harness: "claude",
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
    id: "wp-thread-other",
    title: "Vendor sign-off question",
    kind: "thread",
    parentId: "wp-release-bot",
    mine: false,
    age: 8500,
  }),
  chat({
    id: "wp-rehearsal",
    harness: "codex",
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
    harness: "claude",
    title: "API reference pass",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 1500,
  }),
  chat({
    id: "wp-api-examples",
    harness: "codex",
    title: "Example snippets",
    kind: "agent",
    parentId: "wp-api-ref",
    age: 1600,
  }),
  chat({
    id: "wp-api-lint",
    title: "Snippet linter",
    kind: "agent",
    parentId: "wp-api-examples",
    age: 1700,
  }),
  chat({
    id: "wp-screens",
    harness: "claude",
    title: "Screenshot refresh",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 2500,
  }),
  chat({
    id: "wp-glossary",
    harness: "codex",
    title: "Glossary tidy",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 3500,
  }),
  chat({
    id: "wp-old-notes",
    title: "Release notes first draft",
    kind: "agent",
    parentId: "wp-release-bot",
    age: 9500,
    archived: true,
  }),
  chat({
    id: "wp-old-glossary",
    title: "Old glossary import",
    kind: "agent",
    parentId: "wp-docs-bot",
    age: 4500,
    archived: true,
  }),
  chat({
    id: "wp-arch-thread",
    title: "Old rollout thread",
    kind: "thread",
    parentId: "wp-release-bot",
    age: 9600,
    archived: true,
  }),
  chat({
    id: "wp-arch-empty",
    title: "Retired helper",
    kind: "bot",
    parentId: null,
    age: 150,
    archived: true,
  }),
  chat({
    id: "wp-triage-bot",
    title: "Triage helper",
    kind: "bot",
    parentId: null,
    age: 200,
    archived: true,
  }),
  chat({
    id: "wp-triage-a",
    title: "Issue labeler",
    kind: "agent",
    parentId: "wp-triage-bot",
    age: 300,
    archived: true,
  }),
  chat({
    id: "wp-triage-b",
    title: "Duplicate finder",
    kind: "agent",
    parentId: "wp-triage-a",
    age: 400,
    archived: true,
  }),
];

const CHATS = BASE_CHATS;

const WORKING = new Set([
  "wp-changelog",
  "wp-deps",
  "wp-api-ref",
  "wp-screens",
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

const DRAWER =
  new URLSearchParams(window.location.search).get("drawer") === "1";
useLeftPanelStore.getState().setActivePanelIdAndExpand(VIEW_TAB_ID, "bots");
// `?archive=all` shows archived rows without a reveal.
if (SEARCH.get("archive") === "all") {
  useLeftPanelStore
    .getState()
    .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);
}
if (!DRAWER)
  useLeftPanelStore.getState().togglePanelSectionCollapsed("artifacts");
for (const id of [
  "wp-reviewer",
  "wp-changelog",
  "wp-links",
  "wp-api-ref",
  "wp-api-examples",
  "wp-triage-a",
]) {
  useEpicSidebarExpansionStore.getState().expand(VIEW_TAB_ID, "chats", id);
}

/**
 * Opens the chat as the front tile of the task, as the tab whose menu offers
 * Reveal in Sidebar is: an open chat's row stays in the tree under any archive
 * view.
 */
function openAsTile(chatId: string): void {
  const chatRecord = CHATS.find((entry) => entry.id === chatId);
  if (chatRecord === undefined) return;
  const instanceId = `front-${chatId}`;
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [VIEW_TAB_ID]: {
        root: {
          kind: "pane",
          id: "bots-panel-pane",
          tabInstanceIds: [instanceId],
          activeTabId: instanceId,
          previewTabId: null,
          activationHistory: [instanceId],
        },
        activePaneId: "bots-panel-pane",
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
if (TAB_CHAT_ID !== null) openAsTile(TAB_CHAT_ID);

const TAB_CHAT_TITLE =
  CHATS.find((entry) => entry.id === TAB_CHAT_ID)?.title ?? "";

/** The chat's tab, as the tab menu's chat is: its context menu is the real one. */
function ChatTab(): ReactNode {
  if (TAB_CHAT_ID === null) return null;
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid="archived-chat-tab"
          className="m-4 inline-block rounded-md border border-border px-3 py-1.5 text-sm"
        >
          {TAB_CHAT_TITLE}
        </div>
      </ContextMenuTrigger>
      <TabStripContextMenu
        groupId="bots-panel-pane"
        tabId={`front-${TAB_CHAT_ID}`}
        canCloseRight={false}
        onClose={() => undefined}
        onCloseOthers={() => undefined}
        onCloseRight={() => undefined}
        onCloseAll={() => undefined}
        onSplit={() => undefined}
        onRevealInSidebar={() => {
          revealChatInTaskPanel(SESSION, VIEW_TAB_ID, TAB_CHAT_ID);
        }}
        revealRow={{ kind: "chat", id: TAB_CHAT_ID, published: false }}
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
  useEffect(() => {
    window.__botsPanelProbe = {
      ready: true,
      view: (showWorkers, archived) => {
        useLeftPanelStore
          .getState()
          .setBotsWorkersView(EPIC_ID, { showWorkers, workingOnly: false });
        useLeftPanelStore
          .getState()
          .setChatArchiveVisibility(
            EPIC_ID,
            archived
              ? CHAT_ARCHIVE_VISIBILITY.All
              : CHAT_ARCHIVE_VISIBILITY.Unarchived,
          );
      },
      failed: (chatIds) => {
        failedChatIds = new Set(chatIds);
        INDICATORS.setState(indicatorState(), true);
      },
      reveal: (chatId) => {
        openAsTile(chatId);
        revealChatInTaskPanel(SESSION, VIEW_TAB_ID, chatId);
      },
      threadsOff: () => {
        useLayoutStore
          .getState()
          .setRegionValues("railThreads", { shown: "hidden" });
      },
      revealPending: () =>
        useSidebarNodeRevealStore.getState().requestsByViewTabId[
          VIEW_TAB_ID
        ] !== undefined,
      openedChatIds: () =>
        Object.values(
          useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
            ?.tilesByInstanceId ?? {},
        ).flatMap((tile) => (tile === undefined ? [] : [tile.id])),
    };
    return () => {
      window.__botsPanelProbe = undefined;
    };
  }, []);
  if (DRAWER) {
    return (
      <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
        <RootDndProvider>
          <div
            data-testid="task-panel-column"
            data-mobile-shell-touch-scope=""
            className="flex h-full w-[87%] flex-col overflow-hidden bg-background pb-safe-bottom"
          >
            <TaskPanelDrawerContext value={() => undefined}>
              <ColumnEdgeContext.Provider value={null}>
                <SidebarProvider
                  defaultOpen
                  className="h-full min-h-0 w-full flex-col"
                >
                  <SnapshotLoadingProvider
                    value={{ snapshotLoaded: true, snapshotFetchError: null }}
                  >
                    <TaskPanel epicId={EPIC_ID} tabId={VIEW_TAB_ID} />
                  </SnapshotLoadingProvider>
                </SidebarProvider>
              </ColumnEdgeContext.Provider>
            </TaskPanelDrawerContext>
          </div>
        </RootDndProvider>
      </div>
    );
  }
  return (
    <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
      <RootDndProvider>
        <EpicSidebarColumn epicId={EPIC_ID} tabId={VIEW_TAB_ID} side="left" />
        <main data-testid="bots-panel-main" className="min-w-0 flex-1">
          <ChatTab />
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
