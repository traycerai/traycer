import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type {
  HostWorkAgentsResponse,
  WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import {
  agentsAnswer,
  metricsAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  OLDER_WORK_ANSWERS,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  deliveredItem,
  listOver,
  OTHER_TASK_ID,
  READABLE_ELSEWHERE,
  titlesByTask,
} from "./work-answers";
import {
  renderWorkDashboard,
  tabsWithWorkWidget,
  widgetCard,
} from "./work-dashboard-harness";

const OPEN = { pending: 0, confirmedOpen: 1, resolved: 0, dismissed: 0 };

function renderShared() {
  return renderWorkDashboard({
    age: "current",
    tabs: BUILT_IN_TABS,
    overrides: {},
  });
}

/** The shared task with these items as its list of work. */
function renderItems(
  items: readonly WorkItemSummary[],
  onList: (cursor: string | null) => void,
) {
  return renderWorkDashboard({
    age: "current",
    tabs: BUILT_IN_TABS,
    overrides: {
      ...titlesByTask(() => undefined),
      "host.work.items.list": (request) => {
        onList(request.cursor);
        return listOver(items, request);
      },
    },
  });
}

async function figure(widgetId: string): Promise<HTMLElement> {
  const card = await widgetCard(widgetId);
  return within(card).findByTestId("factory-stat-open");
}

function list(): HTMLElement {
  return screen.getByTestId("dashboard-all-work");
}

function titles(): string[] {
  return within(list())
    .queryAllByTestId("factory-work-item-toggle")
    .map((title) => title.textContent);
}

function chip(state: string): HTMLElement {
  return within(list()).getByTestId(`dashboard-all-work-${state}`);
}

async function pickAgent(user: UserEvent, name: string): Promise<void> {
  await user.click(
    await within(list()).findByTestId("dashboard-all-work-agent"),
  );
  await user.click(await screen.findByRole("menuitemradio", { name }));
}

async function expectRows(expected: readonly string[]): Promise<void> {
  await waitFor(() => expect(titles()).toEqual(expected));
}

describe("the dashboard's list of all work", () => {
  it("counts what the Work cards count, and lists that many under each filter", async () => {
    renderShared();
    const delivered = await widgetCard("headlineDeliveries");
    await waitFor(() =>
      expect(
        within(delivered).getByTestId("factory-stat-value").textContent,
      ).toBe("14"),
    );
    expect((await figure("revised")).textContent).toBe("4");
    const openDefects = await figure("openDefects");
    expect(openDefects.textContent).toBe("1");

    fireEvent.click(openDefects);
    await screen.findByTestId("dashboard-all-work-table");
    for (const [state, label, rows] of [
      ["all", "All 14", 14],
      ["revised", "Revised 4", 4],
      ["open_defect", "Open defects 1", 1],
      ["fixed_defect", "Fixed defects 1", 1],
    ] as const) {
      fireEvent.click(chip(state));
      await waitFor(() => expect(titles()).toHaveLength(rows));
      expect(chip(state).textContent).toBe(label);
    }
  });

  it("opens on open defects, with one older than the period", async () => {
    renderItems(
      [
        deliveredItem("Broken", 0.1, { reports: OPEN }),
        deliveredItem("Sound", 0.2, {}),
        deliveredItem("Old and broken", 200, { reports: OPEN }),
      ],
      () => undefined,
    );
    const card = await widgetCard("openDefects");
    await within(card).findByText("any date");

    fireEvent.click(await figure("openDefects"));
    await expectRows(["Broken", "Old and broken"]);
    expect(chip("open_defect").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(chip("all"));
    await expectRows(["Broken", "Sound"]);
  });

  it("reads Work's figures again when the tab row leaves the list", async () => {
    const user = userEvent.setup();
    let delivered: number | null = null;
    const { queryClient } = renderWorkDashboard({
      age: "current",
      tabs: BUILT_IN_TABS,
      overrides: {
        "host.factory.metrics": (request) => {
          const answer = metricsAnswer(request);
          return {
            ...answer,
            results: answer.results.map((result) =>
              delivered === null || result.status !== "ok"
                ? result
                : { ...result, total: { ...result.total, count: delivered } },
            ),
          };
        },
      },
    });
    // The app's own client keeps an answer fresh for a minute.
    queryClient.setDefaultOptions({
      queries: {
        ...queryClient.getDefaultOptions().queries,
        staleTime: 60_000,
      },
    });
    await user.click(await figure("revised"));
    await waitFor(() => expect(titles()).toHaveLength(4));
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await widgetCard("workSummary");
    delivered = 99;

    await user.click(screen.getByRole("tab", { name: "Work" }));

    const headline = await widgetCard("headlineDeliveries");
    await waitFor(() =>
      expect(
        within(headline).getByTestId("factory-stat-value").textContent,
      ).toBe("99"),
    );
  });

  it("reads nothing again when the tab row is used with no list open", async () => {
    const user = userEvent.setup();
    const { lists, answered } = renderShared();
    await figure("revised");
    await answered();
    const asked = lists.length;

    await user.click(screen.getByRole("tab", { name: "Usage" }));
    await answered();

    expect(lists).toHaveLength(asked);
  });

  it("opens on revised work, and goes back to the figure that was pressed", async () => {
    const user = userEvent.setup();
    renderShared();
    const revised = await figure("revised");

    await user.click(revised);
    await waitFor(() => expect(titles()).toHaveLength(4));
    expect(chip("revised").getAttribute("aria-pressed")).toBe("true");

    await user.click(screen.getByTestId("dashboard-all-work-back"));
    expect(screen.queryByTestId("dashboard-all-work")).toBeNull();
    expect(document.activeElement).toBe(revised);
  });

  it("asks for the agent, the words and the label, and counts what is left", async () => {
    const user = userEvent.setup();
    const { lists } = renderShared();
    await user.click(await figure("openDefects"));
    await user.click(chip("all"));
    await waitFor(() => expect(titles()).toHaveLength(14));

    await pickAgent(user, "Sandbox settings");
    await waitFor(() => expect(titles()).toHaveLength(5));
    expect(lists.at(-1)?.producerAgentId).toBe("agent-settings");
    await waitFor(() => expect(chip("all").textContent).toBe("All 5"));

    await user.type(screen.getByTestId("dashboard-all-work-search"), "review");
    await expectRows(["Review of the idle timer"]);
    expect(lists.at(-1)?.search).toBe("review");
    await waitFor(() => expect(chip("all").textContent).toBe("All 1"));

    await user.clear(screen.getByTestId("dashboard-all-work-search"));
    await waitFor(() => expect(titles()).toHaveLength(5));
    await user.click(
      within(list()).getAllByRole("button", { name: "area: sandboxes" })[0],
    );
    await waitFor(() => expect(titles()).toHaveLength(4));
    expect(lists.at(-1)?.labels).toEqual([{ key: "area", value: "sandboxes" }]);
    await waitFor(() => expect(chip("all").textContent).toBe("All 4"));
  });

  it.each<
    [string, (answer: HostWorkAgentsResponse) => HostWorkAgentsResponse | null]
  >([
    [
      "has none of its work",
      (answer) => ({
        ...answer,
        rows: answer.rows.filter((row) => row.agentId !== "agent-settings"),
      }),
    ],
    [
      "did not load",
      () => {
        throw new Error("the computer did not answer");
      },
    ],
    ["is still loading", () => null],
  ])(
    "keeps a picked agent named, and clearable, in a period that %s",
    async (period, inNewPeriod) => {
      const user = userEvent.setup();
      let asked = false;
      const { answered, lists } = renderWorkDashboard({
        age: "current",
        tabs: BUILT_IN_TABS,
        overrides: {
          "host.work.agents": (request) => {
            const answer = agentsAnswer(request);
            if (request.windowDays === 7) return answer;
            asked = true;
            return inNewPeriod(answer) ?? new Promise(() => undefined);
          },
        },
      });
      await user.click(await figure("revised"));
      await pickAgent(user, "Sandbox settings");

      await user.click(screen.getByTestId("dashboard-period"));
      await user.click(
        await screen.findByRole("menuitemradio", { name: "Last 30 days" }),
      );
      await waitFor(() => expect(asked).toBe(true));
      if (period !== "is still loading") await answered();

      const menu = within(list()).getByTestId("dashboard-all-work-agent");
      expect(menu.textContent).toBe("Sandbox settings");
      await pickAgent(user, "All agents");
      await waitFor(() => expect(lists.at(-1)?.producerAgentId).toBeNull());
    },
  );

  it("brings the cards up to date with the list on the way back", async () => {
    const items = [deliveredItem("Broken", 0.1, { reports: OPEN })];
    let metricReads = 0;
    renderWorkDashboard({
      age: "current",
      tabs: BUILT_IN_TABS,
      overrides: {
        "host.work.items.list": (request) => listOver(items, request),
        "host.factory.metrics": (request) => {
          metricReads += 1;
          return metricsAnswer(request);
        },
      },
    });
    fireEvent.click(await figure("openDefects"));
    await expectRows(["Broken"]);
    const readBefore = metricReads;

    items.push(deliveredItem("Broken since", 0.2, { reports: OPEN }));
    fireEvent.click(screen.getByTestId("dashboard-all-work-back"));

    await waitFor(async () =>
      expect((await figure("openDefects")).textContent).toBe("2"),
    );
    expect(metricReads).toBeGreaterThan(readBefore);
  });

  it("keeps the rows when the next page fails, and adds it once on trying again", async () => {
    const items = Array.from({ length: 60 }, (_, index) =>
      deliveredItem(`Delivery ${index}`, 0.1 + index / 1000, {
        reports: OPEN,
      }),
    );
    let down = true;
    let nextPages = 0;
    renderItems(items, (cursor) => {
      if (cursor === null) return;
      nextPages += 1;
      if (down) throw new Error("the computer did not answer");
    });

    fireEvent.click(await figure("openDefects"));
    const failed = await screen.findByTestId("dashboard-all-work-failed");
    expect(titles()).toHaveLength(50);
    expect(nextPages).toBe(1);

    // A newer item pushes the first page's last row onto the next one.
    items.unshift(deliveredItem("Newest", 0.05, { reports: OPEN }));
    down = false;
    fireEvent.click(within(failed).getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(titles()).toHaveLength(60));
    expect(new Set(titles()).size).toBe(60);
    expect(nextPages).toBe(2);
    expect(screen.queryByTestId("dashboard-all-work-failed")).toBeNull();
  });

  it("names another task's agent when its title can be read there", async () => {
    const madeBy = (agentId: string) => ({
      reports: OPEN,
      producer: {
        epicId: OTHER_TASK_ID,
        botId: null,
        agentId,
        agentKind: "thread" as const,
      },
    });
    const { answered } = renderItems(
      [
        deliveredItem("Readable", 0.1, madeBy(READABLE_ELSEWHERE.agentId)),
        deliveredItem("Private", 0.2, madeBy("agent-private")),
      ],
      () => undefined,
    );
    fireEvent.click(await figure("openDefects"));
    await expectRows(["Readable", "Private"]);
    await answered();

    const [readable, unreadable] = within(list()).getAllByTestId(
      "factory-recent-work-row",
    );
    expect(readable.textContent).toContain(READABLE_ELSEWHERE.title);
    expect(readable.textContent).not.toContain("Another task");
    expect(unreadable.textContent).toContain("Another task");
  });

  it("counts by delivery, also from a widget that lists by last change", async () => {
    const { lists } = renderWorkDashboard({
      age: "current",
      tabs: tabsWithWorkWidget("recentWork", (widget) =>
        widget.source === "items"
          ? { ...widget, query: { ...widget.query, sortBy: "updated" } }
          : widget,
      ),
      overrides: {},
    });

    fireEvent.click(await screen.findByTestId("factory-recent-work-more"));

    await waitFor(() => expect(titles()).toHaveLength(14));
    expect(lists.at(-1)).toMatchObject({ limit: 50, basis: "delivered" });
  });

  it.each([
    ["first delivery", "delivered", "Show all 14"],
    ["last change", "updated", "Show all"],
  ] as const)(
    "counts on its link only the items the list opens, from a widget that lists by %s",
    async (_name, sortBy, words) => {
      renderWorkDashboard({
        age: "current",
        tabs: tabsWithWorkWidget("recentWork", (widget) =>
          widget.source === "items"
            ? { ...widget, query: { ...widget.query, sortBy } }
            : widget,
        ),
        overrides: {},
      });

      expect(
        (await screen.findByTestId("factory-recent-work-more")).textContent,
      ).toBe(words);
    },
  );

  it("leaves the next tab at its top when Work is removed", async () => {
    const { changeTabs } = renderShared();
    const revised = await figure("revised");
    screen.getByRole("tabpanel", { name: "Work" }).scrollTop = 300;
    fireEvent.click(revised);
    await screen.findByTestId("dashboard-all-work-table");

    await changeTabs(BUILT_IN_TABS.filter((tab) => tab.tabId !== "work"));

    const overview = await screen.findByRole("tabpanel", { name: "Overview" });
    expect(overview.scrollTop).toBe(0);
  });

  it("shows Work's charts when Work is back after it was removed with its list open", async () => {
    const { changeTabs } = renderShared();
    fireEvent.click(await figure("revised"));
    await screen.findByTestId("dashboard-all-work-table");
    await changeTabs(BUILT_IN_TABS.filter((tab) => tab.tabId !== "work"));
    await screen.findByRole("tabpanel", { name: "Overview" });

    await changeTabs(BUILT_IN_TABS);
    fireEvent.click(await screen.findByTestId("dashboard-open-work"));

    expect(await figure("revised")).toBeDefined();
    expect(screen.queryByTestId("dashboard-all-work")).toBeNull();
  });

  it("keeps the title of a widget of some kinds on an older computer", async () => {
    renderWorkDashboard({
      age: "older",
      tabs: tabsWithWorkWidget("recentWork", (widget) =>
        widget.source === "items"
          ? {
              ...widget,
              title: "Merged pull requests",
              query: { ...widget.query, kinds: ["pull_request"], limit: 5 },
            }
          : widget,
      ),
      overrides: OLDER_WORK_ANSWERS,
    });

    fireEvent.click(await screen.findByTestId("factory-recent-work-more"));

    await waitFor(() => expect(titles()).toHaveLength(7));
    expect(within(list()).getByRole("heading").textContent).toBe(
      "Merged pull requests",
    );
  });

  it("is the plain list on an older computer", async () => {
    renderWorkDashboard({
      age: "older",
      tabs: BUILT_IN_TABS,
      overrides: OLDER_WORK_ANSWERS,
    });
    const card = await widgetCard("openDefects");
    expect(within(card).getByText("Not available here yet.")).toBeTruthy();
    expect(within(card).queryByTestId("factory-stat-value")).toBeNull();

    fireEvent.click(await screen.findByTestId("factory-recent-work-more"));
    await waitFor(() => expect(titles()).toHaveLength(14));
    expect(within(list()).queryByRole("group", { name: "Show" })).toBeNull();
    expect(within(list()).queryByTestId("dashboard-all-work-agent")).toBeNull();
    expect(within(list()).queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
