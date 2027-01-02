import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PERSONAL_ACCOUNT,
  TEAM_ACCOUNT,
  TEAM_ID,
} from "./usage-summary-fixtures";
import {
  accountAnswer,
  cleanUpSandboxPanel,
  fixture,
  renderPanel,
  resetSandboxPanelFixture,
  resourceAnswer,
  SELECT_PROMPT,
} from "./usage-summary-panel-sandbox-harness";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { setMobileApp } from "@/lib/mobile-app";
import {
  clearUsagePageRequest,
  requestUsageSandboxesPage,
  useUsagePageRequestStore,
  type UsageSandboxesNavigationRequest,
} from "@/stores/usage-analytics/usage-page-request-store";

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: fixture.accountSandboxRows },
    isSuccess: true,
    isError: false,
  }),
}));

const REQUEST: UsageSandboxesNavigationRequest = {
  owner: { kind: "mine" },
  windowDays: 7,
  sandboxId: "sbx-1",
};

beforeEach(() => {
  resetSandboxPanelFixture();
  clearUsagePageRequest();
  fixture.accountSandboxRows = [
    sandboxSummaryFixture({ id: "sbx-1", displayName: "Alpha" }),
  ];
  fixture.account = { ...PERSONAL_ACCOUNT, owner: { kind: "mine" } };
  fixture.initialSandboxReply = accountAnswer({
    coverage: "complete",
    sandboxes: [
      {
        sandboxId: "sbx-1",
        settledAmountMc: 1_250,
        awakeMinutes: 35,
        suspendedMinutes: 8,
        label: null,
        lifetimeAwakeMinutes: 900,
        days: [],
      },
    ],
  });
});

afterEach(() => {
  clearUsagePageRequest();
  cleanUpSandboxPanel();
});

async function expectRequestedPage(): Promise<void> {
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Alpha" })
        .getAttribute("aria-current"),
    ).toBe("true"),
  );
  expect(
    screen.getByRole("tab", { name: "Sandboxes" }).getAttribute("data-state"),
  ).toBe("active");
  expect(
    screen.getByRole("tab", { name: "7 days" }).getAttribute("data-state"),
  ).toBe("active");
  expect(useUsagePageRequestStore.getState().request).toBeNull();
}

/** The sandbox ids of the rows marked as selected. */
function markedRows(): (string | null)[] {
  return Array.from(
    document.querySelectorAll('tr[aria-current="true"]'),
    (row) => row.getAttribute("data-sandbox-row-id"),
  );
}

