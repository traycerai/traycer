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
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { MobileHistoryRow } from "@/components/epics/mobile/mobile-history-row";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import { seedPersonalTasks } from "./personal-tasks-seed";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * ONE TASK IN THE PHONE'S HISTORY LIST, with its "⋯" organize menu.
 *
 * The real `MobileHistoryRow` for one cloud task the person owns, under the
 * same providers `mobile-task-list-drawer.tsx` stands up (its host runtime,
 * organization context and listing seed, which that file cannot export
 * without mounting its own page). The host answers the Factory row's
 * read of the task as a cloud task, and advertises `epic.setTaskKind`, so the Factory row in the
 * menu's Labels is enabled. Only the host messenger is faked.
 *
 * `?theme=dark` sets dark mode.
 */
const TASK_ID = "fixture-history-task";
const TASK_TITLE = "Migrate the notification store";

const LOCAL_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-workstation",
  websocketUrl: "ws://127.0.0.1:9/workstation",
  version: "2.0.0",
  pid: 1,
  systemHostName: "workstation-7",
  displayName: "workstation-7",
  availability: "available",
};

const ITEM: HistoryItem = {
  listedByPeerId: LOCAL_HOST.hostId,
  id: TASK_ID,
  epicId: TASK_ID,
  taskType: "epic",
  title: TASK_TITLE,
  initialUserPrompt: "",
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
  updatedLabel: "about 2 hours ago",
  updatedBucket: "today",
  linkedRepos: [],
  linkedWorkspaces: [],
  chatHostIds: null,
  pullRequestNumbers: [],
  worktreeBranches: [],
  worktreePaths: [],
  ownership: "mine",
  permissionRole: "owner",
  isPinned: false,
};

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

let requestCounter = 0;

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `history-row-organize-${String(++requestCounter)}`,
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
      // The computer the app follows answers the Factory row's read: a task,
      // kept in the cloud.
      "epic.getTaskContexts": () => ({
        tasks: {
          [TASK_ID]: {
            status: "found",
            task: {
              epic: {
                light: {
                  id: TASK_ID,
                  title: TASK_TITLE,
                  initialUserPrompt: "",
                  ticketCount: 0,
                  specCount: 0,
                  storyCount: 0,
                  reviewCount: 0,
                  status: "draft",
                  createdAt: 0,
                  updatedAt: 0,
                  createdBy: FIXTURE_ORGANIZATION_OWNER_ID,
                  version: "1.0.0",
                },
                permission: {
                  role: "owner",
                  accessType: "direct",
                  userId: FIXTURE_ORGANIZATION_OWNER_ID,
                  grantedBy: FIXTURE_ORGANIZATION_OWNER_ID,
                  grantedAt: 0,
                },
                repos: [],
                workspaces: [],
                roomInfo: null,
              },
              pinned: false,
              home: "cloud",
              ownerEnvironmentId: "env-personal",
              kind: "task",
            },
          },
        },
        taskKindByTaskId: { [TASK_ID]: { kind: "task" } },
        localHomedTaskIds: [],
      }),
    },
  });

useAuthStore.getState().setSignedIn(
  {
    userId: FIXTURE_ORGANIZATION_OWNER_ID,
    userName: "Sample Person",
    email: "sample.person@example.com",
    avatarUrl: null,
  },
  { userId: FIXTURE_ORGANIZATION_OWNER_ID, username: "sample.person" },
  [],
);
// What the computer advertises. A recorded manifest is the host's whole
// method set, so it names every method the fixture answers: the Factory
// row's read, which carries the task's kind from `epic.getTaskContexts@1.5`,
// and the change of kind, on the computer and on the pool.
for (const hostId of [LOCAL_HOST.hostId, POOL_HOST_ID]) {
  recordNegotiatedHostManifest(hostId, {
    "host.status": { major: 1, minor: 0 },
    "host.notifications.indicatorState": { major: 1, minor: 0 },
    "epic.getTaskContexts": { major: 1, minor: 5 },
    "epic.setTaskKind": { major: 1, minor: 0 },
  });
}
// The listing names the task, for the row's own sake.
void seedPersonalTasks({
  queryClient,
  accountId: FIXTURE_ORGANIZATION_OWNER_ID,
  hostIds: [LOCAL_HOST.hostId],
  tasks: [[TASK_ID, TASK_TITLE]],
});
if (new URLSearchParams(window.location.search).get("theme") === "dark") {
  useSettingsStore.getState().setTheme("dark");
}

export function Page(): ReactNode {
  return (
    <FixtureOrganizationContext>
      <div className="w-full bg-background p-2 text-foreground">
        <MobileHistoryRow
          item={ITEM}
          timeLabel="2 hours ago"
          selectionMode={false}
          isSelected={false}
          isTrayOpen={false}
          isPinPending={false}
          onTrayOpenChange={() => undefined}
          onToggleSelection={() => undefined}
          onRequestDelete={() => undefined}
          onSetPinned={() => undefined}
          onOpen={() => undefined}
        />
      </div>
    </FixtureOrganizationContext>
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
              Promise.resolve({ kind: "hosts", entries: [] })
            }
            fallback={<div data-fixture-runtime-fallback />}
          >
            <LazyMotion features={domAnimation}>
              <TooltipProvider>
                <WindowsBridgeContext.Provider
                  value={{ bridge: null, hasHydrated: true }}
                >
                  <Page />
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
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, epicRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={buildRouter()} />);
