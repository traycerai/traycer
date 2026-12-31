import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostFactoryMetricsRequest } from "@traycer/protocol/host/factory-dashboard";
import {
  agentsAnswer,
  DASHBOARD_NOW,
  metricsAnswer,
  usageAnswer,
  windowOf,
  workItemsAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  builtInTab,
  DASHBOARD_METHODS,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  agentRow,
  canvasTiles,
  card,
  figure,
  openDashboard,
  summaries,
} from "@/components/factory-dashboard/__tests__/dashboard-page";
import { deliveredItem, listOver } from "./work-answers";
import { resetTaskDashboard } from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import {
  EpicUsageLabelledButton,
  EpicUsageMenuItem,
  TaskDashboardAction,
} from "@/components/epic-canvas/panels/epic-usage-entry-point";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

afterEach(resetTaskDashboard);

describe("a figure that is not known", () => {
  it("is left out or dashed where work is not counted, not zero", async () => {
    const { user } = await openDashboard({
      overrides: {
        "host.work.items.list": (request) => ({
          ...workItemsAnswer(request),
          counts: null,
        }),
      },
    });
    await summaries();
    expect(within(card("workSummary")).queryByText(/revised/)).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Work" }));

    await waitFor(() => expect(figure("revised")).toBe("—"));
    expect(figure("openDefects")).toBe("—");
  });

  it("is a dash for an agent's cost, never $0", async () => {
    await openDashboard({
      overrides: {
        "host.work.agents": (request) => {
          const answer = agentsAnswer(request);
          return {
            ...answer,
            rows: answer.rows.map((row) => ({ ...row, costUsd: null })),
          };
        },
      },
    });
    await screen.findByTestId("dashboard-agents");

    const row = within(agentRow("agent-boot"));
    expect(
      row.getAllByText("No cost to show for this period").length,
    ).toBeGreaterThan(0);
    expect(row.queryByText(/\$0/)).toBeNull();
  });
});