describe("opening Settings › Usage on a requested sandbox", () => {
  const DAILY_CHART = "usage-selected-sandbox-cost-chart";

  it("shows the requested sandbox's cost per day in the installed mobile app, with no resource reads or charts", async () => {
    setMobileApp(true);
    requestUsageSandboxesPage(REQUEST);

    renderPanel(null);

    expect(await screen.findByTestId(DAILY_CHART)).toBeDefined();
    expect(markedRows()).toEqual(["sbx-1"]);
    expect(screen.getByRole("heading", { name: "Alpha" })).toBeDefined();
    expect(fixture.resourceRequests).toHaveLength(0);
    expect(screen.queryByText("CPU")).toBeNull();
    expect(screen.queryByText(SELECT_PROMPT)).toBeNull();
  });

  it("shows the requested sandbox's cost per day where resource charts are not offered", async () => {
    // Only the roster says so, so nothing but its answer withholds the charts.
    fixture.resourceReply = (request) =>
      request.scope.kind === "owner"
        ? { ...resourceAnswer, coverage: "not-offered" }
        : resourceAnswer;
    requestUsageSandboxesPage(REQUEST);

    renderPanel(null);

    expect(await screen.findByTestId(DAILY_CHART)).toBeDefined();
    await waitFor(() => {
      expect(
        fixture.resourceRequests.map((request) => request.scope.kind),
      ).toContain("owner");
      expect(screen.queryByText("CPU")).toBeNull();
    });
    expect(markedRows()).toEqual(["sbx-1"]);
    expect(screen.queryByText(SELECT_PROMPT)).toBeNull();
  });

  /** Two charged sandboxes, Alpha (`sbx-1`) and Beta (`sbx-2`). */
  function chargeAlphaAndBeta(): void {
    fixture.accountSandboxRows = [
      sandboxSummaryFixture({ id: "sbx-1", displayName: "Alpha" }),
      sandboxSummaryFixture({ id: "sbx-2", displayName: "Beta" }),
    ];
    fixture.initialSandboxReply = accountAnswer({
      coverage: "complete",
      sandboxes: ["sbx-1", "sbx-2"].map((sandboxId) => ({
        sandboxId,
        settledAmountMc: 1_250,
        awakeMinutes: 35,
        suspendedMinutes: 8,
        label: null,
        lifetimeAwakeMinutes: 900,
        days: [],
      })),
    });
  }

  it("keeps a later pick across a visit to Models", async () => {
    chargeAlphaAndBeta();
    const user = userEvent.setup();
    requestUsageSandboxesPage(REQUEST);
    renderPanel(null);
    await waitFor(() => expect(markedRows()).toEqual(["sbx-1"]));
    await user.click(screen.getByRole("button", { name: "Beta" }));

    await user.click(screen.getByRole("tab", { name: "Models" }));
    expect(markedRows()).toEqual([]);
    await user.click(screen.getByRole("tab", { name: "Sandboxes" }));

    await waitFor(() => expect(markedRows()).toEqual(["sbx-2"]));
  });

  it("applies each request to an open pane once, a repeat and See all included", async () => {
    chargeAlphaAndBeta();
    const user = userEvent.setup();
    requestUsageSandboxesPage(REQUEST);
    renderPanel(null);
    await waitFor(() => expect(markedRows()).toEqual(["sbx-1"]));

    await user.click(screen.getByRole("button", { name: "Beta" }));
    expect(markedRows()).toEqual(["sbx-2"]);

    act(() => requestUsageSandboxesPage(REQUEST));
    await waitFor(() => expect(markedRows()).toEqual(["sbx-1"]));

    act(() => requestUsageSandboxesPage({ ...REQUEST, sandboxId: null }));
    await waitFor(() => expect(markedRows()).toEqual([]));
  });

  it("opens a request for another account on its period, selects no sandbox and keeps the picked account", async () => {
    fixture.account = TEAM_ACCOUNT;
    requestUsageSandboxesPage(REQUEST);

    const { sandboxRequests } = renderPanel(null);

    expect(await screen.findByRole("button", { name: "Alpha" })).toBeDefined();
    expect(
      screen.getByRole("tab", { name: "Sandboxes" }).getAttribute("data-state"),
    ).toBe("active");
    expect(
      screen.getByRole("tab", { name: "7 days" }).getAttribute("data-state"),
    ).toBe("active");
    expect(markedRows()).toEqual([]);
    expect(
      screen
        .getByRole("button", { name: "Alpha" })
        .getAttribute("aria-current"),
    ).not.toBe("true");
    for (const request of sandboxRequests) {
      expect(request.owner).toEqual({
        kind: "environment",
        environmentId: TEAM_ID,
      });
      expect(request.sandboxId).toBeNull();
    }
    expect(useUsagePageRequestStore.getState().request).toBeNull();
  });

  it("mounts on the Sandboxes pane with the period and sandbox, then clears the request", async () => {
    requestUsageSandboxesPage(REQUEST);

    const { sandboxRequests } = renderPanel(null);

    await expectRequestedPage();
    expect(sandboxRequests.at(-1)).toMatchObject({
      owner: { kind: "mine" },
      windowDays: 7,
    });
  });

  it("moves an already open page to the request", async () => {
    const { sandboxRequests } = renderPanel(null);
    expect(
      screen.getByRole("tab", { name: "Models" }).getAttribute("data-state"),
    ).toBe("active");

    act(() => requestUsageSandboxesPage(REQUEST));

    await expectRequestedPage();
    expect(sandboxRequests.at(-1)).toMatchObject({
      owner: { kind: "mine" },
      windowDays: 7,
    });
  });
});
