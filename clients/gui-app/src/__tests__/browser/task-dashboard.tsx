/* oxlint-disable react/only-export-components -- Browser fixture keeps its components with the page that renders them. */
import { useEffect, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type {
  SandboxFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { extractPlainTextFromComposerJSONContent } from "@traycer/protocol/common/composer-plain-text";
import { dashboardRequestIdsInContent } from "@traycer/protocol/common/dashboard-request-mention";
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
import { ChatUsageDialog } from "@/components/chat/chat-usage-dialog";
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
  customDefinition,
  customResponse,
  customWidget,
} from "@/lib/factory-dashboard/__tests__/factory-work-fixtures";
import {
  createDashboardChangesHost,
  type DashboardChangesHost,
} from "@/components/factory-dashboard/__tests__/dashboard-changes-fixture";
import {
  BUILT_IN_TABS,
  DASHBOARD_HOST_ID,
  DASHBOARD_METHODS,
  negotiateDashboardHost,
  negotiateOlderDashboardHost,
  negotiateReleasedHost,
  OLDER_WORK_ANSWERS,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { DashboardDraftedRequests } from "@/components/factory-dashboard/changes/dashboard-drafted-requests";
import {
  TaskDashboardDialog,
  TaskDashboardTile,
} from "@/components/factory-dashboard/task-dashboard-dialog";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { Toaster } from "@/components/ui/sonner";
import {
  SharedTaskHostsContext,
  type SharedTaskHosts,
} from "@/hooks/epic/task-shared-reads-context";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";
import { emptyWorkspaceContext } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  clearSandboxUsage,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import { PreviewingBotChat } from "./task-dashboard-chat";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * THE TASK DASHBOARD, in its dialog or its tile, over a computer that keeps
 * the tabs as a real one does. Set the page's clock to `DASHBOARD_NOW`.
 *
 * - `?tabs=own` a task with only its own tabs; `many` six tabs; `long` twelve
 *   with long titles; `empty` one tab with no charts; `reported` one tab of
 *   figures agents report, of which nobody reported one yet; `metrics` one tab
 *   of agents' own metrics alone.
 * - `?surface=tile` draws the tile; its width is the page's. `two` draws it
 *   for two people side by side, each with an app of their own. `chat` draws
 *   the chat of the bot that made the first request's preview.
 * - `?answers=loading` nothing is answered; `new` a task with no work yet;
 *   `failed` the work figures never arrive; `lagging` they are behind;
 *   `long` 500 more items were delivered today; `longReason` every report is
 *   ten thousand characters, some of them one word; `longWords` the newest
 *   item's title and label are each one long word.
 * - `?names=long` the first agent and the first sandbox are named by a whole
 *   sentence, 120 letters.
 * - `?computer=old` a computer from before tabs and per-agent figures; `older`
 *   one that cannot count work or tell a report either.
 *
 * `window.__taskDashboard` changes the tabs as an agent would. A request goes
 * through the draft of its agent's chat, which it reads and sends.
 */
export interface TaskDashboardProbe {
  readonly task: DashboardChangesHost;
  /** Every open dashboard is read again. */
  readonly refresh: () => Promise<void>;
  /** The message in a chat's box, as text. */
  readonly draft: (chatId: string) => string;
  /** Empties a chat's box; the requests in it reach the agent when sent. */
  readonly takeDraft: (chatId: string, sent: boolean) => void;
  /** The chats opened beside the dashboard. */
  readonly openChats: () => readonly string[];
  /** The agents in a run, by when each run began. */
  readonly setRuns: (runs: Readonly<Record<string, number>>) => void;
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
const OTHER_VIEW_TAB_ID = "other-person";
for (const tabId of [OTHER_VIEW_TAB_ID, VIEW_TAB_ID])
  useEpicCanvasStore
    .getState()
    .openEpicTabWithId(tabId, DASHBOARD_EPIC_ID, DASHBOARD_TASK_TITLE);
const TOKEN = "fixture";
const PERSON = createAuthenticatedUserFixture(undefined);
const VIEWER_ID = PERSON.user.id;

const LONG_NAME =
  PARAMS.get("names") === "long" ? "Find out why it scrolls ".repeat(5) : null;
const AGENTS = DASHBOARD_AGENTS.map((agent, index) =>
  index === 0 && LONG_NAME !== null ? { ...agent, title: LONG_NAME } : agent,
);

/** The person's own names for the sandboxes the fixture charges for. */
const SANDBOXES = [
  sandboxSummaryFixture({
    id: "sandbox-alpha",
    hostId: "host-alpha",
    displayName: LONG_NAME ?? "sandbox-main",
  }),
  sandboxSummaryFixture({
    id: "sandbox-beta",
    hostId: "host-beta",
    displayName: "sandbox-tests",
  }),
];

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
const REPORTED = ownTab("support", "Support", [
  customWidget({
    widgetId: "triage",
    title: "Triage time per day",
    query: { name: "triage", version: 1, bucket: "day", labels: null },
    visualization: "timeseries",
    layout: { order: 0, span: 2, hidden: false },
  }),
  customWidget({
    widgetId: "refunds",
    title: "Refunds",
    query: { name: "refunds", version: 1, bucket: "total", labels: null },
    layout: { order: 1, span: 2, hidden: false },
  }),
]);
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
    case "reported":
      return [...BUILT_IN_TABS, REPORTED];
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
    totals: { settledAmountMc: 0, sandboxCount: 0, days: [] },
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

/** Agents reported the triage time and the first runs, and no other metric. */
const customAnswer: MockHandlerMap<HostRpcRegistry>["host.factory.metrics.custom"] =
  ({ query, windowDays }) => {
    const window = windowOf(windowDays);
    switch (query.name) {
      case "triage":
        return customResponse({
          definition: customDefinition({
            name: query.name,
            version: 1,
            description: "Time to first triage.",
          }),
          points: [38, 35, 22, 17].map((value, index) => ({
            dayIndex: windowDays - 4 + index,
            value,
            samples: 6,
            denominator: null,
          })),
          lastObservedAt: DASHBOARD_NOW,
          window,
        });
      case "first_run_checks":
        return customResponse({
          definition: customDefinition({
            name: query.name,
            version: 1,
            description: "Share of pull requests whose first run passed.",
            unit: undefined,
            kind: "ratio",
            dimensions: [],
            target: { direction: "at_least", value: 0.8 },
          }),
          points: [{ dayIndex: 0, value: 0.74, samples: 50, denominator: 50 }],
          lastObservedAt: DASHBOARD_NOW,
          window,
        });
      default:
        return customResponse({
          points: [{ dayIndex: 0, value: null, samples: 0, denominator: null }],
          window,
        });
    }
  };

const COMPUTER = PARAMS.get("computer");
const TASK = createDashboardChangesHost({
  tabs: tabsShown(),
  overrides: {
    "host.factory.metrics.custom": customAnswer,
    "epic.getChatTitle": ({ chatId }) => {
      const agent = AGENTS.find((row) => row.agentId === chatId);
      return { chat: agent === undefined ? null : { title: agent.title } };
    },
    ...answers(),
    ...(COMPUTER === "older" ? OLDER_WORK_ANSWERS : {}),
  },
});
if (COMPUTER === "older") negotiateOlderDashboardHost();
else if (COMPUTER === "old") negotiateReleasedHost();
else negotiateDashboardHost(DASHBOARD_METHODS);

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
      AGENTS.map((agent) => [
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

function setRuns(runs: Readonly<Record<string, number>>): void {
  const chatIds = Object.keys(runs);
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
                working: new Set(chatIds),
                turn: new Set(chatIds),
                since: new Map(Object.entries(runs)),
              },
            ],
          ]),
          stateFrameSeenThisEpoch: true,
          settled: true,
        },
      ],
    ]),
  });
}
setRuns({
  [DASHBOARD_AGENTS[1].agentId]: DASHBOARD_NOW - 12 * 60_000,
  [DASHBOARD_AGENTS[4].agentId]: DASHBOARD_NOW - 3 * 3_600_000,
});

