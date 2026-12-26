import { setMobileApp } from "@/lib/mobile-app";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PERSONAL_ID,
  TEAM_ID,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  type SandboxResponse,
  destroyedSandboxReport,
  fixture,
  resetSandboxPanelFixture,
  cleanUpSandboxPanel,
  renderPanel,
  openPane,
  renderSandboxes,
  findChargesTotal,
  chargesSection,
  SELECT_PROMPT,
  resourceAnswer,
} from "@/components/usage-analytics/__tests__/usage-summary-panel-sandbox-harness";
import { UNPAGED_SANDBOX_ANSWER } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import userEvent from "@testing-library/user-event";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

// The real one draws nothing without a host runtime; its own suite covers it.
// Here only which sandbox the pane asks it for matters.
vi.mock("@/components/usage-analytics/historical-sandbox-details", () => ({
  HistoricalSandboxDetails: (props: {
    readonly sandboxId: string;
    readonly label: string;
  }) => (
    <p data-testid="historical-details">
      {props.sandboxId} {props.label}
    </p>
  ),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: { sandboxes: fixture.accountSandboxRows },
    isSuccess: !fixture.accountSandboxListError,
    isError: fixture.accountSandboxListError,
  }),
}));

/** The sandbox names in the table, in the order drawn. */
function rowNames(): (string | null)[] {
  return within(chargesSection())
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0].textContent);
}

function chargedRow(
  sandboxId: string,
  settledAmountMc: number | null,
): SandboxResponse["sandboxes"][number] {
  return {
    sandboxId,
    settledAmountMc,
    awakeMinutes: 35,
    suspendedMinutes: 8,
    lifetimeAwakeMinutes: 900,
    days: [],
  };
}

function completeReport(
  sandboxes: SandboxResponse["sandboxes"],
): SandboxResponse {
  return { ...UNPAGED_SANDBOX_ANSWER, coverage: "complete", sandboxes };
}

/** Every resources read fails until a test sets another reply. */
function failResourcesRead(): void {
  fixture.resourceReply = () => {
    throw new HostRpcError({
      code: "RPC_ERROR",
      message: "Unavailable",
      requestId: "resources-read",
      method: "host.usage.sandboxResources",
      fatalDetails: null,
    });
  };
}

const NAMES_FAILED = "Couldn't load some sandbox names.";

function sandboxReads(): readonly string[] {
  return fixture.resourceRequests.flatMap((request) =>
    request.scope.kind === "sandbox" ? [request.scope.sandboxId] : [],
  );
}

beforeEach(() => {
  resetSandboxPanelFixture();
});
afterEach(cleanUpSandboxPanel);

