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
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/index";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeHostEntryV16 } from "@traycer/protocol/host/worktree-schemas";
import type {
  CloudListTasksRequest,
  LabelDefinition,
} from "@traycer/protocol/host/organization/schemas";
import { EpicsListPanel } from "@/components/epics/epics-list-panel";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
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
import { parseHistorySearch } from "@/lib/history-search";
import { poolListedTaskAt17 } from "@/lib/history-composition/test-support/history-wire-fixtures";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { organizationViewSource } from "@/__tests__/organization-view-source";
import { customTaskLabel } from "@/__tests__/organization-label-fixtures";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * History on a wide window, over a computer that answers its list, its filter
 * counts and its message search from the tasks below.
 *
 * `frame=<px>` sets the width History is given (default 1180), `theme=light`
 * the light theme, `empty=1` an account with no tasks, `tasks=<n>` how many it
 * has (default 32; more than a page of them loads page by page). `working=1`
 * gives every eighth task a working agent, `worktrees=<n>` gives the first
 * tasks one worktree each, and `refuse=<n>` keeps the last tasks of a delete.
 * Any `history*` parameter of an `/epics` link sets the search it opens with.
 *
 * `rows=1` adds what History's rows draw: two pinned tasks, labels on tasks, a
 * branch and a pull request, and an agent working on the third task.
 * `status=idle` or `status=needs-you` puts that task in another state.
 */
const params = new URLSearchParams(window.location.search);
const USER_ID = FIXTURE_ORGANIZATION_OWNER_ID;
const WITH_ROW_DATA = params.get("rows") === "1";
const STATUS = WITH_ROW_DATA ? (params.get("status") ?? "working") : "idle";
const BRANCH = "release/desktop-train";
const DAY_MS = 86_400_000;
const NOW = Date.now();

const LOCAL_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-air",
  websocketUrl: "ws://127.0.0.1:9/air",
  version: "2.0.0",
  pid: 1,
  systemHostName: "macbook-air.local",
  displayName: "MacBook Air",
  availability: "available",
};

const LABEL_COLORS = ["#8ab4f8", "#f28b82", "#81c995", "#fdd663", "#c58af9"];
const LABEL_NAMES = [
  "Bots",
  "Bug",
  "Desktop",
  "Infra",
  "Mobile",
  "Performance",
  "Release",
];
const CATALOG: ReadonlyArray<LabelDefinition> = LABEL_NAMES.map(
  (name, index) => ({
    ownerId: USER_ID,
    labelId: `label-${name}`,
    kind: "custom",
    systemKey: null,
    name,
    color: LABEL_COLORS[index % LABEL_COLORS.length],
    version: "1",
  }),
);

interface FixtureTask {
  readonly title: string;
  readonly kind: TaskKind;
  readonly labels: ReadonlyArray<string>;
  readonly repo: string;
  readonly folder: string;
  readonly hostId: string;
  readonly mine: boolean;
  readonly ageDays: number;
}

const OTHER_HOSTS = ["build-box", "studio-7", "old-laptop"];
const REPOS = ["traycer", "traycer-internal", "docs", "infra", "website"];
const TITLES = [
  "Sandbox integration strategy",
  "Sandbox settings redesign",
  "Voice input delay on first press",
  "Billing export retry fix",
  "Release train for the desktop app",
  "Notification store migration",
  "A task whose title is far too long to fit on one line of a narrow History window",
  "Bots panel on the phone",
];

const TASK_COUNT =
  params.get("empty") === "1" ? 0 : Number(params.get("tasks") ?? "32");
const TASKS: ReadonlyArray<FixtureTask> = Array.from(
  { length: TASK_COUNT },
  (_, index) => ({
    title:
      index < TITLES.length
        ? TITLES[index]
        : `${TITLES[index % TITLES.length]} ${index}`,
    kind: index % 6 === 4 ? "factory" : "task",
    labels: index % 3 === 0 ? [LABEL_NAMES[index % 7]] : [],
    repo: REPOS[Math.floor(Math.sqrt(index)) % REPOS.length],
    folder: `/Users/sample/Developer/${REPOS[Math.floor(Math.sqrt(index)) % REPOS.length]}`,
    hostId: index % 2 === 0 ? LOCAL_HOST.hostId : OTHER_HOSTS[index % 3],
    mine: index % 5 !== 3,
    ageDays: index,
  }),
);

