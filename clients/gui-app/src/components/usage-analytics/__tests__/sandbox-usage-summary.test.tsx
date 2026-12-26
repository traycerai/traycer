import { cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import { taskSandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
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

/** A task's first page of these rows, as the server answers it. */
function taskPage(
  report: Pick<HostSandboxUsageSummaryResponse, "coverage" | "sandboxes">,
): HostSandboxUsageSummaryResponse {
  return taskSandboxUsageAnswer(
    { page: { limit: 10, cursor: null, sortBy: "charge" }, sandboxId: null },
    summary(report),
  );
}

/**
 * The account report as the panel draws it. With no client its resources
 * reads never start; the panel suite drives those.
 */
function account(report: HostSandboxUsageSummaryResponse | null): ReactNode {
  return (
    <SandboxUsageSummary
      scope="account"
      summary={report}
      client={null}
      owner={{ kind: "mine" }}
      windowDays={30}
      timezone="UTC"
    />
  );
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

/** The amount drawn under "Sandbox charges". */
function chargesTotal(): string | null {
  const heading = screen.getByRole("heading", { name: "Sandbox charges" });
  return heading.nextElementSibling?.textContent ?? null;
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

  it("preserves fractional cents and amounts above ten dollars in row and totals", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderAccount(summary({ sandboxes: [{ ...row, settledAmountMc: 12345 }] }));
    expect(chargesTotal()).toBe("$12.345");
    expect(
      within(screen.getByRole("row", { name: /Alpha/ })).getByText("$12.345"),
    ).toBeDefined();
  });

  it("shows partial amounts and durations as unavailable without presenting them as zero", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderAccount(
      summary({
        coverage: "partial",
        sandboxes: [
          {
            ...row,
            settledAmountMc: null,
            awakeMinutes: null,
            suspendedMinutes: null,
          },
        ],
      }),
    );
    expect(chargesTotal()).toBe("Unavailable");
    const cells = within(
      screen.getByRole("row", { name: /Alpha/ }),
    ).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "Alpha",
      "Unavailable",
      "Unavailable",
      "Unavailable",
    ]);
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("shows the partial sandbox total and catching-up message", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
      sandboxSummaryFixture({ id: "sandbox-b", displayName: "Beta" }),
    ];
    renderAccount(
      summary({
        coverage: "partial",
        sandboxes: [
          row,
          { ...row, sandboxId: "sandbox-b", settledAmountMc: null },
        ],
      }),
    );
    expect(
      screen.getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
    expect(chargesTotal()).toBe("$1.25");
    const known = screen.getByRole("row", { name: /Alpha/ });
    expect(within(known).getByText("$1.25")).toBeDefined();
    const unknown = screen.getByRole("row", { name: /Beta/ });
    const cells = within(unknown).getAllByRole("cell");
    expect(cells[3].textContent).toBe("Unavailable");
    expect(unknown.textContent).not.toContain("$0.00");
  });

  it("renders unavailable coverage without a zero or stale rows", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderAccount(summary({ coverage: "unavailable", sandboxes: [row] }));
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
      summary({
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

  it("keeps unknown metadata unavailable and does not offer selection by a guessed name", () => {
    renderAccount(summary({ sandboxes: [row] }));
    const cells = within(screen.getAllByRole("row")[1]).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "Unavailable",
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
    const { rerender } = renderAccount(summary({ sandboxes: [row] }));
    expect(chargesTotal()).toBe("$1.25");
    expect(screen.queryByText("Other")).toBeNull();
    rerender(
      account(
        summary({
          window: { fromAtMs: 200, toAtMs: 300 },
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
        summary={taskPage({ coverage: "complete", sandboxes: [smaller, row] })}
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
        summary={taskPage({ coverage: "complete", sandboxes: [smaller] })}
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
        summary={taskPage({ coverage: "partial", sandboxes: [uncharged] })}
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
        summary={taskPage({ coverage: "complete", sandboxes: [uncharged] })}
        onSelect={null}
      />,
    );
    expect(screen.queryByTestId("task-sandbox-usage")).toBeNull();
  });

  it("keeps a renamed sandbox's new name while the report reloads", () => {
    data.sandboxes = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    const answered = taskPage({ coverage: "complete", sandboxes: [row] });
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
