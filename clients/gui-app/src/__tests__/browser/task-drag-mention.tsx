import { storedComposerRows } from "./stored-composer-rows";
import { signInComposerViewer } from "./composer-viewer";
import {
  use,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { NO_WORKER_SKILL_CHANGES } from "@/components/chat/worker-skill-changes";
import { RestoredComposerContext } from "@/components/chat/composer/restored-chat-composer-context";
import { useStore } from "zustand";
import { cn } from "@/lib/utils";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import type { ReadyTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import {
  ChatComposerInSlot,
  ChatLowerDock,
} from "@/components/chat/composer/restored-chat-composer";
import { ComposerStartupTileContext } from "@/components/chat/composer/composer-startup-text-context";
import {
  PaneFocusProbeContext,
  PanePortalContainerContext,
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { PaneActivationFocusIntentContext } from "@/components/epic-canvas/pane-activation";
import {
  SelectedRestoredChatDraftContext,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneDropZone } from "@/components/epic-canvas/dnd/pane-drop-zone";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { TileLayoutNode, TilePane } from "@/stores/epics/canvas/tile-tree";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { ChatComposer } from "@/components/chat/composer/chat-composer";
import { ComposerDropPane } from "@/components/chat/composer/composer-drop-pane";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { useCourierChatSkin } from "@/components/courier/use-courier-chat";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { ChatSessionMessagesSurface } from "@/components/epic-canvas/renderers/chat-tile";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import {
  SAMPLE_RESTORE,
  sampleNoop,
} from "@/components/sample-workspace/sample-workspace-scene";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { useMeasuredElementHeight } from "@/hooks/ui/use-measured-element-height";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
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
import { useTabsStore } from "@/stores/tabs/store";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { EMPTY_CHAT_MIGRATION_SLICE } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type {
  ArtifactProjection,
  ChatProjection,
} from "@/stores/epics/open-epic/types";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  mountFixturePage,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * A BOT ROW OF THE TASK COLUMN DRAGGED ONTO ANOTHER BOT'S MESSAGE BOX, in real
 * Chrome.
 *
 * The real `EpicSidebarColumn` over a task of two bots ("Release helper",
 * "Build runner") and one thread under the first, beside the real
 * `ChatComposer` of "Release helper" drawn as a bot's chat (the courier skin),
 * all inside the one `RootDndProvider`, as the app shell has it.
 * `window.__taskDragProbe` reads the composer's mentions and the drag state.
 */
interface TaskDragProbe {
  readonly ready: true;
  /** The chat ids mentioned in the composer's draft, in order. */
  readonly mentions: () => ReadonlyArray<string>;
  /** Every chip in the draft: what it mentions, whatever its kind. */
  readonly chips: () => ReadonlyArray<ChipSummary>;
  /** The chips in one chat's own draft. */
  readonly chipsOf: (chatId: string) => ReadonlyArray<ChipSummary>;
  readonly storedDraft: (chatId: string) => Promise<string | null>;
  /** The text of the editor a tab's record holds, live or restored: its chips' labels and what was typed. */
  readonly editorText: (tileInstanceId: string) => string;
  /** How many images and files a chat's saved draft holds. */
  readonly attachmentsOf: (chatId: string) => number;
  /** Closes Build runner's tab and opens it again: its editor mounts afresh. */
  readonly remountRunner: () => Promise<void>;
  /** Lets Build runner's pending restore settle as writable. */
  readonly confirmRestore: () => void;
  /** The window's focused chat tile: the front tab of the active pane. */
  readonly focusedTile: () => string | null;
  /** Brings a chat's tab to the front of the one pane that holds both. */
  readonly select: (chatId: string) => void;
  /** The canvas's panes, left to right, as the names of their tabs. */
  readonly panes: () => ReadonlyArray<ReadonlyArray<string>>;
  /** Patches Build runner's chat record in the task store; `reset` restores it. */
  readonly patchOtherBot: (patch: OtherBotPatch) => void;
  /** Marks the thread set aside and shows All threads; `reset` restores it. */
  readonly setThreadSetAside: (setAside: boolean) => void;
  /** The open report-issue dialog's context code, or `null` if closed. */
  readonly reportIssueCode: () => string | null;
  /** Whether a drag is in flight in the root provider. */
  readonly dragging: () => boolean;
  /** Whether the composer's chat draws as a bot's conversation. */
  readonly courierSkin: () => boolean;
  readonly reset: () => void;
}

type OtherBotPatch = Partial<{
  readonly ownedByViewer: boolean;
  readonly hostId: string | null;
  readonly userId: string | null;
  readonly title: string;
  readonly chatKind: "bot" | "thread" | "agent" | null;
}>;

interface ChipSummary {
  readonly contextType: string;
  readonly key: string;
  readonly label: string;
}

declare global {
  interface Window {
    __taskDragProbe?: TaskDragProbe;
  }
}

const EPIC_ID = "task-drag-epic";
const HOST_ID = "task-drag-host";
const OWNER_ID = "task-drag-owner";
signInComposerViewer(OWNER_ID);
const NOW = Date.now();

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
// The host serves the legacy terminal list: its rows rename through
// `terminal.rename`.
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 6 },
});
const TERMINAL_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "terminal.list": () => ({
    sessions: [
      {
        sessionId: "task-drag-terminal",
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
  requestId: () => "task-drag-session",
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
    userId: OWNER_ID,
    context: makeMeta(),
  },
  HOST_ID,
);
handleHostIds.set(SESSION, HOST_ID);

function artifact(input: {
  readonly id: string;
  readonly title: string;
  readonly age: number;
  readonly kind: ArtifactProjection["kind"];
  readonly status: number | null;
}): ArtifactProjection {
  return {
    id: input.id,
    kind: input.kind,
    title: input.title,
    layout: "file",
    folderName: input.id,
    parentId: null,
    artifactRoomId: `${input.id}-room`,
    createdAt: NOW - input.age,
    updatedAt: NOW - input.age,
    status: input.status,
    createdManually: false,
  };
}

const ARTIFACTS = [
  artifact({
    id: "task-drag-plan",
    title: "Release plan",
    age: 3_600_000,
    kind: "spec",
    status: null,
  }),
  artifact({
    id: "task-drag-notes",
    title: "Rollout notes",
    age: 7_200_000,
    kind: "spec",
    status: null,
  }),
  artifact({
    id: "task-drag-ticket",
    title: "Fix checkout",
    age: 5_000_000,
    kind: "ticket",
    status: 1,
  }),
  // Nested under the plan, so the tree has a second level.
  {
    ...artifact({
      id: "task-drag-appendix",
      title: "Rollback appendix",
      age: 3_000_000,
      kind: "spec",
      status: null,
    }),
    parentId: "task-drag-plan",
  },
];

const BOT_ID = "task-drag-bot";
const OTHER_BOT_ID = "task-drag-other-bot";
const OTHER_BOT_NAME = "Build runner";

const NEW_HISTORY = { version: 1, state: "new" } as const;

const CHATS = [
  chatProjection(BOT_ID, {
    title: "Release helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    oldHistory: NEW_HISTORY,
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
  }),
  chatProjection(OTHER_BOT_ID, {
    title: OTHER_BOT_NAME,
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    oldHistory: NEW_HISTORY,
    createdAt: NOW - 110_000,
    updatedAt: NOW - 55_000,
  }),
  // A worker the other bot started: a child row in the Agents panel.
  chatProjection("task-drag-worker", {
    title: "Release reviewer",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "agent",
    oldHistory: NEW_HISTORY,
    parentId: OTHER_BOT_ID,
    createdAt: NOW - 105_000,
    updatedAt: NOW - 52_000,
  }),
  chatProjection("task-drag-thread", {
    title: "Fix the login page",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "thread",
    oldHistory: NEW_HISTORY,
    threadOf: BOT_ID,
    createdAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
  }),
];

interface TreeEntry {
  readonly id: string;
  readonly parentId: string | null;
  readonly title: string;
  readonly type: "chat" | ArtifactProjection["kind"];
  readonly createdAt: number;
  readonly updatedAt: number;
}

// The Artifacts and Agents panels' trees read the tree index, which the
// projector derives from the task's documents: the plain artifacts and the
// chats, each under its parent.
const TREE_ENTRIES: ReadonlyArray<TreeEntry> = [
  ...ARTIFACTS.map((entry): TreeEntry => ({
    id: entry.id,
    parentId: entry.parentId,
    title: entry.title,
    type: entry.kind,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  })),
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

function seedChats(): void {
  SESSION.store.setState({
    chats: {
      allIds: CHATS.map((chat) => chat.id),
      byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
    },
  });
}

function patchOtherBot(patch: OtherBotPatch): void {
  SESSION.store.setState((state) => {
    if (!Object.hasOwn(state.chats.byId, OTHER_BOT_ID)) return state;
    const current = state.chats.byId[OTHER_BOT_ID];
    const next: ChatProjection = {
      ...current,
      ...(patch.ownedByViewer !== undefined
        ? { ownedByViewer: patch.ownedByViewer }
        : {}),
      ...(patch.hostId !== undefined ? { hostId: patch.hostId } : {}),
      ...(patch.userId !== undefined ? { userId: patch.userId } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.chatKind !== undefined
        ? { chatKind: patch.chatKind ?? undefined }
        : {}),
    };
    return {
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [OTHER_BOT_ID]: next,
        },
      },
    };
  });
}

function setThreadSetAside(setAside: boolean): void {
  useDesktopDialogStore.getState().setReportIssueAvailable(true);
  useTaskPanelStore
    .getState()
    .setThreadFilter(VIEW_TAB_ID, setAside ? "all" : "mine");
  SESSION.store.setState({
    chatMigration: setAside
      ? {
          generation: "task-drag-set-aside",
          seq: 1,
          lastFinished: null,
          result: {
            runId: 1,
            quiet: false,
            outcome: "done",
            reason: null,
            kindlessAreUpdating: false,
            chatCreateReadiness: "ready",
            uncheckedChatIds: [],
            setAsideChatIds: [
              { ownerUserId: OWNER_ID, chatId: "task-drag-thread" },
            ],
            counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
          },
        }
      : EMPTY_CHAT_MIGRATION_SLICE,
  });
}

function reportIssueCode(): string | null {
  const state = useDesktopDialogStore.getState();
  return state.activeDialog === "report-issue"
    ? (state.reportIssueContext?.code ?? null)
    : null;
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
});
seedChats();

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
      sessionId: "task-drag-browser-session",
      inventoryRevision: 1,
      lastActivityAt: 1,
      tabs: [
        {
          tabId: "task-drag-docs",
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

const PANE_ID = "task-drag-pane";
const RELEASE_TILE_ID = "task-drag-tile-release";
const RUNNER_TILE_ID = "task-drag-tile-runner";

// `task-drag-mention-restored.html` hosts the chats the way the app does: in the
// stable surface host, with Build runner a chat restored at startup whose
// saved conversation has not arrived (its restore is pending).
//
// `task-drag-mention-restored-split.html` lays the same two chats side by side
// instead: Build runner, restored and still pending, visible on the left, and
// Release helper on the right with the focus.
const LAYOUT = document.documentElement.dataset.canvas;
const SPLIT = LAYOUT === "stable-host-split";
const STABLE_HOST = LAYOUT === "stable-host" || SPLIT;
const FIRST_FRONT_TILE_ID = STABLE_HOST ? RUNNER_TILE_ID : RELEASE_TILE_ID;
const LEFT_PANE_ID = "task-drag-pane-left";
const RIGHT_PANE_ID = "task-drag-pane-right";

function frontTileId(): string | null {
  const root = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]?.root;
  return root !== undefined && root !== null && root.kind === "pane"
    ? root.activeTabId
    : null;
}

const RESTORED_TILE: StartupChatTile = {
  epicId: EPIC_ID,
  chatId: OTHER_BOT_ID,
  viewTabId: VIEW_TAB_ID,
  tileInstanceId: RUNNER_TILE_ID,
};

/**
 * The window's focused chat tile: the front tab of the active pane. A pane
 * becomes active when focus moves into it or a tab of it is pressed (as the
 * canvas does), and the split layout does the same here.
 */
function focusedTileInstanceId(): string | null {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
  if (canvas === undefined) return null;
  const active = panesOf(canvas.root).find(
    (pane) => pane.id === canvas.activePaneId,
  );
  return active?.activeTabId ?? null;
}

function activatePaneOfTile(tileInstanceId: string): void {
  useEpicCanvasStore.setState((state) => {
    const canvas = state.canvasByTabId[VIEW_TAB_ID];
    if (canvas === undefined) return state;
    const pane = panesOf(canvas.root).find((candidate) =>
      candidate.tabInstanceIds.includes(tileInstanceId),
    );
    if (pane === undefined || canvas.activePaneId === pane.id) return state;
    return {
      canvasByTabId: {
        ...state.canvasByTabId,
        [VIEW_TAB_ID]: { ...canvas, activePaneId: pane.id },
      },
    };
  });
}

if (SPLIT) {
  document.addEventListener(
    "focusin",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const id = event.target
        .closest("[data-hosted-tile-instance-id]")
        ?.getAttribute("data-hosted-tile-instance-id");
      if (id !== null && id !== undefined) activatePaneOfTile(id);
    },
    true,
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const tab = event.target.closest('[data-testid^="tab-item-"]');
      const id = tab?.getAttribute("data-testid")?.slice("tab-item-".length);
      if (id !== undefined) activatePaneOfTile(id);
    },
    true,
  );
}

