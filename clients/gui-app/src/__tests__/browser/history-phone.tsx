// First: the preference storage module is half of an import cycle with the
// migrations that read it, and loading it first is what lets the Vite dev
// server evaluate them in order.
import "@/lib/persist/preference-storage";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import type { HostNotificationsIndicatorState } from "@traycer/protocol/host/notifications/contracts";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  CloudListTasksRequest,
  LabelDefinition,
} from "@traycer/protocol/host/organization/schemas";
import { organizationViewSource } from "@/__tests__/organization-view-source";
import { EpicsListPanel } from "@/components/epics/epics-list-panel";
import {
  OrganizationDialogHost,
  type OrganizationDialog,
} from "@/components/organization/organization-dialogs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import type { TaskMoveRead } from "@/hooks/task-move/use-task-move-calls";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  useHostClient,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { poolListedTaskAt17 } from "@/lib/history-composition/test-support/history-wire-fixtures";
import { parseHistorySearch, patchHistorySearch } from "@/lib/history-search";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { setNativeKeyboardSnapshot } from "@/lib/native-keyboard";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import {
  historyRightActionsKey,
  useMobileHeaderStore,
} from "@/stores/layout/mobile-header-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { historyWorktree } from "./history-worktree";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * HISTORY ON A PHONE: the real panel at the phone's width, under a header that
 * holds the "⋯" it puts there. Only the computer's answers are made up.
 *
 * `?theme=dark` sets dark mode; `?filters=on` starts with a repository, a
 * computer and two labels on; `?inset=34` stands in for the home indicator's
 * height; `?stakes=on` gives one task a working agent and twelve a worktree
 * each, for a delete to name; `?marks=on` gives the rows every mark a task can
 * have after its title; `?pinned=4` pins that many, from the first.
 */
const params = new URLSearchParams(window.location.search);
const USER_ID = FIXTURE_ORGANIZATION_OWNER_ID;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const NOW = Date.now();

const LOCAL_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-workstation",
  websocketUrl: "ws://127.0.0.1:9/workstation",
  version: "2.0.0",
  pid: 1,
  systemHostName: "workstation-7",
  displayName: "workstation-7",
  availability: "available",
};
/** The account's other computers. */
const REMOTE_HOSTS = ["MacBook Air", "office-mac-mini", "bench-linux-01"].map(
  (name) => ({
    hostId: `fixture-host-${name}`,
    label: name,
    kind: "remote" as const,
    websocketUrl: null,
    version: null,
    transportDialability: "not-dialable" as const,
  }),
);
/** The last is gone from the account, as a task can outlive its computer. */
const HOSTS = [
  LOCAL_HOST.hostId,
  ...REMOTE_HOSTS.map(({ hostId }) => hostId),
  "fixture-host-gone-7431",
];

const LABEL_COLORS = ["#f28b82", "#8ab4f8", "#81c995", "#fdd663", "#c58af9"];
const LABELS: ReadonlyArray<LabelDefinition> = [
  "Security",
  "Infra",
  "Connectors",
  "Performance",
  "Release",
  "Docs",
  "A label with quite a long name",
].map((name, index) => ({
  ownerId: USER_ID,
  labelId: `label-${name}`,
  kind: "custom",
  systemKey: null,
  name,
  color: LABEL_COLORS[index % LABEL_COLORS.length],
  version: "1",
}));

interface FixtureTask {
  readonly title: string;
  readonly ageMs: number;
  readonly labels: ReadonlyArray<string>;
  readonly repos: ReadonlyArray<string>;
  readonly kind: TaskKind;
  readonly mine: boolean;
}

function task(
  title: string,
  ageMs: number,
  over: Partial<FixtureTask>,
): FixtureTask {
  return {
    title,
    ageMs,
    labels: [],
    repos: ["traycer-internal"],
    kind: "task",
    mine: true,
    ...over,
  };
}

