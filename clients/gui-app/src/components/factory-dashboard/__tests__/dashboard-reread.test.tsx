import { act, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { FactoryWidgetV2 } from "@traycer/protocol/host/factory-dashboard";
import {
  agentsAnswer,
  DASHBOARD_NOW,
  metricsAnswer,
  usageAnswer,
  workItemsAnswer,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  builtInTab,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  card,
  openDashboard,
} from "@/components/factory-dashboard/__tests__/dashboard-page";
import { resetTaskDashboard } from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import type { HostRpcRegistry } from "@/lib/host";

const FIGURE_READS = [
  "host.factory.metrics",
  "host.work.items.list",
  "host.usage.summary",
  "host.work.agents",
] as const;

/** What the computer knows, and what it was asked. */
const computer = {
  /** Its first figures; no two of its reads count the same work. */
  behind: true,
  lagging: true,
  failing: false,
  /** Holds back every answer about usage. */
  usageHeld: null as Promise<void> | null,
  /** Holds back every answer. */
  answering: Promise.resolve(),
  /** How often each distinct request was asked. */
  asked: new Map<string, number>(),
};

async function ask(method: string, request: object): Promise<void> {
  const key = `${method} ${JSON.stringify(request)}`;
  computer.asked.set(key, (computer.asked.get(key) ?? 0) + 1);
  await computer.answering;
  if (computer.failing) throw new Error("the figures did not arrive");
}

const overrides: MockHandlerMap<HostRpcRegistry> = {
  "host.factory.metrics": async (request) => {
    await ask("host.factory.metrics", request);
    const answer = metricsAnswer(request);
    const { behind, lagging } = computer;
    return {
      ...answer,
      results: answer.results.map((result) =>
        result.status === "ok"
          ? {
              ...result,
              total: behind ? { ...result.total, count: 13 } : result.total,
              freshness: {
                ingestedThroughAt: lagging ? null : DASHBOARD_NOW,
                lagging,
              },
            }
          : result,
      ),
    };
  },
  "host.work.items.list": async (request) => {
    await ask("host.work.items.list", request);
    const answer = workItemsAnswer(request);
    if (!computer.behind || answer.counts === null) return answer;
    return { ...answer, counts: { ...answer.counts, revised: 3 } };
  },
  "host.usage.summary": async (request) => {
    await ask("host.usage.summary", request);
    await computer.usageHeld;
    const answer = usageAnswer(request);
    if (!computer.behind) return answer;
    const totals = { ...answer.summary.totals, knownCostUsd: 300 };
    return { ...answer, summary: { ...answer.summary, totals } };
  },
  "host.work.agents": async (request) => {
    await ask("host.work.agents", request);
    const answer = agentsAnswer(request);
    if (!computer.behind) return answer;
    return {
      ...answer,
      totals: { ...answer.totals, delivered: 12, revised: 2, costUsd: 200 },
    };
  },
};

beforeEach(() => {
  computer.behind = true;
  computer.lagging = true;
  computer.failing = false;
  computer.usageHeld = null;
  computer.answering = Promise.resolve();
  computer.asked.clear();
});

afterEach(() => {
  resetTaskDashboard();
  __setBrowserDocumentHiddenForTests(false);
  Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
});

const widgetOf = (tabId: string, widgetId: string): FactoryWidgetV2 => {
  const found = builtInTab(tabId).effective.find(
    (widget) => widget.widgetId === widgetId,
  );
  if (found === undefined) throw new Error(`no widget ${widgetId}`);
  return found;
};

/** Overview with charts beside it whose counts can lag on their own. */
const MIXED_TAB = ownTab("mixed", "Mixed", [
  ...builtInTab("overview").effective,
  widgetOf("work", "headlineDeliveries"),
  widgetOf("work", "revised"),
  widgetOf("usage", "costPerDay"),
]);

const totals = () => within(screen.getByTestId("dashboard-agents-total"));

async function cardsSay(
  delivered: string,
  revised: string,
  cost: string,
): Promise<void> {
  await within(card("workSummary")).findByText(`${delivered} delivered`);
  await within(card("workSummary")).findByText(`${revised} revised`);
  await within(card("usageSummary")).findByText(cost);
}

async function tableSays(
  delivered: string,
  revised: string,
  cost: string,
): Promise<void> {
  await screen.findByTestId("dashboard-agents-total");
  await waitFor(() => {
    const cells = totals()
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    expect(cells.slice(0, 2)).toEqual([delivered, revised]);
    expect(cells[3]).toContain(cost);
  });
}

/** Opens a tab whose first figures are behind, on a clock the test moves. */
async function openLagging(initialTabId: string) {
  const { promise, resolve } = Promise.withResolvers<void>();
  computer.answering = promise;
  const page = await openDashboard({
    tabs: [...BUILT_IN_TABS, MIXED_TAB],
    surface: { kind: "dialog", initialTabId },
    overrides,
  });
  // The beat's interval is started once the first answer is in.
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval"],
    now: DASHBOARD_NOW,
  });
  resolve();
  await cardsSay("13", "3", "$300.00*");
  await tableSays("12", "2", "$200.00");
  return page;
}

