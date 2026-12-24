import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  type FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import {
  metricsAnswer,
  windowOf,
  workItemsAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  DASHBOARD_METHODS,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  DASHBOARD_DEFAULTS,
  renderTaskDashboard,
  resetTaskDashboard,
} from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import type { HostRpcRegistry } from "@/lib/host";
import {
  customDefinition,
  customWidget,
  workItemFixture,
} from "@/lib/factory-dashboard/__tests__/factory-work-fixtures";

afterEach(resetTaskDashboard);

function defaultWidget(widgetId: string): FactoryWidgetV2 {
  const widget = DEFAULT_FACTORY_DASHBOARD_WIDGETS.find(
    (entry) => entry.widgetId === widgetId,
  );
  if (widget?.source !== "work") throw new Error(`no work widget ${widgetId}`);
  return widget;
}

function renderTab(
  widgets: readonly FactoryWidgetV2[],
  overrides: Parameters<typeof renderTaskDashboard>[0]["overrides"],
) {
  return renderTaskDashboard({
    ...DASHBOARD_DEFAULTS,
    tabs: [ownTab("charts", "Charts", widgets)],
    overrides,
    methods: [...DASHBOARD_METHODS, "host.factory.metrics.custom"],
  });
}

describe("a tab's work charts", () => {
  it("leaves out a chart the dashboard hides", async () => {
    await renderTab(
      [defaultWidget("headlineDeliveries"), defaultWidget("inputs")],
      {},
    );

    expect(
      screen.getByTestId("factory-widget-headlineDeliveries"),
    ).toBeDefined();
    expect(screen.queryByTestId("factory-widget-inputs")).toBeNull();
  });

  it("states the defect rate as a fraction of the items delivered", async () => {
    await renderTab([defaultWidget("defectRate")], {});

    const row = await screen.findByTestId("factory-bar-pull_request");
    // Two of the week's seven pull requests have a confirmed defect.
    expect(within(row).getByText("2/7 · 28.6%")).toBeDefined();
  });

  it("switches the messages chart to internal traffic without asking again", async () => {
    const metrics = vi.fn(
      (request: RequestOfMethod<HostRpcRegistry, "host.factory.metrics">) => {
        const answer = metricsAnswer(request);
        return {
          ...answer,
          results: answer.results.map((result) =>
            result.status === "ok"
              ? {
                  ...result,
                  rows: [
                    {
                      day: null,
                      group: "human",
                      count: 3,
                      denominator: null,
                    },
                    {
                      day: null,
                      group: "a2a_internal",
                      count: 2,
                      denominator: null,
                    },
                  ],
                }
              : result,
          ),
        };
      },
    );
    const { user } = await renderTab([defaultWidget("messages")], {
      "host.factory.metrics": metrics,
    });
    await screen.findByTestId("factory-bar-human");
    expect(screen.queryByTestId("factory-bar-a2a_internal")).toBeNull();
    const asked = metrics.mock.calls.length;

    await user.click(
      screen.getByTestId("factory-widget-messages-traffic-internal"),
    );

    expect(screen.queryByTestId("factory-bar-human")).toBeNull();
    expect(
      within(screen.getByTestId("factory-bar-a2a_internal")).getByText("2"),
    ).toBeDefined();
    expect(metrics).toHaveBeenCalledTimes(asked);
  });
});

describe("recent work", () => {
  const recentWork: FactoryWidgetV2 = {
    widgetId: "recentWork",
    title: null,
    source: "items",
    query: {
      kinds: null,
      labels: null,
      limit: 5,
      columns: ["delivered"],
      sortBy: "delivered",
      state: null,
    },
    visualization: "table",
    layout: { order: 0, span: 4, hidden: false },
  };

  it("opens an item's history from its row", async () => {
    const { user } = await renderTab([recentWork], {});
    const title = "Canvas comments stay fast as they build up";

    await user.click(await screen.findByRole("button", { name: title }));

    expect(
      await screen.findByRole("region", { name: `History of ${title}` }),
    ).toBeDefined();
  });

  it("links a web result and shows a script result as text", async () => {
    const { user } = await renderTab([recentWork], {
      "host.work.items.list": (request) => ({
        ...workItemsAnswer(request),
        items: [
          workItemFixture({
            itemId: "script",
            title: "Has a script",
            result: { type: "url", url: "javascript:alert(1)" },
          }),
        ],
      }),
      "host.work.items.read": () => ({
        item: workItemFixture({
          itemId: "script",
          result: { type: "url", url: "javascript:alert(1)" },
        }),
        history: [
          {
            version: 1,
            transition: "deliver",
            actorKind: "bot",
            actorEpicId: "epic-1",
            actorAgentId: null,
            statusAfter: "delivered",
            occurredAt: Date.UTC(2026, 11, 20),
            iterationCounted: false,
            ref: { type: "url", url: "https://github.com/o/r/pull/12" },
          },
        ],
        historyTotal: 1,
        reports: [],
      }),
    });

    await user.click(
      await screen.findByRole("button", { name: "Has a script" }),
    );
    const history = await screen.findByRole("region", {
      name: "History of Has a script",
    });
    await within(history).findByText("javascript:alert(1)");

    expect(
      within(history)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["https://github.com/o/r/pull/12"]);
  });
});