const TASKS: ReadonlyArray<FixtureTask> = [
  task("SOC II Audit", 11 * DAY_MS, { labels: ["Security"] }),
  task("VAPT Remediation for SOC2", 17 * DAY_MS, {
    labels: ["Security", "Infra", "Release"],
  }),
  task("Post-Quantum Cryptography Audit", 21 * DAY_MS, {
    labels: ["Security"],
  }),
  task("Migrate the notification store", 35 * MINUTE_MS, {
    labels: ["Connectors"],
  }),
  task("Slack Setup Testing", 38 * MINUTE_MS, {}),
  task("Release Bot", 52 * MINUTE_MS, { labels: ["Release"], kind: "factory" }),
  task(
    "Linux Development Workstation Configuration for the Whole Team",
    DAY_MS + 20 * MINUTE_MS,
    {
      labels: ["A label with quite a long name"],
      repos: ["traycer-internal", "traycer"],
      mine: false,
    },
  ),
  ...Array.from({ length: 8 }, (_, index) =>
    task(`Older task ${String(index + 1)}`, (40 + index * 9) * DAY_MS, {
      repos: [["traycer", "docs", "website"][index % 3]],
    }),
  ),
];

const PINNED_COUNT = Number(params.get("pinned") ?? "3");

const taskId = (listed: FixtureTask): string => `fixture-${listed.title}`;

function wireRow(listed: FixtureTask): ListTaskLight {
  const updatedAt = NOW - listed.ageMs;
  const row = poolListedTaskAt17({
    id: taskId(listed),
    title: listed.title,
    grant: {
      role: listed.mine ? "owner" : "editor",
      accessType: "direct",
      userId: listed.mine ? USER_ID : "fixture-teammate",
      grantedBy: listed.mine ? USER_ID : "fixture-teammate",
      grantedAt: 1,
    },
    pinned: TASKS.indexOf(listed) < PINNED_COUNT,
    recentAt: updatedAt,
    updatedAt,
  });
  return {
    ...row,
    epic: {
      ...row.epic,
      repos: listed.repos.map((repo) => ({
        task: null,
        repoIdentifier: { owner: "traycerai", repo },
        createdAt: 1,
        createdBy: USER_ID,
      })),
    },
    kind: listed.kind,
  };
}

function matching(
  filters: CloudListTasksRequest["filters"],
): ReadonlyArray<FixtureTask> {
  const query = (filters?.query ?? "").toLowerCase();
  const labels = filters?.labelNames ?? [];
  const kinds = filters?.taskKinds ?? [];
  return TASKS.filter(
    (listed) =>
      listed.title.toLowerCase().includes(query) &&
      (kinds.length === 0 || kinds.includes(listed.kind)) &&
      (labels.length === 0 ||
        labels.some((label) => listed.labels.includes(label))),
  );
}

function historyPage(request: CloudListTasksRequest) {
  return {
    tasks: matching(request.filters).map(wireRow),
    hasMore: false,
    completeness: {
      cloudPage: "settled" as const,
      facets: "server" as const,
      localRows: "none" as const,
      sort: "server" as const,
    },
    facets: {
      repos: ["traycer-internal", "traycer", "docs", "website"].map(
        (repo, index) => ({
          repoIdentifier: { owner: "traycerai", repo },
          count: 40 - index * 9,
        }),
      ),
      workspaces: [
        {
          workspaceIdentifier: {
            hostId: "fixture-host-MacBook Air",
            workspacePath: "/Users/sample/code/traycer",
          },
          count: 9,
        },
      ],
      ownershipScopes: [
        { value: "mine" as const, count: 40 },
        { value: "shared" as const, count: 4 },
      ],
      chatHosts: HOSTS.map((hostId, index) => ({ hostId, count: 30 - index })),
    },
    organizationFacets: { labelNames: LABELS.map((label) => label.name) },
    appliedFilterContract: "v1.4" as const,
  };
}

useAuthStore.getState().setSignedIn(
  {
    userId: USER_ID,
    userName: "Sample Person",
    email: "sample.person@example.com",
    avatarUrl: null,
  },
  { userId: USER_ID, username: "sample.person" },
  [],
);
declare global {
  interface Window {
    /** Raises the installed iPhone app's keyboard, as its bridge reports it. */
    __raiseKeyboard: (heightPx: number) => void;
  }
}

