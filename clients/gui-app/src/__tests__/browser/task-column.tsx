import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { EpicSessionProvider } from "@/providers/epic-session-provider";
import { installEpicSessionControllerEnvironment } from "@/lib/registries/epic-session-controller";
import {
  createTestAuthority,
  createFakeAuthorityClock,
} from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { createInProcessSelectionAuthorityClient } from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import { silentAuthorityLog } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { HOST_STARTING_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { publishEnvironmentArmScope } from "@/hooks/environment/use-environment-arms";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { tabItemId } from "@/stores/tabs/layout";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import {
  useEpicSnapshotLoaded,
  useEpicSnapshotFetchError,
} from "@/lib/epic-selectors";
import { useEffect, useState, type ReactNode } from "react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { WorktreeHostEntryV16 } from "@traycer/protocol/host/worktree-schemas";
import { taskContextsAt14 } from "@/lib/history-composition/test-support/history-wire-fixtures";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import type { TaskMoveRead } from "@/hooks/task-move/use-task-move-calls";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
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
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useSoundtrackStore } from "@/stores/soundtrack/soundtrack-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import type { RailPanelId } from "@/lib/left-panel-ids";
import {
  RAIL_REGION_IDS,
  railDividerId,
  railStackId,
  type RailEntry,
} from "@/lib/layout/rail";
import { writeArrangementField } from "@/lib/layout/arrangement-gestures";
import type { TaskTitleActionId } from "@/lib/layout/layout-arrangement";
import { applyRail } from "@/lib/layout/rail-view";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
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
 * THE TASK'S DESKTOP COLUMN, in real Chrome.
 *
 * The real `EpicSidebarColumn` (side "left" unless `side=right`, the default width) beside an
 * empty main area, inside the real `RootDndProvider`, over a task of one bot
 * ("Release helper"), two artifacts and one running terminal.
 * `window.__taskColumnProbe` collapses and expands the column, reads which
 * panel is open, and forces Simulators shown (the task holds none, so its
 * panel's own rule leaves it out).
 */
interface TaskColumnProbe {
  readonly ready: true;
  readonly startDiscovery: () => void;
  readonly offline: () => void;
  readonly drawerOpen: (open: boolean) => void;
  readonly openSession: () => void;
  readonly failSnapshot: () => void;
  readonly answerSnapshot: (populated: boolean) => void;
  readonly teamDiscovery: (state: "pending" | "ready" | "failed") => void;
  readonly answerBots: (
    answer: "rows" | "empty" | "failed" | "archived-pending",
  ) => void;
  readonly setCollapsed: (collapsed: boolean) => void;
  readonly setSidebarWidthPx: (widthPx: number) => void;
  readonly toggleSidebar: () => boolean;
  readonly showSimulators: () => void;
  readonly showAllPanelsIndividually: () => void;
  readonly showOverflowWithTrailingStack: () => void;
  readonly setActivePanel: (panelId: RailPanelId) => void;
  readonly setWarningStatus: (warning: boolean) => void;
  readonly setSaving: (saving: boolean) => void;
  readonly setPendingChange: (present: boolean) => void;
  readonly setWorktrees: (count: number) => Promise<void>;
  readonly setRejectedChange: (present: boolean) => void;
  readonly setReparentFailure: (present: boolean) => void;
  readonly setMusicControls: (enabled: boolean) => void;
  readonly setMusicWaitingForLock: (waiting: boolean) => void;
  readonly setTeamSlug: (slug: string | null) => void;
  readonly setTaskTitleActions: (ids: ReadonlyArray<TaskTitleActionId>) => void;
  readonly openedTiles: () => ReadonlyArray<string>;
}

declare global {
  interface Window {
    __taskColumnProbe?: TaskColumnProbe;
  }
}

const EPIC_ID = "task-column-epic";
// Match the requester created by createFixtureSessionHostClient.
const HOST_ID = mockLocalHostEntry.hostId;
const OWNER_ID = AUTHENTICATED_USER_FIXTURE_ID;
const NOW = Date.now();
let taskWorktreeCount = 0;

function taskWorktree(index: number): WorktreeHostEntryV16 {
  return {
    worktreePath: `/home/fixture/worktrees/task-${String(index + 1)}`,
    repoLabel: "Fixture",
    repoIdentifier: null,
    branch: "main",
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: NOW,
    owners: [
      {
        epicId: EPIC_ID,
        ownerKind: "chat",
        ownerId: "task-column-bot",
        updatedAt: NOW,
      },
    ],
    branchStatus: null,
    createdAt: NOW,
    prState: null,
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: false,
    resolvedAt: NOW,
    presence: "present",
    gitUnreadable: false,
  };
}

const PAGE_PARAMS = new URLSearchParams(window.location.search);
const held = PAGE_PARAMS.has("hold");
if (PAGE_PARAMS.get("theme") === "dark") {
  useSettingsStore.getState().setTheme("dark");
}
if (PAGE_PARAMS.get("dir") === "rtl") {
  document.documentElement.dir = "rtl";
}
const TASK_TITLE = PAGE_PARAMS.get("title") ?? "Task";
/** `side=right` puts the column at the window's right edge, after the main area. */
const COLUMN_SIDE = PAGE_PARAMS.get("side") === "right" ? "right" : "left";
const moveRole = PAGE_PARAMS.get("moveHereLayout");
const MOVE_TEAM_ID = "fixture-team-destination";
const MOVE_TEAM_NAME =
  "International Research and Development Collaboration Group";
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
});

