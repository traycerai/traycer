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
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import "@/index.css";

/**
 * THE MARKS ON THE BOTS PANE'S TABS, in real Chrome.
 *
 * The production `TabStrip` in a task pane (`taskPane`) over a task whose
 * chats are one of each kind, each open as a tab:
 *
 * - `bot-1`: a bot, which wears its own mascot;
 * - `thread-1`: a thread of that bot, which wears the thread mark;
 * - `agent-idle`: an agent at rest, which wears the worker mark;
 * - `agent-working`: an agent mid-turn, whose status spinner takes the mark's
 *   place.
 *
 * Mounts the same real providers as `canvas-tab-strip-overflow.tsx`. Driven by
 * `browser-tests/task-pane-tab-marks.spec.ts`.
 */

const EPIC_ID = "task-pane-marks-epic";
const VIEW_TAB_ID = "task-pane-marks-view-tab";
const GROUP_ID = "task-pane-marks-group";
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

const fixtureMessengerFactory: MessengerFactory<HostRpcRegistry> = (args) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry: args.registry,
    requestId: () => `fixture-req-${Math.random().toString(36).slice(2, 8)}`,
    // No handlers registered: this fixture's blank tab never issues an RPC
    // (reachability short-circuits on the unknown-host placeholder before
    // reaching the directory, and nothing else in the strip queries a host
    // for a blank tile). An unhandled call would reject with a
    // `HostRpcError`, not throw synchronously, so leaving this empty is safe
    // even if some future tab kind starts one.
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
    userId: null,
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
  chat("bot-1", "Builder bot", { chatKind: "bot" }),
  chat("thread-1", "Review thread", { chatKind: "thread", threadOf: "bot-1" }),
  chat("agent-idle", "Idle agent", { chatKind: "agent", parentId: "bot-1" }),
  chat("agent-working", "Working agent", {
    chatKind: "agent",
    parentId: "bot-1",
  }),
];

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
// The chat icon reads the task's activity through the registry.
__getOpenEpicRegistryForTests().acquire(EPIC_ID, () => epicHandle);
__setAgentActivityStateForTests(
  { [EPIC_ID]: { working: ["agent-working"], turn: ["agent-working"] } },
  "local",
  "connected",
);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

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
              <EpicSessionContext.Provider value={epicHandle}>
                <DndContext>
                  <TabStrip
                    epicId={EPIC_ID}
                    tabId={VIEW_TAB_ID}
                    groupId={GROUP_ID}
                    tabs={TILES}
                    activeTabId={TILES[0].instanceId}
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
                </DndContext>
              </EpicSessionContext.Provider>
            </NotificationConsumptionContext.Provider>
          </TooltipProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  </LazyMotion>,
);
