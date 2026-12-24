import {
  agentRow,
  agentsWidget,
  charge,
  dailyChart,
  dashboardTab,
  figure,
  host,
  openDashboard,
  sandboxesWidget,
  usageWidget,
  widget,
} from "@/components/factory-dashboard/__tests__/dashboard-usage-setup";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { getEChartsMockInstances } from "../../../../__tests__/test-browser-apis";
import type { BarSeriesOption } from "echarts/charts";
import type { DashboardBarOption } from "@/lib/factory-dashboard/dashboard-bar-chart";

/** What the drawn chart holds: each series by name, with its sum. */
function drawnSeries(): ReadonlyArray<readonly [string, number]> {
  const option = getEChartsMockInstances().at(-1)?.options.at(-1);
  if (option === undefined) throw new Error("no chart drawn");
  // The container adds an unnamed series of its own, to learn the grid's box.
  return [(option as DashboardBarOption).series]
    .flat()
    .flatMap((series) =>
      series?.type === "bar" && typeof series.name === "string"
        ? [[series.name, sumOfPoints(series.data)] as const]
        : [],
    );
}

/** A bar series' points, as `buildDashboardBarOption` writes them. */
function sumOfPoints(data: BarSeriesOption["data"]): number {
  return (data ?? []).reduce<number>(
    (sum, point) =>
      typeof point === "object" &&
      point !== null &&
      "value" in point &&
      typeof point.value === "number"
        ? sum + point.value
        : sum,
    0,
  );
}

function headings(scope: HTMLElement): ReadonlyArray<string | null> {
  return within(scope)
    .getAllByRole("columnheader")
    .map((header) => header.textContent);
}

function chartTable(scope: HTMLElement) {
  const table = within(scope).getByTestId("dashboard-chart-table");
  return {
    caption: table.querySelector("caption")?.textContent,
    headings: headings(table),
  };
}

function drawnWidgets(): ReadonlyArray<string | null> {
  return screen
    .queryAllByTestId(/^factory-widget-[A-Za-z]+$/)
    .map((entry) => entry.getAttribute("data-testid"));
}

async function choose(
  user: UserEvent,
  testId: string,
  option: string,
): Promise<void> {
  await user.click(screen.getByTestId(testId));
  await user.click(screen.getByRole("menuitemradio", { name: option }));
}

