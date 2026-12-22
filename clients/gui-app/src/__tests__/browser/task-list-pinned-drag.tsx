import { useEffect, type ReactNode } from "react";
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
import type {
  ListTaskLight,
  ReorderPinnedTasksRequest,
  ReorderPinnedTasksResponse,
  SetEpicPinnedRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { TabNavigationRouteBridge } from "@/components/layout/bridges/tab-navigation-route-bridge";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { publishTabDetachHandler } from "@/components/layout/tabs/tab-detach-channel";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { DEFAULT_ARRANGEMENT } from "@/lib/layout/layout-arrangement";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { tabItemId, tabRefKey, type StripItem } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { FIXTURE_LOCAL_HOST, seedListedTasks } from "./listed-tasks-seed";
import { FixtureOrganizationContext } from "./organization-fixture-context";
import { FIXTURE_ORGANIZATION_OWNER_ID } from "./organization-seed";
import { ViewerContext } from "./viewer-context";
import "@/lib/theme-applier";
import "@/index.css";

interface PinnedDragProbe {
  readonly ready: boolean;
  readonly pinnedOrder: () => readonly string[];
  readonly serverPinnedIds: () => readonly string[];
  readonly belowOrder: () => readonly string[];
  readonly sectionOrder: () => readonly string[];
  readonly stripItems: () => ReadonlyArray<ReadonlyArray<string>>;
  readonly reorderRequests: () => readonly ReorderPinnedTasksRequest[];
  readonly setPinnedRequests: () => readonly SetEpicPinnedRequest[];
  readonly detachRequests: () => readonly string[];
  readonly tearOffPreview: () => boolean;
  readonly holdNextReorder: () => void;
  readonly releaseHeldReorder: () => void;
  readonly activate: (epicId: string) => void;
}

declare global {
  interface Window {
    __pinnedDragProbe?: PinnedDragProbe;
  }
}

function makeTask(input: {
  readonly id: string;
  readonly title: string;
  readonly pinned: boolean;
  readonly home: "cloud" | "local";
  readonly factory: boolean;
  readonly factoryColor?: "green" | "blue";
}): ListTaskLight {
  return {
    epic: {
      light: {
        id: input.id,
        title: input.title,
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
    pinned: input.pinned,
    home: input.home,
    ownerEnvironmentId: "env-personal",
    ...(input.factory
      ? {
          kind: "factory" as const,
          appearance: { color: input.factoryColor ?? "green", mascot: null },
        }
      : { kind: "task" as const }),
  };
}

const PIN_OPEN_A = makeTask({
  id: "pin-open-a",
  title: "Pin Open A",
  pinned: true,
  home: "cloud",
  factory: false,
});
const PIN_OPEN_B = makeTask({
  id: "pin-open-b",
  title: "Pin Open B",
  pinned: true,
  home: "cloud",
  factory: false,
});
/** Pinned in History only (closed): must never show in the sidebar, and stays in its global slot across reorders. */
const PIN_CLOSED_HISTORY = makeTask({
  id: "pin-closed-history",
  title: "Pin Closed History",
  pinned: true,
  home: "cloud",
  factory: false,
});
const PIN_OPEN_C = makeTask({
  id: "pin-open-c",
  title: "Pin Open C",
  pinned: true,
  home: "cloud",
  factory: false,
});
/** `?pinFactory=1` places Factory One in the sortable pinned slice of Factories. */
const PIN_FACTORY_MODE =
  new URLSearchParams(window.location.search).get("pinFactory") === "1";
const PIN_LOCAL_D = makeTask({
  id: "pin-local-d",
  title: "Pin Local D",
  pinned: true,
  home: "local",
  factory: false,
});
const TASK_1 = makeTask({
  id: "task-1",
  title: "Task One",
  pinned: false,
  home: "cloud",
  factory: false,
});
const FACTORY_1 = makeTask({
  id: "factory-1",
  title: "Factory One",
  pinned: PIN_FACTORY_MODE,
  home: "cloud",
  factory: true,
  factoryColor: "green",
});
const FACTORY_2 = makeTask({
  id: "factory-2",
  title: "Factory Two",
  pinned: false,
  home: "cloud",
  factory: true,
  factoryColor: "blue",
});
const TASK_2 = makeTask({
  id: "task-2",
  title: "Task Two",
  pinned: false,
  home: "cloud",
  factory: false,
});

const OVERFLOW_MODE =
  new URLSearchParams(window.location.search).get("overflow") === "1";
const OVERFLOW_WITH_FACTORIES =
  OVERFLOW_MODE &&
  new URLSearchParams(window.location.search).get("withFactories") === "1";

const OVERFLOW_PINNED: readonly ListTaskLight[] = Array.from(
  { length: 24 },
  (_, index) => {
    const num = String(index + 1).padStart(2, "0");
    return makeTask({
      id: `pin-${num}`,
      title: `Pinned Task ${num}`,
      pinned: true,
      home: "cloud",
      factory: false,
    });
  },
);

const INITIAL_PINNED: readonly ListTaskLight[] = OVERFLOW_MODE
  ? OVERFLOW_PINNED
  : [
      PIN_OPEN_A,
      PIN_OPEN_B,
      PIN_CLOSED_HISTORY,
      PIN_OPEN_C,
      ...(PIN_FACTORY_MODE ? [FACTORY_1] : []),
      PIN_LOCAL_D,
    ];

const ALL_TASKS: readonly ListTaskLight[] = OVERFLOW_MODE
  ? [
      ...OVERFLOW_PINNED,
      TASK_1,
      ...(OVERFLOW_WITH_FACTORIES ? [FACTORY_1] : []),
    ]
  : [
      PIN_OPEN_A,
      PIN_OPEN_B,
      PIN_CLOSED_HISTORY,
      PIN_OPEN_C,
      PIN_LOCAL_D,
      TASK_1,
      FACTORY_1,
      FACTORY_2,
      TASK_2,
    ];

const OPEN_TABS: ReadonlyArray<{
  readonly id: string;
  readonly title: string;
}> = OVERFLOW_MODE
  ? [
      ...OVERFLOW_PINNED.map((task) => ({
        id: idOf(task),
        title: task.epic?.light?.title ?? idOf(task),
      })),
      { id: "task-1", title: "Task One" },
      ...(OVERFLOW_WITH_FACTORIES
        ? [{ id: "factory-1", title: "Factory One" }]
        : []),
    ]
  : [
      { id: "pin-open-a", title: "Pin Open A" },
      { id: "pin-open-b", title: "Pin Open B" },
      { id: "pin-open-c", title: "Pin Open C" },
      { id: "pin-local-d", title: "Pin Local D" },
      { id: "task-1", title: "Task One" },
      { id: "factory-1", title: "Factory One" },
      { id: "factory-2", title: "Factory Two" },
      { id: "task-2", title: "Task Two" },
    ];

let serverVersion = 7;
let serverPinned: ListTaskLight[] = [...INITIAL_PINNED];
let holdReorder = false;
let releaseHeldReorderFn: (() => void) | null = null;
const reorderRequests: ReorderPinnedTasksRequest[] = [];
const setPinnedRequests: SetEpicPinnedRequest[] = [];
const detachRequests: string[] = [];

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

let requestCounter = 0;

function idOf(task: ListTaskLight): string {
  return task.epic?.light?.id ?? task.phase?.light?.id ?? "";
}

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `pinned-drag-${String(++requestCounter)}`,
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
      "epic.getTaskContexts": (request) => {
        const pinnedIds = new Set(serverPinned.map(idOf));
        const byId = new Map(ALL_TASKS.map((task) => [idOf(task), task]));
        const tasks: Record<
          string,
          | { readonly status: "found"; readonly task: ListTaskLight }
          | { readonly status: "confirmed-absent" }
        > = {};
        const localHomedTaskIds: string[] = [];
        const ownerEnvironmentIdByTaskId: Record<string, string> = {};
        for (const taskId of request.taskIds) {
          const found = byId.get(taskId);
          if (found === undefined) {
            tasks[taskId] = { status: "confirmed-absent" };
            continue;
          }
          tasks[taskId] = {
            status: "found",
            task: { ...found, pinned: pinnedIds.has(taskId) },
          };
          if (found.home === "local") localHomedTaskIds.push(taskId);
          if (found.ownerEnvironmentId !== undefined) {
            ownerEnvironmentIdByTaskId[taskId] = found.ownerEnvironmentId;
          }
        }
        return { tasks, localHomedTaskIds, ownerEnvironmentIdByTaskId };
      },
      "epic.listPinned": () => ({
        version: String(serverVersion),
        tasks: [...serverPinned],
      }),
      "epic.reorderPinned": (request) => {
        reorderRequests.push({
          taskIds: [...request.taskIds],
          expectedVersion: request.expectedVersion,
        });
        const apply = (): ReorderPinnedTasksResponse => {
          const byId = new Map(serverPinned.map((task) => [idOf(task), task]));
          const nextCloud = request.taskIds.flatMap((id) => {
            const found = byId.get(id);
            return found !== undefined && found.home !== "local" ? [found] : [];
          });
          const localRows = serverPinned.filter(
            (task) => task.home === "local",
          );
          serverPinned = [...nextCloud, ...localRows];
          serverVersion += 1;
          return { saved: true, version: String(serverVersion) };
        };
        if (holdReorder) {
          holdReorder = false;
          return new Promise<ReorderPinnedTasksResponse>((resolve) => {
            releaseHeldReorderFn = () => {
              releaseHeldReorderFn = null;
              resolve(apply());
            };
          });
        }
        return apply();
      },
      "epic.setPinned": (request) => {
        setPinnedRequests.push(request);
        if (!request.pinned) {
          serverPinned = serverPinned.filter(
            (task) => idOf(task) !== request.epicId,
          );
          serverVersion += 1;
        } else if (
          !serverPinned.some((task) => idOf(task) === request.epicId)
        ) {
          const found = ALL_TASKS.find((task) => idOf(task) === request.epicId);
          if (found !== undefined) {
            const nextTask = { ...found, pinned: true };
            if (nextTask.home === "local") {
              serverPinned = [...serverPinned, nextTask];
            } else {
              const cloud = serverPinned.filter(
                (task) => task.home !== "local",
              );
              const local = serverPinned.filter(
                (task) => task.home === "local",
              );
              serverPinned = [nextTask, ...cloud, ...local];
            }
            serverVersion += 1;
          }
        }
        return { pinned: request.pinned };
      },
      "epic.listTasks": () => ({
        tasks: [...ALL_TASKS],
        hasMore: false,
        completeness: {
          cloudPage: "settled",
          facets: "server",
          localRows: "present",
          sort: "server",
        },
      }),
    },
  });

