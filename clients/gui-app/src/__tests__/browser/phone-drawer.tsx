// First: the preference storage module is half of an import cycle with the
// migrations that read it, and loading it first is what lets the Vite dev
// server evaluate them in order.
import "@/lib/persist/preference-storage";
import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domMax } from "motion/react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework";
import type { HostNotificationsCloudFeedRowV17 } from "@traycer/protocol/host/notifications/contracts";
import { toast } from "sonner";
import { EpicsListPanel } from "@/components/epics/epics-list-panel";
import { SweepReviewDialogHost } from "@/components/epics/sweep-review-dialog-host";
import { AppColumnFrame } from "@/components/layout/app-column-frame";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { MobileNavDrawer } from "@/components/layout/shell/mobile-nav-drawer";
import { PhoneNavDrawer } from "@/components/layout/shell/phone-shell";
import { MobileAppHeader } from "@/components/layout/header/mobile-app-header";
import { systemBack } from "./system-back";
import { useSystemBack } from "@/components/layout/shell/use-system-back";
import { useShellStrip } from "@/components/layout/shell/use-shell-strip";
import { MobileStripFormScope } from "@/components/layout/tabs/mobile-strip-form-scope";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { NewTaskActionHost } from "@/components/task-bots/new-conversation-actions-host";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { setMobileApp } from "@/lib/mobile-app";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import {
  PHONE_HISTORY_TASK_COUNT,
  phoneHistoryTaskId,
  phoneHistoryTaskTitle,
  phoneDrawerTasksPage,
  setPhoneDrawerPin,
  setPhoneDrawerTitle,
  seedLocalHomeTasks,
  seedPhoneDrawerBots,
  seedPhoneDrawerHistory,
} from "./phone-drawer-history-seed";
import { feedRowInChat } from "./side-tab-strip-seed";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";
import { historyWorktree } from "./history-worktree";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import {
  directHistoryGrant,
  taskContextsAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";

/**
 * THE PHONE'S DRAWER (`MobileNavDrawer`), open over the real stores.
 *
 * `?history=1` seeds a long-used phone (`seedPhoneDrawerHistory`): 175 tasks
 * in History, every one still an open tab, with pins, recent use and a working
 * task; History answers its first page of 20 rows (`?history=all` answers all
 * 175). `?theme=dark` switches to dark mode; `?app=1`
 * switches to the installed mobile app's drawer surface. `?pings=1`, with
 * `?history=1`, has the cloud feed hold requests and failures for the first
 * tasks, which their rows draw as needs-you and failed pills; the one waiting
 * on two and failed is a local-only task, marked "Not synced". `?bots=1`, with
 * `?history=1`, gives two of the listed tasks live bots and a thread
 * (`seedPhoneDrawerBots`), which nest under their rows once "Show bots and
 * threads" is ticked. `?phase=1` adds a phase row for its menu; `?host=1`
 * enables host-backed task menu actions for the phone row-menu fixture.
 * `?notices=1` mounts the app toaster, `?sidebar=1` mounts the landscape
 * sidebar, `?underlay=history` renders History beneath the drawer, and
 * `?fail=rename|delete|sweep|pin` refuses that host action.
 */
declare global {
  interface Window {
    __phoneDrawerProbe?: {
      readonly ready: boolean;
      readonly deleteRequests: ReadonlyArray<ReadonlyArray<string>>;
      sweepProofShouldChange: boolean;
      readonly raiseUnrelatedWarning: () => void;
      readonly unrelatedWarningActionPressed: () => boolean;
    };
  }
}

const params = new URLSearchParams(window.location.search);
const HOST_ACTIONS = params.get("host") === "1";
const NOTICE_FIXTURE = params.get("notices") === "1";
const SIDEBAR_NOTICE_FIXTURE = params.get("sidebar") === "1";
const HISTORY_UNDERLAY = params.get("underlay") === "history";
const FAIL_METHOD = params.get("fail");

const LOCAL_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-workstation",
  websocketUrl: "ws://127.0.0.1:9/workstation",
  version: "2.0.0",
  pid: 1,
  systemHostName: "workstation-7",
  displayName: "workstation-7.us-central1-a.c.sample-project.internal",
  availability: "available",
};

