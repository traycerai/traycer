/**
 * The task's real dashboard dialog and chat Usage dialog over one mock host,
 * inside the task's session. Import it before anything that reads a mocked
 * module: it runs under the Usage dialog harness's mocks.
 */
import {
  factory,
  mocks,
} from "@/components/epic-canvas/panels/__tests__/epic-usage-dialog-harness";
import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  FactoryDashboardTab,
  FactoryWidgetV2,
  HostWorkAgentsResponse,
} from "@traycer/protocol/host/factory-dashboard";
import { ChatUsageDialog } from "@/components/chat/chat-usage-dialog";
import { TaskDashboardMenuDialog } from "@/components/epic-canvas/panels/epic-usage-entry-point";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { taskSandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { response } from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { defaultFactoryDashboard } from "@/lib/factory-dashboard/dashboard-tabs";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useChatUsageDialogStore } from "@/stores/chats/chat-usage-dialog-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTestAtHost,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const served = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => served.client,
}));

type UsageRequest = RequestOfMethod<HostRpcRegistry, "host.usage.summary">;
export type UsageAnswer = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
type UsageBucket = UsageAnswer["summary"]["buckets"][number];
type SandboxRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;
export type AgentRowAnswer = HostWorkAgentsResponse["rows"][number];

export const EPIC_ID = "epic-1";

/** Seven days ending 9 Aug 2026, in the harness's UTC. */
const WINDOW = {
  timezone: "UTC",
  windowDays: 7,
  startAtInclusive: Date.parse("2026-08-03T00:00:00Z"),
  endAtExclusive: Date.parse("2026-08-10T00:00:00Z"),
};

function tokens(
  uncachedInputTokens: number,
  cacheReadInputTokens: number,
  outputTokens: number,
) {
  return {
    uncachedInputTokens,
    cacheReadInputTokens,
    cacheCreationTokens: 0,
    outputTokens,
  };
}

function bucket(
  input: Pick<
    UsageBucket,
    "day" | "harnessId" | "model" | "factCount" | "tokens" | "knownCostUsd"
  >,
): UsageBucket {
  return {
    ...input,
    knownCacheSavingsUsd: 0,
    knownReasoningTokens: 0,
    costProvenance: "providerReported",
  };
}

/** Claude: $3, 150 tokens, 2 turns. Codex: $1, 450 tokens, 1 turn. */
export function usageAnswer(): UsageAnswer {
  const base = response({ servedBy: "cloud", hostBuckets: [] });
  const { summary } = base;
  return {
    ...base,
    summary: {
      ...summary,
      window: WINDOW,
      epicId: EPIC_ID,
      totals: {
        ...summary.totals,
        factCount: 3,
        tokens: tokens(300, 100, 200),
        knownCostUsd: 4,
        provenanceSplit: {
          ...summary.totals.provenanceSplit,
          providerReported: { costUsd: 4, factCount: 3, tokenCount: 600 },
        },
      },
      buckets: [
        bucket({
          day: "2026-08-08",
          harnessId: "claude",
          model: "claude-sonnet-5",
          factCount: 2,
          tokens: tokens(50, 50, 50),
          knownCostUsd: 3,
        }),
        bucket({
          day: "2026-08-09",
          harnessId: "codex",
          model: "gpt-5.6-sol",
          factCount: 1,
          tokens: tokens(250, 50, 150),
          knownCostUsd: 1,
        }),
      ],
    },
    coverage: { ...base.coverage, pricedFactCount: 3, pricedTokenCount: 600 },
  };
}

/** One agent's own usage: the list's answer for its chat, with a turn. */
function chatAnswer(chatId: string): UsageAnswer {
  const answer = usageAnswer();
  return {
    ...answer,
    summary: {
      ...answer.summary,
      chatId,
      turnRows: [
        {
          factId: "fact-1",
          occurredAt: Date.parse("2026-08-09T14:30:00Z"),
          harnessId: "claude",
          model: "claude-sonnet-5",
          outcome: "completed",
          usageCompleteness: "measured",
          tokens: tokens(100, 0, 50),
          reasoningTokens: null,
          costUsd: 4,
          costProvenance: "providerReported",
          cacheSavingsUsd: null,
          toolCallCount: 0,
          toolCallErrorCount: 0,
        },
      ],
    },
  };
}