// The split's restore settles when the page asks (`confirmRestore`), as the
// chat's saved conversation arriving would.
let confirmRequested = false;
const confirmListeners = new Set<() => void>();

function subscribeToConfirm(listener: () => void): () => void {
  confirmListeners.add(listener);
  return () => confirmListeners.delete(listener);
}

function requestConfirm(): void {
  confirmRequested = true;
  confirmListeners.forEach((listener) => listener());
  // The record re-reads who may edit and confirm on a store change.
  useEpicCanvasStore.setState({});
}

/**
 * Build runner's restore. Whole-page layout: it may be edited while its tab is
 * in front, and never settles. Split layout: it may be edited while it is the
 * focused chat tile, and may confirm once the page asks.
 */
const RESTORED_BINDING: BoundRestoredChatDraft = {
  tile: RESTORED_TILE,
  hostId: HOST_ID,
  canRetain: () => true,
  mayConfirm: () => SPLIT && confirmRequested,
  mayEdit: () =>
    (SPLIT ? focusedTileInstanceId() : frontTileId()) === RUNNER_TILE_ID,
};

/** The live body of the restored chat: it settles the restore as writable when asked. */
function RestoreVerdictBody(): ReactNode {
  const owner = use(RestoredComposerContext);
  const requested = useSyncExternalStore(
    subscribeToConfirm,
    () => confirmRequested,
  );
  // After the commit's layout effects, where the composer registers what it
  // does on confirmation: a live chat's verdict arrives after its first paint.
  useEffect(() => {
    if (requested) owner?.settle(true);
  }, [owner, requested]);
  return null;
}

