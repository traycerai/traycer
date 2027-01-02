import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { SandboxesCostDashboard } from "@/components/settings/panels/sandboxes-cost-dashboard";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { resourceAnswer } from "@/components/usage-analytics/__tests__/usage-summary-panel-sandbox-harness";
import { useSandboxesCostDashboard } from "@/hooks/sandboxes/use-sandboxes-cost-dashboard";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { setMobileApp } from "@/lib/mobile-app";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { SystemTabModalApi } from "@/stores/tabs/use-system-tab-modal";
import {
  clearUsagePageRequest,
  useUsagePageRequestStore,
} from "@/stores/usage-analytics/usage-page-request-store";
import { eChartsChart } from "@/components/late-parts";
import {
  clearEChartsMockInstances,
  getEChartsMockInstances,
} from "../../../../../__tests__/test-browser-apis";

type SummaryRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;
type SummaryResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;
type SummaryRow = SummaryResponse["sandboxes"][number];
type ResourceRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxResources"
>;

const mocks = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  activeHostId: null as string | null,
  openSettings: vi.fn<SystemTabModalApi["openSettings"]>(),
}));

vi.mock("@/hooks/usage-analytics/use-account-usage-client", () => ({
  useAccountUsageClient: () => ({
    client: mocks.client,
    activeHostId: mocks.activeHostId,
    viaPool: false,
    cloudAuthorized: true,
    needsPool: false,
  }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/tabs/use-system-tab-modal")
  >()),
  useSystemTabModalActions: () => ({ openSettings: mocks.openSettings }),
}));

const DAY_MS = 86_400_000;
/** A local noon with no clock change near it, so a day back is yesterday. */
const LOCAL_NOON = new Date(2026, 11, 27, 12);
const TEAM_ENVIRONMENT_ID = "env_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const PERSONAL: SandboxPageConfiguration = { kind: "personal" };
const TEAM: SandboxPageConfiguration = {
  kind: "team",
  teamId: "team-1",
  teamName: "Acme",
  environmentId: TEAM_ENVIRONMENT_ID,
};
const LISTED_NAMES: ReadonlyMap<string, string> = new Map([
  ["sbx-a", "Alpha"],
  ["sbx-b", "Beta"],
]);

function chargedRow(
  sandboxId: string,
  charges: ReadonlyArray<readonly [string, number]>,
): SummaryRow {
  return {
    sandboxId,
    settledAmountMc: charges.reduce((sum, [, amount]) => sum + amount, 0),
    awakeMinutes: 35,
    suspendedMinutes: 8,
    label: null,
    lifetimeAwakeMinutes: 900,
    days: charges.map(([date, settledAmountMc]) => ({
      date,
      settledAmountMc,
    })),
  };
}

/** 1.75 over 7 days; a longer window reaches back to an older charge. */
function chargedRows(windowDays: number): SummaryRow[] {
  const days = lastNCalendarDays(windowDays, getViewerTimeZone(), Date.now());
  const today = days[days.length - 1];
  const yesterday = days[days.length - 2];
  const older: ReadonlyArray<readonly [string, number]> =
    windowDays === 7 ? [] : [[days[0], windowDays * 100]];
  return [
    chargedRow("sbx-a", [[today, 1_000], [yesterday, 500], ...older]),
    chargedRow("sbx-b", [[today, 250]]),
  ];
}

const host = {
  requests: [] as SummaryRequest[],
  resourceRequests: [] as ResourceRequest[],
  coverage: "complete" as SummaryResponse["coverage"],
  /** While set, the window that answers as unavailable whatever `coverage` says. */
  unavailableWindowDays: null as number | null,
  answering: true,
  refusing: false,
  rows: chargedRows,
  /** How far behind the clock an answer's window ends. */
  answerAgeMs: 0,
  /** While set, answers wait for it. */
  gate: null as Promise<void> | null,
  roster: [] as Array<{ sandboxId: string; label: string }>,
};

function summaryAnswer(
  request: SummaryRequest,
): SummaryResponse | Promise<SummaryResponse> {
  host.requests.push(request);
  if (!host.answering) return new Promise<SummaryResponse>(() => undefined);
  const answer = (): SummaryResponse =>
    sandboxUsageAnswer(request, {
      window: { fromAtMs: 0, toAtMs: Date.now() + 1 - host.answerAgeMs },
      coverage:
        request.windowDays === host.unavailableWindowDays
          ? "unavailable"
          : host.coverage,
      sandboxes: host.rows(request.windowDays),
    });
  if (host.refusing)
    return Promise.reject(
      new HostRpcError({
        code: "FORBIDDEN",
        message: "Access denied",
        requestId: "sandbox-read",
        method: "host.usage.sandboxSummary",
        fatalDetails: null,
      }),
    );
  return host.gate === null ? answer() : host.gate.then(answer);
}

