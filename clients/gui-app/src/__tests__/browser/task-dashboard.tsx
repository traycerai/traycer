/* oxlint-disable react/only-export-components -- Browser fixture keeps its components with the page that renders them. */
import { useEffect, useState, type ReactNode } from "react";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  defaultFactoryDashboardTab,
  FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  type FactoryBuiltInTabId,
  type FactoryDashboardTab,
  type FactoryWidgetV2,
  type HostWorkItemsListRequestV20,
  type HostWorkItemsListResponseV20,
  type WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  DASHBOARD_AGENTS,
  DASHBOARD_EPIC_ID,
  DASHBOARD_NOW,
  DASHBOARD_TASK_CREATED_AT,
  DASHBOARD_TASK_TITLE,
  metricsAnswer,
  sandboxesAnswer,
  usageAnswer,
  usageFigures,
  windowOf,
  workItemAnswer,
  workItemsAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  createDashboardHost,
  DASHBOARD_HOST_ID,
  DASHBOARD_METHODS,
  negotiateDashboardHost,
  negotiateOlderDashboardHost,
  OLDER_WORK_ANSWERS,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  customDefinition,
  customResponse,
  customWidget,
} from "@/lib/factory-dashboard/__tests__/factory-work-fixtures";
import {
  TaskDashboardDialog,
  TaskDashboardTile,
} from "@/components/factory-dashboard/task-dashboard-dialog";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  SharedTaskHostsContext,
  type SharedTaskHosts,
} from "@/hooks/epic/task-shared-reads-context";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";
import { emptyWorkspaceContext } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * THE TASK DASHBOARD, in its dialog or its tile, over a computer that keeps
 * the tabs as a real one does. Set the page's clock to `DASHBOARD_NOW`.
 *
 * - `?tabs=own` a task with only its own tabs; `many` six tabs; `long` twelve
 *   with long titles; `empty` one tab with no charts; `metrics` one tab of
 *   agents' own metrics.
 * - `?surface=tile` draws the tile; its width is the page's.
 * - `?answers=loading` nothing is answered; `new` a task with no work yet;
 *   `failed` the work figures never arrive; `lagging` they are behind;
 *   `long` 500 more items were delivered today; `longReason` every report is
 *   ten thousand characters, some of them one word; `longWords` the newest
 *   item's title and label are each one long word.
 * - `?computer=old` a computer from before tabs and per-agent figures; `older`
 *   one that cannot count work or tell a report either.
 *
 * `window.__taskDashboard` changes the tabs as an agent would.
 */
export interface TaskDashboardProbe {
  /** An agent removes a tab; the page reads the dashboard again. */
  readonly agentRemovesTab: (tabId: string) => Promise<void>;
  readonly tabIds: () => readonly string[];
}

declare global {
  interface Window {
    __taskDashboard?: TaskDashboardProbe;
  }
}

const PARAMS = new URLSearchParams(window.location.search);
const VIEW_TAB_ID = "dashboard-view-tab";
const VIEWER_ID = "dashboard-viewer";

useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: VIEWER_ID, username: "Person" },
});

function placed(
  tabId: FactoryBuiltInTabId,
  widgetId: string,
  title: string,
  order: number,
): FactoryWidgetV2 {
  const widget = defaultFactoryDashboardTab(tabId).widgets.find(
    (entry) => entry.widgetId === widgetId,
  );
  if (widget === undefined) throw new Error(`no widget ${widgetId}`);
  return { ...widget, title, layout: { ...widget.layout, order } };
}

const RELEASES = ownTab("releases", "Releases", [
  placed("work", "headlineDeliveries", "Waiting to go out", 0),
  placed("work", "revised", "Release checks", 1),
  placed("work", "costPerDelivery", "Cost per release", 2),
  placed("work", "openDefects", "Open defects", 3),
  placed("work", "firstDeliveries", "Pull requests per day", 4),
  placed("work", "recentWork", "In the next release", 5),
]);
const TEST_RUNS = ownTab("testRuns", "Test runs", [
  placed("work", "firstDeliveries", "Runs per day", 0),
]);
const COST = ownTab("cost", "Cost", [
  placed("usage", "modelCost", "Est. model cost", 0),
  placed("usage", "costPerDay", "Cost per day", 1),
]);
const EMPTY = ownTab("customers", "Customers", []);
const METRICS = ownTab("metrics", "Metrics", [
  customWidget({
    widgetId: "firstRun",
    title: "Checks passed on first run",
    query: {
      name: "first_run_checks",
      version: 1,
      bucket: "total",
      labels: null,
    },
    layout: { order: 0, span: 2, hidden: false },
  }),
  customWidget({
    title: "Time to first triage",
    layout: { order: 1, span: 2, hidden: false },
  }),
]);

