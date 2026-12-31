import {
  agentRow,
  agentsWidget,
  charge,
  host,
  openDashboard,
  sandboxesWidget,
  serve,
  standardWidget,
  tabOf,
  widget,
} from "@/components/factory-dashboard/__tests__/dashboard-usage-setup";
import { mocks } from "@/components/epic-canvas/panels/__tests__/epic-usage-dialog-harness";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import { DASHBOARD_EPIC_ID } from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import { DASHBOARD_HOST_ID } from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import { setWorkingAgents } from "@/components/factory-dashboard/__tests__/work-dashboard-harness";
import { TaskDashboardTile } from "@/components/factory-dashboard/task-dashboard-dialog";
import type { HostRpcRegistry } from "@/lib/host";
import {
  markCounts,
  mascotMarkup,
  NO_MARK,
  OWN_LOOK,
  THREAD_MARK,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { previewOf } from "@/lib/factory-dashboard/__tests__/dashboard-preview-cases";
import { useSandboxUsageNavigation } from "@/stores/sandboxes/sandbox-usage-navigation";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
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
    useTabHostId: () => DASHBOARD_HOST_ID,
  }),
);

const SHEET = "robots.avatars-4x2.png";

// Only the dashboard's own task holds the sheet.
vi.mock(
  import("@/components/task-bots/use-task-sprite-sheet-source"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useTaskSpriteSheet: (taskId: string | null, fileName: string) =>
      taskId === DASHBOARD_EPIC_ID && fileName === SHEET
        ? { columns: 4, rows: 2, url: "blob:robots" }
        : null,
  }),
);

const AGENT_LIST = agentsWidget(
  { columns: ["turns", "tokens", "cost"], sortBy: "cost", limit: 10 },
  0,
);

const SANDBOX_TABLE = sandboxesWidget(
  { visualization: "table", query: { sortBy: "charge", limit: 10 } },
  0,
);

const TWELVE = [3, 11, 7, 1, 12, 5, 9, 2, 10, 4, 8, 6];

async function agentRowNamed(agentId: string): Promise<HTMLElement> {
  return screen.findByTestId(`dashboard-agent-row-${agentId}`);
}