const beat = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });

/** How often each request was asked since `before`. */
const askedSince = (before: ReadonlyMap<string, number>) =>
  [...computer.asked].map(([key, count]) => ({
    key,
    times: count - (before.get(key) ?? 0),
  }));

describe.each(["overview", "mixed"])("counts that lag on %s", (tabId) => {
  it("are read again with every figure beside them, each once", async () => {
    await openLagging(tabId);
    const before = new Map(computer.asked);
    computer.behind = false;
    computer.lagging = false;

    await beat();

    await cardsSay("14", "4", "$328.76*");
    await tableSays("14", "4", "$328.76");
    const asked = askedSince(before);
    for (const method of FIGURE_READS)
      expect(asked.some(({ key }) => key.startsWith(method))).toBe(true);
    expect(asked.filter(({ times }) => times !== 1)).toEqual([]);

    // That read ended the lag, and the beat with it.
    const caughtUp = new Map(computer.asked);
    await beat();
    expect(askedSince(caughtUp).filter(({ times }) => times !== 0)).toEqual([]);
  });

  it("never have two reads of one figure under way", async () => {
    await openLagging(tabId);
    const { promise, resolve } = Promise.withResolvers<void>();
    computer.usageHeld = promise;
    const before = new Map(computer.asked);

    await beat();
    await beat();

    const wrong = askedSince(before).filter(
      ({ key, times }) =>
        times !== (key.startsWith("host.usage.summary") ? 1 : 2),
    );
    expect(wrong).toEqual([]);
    act(() => resolve());
  });

  it("stay on screen when reading them again fails", async () => {
    const { settled } = await openLagging(tabId);
    const before = new Map(computer.asked);
    computer.failing = true;

    await beat();

    await waitFor(() =>
      expect(askedSince(before).filter(({ times }) => times === 0)).toEqual([]),
    );
    await settled();
    await cardsSay("13", "3", "$300.00*");
    await tableSays("12", "2", "$200.00");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

/** The periods the table was read for since `before`, one a read. */
const tableReadsSince = (before: ReadonlyMap<string, number>) =>
  askedSince(before).flatMap(({ key, times }) =>
    key.startsWith("host.work.agents")
      ? Array.from({ length: times }, () => /"windowDays":(\d+)/.exec(key)?.[1])
      : [],
  );

const AGENTS_TAB = ownTab("agents", "Agents", [
  widgetOf("overview", "byAgent"),
]);

async function choosePeriod(user: UserEvent, name: string): Promise<void> {
  await user.click(screen.getByTestId("dashboard-period"));
  await user.click(await screen.findByRole("menuitemradio", { name }));
}

describe("the table beside figures that count no lag", () => {
  beforeEach(() => {
    computer.lagging = false;
  });

  it("is read for the new period alone, also where it was read before", async () => {
    const { settled, user } = await openDashboard({
      tabs: [...BUILT_IN_TABS, AGENTS_TAB],
      surface: { kind: "dialog", initialTabId: "agents" },
      overrides,
      staleTime: 60_000,
    });
    await tableSays("12", "2", "$200.00");
    await choosePeriod(user, "Last 30 days");
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await within(card("workSummary")).findByText(/ delivered$/);
    await settled();
    const before = new Map(computer.asked);
    computer.behind = false;

    await choosePeriod(user, "Last 7 days");

    await cardsSay("14", "4", "$328.76*");
    await tableSays("14", "4", "$328.76");
    expect(tableReadsSince(before)).toEqual(["7"]);
  });

  it("is not read while a label filter hides it", async () => {
    const { settled, user } = await openDashboard({
      overrides,
      staleTime: 60_000,
    });
    await tableSays("12", "2", "$200.00");
    await user.click(screen.getByTestId("dashboard-menu"));
    await user.click(screen.getByRole("menuitem", { name: "Filter by label" }));
    await settled();
    const before = new Map(computer.asked);

    await user.type(
      screen.getByRole("textbox", { name: "Filter work by label" }),
      "area=sandboxes{Enter}",
    );

    await screen.findAllByText("Not available by label");
    await settled();
    expect(
      askedSince(before).some(
        ({ key, times }) => key.startsWith("host.factory.metrics") && times > 0,
      ),
    ).toBe(true);
    expect(tableReadsSince(before)).toEqual([]);
  });

  it("is read once when the list of all work closes", async () => {
    // jsdom does not scroll, and the list opens at its top.
    HTMLElement.prototype.scrollTo = vi.fn();
    const work = builtInTab("work");
    const { settled, user } = await openDashboard({
      tabs: BUILT_IN_TABS.map((tab) =>
        tab.tabId === "work"
          ? {
              ...work,
              effective: [...work.effective, widgetOf("overview", "byAgent")],
            }
          : tab,
      ),
      surface: { kind: "dialog", initialTabId: "work" },
      overrides,
      staleTime: 60_000,
    });
    await tableSays("12", "2", "$200.00");
    await user.click(
      within(screen.getByTestId("factory-widget-revised")).getByTestId(
        "factory-stat-open",
      ),
    );
    await screen.findByTestId("dashboard-all-work-table");
    await settled();
    const before = new Map(computer.asked);
    computer.behind = false;

    await user.click(screen.getByRole("button", { name: "Back to Work" }));

    await tableSays("14", "4", "$328.76");
    await settled();
    expect(tableReadsSince(before)).toEqual(["7"]);
  });
});

describe("coming back to a tab", () => {
  it("reads a young table again with the older cards beside it", async () => {
    computer.lagging = false;
    const { user } = await openDashboard({
      tabs: [...BUILT_IN_TABS, AGENTS_TAB],
      overrides,
      staleTime: 60_000,
    });
    await cardsSay("13", "3", "$300.00*");
    await tableSays("12", "2", "$200.00");

    // The table alone is read again there, over a minute later.
    vi.setSystemTime(DASHBOARD_NOW + 61_000);
    await user.click(screen.getByRole("tab", { name: "Agents" }));
    await tableSays("12", "2", "$200.00");
    vi.setSystemTime(DASHBOARD_NOW + 66_000);
    computer.behind = false;
    await user.click(screen.getByRole("tab", { name: "Overview" }));

    await cardsSay("14", "4", "$328.76*");
    await tableSays("14", "4", "$328.76");
  });
});

it("figures that count no lag are read again each minute in place, and not while hidden", async () => {
  computer.lagging = false;
  const { settled, user } = await openDashboard({
    surface: { kind: "dialog", initialTabId: "work" },
    overrides,
    staleTime: 60_000,
  });
  // Overview's beat starts as it opens, so on the clock the test moves.
  vi.useFakeTimers({
    toFake: ["Date", "setInterval", "clearInterval"],
    now: DASHBOARD_NOW,
  });
  await user.click(screen.getByRole("tab", { name: "Overview" }));
  await cardsSay("13", "3", "$300.00*");
  await tableSays("12", "2", "$200.00");
  await settled();
  const control = screen.getByRole("button", { name: "Open Work" });
  act(() => control.focus());
  screen.getByRole("tabpanel").scrollTop = 120;
  const { promise, resolve } = Promise.withResolvers<void>();
  computer.answering = promise;
  computer.behind = false;

  await beat();
  await beat();

  await cardsSay("13", "3", "$300.00*");
  expect(screen.queryByTestId("dashboard-loading")).toBeNull();
  resolve();
  await cardsSay("14", "4", "$328.76*");
  await tableSays("14", "4", "$328.76");
  expect(document.activeElement).toBe(control);
  expect(screen.getByRole("tabpanel").scrollTop).toBe(120);

  await settled();
  const before = new Map(computer.asked);
  act(() => __setBrowserDocumentHiddenForTests(true));
  await beat();
  await beat();
  expect(askedSince(before).filter(({ times }) => times !== 0)).toEqual([]);
});
