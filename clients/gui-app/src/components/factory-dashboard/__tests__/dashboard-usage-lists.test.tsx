import {
  agentRow,
  agentsWidget,
  charge,
  chat,
  dashboardTab,
  EPIC_ID,
  figure,
  host,
  openDashboard,
  sandboxesWidget,
  serve,
  widget,
} from "@/components/factory-dashboard/__tests__/dashboard-usage-setup";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { TaskDashboardTile } from "@/components/factory-dashboard/task-dashboard-dialog";
import type { HostRpcRegistry } from "@/lib/host";
import { useSandboxUsageNavigation } from "@/stores/sandboxes/sandbox-usage-navigation";
import { makeDashboardTileRef } from "@/stores/epics/canvas/tile-schema/dashboard-tile";

const tile = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => tile.client,
}));

vi.mock(
  import("@/components/epic-canvas/hooks/use-tab-host-id"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useTabHostId: () => mockLocalHostEntry.hostId,
  }),
);

const AGENT_LIST = agentsWidget(
  { columns: ["turns", "tokens", "cost"], sortBy: "cost", limit: 10 },
  0,
);

const TWELVE = [3, 11, 7, 1, 12, 5, 9, 2, 10, 4, 8, 6];

async function agentRowNamed(agentId: string): Promise<HTMLElement> {
  return screen.findByTestId(`dashboard-agent-row-${agentId}`);
}

