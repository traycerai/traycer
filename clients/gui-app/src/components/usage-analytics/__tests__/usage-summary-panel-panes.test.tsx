import { setMobileApp } from "@/lib/mobile-app";
import { act, screen, waitFor, within } from "@testing-library/react";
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
  sandboxDailyAnswer,
} from "@/components/usage-analytics/__tests__/usage-summary-panel-sandbox-harness";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import userEvent from "@testing-library/user-event";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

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
  return within(screen.getByTestId("usage-sandboxes-highest-charges"))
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

const DAILY_PROMPT = "Select a sandbox to see its cost per day.";

/** A host that answers sandbox charges as `@1.0`, without daily totals. */
function negotiateSandboxSummaryV1(): void {
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "host.usage.summary": { major: 1, minor: 0 },
    "host.usage.sandboxSummary": { major: 1, minor: 0 },
    "host.usage.sandboxResources": { major: 1, minor: 0 },
  });
}

/** The amounts in a daily chart's accessible table, added up in millicredits. */
function chartTableTotalMc(testId: string): number {
  return within(screen.getByTestId(`${testId}-table`))
    .getAllByRole("row")
    .slice(1)
    .reduce((sum, row) => {
      const amount = within(row).getAllByRole("cell")[1].textContent;
      return sum + Math.round(Number(amount.replace("$", "")) * 1000);
    }, 0);
}

/**
 * Alpha's charge over two days of a week. The second day holds 500 of it, and
 * the week ends before March `endDay`.
 */
function datedAlphaReport(
  settledAmountMc: number,
  endDay: number,
): SandboxResponse {
  return {
    ...completeReport([
      {
        ...chargedRow("sandbox-a", settledAmountMc),
        days: [
          { date: "2026-03-08", settledAmountMc: settledAmountMc - 500 },
          { date: "2026-03-10", settledAmountMc: 500 },
        ],
      },
    ]),
    window: {
      fromAtMs: new Date(2026, 2, endDay - 7).getTime(),
      toAtMs: new Date(2026, 2, endDay).getTime(),
    },
  };
}

/** A page as the server answers it: its rows carry no days. */
function withoutRowDays(report: SandboxResponse): SandboxResponse {
  return {
    ...report,
    sandboxes: report.sandboxes.map((row) => ({ ...row, days: [] })),
  };
}

function singleSandboxRead(sandboxId: string) {
  return {
    epicId: null,
    owner: { kind: "environment", environmentId: PERSONAL_ID },
    page: null,
    sandboxId,
  };
}

/**
 * One page of an account whose Alpha is charged `alphaMc` and Beta 500: Alpha
 * is on the first page, Beta on the one after `cursor-2`.
 */
function accountPage(
  alphaMc: number,
  cursor: string | null,
  nextCursor: string | null,
): SandboxResponse {
  const report = withoutRowDays(datedAlphaReport(alphaMc, 11));
  return {
    ...report,
    sandboxes:
      cursor === null ? report.sandboxes : [chargedRow("sandbox-b", 500)],
    totals: {
      settledAmountMc: alphaMc + 500,
      sandboxCount: 2,
      days: [
        { date: "2026-03-08", settledAmountMc: alphaMc - 500 },
        { date: "2026-03-10", settledAmountMc: 1000 },
      ],
    },
    nextCursor,
  };
}

/**
 * The Sandboxes pane over `page`'s list, where Alpha's own read always says
 * 1500, so a row priced at 1250 disagrees with it.
 */
async function renderAlphaPricedAt1500(
  page: (cursor: string | null) => SandboxResponse | Promise<SandboxResponse>,
): Promise<readonly SandboxRequest[]> {
  const { sandboxRequests, setSandboxReply } = renderPanel(null);
  setSandboxReply((request) =>
    request.page === null
      ? sandboxDailyAnswer(request, datedAlphaReport(1500, 11))
      : page(request.page.cursor),
  );
  await openPane("Sandboxes");
  return sandboxRequests;
}

