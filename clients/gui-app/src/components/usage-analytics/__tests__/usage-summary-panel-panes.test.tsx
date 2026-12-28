import { setMobileApp } from "@/lib/mobile-app";
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PERSONAL_ID,
  TEAM_ID,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  type SandboxRequest,
  type SandboxResponse,
  accountAnswer,
  destroyedSandboxReport,
  fixture,
  resetSandboxPanelFixture,
  cleanUpSandboxPanel,
  renderPanel,
  openPane,
  renderSandboxes,
  chargesTotal,
  findChargesTotal,
  chargesSection,
  SELECT_PROMPT,
  resourceAnswer,
} from "@/components/usage-analytics/__tests__/usage-summary-panel-sandbox-harness";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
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
  return accountAnswer({ coverage: "complete", sandboxes });
}

/** `count` sandboxes named `Box <n>`, sandbox `n` charged `n` tenths of a dollar. */
function boxes(prefix: string, count: number): SandboxResponse["sandboxes"] {
  const rows = Array.from({ length: count }, (_, index) =>
    chargedRow(`${prefix}-${index + 1}`, (index + 1) * 100),
  );
  fixture.accountSandboxRows = [
    ...fixture.accountSandboxRows,
    ...rows.map((row, index) =>
      sandboxSummaryFixture({
        id: row.sandboxId,
        displayName: `${prefix} ${index + 1}`,
      }),
    ),
  ];
  return rows;
}

/** The names of `boxes`, from `from` down to `to`. */
function boxNames(prefix: string, from: number, to: number): string[] {
  return Array.from(
    { length: from - to + 1 },
    (_, index) => `${prefix} ${from - index}`,
  );
}

/** The server's answer to each page of an account holding `sandboxes`. */
function pagesOf(sandboxes: SandboxResponse["sandboxes"]) {
  return (request: SandboxRequest): SandboxResponse =>
    sandboxUsageAnswer(request, {
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes,
    });
}

function pageRead(environmentId: string, cursor: string | null) {
  return {
    epicId: null,
    owner: { kind: "environment", environmentId },
    page: { limit: 10, cursor, sortBy: "charge" },
    sandboxId: null,
  };
}

function showMore(): HTMLElement {
  return screen.getByRole("button", { name: "Show more" });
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

  it("reads ten sandboxes at a time and totals all of them from the first page", async () => {
    const sandboxes = boxes("Box", 23);
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = renderPanel(null);
    setSandboxReply(pagesOf(sandboxes));
    await openPane("Sandboxes");

    // 100 to 2,300 millicredits, 27,600 in all.
    await screen.findByRole("button", { name: "Box 23" });
    expect(rowNames()).toEqual(boxNames("Box", 23, 14));
    expect(chargesTotal()).toBe("$27.60");

    await user.click(showMore());
    await screen.findByRole("button", { name: "Box 4" });
    expect(rowNames()).toEqual(boxNames("Box", 23, 4));
    expect(chargesTotal()).toBe("$27.60");

    await user.click(showMore());
    await screen.findByRole("button", { name: "Box 1" });
    expect(rowNames()).toEqual(boxNames("Box", 23, 1));
    expect(chargesTotal()).toBe("$27.60");
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    expect(sandboxRequests).toMatchObject([
      pageRead(PERSONAL_ID, null),
      pageRead(PERSONAL_ID, "Box-14"),
      pageRead(PERSONAL_ID, "Box-4"),
    ]);
  });

  it("takes the figure from the report's totals, not from the rows read", async () => {
    fixture.initialSandboxReply = {
      ...completeReport([chargedRow("sandbox-a", 1250)]),
      totals: { settledAmountMc: 99_000, sandboxCount: 40, days: [] },
      nextCursor: "sandbox-a",
    };
    const { sandboxRequests } = await renderSandboxes();

    await findChargesTotal("$99.00");
    expect(rowNames()).toEqual(["Alpha"]);
    expect(showMore()).toBeDefined();
    expect(sandboxRequests).toMatchObject([pageRead(PERSONAL_ID, null)]);
  });

  it("keeps the rows and figure when a later page fails, and reads that page again", async () => {
    const answer = pagesOf(boxes("Box", 12));
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = renderPanel(null);
    setSandboxReply((request) =>
      request.page?.cursor === null
        ? answer(request)
        : Promise.reject(
            new HostRpcError({
              code: "RPC_ERROR",
              message: "Sandbox usage is unavailable",
              requestId: "sandbox-read",
              method: "host.usage.sandboxSummary",
              fatalDetails: null,
            }),
          ),
    );
    await openPane("Sandboxes");
    await screen.findByRole("button", { name: "Box 12" });

    await user.click(showMore());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't load more sandboxes.",
    );
    expect(rowNames()).toEqual(boxNames("Box", 12, 3));
    expect(chargesTotal()).toBe("$7.80");
    expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();

    setSandboxReply(answer);
    await user.click(showMore());
    await screen.findByRole("button", { name: "Box 1" });
    expect(rowNames()).toEqual(boxNames("Box", 12, 1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sandboxRequests).toMatchObject([
      pageRead(PERSONAL_ID, null),
      pageRead(PERSONAL_ID, "Box-3"),
      pageRead(PERSONAL_ID, "Box-3"),
    ]);
  });

  it("starts again at the first page for another owner or period", async () => {
    const personal = pagesOf(boxes("Mine", 12));
    const team = pagesOf(boxes("Team", 12));
    const week = pagesOf(boxes("Week", 12));
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = renderPanel(null);
    setSandboxReply((request) => {
      if (request.windowDays === 7) return week(request);
      return request.owner?.kind === "environment" &&
        request.owner.environmentId === TEAM_ID
        ? team(request)
        : personal(request);
    });
    await openPane("Sandboxes");
    await screen.findByRole("button", { name: "Mine 12" });
    await user.click(showMore());
    await screen.findByRole("button", { name: "Mine 1" });

    await user.click(screen.getByTestId("usage-owner-picker"));
    await user.click(
      await screen.findByTestId(`usage-owner-option-${TEAM_ID}`),
    );
    await screen.findByRole("button", { name: "Team 12" });
    expect(rowNames()).toEqual(boxNames("Team", 12, 3));
    expect(sandboxRequests.at(-1)).toMatchObject(pageRead(TEAM_ID, null));

    await user.click(showMore());
    await screen.findByRole("button", { name: "Team 1" });
    await user.click(screen.getByTestId("usage-window-7"));
    await screen.findByRole("button", { name: "Week 12" });
    expect(rowNames()).toEqual(boxNames("Week", 12, 3));
    expect(sandboxRequests.at(-1)).toMatchObject({
      ...pageRead(TEAM_ID, null),
      windowDays: 7,
    });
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