const REMOTE_HOSTS: readonly HostDirectoryEntry[] = [];

const REGISTRY: HostListResponse = { hosts: [] };

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: LOCAL_HOST,
  hosts: REMOTE_HOSTS,
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

if (params.get("app") === "1") Object.assign(runnerHost, { systemBack });

const WINDOWS_BRIDGE = { bridge: null, hasHydrated: true } as const;

const queryClient = createPageQueryClient();
if (HOST_ACTIONS) {
  recordNegotiatedHostManifest(
    LOCAL_HOST.hostId,
    buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
  );
  for (let index = 0; index < PHONE_HISTORY_TASK_COUNT; index += 1) {
    queryClient.setQueryData(
      taskMoveQueryKeys.move(
        FIXTURE_ORGANIZATION_OWNER_ID,
        phoneHistoryTaskId(index),
      ),
      { kind: "move", move: null, startsAllowed: true },
    );
  }
}
queryClient.getQueryCache().subscribe(() => {
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: ["auth", "registered-hosts"] })) {
    if (query.state.data !== REGISTRY)
      queryClient.setQueryData(query.queryKey, REGISTRY);
  }
});

let requestCounter = 0;
const deleteRequests: string[][] = [];
let unrelatedWarningActionPressed = false;

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `phone-drawer-${String(++requestCounter)}`,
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
      "epic.getTaskContexts": (request) =>
        HOST_ACTIONS
          ? taskContextsAt14(
              request.taskIds,
              request.taskIds.map((id) => {
                const index = Number(id.slice("fixture-history-".length));
                if (index === 3)
                  return {
                    kind: "local-home-found",
                    taskId: id,
                    title: phoneHistoryTaskTitle(index),
                    userId: FIXTURE_ORGANIZATION_OWNER_ID,
                    pinned: false,
                    recentAt: Date.now(),
                  };
                return {
                  kind: "cloud-found",
                  taskId: id,
                  title: phoneHistoryTaskTitle(index),
                  grant: directHistoryGrant(
                    "owner",
                    FIXTURE_ORGANIZATION_OWNER_ID,
                  ),
                  pinned: index < 3,
                  recentAt: Date.now(),
                };
              }),
            )
          : { tasks: {} },
      ...(HOST_ACTIONS
        ? {
            "epic.setPinned": (request) => {
              if (FAIL_METHOD === "pin")
                throw new Error("The fixture refused this pin update.");
              setPhoneDrawerPin(request.epicId, request.pinned);
              return { pinned: request.pinned, home: "cloud" as const };
            },
            "epic.updateTitle": (request) => {
              if (FAIL_METHOD === "rename")
                throw new Error("The fixture refused this title update.");
              const delta = request.epicDelta;
              if (delta !== null && delta.title !== undefined)
                setPhoneDrawerTitle(delta.id, delta.title);
              return { updated: true };
            },
            "epic.batchDelete": (request) => {
              deleteRequests.push([...request.ids]);
              return {
                results: request.ids.map((taskId) => ({
                  taskId,
                  success: FAIL_METHOD !== "delete",
                  ...(FAIL_METHOD === "delete"
                    ? { errorMessage: "No access." }
                    : {}),
                })),
              };
            },
            "epic.listTasks": (request) =>
              phoneDrawerTasksPage(request.cursor, request.limit),
            "worktree.listAllForHost": (request) => {
              if (FAIL_METHOD === "sweep") {
                const initial = historyWorktree(
                  {
                    epicId: phoneHistoryTaskId(3),
                    title: phoneHistoryTaskTitle(3),
                    repo: "app",
                  },
                  0,
                );
                const isForcedSelection =
                  request.forceRefresh && request.activityPaths !== null;
                const changed =
                  isForcedSelection &&
                  window.__phoneDrawerProbe?.sweepProofShouldChange === true;
                return {
                  worktrees: [
                    {
                      ...initial,
                      worktreePath: "/worktrees/fixture-history-3",
                      branch: changed ? "feature/changed" : "feature/choice",
                      atBaseCommit: !changed,
                      branchStatus: changed
                        ? { ahead: 1, behind: 0, mergedIntoDefault: false }
                        : { ahead: 0, behind: 0, mergedIntoDefault: true },
                    },
                  ],
                  nextCursor: null,
                };
              }
              return {
                worktrees: [
                  historyWorktree(
                    {
                      epicId: phoneHistoryTaskId(3),
                      title: phoneHistoryTaskTitle(3),
                      repo: "app",
                    },
                    0,
                  ),
                  historyWorktree(
                    {
                      epicId: phoneHistoryTaskId(6),
                      title: phoneHistoryTaskTitle(6),
                      repo: "app",
                    },
                    1,
                  ),
                ],
                nextCursor: null,
              };
            },
          }
        : {}),
    },
  });