function seedState(): void {
  useLayoutStore.setState({
    arrangement: {
      ...DEFAULT_ARRANGEMENT,
      tabStripPlacement: "left",
      sideStripView: "layered",
    },
  });
  useSideTabStripStore.setState({
    groupBy:
      new URLSearchParams(window.location.search).get("groupBy") ===
      "environment"
        ? "environment"
        : "kind",
    foldedSectionKeys: [],
  });
  useAuthStore.getState().setSignedIn(
    {
      userId: FIXTURE_ORGANIZATION_OWNER_ID,
      userName: "Ada Lovelace",
      email: "ada@example.com",
      avatarUrl: null,
    },
    { userId: FIXTURE_ORGANIZATION_OWNER_ID, username: "ada" },
    [],
  );
  const refs: TabRef[] = OPEN_TABS.map((entry) => ({
    kind: "epic",
    id: entry.id,
  }));
  const items: StripItem[] = refs.map((ref) => ({
    kind: "tab",
    id: tabItemId(ref),
    ref,
  }));
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  for (const entry of OPEN_TABS) {
    useEpicCanvasStore
      .getState()
      .seedEpic(entry.id, { tabId: entry.id, name: entry.title }, []);
  }
  useTabsStore.setState({
    version: 2,
    items,
    activeItemId: tabItemId({ kind: "epic", id: "task-1" }),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
  void seedListedTasks({
    queryClient,
    accountId: FIXTURE_ORGANIZATION_OWNER_ID,
    hostIds: [FIXTURE_LOCAL_HOST.hostId],
    tasks: ALL_TASKS.map((task) => ({
      id: idOf(task),
      title: task.epic?.light?.title ?? idOf(task),
      placement: "personal",
    })),
    includeTeam: false,
    teamLabel: null,
  });
}

function itemKeys(item: StripItem): ReadonlyArray<string> {
  if (item.kind === "tab") return [tabRefKey(item.ref)];
  return [item.left, item.right].flatMap((member) =>
    member.kind === "tab" ? [tabRefKey(member.ref)] : [],
  );
}

function unpinnedRowIds(): readonly string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-task-list-row]"),
  ).flatMap((node) => {
    if (node.querySelector('[data-testid="task-list-row-pin"]') !== null) {
      return [];
    }
    const id = node.getAttribute("data-task-list-row");
    return id === null ? [] : [id];
  });
}

