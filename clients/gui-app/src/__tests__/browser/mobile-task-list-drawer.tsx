// First: the preference storage module is half of an import cycle with the
// migrations that read it, and loading it first is what lets the Vite dev
// server evaluate them in order.
import "@/lib/persist/preference-storage";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import { AppColumnFrame } from "@/components/layout/app-column-frame";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { MobileNavDrawer } from "@/components/layout/shell/mobile-nav-drawer";
import { MobileTaskListDrawer } from "@/components/layout/shell/mobile-task-list-drawer";
import { NewTaskActionHost } from "@/components/task-bots/new-conversation-actions-host";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import type { ThemePreset } from "@/lib/theme-presets";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { setMobileApp } from "@/lib/mobile-app";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { tabItemId, tabRefKey, type StripItem } from "@/stores/tabs/layout";
import type { TabCustomizations } from "@/stores/tabs/tab-groups";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { seedPersonalTasks } from "./personal-tasks-seed";
import { seedDraftsAndSystemTabs } from "./draft-tabs-seed";
import { seedSideStripMarks } from "./side-tab-strip-seed";
import {
  PHONE_HISTORY_TASK_COUNT,
  seedPhoneDrawerHistory,
} from "./phone-drawer-history-seed";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import {
  FIXTURE_ORGANIZATION_OWNER_ID,
  organizationCustomization,
  organizationGroup,
} from "./organization-seed";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE PHONE'S TASK-LIST DRAWER as a signed-in person with a real fleet sees it.
 *
 * The real `MobileTaskListDrawer`, open, over the real stores: an account with
 * a long name and email (so the foot's account row and the menu it opens
 * draw), six hosts with long names (the menu's Host section and the foot's
 * host line), fourteen open tasks with titles of mixed lengths, one of them
 * with an unread failure, and no factories. Only the host messenger is faked.
 *
 * `window.__mobileTaskListDrawerProbe.setTheme` switches mode and palette
 * through the real settings store and theme applier.
 *
 * `?history=1` is a long-used phone instead (`seedPhoneDrawerHistory`): 175
 * tasks in History, every one still an open tab, with pins, recent use, a
 * draft and a working task; History answers its first page of 20.
 * `?history=all` answers all 175 on that page, as the host's reads of each
 * open task do for the open-tabs list.
 *
 * `?drawer=nav` renders the phone's drawer, `MobileNavDrawer`, in place of
 * this one.
 *
 * `?home=1` turns Home on, which draws its fixed row under the drawer's top row.
 *
 * `?drafts=1` opens six stored drafts and opens Settings and History after
 * the tasks.
 *
 * `?hosts=N` (1 to 6, default 6) lists fewer hosts; `?tasks=N` (default 14)
 * opens fewer tasks, and `?tasks=none` none; `?ticked=personal` ticks Personal alone. `?group=1` (low in the list) or `?group=high` (under the open task) puts three tasks in the "Work" group
 * (`fixture-group`). `?app=1` is the installed mobile app: `isMobileApp()` is
 * true and the drawer is the app's own `MobileNavDrawerSurface`, whose panel is
 * `mobile-nav-drawer`, not the Sheet.
 */
declare global {
  interface Window {
    __mobileTaskListDrawerProbe?: {
      readonly ready: boolean;
      readonly setTheme: (mode: "light" | "dark", preset: ThemePreset) => void;
      /** The open draft's marker: its kind, and the environment it was started under. */
      readonly activeDraftIntro: () => {
        readonly kind: string;
        readonly environmentId: string;
        readonly bucket: string;
        readonly ownerId: string | null;
      } | null;
    };
  }
}

const params = new URLSearchParams(window.location.search);

function countParam(name: string, fallback: number, max: number): number {
  const parsed = Number(params.get(name));
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= max
    ? parsed
    : fallback;
}

const HOST_COUNT = countParam("hosts", 6, 6);
const TASK_COUNT =
  params.get("tasks") === "none" ? 0 : countParam("tasks", 14, 14);
/** `?marks=1`: the tasks hold every combination of marks a row can show, in the cloud feed mode. */
const MARKS = params.get("marks") === "1";
const GROUP_PARAM = params.get("group");
const GROUPED = GROUP_PARAM === "1" || GROUP_PARAM === "high";
const GROUP_ID = "fixture-group";
/**
 * The tasks `?group=1` puts in the group: low in the list, where the editor
 * under its label would reach a keyboard. `?group=high` puts them right under
 * the open task, where there is room below the label for the whole editor.
 */
const GROUPED_TASKS = GROUP_PARAM === "high" ? [1, 2, 3] : [6, 7, 8];