/** Agents reported the first metric and not the second. */
const METRIC_ANSWERS: MockHandlerMap<HostRpcRegistry> = {
  "host.factory.metrics.custom": ({ query, windowDays }) =>
    customResponse({
      window: windowOf(windowDays),
      ...(query.name === "tickets"
        ? {
            points: [
              { dayIndex: 0, value: null, samples: 0, denominator: null },
            ],
          }
        : {
            definition: customDefinition({
              name: query.name,
              version: 1,
              description: "Share of pull requests whose first run passed.",
              unit: undefined,
              kind: "ratio",
              dimensions: [],
              target: { direction: "at_least", value: 0.8 },
            }),
            points: [
              { dayIndex: 0, value: 0.74, samples: 50, denominator: 50 },
            ],
            lastObservedAt: DASHBOARD_NOW,
          }),
    }),
};

function tabsShown(): readonly FactoryDashboardTab[] {
  switch (PARAMS.get("tabs")) {
    case "own":
      return [RELEASES, TEST_RUNS, COST];
    case "many":
      return [...BUILT_IN_TABS, RELEASES, TEST_RUNS, EMPTY];
    case "long":
      return [
        ...BUILT_IN_TABS,
        ...Array.from({ length: 9 }, (_, index) =>
          ownTab(
            `long${String(index)}`,
            `What the customers asked for, part ${String(index + 1)}`,
            [placed("work", "firstDeliveries", "Deliveries per day", 0)],
          ),
        ),
      ];
    case "empty":
      return [EMPTY];
    case "metrics":
      return [METRICS];
    default:
      return BUILT_IN_TABS;
  }
}

/** A task's first minutes: $0.84 used today by one agent, nothing delivered. */
const NEW_TASK_ANSWERS: MockHandlerMap<HostRpcRegistry> = {
  "host.factory.metrics": (request) => ({
    epicId: request.epicId,
    window: windowOf(request.windowDays),
    asOfAt: DASHBOARD_NOW,
    results: request.queries.map(({ queryId }) => ({
      queryId,
      status: "ok",
      rows: [],
      total: { count: 0, denominator: null },
      freshness: { ingestedThroughAt: DASHBOARD_NOW, lagging: false },
      captureFromAt: null,
      turnsWithoutCost: null,
    })),
  }),
  "host.work.items.list": () => ({
    items: [],
    nextCursor: null,
    counts: { all: 0, revised: 0, openDefects: 0, fixedDefects: 0 },
  }),
  "host.work.agents": (request) => {
    const figures = {
      delivered: 0,
      revised: 0,
      openDefects: 0,
      turns: 2,
      tokens: 1_900_000,
      costUsd: 0.84,
      costByDay: [{ day: "2026-12-21", costUsd: 0.84 }],
    };
    return {
      epicId: request.epicId,
      window: windowOf(request.windowDays),
      rows: [
        {
          agentId: DASHBOARD_AGENTS[1].agentId,
          kind: "bot",
          workerCount: 0,
          ...figures,
        },
      ],
      totals: figures,
    };
  },
  "host.usage.summary": (request) => {
    const answer = usageAnswer(request);
    const used = usageFigures(0.84, 2);
    return {
      ...answer,
      summary: {
        ...answer.summary,
        totals: { ...answer.summary.totals, ...used },
        buckets: [
          {
            day: "2026-12-21",
            harnessId: "claude",
            model: "claude-sonnet-5",
            ...used,
          },
        ],
        chatBuckets: [],
      },
    };
  },
  "host.usage.sandboxSummary": (request) => ({
    ...sandboxesAnswer(request),
    totals: { settledAmountMc: 0, sandboxCount: 0 },
    sandboxes: [],
  }),
};

const LONG_LIST: readonly WorkItemSummary[] = Array.from(
  { length: 500 },
  (_, index) => ({
    ...workItemAnswer("item-1").item,
    itemId: `long-${String(index + 1)}`,
    title: `Delivery ${String(index + 1)} of a long day`,
  }),
);

