import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { MobileEpicTileView } from "@/components/epic-canvas/mobile/mobile-epic-tile-view";
import { systemBack } from "./system-back";
import { useSystemBack } from "@/components/layout/shell/use-system-back";
import { useMobileEdgeSwipes } from "@/components/layout/shell/use-mobile-edge-swipes";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { setRailVisibilityOverride } from "@/lib/layout/rail-view";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";
import { LazyMotion, domMax } from "motion/react";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "../../../../mobile/src/web/index.native.css";
import { createPageQueryClient } from "./page-query-client";

/** Production split view with mocked host transport for browser touch checks. */
const EPIC_ID = "fixture-epic";
const FIXTURE_HOST_ID = "fixture-host";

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

// Portalled selector content reads the resolved theme from this context.
const RESOLVED_THEME = {
  resolvedTheme: "dark",
  themePreset: "neutral",
} as const;

const TILE: EpicCanvasTileRef = {
  id: "fixture-spec",
  instanceId: "fixture-spec-inst",
  type: "spec",
  name: "Fixture",
  hostId: FIXTURE_HOST_ID,
};

const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.traycer.invalid/sign-in",
  authnBaseUrl: "http://127.0.0.1:1",
  localHost: FIXTURE_LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

Object.assign(runnerHost, { systemBack });

const epicHandle = openStoreForTest({
  epicId: EPIC_ID,
  userId: null,
  factories: silentLaneFactories(),
  writeCommand: null,
});

const queryClient = createPageQueryClient();

declare global {
  interface Window {
    __primarySwitcherOpen?: () => boolean;
  }
}
const TAB_ID = "split-fixture-tab";
window.__primarySwitcherOpen = () =>
  useMobileSwitcherStore.getState().openTabId === TAB_ID;
const first: EpicCanvasTileRef = {
  ...TILE,
  id: "first",
  instanceId: "first",
  name: "First",
};
const second: EpicCanvasTileRef = {
  ...TILE,
  id: "second",
  instanceId: "second",
  name: "Second",
};
const ref = { kind: "epic" as const, id: TAB_ID };
setMobileApp(true);
setMobileAppPlatform("ios");
setPhoneLayoutOnly(true);
useSideTabStripStore.getState().setCollapsed(true);
useTabsStore.setState({
  items: [{ kind: "tab", id: "split-item", ref }],
  activeItemId: "split-item",
  stripOrder: [ref],
});
useEpicCanvasStore.setState({
  tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Task" } },
  activeTabId: TAB_ID,
  canvasByTabId: {
    [TAB_ID]: {
      root: {
        kind: "pane",
        id: "pane-A",
        tabInstanceIds: ["first", "second"],
        activeTabId: "first",
        previewTabId: null,
        activationHistory: ["first"],
      },
      activePaneId: "pane-A",
      tilesByInstanceId: { first, second },
      sizesByGroupId: {},
    },
  },
});
useEpicCanvasStore
  .getState()
  .setMobileSecondaryTile(TAB_ID, { instanceId: "second", transient: false });
const shownPanel = new URLSearchParams(window.location.search).get("shown");
if (shownPanel === "git-diff") {
  setRailVisibilityOverride("git-diff", false);
  useLeftPanelStore.getState().setActivePanelId(TAB_ID, "git-diff");
}
const history = createMemoryHistory({ initialEntries: ["/"] });
const router = createRouter({
  routeTree: createRootRoute({ component: () => null }),
  history,
});
export function SwipeSplit() {
  useSystemBack();
  useMobileEdgeSwipes();
  return (
    <div className="h-safe-dvh">
      <MobileEpicTileView epicId={EPIC_ID} tabId={TAB_ID} />
    </div>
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
            messengerFactory={fixtureMessengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-testid="fixture-runtime-fallback" />}
          >
            <TooltipProvider>
              <ResolvedThemeContext.Provider value={RESOLVED_THEME}>
                <EpicSessionContext.Provider value={epicHandle}>
                  {/* The epic shell's: the drawer's Artifacts tab needs it. */}
                  <SnapshotLoadingProvider
                    value={{ snapshotLoaded: true, snapshotFetchError: null }}
                  >
                    <SwipeSplit />
                  </SnapshotLoadingProvider>
                </EpicSessionContext.Provider>
              </ResolvedThemeContext.Provider>
            </TooltipProvider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </LazyMotion>
  </RouterContextProvider>,
);