function draftOf(chatId: string) {
  return readComposerDraftSnapshot({ epicId: DASHBOARD_EPIC_ID, chatId })
    .content;
}

/** Signed in, so the person's sandboxes are listed by name. */
class PageRunnerHost extends MockRunnerHost {
  override validateAuthTokenIdentity(): Promise<AuthIdentityValidationResult> {
    return Promise.resolve({ kind: "valid", user: PERSON });
  }
  override listSandboxes(): Promise<SandboxListFetchResult> {
    return Promise.resolve({ kind: "ok", response: { sandboxes: SANDBOXES } });
  }
  override getSandbox(
    _bearerToken: string,
    sandboxId: string,
  ): Promise<SandboxFetchResult> {
    const sandbox = SANDBOXES.find((entry) => entry.id === sandboxId);
    return Promise.resolve(
      sandbox === undefined
        ? { kind: "unauthorized" }
        : { kind: "ok", sandbox },
    );
  }
}

const queryClient = createPageQueryClient();
const otherQueryClient = createPageQueryClient();
const runnerHost = new PageRunnerHost({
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
const signedIn = runnerHost.tokenStore.signIn(
  { token: TOKEN, refreshToken: "fixture-refresh" },
  credentialsIdentityFromAuthenticatedUser(PERSON),
);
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
  task: TASK,
  refresh: async () => {
    await Promise.all([
      queryClient.invalidateQueries(),
      otherQueryClient.invalidateQueries(),
    ]);
  },
  draft: (chatId) => extractPlainTextFromComposerJSONContent(draftOf(chatId)),
  takeDraft: (chatId, sent) => {
    const requestIds = dashboardRequestIdsInContent(draftOf(chatId));
    useComposerDraftStore
      .getState()
      .clearDraft({ epicId: DASHBOARD_EPIC_ID, chatId });
    if (sent) requestIds.forEach(TASK.send);
  },
  openChats: () =>
    Object.values(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
        ?.tilesByInstanceId ?? {},
    ).flatMap((tile) => (tile?.type === "chat" ? [tile.id] : [])),
  setRuns,
};

function InDialog(): ReactNode {
  const [open, setOpen] = useState(false);
  const sandbox = useSandboxUsageNavigation((state) => state.request);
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
          sandboxId={sandbox?.sandboxId ?? null}
          onSandboxBack={clearSandboxUsage}
        />
      ) : null}
    </main>
  );
}