export function agentRow(
  agentId: string,
  overrides: Partial<AgentRowAnswer>,
): AgentRowAnswer {
  return {
    agentId,
    kind: "bot",
    workerCount: 0,
    delivered: 1,
    revised: 0,
    openDefects: 0,
    turns: 2,
    tokens: 100,
    costUsd: 1,
    costByDay: [{ day: "2026-08-09", costUsd: 1 }],
    ...overrides,
  };
}

function workAgentsAnswer(
  rows: readonly AgentRowAnswer[],
): HostWorkAgentsResponse {
  return {
    epicId: EPIC_ID,
    window: WINDOW,
    rows: [...rows],
    totals: agentRow("all", {}),
  };
}

type WidgetOf<Source extends FactoryWidgetV2["source"]> = Extract<
  FactoryWidgetV2,
  { readonly source: Source }
>;

function placed(order: number): FactoryWidgetV2["layout"] {
  return { order, span: 4, hidden: false };
}

export function usageWidget(
  input: Pick<
    WidgetOf<"usage">,
    "widgetId" | "title" | "query" | "visualization"
  >,
  order: number,
): WidgetOf<"usage"> {
  return { ...input, source: "usage", layout: placed(order) };
}

/** The daily chart every new task has: cost per day by harness. */
export function dailyChart(title: string | null): WidgetOf<"usage"> {
  return usageWidget(
    {
      widgetId: "costPerDay",
      title,
      query: { metric: "usage.cost", bucket: "day", groupBy: "harness" },
      visualization: "timeseries",
    },
    0,
  );
}

export function figure(
  metric: WidgetOf<"usage">["query"]["metric"],
  order: number,
): WidgetOf<"usage"> {
  return usageWidget(
    {
      widgetId: metric.replace("usage.", ""),
      title: null,
      query: { metric, bucket: "total", groupBy: null },
      visualization: "stat",
    },
    order,
  );
}

export function agentsWidget(
  query: WidgetOf<"agents">["query"],
  order: number,
): WidgetOf<"agents"> {
  return {
    widgetId: "agents",
    title: null,
    source: "agents",
    query,
    visualization: "table",
    layout: placed(order),
  };
}

export function sandboxesWidget(
  input: Pick<WidgetOf<"sandboxes">, "visualization" | "query">,
  order: number,
): WidgetOf<"sandboxes"> {
  return {
    ...input,
    widgetId: "sandboxes",
    title: null,
    source: "sandboxes",
    layout: placed(order),
  };
}

export function dashboardTab(
  tabId: string,
  widgets: readonly FactoryWidgetV2[],
): FactoryDashboardTab {
  return {
    tabId,
    title: tabId === "usage" ? "Usage" : "Mine",
    builtIn: tabId === "usage",
    version: 0,
    inherited: [],
    overrides: { widgets: {} },
    effective: [...widgets],
    overriddenWidgetIds: [],
  };
}

/** What the host answers; a case changes it before or after it opens. */
export const host: {
  tabs: readonly FactoryDashboardTab[];
  usage: UsageAnswer;
  agents: readonly AgentRowAnswer[];
  /** The charge of `sandbox-N` in dollars, by N. */
  charges: readonly number[];
  chats: readonly ChatProjection[];
} = { tabs: [], usage: usageAnswer(), agents: [], charges: [], chats: [] };

/** Charges the task for one sandbox per amount, `sandbox-N` named "Box N". */
export function charge(dollars: readonly number[]): void {
  host.charges = dollars;
  mocks.sandboxRows = dollars.map((amount) =>
    sandboxSummaryFixture({
      id: `sandbox-${String(amount)}`,
      hostId: `host-${String(amount)}`,
      displayName: `Box ${String(amount)}`,
    }),
  );
  mocks.taskHosts = dollars.map((amount) => `host-${String(amount)}`);
}

