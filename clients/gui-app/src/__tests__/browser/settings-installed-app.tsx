import { useEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { providersListResponseSchema } from "@traycer/protocol/host/provider-schemas";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import {
  setMobileApp,
  setMobileAppPlatform,
  setPhoneLayoutOnly,
} from "@/lib/mobile-app";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { epicPathname } from "@/lib/routes";
import { systemTabOverlaySearchSchema } from "@/lib/system-tab-overlay-search";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { Route as LayoutRoute } from "@/routes/settings.layout";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { setSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import { tabItemId } from "@/stores/tabs/layout";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { useTabsStore } from "@/stores/tabs/store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import "@/lib/theme-applier";
import "../../../../mobile/src/web/index.native.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * Appearance & layout as the installed app draws it: phone layout at a
 * tablet width, the native stylesheet (no `md:` rail), and a remembered
 * Layout section opened through the real settings route.
 *
 * `window.__settingsInstalledApp` is set once that remembered section has
 * been handed to `openSettings`. `ready` is false when the seed did not
 * come back as `layout`.
 */
declare global {
  interface Window {
    __settingsInstalledApp?: {
      readonly ready: boolean;
      readonly section: string | null;
    };
  }
}

setMobileApp(true);
setMobileAppPlatform("ios");
setPhoneLayoutOnly(true);
useSettingsStore.setState({ theme: "dark" });

const FIXTURE_LOCAL_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-studio",
  websocketUrl: "ws://127.0.0.1:9/studio",
  version: "2.0.0",
  pid: 1,
  systemHostName: "mac-studio.local",
  displayName: "Mac Studio",
  availability: "available",
};

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: FIXTURE_LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const queryClient = createPageQueryClient();
const FIXTURE_PROVIDERS = providersListResponseSchema.parse({
  providers: [],
  native: null,
});

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `settings-installed-app-${String(++requestCounter)}`,
    handlers: {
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
      "host.notifications.indicatorState": () => ({
        epics: {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
      "providers.list": () => FIXTURE_PROVIDERS,
    },
  });

function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <LazyMotion features={domAnimation}>
            <TooltipProvider>{props.children}</TooltipProvider>
          </LazyMotion>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

export function SettingsInstalledApp(): ReactNode {
  return (
    <Providers>
      <Shell />
    </Providers>
  );
}

function Shell(): ReactNode {
  const actions = useSystemTabModalActions();
  const asked = useRef(false);
  const onSettings = useRouterState({
    select: (state) => state.location.pathname.startsWith("/settings"),
  });
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    const section = useSettingsSectionStore.getState().section;
    window.__settingsInstalledApp = {
      ready: section === "layout",
      section,
    };
    if (section !== "layout") return;
    actions.openSettings({
      section,
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  }, [actions]);
  return (
    <div className="flex h-dvh min-h-0 flex-col bg-background text-foreground">
      <TabNavigationRouteBridge />
      {onSettings ? <SettingsSurface lastPath={null} /> : null}
    </div>
  );
}

function buildRouter(epicPath: string) {
  const rootRoute = createRootRoute({
    validateSearch: (raw) => systemTabOverlaySearchSchema.parse(raw),
    component: SettingsInstalledApp,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => null,
  });
  const appearanceRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/appearance",
    component: () => null,
  });
  const layoutRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/layout",
    beforeLoad: LayoutRoute.options.beforeLoad as (args: {
      preload: boolean;
    }) => void,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([epicRoute, appearanceRoute, layoutRoute]),
    history: createMemoryHistory({ initialEntries: [epicPath] }),
  });
}

function seedEpicTab(): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "A");
  const ref = { kind: "epic" as const, id: tabId };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  return epicPathname({ epicId: "epic-a", tabId });
}

async function seedSavedLayoutSection(): Promise<void> {
  await useSettingsSectionStore.persist.rehydrate();
  const { name } = useSettingsSectionStore.persist.getOptions();
  if (name === undefined) throw new Error("the store saves nothing");
  // Clear first. A setState after the seed would persist null over it.
  useSettingsSectionStore.setState({ section: null });
  preferenceStorage.setItem(
    name,
    JSON.stringify({ state: { section: "layout" }, version: 1 }),
  );
  await useSettingsSectionStore.persist.rehydrate();
}

async function boot(): Promise<void> {
  window.localStorage.clear();
  await seedSavedLayoutSection();
  const epicPath = seedEpicTab();
  setSystemModalsAvailable(true);
  const container = document.getElementById("root");
  if (container === null) throw new Error("no root element");
  createRoot(container).render(
    <RouterProvider router={buildRouter(epicPath)} />,
  );
}

void boot();