function chatTile(
  id: string,
  instanceId: string,
  name: string,
): EpicCanvasTileRef {
  return { id, instanceId, type: "chat", name, hostId: HOST_ID };
}

// The task's canvas: one pane holding the tabs of both bots, the first active.
function seedCanvas(): void {
  const tiles = [
    chatTile(BOT_ID, RELEASE_TILE_ID, "Release helper"),
    chatTile(OTHER_BOT_ID, RUNNER_TILE_ID, OTHER_BOT_NAME),
  ];
  const paneOf = (id: string, tileIds: ReadonlyArray<string>, front: string) =>
    ({
      kind: "pane",
      id,
      tabInstanceIds: tileIds,
      activeTabId: front,
      previewTabId: null,
      activationHistory: [front],
    }) as const;
  const root: TileLayoutNode = SPLIT
    ? {
        kind: "group",
        id: "task-drag-group",
        direction: "horizontal",
        children: [
          paneOf(LEFT_PANE_ID, [RUNNER_TILE_ID], RUNNER_TILE_ID),
          paneOf(RIGHT_PANE_ID, [RELEASE_TILE_ID], RELEASE_TILE_ID),
        ],
      }
    : paneOf(
        PANE_ID,
        tiles.map((tile) => tile.instanceId),
        FIRST_FRONT_TILE_ID,
      );
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [VIEW_TAB_ID]: {
        activePaneId: SPLIT ? LEFT_PANE_ID : PANE_ID,
        root,
        tilesByInstanceId: Object.fromEntries(
          tiles.map((tile) => [tile.instanceId, tile] as const),
        ),
        sizesByGroupId: {},
      },
    },
  }));
}
seedCanvas();