describe("a tab's states", () => {
  it("keeps the other charts when one fails, and asks again for that one only", async () => {
    let failing = true;
    const metrics = vi.fn(metricsAnswer);
    const usage = vi.fn(usageAnswer);
    const { user } = await openDashboard({
      overrides: {
        "host.factory.metrics": (request) => {
          const answer = metrics(request);
          if (failing) throw new Error("the figures did not arrive");
          return answer;
        },
        "host.usage.summary": usage,
      },
    });
    await within(card("usageSummary")).findByText("$328.76*");
    const retry = await within(card("workSummary")).findByRole("button", {
      name: "Try again",
    });
    await within(card("usageSummary")).findByText("$241.10* the week before");
    const usageAsked = usage.mock.calls.length;

    failing = false;
    await user.click(retry);

    await within(card("workSummary")).findByText("14 delivered");
    expect(usage).toHaveBeenCalledTimes(usageAsked);
  });

  it("asks again for all the work card shows", async () => {
    let failing = true;
    const { user } = await openDashboard({
      overrides: {
        "host.factory.metrics": (request) => {
          if (failing && request.windowDays === 14)
            throw new Error("the week before did not arrive");
          return metricsAnswer(request);
        },
        "host.work.items.list": (request) => {
          if (failing) throw new Error("the work items did not arrive");
          return workItemsAnswer(request);
        },
      },
    });
    const work = within(card("workSummary"));
    const retry = await work.findByRole("button", { name: "Try again" });

    failing = false;
    await user.click(retry);

    await work.findByText("14 delivered");
    await work.findByText("4 revised");
    await work.findByText("9 the week before");
  });

  it("says a new task has delivered nothing yet", async () => {
    await openDashboard({
      taskCreatedAt: DASHBOARD_NOW - 3_600_000,
      overrides: {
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
      },
    });

    expect(await screen.findByText("Nothing delivered yet")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Open Work" })).toBeNull();
  });

  function openOverviewWithWork(count: number, state: "open_defect" | null) {
    const overview = builtInTab("overview");
    return openDashboard({
      tabs: [
        {
          ...overview,
          effective: overview.effective.map((widget) =>
            widget.source === "items"
              ? { ...widget, query: { ...widget.query, state, limit: 10 } }
              : widget,
          ),
        },
      ],
      taskCreatedAt: DASHBOARD_NOW - 3_600_000,
      overrides: {
        "host.work.items.list": (request) =>
          listOver(
            Array.from({ length: count }, (_, index) =>
              deliveredItem(String(index), 0, {}),
            ),
            request,
          ),
      },
    });
  }

  it("keeps a filtered Overview table visible when no work matches", async () => {
    await openOverviewWithWork(7, "open_defect");
    expect(
      await screen.findByText("No work matches these filters."),
    ).toBeDefined();
  });

  it("expands Recent work to 50 and folds it back without a Work tab", async () => {
    const { user } = await openOverviewWithWork(70, null);
    const rows = () => screen.getAllByTestId("factory-recent-work-row");
    const more = await screen.findByRole("button", { name: "Show up to 50" });
    expect(rows()).toHaveLength(10);
    await user.click(more);
    await waitFor(() => expect(rows()).toHaveLength(50));
    await user.click(screen.getByRole("button", { name: "Show less" }));
    await waitFor(() => expect(rows()).toHaveLength(10));
  });

  it("says an agent's own work list has no work yet", async () => {
    const recent = builtInTab("overview").effective.find(
      (widget) => widget.widgetId === "recentWork",
    );
    if (recent === undefined) throw new Error("Overview has no work list");
    await openDashboard({
      tabs: [ownTab("own", "Customers", [recent])],
      taskCreatedAt: DASHBOARD_NOW - 3_600_000,
      overrides: {
        "host.work.items.list": (request) => ({
          ...workItemsAnswer(request),
          items: [],
        }),
      },
    });

    const list = await screen.findByTestId("factory-widget-recentWork");
    expect(await within(list).findByText("No work yet.")).toBeDefined();
    expect(within(list).getByText("Recent work")).toBeDefined();
  });

  it("asks an agent for charts from an empty tab", async () => {
    const { user } = await openDashboard({
      tabs: [ownTab("empty", "Customers", [])],
    });

    await user.click(
      screen.getByRole("button", { name: "Ask an agent to add charts" }),
    );

    expect(
      await screen.findByRole("textbox", { name: "What should change" }),
    ).toBeDefined();
  });

  it("notes counts that are behind", async () => {
    await openDashboard({
      surface: { kind: "dialog", initialTabId: "work" },
      overrides: {
        "host.factory.metrics": (request) => {
          const answer = metricsAnswer(request);
          return {
            ...answer,
            results: answer.results.map((result) =>
              result.status === "ok"
                ? {
                    ...result,
                    freshness: { ingestedThroughAt: null, lagging: true },
                  }
                : result,
            ),
          };
        },
      },
    });

    expect(
      (await screen.findByTestId("factory-dashboard-lagging")).textContent,
    ).toBe("Counts are catching up.");
  });

  it.each(["overview", "work"])(
    "reads counts that are behind on %s again after 30 seconds",
    async (initialTabId) => {
      const { promise: answering, resolve: answer } =
        Promise.withResolvers<void>();
      let lagging = true;
      const metrics = vi.fn(async (request: HostFactoryMetricsRequest) => {
        await answering;
        const answered = metricsAnswer(request);
        return {
          ...answered,
          results: answered.results.map((result) =>
            result.status === "ok"
              ? {
                  ...result,
                  freshness: {
                    ingestedThroughAt: lagging ? null : DASHBOARD_NOW,
                    lagging,
                  },
                }
              : result,
          ),
        };
      });
      await openDashboard({
        surface: { kind: "dialog", initialTabId },
        overrides: { "host.factory.metrics": metrics },
      });
      // The re-read's interval is started once the first answer is in.
      vi.useFakeTimers({
        toFake: ["Date", "setInterval", "clearInterval"],
        now: DASHBOARD_NOW,
      });
      answer();
      await screen.findByText("Counts are catching up.");
      const asked = metrics.mock.calls.length;
      lagging = false;

      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });

      await waitFor(() =>
        expect(screen.queryByText("Counts are catching up.")).toBeNull(),
      );
      expect(metrics.mock.calls.length).toBeGreaterThan(asked);
    },
  );
});