const deletedIds = new Set<string>();

function taskId(task: FixtureTask): string {
  return `fixture-${task.title}`;
}

const PINNED = new Set<string>(
  WITH_ROW_DATA ? TASKS.slice(0, 2).map(taskId) : [],
);
const WORKTREE_TASK = WITH_ROW_DATA ? TASKS.at(0) : undefined;
const STATUS_TASK = WITH_ROW_DATA ? TASKS.at(2) : undefined;
const WORKING_TASKS = TASKS.filter(
  (task, index) =>
    (params.get("working") === "1" && index % 8 === 0) ||
    (STATUS === "working" && task === STATUS_TASK),
);

function wireRow(task: FixtureTask): ListTaskLight {
  const updatedAt = NOW - task.ageDays * DAY_MS;
  const row = poolListedTaskAt17({
    id: taskId(task),
    title: task.title,
    grant: {
      role: "owner",
      accessType: "direct",
      userId: task.mine ? USER_ID : "fixture-teammate",
      grantedBy: task.mine ? USER_ID : "fixture-teammate",
      grantedAt: 1,
    },
    pinned: PINNED.has(taskId(task)),
    recentAt: updatedAt,
    updatedAt,
  });
  return {
    ...row,
    epic: {
      ...row.epic,
      repos: [
        {
          task: null,
          repoIdentifier: { owner: "traycerai", repo: task.repo },
          createdAt: 1,
          createdBy: USER_ID,
        },
      ],
      workspaces: [
        {
          task: null,
          hostId: task.hostId,
          workspacePath: task.folder,
          createdAt: 1,
        },
      ],
    },
    chatHostIds: [task.hostId],
    kind: task.kind,
  };
}

function includesAny(
  wanted: ReadonlyArray<string> | undefined,
  held: ReadonlyArray<string>,
): boolean {
  return (
    wanted === undefined ||
    wanted.length === 0 ||
    wanted.some((value) => held.includes(value))
  );
}

function matching(
  filters: CloudListTasksRequest["filters"],
): ReadonlyArray<FixtureTask> {
  const tasks = TASKS.filter((task) => !deletedIds.has(taskId(task)));
  if (filters === null) return tasks;
  const query = (filters.query ?? "").toLowerCase();
  return tasks.filter(
    (task) =>
      (task.title.toLowerCase().includes(query) ||
        (task === WORKTREE_TASK && query !== "" && BRANCH.includes(query))) &&
      includesAny(filters.taskKinds, [task.kind]) &&
      includesAny(filters.labelNames, task.labels) &&
      includesAny(filters.ownershipScopes, [task.mine ? "mine" : "shared"]) &&
      includesAny(filters.chatHostIds, [task.hostId]) &&
      includesAny(
        filters.repoIdentifiers?.map((repo) => repo.repo),
        [task.repo],
      ) &&
      includesAny(
        filters.workspaceIdentifiers?.map(
          (folder) => `${folder.hostId}:${folder.workspacePath}`,
        ),
        [`${task.hostId}:${task.folder}`],
      ),
  );
}

function counted(
  values: ReadonlyArray<string>,
): ReadonlyArray<readonly [string, number]> {
  const counts = new Map<string, number>();
  values.forEach((value) => counts.set(value, (counts.get(value) ?? 0) + 1));
  return Array.from(counts);
}

