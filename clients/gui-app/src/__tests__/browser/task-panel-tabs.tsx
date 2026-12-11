import { useEffect, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { SidebarProvider } from "@/components/ui/sidebar";
import { ColumnEdgeContext } from "@/components/layout/column-edge-context";
import { TaskPanel } from "@/components/task-bots/task-panel/task-panel";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import {
  useTaskPanelStore,
  type TaskPanelView,
} from "@/stores/task-bots/task-panel-store";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE TASK PANEL'S TAB ROW, in real Chrome.
 *
 * The real `TaskPanel` over a task of one bot, in the two places it is drawn:
 * the desktop column (a fixed-width panel), and, with `?drawer=1`, the phone's
 * drawer (`TaskPanelDrawerContext` set, inside `data-mobile-shell-touch-scope`,
 * as `MobileTaskPanelDrawer` provides). `window.__taskPanelProbe.showView`
 * shows a view, a More one included.
 */
interface TaskPanelProbe {
  readonly ready: true;
  readonly showView: (view: TaskPanelView) => void;
}

declare global {
  interface Window {
    __taskPanelProbe?: TaskPanelProbe;
  }
}

const EPIC_ID = "task-panel-tabs-epic";
const HOST_ID = "task-panel-tabs-host";
const OWNER_ID = "task-panel-tabs-owner";
const NOW = Date.now();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-tabs",
  extra: {},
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

SESSION.store.setState({
  chats: {
    allIds: ["task-panel-tabs-bot"],
    byId: {
      "task-panel-tabs-bot": chatProjection("task-panel-tabs-bot", {
        title: "Release helper",
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "bot",
        createdAt: NOW - 120_000,
        updatedAt: NOW - 60_000,
      }),
    },
  },
});

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
const DRAWER =
  new URLSearchParams(window.location.search).get("drawer") === "1";

export function Panel(): ReactNode {
  useEffect(() => {
    window.__taskPanelProbe = {
      ready: true,
      showView: (view) => {
        useTaskPanelStore.getState().showView(VIEW_TAB_ID, view);
      },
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
  return (
    <div
      data-testid="task-panel-column"
      data-mobile-shell-touch-scope=""
      className="flex h-full w-[87%] flex-col overflow-hidden bg-background pb-safe-bottom"
    >
      <TaskPanelDrawerContext value={() => undefined}>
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
        <BrowserSessionsProvider epicId={EPIC_ID}>
          <div className="h-dvh w-full bg-canvas text-canvas-foreground">
            <Panel />
          </div>
        </BrowserSessionsProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <TabsFixture />);