describe("an older computer", () => {
  const without = (method: (typeof DASHBOARD_METHODS)[number]) =>
    DASHBOARD_METHODS.filter((entry) => entry !== method);

  it("offers no change to the tabs it cannot save", async () => {
    const { user } = await openDashboard({ methods: "released" });
    await summaries();

    expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();
    await user.click(screen.getByTestId("dashboard-menu"));
    expect(screen.queryByRole("menuitem", { name: /tab/i })).toBeNull();
    expect(
      screen.getByRole("menuitem", { name: "Account usage" }),
    ).toBeDefined();
  });

  it("lists agents with tokens and cost alone, from usage, with no error", async () => {
    const agents = vi.fn(agentsAnswer);
    await openDashboard({
      methods: without("host.work.agents"),
      overrides: { "host.work.agents": agents },
    });

    const list = await screen.findByTestId("dashboard-agents");

    expect(
      within(list)
        .getAllByRole("columnheader")
        .map((header) => header.textContent),
    ).toEqual(["Agent", "Tokens", "Est. model cost"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(agents).not.toHaveBeenCalled();
  });
});

describe("ways into the dashboard", () => {
  it.each([
    {
      computer: "with a dashboard",
      methods: DASHBOARD_METHODS,
      way: "Dashboard",
    },
    {
      computer: "with usage alone",
      methods: DASHBOARD_METHODS.filter((it) => it !== "host.factory.metrics"),
      way: "Usage",
    },
  ])(
    "is one, in the menu and on the card, on a computer $computer",
    async ({ methods, way }) => {
      await openDashboard({
        methods,
        surface: {
          kind: "elements",
          elements: (
            <>
              <DropdownMenu open modal={false}>
                <DropdownMenuContent>
                  <TaskDashboardAction
                    surface="menu"
                    onSelect={() => undefined}
                  />
                  <EpicUsageMenuItem onSelect={() => undefined} />
                </DropdownMenuContent>
              </DropdownMenu>
              <TaskDashboardAction surface="card" onSelect={() => undefined} />
              <EpicUsageLabelledButton onSelect={() => undefined} />
            </>
          ),
        },
      });

      const names = (role: "menuitem" | "button") =>
        screen.queryAllByRole(role).map((entry) => entry.textContent);
      await waitFor(() => expect(names("menuitem")).toEqual([way]));
      expect(names("button")).toEqual([way]);
    },
  );

  it("opens a tile saved without a tab on the first one", async () => {
    await openDashboard({ surface: { kind: "tile", dashboardTabId: null } });

    expect(screen.getByRole("tab", { selected: true }).textContent).toContain(
      "Overview",
    );
  });

  it("brings the task's open tile forward, on the tab being read", async () => {
    const { user, viewTabId } = await openDashboard({});
    // The dialog stays up here, over the tile the canvas draws behind it.
    const dialog = within(screen.getByTestId("task-dashboard-dialog"));
    const openInPanel = (): Promise<void> =>
      user.click(dialog.getByRole("button", { name: "Open in panel" }));
    await openInPanel();
    // A chat opened since covers the tile.
    await user.click(
      within(dialog.getByTestId("dashboard-agent-row-agent-boot")).getByRole(
        "button",
        { name: "Boot time" },
      ),
    );
    expect(canvasTiles(viewTabId).active).toMatchObject([{ type: "chat" }]);
    await user.click(dialog.getByRole("tab", { name: "Usage" }));

    await openInPanel();

    expect(canvasTiles(viewTabId).active).toMatchObject([
      { type: "dashboard", dashboardTabId: "usage" },
    ]);
    expect(
      canvasTiles(viewTabId).tiles.filter((tile) => tile.type === "dashboard"),
    ).toHaveLength(1);
  });
});