function openTileIn(viewTabId: string): void {
  useEpicCanvasStore.getState().openTileInTab(
    viewTabId,
    makeDashboardTileRef({
      epicId: DASHBOARD_EPIC_ID,
      hostId: DASHBOARD_HOST_ID,
      dashboardTabId: PARAMS.get("open"),
    }),
  );
}
if (PARAMS.has("surface")) openTileIn(VIEW_TAB_ID);
if (PARAMS.get("surface") === "two") openTileIn(OTHER_VIEW_TAB_ID);

function InTile(props: { readonly viewTabId: string }): ReactNode {
  const { viewTabId } = props;
  const tile = useEpicCanvasStore((state) =>
    Object.values(state.canvasByTabId[viewTabId]?.tilesByInstanceId ?? {}).find(
      (ref) => ref?.type === "dashboard",
    ),
  );
  if (tile?.type !== "dashboard") return null;
  return (
    <div
      className="h-safe-dvh min-w-0 flex-1 bg-canvas"
      data-testid={viewTabId}
    >
      <TaskDashboardTile
        node={tile}
        epicId={DASHBOARD_EPIC_ID}
        viewTabId={viewTabId}
      />
    </div>
  );
}

function Surface(): ReactNode {
  switch (PARAMS.get("surface")) {
    case "tile":
      return <InTile viewTabId={VIEW_TAB_ID} />;
    case "two":
      return (
        <div className="flex gap-px">
          <InTile viewTabId={VIEW_TAB_ID} />
          <QueryClientProvider client={otherQueryClient}>
            <InTile viewTabId={OTHER_VIEW_TAB_ID} />
          </QueryClientProvider>
        </div>
      );
    case "chat":
      return (
        <PreviewingBotChat
          epicId={DASHBOARD_EPIC_ID}
          chatId={DASHBOARD_AGENTS[1].agentId}
          hostId={DASHBOARD_HOST_ID}
          at={DASHBOARD_NOW}
        />
      );
    default:
      return <InDialog />;
  }
}

/** Holds the page back until its person is known to every client it uses. */
function SignedInHost(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => {
      void signedIn.then(() => setReady(true));
    });
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: TOKEN }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

/** Its computers, without which the task's sandbox charges are unread. */
const TASK_HOSTS: SharedTaskHosts = {
  epicId: DASHBOARD_EPIC_ID,
  view: {
    kind: "hosts",
    hosts: [
      { hostId: DASHBOARD_HOST_ID, label: "Studio" },
      ...SANDBOXES.map(({ hostId, displayName }) => ({
        hostId,
        label: displayName,
      })),
    ].map((host) => ({
      ...host,
      principal: { kind: "user", id: VIEWER_ID },
      reach: "same_principal",
      sandboxEnd: null,
    })),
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
              <DashboardDraftedRequests epicId={DASHBOARD_EPIC_ID} />
              <Surface />
              <ChatUsageDialog />
              <Toaster />
            </SignedInHost>
          </SharedTaskHostsContext>
        </TabHostContext>
      </EpicViewTabContext>
    </EpicSessionContext>
  </FixtureProviders>
));