describe("usage panel panes", () => {
  it("reads no resources and offers no selection in installed mobile", async () => {
    setMobileApp(true);
    const { queryClient } = await renderSandboxes();
    await findChargesTotal("$1.25");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(
      within(chargesSection()).getByRole("row", { name: /Alpha/ }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Alpha" })).toBeNull();
    expect(screen.queryByText(SELECT_PROMPT)).toBeNull();
    expect(fixture.resourceRequests).toHaveLength(0);
  });

  it("draws the picked sandbox's charts, and only after one is picked", async () => {
    fixture.initialSandboxReply = completeReport([
      chargedRow("sandbox-a", 1250),
      chargedRow("sandbox-b", 500),
    ]);
    const user = userEvent.setup();
    await renderSandboxes();

    expect(await screen.findByText(SELECT_PROMPT)).toBeDefined();
    await waitFor(() => expect(fixture.resourceRequests).toHaveLength(1));
    expect(fixture.resourceRequests[0].scope).toEqual({
      kind: "owner",
      owner: { kind: "environment", environmentId: PERSONAL_ID },
    });
    expect(screen.queryByText("CPU")).toBeNull();

    const alpha = screen.getByRole("button", { name: "Alpha" });
    await user.click(alpha);
    expect(alpha.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("heading", { name: "Alpha" })).toBeDefined();
    expect(screen.getByText("CPU")).toBeDefined();
    expect(screen.queryByText(SELECT_PROMPT)).toBeNull();
    await waitFor(() => expect(sandboxReads()).toEqual(["sandbox-a"]));

    const beta = screen.getByRole("button", { name: "Beta" });
    await user.click(beta);
    expect(beta.getAttribute("aria-current")).toBe("true");
    expect(alpha.getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("heading", { name: "Beta" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Alpha" })).toBeNull();
    await waitFor(() =>
      expect(sandboxReads()).toEqual(["sandbox-a", "sandbox-b"]),
    );
  });

  it("names a destroyed sandbox from the roster and lets it be picked", async () => {
    fixture.accountSandboxRows = [];
    fixture.initialSandboxReply = destroyedSandboxReport(750);
    fixture.resourceReply = () => ({
      ...resourceAnswer,
      sandboxes: [{ sandboxId: "destroyed-sandbox", label: "Archive" }],
    });
    const user = userEvent.setup();
    await renderSandboxes();

    await user.click(await screen.findByRole("button", { name: "Archive" }));
    expect(screen.getByRole("heading", { name: "Archive" })).toBeDefined();
    expect(screen.getByTestId("historical-details").textContent).toBe(
      "destroyed-sandbox Archive",
    );
    expect(screen.getByText("CPU")).toBeDefined();
    await waitFor(() => expect(sandboxReads()).toEqual(["destroyed-sandbox"]));
  });

  it("drops a pick while the period's report lacks it and restores it when the period returns", async () => {
    const user = userEvent.setup();
    const { setSandboxReply } = renderPanel(null);
    setSandboxReply((request) =>
      completeReport(
        request.windowDays === 30
          ? [chargedRow("sandbox-a", 1250), chargedRow("sandbox-b", 500)]
          : [chargedRow("sandbox-b", 250)],
      ),
    );
    await openPane("Sandboxes");
    await user.click(await screen.findByRole("button", { name: "Alpha" }));
    await waitFor(() => expect(sandboxReads()).toEqual(["sandbox-a"]));

    await user.click(screen.getByTestId("usage-window-7"));
    await findChargesTotal("$0.25");
    expect(screen.getByText(SELECT_PROMPT)).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Alpha" })).toBeNull();
    expect(screen.queryByText("CPU")).toBeNull();
    expect(sandboxReads()).toEqual(["sandbox-a"]);

    await user.click(screen.getByTestId("usage-window-30"));
    expect(await screen.findByRole("heading", { name: "Alpha" })).toBeDefined();
  });

  it("offers no selection where the resources read is not offered", async () => {
    fixture.resourceReply = () => ({
      ...resourceAnswer,
      coverage: "not-offered",
    });
    const { queryClient } = await renderSandboxes();
    await findChargesTotal("$1.25");
    await waitFor(() => expect(fixture.resourceRequests).toHaveLength(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Alpha" })).toBeNull(),
    );
    expect(
      within(chargesSection()).getByRole("row", { name: /Alpha/ }),
    ).toBeDefined();
    expect(screen.queryByText(SELECT_PROMPT)).toBeNull();
  });

  it("reads the caller's own resources when the owner is No environment", async () => {
    fixture.ownerControl = { kind: "fixed", owner: { kind: "none" } };
    await renderSandboxes();
    await waitFor(() => expect(fixture.resourceRequests).toHaveLength(1));
    expect(fixture.resourceRequests[0].scope).toEqual({
      kind: "owner",
      owner: { kind: "mine" },
    });
  });

  it("draws ten sandboxes at a time, largest charge first and unknown last", async () => {
    // Reported smallest first behind an unknown one, so the order drawn is
    // the pane's own.
    const ids = Array.from({ length: 20 }, (_, index) => String(index + 1));
    fixture.accountSandboxRows = ["unknown", ...ids].map((id) =>
      sandboxSummaryFixture({ id, displayName: `Box ${id}` }),
    );
    fixture.initialSandboxReply = completeReport([
      chargedRow("unknown", null),
      ...ids.map((id) => chargedRow(id, Number(id) * 100)),
    ]);
    const largestFirst = [
      ...ids.toReversed().map((id) => `Box ${id}`),
      "Box unknown",
    ];
    const user = userEvent.setup();
    await renderSandboxes();

    await screen.findByRole("button", { name: "Box 20" });
    expect(rowNames()).toEqual(largestFirst.slice(0, 10));
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(rowNames()).toEqual(largestFirst.slice(0, 20));
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(rowNames()).toEqual(largestFirst);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    // Another owner's list starts at ten again.
    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await screen.findByRole("button", { name: "Box 20" });
    expect(rowNames()).toEqual(largestFirst.slice(0, 10));
  });

  it("opens on Models and keeps the computer filter and image actions there", async () => {
    const user = userEvent.setup();
    const { sandboxRequests } = renderPanel(null);
    await screen.findByTestId("usage-cost-figure");
    expect(
      screen.getByRole("tab", { name: "Models" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(sandboxRequests).toEqual([]);
    expect(fixture.resourceRequests).toEqual([]);
    expect(screen.getByTestId("usage-download-image")).toBeDefined();

    await user.click(screen.getByTestId("usage-host-filter"));
    await user.click(
      await screen.findByTestId("usage-host-filter-option-host-a"),
    );
    const picked = screen.getByTestId("usage-host-filter").textContent;
    expect(picked).not.toContain("All computers");

    await openPane("Sandboxes");
    await findChargesTotal("$1.25");
    expect(screen.queryByTestId("usage-host-filter")).toBeNull();
    expect(screen.queryByTestId("usage-copy-image")).toBeNull();
    expect(screen.queryByTestId("usage-download-image")).toBeNull();
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    expect(screen.getByTestId("usage-owner-picker")).toBeDefined();
    expect(screen.getByTestId("usage-date-range-label")).toBeDefined();
    expect(rowNames()).toEqual(["Alpha"]);
    expect(sandboxRequests).toHaveLength(1);
    expect(sandboxRequests[0]).not.toHaveProperty("hostId");

    await openPane("Models");
    expect(screen.getByTestId("usage-host-filter").textContent).toBe(picked);
    expect(
      screen.queryByRole("heading", { name: "Sandbox charges" }),
    ).toBeNull();
  });

  it("draws no figure that adds model cost to sandbox charges, on either pane", async () => {
    await renderSandboxes();
    await findChargesTotal("$1.25");
    // $4.00 of model cost and $1.25 of charges.
    expect(document.body.textContent).not.toContain("5.25");
    await openPane("Models");
    expect(
      (await screen.findByTestId("usage-cost-figure")).textContent,
    ).toContain("$4.00");
    expect(document.body.textContent).not.toContain("5.25");
  });

  it("keeps an unnamed row and retries the failed roster read that would name it", async () => {
    fixture.accountSandboxRows = [];
    fixture.initialSandboxReply = destroyedSandboxReport(750);
    failResourcesRead();
    const user = userEvent.setup();
    await renderSandboxes();

    expect(await screen.findByText(NAMES_FAILED)).toBeDefined();
    expect(rowNames()).toEqual(["Unavailable"]);
    expect(
      within(chargesSection()).getByRole("row", { name: /Unavailable/ })
        .textContent,
    ).toContain("$0.75");

    fixture.resourceReply = () => ({
      ...resourceAnswer,
      sandboxes: [{ sandboxId: "destroyed-sandbox", label: "Archive" }],
    });
    await user.click(
      screen.getByRole("button", { name: "Retry sandbox names" }),
    );
    expect(
      await screen.findByRole("button", { name: "Archive" }),
    ).toBeDefined();
    expect(screen.queryByText(NAMES_FAILED)).toBeNull();
    expect(
      fixture.resourceRequests.map((request) => request.scope.kind),
    ).toEqual(["owner", "owner"]);
  });

  it("says nothing of a failed roster read when the account list names every row", async () => {
    failResourcesRead();
    const user = userEvent.setup();
    const { queryClient } = await renderSandboxes();
    await findChargesTotal("$1.25");
    await waitFor(() => expect(fixture.resourceRequests).toHaveLength(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    // Picking a row draws the pane again, from the failed read as it now is.
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(screen.getByRole("heading", { name: "Alpha" })).toBeDefined();
    expect(screen.queryByText(NAMES_FAILED)).toBeNull();
  });

  it("dates Sandboxes from the charges read when the model read has no days", async () => {
    const user = userEvent.setup();
    const { sandboxRequests, queryClient, setModelReply, setSandboxReply } =
      renderPanel(null);
    await screen.findByTestId("usage-cost-figure");
    setModelReply(() =>
      Promise.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "Unavailable",
          requestId: "model-read",
          method: "host.usage.summary",
          fatalDetails: null,
        }),
      ),
    );
    // A period with nothing cached, so the model read has no answer to keep.
    await user.click(screen.getByTestId("usage-window-7"));
    await screen.findByTestId("usage-error-card");
    const label = () =>
      screen.getByTestId("usage-date-range-label").textContent;
    expect(label()).toBe("");

    // Local midnight, so the days are the same in any time zone. `toAtMs` is
    // exclusive: March 10 is the last day.
    setSandboxReply(() => ({
      ...completeReport([chargedRow("sandbox-a", 1250)]),
      window: {
        fromAtMs: new Date(2026, 2, 4).getTime(),
        toAtMs: new Date(2026, 2, 11).getTime(),
      },
    }));
    await openPane("Sandboxes");
    await findChargesTotal("$1.25");
    expect(label()).toBe("Mar 4 – Mar 10, 2026");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(sandboxRequests).toHaveLength(1);

    await openPane("Models");
    expect(label()).toBe("");
  });
});
