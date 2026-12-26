import { screen, waitFor, within } from "@testing-library/react";
import type * as EChartsCharts from "echarts/charts";
import type * as EChartsComponents from "echarts/components";
import type * as ECharts from "echarts/core";
import type { EChartsCoreOption } from "echarts/core";
import type * as EChartsRenderers from "echarts/renderers";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  DEFAULT_FACTORY_DASHBOARD_WIDGETS,
  type FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import { getEChartsMockInstances } from "../../../../__tests__/test-browser-apis";
import {
  metricsAnswer,
  usageAnswer,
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
  overrides: MockHandlerMap<HostRpcRegistry>,
) {
  return renderTaskDashboard({
    ...DASHBOARD_DEFAULTS,
    tabs: [ownTab("charts", "Charts", widgets)],
    overrides,
    methods: [...DASHBOARD_METHODS, "host.factory.metrics.custom"],
  });
}

const RECENT_WORK: FactoryWidgetV2 = {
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

/** The days the open chart draws a bar for, as the real chart draws it. */
async function drawnBars(): Promise<number[]> {
  const [core, charts, components, renderers] = await Promise.all([
    vi.importActual<typeof ECharts>("echarts/core"),
    vi.importActual<typeof EChartsCharts>("echarts/charts"),
    vi.importActual<typeof EChartsComponents>("echarts/components"),
    vi.importActual<typeof EChartsRenderers>("echarts/renderers"),
  ]);
  core.use([
    charts.BarChart,
    charts.CustomChart,
    components.GridComponent,
    renderers.SVGRenderer,
  ]);
  const chart = core.init(null, null, {
    renderer: "svg",
    ssr: true,
    width: 700,
    height: 168,
  });
  chart.setOption(
    getEChartsMockInstances().at(-1)?.options.at(-1) as EChartsCoreOption,
  );
  const drawing = new DOMParser().parseFromString(
    chart.renderToSVGString(),
    "image/svg+xml",
  );
  chart.dispose();
  return [...drawing.querySelectorAll("path[ecmeta_data_index]")].map((bar) =>
    Number(bar.getAttribute("ecmeta_data_index")),
  );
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

describe("a tab with more figures than one request holds", () => {
  /** `count` figures of one query each, then `last`. */
  const after = (count: number, last: FactoryWidgetV2): FactoryWidgetV2[] =>
    [
      ...Array.from({ length: count }, (_, index) => ({
        ...defaultWidget("costPerDelivery"),
        widgetId: `cost-${String(index)}`,
      })),
      last,
    ].map((widget, order) => ({
      ...widget,
      layout: { order, span: 1, hidden: false },
    }));

  it.each([
    { split: "another request", count: 11, asked: [12, 1] },
    { split: "the same request", count: 10, asked: [12] },
  ])(
    "says a figure failed when the line under it did, in $split, and asks once for each",
    async ({ count, asked }) => {
      let failing = true;
      const metrics = vi.fn(metricsAnswer);
      const { user } = await renderTab(
        after(count, defaultWidget("iterations")),
        {
          "host.factory.metrics": (request) => {
            const answer = metrics(request);
            const holdsTheLine = request.queries.some(
              (query) => query.metric === "work.iteratedItems",
            );
            if (failing && holdsTheLine) throw new Error("no answer");
            return answer;
          },
        },
      );
      const chart = within(screen.getByTestId("factory-widget-iterations"));
      const retry = await chart.findByRole("button", { name: "Try again" });
      failing = false;
      metrics.mockClear();

      await user.click(retry);

      await chart.findByText("Across 4 work items");
      expect(
        metrics.mock.calls.map(([request]) => request.queries.length),
      ).toEqual(asked);
    },
  );

  it("draws a chart over the days its own request answered for", async () => {
    const DAY_MS = 86_400_000;
    await renderTab(after(12, defaultWidget("firstDeliveries")), {
      "host.factory.metrics": (request) => {
        const answer = metricsAnswer(request);
        if (request.queries.length === 1) return answer;
        // The first request was answered the day before.
        const { startAtInclusive, endAtExclusive } = answer.window;
        return {
          ...answer,
          window: {
            ...answer.window,
            startAtInclusive: startAtInclusive - DAY_MS,
            endAtExclusive: endAtExclusive - DAY_MS,
          },
        };
      },
    });
    await within(screen.getByTestId("factory-widget-cost-0")).findByTestId(
      "factory-stat-value",
    );
    const chart = within(screen.getByTestId("factory-widget-firstDeliveries"));

    const days = await chart.findAllByRole("rowheader");

    expect(days.at(-1)?.textContent).toBe("Dec 21");
  });
});

describe("recent work", () => {
  it("opens an item's history from its row", async () => {
    const { user } = await renderTab([RECENT_WORK], {});
    const title = "Canvas comments stay fast as they build up";

    await user.click(await screen.findByRole("button", { name: title }));

    expect(
      await screen.findByRole("region", { name: `History of ${title}` }),
    ).toBeDefined();
  });

  it.each([
    { url: "https://github.com/o/r/pull/12", opens: 1 },
    { url: "javascript:alert(1)", opens: 0 },
  ])("offers $opens ways to open the result $url", async ({ url, opens }) => {
    const item = workItemFixture({
      itemId: "linked",
      title: "Has a result",
      kind: "pull_request",
      result: { type: "url", url },
    });
    const { user } = await renderTab([RECENT_WORK], {
      "host.work.items.list": (request) => ({
        ...workItemsAnswer(request),
        items: [item],
      }),
      "host.work.items.read": () => ({
        item,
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
            ref: null,
          },
        ],
        historyTotal: 1,
        reports: [],
      }),
    });

    await user.click(
      await screen.findByRole("button", { name: "Has a result" }),
    );
    const history = await screen.findByRole("region", {
      name: "History of Has a result",
    });
    await within(history).findByTestId("factory-work-item-step");

    expect(
      within(history).queryAllByRole("button", { name: "Open pull request" }),
    ).toHaveLength(opens);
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

  it.each([
    { says: "in a period all below zero", values: [-3, -5, null, -2] },
    { says: "beside a day above zero", values: [4, -5, null, 2] },
  ])("draws a day below zero $says", async ({ values }) => {
    await renderTab([SERIES], {
      "host.factory.metrics.custom": (request) => ({
        ...answer(0)(request),
        definition: customDefinition({ kind: "gauge", target: null }),
        points: values.map((value, dayIndex) => ({
          dayIndex,
          value,
          samples: value === null ? 0 : 1,
          denominator: null,
        })),
      }),
    });
    await screen.findByTestId("dashboard-chart-table");

    expect(await drawnBars()).toEqual([0, 1, 3]);
  });

  it("shows the definition it is pinned to under About", async () => {
    const { user } = await renderTab([STAT], {
      "host.factory.metrics.custom": answer(12.5),
    });

    await user.click(await screen.findByRole("button", { name: "About" }));

    const about = screen.getByRole("region", { name: "About tickets" });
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
      methods: DASHBOARD_METHODS.filter(
        (method) => method !== "host.factory.metrics.custom",
      ),
      overrides: { "host.factory.metrics.custom": custom },
    });

    await screen.findByTestId("factory-stat-value");
    expect(screen.queryByTestId("factory-widget-ticketsStat")).toBeNull();
    expect(custom).not.toHaveBeenCalled();
  });
});

