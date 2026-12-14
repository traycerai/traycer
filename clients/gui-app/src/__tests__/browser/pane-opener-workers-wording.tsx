import { createRoot } from "react-dom/client";
import { LazyMotion, domMax } from "motion/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { NotificationConsumptionContext } from "@/components/notifications/notification-consumption-context";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { makeBlankTileRef } from "@/stores/epics/canvas/tile-schema/blank-tile";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE PANE OPENER AND THE WORKER OFFICE TAB, in dark, in real Chrome.
 *
 * The production `TabStrip` over a pane holding one blank tab, and the
 * production `PaneOpener` as that tab's body. The task holds three workers, one
 * idle, one mid-turn and one working in the background, so the "Workers"
 * sub-page shows every status label. Choosing "Worker office" at the root
 * replaces the blank tab with the real "Worker office" tab in the same strip.
 *
 * Mounts the same real providers as `task-pane-tab-marks.tsx`. Driven by
 * `browser-tests/pane-opener-workers-wording.spec.ts`.
 */

useSettingsStore.getState().setTheme("dark");

const EPIC_ID = "pane-opener-workers-epic";
const VIEW_TAB_ID = "pane-opener-workers-view-tab";
const GROUP_ID = "pane-opener-workers-group";
const FIXTURE_HOST_ID = "fixture-host";
const NOW = Date.now();

const FIXTURE_LOCAL_HOST: LocalHostSnapshot = {
  hostId: FIXTURE_HOST_ID,
  websocketUrl: "ws://127.0.0.1:1/rpc",
  version: "0.0.0-fixture",
  pid: 1,
  systemHostName: "fixture",
  displayName: "fixture",
  availability: "available",
};

const fixtureStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

// No handlers: an unanswered call rejects with a `HostRpcError`, which the
// opener treats as "nothing to show", so the fixture needs no network.
const fixtureMessengerFactory: MessengerFactory<HostRpcRegistry> = (args) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry: args.registry,
    requestId: () => `fixture-req-${Math.random().toString(36).slice(2, 8)}`,
    handlers: {},
  });

function worker(id: string, title: string): ChatProjection {
  return {
    id,
    title,
    parentId: null,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    userId: null,
    ownedByViewer: true,
    hostId: FIXTURE_HOST_ID,
    pendingMove: false,
    isTitleEditedByUser: false,
    docResident: false,
    archivedAt: null,
    settings: null,
    chatKind: "agent",
  };
}

const CHATS: ReadonlyArray<ChatProjection> = [
  worker("worker-idle", "Idle worker"),
  worker("worker-running", "Running worker"),
  worker("worker-background", "Background worker"),
];

const blankTile = makeBlankTileRef();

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
        tabInstanceIds: [blankTile.instanceId],
        activeTabId: blankTile.instanceId,
        previewTabId: null,
        activationHistory: [blankTile.instanceId],
      },
      tilesByInstanceId: { [blankTile.instanceId]: blankTile },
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
  factories: {
    streamClientFactory: fixtureStreamClientFactory,
    laneSelection: null,
  },
  writeCommand: null,
});
epicHandle.store.setState({
  chats: {
    allIds: CHATS.map((entry) => entry.id),
    byId: Object.fromEntries(CHATS.map((entry) => [entry.id, entry])),
  },
});
// The opener reads the task's projection and activity through the registry.
__getOpenEpicRegistryForTests().acquire(EPIC_ID, () => epicHandle);
__setAgentActivityStateForTests(
  {
    [EPIC_ID]: {
      working: ["worker-running", "worker-background"],
      turn: ["worker-running"],
    },
  },
  "local",
  "connected",
);

const router: KeybindingRouter = {
  getPathname: () => "/",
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

const fixtureRemoteFetcher: RemoteHostFetcher = () =>
  Promise.resolve({ kind: "hosts", entries: [] });

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

// Exported (though nothing imports it) because `react(only-export-components)`
// requires an export from a file with components, as `chat-scroll-model.tsx`'s
// `Fixture` is.
export function Pane() {
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  if (
    canvas === undefined ||
    canvas.root === null ||
    canvas.root.kind !== "pane"
  )
    return null;
  const pane = canvas.root;
  const tabs = pane.tabInstanceIds.flatMap((instanceId) => {
    const tile = canvas.tilesByInstanceId[instanceId];
    return tile === undefined ? [] : [tile];
  });
  const activeTab = tabs.find((tile) => tile.instanceId === pane.activeTabId);
  return (
    <div className="flex h-full w-full flex-col bg-background text-foreground">
      <TabStrip
        epicId={EPIC_ID}
        tabId={VIEW_TAB_ID}
        groupId={GROUP_ID}
        tabs={tabs}
        activeTabId={pane.activeTabId}
        taskPane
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
      <div className="min-h-0 flex-1">
        {activeTab?.type === "blank" ? (
          <PaneOpener
            epicId={EPIC_ID}
            tabId={VIEW_TAB_ID}
            groupId={GROUP_ID}
            active
          />
        ) : null}
      </div>
    </div>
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
          remoteFetcher={fixtureRemoteFetcher}
          fallback={<div data-testid="fixture-runtime-fallback" />}
        >
          <TooltipProvider>
            <NotificationConsumptionContext.Provider value={() => undefined}>
              <EpicSessionContext.Provider value={epicHandle}>
                <CommandPaletteRouterContext.Provider value={router}>
                  <DndContext>
                    <Pane />
                  </DndContext>
                </CommandPaletteRouterContext.Provider>
              </EpicSessionContext.Provider>
            </NotificationConsumptionContext.Provider>
          </TooltipProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  </LazyMotion>,
);