document.documentElement.classList.add("traycer-native-keyboard");
window.__raiseKeyboard = (heightPx) => {
  document.documentElement.style.setProperty(
    "--keyboard-inset",
    `${String(heightPx)}px`,
  );
  setNativeKeyboardSnapshot({ open: true, transitioning: false }, heightPx);
};
document.documentElement.style.setProperty(
  "--safe-area-inset-bottom",
  `${params.get("inset") ?? "0"}px`,
);
useSettingsStore
  .getState()
  .setTheme(params.get("theme") === "dark" ? "dark" : "light");
useHistorySearchStore.setState({
  search: patchHistorySearch(
    parseHistorySearch({}),
    params.get("filters") === "on"
      ? {
          labelNames: ["Security", "Release"],
          repos: ["traycerai/traycer-internal"],
          chatHosts: ["fixture-host-bench-linux-01"],
        }
      : {},
  ),
});

recordNegotiatedHostManifest(
  LOCAL_HOST.hostId,
  buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
);

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const queryClient = createPageQueryClient();

/** The teams a task can be moved to. */
queryClient.setQueryData(settingsEnvironmentListKey(USER_ID, []), {
  environments: ["Design", "Platform"].map((name) => ({
    environmentId: `fixture-environment-${name}`,
    ownerKind: "organization",
    ownerId: `fixture-team-${name}`,
    roomId: `fixture-room-${name}`,
    label: name,
    effectiveRole: "editor",
    kind: "team",
    hostCount: 1,
    providerHandle: name.toLowerCase(),
  })),
});
const NOT_MOVING: TaskMoveRead = {
  kind: "move",
  move: null,
  startsAllowed: true,
};
for (const listed of TASKS) {
  queryClient.setQueryData(
    taskMoveQueryKeys.move(USER_ID, taskId(listed)),
    NOT_MOVING,
  );
}

const STAKES = params.get("stakes") === "on";
const MARKS = params.get("marks") === "on";
const WORKING = [
  ...(STAKES ? [TASKS[1]] : []),
  ...(MARKS ? [TASKS[3]] : []),
].map(taskId);
if (WORKING.length > 0) {
  const agents = new Set(["fixture-agent"]);
  useAgentActivityStore.setState({
    byHost: new Map([
      [
        LOCAL_HOST.hostId,
        {
          servedBy: null,
          connectionStatus: "open",
          cloudSyncStatus: null,
          byEpic: new Map(
            WORKING.map((epicId) => [
              epicId,
              { working: agents, turn: agents, doing: new Map() },
            ]),
          ),
          stateFrameSeenThisEpoch: true,
          settled: true,
        },
      ],
    ]),
  });
}

const QUIET: HostNotificationsIndicatorState = {
  pendingFork: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadFailure: false,
  unreadDone: false,
  unreadCount: 0,
  unreadWorthReading: false,
};
/** One finished and not looked at, two waiting for the person, one failed. */
const INDICATORS: Readonly<Record<string, HostNotificationsIndicatorState>> =
  MARKS
    ? {
        [taskId(TASKS[0])]: { ...QUIET, unreadDone: true, unreadCount: 1 },
        [taskId(TASKS[1])]: { ...QUIET, pendingApproval: true },
        [taskId(TASKS[5])]: { ...QUIET, unreadFailure: true, unreadCount: 1 },
        [taskId(TASKS[6])]: { ...QUIET, pendingInterview: true },
      }
    : {};
if (MARKS) {
  const open = [TASKS[1], TASKS[6]].map((listed) => ({
    tabId: `tab-${taskId(listed)}`,
    epicId: taskId(listed),
    name: listed.title,
  }));
  useEpicCanvasStore.setState({
    openTabOrder: open.map(({ tabId }) => tabId),
    tabsById: Object.fromEntries(open.map((tab) => [tab.tabId, tab])),
  });
}

