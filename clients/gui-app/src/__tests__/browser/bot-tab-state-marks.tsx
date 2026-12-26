import { createRoot } from "react-dom/client";
import { useState, type ReactNode } from "react";
import { LazyMotion, domMax } from "motion/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  __setAgentActivityStateForTests,
  __setHostAgentActivityHealthForTests,
} from "@/stores/agent-activity-store";
import { NotificationConsumptionContext } from "@/components/notifications/notification-consumption-context";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import {
  BotTabStatesContext,
  createBotTabStatesStore,
} from "@/components/task-bots/bot-tab-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * Bot tab state marks in the production task canvas strip, in real Chrome.
 *
 * Status derivation is pinned in jsdom. This browser fixture seeds the store
 * directly so Chrome can measure the production strip's layout and paint.
 */

const EPIC_ID = "bot-tab-state-marks-epic";
const VIEW_TAB_ID = "bot-tab-state-marks-view-tab";
const GROUP_ID = "bot-tab-state-marks-group";
const FIXTURE_HOST_ID = "fixture-host";
const FIXTURE_OWNER_ID = "fixture-owner";
const NOW = Date.now();
const WIDTH_TITLES = {
  short: "X",
  ordinary: "Ordinary worker",
  capped:
    "A capped worker title long enough to reach the maximum canvas tab width",
} as const;
const THEME = new URLSearchParams(window.location.search).get("theme");
const TASK_PANE =
  new URLSearchParams(window.location.search).get("taskPane") === "1";
const RENAME_FIXTURE =
  new URLSearchParams(window.location.search).get("rename") === "1";
if (THEME === "dark" || THEME === "light") {
  useSettingsStore.getState().setTheme(THEME);
}

const FIXTURE_LOCAL_HOST: LocalHostSnapshot = {
  hostId: FIXTURE_HOST_ID,
  websocketUrl: "ws://127.0.0.1:1/rpc",
  version: "0.0.0-fixture",
  pid: 1,
  systemHostName: "fixture",
  displayName: "fixture",
  availability: "available",
};

const fixtureMessengerFactory: MessengerFactory<HostRpcRegistry> = (args) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry: args.registry,
    requestId: () => `fixture-req-${Math.random().toString(36).slice(2, 8)}`,
    handlers: {},
  });

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return {
    id,
    title,
    parentId: null,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    userId: FIXTURE_OWNER_ID,
    ownedByViewer: true,
    hostId: FIXTURE_HOST_ID,
    pendingMove: false,
    isTitleEditedByUser: false,
    docResident: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

const CHATS: ReadonlyArray<ChatProjection> = [
  chat("bot-working", "Working bot", { chatKind: "bot" }),
  chat("bot-reply", "Reply bot", { chatKind: "bot" }),
  chat("bot-approval", "Approval bot", { chatKind: "bot" }),
  chat(
    "bot-failed",
    RENAME_FIXTURE
      ? "Failed bot title long enough to test editor spacing"
      : "Failed bot",
    { chatKind: "bot" },
  ),
  chat("bot-idle", "Idle bot", { chatKind: "bot" }),
  chat("bot-unread", "Unread bot", { chatKind: "bot" }),
  chat("thread-tab", "Thread tab", {
    chatKind: "thread",
    threadOf: "bot-reply",
  }),
  chat("thread-coverage", "Idle coverage thread", {
    chatKind: "thread",
    threadOf: "bot-reply",
  }),
  chat("worker-tab", "Worker tab", {
    chatKind: "agent",
    parentId: "thread-tab",
  }),
  ...Object.entries(WIDTH_TITLES).flatMap(([length, title]) => [
    chat(`worker-width-${length}`, title, {
      chatKind: "agent",
      parentId: "thread-tab",
    }),
    chat(`plain-width-${length}`, title, {}),
  ]),
];

// The plain chats' tabs have no row in the task, so no mark decides them:
// they wear the ordinary chat icon and hold the same state slot.
const PLACED_CHATS = CHATS.filter(
  (entry) => !entry.id.startsWith("plain-width-"),
);

const TILES: ReadonlyArray<EpicCanvasTileRef> = CHATS.map((entry) => ({
  id: entry.id,
  instanceId: `${entry.id}-tile`,
  type: "chat",
  name: entry.title,
  hostId: FIXTURE_HOST_ID,
}));

useEpicCanvasStore.setState({
  tabsById: {
    [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC_ID, name: "Task" },
  },
  canvasByTabId: {
    [VIEW_TAB_ID]: {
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
        TILES.map((tile) => [tile.instanceId, tile] as const),
      ),
      sizesByGroupId: {},
    },
  },
});

