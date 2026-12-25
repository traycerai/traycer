import { useEffect, type ReactNode } from "react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostNotificationsCloudFeedRowV17 } from "@traycer/protocol/host/notifications/contracts";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { NotificationConsumptionContext } from "@/components/notifications/notification-consumption-context";
import { BotTabStatesScope } from "@/components/task-bots/bot-tab-states-scope";
import {
  DEFAULT_ARRANGEMENT,
  type HighlightUnread,
} from "@/lib/layout/layout-arrangement";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import {
  __setAgentActivityStateForTests,
  __setHostAgentActivityHealthForTests,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import type {
  ArtifactsSlice,
  ChatsSlice,
} from "@/stores/epics/open-epic/types";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureSessionHostClient,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { createPageQueryClient } from "./page-query-client";
import { feedRowInChat } from "./side-tab-strip-seed";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * "Highlight unread messages" on the three surfaces that show a bold name,
 * side by side and in real Chrome: the task list (`SideTabStrip`), the open
 * task's Bots panel (`EpicSidebarColumn`) and the tabs of its canvas
 * (`TabStrip`), each the real component reading one cloud feed.
 *
 * In "Release 4.2", "Release helper" sent a must-read message, "Docs writer" a
 * skippable one and "Triage helper" nothing. "Docs refresh" holds only a
 * skippable message, "Checkout flow" a question and "Billing export" nothing.
 *
 * `?theme=dark|light` and `?highlight=all|worth-reading` set the start;
 * `window.__unreadHighlight.set` changes the setting on the mounted page.
 */
declare global {
  interface Window {
    __unreadHighlight?: { readonly set: (value: HighlightUnread) => void };
  }
}

const PARAMS = new URLSearchParams(window.location.search);
const EPIC_ID = "release-epic";
const DOCS_EPIC_ID = "docs-epic";
const QUESTION_EPIC_ID = "checkout-epic";
const QUIET_EPIC_ID = "billing-epic";
const GROUP_ID = "unread-highlight-pane";
/** The host `feedRowInChat` files its rows under. */
const HOST_ID = "host-a";
const VIEWER_ID = "unread-highlight-viewer";
const NOW = Date.now();

function setHighlight(value: HighlightUnread): void {
  const { arrangement, setArrangement } = useLayoutStore.getState();
  setArrangement({ ...arrangement, highlightUnread: value });
}

useSettingsStore
  .getState()
  .setTheme(PARAMS.get("theme") === "light" ? "light" : "dark");
useLayoutStore.setState({
  arrangement: {
    ...DEFAULT_ARRANGEMENT,
    tabStripPlacement: "left",
    sidebarSide: "left",
    highlightUnread:
      PARAMS.get("highlight") === "worth-reading" ? "worth-reading" : "all",
  },
});
useAuthStore.getState().setSignedIn(
  {
    userId: VIEWER_ID,
    userName: "Ada Lovelace",
    email: "ada@example.com",
    avatarUrl: null,
  },
  { userId: VIEWER_ID, username: "ada" },
  [],
);

// ── The task list ───────────────────────────────────────────────────────────

function taskRef(id: string, name: string): TabRef {
  useEpicCanvasStore.getState().seedEpic(id, { tabId: id, name }, []);
  return { kind: "epic", id };
}

const releaseRef = taskRef(EPIC_ID, "Release 4.2");
const TASK_REFS = [
  releaseRef,
  taskRef(DOCS_EPIC_ID, "Docs refresh"),
  taskRef(QUESTION_EPIC_ID, "Checkout flow"),
  taskRef(QUIET_EPIC_ID, "Billing export"),
];
installTabSyncCoordinator({ readyPromise: Promise.resolve() });
useTabsStore.setState({
  version: 2,
  items: TASK_REFS.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
  activeItemId: tabItemId(releaseRef),
  stripOrder: TASK_REFS,
  systemTabs: { history: null, settings: null },
});
__setAgentActivityStateForTests({}, "local", "connected");
// The computer has said what its agents are doing, so no surface warns that
// their status may be out of date.
__setHostAgentActivityHealthForTests(HOST_ID, {
  connectionStatus: "open",
  servedBy: "local",
  cloudSyncStatus: null,
  stateFrameSeenThisEpoch: true,
  settled: true,
});

// ── The open task: its bots, and each bot's tab ─────────────────────────────

const BOTS = [
  { id: `${EPIC_ID}-helper`, title: "Release helper" },
  { id: `${EPIC_ID}-writer`, title: "Docs writer" },
  { id: `${EPIC_ID}-triage`, title: "Triage helper" },
];
const CHATS = BOTS.map((bot, index) =>
  chatProjection(bot.id, {
    title: bot.title,
    hostId: HOST_ID,
    // A tab shows the state of a bot only where its viewer owns the chat.
    userId: VIEWER_ID,
    chatKind: "bot",
    createdAt: NOW - 3_600_000 + index * 1000,
    updatedAt: NOW - (index + 1) * 60_000,
  }),
);
const CHATS_SLICE: ChatsSlice = {
  allIds: CHATS.map((chat) => chat.id),
  byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
};
const NO_ARTIFACTS: ArtifactsSlice = { allIds: [], byId: {} };

const META: EarlyMetaEpic = {
  epicLight: {
    id: EPIC_ID,
    title: "Release 4.2",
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
const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: META,
});
handleHostIds.set(SESSION, HOST_ID);
SESSION.store.setState({
  tree: projectTreeSlice(NO_ARTIFACTS, CHATS_SLICE),
  artifacts: NO_ARTIFACTS,
  chats: CHATS_SLICE,
});

const TILES: ReadonlyArray<EpicCanvasTileRef> = BOTS.map((bot) => ({
  id: bot.id,
  instanceId: `${bot.id}-tile`,
  type: "chat",
  name: bot.title,
  hostId: HOST_ID,
}));
useEpicCanvasStore.setState((state) => ({
  canvasByTabId: {
    ...state.canvasByTabId,
    [EPIC_ID]: {
      activePaneId: GROUP_ID,
      root: {
        kind: "pane",
        id: GROUP_ID,
        tabInstanceIds: TILES.map((tile) => tile.instanceId),
        activeTabId: TILES[0].instanceId,
        previewTabId: null,
        activationHistory: TILES.map((tile) => tile.instanceId),
      },
      tilesByInstanceId: Object.fromEntries(
        TILES.map((tile) => [tile.instanceId, tile]),
      ),
      sizesByGroupId: {},
    },
  },
}));
useLeftPanelStore.getState().setActivePanelIdAndExpand(EPIC_ID, "bots");
// The store is persisted, so the section is set rather than toggled.
useLeftPanelStore.setState({
  panelSectionCollapsedByPanelId: { artifacts: true },
});

// ── The cloud feed ──────────────────────────────────────────────────────────

/** A finished turn's row whose reply the bot marked with `reading`. */
function reply(input: {
  readonly epicId: string;
  readonly chat: string;
  readonly minutesAgo: number;
  readonly reading: "must_read" | "skippable";
}): HostNotificationsCloudFeedRowV17 {
  const row = feedRowInChat(
    {
      epicId: input.epicId,
      minutesAgo: input.minutesAgo,
      kind: { stopped: "done" },
    },
    input.chat,
  );
  const { chatId } = row.entry;
  if (chatId === null) throw new Error(`${row.entryId} names no chat`);
  return {
    ...row,
    entry: {
      ...row.entry,
      payload: {
        kind: "chat",
        epicId: input.epicId,
        chatId,
        agentName: "Agent",
        taskTitle: input.epicId,
        outcome: "completed",
        personReply: { preview: "Done", count: 1, reading: input.reading },
      },
    },
  };
}

const ROWS: ReadonlyArray<HostNotificationsCloudFeedRowV17> = [
  reply({
    epicId: EPIC_ID,
    chat: "helper",
    minutesAgo: 2,
    reading: "must_read",
  }),
  reply({
    epicId: EPIC_ID,
    chat: "writer",
    minutesAgo: 5,
    reading: "skippable",
  }),
  reply({
    epicId: DOCS_EPIC_ID,
    chat: "writer",
    minutesAgo: 12,
    reading: "skippable",
  }),
  feedRowInChat(
    {
      epicId: QUESTION_EPIC_ID,
      minutesAgo: 7,
      kind: { prompt: "interview", agentTitle: "Copy agent" },
    },
    "chat",
  ),
];
useCloudNotificationsStore.getState().applySnapshot({
  rows: [...ROWS],
  summary: {
    totalCount: ROWS.length,
    unreadCount: ROWS.length,
    attentionCount: 1,
  },
  version: 1,
});

// ── The page ────────────────────────────────────────────────────────────────

const queryClient = createPageQueryClient();
// The computer the bots live on, listed so their rows are not drawn as away.
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "2.0.0",
    pid: 1,
    systemHostName: "studio.local",
    displayName: "Studio",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "unread-highlight",
  extra: {
    "host.status": () => ({
      ready: true,
      hostVersion: "2.0.0",
      protocolVersion: { major: 1, minor: 2 },
      busy: false,
      busySessionCount: 0,
      updateProgress: null,
      busyBreakdown: null,
      updateOperation: null,
      updateTransaction: null,
      storeFormats: null,
      install: null,
      processMemory: null,
      crossHostMessaging: null,
      sessions: null,
      updatesExternallyManaged: null,
      previousExit: null,
      recordsHub: false,
    }),
  },
});
const sessionHostClient = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "unread-highlight-session",
  bearerToken: "token",
  handlers: {},
});