describe("an agent's usage widgets", () => {
  it.each(["usage", "mine"])(
    "adds, sets, moves and hides a chart and both lists on the %s tab",
    async (tabId) => {
      charge([2, 7]);
      host.agents = [
        agentRow("chat-a", { turns: 9, costUsd: 1 }),
        agentRow("chat-b", { turns: 1, costUsd: 5 }),
      ];
      const tokensFigure = figure("usage.tokens", 0);
      host.tabs = [dashboardTab(tabId, [tokensFigure])];
      const { queryClient, sandboxes } = openDashboard();
      await widget("tokens");
      const answer = async (next: typeof host.tabs): Promise<void> => {
        host.tabs = next;
        await act(() => queryClient.invalidateQueries());
      };

      // Adds.
      const chart = dailyChart(null);
      const agents = agentsWidget(
        { columns: ["cost"], sortBy: "cost", limit: 10 },
        1,
      );
      const list = sandboxesWidget(
        { visualization: "stat", query: { sortBy: "charge", limit: 10 } },
        2,
      );
      await answer([dashboardTab(tabId, [chart, agents, list])]);
      expect(
        within(await widget("costPerDay")).getByRole("heading").textContent,
      ).toBe("Cost per day by harness");
      await waitFor(async () => {
        expect(headings(await widget("agents"))).toEqual([
          "Agent",
          "Est. model cost",
        ]);
      });
      await waitFor(async () => {
        expect((await widget("sandboxes")).textContent).toContain("$9.00");
      });
      const rowIds = (): ReadonlyArray<string | null> =>
        screen
          .getAllByTestId(/^dashboard-agent-row-/)
          .map((row) => row.getAttribute("data-testid"));
      expect(rowIds()).toEqual([
        "dashboard-agent-row-chat-b",
        "dashboard-agent-row-chat-a",
      ]);

      // Sets: metric and title, columns, order and limit, shape and order.
      await answer([
        dashboardTab(tabId, [
          usageWidget(
            {
              widgetId: "costPerDay",
              title: "Turns by model",
              query: { metric: "usage.turns", bucket: "day", groupBy: "model" },
              visualization: "timeseries",
            },
            0,
          ),
          agentsWidget(
            { columns: ["turns", "cost"], sortBy: "turns", limit: 1 },
            1,
          ),
          sandboxesWidget(
            { visualization: "table", query: { sortBy: "awake", limit: 1 } },
            2,
          ),
        ]),
      ]);
      await waitFor(async () => {
        expect(chartTable(await widget("costPerDay"))).toEqual({
          caption: "Turns by model",
          headings: ["Day", "claude-sonnet-5", "gpt-5.6-sol"],
        });
      });
      expect(headings(await widget("agents"))).toEqual([
        "Agent",
        "Turns",
        "Est. model cost",
      ]);
      expect(rowIds()).toEqual(["dashboard-agent-row-chat-a"]);
      await waitFor(() => {
        expect(screen.getAllByTestId(/^dashboard-sandbox-row-/)).toHaveLength(
          1,
        );
      });
      expect(screen.queryByTestId("dashboard-sandboxes-toggle")).toBeNull();
      expect(sandboxes.mock.lastCall?.[0].page).toEqual({
        limit: 1,
        cursor: null,
        sortBy: "awake",
      });

      // Moves.
      await answer([
        dashboardTab(tabId, [
          { ...chart, layout: { ...chart.layout, order: 2 } },
          { ...agents, layout: { ...agents.layout, order: 0 } },
          { ...list, layout: { ...list.layout, order: 1 } },
        ]),
      ]);
      await waitFor(() => {
        expect(drawnWidgets()).toEqual([
          "factory-widget-agents",
          "factory-widget-sandboxes",
          "factory-widget-costPerDay",
        ]);
      });

      // Hides.
      await answer([
        dashboardTab(
          tabId,
          [chart, agents, list].map((entry) => ({
            ...entry,
            layout: { ...entry.layout, hidden: true },
          })),
        ),
      ]);
      await screen.findByTestId("dashboard-tab-empty");
      expect(drawnWidgets()).toEqual([]);
    },
  );
});

