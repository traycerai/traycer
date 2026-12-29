import { useAuthStore } from "@/stores/auth/auth-store";
import { holdWaitingPrompts } from "@/stores/notifications/__tests__/waiting-prompts-fixture";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { useState } from "react";
import { RateLimitIconButton } from "@/components/layout/header/rate-limit-icon";
import { ResourceMonitorPopover } from "@/components/resources/resource-monitor-popover";
import { MobileHeaderControls } from "@/components/layout/header/mobile-header-controls";
import { MobileTileSplitButton } from "@/components/epic-canvas/mobile/mobile-tile-header-actions";
import { setMobileAppPlatform, setPhoneLayoutOnly } from "@/lib/mobile-app";
import { setNativeKeyboardState } from "@/lib/native-keyboard";
import { createRoot } from "react-dom/client";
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
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { MobileCurrentTileBar } from "@/components/epic-canvas/mobile/mobile-current-tile-bar";
import { EpicMobileSwitcherTrigger } from "@/components/epic-canvas/mobile/epic-mobile-header-actions";
import { useMobileTileListForm } from "@/components/epic-canvas/mobile/use-mobile-tile-level2-form";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { useTileMinimapStore } from "@/stores/tile-minimap";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE LEVEL-2 MENU TRIGGER WITH A VERY LONG NAME.
 *
 * Mounts the production `MobileCurrentTileBar` as a pane's header, its name
 * the control that opens the sheet, in a container `?width=<px>` wide. The
 * claim is layout: a long name must truncate inside the trigger, not push the
 * row's other controls (the minimap button) out of the row. jsdom lays
 * nothing out, so a browser decides.
 *
 * The tile bar reads the epic projection and the host runtime, so the fixture
 * mounts the same real layers `canvas-tab-strip-overflow.tsx` documents: an
 * `openStoreForTest` session and a `HostRuntimeProvider` over a mock messenger.
 * The minimap button draws only for a tile with a registered target, so one is
 * registered.
 */

const EPIC_ID = "fixture-epic";
const FIXTURE_HOST_ID = "fixture-host";
const LONG_NAME =
  "A remarkably long tile name that keeps going well past any width a phone offers for it";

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

// The minimap's drawer re-asserts the resolved theme; the app's provider is
// the one thing here not worth booting, so the context carries its value.
const RESOLVED_THEME = {
  resolvedTheme: "dark",
  themePreset: "neutral",
} as const;

const params = new URLSearchParams(window.location.search);
const width = params.get("width");

const duo = params.has("duo");
if (duo) {
  useAuthStore.setState({ status: "signed-in" });
  holdWaitingPrompts(2, { unreadCount: 0, attentionCount: 0 });
  // No host summary: the bell's own state stays unknown under the amber mark.
  useHostNotificationsStore.getState().markSummaryUnknown();
  setMobileAppPlatform("ios");
  setPhoneLayoutOnly(true);
  document.documentElement.style.setProperty("--safe-area-inset-right", "84px");
  window.dispatchEvent(new Event("resize"));
}

const TILE: EpicCanvasTileRef = {
  id: "fixture-spec",
  instanceId: "fixture-spec-inst",
  type: "spec",
  name: LONG_NAME,
  hostId: FIXTURE_HOST_ID,
};

const MINIMAP_SNAPSHOT = {
  items: [{ key: "a", label: "First", level: 1 as const }],
  currentIndex: 0,
};
useTileMinimapStore.getState().registerTarget({
  tileInstanceId: TILE.instanceId,
  adapter: {
    title: "Table of contents",
    getSnapshot: () => MINIMAP_SNAPSHOT,
    subscribe: () => () => undefined,
    select: () => undefined,
  },
});

export function TileBarSurface(): React.ReactElement {
  return (
    <MobileCurrentTileBar
      epicId={EPIC_ID}
      tabId="fixture-tab"
      inHeader={false}
      tile={TILE}
      onSwitch={() => undefined}
      onLeadingSlotElement={undefined}
      trailing={null}
    />
  );
}

function RailFixture() {
  const [split, setSplit] = useState(false);
  const [second, setSecond] = useState(false);
  const [selected, setSelected] = useState("");
  const form = useMobileTileListForm("fixture-tab");
  return (
    <>
      <EpicMobileSwitcherTrigger tabId="fixture-tab" />
      <MobileHeaderControls tabId="fixture-tab">
        <RateLimitIconButton form="glyph" />
        <ResourceMonitorPopover
          trigger="header-button"
          form="glyph"
          claimsOpenAction
        />
      </MobileHeaderControls>
      <button
        type="button"
        onClick={() =>
          setNativeKeyboardState({ open: true, transitioning: false })
        }
      >
        Open keyboard
      </button>
      <MobileCurrentTileBar
        epicId={EPIC_ID}
        tabId="fixture-tab"
        tile={TILE}
        inHeader={false}
        railEngaged={!second}
        onSwitch={form === "pane" ? () => setSelected("first") : null}
        onLeadingSlotElement={undefined}
        trailing={
          split ? null : (
            <MobileTileSplitButton onSplit={() => setSplit(true)} />
          )
        }
      />
      {split ? (
        <MobileCurrentTileBar
          epicId={EPIC_ID}
          tabId="fixture-tab"
          tile={{ ...TILE, instanceId: "other", id: "other", name: "Other" }}
          inHeader={false}
          railEngaged={second}
          onSwitch={() => setSelected("second")}
          onLeadingSlotElement={undefined}
          trailing={null}
        />
      ) : null}
      {split ? (
        <button type="button" onClick={() => setSecond(true)}>
          Focus other pane
        </button>
      ) : null}
      <output>{selected}</output>
    </>
  );
}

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

const queryClient = createPageQueryClient();

const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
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
            <ResolvedThemeContext.Provider value={RESOLVED_THEME}>
              <EpicSessionContext.Provider value={epicHandle}>
                <div
                  className="flex flex-col"
                  style={width === null ? undefined : { width: `${width}px` }}
                  data-testid="fixture-container"
                >
                  {duo ? <RailFixture /> : <TileBarSurface />}
                </div>
              </EpicSessionContext.Provider>
            </ResolvedThemeContext.Provider>
          </TooltipProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  </LazyMotion>,
);
