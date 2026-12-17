import { useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Dialog as DialogPrimitive } from "radix-ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { providersListResponseSchema } from "@traycer/protocol/host/provider-schemas";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SystemTabModalSurface } from "@/components/layout/dialogs/system-tab-modal-host";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { HistorySurface } from "@/components/epics/history-surface";
import { historySearchParamsSchema } from "@/lib/history-search";
import {
  historyScopeParamsSchema,
  historyScopeToParams,
  parseHistoryScope,
} from "@/lib/history-scope";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  setSystemModalsAvailable,
  setSystemTabModalApi,
} from "@/stores/tabs/system-tab-modal-bridge";
import {
  useSystemModalPromotion,
  useSystemPageBecomesModal,
  useSystemTabModalController,
} from "@/stores/tabs/use-system-tab-modal";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import {
  FIXTURE_LOCAL_HOST,
  seedListedTasks,
  type SeededTask,
} from "./listed-tasks-seed";
import { ViewerContext } from "./viewer-context";
import { seedSideStripTabs } from "./side-tab-strip-seed";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * Pictures for opening Settings as a tab: the real side strip over six seeded
 * tasks, the real Settings modal surface with its "Open as tab" button wired
 * to the real promotion, and the real Settings tab body routed in the content
 * area. `?group=environment` groups the task list by environment.
 */
const GROUP =
  new URLSearchParams(window.location.search).get("group") === "environment"
    ? "environment"
    : "none";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: FIXTURE_LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const FIXTURE_PROVIDERS = providersListResponseSchema.parse({
  providers: [],
  native: null,
});

let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `settings-open-as-tab-${String(++requestCounter)}`,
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

export function Providers(props: { readonly children: ReactNode }): ReactNode {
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

/** The modal as the host draws it, with the real controller and promotion. */
export function ModalLayer(): ReactNode {
  useSystemPageBecomesModal();
  const modal = useSystemTabModalController();
  const navigate = useNavigate();
  const router = useRouter();
  const promote = useSystemModalPromotion(modal.active);
  useEffect(() => {
    setSystemTabModalApi(modal);
    window.__settingsOpenAsTab = {
      ready: true,
      openSettings: () => {
        modal.openSettings({
          section: "general",
          resetToGeneral: true,
          tab: null,
          draft: null,
          hostId: null,
        });
      },
      openHistory: () => {
        modal.openHistory();
      },
      navigateToAlpha: () => {
        void router.navigate({
          to: "/epics/$epicId/$tabId",
          params: { epicId: "fixture-alpha", tabId: "fixture-alpha" },
          search: {
            focusedAt: undefined,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            migrationSource: undefined,
            focusPaneId: undefined,
            focusTileInstanceId: undefined,
          },
        });
      },
      navigateToSettingsIndex: () => {
        void navigate({ to: "/settings" });
      },
      state: () => ({
        settings: useTabsStore.getState().systemTabs.settings,
        history: useTabsStore.getState().systemTabs.history,
        pathname: router.state.location.pathname,
        search: router.state.location.search,
      }),
    };
  }, [modal, navigate, router]);
  return (
    <DialogPrimitive.Root
      open={modal.active !== null}
      onOpenChange={(next) => {
        if (!next) modal.close();
      }}
    >
      {modal.active === null ? null : (
        <SystemTabModalSurface
          active={modal.active}
          editingTheme={false}
          onClose={modal.close}
          onPromote={promote}
        />
      )}
    </DialogPrimitive.Root>
  );
}

declare global {
  interface Window {
    __settingsOpenAsTab?: {
      readonly ready: true;
      readonly openSettings: () => void;
      readonly openHistory: () => void;
      readonly navigateToAlpha: () => void;
      readonly navigateToSettingsIndex: () => void;
      readonly state: () => {
        readonly settings: { readonly openedAsTab?: boolean } | null;
        readonly history: { readonly openedAsTab?: boolean } | null;
        readonly pathname: string;
        readonly search: Readonly<Record<string, unknown>>;
      };
    };
  }
}

export function Shell(): ReactNode {
  return (
    <div className="flex h-dvh bg-canvas text-canvas-foreground md:bg-shell-ground">
      <TabNavigationRouteBridge />
      <FixtureOrganizationContext>
        <RootDndProvider>
          <SideTabStrip edge="left" ownsTitleBar={false} />
          <main
            data-fixture-content
            className="flex min-w-0 flex-1 bg-background"
          >
            <Outlet />
          </main>
          <ModalLayer />
        </RootDndProvider>
      </FixtureOrganizationContext>
    </div>
  );
}

export function TaskBody(): ReactNode {
  return (
    <div className="flex flex-1 items-center justify-center text-muted-foreground">
      A task
    </div>
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <Providers>
        <ViewerContext>
          <Shell />
        </ViewerContext>
      </Providers>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const epicTabRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: TaskBody,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId",
    component: TaskBody,
  });
  const historyParentRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics",
    component: Outlet,
  });
  const historyIndexRoute = createRoute({
    getParentRoute: () => historyParentRoute,
    path: "/",
    validateSearch: (search: Record<string, unknown>) => ({
      ...historySearchParamsSchema.parse(search),
      ...historyScopeParamsSchema.parse(
        historyScopeToParams(parseHistoryScope(search)),
      ),
    }),
    component: () => <HistorySurface />,
  });
  const settingsIndexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings",
    component: () => <SettingsSurface lastPath={null} />,
  });
  const settingsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/settings/$section",
    component: () => <SettingsSurface lastPath={null} />,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      epicTabRoute,
      epicRoute,
      historyParentRoute.addChildren([historyIndexRoute]),
      settingsIndexRoute,
      settingsRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function seedViewerListing(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: FIXTURE_ORGANIZATION_OWNER_ID,
      userName: "Sample User",
      email: "user@example.test",
      avatarUrl: null,
    },
    { userId: FIXTURE_ORGANIZATION_OWNER_ID, username: "sample-user" },
    [],
  );
  const tabs = useEpicCanvasStore.getState().tabsById;
  let index = 0;
  const tasks = useTabsStore
    .getState()
    .stripOrder.flatMap((ref): SeededTask[] => {
      if (ref.kind !== "epic") return [];
      index += 1;
      return [
        {
          id: ref.id,
          title: tabs[ref.id]?.name ?? ref.id,
          placement: index % 2 === 0 ? "team" : "personal",
        },
      ];
    });
  void seedListedTasks({
    queryClient,
    accountId: FIXTURE_ORGANIZATION_OWNER_ID,
    hostIds: [FIXTURE_LOCAL_HOST.hostId],
    tasks,
    includeTeam: true,
    teamLabel: null,
  });
}

useSettingsStore.getState().setTheme("dark");
useLayoutStore.setState({
  arrangement: { ...DEFAULT_ARRANGEMENT, sideStripView: "layered" },
});
installTabSyncCoordinator({ readyPromise: Promise.resolve() });
useSideTabStripStore.getState().resetWidth();
useSideTabStripStore.getState().setCollapsed(false);
useSideTabStripStore.setState({ groupBy: GROUP });
seedSideStripTabs(false);
seedViewerListing();
setSystemModalsAvailable(true);

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={buildRouter()} />);