function retryDailyCost(): HTMLElement {
  return screen.getByRole("button", { name: "Retry sandbox daily cost" });
}

/** The two places that draw no resource charts, with their resources reads. */
const UNCHARTED_CASES = [
  {
    where: "in the installed mobile app",
    arrange: () => setMobileApp(true),
    resourceScopes: [],
  },
  {
    where: "where the resources read is not offered",
    arrange: () => {
      fixture.resourceReply = () => ({
        ...resourceAnswer,
        coverage: "not-offered",
      });
    },
    resourceScopes: ["owner"],
  },
];

beforeEach(() => {
  resetSandboxPanelFixture();
});
afterEach(cleanUpSandboxPanel);

describe("usage panel panes", () => {
  it.each(UNCHARTED_CASES)(
    "shows only a picked sandbox's cost per day $where",
    async ({ arrange, resourceScopes }) => {
      arrange();
      const user = userEvent.setup();
      const { sandboxRequests, queryClient } = await renderSandboxes();

      expect(await screen.findByText(DAILY_PROMPT)).toBeDefined();
      expect(screen.queryByText(SELECT_PROMPT)).toBeNull();
      await user.click(screen.getByRole("button", { name: "Alpha" }));

      expect(
        await screen.findByTestId("usage-selected-sandbox-cost-chart"),
      ).toBeDefined();
      expect(sandboxRequests.at(-1)).toMatchObject(
        singleSandboxRead("sandbox-a"),
      );
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.queryByText("CPU")).toBeNull();
      expect(screen.queryByText(DAILY_PROMPT)).toBeNull();
      expect(
        fixture.resourceRequests.map((request) => request.scope.kind),
      ).toEqual(resourceScopes);
    },
  );

  it.each(UNCHARTED_CASES)(
    "offers no selection on a @1.0 host $where",
    async ({ arrange, resourceScopes }) => {
      arrange();
      negotiateSandboxSummaryV1();
      const { sandboxRequests, queryClient } = await renderSandboxes();
      await findChargesTotal("$1.25");
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));

      await waitFor(() =>
        expect(screen.queryByRole("button", { name: "Alpha" })).toBeNull(),
      );
      expect(
        within(chargesSection()).getByRole("row", { name: /Alpha/ }),
      ).toBeDefined();
      expect(screen.queryByText(SELECT_PROMPT)).toBeNull();
      expect(screen.queryByText(DAILY_PROMPT)).toBeNull();
      expect(screen.queryByTestId("usage-selected-sandbox")).toBeNull();
      expect(sandboxRequests).toHaveLength(1);
      expect(
        fixture.resourceRequests.map((request) => request.scope.kind),
      ).toEqual(resourceScopes);
    },
  );

  it("draws the owner's cost per day above the highest charges", async () => {
    fixture.initialSandboxReply = datedAlphaReport(1250, 11);
    await renderSandboxes();

    const chart = await screen.findByTestId("usage-sandboxes-cost-chart");
    expect(
      chart.compareDocumentPosition(
        screen.getByTestId("usage-sandboxes-highest-charges"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(chartTableTotalMc("usage-sandboxes-cost-chart")).toBe(1250);
    expect(
      screen.queryByTestId("usage-sandboxes-daily-unavailable"),
    ).toBeNull();
  });

  it.each([
    {
      why: "a @1.0 host",
      arrange: negotiateSandboxSummaryV1,
      report: datedAlphaReport(1250, 11),
    },
    {
      why: "daily totals that do not add up to the period's charge",
      arrange: () => undefined,
      report: {
        ...datedAlphaReport(1250, 11),
        totals: {
          settledAmountMc: 1250,
          sandboxCount: 1,
          days: [{ date: "2026-03-10", settledAmountMc: 500 }],
        },
      },
    },
  ])(
    "says the daily breakdown is unavailable for $why",
    async ({ arrange, report }) => {
      arrange();
      fixture.initialSandboxReply = report;
      await renderSandboxes();
      await findChargesTotal("$1.25");

      expect(
        screen.getByTestId("usage-sandboxes-daily-unavailable").textContent,
      ).toBe("Daily breakdown unavailable.");
      expect(screen.queryByTestId("usage-sandboxes-cost-chart")).toBeNull();
    },
  );

  it("draws the picked sandbox's cost per day, adding up to its charge, above its resources", async () => {
    const report = datedAlphaReport(1250, 11);
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = renderPanel(null);
    setSandboxReply((request) =>
      request.page === null
        ? sandboxDailyAnswer(request, report)
        : withoutRowDays(report),
    );
    await openPane("Sandboxes");

    await user.click(await screen.findByRole("button", { name: "Alpha" }));

    const chart = await screen.findByTestId(
      "usage-selected-sandbox-cost-chart",
    );
    expect(sandboxRequests.at(-1)).toMatchObject(
      singleSandboxRead("sandbox-a"),
    );
    expect(chartTableTotalMc("usage-selected-sandbox-cost-chart")).toBe(1250);
    expect(
      chart.compareDocumentPosition(screen.getByText("CPU")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it.each([
    {
      why: "priced differently from its row",
      disagreeing: datedAlphaReport(1500, 11),
      healed: datedAlphaReport(1500, 11),
      healedMc: 1500,
    },
    {
      why: "for a window a day later than the page's",
      disagreeing: datedAlphaReport(1250, 12),
      healed: datedAlphaReport(1250, 11),
      healedMc: 1250,
    },
  ])(
    "withholds a daily cost $why, and reads both again on Retry",
    async ({ disagreeing, healed, healedMc }) => {
      let page = datedAlphaReport(1250, 11);
      let detail = disagreeing;
      const user = userEvent.setup();
      const { sandboxRequests, setSandboxReply } = renderPanel(null);
      setSandboxReply((request) =>
        request.page === null
          ? sandboxDailyAnswer(request, detail)
          : withoutRowDays(page),
      );
      await openPane("Sandboxes");
      await user.click(await screen.findByRole("button", { name: "Alpha" }));

      expect(await screen.findByText("Daily cost unavailable.")).toBeDefined();
      expect(
        screen.queryByTestId("usage-selected-sandbox-cost-chart"),
      ).toBeNull();

      page = healed;
      detail = healed;
      const before = sandboxRequests.length;
      await user.click(
        screen.getByRole("button", { name: "Retry sandbox daily cost" }),
      );

      expect(
        await screen.findByTestId("usage-selected-sandbox-cost-chart"),
      ).toBeDefined();
      expect(chartTableTotalMc("usage-selected-sandbox-cost-chart")).toBe(
        healedMc,
      );
      const reread = sandboxRequests.slice(before);
      expect(reread).toHaveLength(2);
      expect(reread).toEqual(
        expect.arrayContaining([
          expect.objectContaining(singleSandboxRead("sandbox-a")),
          expect.objectContaining({ sandboxId: null }),
        ]),
      );
    },
  );

  it("keeps the focused Retry mounted and busy while a failed daily read is read again", async () => {
    const report = datedAlphaReport(1250, 11);
    const held = Promise.withResolvers<SandboxResponse>();
    let refuseSingle = true;
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = renderPanel(null);
    setSandboxReply((request) => {
      if (request.page !== null) return withoutRowDays(report);
      return refuseSingle
        ? Promise.reject(
            new HostRpcError({
              code: "FORBIDDEN",
              message: "Access denied",
              requestId: "sandbox-read",
              method: "host.usage.sandboxSummary",
              fatalDetails: null,
            }),
          )
        : held.promise;
    });
    await openPane("Sandboxes");
    await user.click(await screen.findByRole("button", { name: "Alpha" }));
    const retry = await screen.findByRole("button", {
      name: "Retry sandbox daily cost",
    });

    refuseSingle = false;
    const before = sandboxRequests.length;
    retry.focus();
    await user.click(retry);
    await waitFor(() => expect(sandboxRequests).toHaveLength(before + 1));

    expect(
      screen.getByRole("button", { name: "Retry sandbox daily cost" }),
    ).toBe(retry);
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(
      screen.queryByTestId("usage-selected-sandbox-cost-loading"),
    ).toBeNull();

    await act(async () => {
      held.resolve(sandboxDailyAnswer(sandboxRequests[before], report));
      await held.promise;
    });
    expect(
      await screen.findByTestId("usage-selected-sandbox-cost-chart"),
    ).toBeDefined();
  });

  it("says a sandbox's daily cost is unavailable and reads it again on Retry", async () => {
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = renderPanel(null);
    const report = datedAlphaReport(1250, 11);
    let refuseSingle = true;
    setSandboxReply((request) => {
      if (request.page !== null) return report;
      return refuseSingle
        ? Promise.reject(
            new HostRpcError({
              code: "FORBIDDEN",
              message: "Access denied",
              requestId: "sandbox-read",
              method: "host.usage.sandboxSummary",
              fatalDetails: null,
            }),
          )
        : sandboxDailyAnswer(request, report);
    });
    await openPane("Sandboxes");
    await user.click(await screen.findByRole("button", { name: "Alpha" }));

    expect(await screen.findByText("Daily cost unavailable.")).toBeDefined();
    expect(
      screen.queryByTestId("usage-selected-sandbox-cost-chart"),
    ).toBeNull();
    expect(chargesTotal()).toBe("$1.25");

    refuseSingle = false;
    const before = sandboxRequests.length;
    await user.click(
      screen.getByRole("button", { name: "Retry sandbox daily cost" }),
    );

    expect(
      await screen.findByTestId("usage-selected-sandbox-cost-chart"),
    ).toBeDefined();
    expect(screen.queryByText("Daily cost unavailable.")).toBeNull();
    expect(sandboxRequests.slice(before)).toMatchObject([
      singleSandboxRead("sandbox-a"),
    ]);
  });

  it("offers Retry when the re-read of a later page is unavailable, and recovers in place", async () => {
    let alphaMc = 1250;
    let laterUnavailable = false;
    const user = userEvent.setup();
    await renderAlphaPricedAt1500((cursor) => {
      if (cursor === null) return accountPage(alphaMc, null, "cursor-2");
      const later = accountPage(alphaMc, cursor, null);
      return laterUnavailable
        ? { ...later, coverage: "unavailable", sandboxes: [] }
        : later;
    });
    await user.click(await screen.findByRole("button", { name: "Show more" }));
    await screen.findByRole("button", { name: "Beta" });
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(await screen.findByText("Daily cost unavailable.")).toBeDefined();

    alphaMc = 1500;
    laterUnavailable = true;
    await user.click(retryDailyCost());

    expect(await screen.findByText("Sandbox usage unavailable.")).toBeDefined();
    const retry = screen.getByRole("button", { name: "Retry sandbox usage" });

    laterUnavailable = false;
    await user.click(retry);

    expect(
      await screen.findByTestId("usage-selected-sandbox-cost-chart"),
    ).toBeDefined();
    expect(chartTableTotalMc("usage-selected-sandbox-cost-chart")).toBe(1500);
    expect(rowNames()).toEqual(["Alpha", "Beta"]);
    expect(
      within(screen.getByRole("row", { name: /Alpha/ })).getByText("$1.50"),
    ).toBeDefined();
    expect(chargesTotal()).toBe("$2.00");
    expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
  });

  it("re-reads the first page on a daily-cost Retry without waiting for a later page in flight", async () => {
    let alphaMc = 1250;
    const heldLaterPage = Promise.withResolvers<SandboxResponse>();
    const user = userEvent.setup();
    const sandboxRequests = await renderAlphaPricedAt1500((cursor) => {
      if (cursor !== null) return heldLaterPage.promise;
      return accountPage(alphaMc, null, alphaMc === 1250 ? "cursor-2" : null);
    });
    await user.click(await screen.findByRole("button", { name: "Alpha" }));
    expect(await screen.findByText("Daily cost unavailable.")).toBeDefined();
    await user.click(showMore());
    await waitFor(() =>
      expect(sandboxRequests.at(-1)).toMatchObject(
        pageRead(PERSONAL_ID, "cursor-2"),
      ),
    );

    alphaMc = 1500;
    const before = sandboxRequests.length;
    await user.click(retryDailyCost());

    expect(
      await screen.findByTestId("usage-selected-sandbox-cost-chart"),
    ).toBeDefined();
    expect(chartTableTotalMc("usage-selected-sandbox-cost-chart")).toBe(1500);
    expect(sandboxRequests.slice(before)).toEqual(
      expect.arrayContaining([
        expect.objectContaining(pageRead(PERSONAL_ID, null)),
      ]),
    );
  });

  it("holds Show more while a daily-cost Retry re-reads the list, then loads the next page", async () => {
    const heldRefresh = Promise.withResolvers<SandboxResponse>();
    let holdList = false;
    const user = userEvent.setup();
    await renderAlphaPricedAt1500((cursor) => {
      if (cursor !== null) return accountPage(1250, cursor, null);
      return holdList
        ? heldRefresh.promise
        : accountPage(1250, null, "cursor-2");
    });
    await user.click(await screen.findByRole("button", { name: "Alpha" }));
    expect(await screen.findByText("Daily cost unavailable.")).toBeDefined();
    expect(showMore().hasAttribute("disabled")).toBe(false);

    holdList = true;
    await user.click(retryDailyCost());

    await waitFor(() => expect(showMore().hasAttribute("disabled")).toBe(true));

    await act(async () => {
      heldRefresh.resolve(accountPage(1250, null, "cursor-2"));
      await heldRefresh.promise;
    });
    await waitFor(() =>
      expect(showMore().hasAttribute("disabled")).toBe(false),
    );
    await user.click(showMore());
    expect(await screen.findByRole("button", { name: "Beta" })).toBeDefined();
  });

  it("shows dashes and a busy Retry beside Sandbox usage unavailable when coverage is unavailable", async () => {
    fixture.initialSandboxReply = accountAnswer({
      coverage: "unavailable",
      sandboxes: [],
    });
    const user = userEvent.setup();
    const { sandboxRequests, setSandboxReply } = await renderSandboxes();

    const status = await screen.findByText("Sandbox usage unavailable.");
    expect(chargesTotal()).toBe("—");
    expect(screen.getByTestId("usage-sandboxes-count").textContent).toBe("—");
    const retry = screen.getByRole("button", { name: "Retry sandbox usage" });
    expect(retry.parentElement?.contains(status)).toBe(true);

    const pending = Promise.withResolvers<SandboxResponse>();
    fixture.initialSandboxReply = null;
    setSandboxReply(() => pending.promise);
    const before = sandboxRequests.length;
    await user.click(retry);
    await waitFor(() => expect(sandboxRequests).toHaveLength(before + 1));

    expect(screen.getByRole("button", { name: "Retry sandbox usage" })).toBe(
      retry,
    );
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(retry.querySelector('[aria-hidden="true"]')).not.toBeNull();

    await act(async () => {
      pending.resolve(completeReport([chargedRow("sandbox-a", 1250)]));
      await pending.promise;
    });

    await findChargesTotal("$1.25");
    expect(screen.getByTestId("usage-sandboxes-count").textContent).toBe("1");
    expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Retry sandbox usage" }),
    ).toBeNull();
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
    expect(screen.queryByTestId("usage-sandboxes-figures")).toBeNull();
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