// `?ticked=personal`: only Personal is ticked in the environment switcher, so the
// list draws one section; `?ticked=pair` ticks Personal and the team "acme". With
// `?listing=1` the open tasks are Personal's and the environment directory is answered.
const TICKED = params.get("ticked");
if (TICKED === "personal") {
  useSideTabStripStore.setState({
    excludedEnvironmentIds: ["local:fixture-host-workstation", "env-acme"],
  });
} else if (TICKED === "pair") {
  useSideTabStripStore.setState({
    excludedEnvironmentIds: ["local:fixture-host-workstation"],
  });
} else if (TICKED === "computer-connecting") {
  useSideTabStripStore.setState({
    excludedEnvironmentIds: [
      "personal",
      "env-acme",
      "local:fixture-host-workstation",
    ],
  });
}

const LOCAL_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-workstation",
  websocketUrl: "ws://127.0.0.1:9/workstation",
  version: "2.0.0",
  pid: 1,
  systemHostName: "workstation-7",
  displayName: "workstation-7.us-central1-a.c.sample-project.internal",
  availability: "available",
};

function remote(
  hostId: string,
  label: string,
  dialable: boolean,
): HostDirectoryEntry {
  return {
    hostId,
    label,
    kind: "remote",
    websocketUrl: dialable ? `ws://127.0.0.1:9/${hostId}` : null,
    version: "2.0.0",
    transportDialability: dialable ? "dialable" : "not-dialable",
  };
}

const REMOTE_HOSTS: readonly HostDirectoryEntry[] = [
  remote("fixture-host-laptop", "Studio laptop of the sample team (2)", true),
  remote(
    "fixture-host-render",
    "render-node-3.eu-north1-c.c.sample-project.internal (staging)",
    true,
  ),
  remote("fixture-host-review", "Review sandbox 2b8d-long-running-check", true),
  remote(
    "fixture-host-gpu",
    "gpu-runner-09.us-east1-b.c.sample-project.internal (nightly)",
    false,
  ),
  remote("fixture-host-office", "Office desktop", true),
].slice(0, HOST_COUNT - 1);

const REGISTRY: HostListResponse = {
  hosts: REMOTE_HOSTS.map((entry) => ({
    hostId: entry.hostId,
    displayName: entry.label,
    platform: "darwin",
    kind: "personal",
    publicKey: "fixture",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatePolicy: "manual",
    status: {
      connectivity: entry.websocketUrl === null ? "offline" : "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: entry.version,
      lastSeenAt: new Date(Date.now() - 86_400_000).toISOString(),
    },
  })),
};

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: LOCAL_HOST,
  hosts: REMOTE_HOSTS,
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const WINDOWS_BRIDGE = { bridge: null, hasHydrated: true } as const;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
// The fixture has no authn, whose fetch answers a signed-out `null`: the
// account's host registry is answered with the fleet instead.
queryClient.getQueryCache().subscribe(() => {
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey: ["auth", "registered-hosts"] })) {
    if (query.state.data !== REGISTRY)
      queryClient.setQueryData(query.queryKey, REGISTRY);
  }
});

let requestCounter = 0;

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `mobile-task-list-drawer-${String(++requestCounter)}`,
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
    },
  });

const TASK_TITLES: readonly string[] = [
  "Fix login redirect",
  "Staging CDP verification across every regional cluster before the release",
  "Onboarding copy",
  "Migrate the notification store to the account-scoped schema and back-fill history",
  "Release checklist",
  "Delta migration",
  "GUI sidebar redesign",
  "Cookie sync perf",
  "Investigate why the host watcher drops events after a laptop sleeps for hours",
  "Layout persist schema",
  "Launch notes",
  "React UI performance",
  "Billing page copy",
  "Retire the legacy relay path",
];
/** The task whose last turn failed and is unread, which draws the Failed chip. */
const FAILED_EPIC_ID = "fixture-drawer-5";

function taskId(index: number): string {
  return `fixture-drawer-${String(index)}`;
}