function headedSectionOrder(): readonly string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-task-list-section-headed]"),
  ).flatMap((node) => {
    const key = node.dataset.taskListSectionHeaded;
    return key === undefined ? [] : [key];
  });
}

function pinnedRowIds(): readonly string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-testid="task-list-row-pin"]'),
  ).flatMap((pin) => {
    const id = pin.closest<HTMLElement>("[data-task-list-row]")?.dataset
      .taskListRow;
    return id === undefined ? [] : [id];
  });
}

export function PinnedDragFixture(): ReactNode {
  useEffect(() => {
    const unpublish = publishTabDetachHandler({
      isAvailable: true,
      requestOpen: (tab) => {
        detachRequests.push(tabRefKey({ kind: tab.kind, id: tab.id }));
      },
    });
    window.__pinnedDragProbe = {
      ready: true,
      pinnedOrder: pinnedRowIds,
      serverPinnedIds: () => serverPinned.map(idOf),
      belowOrder: unpinnedRowIds,
      sectionOrder: headedSectionOrder,
      stripItems: () => useTabsStore.getState().items.map(itemKeys),
      reorderRequests: () => [...reorderRequests],
      setPinnedRequests: () => [...setPinnedRequests],
      detachRequests: () => [...detachRequests],
      tearOffPreview: () => useEpicDndStore.getState().headerTearOffPreview,
      holdNextReorder: () => {
        holdReorder = true;
      },
      releaseHeldReorder: () => {
        releaseHeldReorderFn?.();
      },
      activate: (epicId) => {
        useTabsStore.setState({
          activeItemId: tabItemId({ kind: "epic", id: epicId }),
        });
      },
    };
    return () => {
      unpublish();
      window.__pinnedDragProbe = undefined;
    };
  }, []);

  return (
    <div className="flex h-dvh bg-canvas text-canvas-foreground md:bg-shell-ground">
      <TabNavigationRouteBridge />
      <FixtureOrganizationContext>
        <RootDndProvider>
          <div
            data-fixture-far-side
            aria-hidden
            className="w-12 shrink-0 bg-muted"
          />
          <SideTabStrip edge="left" ownsTitleBar={false} />
          <main data-fixture-content className="min-w-0 flex-1 bg-background" />
        </RootDndProvider>
      </FixtureOrganizationContext>
    </div>
  );
}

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
          <NotificationFeedModeContext.Provider value="cloud">
            <LazyMotion features={domAnimation}>
              <TooltipProvider>{props.children}</TooltipProvider>
            </LazyMotion>
          </NotificationFeedModeContext.Provider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

function buildRouter() {
  const rootRoute = createRootRoute({
    component: () => (
      <Providers>
        <ViewerContext>
          <PinnedDragFixture />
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
    component: () => null,
  });
  const epicRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/epics/$epicId",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute, epicTabRoute, epicRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

installTabSyncCoordinator({ readyPromise: Promise.resolve() });
useSideTabStripStore.getState().resetWidth();
useSideTabStripStore.getState().setCollapsed(false);
seedState();

const container = document.getElementById("root");
if (container !== null) {
  createRoot(container).render(<RouterProvider router={buildRouter()} />);
}
