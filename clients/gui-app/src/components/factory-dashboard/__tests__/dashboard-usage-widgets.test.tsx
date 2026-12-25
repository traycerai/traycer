import {
  agentRow,
  agentsWidget,
  charge,
  dailyChart,
  host,
  openDashboard,
  sandboxesWidget,
  standardWidget,
  tabOf,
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

const DAILY_CHART = dailyChart();

/** What the drawn chart holds: each series by name, with its sum. */
function drawnSeries(): ReadonlyArray<readonly [string, number]> {
  const option = getEChartsMockInstances().at(-1)?.options.at(-1);
  if (option === undefined) throw new Error("no chart drawn");
  // The container adds an unnamed series of its own, to learn the grid's box.
  return [(option as DashboardBarOption).series]
    .flat()
    .flatMap((series) =>
      series?.type === "bar" && typeof series.name === "string"
        ? [[series.name, cents(sumOfPoints(series.data))] as const]
        : [],
    );
}

function cents(usd: number): number {
  return Math.round(usd * 100) / 100;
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
        agentRow("agent-canvas", { turns: 9, costUsd: 1 }),
        agentRow("agent-settings", { turns: 1, costUsd: 5 }),
      ];
      const { agentSets, sandboxes } = openDashboard([
        tabOf(tabId, [standardWidget("usage", "tokens")]),
      ]);
      await widget("tokens");

      // Adds.
      const agents = agentsWidget(
        { columns: ["cost"], sortBy: "cost", limit: 10 },
        1,
      );
      const list = sandboxesWidget(
        { visualization: "stat", query: { sortBy: "charge", limit: 10 } },
        2,
      );
      await agentSets([tabOf(tabId, [DAILY_CHART, agents, list])]);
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
        "dashboard-agent-row-agent-settings",
        "dashboard-agent-row-agent-canvas",
      ]);

      // Sets: metric and title, columns, order and limit, shape and order.
      await agentSets([
        tabOf(tabId, [
          {
            ...DAILY_CHART,
            title: "Turns by model",
            query: { metric: "usage.turns", bucket: "day", groupBy: "model" },
          },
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
          headings: ["Day", "gpt-5", "claude-sonnet-5"],
        });
      });
      expect(headings(await widget("agents"))).toEqual([
        "Agent",
        "Turns",
        "Est. model cost",
      ]);
      expect(rowIds()).toEqual(["dashboard-agent-row-agent-canvas"]);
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
      await agentSets([
        tabOf(tabId, [
          { ...DAILY_CHART, layout: { ...DAILY_CHART.layout, order: 2 } },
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
      await agentSets([
        tabOf(
          tabId,
          [DAILY_CHART, agents, list].map((entry) => ({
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
    const { agentSets, task } = openDashboard([tabOf("usage", [DAILY_CHART])]);
    const saved = task.dashboard();
    const card = await widget("costPerDay");
    await waitFor(() => {
      expect(chartTable(card).headings).toEqual([
        "Day",
        "Codex",
        "Claude Code",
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
      "gpt-5",
      "claude-sonnet-5",
    ]);
    expect(within(card).getByTestId("dashboard-chart-legend").textContent).toBe(
      "gpt-5 471.1Mclaude-sonnet-5 282.5M",
    );
    expect(within(card).queryByText("* if billed at full API rate")).toBeNull();
    expect(task.dashboard()).toBe(saved);

    await agentSets([
      tabOf("usage", [
        { ...DAILY_CHART, layout: { ...DAILY_CHART.layout, span: 2 } },
      ]),
    ]);

    await waitFor(async () => {
      expect(
        within(await widget("costPerDay")).getByRole("heading").textContent,
      ).toBe("Cost per day by harness");
    });
  });

  it("keeps an agent's own title, with both choices beside it", async () => {
    const user = userEvent.setup();
    openDashboard([tabOf("usage", [{ ...DAILY_CHART, title: "Spend" }])]);
    const card = await widget("costPerDay");
    await within(card).findByTestId("dashboard-chart-table");

    await choose(user, "dashboard-chart-metric", "Turns");
    await choose(user, "dashboard-chart-group", "model");

    expect(within(card).getByRole("heading").textContent).toBe("Spend");
    expect(within(card).getByTestId("dashboard-chart-legend").textContent).toBe(
      "gpt-5 140claude-sonnet-5 98",
    );
  });

  it("says per week once the whole task's bars are weeks", async () => {
    const user = userEvent.setup();
    openDashboard([tabOf("usage", [DAILY_CHART])]);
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
    openDashboard([tabOf("usage", [DAILY_CHART])]);
    const card = await widget("costPerDay");
    const codex = await within(card).findByRole("button", { name: /Codex/ });
    expect(drawnSeries()).toEqual([
      ["Codex", 205.5],
      ["Claude Code", 123.26],
    ]);

    await user.click(codex);

    expect(codex.getAttribute("aria-pressed")).toBe("false");
    expect(drawnSeries()).toEqual([
      ["Codex", 0],
      ["Claude Code", 123.26],
    ]);
    expect(chartTable(card).headings).toEqual(["Day", "Claude Code"]);

    await user.click(codex);

    expect(codex.getAttribute("aria-pressed")).toBe("true");
    expect(drawnSeries()).toEqual([
      ["Codex", 205.5],
      ["Claude Code", 123.26],
    ]);
    expect(chartTable(card).headings).toEqual(["Day", "Codex", "Claude Code"]);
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
    {
      unpriced: 238,
      costUsd: 0,
      value: "—",
      note: "Leaves out 238 turns with no recorded cost.",
    },
    {
      unpriced: 1,
      costUsd: 3,
      value: "$3.00*",
      note: "Leaves out 1 turn with no recorded cost.",
    },
  ])(
    "reads $value with $unpriced of 238 turns unpriced",
    async ({ unpriced, costUsd, value, note }) => {
      host.usage = (answer) => ({
        ...answer,
        summary: {
          ...answer.summary,
          totals: { ...answer.summary.totals, knownCostUsd: costUsd },
        },
        coverage: {
          ...answer.coverage,
          pricedFactCount: 238 - unpriced,
          unpricedFactCount: unpriced,
        },
      });
      openDashboard([tabOf("usage", [standardWidget("usage", "modelCost")])]);
      const card = await widget("modelCost");

      await within(card).findByTestId("factory-stat-value");

      expect(stat(card)).toEqual({
        value,
        details: ["* if billed at full API rate", note],
      });
    },
  );

  it.each([
    {
      widgetId: "modelCost",
      more: /Codex 63%, Claude Code 37%\./,
    },
    {
      widgetId: "tokens",
      more: /736\.9M cached input tokens\. 107\.7M tokens per active day\./,
    },
  ])(
    "opens what $widgetId is made of on focus and on a press",
    async ({ widgetId, more }) => {
      openDashboard([tabOf("usage", [standardWidget("usage", widgetId)])]);
      const card = await widget(widgetId);
      const value = within(
        await within(card).findByTestId("factory-stat-value"),
      ).getByRole("button");
      expect(screen.queryByRole("tooltip")).toBeNull();

      act(() => value.focus());
      expect((await screen.findByRole("tooltip")).textContent).toMatch(more);
      act(() => value.blur());
      await waitFor(() => {
        expect(screen.queryByRole("tooltip")).toBeNull();
      });

      // A finger: no hover and no focus, the press alone.
      fireEvent.click(value);
      expect((await screen.findByRole("tooltip")).textContent).toMatch(more);
    },
  );
});