function seedTasks(): void {
  const refs: TabRef[] = TASK_TITLES.slice(0, TASK_COUNT).map((name, index) => {
    const id = taskId(index);
    useEpicCanvasStore.getState().seedEpic(id, { tabId: id, name }, []);
    return { kind: "epic", id };
  });
  if (TICKED === "computer-connecting") {
    const remoteHostId = REMOTE_HOSTS[0]?.hostId ?? "fixture-host-laptop";
    const draftId = useLandingDraftStore
      .getState()
      .createDraftWithId("fixture-computer-draft", null);
    useLandingDraftStore.getState().setDraftIntro(draftId, {
      kind: "task",
      environment: {
        id: `local:${remoteHostId}`,
        bucket: "local",
        ownerId: null,
        hostId: remoteHostId,
      },
      badgeColor: null,
      openedAt: 1,
      accountId: FIXTURE_ORGANIZATION_OWNER_ID,
      hostId: remoteHostId,
    });
    refs.unshift({ kind: "draft", id: draftId });
  }
  const items: StripItem[] = refs.map((ref) => ({
    kind: "tab",
    id: tabItemId(ref),
    ref,
  }));
  const customizations: TabCustomizations = Object.fromEntries(
    GROUPED
      ? GROUPED_TASKS.map((index) => [
          tabRefKey({ kind: "epic", id: taskId(index) }),
          organizationCustomization({
            color: null,
            icon: null,
            groupId: GROUP_ID,
          }),
        ])
      : [],
  );
  useTabsStore.setState({
    version: 2,
    items,
    activeItemId: items[0]?.id ?? null,
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
    groups: GROUPED
      ? {
          [GROUP_ID]: organizationGroup({
            name: "Work",
            color: "#8ab4f8",
            collapsed: false,
          }),
        }
      : {},
    customizations,
  });
  if (TASK_COUNT > 5) {
    const notifications = useAppLocalNotificationsStore.getState();
    notifications.activateIdentity(FIXTURE_ORGANIZATION_OWNER_ID);
    notifications.upsert({
      id: "fixture-drawer-failure",
      originHostId: null,
      updatedAt: 1,
      readAt: null,
      kind: "host.error",
      sourceRef: null,
      payload: { kind: "epic", epicId: FAILED_EPIC_ID },
      message: "The agent stopped with an error",
      detail: null,
    });
  }
}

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
useLayoutStore.setState({
  arrangement: { ...DEFAULT_ARRANGEMENT, sideStripView: "layered" },
});
if (params.get("home") === "1") {
  useLayoutStore.getState().setRegionValues("homeTab", { shown: "shown" });
}
const HISTORY_PARAM = params.get("history");
if (HISTORY_PARAM === "1" || HISTORY_PARAM === "all") {
  void seedPhoneDrawerHistory({
    queryClient,
    accountId: FIXTURE_ORGANIZATION_OWNER_ID,
    hostIds: [LOCAL_HOST.hostId],
    pageSize: HISTORY_PARAM === "all" ? PHONE_HISTORY_TASK_COUNT : 20,
  });
} else seedTasks();
if (params.get("listing") === "1") {
  void seedPersonalTasks({
    queryClient,
    accountId: FIXTURE_ORGANIZATION_OWNER_ID,
    hostIds: [LOCAL_HOST.hostId],
    tasks: TASK_TITLES.slice(0, TASK_COUNT).map((title, index) => [
      taskId(index),
      title,
    ]),
    teamLabel: null,
  });
}
if (params.get("drafts") === "1") seedDraftsAndSystemTabs();
if (MARKS) seedSideStripMarks(false);
if (params.get("theme") === "dark")
  useSettingsStore.getState().setTheme("dark");
if (params.get("app") === "1") setMobileApp(true);
useMobileNavStore.getState().setOpen(true);

window.__mobileTaskListDrawerProbe = {
  ready: true,
  setTheme: (mode, preset) => {
    useSettingsStore.getState().setTheme(mode);
    useSettingsStore.getState().setThemePreset(preset);
  },
  activeDraftIntro: () => {
    const draftId = useTabsStore
      .getState()
      .activeItemId?.replace(/^tab:draft:/, "");
    const intro = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId)?.intro;
    return intro === undefined
      ? null
      : {
          kind: intro.kind,
          environmentId: intro.environment.id,
          bucket: intro.environment.bucket,
          ownerId: intro.environment.ownerId,
        };
  },
};

export function Fixture(): ReactNode {
  const drawer = (
    <FixtureOrganizationContext>
      <RootDndProvider>
        <TabNavigationRouteBridge />
        <NewTaskActionHost />
        <AppColumnFrame
          placement="top"
          titleBand="header"
          columnRef={() => undefined}
          header={null}
          strip={null}
          banners={null}
          surface={<div className="size-full bg-canvas" />}
          mainTail={null}
          tail={null}
        />
        {params.get("drawer") === "nav" ? (
          <MobileNavDrawer />
        ) : (
          <MobileTaskListDrawer />
        )}
      </RootDndProvider>
    </FixtureOrganizationContext>
  );
  return MARKS ? (
    <NotificationFeedModeContext.Provider value="cloud">
      {drawer}
    </NotificationFeedModeContext.Provider>
  ) : (
    drawer
  );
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
            <LazyMotion features={domAnimation}>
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