const queryClient = createPageQueryClient();
if (moveRole !== null) {
  // Keep the rail's minimum width below the narrowest panel under test.
  for (const id of RAIL_REGION_IDS) {
    useLayoutStore.getState().setRegionValues(id, {
      shown: id === "railSharing" || id === "railBots" ? "shown" : "hidden",
    });
  }
  queryClient.setQueryData(settingsEnvironmentListKey(OWNER_ID, []), {
    environments: [
      {
        environmentId: "fixture-team-destination-environment",
        ownerKind: "organization",
        ownerId: MOVE_TEAM_ID,
        roomId: "fixture-team-destination-room",
        label: MOVE_TEAM_NAME,
        effectiveRole: "admin",
        kind: "team",
        hostCount: 1,
        providerHandle: "destination",
      },
    ],
  });
  const noMove: TaskMoveRead = {
    kind: "move",
    move: null,
    startsAllowed: true,
  };
  queryClient.setQueryData(taskMoveQueryKeys.move(OWNER_ID, EPIC_ID), noMove);
}
const runnerHost = createFixtureRunnerHost();
// The host serves the legacy terminal list: its rows rename through
// `terminal.rename`.
recordNegotiatedHostManifest(HOST_ID, {
  "chat.search": { major: 1, minor: 1 },
  "epic.listChatRecords": { major: 1, minor: 8 },
  "epic.listCloudChats": { major: 1, minor: 6 },
  "epic.createChat": { major: 1, minor: 6 },
  "host.usage.summary": { major: 1, minor: 0 },
  // `dashboard=1` is a host with task metrics, whose tasks offer Dashboard
  // in place of Usage.
  ...(PAGE_PARAMS.get("dashboard") === "1"
    ? { "host.factory.metrics": { major: 1, minor: 0 } }
    : {}),
  "epic.getTaskContexts": { major: 1, minor: 4 },
  "worktree.listAllForHost": { major: 1, minor: 7 },
});
const TERMINAL_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "epic.listCollaborators": () => ({
    collaborators:
      moveRole !== null
        ? [
            {
              role: "owner",
              accessType: "direct",
              environmentId: null,
              grantedAt: NOW,
              grantedBy: OWNER_ID,
              user: { userId: OWNER_ID, profile: null },
            },
            {
              role: moveRole === "owner" ? "owner" : "editor",
              accessType: "organization",
              environmentId: null,
              grantedAt: NOW,
              grantedBy: OWNER_ID,
              user: null,
              team: {
                teamId: MOVE_TEAM_ID,
                teamName: MOVE_TEAM_NAME,
                teamMembers: [{ userId: OWNER_ID, profile: null }],
                teamMembersAvailable: true,
              },
            },
          ]
        : [],
    collaboratorsAvailable: true,
  }),
  "epic.getTaskContexts": ({ taskIds }) =>
    taskContextsAt14(
      taskIds,
      taskIds.map((taskId) =>
        taskId === EPIC_ID
          ? {
              kind: "local-home-found",
              taskId,
              title: TASK_TITLE,
              userId: OWNER_ID,
              recentAt: NOW,
              pinned: false,
            }
          : { kind: "confirmed-absent", taskId },
      ),
    ),
  "worktree.listAllForHost": () => ({
    worktrees: Array.from({ length: taskWorktreeCount }, (_unused, index) =>
      taskWorktree(index),
    ),
    nextCursor: null,
  }),
  "epic.listCloudChats": () => ({ chats: [] }),
  "chat.search": ({ query, tiers, roleFilter }) => ({
    chatMatches: [],
    chatNextCursor: null,
    messageMatches:
      query.includes("shipped") &&
      roleFilter === "person" &&
      tiers?.includes("reply")
        ? [
            {
              epicId: EPIC_ID,
              ownerUserId: OWNER_ID,
              chatId: "task-column-bot",
              title: "Release helper",
              lifecycleState: "archived",
              updatedAt: NOW - 60_000,
              mark: null,
              matchCount: 1,
              best: {
                messageId: "archived-reply",
                tier: "reply",
                createdAt: NOW - 60_000,
                interAgent: false,
                truncated: false,
                snippet: {
                  text: "The release shipped",
                  highlights: [{ start: 12, end: 19 }],
                },
              },
              messages: [],
            },
          ]
        : [],
    messageNextCursor: null,
    indexState: "complete",
  }),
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