/** The plain agent glyphs inside `root`. */
function glyphs(root: HTMLElement): number {
  return root.querySelectorAll("svg.lucide-bot").length;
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

describe("an agent's row", () => {
  it.each([
    { columns: ["turns", "cost"] as const, way: "$61.20*, usage per turn" },
    { columns: ["delivered"] as const, way: "Usage per turn" },
    { columns: ["turns", "costByDay"] as const, way: "Usage per turn" },
  ])(
    "opens that agent's own usage, turn by turn, with $columns",
    async ({ columns, way }) => {
      const user = userEvent.setup();
      const { usage } = openDashboard([
        tabOf("usage", [
          agentsWidget({ columns: [...columns], sortBy: "cost", limit: 10 }, 0),
        ]),
      ]);
      const row = await agentRowNamed("agent-canvas");
      await within(row).findByText("Canvas comments");

      await user.click(within(row).getAllByRole("button", { name: way })[0]);

      const dialog = await screen.findByTestId("chat-usage-dialog");
      expect(within(dialog).getByText("Usage — Canvas comments")).toBeDefined();
      // A turn a day in each harness, over the task's hundred days.
      await user.click(
        await within(dialog).findByRole("button", { name: "Show 200 turns" }),
      );
      expect(within(dialog).getByTestId("usage-turn-drilldown")).toBeDefined();
      expect(usage.mock.calls.map(([request]) => request.chatId)).toContain(
        "agent-canvas",
      );
    },
  );

  it.each([
    { workerCount: 0, says: null },
    { workerCount: 1, says: "Its worker's usage is not included." },
    { workerCount: 4, says: "Its workers' usage is not included." },
  ])(
    "with $workerCount workers opens a dialog that says $says",
    async ({ workerCount, says }) => {
      const user = userEvent.setup();
      host.agents = [agentRow("agent-canvas", { workerCount })];
      openDashboard([tabOf("usage", [AGENT_LIST])]);
      const row = await agentRowNamed("agent-canvas");

      await user.click(
        within(row).getAllByRole("button", { name: /usage per turn/ })[0],
      );

      const dialog = await screen.findByTestId("chat-usage-dialog");
      expect(dialog.textContent).toContain("full history.");
      expect(
        within(dialog).queryByText(/not included/)?.textContent ?? null,
      ).toBe(
        says === null
          ? null
          : `Cost and token usage for this bot's full history. ${says}`,
      );
    },
  );

  it("names its day bars as weeks once they are weeks", async () => {
    const user = userEvent.setup();
    openDashboard([
      tabOf("usage", [
        agentsWidget({ columns: ["costByDay"], sortBy: "cost", limit: 1 }, 0),
      ]),
    ]);
    const bars = async () =>
      within(await widget("agents")).findByRole("img", {
        name: /cost the most/,
      });
    const heading = async () =>
      within(await widget("agents")).getAllByRole("columnheader")[1]
        .textContent;
    expect((await bars()).getAttribute("aria-label")).toMatch(/^Dec \d+ cost/);
    expect(await heading()).toBe("Cost per day");

    await user.click(screen.getByTestId("dashboard-period"));
    await user.click(screen.getByRole("menuitemradio", { name: "Whole task" }));

    await waitFor(async () => {
      expect((await bars()).getAttribute("aria-label")).toMatch(/^Week of /);
    });
    expect(await heading()).toBe("Cost per week");
  });
});

describe("an agent's cost", () => {
  it("is a dash, with nothing to press, where the period has no cost to show", async () => {
    host.agents = [
      agentRow("agent-canvas", {
        turns: 0,
        tokens: 0,
        costUsd: null,
        costByDay: null,
      }),
      agentRow("agent-settings", { turns: 2, tokens: 100, costUsd: 0 }),
    ];
    openDashboard([tabOf("usage", [AGENT_LIST])]);

    const unread = await agentRowNamed("agent-canvas");
    // Turns, tokens, cost, and the cost again where the columns do not fit.
    expect(cells(unread)).toEqual([
      "—Not known",
      "—Not known",
      "—No cost to show for this period",
      "—No cost to show for this period",
    ]);
    expect(
      within(unread).queryByRole("button", { name: /usage per turn/ }),
    ).toBeNull();
    // Usage no price was found for is not free, and is still the agent's to open.
    const unpriced = await agentRowNamed("agent-settings");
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
    {
      otherBot: "agent-settings",
      names: ["Canvas comments ›", "Sandbox settings ›", null],
    },
    { otherBot: "agent-canvas", names: [null, null, null] },
  ])(
    "carry their bot's name only across two bots ($otherBot)",
    async ({ otherBot, names }) => {
      // The record of agent-notes names no bot.
      host.chatOf = {
        "agent-boot": { threadOf: "agent-canvas" },
        "agent-reviews": { threadOf: otherBot },
      };
      host.agents = ["agent-boot", "agent-reviews", "agent-notes"].map(
        (agentId) => agentRow(agentId, { kind: "thread" }),
      );
      openDashboard([tabOf("usage", [AGENT_LIST])]);
      await screen.findByText("Boot time");

      const botName = async (agentId: string) =>
        within(await agentRowNamed(agentId)).queryByText("›")?.parentElement
          ?.textContent ?? null;

      expect([
        await botName("agent-boot"),
        await botName("agent-reviews"),
        await botName("agent-notes"),
      ]).toEqual(names);
    },
  );
});

describe("an agent's mark", () => {
  it.each([
    { bot: "a live bot", archivedAt: null },
    { bot: "an archived bot", archivedAt: 1 },
  ])("draws the saved look of $bot", async ({ archivedAt }) => {
    host.chatOf = {
      "agent-canvas": {
        chatKind: "bot",
        appearance: OWN_LOOK,
        archivedAt,
      },
    };
    openDashboard([tabOf("usage", [AGENT_LIST])]);
    const row = await agentRowNamed("agent-canvas");

    const drawn = row.querySelector(
      '[data-testid="bot-mascot-agent-canvas"] svg[data-slot="bot-mascot"]',
    )?.innerHTML;

    expect(drawn).toBe(mascotMarkup("agent-canvas", OWN_LOOK, "xs"));
    expect(drawn).not.toBe(mascotMarkup("agent-canvas", null, "xs"));
  });

  it("draws the sheet icon a bot's look names, from the dashboard's task", async () => {
    host.chatOf = {
      "agent-canvas": {
        chatKind: "bot",
        appearance: { ...OWN_LOOK, sprite: { sheet: SHEET, cell: 5 } },
      },
    };
    openDashboard([tabOf("usage", [AGENT_LIST])]);
    const row = await agentRowNamed("agent-canvas");

    const icon = within(row)
      .getByTestId("bot-mascot-agent-canvas")
      .querySelector<HTMLElement>('[data-slot="bot-sprite"]');

    expect(icon?.style.getPropertyValue("--sprite-image")).toBe(
      'url("blob:robots")',
    );
  });

  it.each([
    { held: "holds", agentId: "agent-boot" },
    { held: "does not hold", agentId: "agent-elsewhere" },
  ])("is the thread mark for a thread the task $held", async ({ agentId }) => {
    host.chatOf = {
      "agent-boot": { chatKind: "thread", threadOf: "agent-canvas" },
    };
    host.agents = [agentRow(agentId, { kind: "thread" })];
    openDashboard([tabOf("usage", [AGENT_LIST])]);

    const row = await agentRowNamed(agentId);

    expect(markCounts(row)).toEqual(THREAD_MARK);
    expect(glyphs(row)).toBe(0);
  });

  it("is the plain agent glyph, with no mascot, for a bot the task does not hold", async () => {
    host.agents = [agentRow("agent-elsewhere", { kind: "bot" })];
    openDashboard([tabOf("usage", [AGENT_LIST])]);

    const row = await agentRowNamed("agent-elsewhere");

    expect(markCounts(row)).toEqual(NO_MARK);
    expect(glyphs(row)).toBe(1);
  });

  it("is not drawn for All agents, beside the bots that have theirs", async () => {
    openDashboard([
      tabOf("usage", [
        agentsWidget({ columns: ["delivered"], sortBy: "cost", limit: 10 }, 0),
      ]),
    ]);
    const bot = await agentRowNamed("agent-canvas");
    const total = screen.getByTestId("dashboard-agents-total");

    expect(markCounts(bot).mascots).toEqual(["bot-mascot-agent-canvas"]);
    expect(markCounts(total)).toEqual(NO_MARK);
    expect(glyphs(total)).toBe(0);
  });

  it("leads the row's first cell, before the name and what the bot is doing", async () => {
    const activity = useAgentActivityStore.getState();
    onTestFinished(() => useAgentActivityStore.setState(activity, true));
    setWorkingAgents(["agent-canvas"], DASHBOARD_EPIC_ID);
    openDashboard([tabOf("usage", [AGENT_LIST])]);
    const row = await agentRowNamed("agent-canvas");
    const cell = within(row).getByRole("rowheader");
    const name = await within(cell).findByText("Canvas comments");

    const mark = within(cell).getByTestId("bot-mascot-agent-canvas");
    const status = within(cell).getByText("Working");

    expect(row.firstElementChild).toBe(cell);
    expect(mark.compareDocumentPosition(name)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(name.compareDocumentPosition(status)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });
});

describe("a task's sandboxes", () => {
  it.each([10, 5])(
    "lists them %d at a time under the total of all, apart from model cost",
    async (limit) => {
      const user = userEvent.setup();
      charge(TWELVE);
      openDashboard([
        tabOf("usage", [
          standardWidget("usage", "modelCost"),
          sandboxesWidget(
            { visualization: "stat", query: { sortBy: "charge", limit } },
            1,
          ),
        ]),
      ]);
      const toggle = await screen.findByTestId("dashboard-sandboxes-toggle");
      await waitFor(() => expect(toggle.textContent).toContain("$78.00"));
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(
        screen.getByTestId("dashboard-sandbox-list").closest("[hidden]"),
      ).not.toBeNull();
      expect(
        within(await widget("modelCost")).getByTestId("factory-stat-value")
          .textContent,
      ).toBe("$328.76*");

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
    openDashboard([
      tabOf("overview", [standardWidget("overview", "usageSummary")]),
    ]);

    const line = await screen.findByTestId("dashboard-summary-sandboxes");
    expect(line.textContent).toBe("Sandboxes $9.00, charged separately");
  });

  /** Sandbox 2's row of the answer, under this name. */
  function labelSandboxTwo(label: string | null): void {
    host.sandboxes = (answer) => ({
      ...answer,
      sandboxes: answer.sandboxes.map((row) =>
        row.sandboxId === "sandbox-2" ? { ...row, label } : row,
      ),
    });
  }

  it.each([
    { label: "Old box", shown: "Old box" },
    { label: null, shown: "Sandbox" },
    { label: "   ", shown: "Sandbox" },
  ])(
    "name a destroyed one $shown in plain text for the label $label",
    async ({ label, shown }) => {
      charge([2, 7]);
      mocks.sandboxRows = mocks.sandboxRows.filter(
        (row) => row.id !== "sandbox-2",
      );
      labelSandboxTwo(label);
      openDashboard([tabOf("usage", [SANDBOX_TABLE])]);

      const row = await screen.findByTestId("dashboard-sandbox-row-sandbox-2");
      expect(within(row).getByText(shown)).toBeDefined();
      expect(within(row).queryByRole("button")).toBeNull();
    },
  );

  it("name a renamed one as it is named now", async () => {
    charge([2, 7]);
    labelSandboxTwo("Earlier name");
    openDashboard([tabOf("usage", [SANDBOX_TABLE])]);

    expect(await sandboxButton("Box 2")).toBeDefined();
    expect(screen.queryByText("Earlier name")).toBeNull();
  });

  it("list what a task with no computers created, and open the one still there", async () => {
    const user = userEvent.setup();
    charge([2, 7]);
    mocks.taskHosts = [];
    mocks.sandboxRows = mocks.sandboxRows
      .filter((row) => row.id === "sandbox-2")
      .map((row) => ({ ...row, createdByTaskId: DASHBOARD_EPIC_ID }));
    host.sandboxes = (answer) => ({
      ...answer,
      sandboxes: answer.sandboxes.map((row) =>
        row.sandboxId === "sandbox-7" ? { ...row, label: "Old box" } : row,
      ),
    });
    openDashboard([tabOf("usage", [SANDBOX_TABLE])]);

    const destroyed = await screen.findByTestId(
      "dashboard-sandbox-row-sandbox-7",
    );
    expect(within(destroyed).getByText("Old box")).toBeDefined();
    expect(within(destroyed).queryByRole("button")).toBeNull();

    await user.click(await sandboxButton("Box 2"));

    expect(await screen.findByTestId("dashboard-sandbox-detail")).toBeDefined();
  });

  it("say nothing was charged in a table, and draw no line", async () => {
    const query = { sortBy: "charge" as const, limit: 10 };
    openDashboard([
      tabOf("usage", [
        {
          ...sandboxesWidget({ visualization: "stat", query }, 0),
          widgetId: "line",
        },
        sandboxesWidget({ visualization: "table", query }, 1),
      ]),
    ]);

    await within(await widget("sandboxes")).findByText(
      "No sandbox charges in this period.",
    );
    expect(screen.queryByTestId("factory-widget-line")).toBeNull();
  });

  it.each([
    {
      name: "their charges could not be read",
      arrange: () => {
        host.sandboxes = () => {
          throw new Error("no answer");
        };
      },
    },
    {
      name: "their charges are not kept here",
      arrange: () => {
        host.sandboxes = (answer) => ({ ...answer, coverage: "unavailable" });
      },
    },
    {
      name: "the task's computers may be out of date",
      arrange: () => {
        mocks.taskHostsStale = true;
      },
    },
    {
      name: "nothing answers for the task's computers",
      arrange: () => {
        mocks.taskHostsResolved = false;
      },
    },
    {
      name: "the list that names them could not be read",
      arrange: () => {
        mocks.sandboxListError = true;
      },
    },
  ])("are unavailable in a table while $name", async ({ arrange }) => {
    arrange();
    openDashboard([tabOf("usage", [SANDBOX_TABLE])]);

    await within(await widget("sandboxes")).findByText(
      "Sandbox usage unavailable.",
    );
  });

  it.each([
    { drawn: "table" as const, open: () => Promise.resolve() },
    {
      drawn: "stat" as const,
      open: async (): Promise<void> =>
        userEvent.click(
          await screen.findByTestId("dashboard-sandboxes-toggle"),
        ),
    },
  ])(
    "are read again as a $drawn once their charges could not be",
    async ({ drawn, open }) => {
      charge([2, 7]);
      host.sandboxes = () => {
        throw new Error("no answer");
      };
      openDashboard([
        tabOf("usage", [
          sandboxesWidget(
            { visualization: drawn, query: { sortBy: "charge", limit: 10 } },
            0,
          ),
        ]),
      ]);
      await open();
      const retry = await screen.findByRole("button", { name: "Try again" });
      host.sandboxes = (answer) => answer;

      await userEvent.click(retry);

      await waitFor(() => expect(sandboxRows()).toHaveLength(2));
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    },
  );

  it("are loading in a table until the list that names them is read", async () => {
    mocks.sandboxListPending = true;
    const { sandboxes } = openDashboard([tabOf("usage", [SANDBOX_TABLE])]);
    await waitFor(() => expect(sandboxes).toHaveBeenCalled());

    expect(
      within(await widget("sandboxes")).getByRole("status", {
        name: "Loading",
      }),
    ).toBeDefined();
  });

  it.each([
    {
      total: "",
      says: "Sandbox usage unavailable.",
      answer: (): never => {
        throw new Error("no answer");
      },
    },
    {
      total: "$9.00",
      says: "Sandbox charges are still catching up.",
      answer: (read: HostSandboxUsageSummaryResponse) => ({
        ...read,
        coverage: "partial" as const,
      }),
    },
  ])(
    'say "$says" on their closed line, and once when it opens',
    async ({ total, says, answer }) => {
      const user = userEvent.setup();
      charge([2, 7]);
      host.sandboxes = answer;
      openDashboard([
        tabOf("usage", [
          sandboxesWidget(
            { visualization: "stat", query: { sortBy: "charge", limit: 10 } },
            0,
          ),
        ]),
      ]);
      const toggle = await screen.findByTestId("dashboard-sandboxes-toggle");

      await within(toggle).findByText(says);
      expect(toggle.textContent.match(/\$[\d.]+/)?.[0] ?? "").toBe(total);

      await user.click(toggle);

      expect(screen.getAllByText(says)).toHaveLength(1);
    },
  );

  it.each([
    { tabId: "usage", visualization: "stat" as const },
    { tabId: "mine", visualization: "table" as const },
  ])(
    "open a row's charge in place of the $tabId tab, and Back returns to the row",
    async ({ tabId, visualization }) => {
      const user = userEvent.setup();
      charge([2, 7]);
      openDashboard([
        tabOf(tabId, [
          sandboxesWidget(
            { visualization, query: { sortBy: "charge", limit: 10 } },
            0,
          ),
        ]),
      ]);
      if (visualization === "stat")
        await user.click(
          await screen.findByTestId("dashboard-sandboxes-toggle"),
        );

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

  it.each([
    {
      on: "an agent's own tab",
      tabs: [tabOf("mine", [SANDBOX_TABLE])],
      adds: [],
    },
    {
      on: "a tab only a preview adds",
      tabs: [tabOf("usage", [AGENT_LIST])],
      adds: [
        {
          op: "addTab" as const,
          tabId: "mine",
          title: "Mine",
          widgets: [SANDBOX_TABLE],
          copyOf: null,
        },
      ],
    },
  ])(
    "open in the dashboard tile on $on, which claims the request",
    async ({ tabs, adds }) => {
      const user = userEvent.setup();
      charge([2, 7]);
      const world = serve(tabs);
      const previews = adds.length === 0 ? [] : [await previewOf(tabs, adds)];
      world.task.change((dashboard) => ({ ...dashboard, previews }));
      tile.client = world.task.client;
      render(
        createElement(TaskDashboardTile, {
          node: makeDashboardTileRef({
            epicId: DASHBOARD_EPIC_ID,
            hostId: DASHBOARD_HOST_ID,
            dashboardTabId: "mine",
          }),
          epicId: DASHBOARD_EPIC_ID,
          viewTabId: "view-tab",
        }),
        { wrapper: world.wrapper },
      );
      const row = await sandboxButton("Box 7");
      expect(
        useSandboxUsageNavigation.getState().openMenuDialogCounts[
          DASHBOARD_EPIC_ID
        ],
      ).toBe(1);

      await user.click(row);

      await screen.findByTestId("dashboard-sandbox-detail");
      expect(screen.getByTestId("task-dashboard-tile")).toBeDefined();
    },
  );
});