installTabSyncCoordinator({ readyPromise: Promise.resolve() });
useAuthStore.getState().setSignedIn(
  {
    userId: FIXTURE_ORGANIZATION_OWNER_ID,
    userName: "Sample Person-Longname",
    email: "sample.person@example.com",
    avatarUrl: null,
  },
  { userId: FIXTURE_ORGANIZATION_OWNER_ID, username: "sample.person" },
  [],
);
const PINGS = params.get("pings") === "1";
const BOTS = params.get("bots") === "1";
// The pings scene's task waiting on two and failed is kept on this computer only.
if (PINGS) seedLocalHomeTasks([phoneHistoryTaskId(6)]);
if (HOST_ACTIONS) seedLocalHomeTasks([phoneHistoryTaskId(3)]);
const HISTORY_PARAM = params.get("history");
if (HISTORY_PARAM === "1" || HISTORY_PARAM === "all") {
  void seedPhoneDrawerHistory({
    queryClient,
    accountId: FIXTURE_ORGANIZATION_OWNER_ID,
    hostIds: [LOCAL_HOST.hostId],
    pageSize: HISTORY_PARAM === "all" ? PHONE_HISTORY_TASK_COUNT : 20,
    includePhase: params.get("phase") === "1",
    taskRole: HOST_ACTIONS ? "owner" : "editor",
  });
}
if (params.get("theme") === "dark")
  useSettingsStore.getState().setTheme("dark");
if (params.get("app") === "1") setMobileApp(true);
const feedRows = [
  ...(PINGS ? phoneDrawerPingRows() : []),
  ...(BOTS ? seedPhoneDrawerBots() : []),
];
if (PINGS || BOTS) publishFeed(feedRows);
useMobileNavStore.getState().setOpen(true);

window.__phoneDrawerProbe = {
  ready: true,
  deleteRequests,
  sweepProofShouldChange: false,
  raiseUnrelatedWarning: () => {
    toast.warning("Unrelated draft warning", {
      duration: Infinity,
      action: {
        label: "Review draft",
        onClick: () => {
          unrelatedWarningActionPressed = true;
        },
      },
    });
  },
  unrelatedWarningActionPressed: () => unrelatedWarningActionPressed,
};

/**
 * The `pings` scene's feed: a pinned task waiting on one conversation, one
 * waiting on three, one failed, one waiting on two and failed, one with an
 * unread reply.
 */
function phoneDrawerPingRows() {
  const approval = (agentTitle: string) =>
    ({ prompt: "approval", agentTitle }) as const;
  const waiting = (index: number, chats: ReadonlyArray<string>) =>
    chats.map((chat, at) =>
      feedRowInChat(
        {
          epicId: phoneHistoryTaskId(index),
          minutesAgo: 3 + index + at,
          kind: approval(`Agent ${chat}`),
        },
        chat,
      ),
    );
  const failed = (index: number) =>
    feedRowInChat(
      {
        epicId: phoneHistoryTaskId(index),
        minutesAgo: 20 + index,
        kind: { stopped: "failed" },
      },
      "failed",
    );
  return [
    ...waiting(0, ["a"]),
    ...waiting(3, ["a", "b", "c"]),
    failed(5),
    ...waiting(6, ["a", "b"]),
    failed(6),
    feedRowInChat(
      {
        epicId: phoneHistoryTaskId(7),
        minutesAgo: 30,
        kind: { stopped: "done" },
      },
      "done",
    ),
  ];
}