function Surfaces(): ReactNode {
  return (
    <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground md:bg-shell-ground">
      <RootDndProvider>
        <div data-testid="task-list" className="flex h-full shrink-0">
          <SideTabStrip edge="left" ownsTitleBar={false} />
        </div>
        <div data-testid="bots-panel" className="flex h-full shrink-0">
          <EpicSidebarColumn epicId={EPIC_ID} tabId={EPIC_ID} side="left" />
        </div>
        <main className="flex min-w-0 flex-1 flex-col bg-background">
          <BotTabStatesScope epicId={EPIC_ID}>
            <TabStrip
              epicId={EPIC_ID}
              tabId={EPIC_ID}
              groupId={GROUP_ID}
              tabs={TILES}
              activeTabId={TILES[0].instanceId}
              onSelectTab={() => undefined}
              onCloseTab={() => undefined}
              onPromotePreview={() => undefined}
              onSplit={() => undefined}
              onCloseGroup={() => undefined}
              onOpenBlankTab={() => undefined}
              taskPane={false}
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
          </BotTabStatesScope>
        </main>
      </RootDndProvider>
    </div>
  );
}

export function Page(): ReactNode {
  useEffect(() => {
    window.__unreadHighlight = { set: setHighlight };
    return () => {
      window.__unreadHighlight = undefined;
    };
  }, []);
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <NotificationFeedModeContext.Provider value="cloud">
        <NotificationConsumptionContext.Provider value={() => undefined}>
          <FixtureOrganizationContext>
            <EpicSessionContext value={SESSION}>
              <EpicSessionHostClientContext value={sessionHostClient}>
                <EpicViewTabContext value={EPIC_ID}>
                  <TabHostContext value={HOST_ID}>
                    <Surfaces />
                  </TabHostContext>
                </EpicViewTabContext>
              </EpicSessionHostClientContext>
            </EpicSessionContext>
          </FixtureOrganizationContext>
        </NotificationConsumptionContext.Provider>
      </NotificationFeedModeContext.Provider>
    </FixtureProviders>
  );
}

mountFixturePage(() => <Page />);
