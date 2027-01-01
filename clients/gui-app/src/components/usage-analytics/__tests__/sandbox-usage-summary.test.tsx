import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { SandboxUsageSummary } from "@/components/usage-analytics/sandbox-usage-summary";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const data = vi.hoisted(() => ({
  sandboxes: [] as { id: string; displayName: string }[],
  listSucceeded: true,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: data.listSucceeded ? { sandboxes: data.sandboxes } : undefined,
    isSuccess: data.listSucceeded,
    isError: !data.listSucceeded,
  }),
}));

afterEach(() => {
  cleanup();
  data.sandboxes = [];
  data.listSucceeded = true;
});

function summary(
  overrides: Partial<HostSandboxUsageSummaryResponse>,
): HostSandboxUsageSummaryResponse {
  return {
    window: { fromAtMs: 100, toAtMs: 200 },
    coverage: "complete",
    totals: null,
    nextCursor: null,
    sortedBy: null,
    sandboxes: [],
    ...overrides,
  };
}

/** A task's or an account's first page of these rows, as the server answers it. */
function firstPage(
  report: Pick<HostSandboxUsageSummaryResponse, "coverage" | "sandboxes">,
): HostSandboxUsageSummaryResponse {
  return sandboxUsageAnswer(
    { page: { limit: 10, cursor: null, sortBy: "charge" }, sandboxId: null },
    summary(report),
  );
}

/**
 * The account report as the panel draws it. With no client its resources
 * reads never start; the panel suite drives those.
 */
function AccountReport(props: {
  readonly report: HostSandboxUsageSummaryResponse | null;
}): ReactNode {
  const [selectedSandboxId, setSelectedSandboxId] = useState<string | null>(
    null,
  );
  return (
    <SandboxUsageSummary
      scope="account"
      summary={props.report}
      paging={ONE_PAGE}
      client={null}
      owner={{ kind: "mine" }}
      windowDays={30}
      timezone="UTC"
      todayDate="1970-01-01"
      selectedSandboxId={selectedSandboxId}
      onSelectSandboxId={setSelectedSandboxId}
      summaryRefreshing={false}
      onRefreshSummary={null}
      unavailableRetry={null}
    />
  );
}

function account(report: HostSandboxUsageSummaryResponse | null): ReactNode {
  return <AccountReport report={report} />;
}

