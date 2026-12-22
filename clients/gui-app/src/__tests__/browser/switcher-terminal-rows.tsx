import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { LazyMotion, domMax } from "motion/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MobileTileChooserPane } from "@/components/epic-canvas/mobile/mobile-tile-chooser-pane";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  createFixtureMessengerFactory,
  createFixtureSessionHostClient,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "../../../../mobile/src/web/index.native.css";

/**
 * Production's empty primary tile chooser on a seeded task's Terminals list,
 * with enough running sessions to scroll at every phone size. The host answers
 * the same legacy `terminal.list` call used by the task panel.
 *
 * `?app=1` is the installed phone app (a side panel, always touch); without it
 * the sheet is a browser's at phone width, touch or mouse as the browser says.
 * `?theme=dark` switches to dark mode. `__terminalRowsProbe` reads the ids of
 * the tiles the task has open, which a tap on a row adds to.
 */
declare global {
  interface Window {
    __terminalRowsProbe?: {
      readonly openTileIds: () => ReadonlyArray<string>;
    };
  }
}

const params = new URLSearchParams(window.location.search);
const DARK = params.get("theme") === "dark";
if (params.get("app") === "1") {
  setMobileApp(true);
  setMobileAppPlatform("ios");
  setPhoneLayoutOnly(true);
}
useSettingsStore.getState().setTheme(DARK ? "dark" : "light");

const EPIC_ID = "terminal-rows-epic";
const HOST_ID = mockLocalHostEntry.hostId;
recordNegotiatedHostManifest(HOST_ID, {
  "terminal.list": { major: 1, minor: 0 },
});
const NOW = 1_800_000_000_000;
const TERMINALS = [
  "API contract tests",
  "Web app dev server",
  "Mobile simulator logs",
  "Release branch watcher with a deliberately very long title to check truncation",
  "Database migration review",
  "Playwright browser run",
  "TypeScript incremental check",
  "Desktop packaging",
  "Accessibility audit",
  "Storybook preview",
  "Worker queue monitor",
  "Local docs server",
  "Search indexing task",
  "Checkout integration tests",
  "GraphQL code generation",
  "Dependency update review",
  "Build cache inspection",
  "Notification service",
  "Feature flag rollout",
  "Design token sync",
  "Translation validation",
  "Metrics dashboard",
  "Smoke test session",
  "Background cleanup job",
];
const sessions = TERMINALS.map((title, index) => ({
  sessionId: `switcher-terminal-${String(index + 1)}`,
  scope: { kind: "epic" as const, epicId: EPIC_ID },
  sessionKind: "terminal" as const,
  cwd: "/home/fixture/work",
  shellCommand: "/bin/zsh",
  shellArgs: [],
  cols: 80,
  rows: 24,
  status: "running" as const,
  exitCode: null,
  createdAt: NOW - index * 1_000,
  title,
  currentCwd: "/home/fixture/work",
  lifecycleOwner: "manager" as const,
}));
const TERMINAL_HANDLERS: MockHandlerMap<HostRpcRegistry> = {
  "terminal.list": () => ({ sessions, homeCwd: "/home/fixture" }),
};

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useLeftPanelStore.getState().setActivePanelId(tabId, "terminals");
window.__terminalRowsProbe = {
  openTileIds: () =>
    Object.values(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    ).flatMap((tile) => (tile === undefined ? [] : [tile.id])),
};

function makeMeta(): EarlyMetaEpic {
  return {
    epicLight: {
      id: EPIC_ID,
      title: "Terminal rows",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "fixture-user",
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
  { epicId: EPIC_ID, userId: null, context: makeMeta() },
  HOST_ID,
);
handleHostIds.set(SESSION, HOST_ID);
const SESSION_HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "switcher-terminal-rows-session",
  bearerToken: "tok-1",
  handlers: TERMINAL_HANDLERS,
});
const messengerFactory: MessengerFactory<HostRpcRegistry> =
  createFixtureMessengerFactory({
    requestIdPrefix: "switcher-terminal-rows",
    extra: TERMINAL_HANDLERS,
  });
const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.traycer.invalid/sign-in",
  authnBaseUrl: "http://127.0.0.1:1",
  localHost: {
    hostId: "fixture-host",
    websocketUrl: "ws://127.0.0.1:1/rpc",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const router = createRouter({
  routeTree: createRootRoute({ component: () => null }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

export function TerminalRowsChooser() {
  return (
    <MobileTileChooserPane
      epicId={EPIC_ID}
      tabId={tabId}
      slot="primary"
      onClose={null}
    />
  );
}

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(
  <RouterContextProvider router={router}>
    <LazyMotion features={domMax}>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-testid="fixture-runtime-fallback" />}
          >
            <TooltipProvider>
              <ResolvedThemeContext
                value={{
                  resolvedTheme: DARK ? "dark" : "light",
                  themePreset: "neutral",
                }}
              >
                <EpicSessionContext value={SESSION}>
                  <EpicSessionHostClientContext value={SESSION_HOST_CLIENT}>
                    <TerminalRowsChooser />
                  </EpicSessionHostClientContext>
                </EpicSessionContext>
              </ResolvedThemeContext>
            </TooltipProvider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </LazyMotion>
  </RouterContextProvider>,
);