function historyPage(request: CloudListTasksRequest) {
  const tasks = matching(request.filters);
  const end = Number(request.cursor ?? "0") + request.limit;
  return {
    tasks: tasks.slice(end - request.limit, end).map(wireRow),
    hasMore: tasks.length > end,
    ...(tasks.length > end ? { nextCursor: String(end) } : {}),
    completeness: {
      cloudPage: "settled" as const,
      facets: "server" as const,
      localRows: "none" as const,
      sort: "server" as const,
    },
    facets: {
      repos: counted(tasks.map((task) => task.repo)).map(([repo, count]) => ({
        repoIdentifier: { owner: "traycerai", repo },
        count,
      })),
      workspaces: counted(
        tasks.map((task) => `${task.hostId}:${task.folder}`),
      ).map(([key, count]) => ({
        workspaceIdentifier: {
          hostId: key.slice(0, key.indexOf(":")),
          workspacePath: key.slice(key.indexOf(":") + 1),
        },
        count,
      })),
      ownershipScopes: [
        { value: "mine" as const, count: tasks.filter((t) => t.mine).length },
        {
          value: "shared" as const,
          count: tasks.filter((t) => !t.mine).length,
        },
      ],
      chatHosts: counted(tasks.map((task) => task.hostId)).map(
        ([hostId, count]) => ({ hostId, count }),
      ),
    },
    organizationFacets: { labelNames: [...LABEL_NAMES] },
    appliedFilterContract: "v1.4" as const,
  };
}

/** In turn: nothing to lose, uncommitted files, commits only here, not checked. */
function worktreeOf(task: FixtureTask, index: number): WorktreeHostEntryV16 {
  const slug = task.title.toLowerCase().replaceAll(" ", "-");
  const branchStatuses = [
    { ahead: 0, behind: 0, mergedIntoDefault: true },
    { ahead: 0, behind: 0, mergedIntoDefault: true },
    { ahead: 3, behind: 1, mergedIntoDefault: false },
    null,
  ];
  return {
    worktreePath: `/Users/sample/.traycer/worktrees/${slug}`,
    repoLabel: `traycerai/${task.repo}`,
    repoIdentifier: { owner: "traycerai", repo: task.repo },
    branch: slug,
    inUse: false,
    uncommittedCount: index % 4 === 1 ? index + 1 : 0,
    gitRemovable: true,
    scripts: null,
    lastActivityAt: NOW,
    owners: [
      {
        epicId: taskId(task),
        ownerKind: "chat",
        ownerId: `fixture-owner-${index}`,
        updatedAt: NOW,
      },
    ],
    branchStatus: branchStatuses[index % 4],
    createdAt: NOW,
    prState: null,
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: false,
    resolvedAt: NOW,
    presence: "present",
    gitUnreadable: false,
  };
}

function deleteTasks(ids: ReadonlyArray<string>) {
  const keptFrom = ids.length - Number(params.get("refuse") ?? "0");
  return {
    results: ids.map((taskId, index) => {
      if (index >= keptFrom) {
        return {
          taskId,
          success: false,
          errorMessage: "Traycer cloud did not answer",
        };
      }
      deletedIds.add(taskId);
      return { taskId, success: true, home: "cloud" as const };
    }),
  };
}

const MESSAGES = [
  "The sandbox wakes from memory in under a second",
  "Moved the sandbox settings under Environments",
  "Release notes mention the sandbox size picker",
];