function renderAccount(report: HostSandboxUsageSummaryResponse | null) {
  const queryClient = new QueryClient();
  return render(account(report), {
    wrapper: (props: { readonly children: ReactNode }): ReactNode => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
}

/** The "Charged" figure. */
function chargesTotal(): string {
  return screen.getByTestId("usage-sandboxes-charged").textContent;
}

/** The "Sandboxes charged" figure. */
function sandboxesCharged(): string {
  return screen.getByTestId("usage-sandboxes-count").textContent;
}

const ONE_PAGE = {
  hasMore: false,
  loadingMore: false,
  failed: false,
  onMore: () => undefined,
};

const row: HostSandboxUsageSummaryResponse["sandboxes"][number] = {
  sandboxId: "sandbox-a",
  settledAmountMc: 1250,
  awakeMinutes: 35,
  suspendedMinutes: 8,
  label: null,
  lifetimeAwakeMinutes: 900,
  days: [],
};

describe("SandboxUsageSummary", () => {
  it("does not treat an unresolved account sandbox list as confirmed empty", () => {
    data.listSucceeded = false;
    renderAccount(null);

    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    expect(screen.queryByText("No sandbox usage in this period.")).toBeNull();
  });

  it("counts the sandboxes charged in the period", () => {
    renderAccount(
      firstPage({
        coverage: "complete",
        sandboxes: [row, { ...row, sandboxId: "sandbox-b" }],
      }),
    );
    expect(sandboxesCharged()).toBe("2");
  });

  it("draws a confirmed empty period as zeros, with no daily cost or highest charges", () => {
    renderAccount(firstPage({ coverage: "complete", sandboxes: [] }));
    expect(chargesTotal()).toBe("$0.00");
    expect(sandboxesCharged()).toBe("0");
    expect(screen.getByText("No sandbox usage in this period.")).toBeDefined();
    expect(screen.queryByTestId("usage-sandboxes-daily-cost")).toBeNull();
    expect(screen.queryByTestId("usage-sandboxes-highest-charges")).toBeNull();
  });

  it("charts a period whose charges and refunds net to zero", () => {
    renderAccount(
      summary({
        totals: {
          settledAmountMc: 0,
          sandboxCount: 0,
          days: [
            { date: "1969-12-31", settledAmountMc: 500 },
            { date: "1970-01-01", settledAmountMc: -500 },
          ],
        },
      }),
    );
    expect(chargesTotal()).toBe("$0.00");
    expect(sandboxesCharged()).toBe("0");
    expect(screen.getByTestId("usage-sandboxes-cost-chart")).toBeDefined();
    expect(screen.queryByText("No sandbox usage in this period.")).toBeNull();
  });

  it("draws no daily cost while nothing is known of a partial period", () => {
    renderAccount(firstPage({ coverage: "partial", sandboxes: [] }));
    expect(chargesTotal()).toBe("Unavailable");
    expect(sandboxesCharged()).toBe("Unavailable");
    expect(
      screen.getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
    expect(screen.queryByTestId("usage-sandboxes-daily-cost")).toBeNull();
  });

  it("preserves fractional cents and amounts above ten dollars in row and totals", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderAccount(
      firstPage({
        coverage: "complete",
        sandboxes: [{ ...row, settledAmountMc: 12345 }],
      }),
    );
    expect(chargesTotal()).toBe("$12.345");
    expect(
      within(screen.getByRole("row", { name: /Alpha/ })).getByText("$12.345"),
    ).toBeDefined();
  });

  it("shows unknown durations as unavailable without presenting them as zero", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderAccount(
      firstPage({
        coverage: "partial",
        sandboxes: [
          {
            ...row,
            awakeMinutes: null,
            suspendedMinutes: null,
          },
        ],
      }),
    );
    expect(chargesTotal()).toBe("$1.25");
    const cells = within(
      screen.getByRole("row", { name: /Alpha/ }),
    ).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "Alpha",
      "Unavailable",
      "Unavailable",
      "$1.25",
    ]);
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("shows the partial sandbox total and catching-up message", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
      sandboxSummaryFixture({ id: "sandbox-b", displayName: "Beta" }),
    ];
    renderAccount(
      firstPage({
        coverage: "partial",
        sandboxes: [
          row,
          { ...row, sandboxId: "sandbox-b", settledAmountMc: 500 },
        ],
      }),
    );
    expect(
      screen.getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
    expect(chargesTotal()).toBe("$1.75");
    const alpha = screen.getByRole("row", { name: /Alpha/ });
    expect(within(alpha).getByText("$1.25")).toBeDefined();
    const beta = screen.getByRole("row", { name: /Beta/ });
    expect(within(beta).getByText("$0.50")).toBeDefined();
  });

  it("renders unavailable coverage without a zero or rows", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderAccount(firstPage({ coverage: "unavailable", sandboxes: [row] }));
    expect(chargesTotal()).toBe("—");
    expect(sandboxesCharged()).toBe("—");
    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    expect(screen.queryByText("$0.00")).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  it("renders compact day, hour, minute, zero and unknown durations in usage rows", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
      sandboxSummaryFixture({ id: "sandbox-b", displayName: "Beta" }),
      sandboxSummaryFixture({ id: "sandbox-c", displayName: "Gamma" }),
      sandboxSummaryFixture({ id: "sandbox-d", displayName: "Delta" }),
    ];
    renderAccount(
      firstPage({
        coverage: "complete",
        sandboxes: [
          {
            ...row,
            sandboxId: "sandbox-a",
            awakeMinutes: 1776,
            suspendedMinutes: 70,
          },
          {
            ...row,
            sandboxId: "sandbox-b",
            awakeMinutes: 0,
            suspendedMinutes: null,
          },
          {
            ...row,
            sandboxId: "sandbox-c",
            awakeMinutes: 60,
            suspendedMinutes: 1440,
          },
          {
            ...row,
            sandboxId: "sandbox-d",
            awakeMinutes: 35,
            suspendedMinutes: 185,
          },
        ],
      }),
    );
    const durations = (name: RegExp): (string | null)[] =>
      within(screen.getByRole("row", { name }))
        .getAllByRole("cell")
        .slice(1, 3)
        .map((cell) => cell.textContent);
    expect(durations(/^Alpha /)).toEqual(["1d 5h 36m", "1h 10m"]);
    expect(durations(/^Beta /)).toEqual(["0m", "Unavailable"]);
    expect(durations(/^Gamma /)).toEqual(["1h", "1d"]);
    expect(durations(/^Delta /)).toEqual(["35m", "3h 5m"]);
  });

  it("names a row by the sandbox as it is now, else by the answer's label", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderAccount(
      firstPage({
        coverage: "complete",
        sandboxes: [
          { ...row, label: "Earlier name" },
          {
            ...row,
            sandboxId: "sandbox-b",
            settledAmountMc: 500,
            label: "Old box",
          },
        ],
      }),
    );
    expect(
      screen
        .getAllByRole("row")
        .slice(1)
        .map((line) => within(line).getAllByRole("cell")[0].textContent),
    ).toEqual(["Alpha", "Old box"]);
  });

  it("uses live names or Sandbox when an older peer omits row labels", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    const report = firstPage({
      coverage: "complete",
      sandboxes: [
        { ...row },
        { ...row, sandboxId: "sandbox-b", settledAmountMc: 500 },
      ],
    });
    // Older @2 reports lack this property even after version negotiation.
    for (const entry of report.sandboxes)
      Reflect.deleteProperty(entry, "label");
    renderAccount(report);
    expect(
      screen
        .getAllByRole("row")
        .slice(1)
        .map((line) => within(line).getAllByRole("cell")[0].textContent),
    ).toEqual(["Alpha", "Sandbox"]);
  });

  it("keeps task charges when both row labels and daily totals are missing", () => {
    const report = firstPage({ coverage: "complete", sandboxes: [{ ...row }] });
    Reflect.deleteProperty(report.sandboxes[0], "label");
    if (report.totals === null) throw new Error("Expected a charged report");
    Reflect.deleteProperty(report.totals, "days");
    render(
      <SandboxUsageSummary
        scope="task"
        paging={ONE_PAGE}
        loading={false}
        summary={report}
        onSelect={null}
      />,
    );
    const cells = within(screen.getAllByRole("row")[1]).getAllByRole("cell");
    expect(cells[0].textContent).toBe("Sandbox");
    expect(cells.at(-1)?.textContent).toBe("$1.25");
  });

  it("calls a row with no name Sandbox and does not offer selection by a guessed one", () => {
    renderAccount(firstPage({ coverage: "complete", sandboxes: [row] }));
    const cells = within(screen.getAllByRole("row")[1]).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "Sandbox",
      "35m",
      "8m",
      "$1.25",
    ]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows sandbox-only rows and their total from the supplied window", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
      sandboxSummaryFixture({ id: "other", displayName: "Other" }),
    ];
    const { rerender } = renderAccount(
      firstPage({ coverage: "complete", sandboxes: [row] }),
    );
    expect(chargesTotal()).toBe("$1.25");
    expect(screen.queryByText("Other")).toBeNull();
    rerender(
      account(
        firstPage({
          coverage: "complete",
          sandboxes: [{ ...row, settledAmountMc: 4500, awakeMinutes: 70 }],
        }),
      ),
    );
    expect(chargesTotal()).toBe("$4.50");
    expect(
      within(screen.getByRole("row", { name: /Alpha/ })).getByText("1h 10m"),
    ).toBeDefined();
    expect(screen.queryByText("$1.25")).toBeNull();
  });

  it("keeps a task's report-only rows in order while the report reloads, then drops a sandbox the new answer lacks", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
      sandboxSummaryFixture({ id: "sandbox-b", displayName: "Beta" }),
    ];
    const smaller = { ...row, sandboxId: "sandbox-b", settledAmountMc: 500 };
    const { rerender } = render(
      <SandboxUsageSummary
        scope="task"
        paging={ONE_PAGE}
        loading={false}
        summary={firstPage({ coverage: "complete", sandboxes: [smaller, row] })}
        onSelect={null}
      />,
    );
    const bodyRows = (): (string | null)[][] =>
      within(screen.getByTestId("task-sandbox-usage"))
        .getAllByRole("row")
        .slice(1)
        .map((tableRow) =>
          within(tableRow)
            .getAllByRole("cell")
            .map((cell) => cell.textContent),
        );
    expect(bodyRows().map((cells) => cells[0])).toEqual(["Alpha", "Beta"]);
    rerender(
      <SandboxUsageSummary
        scope="task"
        paging={ONE_PAGE}
        loading
        summary={null}
        onSelect={null}
      />,
    );
    expect(bodyRows()).toEqual([
      ["Alpha", "Loading…", "Loading…", "Loading…"],
      ["Beta", "Loading…", "Loading…", "Loading…"],
    ]);
    expect(screen.getByText("Loading sandbox usage…")).toBeDefined();
    rerender(
      <SandboxUsageSummary
        scope="task"
        paging={ONE_PAGE}
        loading={false}
        summary={firstPage({ coverage: "complete", sandboxes: [smaller] })}
        onSelect={null}
      />,
    );
    expect(bodyRows().map((cells) => cells[0])).toEqual(["Beta"]);
  });

  it("says a task's charges are catching up before any has settled, and draws nothing once a complete report has none", () => {
    const uncharged = { ...row, settledAmountMc: 0 };
    const { rerender } = render(
      <SandboxUsageSummary
        scope="task"
        paging={ONE_PAGE}
        loading={false}
        summary={firstPage({ coverage: "partial", sandboxes: [uncharged] })}
        onSelect={null}
      />,
    );
    const section = screen.getByTestId("task-sandbox-usage");
    expect(
      within(section).getByRole("heading", { name: "Sandboxes" }),
    ).toBeDefined();
    expect(
      within(section).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
    rerender(
      <SandboxUsageSummary
        scope="task"
        paging={ONE_PAGE}
        loading={false}
        summary={firstPage({ coverage: "complete", sandboxes: [uncharged] })}
        onSelect={null}
      />,
    );
    expect(screen.queryByTestId("task-sandbox-usage")).toBeNull();
  });

  it("keeps a renamed sandbox's new name while the report reloads", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    const answered = firstPage({ coverage: "complete", sandboxes: [row] });
    const { rerender } = render(
      <SandboxUsageSummary
        scope="task"
        paging={ONE_PAGE}
        loading={false}
        summary={answered}
        onSelect={null}
      />,
    );
    expect(screen.getByRole("row", { name: /Alpha/ })).toBeDefined();
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Beta" }),
    ];
    rerender(
      <SandboxUsageSummary
        scope="task"
        paging={ONE_PAGE}
        loading={false}
        summary={answered}
        onSelect={null}
      />,
    );
    expect(screen.getByRole("row", { name: /Beta/ })).toBeDefined();
    rerender(
      <SandboxUsageSummary
        scope="task"
        paging={ONE_PAGE}
        loading
        summary={null}
        onSelect={null}
      />,
    );
    expect(screen.getByRole("row", { name: /Beta/ })).toBeDefined();
    expect(screen.queryByText("Alpha")).toBeNull();
  });
});