function publishFeed(
  rows: ReadonlyArray<HostNotificationsCloudFeedRowV17>,
): void {
  useCloudNotificationsStore.getState().applySnapshot({
    rows,
    summary: {
      totalCount: rows.length,
      unreadCount: rows.length,
      attentionCount: rows.filter((row) => row.entry.severity !== "done")
        .length,
    },
    version: 1,
  });
}

export function Fixture(): ReactNode {
  return PINGS || BOTS ? (
    <NotificationFeedModeContext.Provider value="cloud">
      <DrawerScene />
    </NotificationFeedModeContext.Provider>
  ) : (
    <DrawerScene />
  );
}

function DrawerScene(): ReactNode {
  useSystemBack();
  const underlay = HISTORY_UNDERLAY ? (
    <div data-testid="history-underlay" className="size-full">
      <EpicsListPanel
        variant="page"
        className={undefined}
        onSelectEpic={null}
        onOpenItem={null}
        routeSearch={null}
        historyNowMs={null}
        autoFocusSearch={false}
      />
    </div>
  ) : (
    <div className="size-full bg-canvas" />
  );
  const page = (
    <>
      <TabNavigationRouteBridge />
      <NewTaskActionHost />
      {NOTICE_FIXTURE ? <Toaster /> : null}
      {NOTICE_FIXTURE ? <SweepReviewDialogHost /> : null}
      {SIDEBAR_NOTICE_FIXTURE ? (
        <MobileStripFormScope>
          <ThemeProvider>
            <RootDndProvider>
              <LandscapeSidebarShell surface={underlay} />
            </RootDndProvider>
          </ThemeProvider>
        </MobileStripFormScope>
      ) : (
        <>
          <AppColumnFrame
            placement="top"
            titleBand="header"
            columnRef={() => undefined}
            header={null}
            strip={null}
            banners={null}
            surface={underlay}
            mainTail={null}
            tail={null}
          />
          {NOTICE_FIXTURE ? <PhoneNavDrawer /> : <MobileNavDrawer />}
        </>
      )}
    </>
  );
  const scene = <FixtureOrganizationContext>{page}</FixtureOrganizationContext>;
  return HOST_ACTIONS ? <SignedInClient>{scene}</SignedInClient> : scene;
}

function LandscapeSidebarShell(props: {
  readonly surface: ReactNode;
}): ReactNode {
  const { chrome, strip, drawer } = useShellStrip();
  return (
    <AppColumnFrame
      columnRef={() => undefined}
      {...chrome}
      header={<MobileAppHeader />}
      strip={strip}
      banners={null}
      surface={props.surface}
      mainTail={null}
      tail={drawer}
    />
  );
}

function SignedInClient(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({
        identity: {
          userId: FIXTURE_ORGANIZATION_OWNER_ID,
          username: "sample.person",
          providerHandle: null,
        },
      }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

function buildRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: REMOTE_HOSTS })
            }
            fallback={<div data-fixture-runtime-fallback />}
          >
            <LazyMotion features={domMax}>
              <TooltipProvider>
                <WindowsBridgeContext.Provider value={WINDOWS_BRIDGE}>
                  <Fixture />
                </WindowsBridgeContext.Provider>
              </TooltipProvider>
            </LazyMotion>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId",
    component: () => null,
  });
  const epicTabRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId/$tabId",
    component: () => null,
  });
  const draftRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/draft/$draftId",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([
      indexRoute,
      epicRoute,
      epicTabRoute,
      draftRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={buildRouter()} />);