const SESSION_HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "task-column-session",
  bearerToken: "tok-1",
  handlers: TERMINAL_HANDLERS,
});

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-column",
  extra: TERMINAL_HANDLERS,
});

function makeMeta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
      title: TASK_TITLE,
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
    permissionRole: moveRole !== null ? "owner" : "editor",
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
];

const CHATS = [
  chatProjection("task-column-bot", {
    title: "Release helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
  }),
  // A worker the bot started: a child row under it in the Bots panel.
  chatProjection("task-column-agent", {
    title: "Release reviewer",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "agent",
    parentId: "task-column-bot",
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
  }),
];

if (PAGE_PARAMS.has("teamPending")) {
  publishEnvironmentArmScope(null, "pending", false);
  CHATS.push(
    chatProjection("task-column-checks", {
      title: "Check the release notes",
      hostId: HOST_ID,
      userId: OWNER_ID,
      chatKind: "bot",
      createdAt: NOW - 30_000,
      updatedAt: NOW - 10_000,
    }),
  );
}

// The Artifacts tree and the Bots panel read the tree index, which the
// projector derives from the task's documents: the artifacts and the
// chats, each under its parent.
const TREE_ENTRIES: ReadonlyArray<FixtureTreeEntry> = [
  ...ARTIFACTS.map((entry): FixtureTreeEntry => ({
    id: entry.id,
    parentId: entry.parentId,
    title: entry.title,
    type: "spec",
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  })),
  ...CHATS.map((chat): FixtureTreeEntry => ({
    id: chat.id,
    parentId: chat.parentId,
    title: chat.title,
    type: "chat",
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
  })),
];

const records = {
  tree: fixtureTreeSlice(TREE_ENTRIES),
  artifacts: {
    allIds: ARTIFACTS.map((entry) => entry.id),
    byId: Object.fromEntries(ARTIFACTS.map((entry) => [entry.id, entry])),
  },
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
};
const wholeTree = {
  pair: "state1",
  authorityEpoch: "epoch-1",
  replicaGeneration: 1,
  cycle: 1,
} as const;
if (held) {
  SESSION.store.setState({
    snapshotLoaded: false,
    chatRecordListAuthoritative: false,
    artifactRecordMode: null,
  });
} else
  SESSION.store.setState({
    ...records,
    artifactRecordMode: wholeTree,
    chatRecordListAuthoritative: true,
  });

function answeredTree(bots: boolean, artifacts: boolean) {
  return fixtureTreeSlice(
    TREE_ENTRIES.filter((entry) => (entry.type === "chat" ? bots : artifacts)),
  );
}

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

const VIEW_TAB_ID = useEpicCanvasStore
  .getState()
  .openEpicTab(EPIC_ID, TASK_TITLE);
// The header's chip and title read the task's tab from the strip's own store.
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
const showStrip = PAGE_PARAMS.has("strip");
if (showStrip) installTabSyncCoordinator({ readyPromise: Promise.resolve() });
if (showStrip || PAGE_PARAMS.has("drawer")) {
  useTabsStore.setState({
    activeItemId: tabItemId({ kind: "epic", id: VIEW_TAB_ID }),
  });
  if (!showStrip) useMobileTaskPanelStore.getState().setOpen(VIEW_TAB_ID, true);
}