describe("the daily chart's choices", () => {
  it("shows the figure and split its viewer picks without saving them, until the agent changes it", async () => {
    const user = userEvent.setup();
    const chart = dailyChart(null);
    host.tabs = [dashboardTab("usage", [chart])];
    const { queryClient, messenger } = openDashboard();
    const card = await widget("costPerDay");
    await waitFor(() => {
      expect(chartTable(card).headings).toEqual([
        "Day",
        "Claude Code",
        "Codex",
      ]);
    });
    expect(
      within(card).getByText("* if billed at full API rate"),
    ).toBeDefined();

    await choose(user, "dashboard-chart-metric", "Tokens");
    await choose(user, "dashboard-chart-group", "model");

    expect(within(card).getByRole("heading").textContent).toBe(
      "Tokens per day by model",
    );
    expect(chartTable(card).headings).toEqual([
      "Day",
      "claude-sonnet-5",
      "gpt-5.6-sol",
    ]);
    expect(within(card).getByTestId("dashboard-chart-legend").textContent).toBe(
      "claude-sonnet-5 150gpt-5.6-sol 450",
    );
    expect(within(card).queryByText("* if billed at full API rate")).toBeNull();
    expect(
      messenger.calls.filter(
        (call) =>
          call.method.startsWith("host.factory.dashboard.") &&
          call.method !== "host.factory.dashboard.get",
      ),
    ).toEqual([]);

    host.tabs = [
      dashboardTab("usage", [
        { ...chart, layout: { ...chart.layout, span: 2 } },
      ]),
    ];
    await act(() => queryClient.invalidateQueries());

    await waitFor(async () => {
      expect(
        within(await widget("costPerDay")).getByRole("heading").textContent,
      ).toBe("Cost per day by harness");
    });
  });

  it("keeps an agent's own title, with both choices beside it", async () => {
    const user = userEvent.setup();
    host.tabs = [dashboardTab("usage", [dailyChart("Spend")])];
    openDashboard();
    const card = await widget("costPerDay");
    await within(card).findByTestId("dashboard-chart-table");

    await choose(user, "dashboard-chart-metric", "Turns");
    await choose(user, "dashboard-chart-group", "model");

    expect(within(card).getByRole("heading").textContent).toBe("Spend");
    expect(within(card).getByTestId("dashboard-chart-legend").textContent).toBe(
      "claude-sonnet-5 2gpt-5.6-sol 1",
    );
  });

  it("says per week once the whole task's bars are weeks", async () => {
    const user = userEvent.setup();
    host.tabs = [dashboardTab("usage", [dailyChart(null)])];
    openDashboard();
    const card = await widget("costPerDay");

    await choose(user, "dashboard-period", "Whole task");

    expect(
      within(await widget("costPerDay")).getByRole("heading").textContent,
    ).toBe("Cost per week by harness");
    expect(card.getAttribute("aria-label")).toBe(
      "Est. model cost per week by harness",
    );
  });

  it("takes a series out of the chart and its table from the legend, and puts it back", async () => {
    const user = userEvent.setup();
    host.tabs = [dashboardTab("usage", [dailyChart(null)])];
    openDashboard();
    const card = await widget("costPerDay");
    const codex = await within(card).findByRole("button", { name: /Codex/ });
    expect(drawnSeries()).toEqual([
      ["Claude Code", 3],
      ["Codex", 1],
    ]);

    await user.click(codex);

    expect(codex.getAttribute("aria-pressed")).toBe("false");
    expect(drawnSeries()).toEqual([
      ["Claude Code", 3],
      ["Codex", 0],
    ]);
    expect(chartTable(card).headings).toEqual(["Day", "Claude Code"]);

    await user.click(codex);

    expect(codex.getAttribute("aria-pressed")).toBe("true");
    expect(drawnSeries()).toEqual([
      ["Claude Code", 3],
      ["Codex", 1],
    ]);
    expect(chartTable(card).headings).toEqual(["Day", "Claude Code", "Codex"]);
  });
});

describe("the usage figures", () => {
  const stat = (card: HTMLElement) => ({
    value: within(card).getByTestId("factory-stat-value").textContent,
    details: within(card)
      .queryAllByTestId("factory-stat-detail")
      .map((entry) => entry.textContent),
  });

  it.each([
    { priced: 0, costUsd: 0, value: "—", note: "3 turns not counted" },
    { priced: 2, costUsd: 3, value: "$3.00*", note: "1 turn not counted" },
  ])(
    "reads $value with $priced of 3 turns priced",
    async ({ priced, costUsd, value, note }) => {
      const { summary, coverage } = host.usage;
      host.usage = {
        ...host.usage,
        summary: {
          ...summary,
          totals: { ...summary.totals, knownCostUsd: costUsd },
        },
        coverage: {
          ...coverage,
          pricedFactCount: priced,
          unpricedFactCount: 3 - priced,
        },
      };
      host.tabs = [dashboardTab("usage", [figure("usage.cost", 0)])];
      openDashboard();
      const card = await widget("cost");

      await within(card).findByTestId("factory-stat-value");

      expect(stat(card)).toEqual({
        value,
        details: ["* if billed at full API rate", note],
      });
    },
  );

  it.each([
    {
      metric: "usage.cost" as const,
      more: /Claude Code 75%, Codex 25%\./,
    },
    {
      metric: "usage.tokens" as const,
      more: /100 cached input tokens\. 300 tokens per active day\./,
    },
  ])("opens what $metric is made of on focus and on a press", async (row) => {
    host.tabs = [dashboardTab("usage", [figure(row.metric, 0)])];
    openDashboard();
    const card = await widget(row.metric.replace("usage.", ""));
    const value = await within(card).findByRole("button");
    expect(screen.queryByRole("tooltip")).toBeNull();

    act(() => value.focus());
    expect((await screen.findByRole("tooltip")).textContent).toMatch(row.more);
    act(() => value.blur());
    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });

    // A finger: no hover and no focus, the press alone.
    fireEvent.click(value);
    expect((await screen.findByRole("tooltip")).textContent).toMatch(row.more);
  });
});
