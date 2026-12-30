/**
 * The task's real dashboard dialog and chat Usage dialog over the shared
 * dashboard computer, inside the task's session. Import it before anything
 * that reads a mocked module: it runs under the Usage dialog harness's mocks.
 */
import { mocks } from "@/components/epic-canvas/panels/__tests__/epic-usage-dialog-harness";
import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  defaultFactoryDashboardTab,
  isFactoryBuiltInTabId,
  type FactoryBuiltInTabId,
  type FactoryDashboardTab,
  type FactoryWidgetV2,
  type HostWorkAgentsResponse,
} from "@traycer/protocol/host/factory-dashboard";
import type {
  HostSandboxUsageSummaryRequest,
  HostSandboxUsageSummaryResponse,
} from "@traycer/protocol/host/usage-analytics/schemas";
import { ChatUsageDialog } from "@/components/chat/chat-usage-dialog";
import { TaskDashboardMenuDialog } from "@/components/epic-canvas/panels/epic-usage-entry-point";
import {
  agentsAnswer,
  DASHBOARD_AGENTS,
  DASHBOARD_EPIC_ID,
  usageAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  builtInTab,
  createDashboardHost,
  DASHBOARD_HOST_ID,
  DASHBOARD_METHODS,
  negotiateDashboardHost,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import type {
  UsageSummaryRequest,
  UsageSummaryResponse,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { HostRpcRegistry } from "@/lib/host";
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

type AgentRowAnswer = HostWorkAgentsResponse["rows"][number];

type WidgetOf<Source extends FactoryWidgetV2["source"]> = Extract<
  FactoryWidgetV2,
  { readonly source: Source }
>;

/** What a case has the computer answer in place of the shared figures. */
export const host: {
  usage: (answer: UsageSummaryResponse) => UsageSummaryResponse;
  agents: readonly AgentRowAnswer[] | null;
  /** What a chat's record says beyond its title and computer, by chat. */
  chatOf: Readonly<Record<string, Partial<ChatProjection>>>;
  /** The charge of `sandbox-N` in dollars, by N. */
  charges: readonly number[];
  sandboxes: (
    answer: HostSandboxUsageSummaryResponse,
  ) => HostSandboxUsageSummaryResponse;
} = {
  usage: (answer) => answer,
  agents: null,
  chatOf: {},
  charges: [],
  sandboxes: (answer) => answer,
};

const sessions: OpenedStoreForTest[] = [];

beforeEach(() => {
  host.usage = (answer) => answer;
  host.agents = null;
  host.chatOf = {};
  host.charges = [];
  host.sandboxes = (answer) => answer;
});

afterEach(() => {
  act(() => useChatUsageDialogStore.getState().close());
  served.client = null;
  for (const session of sessions) session.dispose();
  sessions.length = 0;
});

const [SOME_AGENT] = agentsAnswer({
  epicId: DASHBOARD_EPIC_ID,
  window: null,
  windowDays: 7,
  timezone: "UTC",
}).rows;

export function agentRow(
  agentId: string,
  overrides: Partial<AgentRowAnswer>,
): AgentRowAnswer {
  return { ...SOME_AGENT, agentId, ...overrides };
}

/** A widget a new task's dashboard has. */
export function standardWidget(
  tabId: FactoryBuiltInTabId,
  widgetId: string,
): FactoryWidgetV2 {
  const found = defaultFactoryDashboardTab(tabId).widgets.find(
    (entry) => entry.widgetId === widgetId,
  );
  if (found === undefined) throw new Error(`no widget ${widgetId}`);
  return found;
}

/** A new task's daily chart: cost per day by harness. */
export function dailyChart(): WidgetOf<"usage"> {
  const found = standardWidget("usage", "costPerDay");
  if (found.source !== "usage") throw new Error("not a usage chart");
  return found;
}

function placed(order: number): FactoryWidgetV2["layout"] {
  return { order, span: 4, hidden: false };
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

/** A built-in tab, or an agent's own, holding just `widgets`. */
export function tabOf(
  tabId: string,
  widgets: readonly FactoryWidgetV2[],
): FactoryDashboardTab {
  return isFactoryBuiltInTabId(tabId)
    ? { ...builtInTab(tabId), effective: [...widgets] }
    : ownTab(tabId, "Mine", widgets);
}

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

function chargesAnswer(request: HostSandboxUsageSummaryRequest) {
  return sandboxUsageAnswer(request, {
    window: { fromAtMs: 0, toAtMs: 1 },
    coverage: "complete",
    sandboxes: host.charges.map((dollars) => ({
      sandboxId: `sandbox-${String(dollars)}`,
      settledAmountMc: dollars * 1000,
      awakeMinutes: 1,
      suspendedMinutes: 0,
      label: null,
      lifetimeAwakeMinutes: 1,
      days: [],
    })),
  });
}

/** The session, the computer's answers and the client every surface uses. */
export function serve(tabs: readonly FactoryDashboardTab[]) {
  const usage = vi.fn((request: UsageSummaryRequest) =>
    host.usage(usageAnswer(request)),
  );
  const sandboxes = vi.fn((request: HostSandboxUsageSummaryRequest) =>
    host.sandboxes(chargesAnswer(request)),
  );
  const task = createDashboardHost({
    tabs,
    overrides: {
      "host.usage.summary": usage,
      "host.usage.sandboxSummary": sandboxes,
      "host.work.agents": (request) => {
        const answer = agentsAnswer(request);
        return { ...answer, rows: [...(host.agents ?? answer.rows)] };
      },
    },
  });
  served.client = task.client;
  negotiateDashboardHost(DASHBOARD_METHODS);
  const session = openStoreForTestAtHost(
    {
      epicId: DASHBOARD_EPIC_ID,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    DASHBOARD_HOST_ID,
  );
  sessions.push(session);
  handleHostIds.set(session, DASHBOARD_HOST_ID);
  session.store.setState({
    // Someone who may save the dashboard, so that a write could go out.
    permissionRole: "owner",
    chats: {
      allIds: DASHBOARD_AGENTS.map((agent) => agent.agentId),
      byId: Object.fromEntries(
        DASHBOARD_AGENTS.map((agent) => [
          agent.agentId,
          chatProjection(agent.agentId, {
            title: agent.title,
            hostId: DASHBOARD_HOST_ID,
            ...host.chatOf[agent.agentId],
          }),
        ]),
      ),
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
  /** An agent's change, which the open dashboard then reads. */
  const agentSets = async (
    next: readonly FactoryDashboardTab[],
  ): Promise<void> => {
    task.change((dashboard) => ({ ...dashboard, tabs: [...next] }));
    await act(() => queryClient.invalidateQueries());
  };
  return { task, agentSets, wrapper, usage, sandboxes };
}

/** Opens the dashboard on the first of `tabs`. */
export function openDashboard(tabs: readonly FactoryDashboardTab[]) {
  const world = serve(tabs);
  render(
    createElement(
      Fragment,
      null,
      createElement(TaskDashboardMenuDialog, {
        viewTabId: "view-tab",
        epicId: DASHBOARD_EPIC_ID,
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
