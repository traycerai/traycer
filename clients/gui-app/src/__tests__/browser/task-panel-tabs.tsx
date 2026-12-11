import { useEffect, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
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
 * THE TASK PANEL'S TAB ROW, in real Chrome.
 *
 * The real `TaskPanel` over a task of one bot, in the two places it is drawn:
 * the desktop column (a fixed-width panel), and, with `?drawer=1`, the phone's
 * drawer (`TaskPanelDrawerContext` set, inside `data-mobile-shell-touch-scope`,
 * as `MobileTaskPanelDrawer` provides). `window.__taskPanelProbe.showView`
 * shows a view, a More one included, and `?view=<tab>` opens on one. The task
 * holds two artifacts (their rows show a time and a menu), one skill and one
 * running terminal (the Open tab).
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
// The host serves the legacy terminal list: its rows rename through
// `terminal.rename`.
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 6 },
});
const TERMINAL_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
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
  handlers: TERMINAL_HANDLERS,
});

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-tabs",
  extra: TERMINAL_HANDLERS,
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
  artifact("task-panel-tabs-plan", "Release plan", 3_600_000),
  artifact("task-panel-tabs-notes", "Rollout notes", 7_200_000),
  // A skill: its file sits at `skills/<name>/SKILL.md`, which Skills lists and
  // Artifacts leaves out.
  {
    ...artifact("task-panel-tabs-skill", "SKILL.md", 10_800_000),
    relativePath: "skills/greeter/SKILL.md",
  },
];

SESSION.store.setState({
  artifacts: {
    allIds: ARTIFACTS.map((entry) => entry.id),
    byId: Object.fromEntries(ARTIFACTS.map((entry) => [entry.id, entry])),
  },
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
// `?font=15` sets the root font to the app's default 15px interface size, in
// which rem-based padding is smaller than at the page's 16px.
const ROOT_FONT_PX = new URLSearchParams(window.location.search).get("font");
if (ROOT_FONT_PX !== null) {
  document.documentElement.style.fontSize = `${ROOT_FONT_PX}px`;
}

const OPENING_VIEW = new URLSearchParams(window.location.search).get("view");
if (OPENING_VIEW !== null) {
  useTaskPanelStore
    .getState()
    .showView(VIEW_TAB_ID, OPENING_VIEW as TaskPanelView);
}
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