const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.traycer.invalid/sign-in",
  authnBaseUrl: "http://127.0.0.1:1",
  localHost: FIXTURE_LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const epicHandle = openStoreForTest({
  epicId: EPIC_ID,
  userId: null,
  factories: silentLaneFactories(),
  writeCommand: null,
});
epicHandle.store.setState({
  chats: {
    allIds: PLACED_CHATS.map((entry) => entry.id),
    byId: Object.fromEntries(PLACED_CHATS.map((entry) => [entry.id, entry])),
  },
});
// An unmounted, untagged tab shows the state of a row its viewer owns.
useAuthStore.setState({
  profile: {
    userId: FIXTURE_OWNER_ID,
    userName: "Fixture owner",
    email: "fixture-owner@example.test",
  },
});
// The chat icon reads the task's activity through the registry.
__getOpenEpicRegistryForTests().acquire(EPIC_ID, () => epicHandle);
__setAgentActivityStateForTests(
  {
    [EPIC_ID]: {
      working: ["bot-working", "thread-tab"],
      turn: ["bot-working"],
    },
  },
  "local",
  "connected",
);
const botTabStates = createBotTabStatesStore();
botTabStates.setState(
  new Map([
    [
      "bot-working",
      {
        mark: "working",
        hostId: FIXTURE_HOST_ID,
        ownerUserId: FIXTURE_OWNER_ID,
      },
    ],
    [
      "bot-reply",
      { mark: "reply", hostId: FIXTURE_HOST_ID, ownerUserId: FIXTURE_OWNER_ID },
    ],
    [
      "bot-approval",
      {
        mark: "approval",
        hostId: FIXTURE_HOST_ID,
        ownerUserId: FIXTURE_OWNER_ID,
      },
    ],
    [
      "bot-failed",
      {
        mark: "failed",
        hostId: FIXTURE_HOST_ID,
        ownerUserId: FIXTURE_OWNER_ID,
      },
    ],
  ]),
  true,
);
const fixtureChatIndicators = {
  "bot-unread": {
    pendingFork: false,
    pendingApproval: false,
    pendingInterview: false,
    unreadFailure: false,
    unreadDone: true,
    unreadCount: 1,
    unreadWorthReading: true,
  },
  "worker-tab": {
    pendingFork: false,
    pendingApproval: true,
    pendingInterview: false,
    unreadFailure: false,
    unreadDone: false,
    unreadCount: 0,
    unreadWorthReading: false,
  },
};
const notificationIndicators = createNotificationIndicatorsStore({
  epics: {},
  chats: fixtureChatIndicators,
  byOriginHostId: {
    [FIXTURE_HOST_ID]: { epics: {}, chats: fixtureChatIndicators },
  },
});

declare global {
  interface Window {
    __setBotTabMark(
      chatId: string,
      mark: "failed" | "reply" | "approval" | "working" | null,
    ): void;
    __setWorkerFailure(chatId: string, failed: boolean): void;
    __setThreadHostServed(served: boolean): void;
    __activateBotTab(tileInstanceId: string): void;
  }
}
window.__setBotTabMark = (chatId, mark) => {
  botTabStates.setState((previous) => {
    const next = new Map(previous);
    if (mark === null) next.delete(chatId);
    else
      next.set(chatId, {
        mark,
        hostId: FIXTURE_HOST_ID,
        ownerUserId: FIXTURE_OWNER_ID,
      });
    return next;
  }, true);
};
window.__setWorkerFailure = (chatId, failed) => {
  const indicator = {
    pendingFork: false,
    pendingApproval: false,
    pendingInterview: false,
    unreadFailure: failed,
    unreadDone: false,
    unreadCount: failed ? 1 : 0,
    unreadWorthReading: false,
  };
  notificationIndicators.setState((previous) => {
    const origin = previous.byOriginHostId?.[FIXTURE_HOST_ID] ?? {
      epics: {},
      chats: {},
    };
    return {
      ...previous,
      chats: { ...previous.chats, [chatId]: indicator },
      byOriginHostId: {
        ...previous.byOriginHostId,
        [FIXTURE_HOST_ID]: {
          ...origin,
          chats: { ...origin.chats, [chatId]: indicator },
        },
      },
    };
  });
};
window.__setThreadHostServed = (served) => {
  __setHostAgentActivityHealthForTests(FIXTURE_HOST_ID, {
    connectionStatus: served ? "open" : "closed",
    servedBy: served ? "local" : null,
    cloudSyncStatus: null,
    stateFrameSeenThisEpoch: served,
    settled: served,
  });
};
window.__activateBotTab = (tileInstanceId) => {
  useEpicCanvasStore
    .getState()
    .setActiveTileTab(VIEW_TAB_ID, GROUP_ID, tileInstanceId);
};

const queryClient = createPageQueryClient();

export function FixtureTabStrip(): ReactNode {
  const [activeTabId, setActiveTabId] = useState(TILES[0].instanceId);
  return (
    <TabStrip
      epicId={EPIC_ID}
      tabId={VIEW_TAB_ID}
      groupId={GROUP_ID}
      tabs={TILES}
      activeTabId={activeTabId}
      onSelectTab={(_groupId, tabId) => {
        setActiveTabId(tabId);
        useEpicCanvasStore
          .getState()
          .setActiveTileTab(VIEW_TAB_ID, _groupId, tabId);
      }}
      onCloseTab={() => undefined}
      onPromotePreview={() => undefined}
      onSplit={() => undefined}
      onCloseGroup={() => undefined}
      onOpenBlankTab={() => undefined}
      taskPane={TASK_PANE}
      canRenameTabs={RENAME_FIXTURE}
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
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
createRoot(container).render(
  <LazyMotion features={domMax}>
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={fixtureMessengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-testid="fixture-runtime-fallback" />}
        >
          <TooltipProvider>
            <NotificationConsumptionContext.Provider value={() => undefined}>
              <NotificationIndicatorsContext value={notificationIndicators}>
                <EpicSessionContext.Provider value={epicHandle}>
                  <BotTabStatesContext value={botTabStates}>
                    <DndContext>
                      <FixtureTabStrip />
                    </DndContext>
                  </BotTabStatesContext>
                </EpicSessionContext.Provider>
              </NotificationIndicatorsContext>
            </NotificationConsumptionContext.Provider>
          </TooltipProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  </LazyMotion>,
);