function hostClient(): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "request-1",
      handlers: {
        "host.usage.sandboxSummary": summaryAnswer,
        "host.usage.sandboxResources": (request) => {
          host.resourceRequests.push(request);
          return { ...resourceAnswer, sandboxes: host.roster };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(mockLocalHostEntry);
}

interface PageInput {
  readonly configuration: SandboxPageConfiguration;
  readonly listedTotal: number | null;
  readonly todayMc: number | null;
}

/** The card as the page mounts it, with what the strip is handed beside it. */
function Page(props: PageInput): ReactNode {
  const state = useSandboxesCostDashboard({
    ...props,
    listedNames: LISTED_NAMES,
  });
  return (
    <>
      <output data-testid="page-state">
        {JSON.stringify([
          state.loading,
          state.showsTodayBar,
          state.stripTodayMc,
        ])}
      </output>
      <SandboxesCostDashboard state={state} />
    </>
  );
}

function renderPage(input: PageInput): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <Page {...input} />
    </QueryClientProvider>,
  );
  return queryClient;
}

const WITH_SANDBOXES: PageInput = {
  configuration: PERSONAL,
  listedTotal: 2,
  todayMc: 300,
};

async function expectPageState(
  loading: boolean,
  showsTodayBar: boolean,
  stripTodayMc: number | null,
): Promise<void> {
  await waitFor(() =>
    expect(screen.getByTestId("page-state").textContent).toBe(
      JSON.stringify([loading, showsTodayBar, stripTodayMc]),
    ),
  );
}

function card(): HTMLElement | null {
  return screen.queryByTestId("sandboxes-cost-dashboard");
}

async function findTotal(amount: string): Promise<void> {
  await waitFor(() =>
    expect(screen.getByTestId("sandboxes-cost-total").textContent).toBe(amount),
  );
}

/** The accessible table's amounts, one per day. */
function tableAmounts(): number[] {
  return within(screen.getByTestId("sandboxes-cost-chart-table"))
    .getAllByRole("row")
    .slice(1)
    .map((row) =>
      Number(within(row).getAllByRole("cell")[1].textContent.replace("$", "")),
    );
}

/** The accessible table's day labels, oldest first. */
function tableDays(): string[] {
  return within(screen.getByTestId("sandboxes-cost-chart-table"))
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0].textContent);
}

/** Fixes the date alone, so `waitFor` still runs on real timers. */
function pinLocalNoon(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(LOCAL_NOON);
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeAll(() => eChartsChart.preload());

beforeEach(() => {
  Object.assign(host, {
    requests: [],
    resourceRequests: [],
    coverage: "complete",
    unavailableWindowDays: null,
    answering: true,
    refusing: false,
    rows: chargedRows,
    answerAgeMs: 0,
    gate: null,
    roster: [],
  });
  mocks.client = hostClient();
  mocks.activeHostId = mockLocalHostEntry.hostId;
  mocks.openSettings.mockReset();
  clearEChartsMockInstances();
  clearUsagePageRequest();
  // The resources read runs only in a focused window.
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  resetNegotiatedManifests();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-fixture-1", username: "viewer-a" },
  });
});