let requestCounter = 0;

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `history-phone-${String(++requestCounter)}`,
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
        epics: INDICATORS,
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": (request) => {
        const found = TASKS.filter((listed) =>
          request.taskIds.includes(taskId(listed)),
        );
        return {
          tasks: Object.fromEntries(
            found.map((listed) => [
              taskId(listed),
              { status: "found" as const, task: wireRow(listed) },
            ]),
          ),
          taskKindByTaskId: Object.fromEntries(
            found.map((listed) => [taskId(listed), { kind: listed.kind }]),
          ),
        };
      },
      "epic.listTasks": (request) => historyPage(request),
      "worktree.listAllForHost": () => ({
        worktrees: TASKS.slice(0, STAKES ? 12 : 0).map((listed, index) =>
          historyWorktree(
            {
              epicId: taskId(listed),
              title: listed.title,
              repo: listed.repos[0],
            },
            index,
          ),
        ),
        nextCursor: null,
      }),
      "organization.history": (request) => historyPage(request),
      "chat.search": (request) => ({
        chatMatches: [],
        chatNextCursor: null,
        messageMatches: [
          {
            epicId: taskId(TASKS[3]),
            ownerUserId: USER_ID,
            chatId: "fixture-chat",
            title: "Store migration",
            lifecycleState: "active" as const,
            updatedAt: NOW - DAY_MS,
            mark: null,
            matchCount: 1,
            best: {
              messageId: "fixture-message",
              tier: "assistant" as const,
              createdAt: NOW - DAY_MS,
              interAgent: false,
              truncated: false,
              snippet: {
                text: `${request.query} is what this message is about`,
                highlights: [{ start: 0, end: request.query.length }],
              },
            },
            messages: [],
          },
        ],
        messageNextCursor: null,
        indexState: "complete" as const,
      }),
    },
  });

const LABEL_VIEW = organizationViewSource({
  catalog: [...LABELS],
  groups: { version: "1", groups: [], memberships: [] },
  appearances: [],
  taskLabels: Object.fromEntries(
    TASKS.map((listed) => [
      taskId(listed),
      {
        labels: LABELS.filter((label) =>
          listed.labels.includes(label.name),
        ).map((label) => ({ ...label, assignmentId: `on-${label.labelId}` })),
        removed: [],
      },
    ]),
  ),
  ready: true,
  authenticationRequired: false,
  pending: [],
  failures: [],
});

/** The account's labels, and the dialogs the menus open. */
function Organization(props: { readonly children: ReactNode }): ReactNode {
  const client = useHostClient();
  const [dialog, setDialog] = useState<OrganizationDialog | null>(null);
  const value = useMemo<OrganizationContextValue>(
    () => ({
      client,
      supported: true,
      hostSupport: true,
      userId: USER_ID,
      createsTeamLabels: true,
      ...LABEL_VIEW,
      register: () => () => undefined,
      openDialog: setDialog,
      command: () => Promise.resolve(undefined),
      refresh: () => Promise.resolve(undefined),
    }),
    [client],
  );
  return (
    <OrganizationContext value={value}>
      {props.children}
      <OrganizationDialogHost
        dialog={dialog}
        onClose={() => setDialog(null)}
        returnFocusTo={null}
      />
    </OrganizationContext>
  );
}

/** Holds the page back until the computer's client knows who is asking. */
function SignedInClient(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({
        identity: {
          userId: USER_ID,
          username: "sample.person",
          providerHandle: null,
        },
      }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

function Header(): ReactNode {
  const actions = useMobileHeaderStore((state) =>
    state.rightActionEntries.get(historyRightActionsKey("page")),
  );
  return (
    <header
      data-mobile-shell-touch-scope=""
      className="flex h-10 shrink-0 items-center justify-between px-4"
    >
      <h1>History</h1>
      {actions}
    </header>
  );
}

export function Page(): ReactNode {
  return (
    // The padding is the phone's status bar, which the app keeps clear.
    <div className="flex h-safe-dvh w-full flex-col bg-canvas pt-6 text-foreground [--history-surface:var(--canvas)]">
      <Header />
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
                <WindowsBridgeContext.Provider
                  value={{ bridge: null, hasHydrated: true }}
                >
                  <ThemeProvider>
                    <SignedInClient>
                      <Organization>
                        <Page />
                      </Organization>
                    </SignedInClient>
                  </ThemeProvider>
                </WindowsBridgeContext.Provider>
              </TooltipProvider>
            </LazyMotion>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const anyRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "$",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([anyRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

const container = document.getElementById("root");
if (container !== null)
  createRoot(container).render(<RouterProvider router={buildRouter()} />);