function longListAnswer(
  request: HostWorkItemsListRequestV20,
): HostWorkItemsListResponseV20 {
  const { items, counts } = workItemsAnswer({
    ...request,
    cursor: null,
    limit: FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  });
  const all =
    request.state === null && request.search === null
      ? [...items, ...LONG_LIST]
      : items;
  const start = request.cursor === null ? 0 : Number(request.cursor);
  const end = start + request.limit;
  return {
    items: all.slice(start, end),
    nextCursor: end < all.length ? String(end) : null,
    counts:
      counts === null
        ? null
        : {
            ...counts,
            all: counts.all + (request.search === null ? LONG_LIST.length : 0),
          },
  };
}

function never(): Promise<never> {
  return new Promise(() => undefined);
}

function answers(): MockHandlerMap<HostRpcRegistry> {
  switch (PARAMS.get("answers")) {
    case "new":
      return NEW_TASK_ANSWERS;
    case "loading":
      return {
        "host.factory.metrics": never,
        "host.work.agents": never,
        "host.work.items.list": never,
        "host.usage.summary": never,
        "host.usage.sandboxSummary": never,
      };
    case "failed":
      return {
        "host.factory.metrics": () => {
          throw new Error("the figures did not arrive");
        },
      };
    case "long":
      return { "host.work.items.list": longListAnswer };
    case "longReason":
      return {
        "host.work.items.read": ({ itemId }) => {
          const answer = workItemAnswer(itemId);
          const reason = `${"o".repeat(1_000)} ${"It broke again. ".repeat(562)}`;
          return {
            ...answer,
            reports:
              answer.reports?.map((report) => ({ ...report, reason })) ?? null,
          };
        },
      };
    case "longWords":
      return {
        "host.work.items.list": (request) => {
          const answer = workItemsAnswer(request);
          return {
            ...answer,
            items: answer.items.map((item, index) =>
              index === 0
                ? {
                    ...item,
                    title: "Canvas".repeat(40),
                    labels: [{ key: "area", value: "x".repeat(128) }],
                  }
                : item,
            ),
          };
        },
      };
    case "lagging":
      return {
        "host.factory.metrics": (request) => {
          const answer = metricsAnswer(request);
          return {
            ...answer,
            results: answer.results.map((result) =>
              result.status === "ok"
                ? {
                    ...result,
                    freshness: {
                      ingestedThroughAt: DASHBOARD_NOW - 3 * 3_600_000,
                      lagging: true,
                    },
                  }
                : result,
            ),
          };
        },
      };
    default:
      return {};
  }
}

const OLDER = PARAMS.get("computer") === "older";
const TASK = createDashboardHost({
  tabs: tabsShown(),
  overrides: {
    ...METRIC_ANSWERS,
    ...answers(),
    ...(OLDER ? OLDER_WORK_ANSWERS : {}),
  },
});
if (OLDER) {
  negotiateOlderDashboardHost();
} else {
  negotiateDashboardHost(
    PARAMS.get("computer") === "old"
      ? DASHBOARD_METHODS.filter(
          (method) =>
            method !== "host.work.agents" &&
            method !== "host.factory.dashboard.edit",
        )
      : DASHBOARD_METHODS,
  );
}

const CONTEXT = emptyWorkspaceContext({
  epicId: DASHBOARD_EPIC_ID,
  title: DASHBOARD_TASK_TITLE,
  permissionRole: "editor",
});
/** A new task began this morning. */
const TASK_CREATED_AT =
  PARAMS.get("answers") === "new"
    ? DASHBOARD_NOW - 3 * 3_600_000
    : DASHBOARD_TASK_CREATED_AT;
const SESSION = openFixtureSession({
  epicId: DASHBOARD_EPIC_ID,
  userId: null,
  context: {
    ...CONTEXT,
    epicLight:
      CONTEXT.epicLight === null
        ? null
        : { ...CONTEXT.epicLight, createdAt: TASK_CREATED_AT },
  },
});
handleHostIds.set(SESSION, DASHBOARD_HOST_ID);
SESSION.store.setState({
  chats: {
    allIds: DASHBOARD_AGENTS.map((agent) => agent.agentId),
    byId: Object.fromEntries(
      DASHBOARD_AGENTS.map((agent) => [
        agent.agentId,
        chatProjection(agent.agentId, {
          title: agent.title,
          hostId: DASHBOARD_HOST_ID,
          chatKind: "bot",
        }),
      ]),
    ),
  },
  snapshotLoaded: true,
});