afterEach(() => {
  cleanup();
  setMobileApp(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearUsagePageRequest();
  resetNegotiatedManifests();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("Settings › Sandboxes cost card", () => {
  it("opens on 7 days and redraws 30 and 90, its daily rows adding up to the total", async () => {
    const user = userEvent.setup();
    renderPage(WITH_SANDBOXES);

    for (const { windowDays, total } of [
      { windowDays: 7, total: 1.75 },
      { windowDays: 30, total: 4.75 },
      { windowDays: 90, total: 10.75 },
    ]) {
      if (windowDays !== 7)
        await user.click(
          screen.getByRole("tab", { name: `${String(windowDays)} days` }),
        );
      await findTotal(`$${total.toFixed(2)}`);

      expect(host.requests.at(-1)).toMatchObject({
        owner: { kind: "mine" },
        windowDays,
      });
      // Amounts are printed on the bars at 7 days only.
      expect(getEChartsMockInstances().at(-1)?.options.at(-1)).toMatchObject({
        series: [{ label: { show: windowDays === 7 } }, { type: "custom" }],
      });
      expect(tableAmounts()).toHaveLength(windowDays);
      expect(tableAmounts().reduce((sum, amount) => sum + amount, 0)).toBe(
        total,
      );
    }
  });

  it.each([
    {
      name: "keeps the strip's figure while loading",
      answering: false,
      coverage: "complete" as const,
      charged: true,
      state: [true, false, 300] as const,
    },
    {
      name: "keeps the strip's figure when unavailable",
      answering: true,
      coverage: "unavailable" as const,
      charged: true,
      state: [false, false, 300] as const,
    },
    {
      name: "keeps the strip's figure on an empty period",
      answering: true,
      coverage: "complete" as const,
      charged: false,
      state: [false, false, 300] as const,
    },
    {
      name: "takes the strip's figure once a Today bar is drawn",
      answering: true,
      coverage: "complete" as const,
      charged: true,
      state: [false, true, null] as const,
    },
  ])("$name", async ({ answering, coverage, charged, state }) => {
    host.answering = answering;
    host.coverage = coverage;
    host.rows = charged ? chargedRows : () => [];

    renderPage(WITH_SANDBOXES);

    await expectPageState(state[0], state[1], state[2]);
  });

  it("stays hidden with no sandboxes, nothing today and no charges", async () => {
    host.rows = () => [];

    const queryClient = renderPage({
      configuration: PERSONAL,
      listedTotal: 0,
      todayMc: null,
    });

    // The empty default period is followed by one 90-day history read.
    await waitFor(() =>
      expect(host.requests.map((request) => request.windowDays)).toEqual([
        7, 90,
      ]),
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await expectPageState(false, false, null);
    expect(card()).toBeNull();
  });

  it("stays once shown when the next period is empty", async () => {
    host.rows = (windowDays) => (windowDays === 7 ? chargedRows(7) : []);
    const user = userEvent.setup();
    renderPage({ configuration: PERSONAL, listedTotal: 0, todayMc: null });
    await findTotal("$1.75");

    await user.click(screen.getByRole("tab", { name: "30 days" }));

    await screen.findByText("No sandbox usage in this period.");
    await findTotal("$0.00");
    expect(card()).not.toBeNull();
    expect(screen.queryByText("Highest charges")).toBeNull();
    expect(screen.queryByTestId("sandboxes-cost-see-all")).toBeNull();
  });

  it("draws the bars and rows it has while charges are catching up", async () => {
    host.coverage = "partial";

    renderPage(WITH_SANDBOXES);

    await screen.findByText("Sandbox charges are still catching up.");
    expect(screen.getByTestId("sandboxes-cost-chart")).toBeDefined();
    expect(screen.getByRole("button", { name: "Alpha" })).toBeDefined();
  });

  it("says usage is unavailable on one line and reads it again on Retry", async () => {
    host.coverage = "unavailable";
    const user = userEvent.setup();
    renderPage(WITH_SANDBOXES);
    await screen.findByText("Sandbox usage unavailable.");
    expect(screen.queryByTestId("sandboxes-cost-total")).toBeNull();
    expect(screen.queryByText("Highest charges")).toBeNull();
    expect(screen.queryByTestId("sandboxes-cost-see-all")).toBeNull();

    host.coverage = "complete";
    await user.click(
      screen.getByRole("button", { name: "Retry sandbox usage" }),
    );

    await findTotal("$1.75");
    expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
    expect(screen.getByText("Highest charges")).toBeDefined();
  });

  it("keeps the window picker on the unavailable line, so another period can be read", async () => {
    host.unavailableWindowDays = 90;
    const user = userEvent.setup();
    renderPage(WITH_SANDBOXES);
    await findTotal("$1.75");

    await user.click(screen.getByRole("tab", { name: "90 days" }));

    await screen.findByText("Sandbox usage unavailable.");
    expect(screen.getByRole("tablist", { name: "Window" })).toBeDefined();
    expect(screen.queryByTestId("sandboxes-cost-total")).toBeNull();

    await user.click(screen.getByRole("tab", { name: "7 days" }));

    await findTotal("$1.75");
    expect(screen.getByText("Highest charges")).toBeDefined();
    expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
  });

  it("omits the window picker on the unavailable line when no host can read usage", async () => {
    mocks.client = null;
    mocks.activeHostId = null;
    renderPage(WITH_SANDBOXES);

    await screen.findByText("Sandbox usage unavailable.");
    expect(screen.queryByRole("tablist", { name: "Window" })).toBeNull();
  });

  it("omits the window picker on the unavailable line when the host requester is unbound", async () => {
    mocks.client = hostClient().createRequesterForHostId(null);
    mocks.activeHostId = null;
    renderPage(WITH_SANDBOXES);

    await screen.findByText("Sandbox usage unavailable.");
    expect(screen.queryByRole("tablist", { name: "Window" })).toBeNull();
    expect(host.requests).toHaveLength(0);
  });

  it("keeps the unavailable line and a busy Retry while a refused first read is read again", async () => {
    host.refusing = true;
    const user = userEvent.setup();
    renderPage(WITH_SANDBOXES);
    const retry = await screen.findByRole("button", {
      name: "Retry sandbox usage",
    });

    const gate = Promise.withResolvers<void>();
    host.refusing = false;
    host.gate = gate.promise;
    const before = host.requests.length;
    await user.click(retry);
    await waitFor(() => expect(host.requests).toHaveLength(before + 1));

    expect(screen.getByRole("button", { name: "Retry sandbox usage" })).toBe(
      retry,
    );
    expect(retry.hasAttribute("disabled")).toBe(true);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    expect(screen.queryByTestId("sandboxes-cost-chart-loading")).toBeNull();
    expect(screen.queryByTestId("sandboxes-cost-total-loading")).toBeNull();

    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await findTotal("$1.75");
    expect(screen.getByText("Highest charges")).toBeDefined();
  });

  it.each([
    { from: "See all", sandboxId: null },
    { from: "Beta", sandboxId: "sbx-b" },
  ])("opens Usage from $from", async ({ from, sandboxId }) => {
    const user = userEvent.setup();
    renderPage(WITH_SANDBOXES);
    await findTotal("$1.75");
    await user.click(screen.getByRole("tab", { name: "30 days" }));
    await findTotal("$4.75");

    await user.click(screen.getByRole("button", { name: from }));

    expect(useUsagePageRequestStore.getState().request).toMatchObject({
      owner: { kind: "mine" },
      windowDays: 30,
      sandboxId,
    });
    expect(mocks.openSettings.mock.calls).toEqual([
      [
        {
          section: "usage",
          resetToGeneral: false,
          tab: null,
          draft: null,
          hostId: null,
        },
      ],
    ]);
  });

  /** Today's one charge of $0.90, under this label. */
  function oneCharge(
    sandboxId: string,
    label: string | null,
  ): () => SummaryRow[] {
    return () => [
      {
        ...chargedRow(sandboxId, [
          [lastNCalendarDays(1, getViewerTimeZone(), Date.now())[0], 900],
        ]),
        label,
      },
    ];
  }

  it.each([
    { where: "on the desktop", mobile: false },
    { where: "in the installed mobile app", mobile: true },
  ])(
    "names a destroyed sandbox from the answer $where, reading no resources",
    async ({ mobile }) => {
      setMobileApp(mobile);
      host.rows = oneCharge("sbx-gone", "Setup build");
      host.roster = [{ sandboxId: "sbx-gone", label: "Roster name" }];

      const queryClient = renderPage(WITH_SANDBOXES);

      expect(
        await screen.findByRole("button", { name: "Setup build" }),
      ).toBeDefined();
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(host.resourceRequests).toHaveLength(0);
    },
  );

  it("names a listed sandbox as it is named now, not by the answer's label", async () => {
    host.rows = oneCharge("sbx-a", "Earlier name");

    renderPage(WITH_SANDBOXES);

    expect(await screen.findByRole("button", { name: "Alpha" })).toBeDefined();
    expect(screen.queryByText("Earlier name")).toBeNull();
  });

  it("calls a sandbox with no name Sandbox, as plain text", async () => {
    host.rows = oneCharge("sbx-gone", null);

    renderPage(WITH_SANDBOXES);

    await findTotal("$0.90");
    expect(screen.getByText("Sandbox")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Sandbox" })).toBeNull();
  });

  it("withholds the Today bar across local midnight until the new day answers", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 27, 23, 59, 30));
    renderPage(WITH_SANDBOXES);
    await advance(100);
    const state = () => screen.getByTestId("page-state").textContent;
    expect(state()).toBe(JSON.stringify([false, true, null]));
    expect(tableDays().at(-1)).toBe("Today");

    const gate = Promise.withResolvers<void>();
    host.gate = gate.promise;
    await advance(60_000);

    expect(host.requests).toHaveLength(2);
    expect(state().endsWith(",false,300]")).toBe(true);
    expect(screen.queryAllByRole("cell", { name: "Today" })).toHaveLength(0);

    gate.resolve();
    await advance(100);

    expect(state()).toBe(JSON.stringify([false, true, null]));
    expect(tableDays().slice(-2)).toEqual(["Dec 27", "Today"]);
  });

  it("calls no day Today in an answer that ends before the viewer's today", async () => {
    pinLocalNoon();
    host.answerAgeMs = DAY_MS;
    host.rows = () => {
      const [dayBefore, yesterday] = lastNCalendarDays(
        2,
        getViewerTimeZone(),
        Date.now() - DAY_MS,
      );
      return [
        chargedRow("sbx-a", [
          [yesterday, 1_000],
          [dayBefore, 500],
        ]),
        chargedRow("sbx-b", [[yesterday, 250]]),
      ];
    };

    renderPage(WITH_SANDBOXES);

    await findTotal("$1.75");
    await expectPageState(false, false, 300);
    expect(tableDays()).toHaveLength(7);
    expect(tableDays()).not.toContain("Today");
    expect(tableAmounts().reduce((sum, amount) => sum + amount, 0)).toBe(1.75);
  });

  it("draws no bars when a daily total falls outside the answer's window", async () => {
    pinLocalNoon();
    host.answerAgeMs = DAY_MS;
    host.rows = () => {
      const [dayBefore, , today] = lastNCalendarDays(
        3,
        getViewerTimeZone(),
        Date.now(),
      );
      return [
        chargedRow("sbx-a", [
          [today, 1_000],
          [dayBefore, 500],
        ]),
        chargedRow("sbx-b", [[today, 250]]),
      ];
    };

    renderPage(WITH_SANDBOXES);

    await screen.findByTestId("sandboxes-cost-daily-unavailable");
    expect(screen.getByText("Daily breakdown unavailable.")).toBeDefined();
    await findTotal("$1.75");
    expect(screen.getByRole("button", { name: "Alpha" })).toBeDefined();
    expect(screen.queryByTestId("sandboxes-cost-chart")).toBeNull();
    await expectPageState(false, false, 300);
  });

  it("draws a same-day refund that leaves no daily totals", async () => {
    host.rows = () => {
      const today = lastNCalendarDays(1, getViewerTimeZone(), Date.now())[0];
      // The server drops a day whose charges cancel, so no day is sent.
      return [
        { ...chargedRow("sbx-a", [[today, 500]]), days: [] },
        { ...chargedRow("sbx-b", [[today, -500]]), days: [] },
      ];
    };

    renderPage(WITH_SANDBOXES);

    await findTotal("$0.00");
    expect(screen.getByTestId("sandboxes-cost-chart")).toBeDefined();
    await expectPageState(false, true, null);
  });

  it("keeps the total and rows, without bars, when a charged period has no daily totals", async () => {
    host.rows = () => [
      { ...chargedRow("sbx-a", [["unsent", 1_000]]), days: [] },
    ];

    renderPage(WITH_SANDBOXES);

    await screen.findByTestId("sandboxes-cost-daily-unavailable");
    await findTotal("$1.00");
    expect(screen.getByRole("button", { name: "Alpha" })).toBeDefined();
    expect(screen.queryByTestId("sandboxes-cost-chart")).toBeNull();
    await expectPageState(false, false, 300);
  });

  it("draws a period whose refunds cancel its charges to nothing", async () => {
    host.rows = () => {
      const [yesterday, today] = lastNCalendarDays(
        2,
        getViewerTimeZone(),
        Date.now(),
      );
      return [
        chargedRow("sbx-a", [[yesterday, 500]]),
        chargedRow("sbx-b", [[today, -500]]),
      ];
    };

    renderPage(WITH_SANDBOXES);

    await findTotal("$0.00");
    expect(screen.getByTestId("sandboxes-cost-chart")).toBeDefined();
    await expectPageState(false, true, null);
  });

  it("reads and opens a team configuration's own charges", async () => {
    const user = userEvent.setup();
    renderPage({ ...WITH_SANDBOXES, configuration: TEAM });
    await findTotal("$1.75");

    await user.click(screen.getByTestId("sandboxes-cost-see-all"));

    const owner = { kind: "environment", environmentId: TEAM_ENVIRONMENT_ID };
    expect(host.requests.at(-1)).toMatchObject({ owner });
    expect(useUsagePageRequestStore.getState().request).toMatchObject({
      owner,
    });
  });
});