function cells(row: HTMLElement): ReadonlyArray<string | null> {
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

function sandboxRows(): ReadonlyArray<string | null> {
  return screen
    .queryAllByTestId(/^dashboard-sandbox-row-/)
    .map((row) => within(row).getByRole("button").textContent);
}

/** The row's own button, which opens that sandbox's charge. */
async function sandboxButton(name: string): Promise<HTMLElement> {
  return screen.findByRole("button", { name });
}

describe("an agent's cost", () => {
  it("opens that agent's own usage, turn by turn", async () => {
    const user = userEvent.setup();
    host.chats = [chat("chat-a", "Planner", undefined)];
    host.agents = [agentRow("chat-a", { costUsd: 4 })];
    host.tabs = [dashboardTab("usage", [AGENT_LIST])];
    const { usage } = openDashboard();
    const row = await agentRowNamed("chat-a");
    await within(row).findByText("Planner");

    await user.click(
      within(row).getAllByRole("button", {
        name: "$4.00*, usage per turn",
      })[0],
    );

    const dialog = await screen.findByTestId("chat-usage-dialog");
    expect(within(dialog).getByText("Usage — Planner")).toBeDefined();
    await user.click(
      await within(dialog).findByRole("button", { name: "Show 1 turn" }),
    );
    expect(within(dialog).getByTestId("usage-turn-drilldown")).toBeDefined();
    expect(usage.mock.calls.map(([request]) => request.chatId)).toContain(
      "chat-a",
    );
  });

  it("is a dash, with nothing to press, where the period has no cost to show", async () => {
    host.agents = [
      agentRow("chat-unread", {
        turns: 0,
        tokens: 0,
        costUsd: null,
        costByDay: null,
      }),
      agentRow("chat-unpriced", { turns: 2, tokens: 100, costUsd: 0 }),
    ];
    host.tabs = [dashboardTab("usage", [AGENT_LIST])];
    openDashboard();

    const unread = await agentRowNamed("chat-unread");
    // Turns, tokens, cost, and the cost again where the columns do not fit.
    expect(cells(unread)).toEqual([
      "—Not known",
      "—Not known",
      "—No cost to show for this period",
      "—No cost to show for this period",
    ]);
    expect(within(unread).queryByRole("button")).toBeNull();
    // Usage no price was found for is not free, and is still the agent's to open.
    const unpriced = await agentRowNamed("chat-unpriced");
    expect(cells(unpriced)).toEqual([
      "2",
      "100",
      "—No cost to show for this period, usage per turn",
      "—No cost to show for this period, usage per turn",
    ]);
  });
});

describe("threads in an agents list", () => {
  it.each([
    { otherBot: "bot-b", names: ["Alpha ›", "Beta ›", null] },
    { otherBot: "bot-a", names: [null, null, null] },
  ])(
    "carry their bot's name only across two bots ($otherBot)",
    async ({ otherBot, names }) => {
      host.chats = [
        chat("bot-a", "Alpha", undefined),
        chat("bot-b", "Beta", undefined),
        chat("thread-1", "Login", "bot-a"),
        chat("thread-2", "Signup", otherBot),
        // Its record names no bot.
        chat("thread-3", "Search", undefined),
      ];
      host.agents = [
        agentRow("thread-1", { kind: "thread", costUsd: 2 }),
        agentRow("thread-2", { kind: "thread", costUsd: 1 }),
        agentRow("thread-3", { kind: "thread", costUsd: 0.5 }),
      ];
      host.tabs = [dashboardTab("usage", [AGENT_LIST])];
      openDashboard();
      await screen.findByText("Login");

      const botName = async (agentId: string) =>
        within(await agentRowNamed(agentId)).queryByText(/›$/)?.textContent ??
        null;

      expect([
        await botName("thread-1"),
        await botName("thread-2"),
        await botName("thread-3"),
      ]).toEqual(names);
    },
  );
});

describe("a task's sandboxes", () => {
  it.each([10, 5])(
    "lists them %d at a time under the total of all, apart from model cost",
    async (limit) => {
      const user = userEvent.setup();
      charge(TWELVE);
      host.tabs = [
        dashboardTab("usage", [
          figure("usage.cost", 0),
          sandboxesWidget(
            { visualization: "stat", query: { sortBy: "charge", limit } },
            1,
          ),
        ]),
      ];
      openDashboard();
      const toggle = await screen.findByTestId("dashboard-sandboxes-toggle");
      await waitFor(() => expect(toggle.textContent).toContain("$78.00"));
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(
        screen.getByTestId("dashboard-sandbox-list").closest("[hidden]"),
      ).not.toBeNull();
      expect(
        within(await widget("cost")).getByTestId("factory-stat-value")
          .textContent,
      ).toBe("$4.00*");

      await user.click(toggle);

      const largest = (count: number) =>
        Array.from({ length: count }, (_, at) => `Box ${String(12 - at)}`);
      expect(
        screen.getByTestId("dashboard-sandbox-list").closest("[hidden]"),
      ).toBeNull();
      expect(sandboxRows()).toEqual(largest(limit));

      await user.click(screen.getByTestId("dashboard-sandboxes-more"));

      await waitFor(() => {
        expect(sandboxRows()).toEqual(largest(Math.min(12, limit * 2)));
      });
      expect(toggle.textContent).toContain("$78.00");
    },
  );

  it("are one amount on Overview, apart from its model cost", async () => {
    charge([2, 7]);
    host.tabs = [
      dashboardTab("overview", [
        {
          widgetId: "usageSummary",
          title: null,
          source: "summary",
          query: { of: "usage" },
          visualization: "stat",
          layout: { order: 0, span: 4, hidden: false },
        },
      ]),
    ];
    openDashboard();

    const line = await screen.findByTestId("dashboard-summary-sandboxes");
    expect(line.textContent).toBe("Sandboxes $9.00, charged separately");
  });

  it("say nothing was charged in a table, and draw no line", async () => {
    const query = { sortBy: "charge" as const, limit: 10 };
    host.tabs = [
      dashboardTab("usage", [
        {
          ...sandboxesWidget({ visualization: "stat", query }, 0),
          widgetId: "line",
        },
        sandboxesWidget({ visualization: "table", query }, 1),
      ]),
    ];
    openDashboard();

    await within(await widget("sandboxes")).findByText(
      "No sandbox charges in this period.",
    );
    expect(screen.queryByTestId("factory-widget-line")).toBeNull();
  });

  it.each([
    { tabId: "usage", visualization: "stat" as const },
    { tabId: "mine", visualization: "table" as const },
  ])(
    "open a row's charge in place of the $tabId tab, and Back returns to the row",
    async ({ tabId, visualization }) => {
      const user = userEvent.setup();
      charge([2, 7]);
      host.tabs = [
        dashboardTab(tabId, [
          sandboxesWidget(
            { visualization, query: { sortBy: "charge", limit: 10 } },
            0,
          ),
        ]),
      ];
      openDashboard();
      await sandboxButton("Box 2").catch(async () => {
        await user.click(screen.getByTestId("dashboard-sandboxes-toggle"));
      });

      await user.click(await sandboxButton("Box 2"));

      await screen.findByTestId("dashboard-sandbox-detail");
      expect(
        screen.getByTestId("dashboard-tab").closest("[hidden]"),
      ).not.toBeNull();

      await user.click(screen.getByTestId("dashboard-sandbox-back"));

      expect(screen.queryByTestId("dashboard-sandbox-detail")).toBeNull();
      expect(document.activeElement).toBe(await sandboxButton("Box 2"));
    },
  );

  it("open in the dashboard tile on an agent's own tab, which claims the request", async () => {
    const user = userEvent.setup();
    charge([2, 7]);
    host.tabs = [
      dashboardTab("mine", [
        sandboxesWidget(
          { visualization: "table", query: { sortBy: "charge", limit: 10 } },
          0,
        ),
      ]),
    ];
    const world = serve();
    tile.client = world.client;
    render(
      createElement(TaskDashboardTile, {
        node: makeDashboardTileRef({
          epicId: EPIC_ID,
          hostId: mockLocalHostEntry.hostId,
          dashboardTabId: "mine",
        }),
        epicId: EPIC_ID,
        viewTabId: "view-tab",
      }),
      { wrapper: world.wrapper },
    );
    const row = await sandboxButton("Box 7");
    expect(
      useSandboxUsageNavigation.getState().openMenuDialogCounts[EPIC_ID],
    ).toBe(1);

    await user.click(row);

    await screen.findByTestId("dashboard-sandbox-detail");
    expect(screen.getByTestId("task-dashboard-tile")).toBeDefined();
  });
});
