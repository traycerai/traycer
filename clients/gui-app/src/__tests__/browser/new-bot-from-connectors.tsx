import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { NewBotWindow } from "@/components/settings/environment/new-bot-window";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { EpicSessionControllerBridge } from "@/providers/epic-session-controller-bridge";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { setSystemModalsAvailable } from "@/stores/tabs/system-tab-modal-bridge";
import {
  useSystemOverlayActive,
  type SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";
import { createPageQueryClient } from "./page-query-client";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { seedListedTasks } from "./listed-tasks-seed";
import {
  EPIC_ID,
  HOST_ID,
  newBotMessengerFactory,
  newBotProbe,
  OPEN_SESSION,
  OWNER_ID,
  runnerHost,
} from "./new-bot-chat-support";
import { BotsList, RequestContext, ShownTile } from "./new-bot-chat-views";
import { settingsHostHandlers } from "./settings-modal-handlers";
import { SettingsModalLayer } from "./settings-modal-support";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * MAKING A NEW BOT FROM SETTINGS, in real Chrome: the real Settings modal over
 * the real tab navigation, canvas, draft tile, Bots list and chat. The window
 * opens when the spec says (`window.__newBotFromConnectors`), not from
 * Connectors' "Add to a bot", so the page needs no connected service. The one
 * task it lists is the open one; its environment is the fixture directory's
 * Personal.
 */

declare global {
  interface Window {
    __newBotFromConnectors?: {
      readonly ready: true;
      readonly openSettings: () => void;
      readonly openWindow: () => void;
      /** Whether the task's session could not read which chats it has. */
      readonly failTaskRead: (failed: boolean) => void;
      readonly state: () => {
        readonly settingsOpen: boolean;
        readonly windowOpen: boolean;
        readonly taskRead: boolean;
        readonly pathname: string;
      };
    };
  }
}

const ENVIRONMENT_ID = "env-personal";
const TASK_TITLE = "Fix the checkout bug";
const MESSAGE = "Look into the failing build";

const queryClient = createPageQueryClient();

const TASK_ROW: ListTaskLight = {
  epic: {
    light: {
      id: EPIC_ID,
      title: TASK_TITLE,
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "draft",
      createdAt: 0,
      updatedAt: 0,
      createdBy: OWNER_ID,
      version: "1.0.0",
    },
    permission: {
      role: "editor",
      accessType: "direct",
      userId: OWNER_ID,
      grantedBy: OWNER_ID,
      grantedAt: 0,
    },
    repos: [],
    workspaces: [],
    roomInfo: null,
  },
  pinned: false,
  home: "cloud",
  ownerEnvironmentId: ENVIRONMENT_ID,
  chatHostIds: [HOST_ID],
  kind: "task",
};

const messengerFactory: MessengerFactory<HostRpcRegistry> =
  newBotMessengerFactory("new-bot-from-connectors", {
    ...settingsHostHandlers,
    "epic.localHistory.read": () => ({
      complete: true,
      willComplete: false,
      localHomeRows: [],
      preservedRows: [],
      tombstonedEpicIds: [],
      localRows: "none" as const,
    }),
    "worktree.listAllForHost": () => ({ worktrees: [], nextCursor: null }),
    "epic.listChatRecords": () => ({
      kind: "snapshot",
      listStamp: null,
      chats: [],
      publicationRedirectRevision: null,
    }),
    "epic.listTasks": () => ({ tasks: [TASK_ROW], hasMore: false }),
    "organization.history": () => ({
      tasks: [TASK_ROW],
      hasMore: false,
      completeness: {
        cloudPage: "settled" as const,
        facets: "server" as const,
        localRows: "none" as const,
        sort: "server" as const,
      },
      facets: {
        repos: [],
        workspaces: [],
        ownershipScopes: [],
        chatHosts: [],
      },
      organizationFacets: { labelNames: [] },
      appliedFilterContract: "v1.4" as const,
    }),
  });

/** The task as its tab shows it: the Bots list beside the pane's tile. */
function TaskView(): ReactNode {
  const { tabId } = useParams({ from: "/epics/$epicId/$tabId" });
  return (
    <EpicSessionContext value={OPEN_SESSION}>
      <TabHostProvider hostId={HOST_ID}>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <EpicViewTabContext value={tabId}>
            <div
              data-task-view
              className="task-ground-scope canvas-token-scope relative flex h-safe-dvh w-full bg-canvas text-foreground"
            >
              <aside className="w-1/4 overflow-y-auto px-2 max-md:hidden">
                <BotsList viewTabId={tabId} />
              </aside>
              <div className="relative h-full min-w-0 flex-1">
                <ShownTile viewTabId={tabId} />
              </div>
            </div>
          </EpicViewTabContext>
        </SnapshotLoadingProvider>
      </TabHostProvider>
    </EpicSessionContext>
  );
}

/**
 * Settings and the window over it. The window belongs to Settings, as in the
 * app: it goes when Settings does.
 */
function Layers(): ReactNode {
  const overlayOpen = useSystemOverlayActive("settings");
  const onSettingsPage = useRouterState({
    select: (state) => state.location.pathname.startsWith("/settings"),
  });
  const settingsOpen = overlayOpen || onSettingsPage;
  const [windowOpen, setWindowOpen] = useState(false);
  const windowDrawn = useRef(false);
  const settingsDrawn = useRef(false);
  useEffect(() => {
    settingsDrawn.current = settingsOpen;
    windowDrawn.current = settingsOpen && windowOpen;
  }, [settingsOpen, windowOpen]);
  const router = useRouter();
  const publish = useCallback(
    (modal: SystemTabModalApi) => {
      window.__newBotFromConnectors = {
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
        openWindow: () => setWindowOpen(true),
        failTaskRead: (failed) => {
          OPEN_SESSION.store.setState({ chatRecordListFailed: failed });
        },
        state: () => ({
          settingsOpen: settingsDrawn.current,
          windowOpen: windowDrawn.current,
          taskRead: OPEN_SESSION.store.getState().chatRecordListAuthoritative,
          pathname: router.state.location.pathname,
        }),
      };
    },
    [router],
  );
  return (
    <>
      <SettingsModalLayer onController={publish} />
      {settingsOpen && windowOpen ? (
        <NewBotWindow
          environmentId={ENVIRONMENT_ID}
          message={MESSAGE}
          opener={null}
          onClose={() => setWindowOpen(false)}
        />
      ) : null}
    </>
  );
}

export function Shell(): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <FixtureOrganizationContext>
                    <TabNavigationRouteBridge />
                    <EpicSessionControllerBridge />
                    <main className="flex min-w-0 flex-1 bg-background">
                      <Outlet />
                    </main>
                    <Layers />
                    <StableTileSurfaceHost
                      renderRecordBody={renderHostedChatSurfaceBody}
                    />
                  </FixtureOrganizationContext>
                </TooltipProvider>
              </LazyMotion>
            </RequestContext>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const rootRoute = createRootRoute({ component: Shell });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => (
        <p className="p-4 text-foreground" data-fixture-home>
          Home
        </p>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/epics/$epicId/$tabId",
      component: TaskView,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings",
      component: () => <SettingsSurface lastPath={null} />,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings/$section",
      component: () => <SettingsSurface lastPath={null} />,
    }),
  ]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

// Every method at its newest, but the create the draft tile asks for.
recordNegotiatedHostManifest(HOST_ID, {
  ...buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
  "epic.createChat": { major: 1, minor: 9, supportedMajors: [1] },
  "drafts.putBlob": { major: 1, minor: 2, supportedMajors: [1] },
});
// The fixture has no socket to the computer, which the authority would wait
// for: report its local session as live so the lease is ready.
transportEvidenceRelay.sessionEstablished(
  HOST_ID,
  "new-bot-from-connectors-local",
  "local-ws",
  undefined,
);
useSettingsStore.getState().setTheme("dark");
installTabSyncCoordinator({ readyPromise: Promise.resolve() });
setSystemModalsAvailable(true);
await seedListedTasks({
  queryClient,
  accountId: useAuthStore.getState().profile?.userId ?? OWNER_ID,
  hostIds: [HOST_ID],
  tasks: [{ id: EPIC_ID, title: TASK_TITLE, placement: "personal" }],
  includeTeam: false,
  teamLabel: null,
});

// Nothing has read this task's chats yet: the window over Settings must.
OPEN_SESSION.store.setState({ chatRecordListAuthoritative: false });

window.__newBotProbe = newBotProbe;
const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={router} />);
