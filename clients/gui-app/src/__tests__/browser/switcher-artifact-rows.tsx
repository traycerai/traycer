import { useState } from "react";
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
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { TabSwitcherSheet } from "@/components/epic-canvas/mobile/tab-switcher-sheet";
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
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  type LaneArtifactSpec,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "../../../../mobile/src/web/index.native.css";

/**
 * THE SWITCH TAB SHEET ON ARTIFACTS, open over a seeded task: two trees with
 * nested rows at the top, then enough flat rows that the list scrolls at every
 * phone size. The sheet, its list and its row menus are production's; the host
 * answers nothing.
 *
 * `?app=1` is the installed phone app (a side panel, always touch); without it
 * the sheet is a browser's at phone width, touch or mouse as the browser says.
 * `?theme=dark` switches to dark mode. `__artifactRowsProbe` reads the ids of
 * the artifacts the task has open, which a tap on a row adds to.
 */
declare global {
  interface Window {
    __artifactRowsProbe?: {
      readonly openArtifactIds: () => ReadonlyArray<string>;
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

const EPIC_ID = "artifact-rows-epic";

const NESTED: ReadonlyArray<LaneArtifactSpec> = [
  {
    id: "checkout",
    title: "Checkout redesign",
    kind: "spec",
    parentId: null,
    revision: 1,
  },
  {
    id: "checkout-address",
    title: "Save the address between visits",
    kind: "ticket",
    status: 2,
    parentId: "checkout",
    revision: 1,
  },
  {
    id: "checkout-pay",
    title: "Pay with a stored card",
    kind: "ticket",
    status: 1,
    parentId: "checkout",
    revision: 1,
  },
  {
    id: "checkout-pay-review",
    title: "Review of the stored card flow and its error states",
    kind: "review",
    parentId: "checkout-pay",
    revision: 1,
  },
  {
    id: "onboarding",
    title: "First week for a new teammate",
    kind: "story",
    status: 0,
    parentId: null,
    revision: 1,
  },
  {
    id: "onboarding-invite",
    title: "Invite by link",
    kind: "ticket",
    status: 0,
    parentId: "onboarding",
    revision: 1,
  },
];
const FLAT: ReadonlyArray<LaneArtifactSpec> = Array.from(
  { length: 24 },
  (_, index) => ({
    id: `note-${String(index + 1)}`,
    title: `Meeting notes ${String(index + 1)}`,
    kind: "spec",
    parentId: null,
    revision: 1,
  }),
);

const driver = createLaneSessionDriver({
  onLanesOpened: null,
  unaries: answeringWorkspaceContext(
    emptyWorkspaceContext({
      epicId: EPIC_ID,
      title: "Artifact rows",
      permissionRole: "editor",
    }),
  ),
});
const epicHandle = openStoreForTest({
  epicId: EPIC_ID,
  userId: "fixture-user",
  factories: driver.factories,
  writeCommand: null,
});
driver.serve(
  laneTask({
    title: "Artifact rows",
    permissionRole: "editor",
    artifactRecords: [...NESTED, ...FLAT].map(laneArtifactRecord),
  }),
);

const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useLeftPanelStore.getState().setActivePanelId(tabId, "artifacts");
window.__artifactRowsProbe = {
  openArtifactIds: () =>
    Object.values(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    ).flatMap((tile) => (tile === undefined ? [] : [tile.id])),
};

const messengerFactory: MessengerFactory<HostRpcRegistry> = (args) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry: args.registry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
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
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const router = createRouter({
  routeTree: createRootRoute({ component: () => null }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

export function ArtifactRowsSheet() {
  const [open, setOpen] = useState(true);
  return (
    <TabSwitcherSheet
      epicId={EPIC_ID}
      tabId={tabId}
      open={open}
      onOpenChange={setOpen}
      target={{ tabId, slot: "primary" }}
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
                <EpicSessionContext value={epicHandle}>
                  <ArtifactRowsSheet />
                </EpicSessionContext>
              </ResolvedThemeContext>
            </TooltipProvider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </LazyMotion>
  </RouterContextProvider>,
);