function sandboxAnswer(request: SandboxRequest) {
  return taskSandboxUsageAnswer(request, {
    window: { fromAtMs: 0, toAtMs: 1 },
    coverage: "complete",
    sandboxes: host.charges.map((dollars) => ({
      sandboxId: `sandbox-${String(dollars)}`,
      settledAmountMc: dollars * 1000,
      awakeMinutes: 1,
      suspendedMinutes: 0,
      lifetimeAwakeMinutes: 1,
      days: [],
    })),
  });
}

export function chat(
  id: string,
  title: string,
  threadOf: string | undefined,
): ChatProjection {
  return chatProjection(id, {
    title,
    threadOf,
    hostId: mockLocalHostEntry.hostId,
  });
}

const VERSIONS = {
  "host.usage.summary": { major: 4, minor: 1 },
  "host.usage.sandboxSummary": { major: 2, minor: 0 },
  "host.factory.metrics": { major: 1, minor: 0 },
  "host.factory.dashboard.get": { major: 2, minor: 0 },
  "host.factory.dashboard.edit": { major: 1, minor: 0 },
  "host.work.agents": { major: 1, minor: 0 },
  "host.work.items.list": { major: 2, minor: 0 },
  "epic.getChatTitle": { major: 1, minor: 0 },
};

const sessions: OpenedStoreForTest[] = [];

beforeEach(() => {
  host.tabs = [];
  host.usage = usageAnswer();
  host.agents = [];
  host.charges = [];
  host.chats = [];
});

afterEach(() => {
  act(() => useChatUsageDialogStore.getState().close());
  served.client = null;
  for (const session of sessions) session.dispose();
  sessions.length = 0;
  factory.handlers = {};
});

/** The session, the host's answers and the client every surface reads with. */
export function serve() {
  const usage = vi.fn((request: UsageRequest) =>
    typeof request.chatId === "string"
      ? chatAnswer(request.chatId)
      : host.usage,
  );
  const sandboxes = vi.fn(sandboxAnswer);
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: {
      "host.factory.dashboard.get": () => ({
        ...defaultFactoryDashboard(EPIC_ID),
        tabs: [...host.tabs],
      }),
      "host.usage.summary": usage,
      "host.usage.sandboxSummary": sandboxes,
      "host.work.agents": () => workAgentsAnswer(host.agents),
      "epic.getChatTitle": ({ chatId }) => {
        const held = host.chats.find((entry) => entry.id === chatId);
        return { chat: held === undefined ? null : { title: held.title } };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  served.client = client;
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, VERSIONS);
  const session = openStoreForTestAtHost(
    {
      epicId: EPIC_ID,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    mockLocalHostEntry.hostId,
  );
  sessions.push(session);
  handleHostIds.set(session, mockLocalHostEntry.hostId);
  session.store.setState({
    // Someone who may save the dashboard, so that a write could go out.
    permissionRole: "owner",
    chats: {
      allIds: host.chats.map((entry) => entry.id),
      byId: Object.fromEntries(host.chats.map((entry) => [entry.id, entry])),
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
    createElement(
      EpicSessionContext.Provider,
      { value: session },
      createElement(QueryClientProvider, {
        client: queryClient,
        children: props.children,
      }),
    );
  return { client, messenger, queryClient, wrapper, usage, sandboxes };
}

/** Opens the dashboard on the first of `host.tabs`. */
export function openDashboard() {
  const world = serve();
  render(
    createElement(
      Fragment,
      null,
      createElement(TaskDashboardMenuDialog, {
        viewTabId: "view-tab",
        epicId: EPIC_ID,
        open: true,
        onOpenChange: () => undefined,
      }),
      createElement(ChatUsageDialog),
    ),
    { wrapper: world.wrapper },
  );
  return world;
}

export function widget(widgetId: string): Promise<HTMLElement> {
  return screen.findByTestId(`factory-widget-${widgetId}`);
}