describe("a custom metric chart", () => {
  type CustomRequest = RequestOfMethod<
    HostRpcRegistry,
    "host.factory.metrics.custom"
  >;
  type CustomResponse = ResponseOfMethod<
    HostRpcRegistry,
    "host.factory.metrics.custom"
  >;

  const STAT = customWidget({});
  const SERIES = customWidget({
    widgetId: "ticketsSeries",
    visualization: "timeseries",
    query: {
      name: "tickets",
      version: 2,
      bucket: "day",
      labels: [{ key: "team", value: "core" }],
    },
    layout: { order: 21, span: 4, hidden: false },
  });

  // The stat reads one total; the series has a 0 today, a 4 yesterday and
  // nothing observed before them.
  function answer(total: number) {
    return (request: CustomRequest): CustomResponse => {
      const { windowDays } = request;
      return {
        definition: customDefinition({}),
        lastObservedAt: null,
        lagging: false,
        window: windowOf(windowDays),
        points:
          request.query.bucket === "total"
            ? [{ dayIndex: 0, value: total, samples: 4, denominator: null }]
            : Array.from({ length: windowDays }, (_, dayIndex) => {
                const ago = windowDays - 1 - dayIndex;
                if (ago > 1)
                  return {
                    dayIndex,
                    value: null,
                    samples: 0,
                    denominator: null,
                  };
                return {
                  dayIndex,
                  value: ago === 0 ? 0 : 4,
                  samples: 1,
                  denominator: null,
                };
              }),
      };
    };
  }

  function failure(
    code: "E_FACTORY_METRIC_NOT_FOUND" | "RPC_ERROR",
  ): HostRpcError {
    return new HostRpcError({
      code,
      message: "refused",
      requestId: "custom-read",
      method: "host.factory.metrics.custom",
      fatalDetails: null,
    });
  }

  it("asks for its pinned query, and again when the period changes", async () => {
    const custom = vi.fn(answer(12.5));
    const { user } = await renderTab([STAT, SERIES], {
      "host.factory.metrics.custom": custom,
    });
    await waitFor(() => expect(custom).toHaveBeenCalledTimes(2));
    const asked = (from: number) =>
      custom.mock.calls
        .slice(from)
        .map(([request]) => [request.windowDays, request.query]);
    expect(asked(0)).toEqual([
      [7, STAT.query],
      [7, SERIES.query],
    ]);

    await user.click(screen.getByTestId("dashboard-period"));
    await user.click(
      screen.getByRole("menuitemradio", { name: "Last 30 days" }),
    );

    await waitFor(() => expect(custom).toHaveBeenCalledTimes(4));
    expect(asked(2)).toEqual([
      [30, STAT.query],
      [30, SERIES.query],
    ]);
  });

  it.each([
    { total: 12.5, verdict: "Met" },
    { total: 45, verdict: "Missed" },
  ])(
    "says a target of at most 30 min is $verdict at $total",
    async ({ total, verdict }) => {
      await renderTab([STAT], {
        "host.factory.metrics.custom": answer(total),
      });

      const target = await screen.findByTestId("factory-custom-target");
      expect(screen.getByTestId("factory-stat-value").textContent).toBe(
        `${String(total)} min`,
      );
      expect(within(target).getByText("Target at most 30 min")).toBeDefined();
      expect(within(target).getByText(verdict)).toBeDefined();
    },
  );

  it("leaves a gap for a day without observations and draws a zero day", async () => {
    await renderTab([SERIES], { "host.factory.metrics.custom": answer(12.5) });

    const table = await screen.findByTestId("dashboard-chart-table");
    const value = (day: string) =>
      within(table).getByRole("row", { name: new RegExp(`^${day} `) })
        .lastElementChild?.textContent;
    expect(value("Dec 21")).toBe("0 min");
    expect(value("Dec 20")).toBe("4 min");
    expect(value("Dec 19")).toBe("No data");
  });

  it("shows the definition it is pinned to under About", async () => {
    const { user } = await renderTab([STAT], {
      "host.factory.metrics.custom": answer(12.5),
    });

    await user.click(await screen.findByRole("button", { name: "About" }));

    const about = screen.getByRole("region", { name: "About tickets" });
    expect(within(about).getByText("Time to first triage.")).toBeDefined();
    expect(within(about).getByText("tickets, version 2")).toBeDefined();
    expect(
      within(about).getByText("Duration: the mean of observations"),
    ).toBeDefined();
    expect(within(about).getByText("Labels: team, area")).toBeDefined();
  });

  it("states a refusal without offering to try again", async () => {
    await renderTab([STAT], {
      "host.factory.metrics.custom": () => {
        throw failure("E_FACTORY_METRIC_NOT_FOUND");
      },
    });

    expect(
      await screen.findByText("No metric tickets v2 in this task."),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers to try again after a failure a retry may clear", async () => {
    let failing = true;
    const serve = answer(12.5);
    const { user } = await renderTab([STAT], {
      "host.factory.metrics.custom": (request) => {
        if (failing) throw failure("RPC_ERROR");
        return serve(request);
      },
    });
    const retry = await screen.findByRole("button", { name: "Try again" });

    failing = false;
    await user.click(retry);

    expect((await screen.findByTestId("factory-stat-value")).textContent).toBe(
      "12.5 min",
    );
  });

  it("is left out, and not asked for, on a computer without the method", async () => {
    const custom = vi.fn(answer(12.5));
    await renderTaskDashboard({
      ...DASHBOARD_DEFAULTS,
      tabs: [
        ownTab("charts", "Charts", [defaultWidget("headlineDeliveries"), STAT]),
      ],
      overrides: { "host.factory.metrics.custom": custom },
    });

    await screen.findByTestId("factory-stat-value");
    expect(screen.queryByTestId("factory-widget-ticketsStat")).toBeNull();
    expect(custom).not.toHaveBeenCalled();
  });
});