describe("a label filter", () => {
  type MetricsRequest = RequestOfMethod<
    HostRpcRegistry,
    "host.factory.metrics"
  >;
  const SANDBOXES = [{ key: "area", value: "sandboxes" }];

  async function filterBySandboxes(user: UserEvent): Promise<void> {
    await user.click(screen.getByTestId("dashboard-menu"));
    await user.click(screen.getByRole("menuitem", { name: "Filter by label" }));
    await user.type(
      screen.getByRole("textbox", { name: "Filter work by label" }),
      "area=sandboxes{Enter}",
    );
  }

  /** The labels sent with each query of `metric`, in the order asked. */
  const labelsSent = (
    calls: readonly (readonly [MetricsRequest, ...unknown[]])[],
    metric: string,
  ) =>
    calls.flatMap(([request]) =>
      request.queries
        .filter((query) => query.metric === metric)
        .map((query) => query.filters.labels),
    );

  it("narrows deliveries and the work list, and leaves messages whole", async () => {
    const metrics = vi.fn(metricsAnswer);
    const items = vi.fn(workItemsAnswer);
    const { user } = await renderTab(
      [
        defaultWidget("headlineDeliveries"),
        defaultWidget("messages"),
        RECENT_WORK,
      ],
      { "host.factory.metrics": metrics, "host.work.items.list": items },
    );
    await waitFor(() => expect(items).toHaveBeenCalled());
    await screen.findByTestId("factory-stat-value");
    // The count, and the kinds under it.
    expect(labelsSent(metrics.mock.calls, "work.firstDeliveries")).toEqual([
      null,
      null,
    ]);

    await filterBySandboxes(user);

    await waitFor(() =>
      expect(
        labelsSent(metrics.mock.calls, "work.firstDeliveries").at(-1),
      ).toEqual(SANDBOXES),
    );
    await waitFor(() =>
      expect(items.mock.lastCall?.[0]).toMatchObject({ labels: SANDBOXES }),
    );
    const messages = labelsSent(metrics.mock.calls, "messages.received");
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.filter((labels) => labels !== null)).toEqual([]);
  });

  it("puts no cost per delivery beside it, and asks for none", async () => {
    const metrics = vi.fn(metricsAnswer);
    const usage = vi.fn(usageAnswer);
    const { user } = await renderTab(
      [defaultWidget("headlineDeliveries"), defaultWidget("costPerDelivery")],
      { "host.factory.metrics": metrics, "host.usage.summary": usage },
    );
    const cost = screen.getByTestId("factory-widget-costPerDelivery");
    await within(cost).findByTestId("factory-stat-value");
    const asked = metrics.mock.calls.length;

    await filterBySandboxes(user);

    expect(
      await within(cost).findByText("Not available by label"),
    ).toBeDefined();
    await waitFor(() => expect(metrics).toHaveBeenCalledTimes(asked + 1));
    expect(
      metrics.mock.lastCall?.[0].queries.map((query) => [
        query.metric,
        query.per,
      ]),
    ).toEqual([
      ["work.firstDeliveries", null],
      ["work.firstDeliveries", null],
    ]);
    expect(usage).not.toHaveBeenCalled();
  });

  it("does not reach a metric agents report, which says so", async () => {
    const metrics = vi.fn(metricsAnswer);
    const custom = vi.fn(
      (
        request: RequestOfMethod<
          HostRpcRegistry,
          "host.factory.metrics.custom"
        >,
      ): ResponseOfMethod<HostRpcRegistry, "host.factory.metrics.custom"> => ({
        definition: customDefinition({}),
        lastObservedAt: null,
        lagging: false,
        window: windowOf(request.windowDays),
        points: [{ dayIndex: 0, value: 12.5, samples: 4, denominator: null }],
      }),
    );
    const { user } = await renderTab(
      [defaultWidget("headlineDeliveries"), customWidget({})],
      {
        "host.factory.metrics": metrics,
        "host.factory.metrics.custom": custom,
      },
    );
    const tickets = screen.getByTestId("factory-widget-ticketsStat");
    await within(tickets).findByText("12.5 min");
    const ignored =
      /Work label filters don't apply to custom metrics|Not available by label/;
    expect(within(tickets).queryByText(ignored)).toBeNull();

    await filterBySandboxes(user);

    expect(await within(tickets).findByText(ignored)).toBeDefined();
    await waitFor(() =>
      expect(
        labelsSent(metrics.mock.calls, "work.firstDeliveries").at(-1),
      ).toEqual(SANDBOXES),
    );
    expect(custom).toHaveBeenCalledTimes(1);
  });
});