function panesOf(node: TileLayoutNode | null): ReadonlyArray<TilePane> {
  if (node === null) return [];
  return node.kind === "pane" ? [node] : node.children.flatMap(panesOf);
}

function paneTabNames(): ReadonlyArray<ReadonlyArray<string>> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
  if (canvas === undefined) return [];
  return panesOf(canvas.root).map((pane) =>
    pane.tabInstanceIds.map(
      (instanceId) => canvas.tilesByInstanceId[instanceId]?.name ?? instanceId,
    ),
  );
}

function editorText(tileInstanceId: string): string {
  const record = document.querySelector(
    `[data-testid="stable-tile-surface-record-${tileInstanceId}"]`,
  );
  if (record === null) return "";
  return Array.from(record.querySelectorAll('[role="textbox"]'))
    .map((editor) => editor.textContent)
    .join("")
    .trim();
}

/** Closes Build runner's tab and opens it again, so its editor mounts afresh. */
async function remountRunner(): Promise<void> {
  const before = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
  if (before === undefined) return;
  const { [RUNNER_TILE_ID]: closed, ...rest } = before.tilesByInstanceId;
  if (closed === undefined) return;
  const closeIn = (node: TileLayoutNode): TileLayoutNode =>
    node.kind === "pane"
      ? {
          ...node,
          tabInstanceIds: node.tabInstanceIds.filter(
            (id) => id !== RUNNER_TILE_ID,
          ),
          activeTabId:
            node.activeTabId === RUNNER_TILE_ID ? null : node.activeTabId,
        }
      : { ...node, children: node.children.map(closeIn) };
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [VIEW_TAB_ID]: {
        ...before,
        root: before.root === null ? null : closeIn(before.root),
        tilesByInstanceId: rest,
      },
    },
  }));
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: { ...state.canvasByTabId, [VIEW_TAB_ID]: before },
  }));
}

function selectTab(chatId: string): void {
  const layer = CHAT_LAYERS.find((entry) => entry.chatId === chatId);
  if (layer === undefined) throw new Error(`no tab for ${chatId}`);
  useEpicCanvasStore.setState((state) => {
    const canvas = state.canvasByTabId[VIEW_TAB_ID];
    if (canvas === undefined || canvas.root === null) return state;
    if (canvas.root.kind !== "pane") return state;
    return {
      canvasByTabId: {
        ...state.canvasByTabId,
        [VIEW_TAB_ID]: {
          ...canvas,
          root: { ...canvas.root, activeTabId: layer.tileId },
        },
      },
    };
  });
}

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

interface ChatSession {
  readonly handle: ChatSessionStoreHandle;
  readonly open: () => void;
}