function messageMatch(
  text: string,
  index: number,
  query: string,
): ChatSearchMessageMatch {
  const createdAt = NOW - index * 3 * DAY_MS;
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  return {
    epicId: `fixture-${TITLES[index]}`,
    ownerUserId: USER_ID,
    chatId: `fixture-chat-${index}`,
    title: `Agent on ${TITLES[index].toLowerCase()}`,
    lifecycleState: "active",
    updatedAt: createdAt,
    mark: null,
    matchCount: 1,
    best: {
      messageId: `fixture-message-${index}`,
      tier: "assistant",
      createdAt,
      interAgent: false,
      truncated: false,
      snippet: {
        text,
        highlights: [{ start: at, end: at + query.length }],
      },
    },
    messages: [],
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
useSettingsStore
  .getState()
  .setTheme(params.get("theme") === "light" ? "light" : "dark");
useHistorySearchStore.setState({
  search: parseHistorySearch(Object.fromEntries(params)),
});

if (WORKING_TASKS.length > 0) {
  useAgentActivityStore.setState({
    byHost: new Map([
      [
        LOCAL_HOST.hostId,
        {
          servedBy: null,
          connectionStatus: "open",
          cloudSyncStatus: null,
          byEpic: new Map(
            WORKING_TASKS.map((task) => {
              const agents = new Set([`${taskId(task)}-agent`]);
              return [
                taskId(task),
                { working: agents, turn: agents, doing: new Map() },
              ] as const;
            }),
          ),
          stateFrameSeenThisEpoch: true,
          settled: true,
        },
      ],
    ]),
  });
}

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

let requestCounter = 0;

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `history-page-${String(++requestCounter)}`,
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
        epics:
          STATUS === "needs-you" && STATUS_TASK !== undefined
            ? {
                [taskId(STATUS_TASK)]: {
                  unreadFailure: false,
                  pendingFork: false,
                  pendingApproval: true,
                  pendingInterview: false,
                  unreadDone: false,
                  unreadCount: 1,
                },
              }
            : {},
        chats: {},
        complete: true,
        copyDelta: null,
      }),
      "epic.getTaskContexts": () => ({ tasks: {} }),
      "epic.setPinned": (request) => {
        if (request.pinned) PINNED.add(request.epicId);
        else PINNED.delete(request.epicId);
        return { pinned: request.pinned, home: "cloud" };
      },
      "epic.localHistory.read": () => ({
        complete: true,
        willComplete: false,
        localHomeRows: [],
        preservedRows: [],
        tombstonedEpicIds: [],
        localRows: "none",
      }),
      "epic.listTasks": (request) => historyPage(request),
      "epic.batchDelete": (request) => deleteTasks(request.ids),
      "worktree.listAllForHost": () => ({
        worktrees:
          WORKTREE_TASK === undefined
            ? TASKS.slice(0, Number(params.get("worktrees") ?? "0")).map(
                worktreeOf,
              )
            : [
                {
                  ...worktreeOf(WORKTREE_TASK, 0),
                  branch: BRANCH,
                  prState: "open" as const,
                  prNumber: 412,
                  prUrl: "https://github.com/traycerai/traycer/pull/412",
                },
              ],
        nextCursor: null,
      }),
      "organization.history": (request) => historyPage(request),
      "chat.search": (request) => ({
        chatMatches: [],
        chatNextCursor: null,
        messageMatches: MESSAGES.filter((text) =>
          text.toLowerCase().includes(request.query.toLowerCase()),
        ).map((text, index) => messageMatch(text, index, request.query)),
        messageNextCursor: null,
        indexState: "complete",
      }),
    },
  });

const LABEL_VIEW = organizationViewSource({
  catalog: [...CATALOG],
  groups: { version: "1", groups: [], memberships: [] },
  appearances: [],
  taskLabels: WITH_ROW_DATA
    ? Object.fromEntries(
        TASKS.map((task, index) => [
          taskId(task),
          {
            labels: (index === 0
              ? ["Infra", "Release", "Security"]
              : task.labels
            ).map((name) =>
              customTaskLabel({
                ownerId: USER_ID,
                name,
                color: LABEL_COLORS[LABEL_NAMES.indexOf(name)] ?? null,
              }),
            ),
            removed: [],
          },
        ]),
      )
    : {},
  ready: true,
  authenticationRequired: false,
  pending: [],
  failures: [],
});

function Labels(props: { readonly children: ReactNode }): ReactNode {
  const client = useHostClient();
  const value: OrganizationContextValue = {
    client,
    supported: true,
    hostSupport: true,
    userId: USER_ID,
    readView: LABEL_VIEW.readView,
    subscribeView: LABEL_VIEW.subscribeView,
    register: () => () => undefined,
    openDialog: () => undefined,
    command: () => Promise.resolve(undefined),
    refresh: () => Promise.resolve(undefined),
  };
  return (
    <OrganizationContext value={value}>{props.children}</OrganizationContext>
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

export function Page(): ReactNode {
  return (
    <div
      className="flex h-dvh bg-background text-foreground"
      style={{ width: Number(params.get("frame") ?? "1180") }}
    >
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
              Promise.resolve({ kind: "hosts", entries: [] })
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
                      <Labels>
                        <Page />
                        <Toaster />
                      </Labels>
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
if (container === null) throw new Error("no root element");
createRoot(container).render(<RouterProvider router={buildRouter()} />);