const FIXTURE_KEYBINDING_ROUTER: KeybindingRouter = {
  getPathname: () => `/epics/${EPIC_ID}/${VIEW_TAB_ID}`,
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

function showEveryRailRegion(): void {
  const layout = useLayoutStore.getState();
  for (const id of RAIL_REGION_IDS) {
    layout.setRegionValues(id, { shown: "shown" });
  }
}

// Let the real controller own discovery, the deadline and Retry. The
// fixture supplies a connected session only when the test opens it.
function recoveryAuthority() {
  const clock = createFakeAuthorityClock(0);
  const authority = createTestAuthority({
    initialFleet: { identityGeneration: 0, localHostId: null, hosts: [] },
    initialIdentityKey: OWNER_ID,
    clock,
    poolConfigured: true,
  });
  Object.assign(runnerHost, {
    selectionAuthority: createInProcessSelectionAuthorityClient(
      authority.engine,
      silentAuthorityLog,
    ),
  });
  installEpicSessionControllerEnvironment({
    openTransport: () => {
      throw new Error("No host selected");
    },
    resolveHostClient: () => null,
    hostListed: () => false,
    revalidateAuth: () => undefined,
    queryClient,
    attemptSharedSession: null,
    artifactIndexLane: null,
  });
  return {
    startDiscovery: () => authority.fleet.publish(0, null, []),
    offline: () => clock.advance(HOST_STARTING_BUDGET_MS),
  };
}
const recovery = PAGE_PARAMS.has("recovery") ? recoveryAuthority() : null;

// openSession supplies the connected handle directly. Give its drawer the
// matching presentation so that a successful retry also restores input.
const readyPresentation: EpicSessionPresentation = {
  kind: "ready",
  targetHostId: HOST_ID,
  originalHostId: HOST_ID,
  retry: () => undefined,
  openOnOriginalHost: () => undefined,
};

function Drawer() {
  const snapshotLoaded = useEpicSnapshotLoaded();
  const snapshotFetchError = useEpicSnapshotFetchError();
  return (
    <SnapshotLoadingProvider value={{ snapshotLoaded, snapshotFetchError }}>
      <MobileTaskPanelDrawer
        epicId={EPIC_ID}
        tabId={VIEW_TAB_ID}
        slot="primary"
        frontInstanceId={null}
        frontChat={null}
      />
    </SnapshotLoadingProvider>
  );
}

export function Column(): ReactNode {
  const [session, setSession] = useState(held ? null : SESSION);
  const auth = useHostBinding()?.auth ?? null;
  useEffect(() => {
    installHostConnectionRegistrySource({
      directory: {
        findById: (id) => (id === HOST_ID ? mockLocalHostEntry : null),
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    if (PAGE_PARAMS.has("ownedHost")) {
      queryClient.setQueryData(
        authQueryKeys.hostOwnership(auth, OWNER_ID, HOST_ID),
        { hostId: HOST_ID, owner: { kind: "user", id: OWNER_ID } },
      );
    }
  }, [auth]);
  useEffect(() => {
    window.__taskColumnProbe = {
      ready: true,
      startDiscovery: () => recovery?.startDiscovery(),
      offline: () => recovery?.offline(),
      drawerOpen: (open) =>
        useMobileTaskPanelStore.getState().setOpen(VIEW_TAB_ID, open),
      openSession: () => setSession(SESSION),
      failSnapshot: () =>
        SESSION.store.setState({
          snapshotFetchError: {
            code: "LOCAL_STORE_UNAVAILABLE",
            message: "The local store refused to open.",
            upgradeGuidance: null,
          },
        }),
      answerSnapshot: (populated) =>
        SESSION.store.setState((state) => ({
          snapshotLoaded: true,
          snapshotFetchError: null,
          artifactRecordMode: wholeTree,
          tree: answeredTree(state.chats.allIds.length > 0, populated),
          ...(populated ? { artifacts: records.artifacts } : {}),
        })),
      teamDiscovery: (state) => publishEnvironmentArmScope(null, state, false),
      answerBots: (answer) =>
        SESSION.store.setState((state) => ({
          chatRecordListAuthoritative:
            answer !== "failed" && answer !== "archived-pending",
          ...(answer === "archived-pending"
            ? {
                chats: {
                  allIds: ["task-column-bot"],
                  byId: {
                    "task-column-bot": chatProjection("task-column-bot", {
                      title: "Release helper",
                      hostId: HOST_ID,
                      userId: OWNER_ID,
                      chatKind: "bot",
                      archivedAt: NOW,
                    }),
                  },
                },
              }
            : {}),
          chatRecordListFailed: answer === "failed",
          ...(answer === "rows"
            ? {
                chats: records.chats,
                tree: answeredTree(true, state.artifacts.allIds.length > 0),
              }
            : {}),
        })),
      setCollapsed: (collapsed) => {
        useLeftPanelStore.getState().setMainCollapsed(VIEW_TAB_ID, collapsed);
      },
      setSidebarWidthPx: (widthPx) => {
        useLeftPanelStore.getState().setSidebarWidthPx(widthPx);
      },
      toggleSidebar: () =>
        dispatchAction("app.sidebar.toggle", FIXTURE_KEYBINDING_ROUTER),
      showSimulators: () => {
        useLayoutStore
          .getState()
          .setRegionValues("railSimulators", { shown: "shown" });
      },
      showAllPanelsIndividually: () => {
        applyRail(
          RAIL_REGION_IDS.map((id): RailEntry => ({ kind: "panel", id })),
        );
        showEveryRailRegion();
      },
      showOverflowWithTrailingStack: () => {
        const dividerAfter = new Map<string, number>([
          ["railBots", 1],
          ["railTerminals", 2],
          ["railGitDiff", 3],
        ]);
        const entries: RailEntry[] = RAIL_REGION_IDS.flatMap(
          (id): ReadonlyArray<RailEntry> => {
            if (id === "railSharing") {
              return [
                { kind: "panel", id },
                {
                  kind: "stack",
                  id: railStackId(["railSharing", "railComments"]),
                },
              ];
            }
            const dividerSeq = dividerAfter.get(id);
            return dividerSeq === undefined
              ? [{ kind: "panel", id }]
              : [
                  { kind: "panel", id },
                  { kind: "divider", id: railDividerId(dividerSeq) },
                ];
          },
        );
        applyRail(entries);
        showEveryRailRegion();
      },
      setActivePanel: (panelId) => {
        useLeftPanelStore.getState().setActivePanelId(VIEW_TAB_ID, panelId);
      },
      setWarningStatus: (warning) => {
        SESSION.store.setState({
          hostTransportStatus: warning ? "reconnecting" : "open",
          hasConnectedOnce: true,
        });
      },
      setSaving: (saving) => {
        SESSION.store.setState({
          hostTransportStatus: "open",
          hasConnectedOnce: true,
          cloudSyncStatus: "connected",
          hasFreshCloudSyncStatus: true,
          hasDirtySnapshotForOpenCycle: true,
          rootDirty: saving,
          durabilityStatus: "cloud",
          localProtection: "armed",
        });
      },
      setPendingChange: (present) => {
        SESSION.store.setState({
          writeCommands: present
            ? [
                {
                  commandId: "task-column-pending-1",
                  intent: {
                    kind: "rename-artifact",
                    artifactId: "task-column-plan",
                    title: "Release plan v2",
                  },
                  state: "pending",
                  delivery: "queued",
                  issuedAtMs: NOW,
                  attempts: 1,
                  expectedEntityVersion: null,
                  resolution: null,
                },
              ]
            : [],
        });
      },
      setWorktrees: async (count) => {
        taskWorktreeCount = count;
        await queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            mockLocalHostEntry.hostId,
            "worktree.listAllForHost",
          ),
        });
      },
      setRejectedChange: (present) => {
        SESSION.store.setState({
          writeCommands: present
            ? [
                {
                  commandId: "task-column-rejected-1",
                  intent: {
                    kind: "rename-artifact",
                    artifactId: "task-column-plan",
                    title: "Release plan v2",
                  },
                  state: "rejected",
                  delivery: "settled",
                  issuedAtMs: NOW,
                  attempts: 1,
                  expectedEntityVersion: null,
                  resolution: {
                    kind: "rejected",
                    code: "CONFLICT",
                    reason: "Change was refused",
                    retryable: false,
                  },
                },
              ]
            : [],
        });
      },
      setReparentFailure: (present) => {
        SESSION.store.setState({
          poolReplacementReparentFailures: present
            ? [
                {
                  state: "abandoned",
                  commandId: "task-column-reparent-1",
                  intent: {
                    kind: "reparent-artifact",
                    artifactId: "task-column-appendix",
                    parentId: null,
                  },
                },
              ]
            : [],
        });
      },
      setMusicControls: (enabled) => {
        if (enabled) {
          const existing: unknown = Reflect.get(globalThis, "runnerHost");
          const base =
            typeof existing === "object" && existing !== null ? existing : {};
          Reflect.set(globalThis, "runnerHost", {
            ...base,
            soundtrackSourceAvailable: true,
            readSoundtrackSet: () => Promise.resolve({ kind: "unavailable" }),
          });
        }
        useSettingsStore.setState({
          soundtrackEnabled: enabled,
          soundtrackPlaybackControls: enabled,
        });
      },
      setMusicWaitingForLock: (waiting) => {
        useSoundtrackStore.setState({ waitingForLock: waiting });
      },
      setTeamSlug: (slug) => {
        if (slug === null) {
          useAuthStore.setState({ shareableTeams: [] });
          queryClient.setQueryData<ListTasksResponse>(
            cloudEpicTasksQueryKey(HOST_ID, OWNER_ID, LIST_CLOUD_TASKS_REQUEST),
            { tasks: [], hasMore: false },
          );
          return;
        }
        const teamId = `team-${slug}`;
        useAuthStore.setState({
          shareableTeams: [{ teamId, slug, avatarUrl: null }],
        });
        queryClient.setQueryData<ListTasksResponse>(
          cloudEpicTasksQueryKey(HOST_ID, OWNER_ID, LIST_CLOUD_TASKS_REQUEST),
          {
            tasks: [
              {
                epic: {
                  light: {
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
                    createdBy: OWNER_ID,
                    version: "1",
                  },
                  permission: {
                    accessType: "organization",
                    organizationId: teamId,
                    role: "owner",
                    grantedBy: OWNER_ID,
                    grantedAt: 1,
                  },
                  repos: [],
                  workspaces: [],
                  roomInfo: null,
                },
                phase: null,
                pinned: false,
              },
            ],
            hasMore: false,
          },
        );
      },
      setTaskTitleActions: (ids) => {
        writeArrangementField("taskTitleActions", ids);
      },
      openedTiles: () => {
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
      },
    };
    return () => {
      window.__taskColumnProbe = undefined;
    };
  }, []);
  const recovering = recovery !== null && session === null;
  const drawer = showStrip ? (
    session !== null && (
      <EpicSessionPresentationContext value={readyPresentation}>
        <EpicSessionHostClientContext value={SESSION_HOST_CLIENT}>
          <Drawer />
        </EpicSessionHostClientContext>
      </EpicSessionPresentationContext>
    )
  ) : (
    <Drawer />
  );
  const layout = (
    <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
      <RootDndProvider>
        {showStrip ? (
          <FixtureOrganizationContext>
            <SideTabStrip edge="left" ownsTitleBar={false} />
          </FixtureOrganizationContext>
        ) : null}
        {COLUMN_SIDE === "right" ? (
          <main data-testid="task-column-main" className="min-w-0 flex-1" />
        ) : null}
        <EpicSessionContext value={session}>
          {showStrip || PAGE_PARAMS.has("drawer") ? (
            drawer
          ) : (
            <EpicSidebarColumn
              epicId={EPIC_ID}
              tabId={VIEW_TAB_ID}
              side={COLUMN_SIDE}
            />
          )}
        </EpicSessionContext>
        {COLUMN_SIDE === "left" ? (
          <main data-testid="task-column-main" className="flex min-w-0 flex-1">
            {recovering ? (
              <EpicShell epicId={EPIC_ID} tabId={VIEW_TAB_ID} />
            ) : null}
          </main>
        ) : null}
      </RootDndProvider>
    </div>
  );
  return recovery !== null ? (
    <EpicSurfaceActiveContext value>
      <EpicSessionProvider epicId={EPIC_ID} tabId={VIEW_TAB_ID}>
        {layout}
      </EpicSessionProvider>
    </EpicSurfaceActiveContext>
  ) : (
    layout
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
                    <Column />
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