/** One bot's chat session, over a stream the fixture answers itself. */
function makeChatSession(chatId: string, title: string): ChatSession {
  let streamCallbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, next) => {
      streamCallbacks = next;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    open: () => {
      if (streamCallbacks === null) {
        throw new Error("the store has no stream yet");
      }
      streamCallbacks.onConnectionStatus("open", null, null, null);
      streamCallbacks.onSnapshot({
        kind: "snapshot",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId,
        snapshot: {
          chat: chatRecord(chatId, title),
          access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
          chatRole: { kind: "bot" },
          accessVerdict: { kind: "allowed" },
          publication: { kind: "published" },
          queue: { status: "idle", items: [] },
          runStatus: "idle",
          turnInProgress: false,
          sendWouldQueue: false,
          activeTurn: null,
          pendingApprovals: [],
          pendingInterviews: [],
          pendingRequests: [],
          worktreeBinding: null,
          missingWorktreePaths: [],
          pendingFileEditApprovals: [],
          accumulatedFileChanges: [],
          managedCommands: [],
          heldUpdates: [],
          portForwards: [],
        },
      });
    },
  };
}

function promptContent(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function chatRecord(chatId: string, title: string): Chat {
  return {
    id: chatId,
    parentId: null,
    userId: OWNER_ID,
    hostId: HOST_ID,
    title,
    createdAt: 1,
    updatedAt: 1,
    isTitleEditedByUser: false,
    settings: null,
    activeSessionChain: null,
    claudePendingWakes: [],
    messages: Array.from({ length: 4 }, (_, index) => ({
      role: "user" as const,
      messageId: `message-${String(index)}`,
      sender: { type: "user" as const, userId: OWNER_ID },
      message: {
        kind: "user" as const,
        content: promptContent(`Earlier prompt number ${String(index + 1)}`),
        browserAnnotations: [],
      },
      timestamp: 50 + index,
      sessionAnchor: null,
    })),
    events: [],
    archivedAt: null,
    pinnedUserProviderHandle: null,
  };
}

const SESSIONS: Readonly<Record<string, ChatSession>> = {
  [BOT_ID]: makeChatSession(BOT_ID, "Release helper"),
  [OTHER_BOT_ID]: makeChatSession(OTHER_BOT_ID, OTHER_BOT_NAME),
};

function sessionOf(chatId: string): ChatSession {
  if (!Object.hasOwn(SESSIONS, chatId)) throw new Error(`no chat ${chatId}`);
  return SESSIONS[chatId];
}

const RESTORE: ChatRestoreContextValue = {
  ...SAMPLE_RESTORE,
  activeHostId: HOST_ID,
  accumulatedFileChanges: [],
};
const EMPTY_SET: ReadonlySet<string> = new Set();

function draftChips(chatId: string | null): ReadonlyArray<ChipSummary> {
  const chips: ChipSummary[] = [];
  const visit = (node: JsonContent): void => {
    if (node.type === "mention") {
      const attrs = node.attrs ?? {};
      const read = (name: string): string => {
        const value: unknown = attrs[name];
        return typeof value === "string" ? value : "";
      };
      chips.push({
        contextType: read("contextType"),
        key: read("chatId") || read("artifactId") || read("path"),
        label: read("label"),
      });
    }
    for (const child of node.content ?? []) visit(child);
  };
  const drafts = useComposerDraftStore.getState().drafts;
  if (chatId === null) {
    for (const draft of Object.values(drafts)) {
      if (draft !== undefined) visit(draft.content);
    }
  } else {
    const draft = selectComposerDraft(drafts, { epicId: EPIC_ID, chatId });
    if (draft !== undefined) visit(draft.content);
  }
  return chips;
}

/** How many images and files one chat's saved draft holds. */
function draftAttachmentCount(chatId: string): number {
  let count = 0;
  const visit = (node: JsonContent): void => {
    if (node.type === "imageAttachment" || node.type === "fileAttachment") {
      count += 1;
    }
    for (const child of node.content ?? []) visit(child);
  };
  const draft = selectComposerDraft(useComposerDraftStore.getState().drafts, {
    epicId: EPIC_ID,
    chatId,
  });
  if (draft !== undefined) visit(draft.content);
  return count;
}

function mentionedChatIds(): ReadonlyArray<string> {
  const ids: string[] = [];
  const visit = (node: JsonContent): void => {
    if (node.type === "mention" && typeof node.attrs?.chatId === "string") {
      ids.push(node.attrs.chatId);
    }
    for (const child of node.content ?? []) visit(child);
  };
  for (const draft of Object.values(useComposerDraftStore.getState().drafts)) {
    if (draft !== undefined) visit(draft.content);
  }
  return ids;
}

let courierSkinNow = false;

function CourierSkinMirror(): ReactNode {
  const skin = useCourierChatSkin(BOT_ID);
  useEffect(() => {
    courierSkinNow = skin;
  }, [skin]);
  return null;
}

// The stable host's chats put their composer through the restored owner's slot.
const Composer = STABLE_HOST ? ChatComposerInSlot : ChatComposer;

export function ChatPane(props: { readonly chatId: string }): ReactNode {
  const chatId = props.chatId;
  const { handle } = sessionOf(chatId);
  const state = useStore(handle.store);
  const drillIn = useSubagentDrillIn(state.snapshotLoaded);
  const { setElement: setLowerSurfacesElement, height: lowerSurfacesHeight } =
    useMeasuredElementHeight(false);
  const composerStatus = resolvedTurnStatus(
    state,
    composerTurnStatus(state.runStatus),
  );
  const rendered = useRenderedMessages(
    {
      messages: state.messages,
      events: state.events,
      rowContext: state.transcriptRowContext,
      setupCardWindows: state.transcriptDerived?.setupCardWindows ?? [],
      pendingUserMessages: state.pendingUserMessages,
      pendingTurn: state.pendingTurn,
      turnObservedAt: state.turnObservedAt,
      queuedPromptMessageIds: EMPTY_SET,
      withdrawnMessageId: null,
      liveAssistantMessage: state.liveAssistantMessage,
      activeTurn: state.activeTurn,
      pendingApprovals: state.pendingApprovals,
      pendingFileEditApprovals: state.pendingFileEditApprovals,
      pendingInterviews: state.pendingInterviews,
      runStatus: composerStatus ?? "idle",
      chatWorking: state.runStatus !== "idle",
      epicId: EPIC_ID,
      ownerId: chatId,
      ownerKind: "chat",
      viewTabId: VIEW_TAB_ID,
    },
    {
      resolveUserSenderLabel: () => "You",
      resolveUserSenderAvatarUrl: () => null,
      resolveAgentSenderDisplay: () => ({
        senderLabel: "Claude",
        providerLabel: "Claude Code",
        modelLabel: "Sonnet",
      }),
      resolveAgentReasoningLabel: () => null,
      resolveAgentServiceTierLabel: () => null,
      contentBlocksPreview: () => "",
    },
  );
  // As the chat tile names its tile to the restored owner: without it a
  // restored chat's composer would mount a second time inside the body.
  const startupTile: StartupChatTile = {
    epicId: EPIC_ID,
    chatId,
    viewTabId: VIEW_TAB_ID,
    tileInstanceId:
      CHAT_LAYERS.find((layer) => layer.chatId === chatId)?.tileId ?? chatId,
  };
  return (
    <ComposerStartupTileContext value={STABLE_HOST ? startupTile : null}>
      <ComposerDropPane
        data-chat-pane=""
        className="relative flex min-h-0 min-w-0 flex-1 flex-col [container-type:size]"
      >
        <>
          <ChatSessionMessagesSurface
            oldHistory={null}
            teamChat={false}
            workerSkillChanges={NO_WORKER_SKILL_CHANGES}
            snapshotLoaded={state.snapshotLoaded}
            messageInput
            layoutHandleRef={null}
            thinkingTokensSource={handle.store}
            connectionStatus="open"
            fatalClose={null}
            preSnapshotRetries={null}
            onRetry={sampleNoop}
            preContent={null}
            restoreContext={RESTORE}
            node={{
              id: chatId,
              instanceId: `task-drag-instance-${chatId}`,
              name: "Chat",
            }}
            taskTitle="Task"
            epicId={EPIC_ID}
            viewTabId={VIEW_TAB_ID}
            tabHostId={HOST_ID}
            workspaceRoots={[]}
            messages={rendered}
            activeTurnId={state.activeTurn?.turnId ?? null}
            transcriptWindow={null}
            onVisibleOrdinalRangeChange={sampleNoop}
            onFindReadOrdinalChange={sampleNoop}
            baselineEpoch={state.transcriptBaselineEpoch}
            hydrationSequence={state.transcriptHydrationSequence}
            coldRewrittenMessageIds={EMPTY_SET}
            backgroundItems={state.backgroundItems}
            scrollRequest={null}
            onScrollRequestSettled={sampleNoop}
            surfaceVisible
            systemOverlayActive={false}
            getMessageActions={() => null}
            nextStepActions={{ canSend: false, onSend: () => false }}
            planActions={{
              epicId: EPIC_ID,
              chatId,
              canSend: false,
              pending: false,
              onImplement: () => false,
            }}
            composerOverlayHeight={lowerSurfacesHeight}
            subagentDrillIn={drillIn}
          />
          {state.snapshotLoaded ? (
            <ChatLowerDock
              tile={startupTile}
              onElement={setLowerSurfacesElement}
            >
              <div className="pointer-events-none">
                <Composer
                  taskId={chatId}
                  isActive
                  sendDisabled={false}
                  sendDisabledHint={null}
                  sendDisabledNotice="toast"
                  mentionRoots={[]}
                  runWorkingDirectory={null}
                  fallbackToGlobalMentionRoots={false}
                  currentEpicId={EPIC_ID}
                  viewTabId={VIEW_TAB_ID}
                  settingsSeed={SETTINGS}
                  fallbackSettingsSeed={SETTINGS}
                  providerFallback={NO_PROVIDER_FALLBACK}
                  onSubmitMessage={() => false}
                  onSideChat={null}
                  onSettingsChange={null}
                  activeTurnStatus={composerStatus}
                  steerCapable={false}
                  steerProtocolSupported={false}
                  autoPermissionModeProtocolSupported={null}
                  ultracodeProtocolSupported={false}
                  supplyFiles={() => null}
                  getDraftBlobBridgeSupported={() => false}
                  getActiveTurnForSteer={() => null}
                  editingQueueItemId={null}
                  onCancelQueueEdit={null}
                  hasPendingApprovals={false}
                  stopDisabled={false}
                  onStopTurn={sampleNoop}
                  workspaceControls={null}
                  workspaceAvailability={{
                    status: "ready",
                    disabledHint: null,
                  }}
                  topSpacing="normal"
                  topSlot={null}
                  restingSandbox={null}
                />
              </div>
            </ChatLowerDock>
          ) : null}
        </>
      </ComposerDropPane>
    </ComposerStartupTileContext>
  );
}

const CHAT_LAYERS: ReadonlyArray<{
  readonly chatId: string;
  readonly tileId: string;
}> = [
  { chatId: OTHER_BOT_ID, tileId: RUNNER_TILE_ID },
  { chatId: BOT_ID, tileId: RELEASE_TILE_ID },
];

/**
 * A chat's conversation in a pane's body. A chat that is not the pane's
 * selected tab stays mounted at its full size under the front one, hidden but
 * not collapsed, as the stable surface host keeps a retained body.
 */
function ChatLayer(props: {
  readonly chatId: string;
  readonly selected: boolean;
}): ReactNode {
  return (
    <div
      data-testid="chat-layer"
      data-chat-id={props.chatId}
      data-selected={props.selected ? "true" : "false"}
      aria-hidden={props.selected ? undefined : true}
      className={cn(
        "absolute inset-0 flex min-h-0 flex-col",
        !props.selected && "pointer-events-none invisible",
      )}
    >
      <TabBodySelectedContext value={props.selected}>
        <ChatPane chatId={props.chatId} />
      </TabBodySelectedContext>
    </div>
  );
}

/**
 * Where a chat's body is laid out in the stable surface host: the production
 * slot, one per tab, under the front one. Build runner's is the restore's, a
 * geometry-only slot that the dock of its restored composer fills.
 */
function StableChatSlot(props: {
  readonly tile: EpicCanvasTileRef;
  readonly paneId: string;
  readonly selected: boolean;
  readonly restored: boolean;
}): ReactNode {
  // A restored chat with no live session has no slot once it is not in front:
  // its record stays for its pending editor, with nothing presenting it.
  if (props.restored && !props.selected) return null;
  return (
    <div
      className={cn(
        "absolute inset-0",
        !props.selected && "pointer-events-none invisible",
      )}
    >
      <TabBodySelectedContext value={props.selected}>
        <TileSurfaceSlot
          node={props.tile}
          epicId={EPIC_ID}
          paneId={props.paneId}
          viewTabId={VIEW_TAB_ID}
          tabSelected={props.selected}
          canvasPaneActive
          restoreGeometryOnly={props.restored}
        />
      </TabBodySelectedContext>
    </div>
  );
}

/**
 * The contexts the hosted chat bridge restores around a chat's body in the
 * stable surface host, around a fixture body in place of the real chat tile.
 */
function renderHostedChat(environment: ReadyTileSurfaceEnvironment): ReactNode {
  return (
    <PaneSurfaceActivityContext
      value={{
        visible: environment.presentation.topLevelVisible,
        focused: environment.presentation.topLevelFocused,
      }}
    >
      <PaneVisibilityContext value={environment.presentation.topLevelVisible}>
        <PaneActivationFocusIntentContext
          value={environment.paneActivation.focusIntent}
        >
          <PaneFocusProbeContext value={environment.services.isPaneFocusedNow}>
            <PanePortalContainerContext
              value={environment.services.panePortalContainer}
            >
              <TabBodySelectedContext
                value={environment.canvasActivity.tabSelected}
              >
                <div className="flex h-full min-h-0 flex-col">
                  <RestoreVerdictBody />
                  <ChatPane chatId={environment.identity.contentId} />
                </div>
              </TabBodySelectedContext>
            </PanePortalContainerContext>
          </PaneFocusProbeContext>
        </PaneActivationFocusIntentContext>
      </PaneVisibilityContext>
    </PaneSurfaceActivityContext>
  );
}

/**
 * The task's canvas panes: each the production tab strip over a body and the
 * production pane drop zone. The first pane's body is the bot's conversation;
 * a pane a tab was split into has an empty body.
 */
export function CanvasPanes(): ReactNode {
  const root = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID]?.root ?? null,
  );
  const tilesByInstanceId = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID]?.tilesByInstanceId,
  );
  const panes = panesOf(root);
  return (
    <div className="flex min-h-0 flex-1">
      {panes.map((pane) => (
        <div
          key={pane.id}
          data-testid="canvas-pane"
          data-pane-id={pane.id}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <TabStrip
            epicId={EPIC_ID}
            tabId={VIEW_TAB_ID}
            groupId={pane.id}
            tabs={pane.tabInstanceIds.flatMap((instanceId) => {
              const tile = tilesByInstanceId?.[instanceId];
              return tile === undefined ? [] : [tile];
            })}
            activeTabId={pane.activeTabId}
            onSelectTab={() => undefined}
            onCloseTab={() => undefined}
            onPromotePreview={() => undefined}
            onSplit={() => undefined}
            onCloseGroup={() => undefined}
            onOpenBlankTab={() => undefined}
            canRenameTabs={false}
            menuHandlers={{
              onClose: () => undefined,
              onCloseOthers: () => undefined,
              onCloseRight: () => undefined,
              onCloseAll: () => undefined,
              onSplit: () => undefined,
              onRevealInSidebar: () => undefined,
              onRename: () => undefined,
            }}
          />
          <div className="relative flex min-h-0 flex-1 flex-col">
            {/* Build runner is mounted first, so it would win a tie with Release helper. */}
            {CHAT_LAYERS.map((layer) => {
              if (!pane.tabInstanceIds.includes(layer.tileId)) return null;
              const selected =
                pane.tabInstanceIds.length === 1 ||
                pane.activeTabId === layer.tileId;
              const tile = tilesByInstanceId?.[layer.tileId];
              if (!STABLE_HOST) {
                return (
                  <ChatLayer
                    key={layer.chatId}
                    chatId={layer.chatId}
                    selected={selected}
                  />
                );
              }
              return tile === undefined ? null : (
                <StableChatSlot
                  key={layer.chatId}
                  tile={tile}
                  paneId={pane.id}
                  selected={selected}
                  restored={layer.chatId === OTHER_BOT_ID && !SPLIT}
                />
              );
            })}
            <PaneDropZone
              paneId={pane.id}
              viewTabId={VIEW_TAB_ID}
              tabCount={pane.tabInstanceIds.length}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

// Bumped by `reset`: the canvas and its chats mount afresh, so Build runner's
// box registers before Release helper's whatever the test before did.
let remount: () => void = () => undefined;

export function Column(): ReactNode {
  const [generation, setGeneration] = useState(0);
  useLayoutEffect(() => {
    remount = () => setGeneration((value) => value + 1);
    return () => {
      remount = () => undefined;
    };
  }, []);
  useEffect(() => {
    for (const session of Object.values(SESSIONS)) session.open();
    window.__taskDragProbe = {
      ready: true,
      mentions: mentionedChatIds,
      chips: () => draftChips(null),
      chipsOf: (chatId) => draftChips(chatId),
      storedDraft: async (chatId) =>
        (await storedComposerRows(OWNER_ID, { epicId: EPIC_ID, chatId })).row,
      editorText,
      attachmentsOf: draftAttachmentCount,
      remountRunner,
      confirmRestore: requestConfirm,
      focusedTile: focusedTileInstanceId,
      select: selectTab,
      panes: paneTabNames,
      patchOtherBot,
      setThreadSetAside,
      reportIssueCode,
      dragging: () => useEpicDndStore.getState().activeSource !== null,
      courierSkin: () => courierSkinNow,
      reset: () => {
        for (const chatId of [BOT_ID, OTHER_BOT_ID]) {
          useComposerDraftStore
            .getState()
            .clearDraft({ epicId: EPIC_ID, chatId });
        }
        setThreadSetAside(false);
        useDesktopDialogStore.setState({
          activeDialog: null,
          reportIssueContext: null,
          reportIssueDraftContext: null,
          lastConfirmedReport: null,
        });
        seedChats();
        seedCanvas();
        remount();
      },
    };
    return () => {
      window.__taskDragProbe = undefined;
    };
  }, []);
  return (
    <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
      <RootDndProvider>
        <EpicSidebarColumn epicId={EPIC_ID} tabId={VIEW_TAB_ID} side="left" />
        <main
          data-testid="task-drag-main"
          className="relative flex min-w-0 flex-1 flex-col"
        >
          <CourierSkinMirror />
          <CanvasPanes key={STABLE_HOST ? 0 : generation} />
          {STABLE_HOST ? (
            <StableTileSurfaceHost renderRecordBody={renderHostedChat} />
          ) : null}
        </main>
      </RootDndProvider>
    </div>
  );
}

/** The window's restored chat, as the app's shell provides it at startup. */
function RestoredChatProviders(props: { readonly children: ReactNode }) {
  if (!STABLE_HOST) return props.children;
  return (
    <WindowsBridgeContext
      value={{
        bridge: null,
        hasHydrated: true,
        restoredChat: { tile: RESTORED_TILE, localHostId: HOST_ID },
      }}
    >
      <SelectedRestoredChatDraftContext value={RESTORED_BINDING}>
        {props.children}
      </SelectedRestoredChatDraftContext>
    </WindowsBridgeContext>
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
                    <RestoredChatProviders>
                      <Column />
                    </RestoredChatProviders>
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