const NEEDS_YOU = DASHBOARD_AGENTS[0];
if (PARAMS.get("answers") !== "new") {
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries: [], nextCursor: null },
    recent: {
      entries: [
        {
          id: "dashboard-approval",
          updatedAt: DASHBOARD_NOW,
          readAt: null,
          kind: "approval.requested",
          sourceRef: "dashboard-approval",
          severity: "needs_action",
          outcome: null,
          resolvedAt: null,
          epicId: DASHBOARD_EPIC_ID,
          chatId: NEEDS_YOU.agentId,
          payload: {
            kind: "approval",
            epicId: DASHBOARD_EPIC_ID,
            chatId: NEEDS_YOU.agentId,
            chatTitle: NEEDS_YOU.title,
            taskTitle: DASHBOARD_TASK_TITLE,
            approvalId: "dashboard-approval",
          },
        },
      ],
      nextCursor: null,
    },
    summary: { unreadCount: 1, attentionCount: 0 },
  });
}

const RUNS = new Map([
  [DASHBOARD_AGENTS[1].agentId, DASHBOARD_NOW - 12 * 60_000],
  [DASHBOARD_AGENTS[4].agentId, DASHBOARD_NOW - 3 * 3_600_000],
]);
useAgentActivityStore.setState({
  byHost: new Map([
    [
      DASHBOARD_HOST_ID,
      {
        servedBy: null,
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([
          [
            DASHBOARD_EPIC_ID,
            {
              working: new Set(RUNS.keys()),
              turn: new Set(RUNS.keys()),
              since: RUNS,
            },
          ],
        ]),
        stateFrameSeenThisEpoch: true,
        settled: true,
      },
    ],
  ]),
});

const queryClient = createPageQueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: DASHBOARD_HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/task-dashboard",
    version: "2.0.0",
    pid: 1,
    systemHostName: "Studio",
    displayName: "Studio",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-dashboard",
  extra: TASK.handlers,
});

window.__taskDashboard = {
  agentRemovesTab: async (tabId) => {
    TASK.change((dashboard) => ({
      ...dashboard,
      layoutVersion: dashboard.layoutVersion + 1,
      tabs: dashboard.tabs.filter((tab) => tab.tabId !== tabId),
    }));
    await queryClient.invalidateQueries();
  },
  tabIds: () => TASK.dashboard().tabs.map((tab) => tab.tabId),
};

function InDialog(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <main className="p-6">
      <button type="button" onClick={() => setOpen(true)}>
        Open dashboard
      </button>
      {open ? (
        <TaskDashboardDialog
          epicId={DASHBOARD_EPIC_ID}
          viewTabId={VIEW_TAB_ID}
          hostId={DASHBOARD_HOST_ID}
          client={TASK.client}
          open={open}
          onOpenChange={setOpen}
          initialTabId={PARAMS.get("open")}
          sandboxId={null}
          onSandboxBack={() => undefined}
        />
      ) : null}
    </main>
  );
}

const TILE = makeDashboardTileRef({
  epicId: DASHBOARD_EPIC_ID,
  hostId: DASHBOARD_HOST_ID,
  dashboardTabId: PARAMS.get("open"),
});

function InTile(): ReactNode {
  return (
    <div className="h-dvh bg-canvas">
      <TaskDashboardTile
        node={TILE}
        epicId={DASHBOARD_EPIC_ID}
        viewTabId={VIEW_TAB_ID}
      />
    </div>
  );
}

/** Holds the page back until the tile's own client may ask its computer. */
function SignedInHost(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

/** The task's own computer, without which its sandbox charges are unread. */
const TASK_HOSTS: SharedTaskHosts = {
  epicId: DASHBOARD_EPIC_ID,
  view: {
    kind: "hosts",
    hosts: [
      {
        hostId: DASHBOARD_HOST_ID,
        label: "Studio",
        principal: { kind: "user", id: "dashboard-person" },
        reach: "same_principal",
        sandboxEnd: null,
      },
    ],
  },
};

mountFixturePage(() => (
  <FixtureProviders
    queryClient={queryClient}
    runnerHost={runnerHost}
    messengerFactory={messengerFactory}
  >
    <EpicSessionContext value={SESSION}>
      <EpicViewTabContext value={VIEW_TAB_ID}>
        <TabHostContext value={DASHBOARD_HOST_ID}>
          <SharedTaskHostsContext value={TASK_HOSTS}>
            <SignedInHost>
              {PARAMS.get("surface") === "tile" ? <InTile /> : <InDialog />}
            </SignedInHost>
          </SharedTaskHostsContext>
        </TabHostContext>
      </EpicViewTabContext>
    </EpicSessionContext>
  </FixtureProviders>
));
