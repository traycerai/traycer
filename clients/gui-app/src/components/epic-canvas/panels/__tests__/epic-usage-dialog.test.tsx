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
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { EpicUsageDialog } from "@/components/epic-canvas/panels/epic-usage-dialog";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  openSandboxUsageFromCard,
  useSandboxUsageNavigation,
} from "@/stores/sandboxes/sandbox-usage-navigation";
import type { UsageChartOption } from "@/lib/usage-analytics/usage-chart-option";
import { getEChartsMockInstances } from "../../../../../__tests__/test-browser-apis";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

/**
 * How many per-day points the mounted trend chart was actually given -
 * read from the option the mocked ECharts instance received, the area
 * chart's equivalent of counting the old per-day bar columns.
 */
function chartDayCount(): number {
  const option = getEChartsMockInstances().at(-1)?.options.at(-1);
  if (option === undefined) throw new Error("no ECharts option captured");
  const { xAxis } = option as UsageChartOption;
  const axis = Array.isArray(xAxis) ? xAxis[0] : xAxis;
  const data = axis !== undefined && "data" in axis ? axis.data : undefined;
  if (!Array.isArray(data)) throw new Error("x-axis carries no day labels");
  return data.length;
}

/**
 * The mounted trend chart's series names, in the last captured ECharts
 * option's series order - reads the same "last mocked instance, last
 * captured option" seam as {@link chartDayCount}, so a `chartGroupBy` switch
 * (which remounts the chart via its `key` prop) is picked up by re-reading
 * the newest mock instance rather than the original one.
 */
function chartSeriesNames(): readonly string[] {
  const option = getEChartsMockInstances().at(-1)?.options.at(-1);
  if (option === undefined) throw new Error("no ECharts option captured");
  const { series } = option as UsageChartOption;
  if (series === undefined) return [];
  const list = Array.isArray(series) ? series : [series];
  return list.map((entry) =>
    typeof entry.name === "string" ? entry.name : "",
  );
}

type UsageSummaryRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
type UsageSummaryResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;

const mocks = vi.hoisted(() => ({
  sandboxRows: [] as SandboxSummary[],
  sandboxListError: false,
  taskHosts: ["host-sbx-1"] as string[],
  endedTaskHosts: [] as string[],
  taskHostsDenied: false,
  taskHostsResolved: true,
  queryStaleTime: 0,
  endpointAvailable: true,
  taskNavigation: true,
  timezone: "UTC",
  selectedSandboxId: null as string | null,
  overviewAction: vi.fn<() => void>(),
  openSettings: vi.fn(),
  captureUsageExportImageBlob: vi.fn(),
  copyImageBlobToClipboard: vi.fn(),
  copyImageBlobPromiseToClipboard:
    vi.fn<(blobPromise: Promise<Blob>) => Promise<void>>(),
  saveBlobToDisk: vi.fn(),
  downloadBlobToDevice: vi.fn(),
  hasSeparateDownloadRoute: vi.fn<() => boolean>(),
  canDownloadToDevice: vi.fn<() => boolean>(),
  useCanCopyImages: vi.fn<() => boolean>(),
}));

vi.mock("@/components/sandboxes/sandbox-usage-detail", () => ({
  SandboxUsageDetail: (props: {
    readonly reportLoading?: boolean;
    readonly lifetimeAwakeMinutes: number | null;
    readonly dailyCharges: {
      readonly coverage: string;
      readonly days: readonly {
        readonly date: string;
        readonly settledAmountMc: number;
      }[];
      readonly windowDays: number;
      readonly timezone: string;
      readonly fromAtMs: number;
      readonly toAtMs: number;
    } | null;
  }) => (
    <>
      <div data-testid="selected-sandbox-lifetime">
        {props.reportLoading ? "Loading…" : null}
        {!props.reportLoading &&
          (props.lifetimeAwakeMinutes === null
            ? "Unavailable"
            : `${String(props.lifetimeAwakeMinutes)} min`)}
      </div>
      <div data-testid="selected-sandbox-daily">
        {props.reportLoading ? "Loading…" : JSON.stringify(props.dailyCharges)}
      </div>
    </>
  ),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data: mocks.sandboxListError ? undefined : { sandboxes: mocks.sandboxRows },
    isSuccess: !mocks.sandboxListError,
    isError: mocks.sandboxListError,
    isFetching: false,
    dataUpdatedAt: 100,
  }),
  useSandboxReadsEnabled: () => true,
}));

vi.mock("@/hooks/epic/use-task-hosts-view", () => ({
  useTaskHostsView: () => {
    if (mocks.taskHostsDenied) return { kind: "error", retry: () => undefined };
    if (!mocks.taskHostsResolved) return { kind: "none" };
    if (mocks.taskHosts.length === 0) return { kind: "none", resolved: true };
    return {
      kind: "hosts",
      hosts: mocks.taskHosts.map((hostId) => ({
        hostId,
        sandboxEnd: mocks.endedTaskHosts.includes(hostId)
          ? {
              state: "destroyed",
              destroyedAt: 1,
              cause: "verb",
              actor: null,
              idleMinutes: null,
            }
          : null,
      })),
    };
  },
}));

// The shell capability behind "Copy image". Mocked at the hook rather than by
// mounting a runner host, so a case states the one fact it varies.
vi.mock("@/lib/usage-analytics/viewer-timezone", () => ({
  getViewerTimeZone: () => mocks.timezone,
}));

vi.mock("@/hooks/images/use-can-copy-images", () => ({
  useCanCopyImages: mocks.useCanCopyImages,
}));

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: mocks.openSettings }),
}));

// html-to-image's `toBlob` rasterises via a canvas that jsdom can't back -
// the hook's own capture step is stubbed here so these tests exercise the
// dialog's wiring (which node it resolves, what it hands off) rather than
// real rasterisation.
vi.mock("@/lib/usage-analytics/usage-export-image", () => ({
  USAGE_EXPORT_REGION_SELECTOR: "[data-usage-export-region]",
  captureUsageExportImageBlob: mocks.captureUsageExportImageBlob,
}));

vi.mock("@/lib/images/copy-image-to-clipboard", () => ({
  copyImageBlobToClipboard: mocks.copyImageBlobToClipboard,
  copyImageBlobPromiseToClipboard: mocks.copyImageBlobPromiseToClipboard,
}));

vi.mock("@/lib/files/save-blob-to-disk", () => ({
  saveBlobToDisk: mocks.saveBlobToDisk,
  downloadBlobToDevice: mocks.downloadBlobToDevice,
  hasSeparateDownloadRoute: mocks.hasSeparateDownloadRoute,
  canDownloadToDevice: mocks.canDownloadToDevice,
  canOpenSavedFile: () => false,
  openSavedFile: vi.fn(),
}));

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-fixture-1", username: "viewer" },
  });
  // The shape of every shell whose own save route IS the download - desktop
  // and a plain browser tab. The share-sheet shape is opted into per case.
  mocks.hasSeparateDownloadRoute.mockReturnValue(false);
  // Every shell but a chooser-only one can honour a Download.
  mocks.canDownloadToDevice.mockReturnValue(true);
  mocks.useCanCopyImages.mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  mocks.sandboxRows = [];
  mocks.sandboxListError = false;
  mocks.taskHosts = ["host-sbx-1"];
  mocks.endedTaskHosts = [];
  mocks.taskHostsDenied = false;
  mocks.taskHostsResolved = true;
  mocks.queryStaleTime = 0;
  mocks.endpointAvailable = true;
  mocks.taskNavigation = true;
  mocks.timezone = "UTC";
  mocks.selectedSandboxId = null;
  mocks.overviewAction.mockReset();
  useSandboxUsageNavigation.setState({ request: null });
  mocks.openSettings.mockClear();
  mocks.captureUsageExportImageBlob.mockReset();
  mocks.copyImageBlobToClipboard.mockReset();
  mocks.copyImageBlobPromiseToClipboard.mockReset();
  mocks.saveBlobToDisk.mockReset();
  mocks.downloadBlobToDevice.mockReset();
  mocks.hasSeparateDownloadRoute.mockReset();
  mocks.canDownloadToDevice.mockReset();
  mocks.useCanCopyImages.mockReset();
});

const ZERO_PROVENANCE_SPLIT: UsageSummaryResponse["summary"]["totals"]["provenanceSplit"] =
  {
    providerReported: { costUsd: 0, factCount: 0, tokenCount: 0 },
    modelPriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
    unpriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
  };

function usageSummaryResponse(): UsageSummaryResponse {
  return {
    servedBy: "cloud",
    summary: {
      window: {
        timezone: "UTC",
        windowDays: 30,
        // A real 30-day window whose last included day is the bucket's own
        // `2026-08-09` - `endAtExclusive` is the first instant OUTSIDE it,
        // which is what the chart's x-axis is anchored on.
        startAtInclusive: Date.parse("2026-07-11T00:00:00Z"),
        endAtExclusive: Date.parse("2026-08-10T00:00:00Z"),
      },
      epicId: "epic-1",
      chatId: null,
      totals: {
        factCount: 1,
        tokens: {
          uncachedInputTokens: 100,
          cacheReadInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 50,
        },
        knownCostUsd: 2.5,
        knownCacheSavingsUsd: 0,
        knownReasoningTokens: 0,
        costProvenance: "providerReported",
        provenanceSplit: ZERO_PROVENANCE_SPLIT,
      },
      buckets: [
        {
          day: "2026-08-09",
          harnessId: "claude",
          model: "claude-sonnet-5",
          factCount: 1,
          tokens: {
            uncachedInputTokens: 100,
            cacheReadInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 50,
          },
          knownCostUsd: 2.5,
          knownCacheSavingsUsd: 0,
          knownReasoningTokens: 0,
          costProvenance: "providerReported",
        },
      ],
      chatBuckets: [
        {
          chatId: "chat-1",
          epicId: "epic-1",
          factCount: 1,
          tokens: {
            uncachedInputTokens: 100,
            cacheReadInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 50,
          },
          knownCostUsd: 2.5,
          knownCacheSavingsUsd: 0,
          knownReasoningTokens: 0,
          costProvenance: "providerReported",
        },
      ],
      hostBuckets: [],
      distinctEpicCount: 1,
      distinctChatCount: 1,
      outcomeBreakdown: {
        completed: 1,
        stopped: 0,
        interrupted: 0,
        abnormal_exit: 0,
      },
      usageCompletenessBreakdown: { measured: 1, partial: 0, absent: 0 },
      turnRows: null,
      turnRowsTruncated: false,
    },
    coverage: {
      pricedFactCount: 1,
      unpricedFactCount: 0,
      pricedTokenCount: 150,
      unpricedTokenCount: 0,
    },
  };
}

/**
 * `usageSummaryResponse()` plus a second same-day bucket from a different
 * harness/model, so the chart has something to actually regroup: switching
 * `chartGroupBy` folds the same two buckets by a different key and the
 * series names must change with it. `totals.factCount` tracks the bucket
 * count rather than staying pinned at the base fixture's `1`.
 */
function usageSummaryResponseWithTwoBuckets(): UsageSummaryResponse {
  const base = usageSummaryResponse();
  const secondBucket = {
    day: "2026-08-09",
    harnessId: "codex",
    model: "gpt-5.6-sol",
    factCount: 1,
    tokens: {
      uncachedInputTokens: 100,
      cacheReadInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 50,
    },
    knownCostUsd: 2.5,
    knownCacheSavingsUsd: 0,
    knownReasoningTokens: 0,
    costProvenance: "providerReported",
  } satisfies UsageSummaryResponse["summary"]["buckets"][number];
  return {
    ...base,
    summary: {
      ...base.summary,
      totals: {
        ...base.summary.totals,
        factCount: 2,
        knownCostUsd: 5,
      },
      buckets: [...base.summary.buckets, secondBucket],
    },
  };
}

type SandboxUsageRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;
type SandboxUsageResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;

function renderDialog(
  handler: (request: UsageSummaryRequest) => UsageSummaryResponse,
  sandboxHandler:
    | ((
        request: SandboxUsageRequest,
      ) => SandboxUsageResponse | Promise<SandboxUsageResponse>)
    | undefined,
): {
  readonly onOpenChange: Mock<(open: boolean) => void>;
  readonly queryClient: QueryClient;
  readonly client: HostClient<HostRpcRegistry>;
  readonly rerender: () => void;
} {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => {
      if (hostId !== mockLocalHostEntry.hostId) return null;
      return mocks.endpointAvailable
        ? mockLocalHostEntry
        : { ...mockLocalHostEntry, websocketUrl: null };
    },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        "host.usage.summary": handler,
        "host.usage.sandboxSummary":
          sandboxHandler ??
          (() => ({
            window: { fromAtMs: 0, toAtMs: 1 },
            coverage: "unavailable",
            sandboxes: [],
          })),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: mocks.queryStaleTime },
      mutations: { retry: false },
    },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  const onOpenChange = vi.fn();
  const dialog = (): ReactNode => (
    <EpicUsageDialog
      epicId="epic-1"
      client={client}
      open
      onOpenChange={onOpenChange}
      chatTitles={new Map([["chat-1", "Chat chat-1"]])}
      selectedSandboxId={mocks.selectedSandboxId}
      onSandboxOverview={
        mocks.taskNavigation ? mocks.overviewAction : undefined
      }
    />
  );
  const view = render(dialog(), { wrapper });
  return {
    onOpenChange,
    queryClient,
    client,
    rerender: () => view.rerender(dialog()),
  };
}

describe("<EpicUsageDialog />", () => {
  it("does not dispatch model usage for card-selected detail until Overview", async () => {
    const user = userEvent.setup();
    act(() => openSandboxUsageFromCard("epic-1", "sandbox-a", "Alpha"));
    mocks.selectedSandboxId =
      useSandboxUsageNavigation.getState().request?.sandboxId ?? null;
    const modelHandler = vi.fn(usageSummaryResponse);
    const { queryClient, rerender } = renderDialog(modelHandler, undefined);
    mocks.overviewAction.mockImplementation(() => {
      mocks.selectedSandboxId = null;
      rerender();
    });
    await screen.findByTestId("selected-sandbox-lifetime");
    await waitFor(() => {
      const observed = queryClient.getQueryCache().findAll({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "host.usage.summary",
          ) && query.getObserversCount() > 0,
      });
      expect(observed).toHaveLength(1);
      expect(observed[0]?.isActive()).toBe(false);
    });
    expect(modelHandler).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^Overview$/ }));
    await waitFor(() => expect(modelHandler).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("usage-cost-figure")).toBeDefined();
  });

  it("shows sandbox reporting loading while an initial authorized report is pending", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi.fn(() => pending.promise);
    renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.queryByText("Sandbox usage unavailable.")).toBeNull();
    expect(screen.queryByText("Total unavailable")).toBeNull();
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [],
      });
      await pending.promise;
    });
  });

  it("passes report loading to selected detail until the authorized response arrives", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    mocks.selectedSandboxId = "sandbox-a";
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi.fn(() => pending.promise);
    renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("selected-sandbox-lifetime").textContent).toBe(
      "Loading…",
    );
    expect(screen.getByTestId("selected-sandbox-daily").textContent).toBe(
      "Loading…",
    );
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      });
      await pending.promise;
    });
    await waitFor(() =>
      expect(screen.getByTestId("selected-sandbox-lifetime").textContent).toBe(
        "900 min",
      ),
    );
  });

  it("keeps a verified sandbox row and its focus while its report refreshes", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    const row = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockReturnValueOnce({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [row],
      })
      .mockReturnValueOnce(pending.promise);
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    const button = await screen.findByRole("button", { name: "Alpha" });
    await screen.findByRole("heading", { name: "Sandboxes · $1.25" });
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    let refresh: Promise<void> | undefined;
    act(() => {
      refresh = queryClient.invalidateQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "host.usage.sandboxSummary",
          ),
      });
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Alpha" })).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(screen.queryByText("$1.25")).toBeNull();
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [row],
      });
      await refresh;
    });
    expect(document.activeElement).toBe(button);
  });

  it("keeps task row order when the report lists sandboxes in reverse during refresh", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
      sandboxSummaryFixture({
        id: "sandbox-b",
        hostId: "host-b",
        displayName: "Beta",
      }),
    ];
    mocks.taskHosts = ["host-a", "host-b"];
    const alpha = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const beta = {
      sandboxId: "sandbox-b",
      settledAmountMc: 2000,
      awakeMinutes: 10,
      suspendedMinutes: 1,
      lifetimeAwakeMinutes: 200,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockReturnValueOnce({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [beta, alpha],
      })
      .mockReturnValueOnce(pending.promise);
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    await screen.findByRole("heading", { name: "Sandboxes · $3.25" });
    const alphaRow = screen
      .getByRole("button", { name: "Alpha" })
      .closest("tr");
    const betaRow = screen.getByRole("button", { name: "Beta" }).closest("tr");
    if (
      alphaRow === null ||
      betaRow === null ||
      alphaRow.parentElement === null ||
      alphaRow.parentElement !== betaRow.parentElement
    )
      throw new Error("sandbox rows do not share a table body");
    const rows = alphaRow.parentElement;
    const before = Array.from(rows.children);
    expect(before.indexOf(alphaRow)).not.toBe(before.indexOf(betaRow));
    let refresh: Promise<void> | undefined;
    act(() => {
      refresh = queryClient.invalidateQueries({
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "host.usage.sandboxSummary",
          ),
      });
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Alpha" }).closest("tr")).toBe(
      alphaRow,
    );
    expect(screen.getByRole("button", { name: "Beta" }).closest("tr")).toBe(
      betaRow,
    );
    const during = Array.from(rows.children);
    expect(during.indexOf(alphaRow)).toBe(before.indexOf(alphaRow));
    expect(during.indexOf(betaRow)).toBe(before.indexOf(betaRow));
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [beta, alpha],
      });
      await refresh;
    });
    expect(screen.getByRole("button", { name: "Alpha" }).closest("tr")).toBe(
      alphaRow,
    );
    expect(screen.getByRole("button", { name: "Beta" }).closest("tr")).toBe(
      betaRow,
    );
  });
  it("defaults to the last 7 days", async () => {
    const handler = vi.fn(
      (_request: UsageSummaryRequest): UsageSummaryResponse =>
        usageSummaryResponse(),
    );
    renderDialog(handler, undefined);
    await screen.findByTestId("usage-cost-figure");

    expect(handler.mock.calls.at(0)?.at(0)).toMatchObject({
      windowDays: 7,
      window: undefined,
      epicId: "epic-1",
      owner: null,
    });
    expect(
      screen.getByTestId("usage-window-7").getAttribute("data-state"),
    ).toBe("active");
  });

  it("shows sandbox-only task usage and changes its selected window", async () => {
    const user = userEvent.setup();
    mocks.sandboxRows = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    const sandboxHandler = vi.fn(
      (request: SandboxUsageRequest): SandboxUsageResponse => ({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: request.windowDays === 7 ? 1250 : 4500,
            awakeMinutes: request.windowDays === 7 ? 35 : 70,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }),
    );
    renderDialog(() => {
      const base = usageSummaryResponse();
      return {
        ...base,
        summary: {
          ...base.summary,
          totals: { ...base.summary.totals, factCount: 0, knownCostUsd: 0 },
          buckets: [],
          chatBuckets: [],
        },
      };
    }, sandboxHandler);

    const empty = await screen.findByTestId("usage-dialog-empty");
    expect(
      within(empty).getByText("No model usage in the last 7 days"),
    ).toBeDefined();
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    expect(sandboxHandler.mock.calls[0]?.[0]).toMatchObject({
      epicId: "epic-1",
      owner: null,
      windowDays: 7,
    });
    await user.click(screen.getByTestId("usage-window-30"));
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $4.50" }),
    ).toBeDefined();
    expect(sandboxHandler.mock.calls.at(-1)?.[0]).toMatchObject({
      epicId: "epic-1",
      owner: null,
      windowDays: 30,
    });
    expect(screen.getByText("1h 10m")).toBeDefined();
    await user.click(screen.getByRole("button", { name: /^Sandboxes$/ }));
    expect(useSandboxUsageNavigation.getState().request).toEqual({
      epicId: "epic-1",
      sandboxId: "sandbox-a",
      name: "Alpha",
      origin: "task",
      viewerId: "user-fixture-1",
    });
    act(() => useSandboxUsageNavigation.setState({ request: null }));
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(useSandboxUsageNavigation.getState().request).toEqual({
      epicId: "epic-1",
      sandboxId: "sandbox-a",
      name: "Alpha",
      origin: "task",
      viewerId: "user-fixture-1",
    });
  });

  it.each(["complete", "partial"] as const)(
    "excludes account-visible sandboxes no longer bound to this task from rows and totals with %s coverage",
    async (coverage) => {
      mocks.sandboxRows = [
        sandboxSummaryFixture({
          id: "sandbox-a",
          hostId: "host-a",
          displayName: "Alpha",
        }),
        sandboxSummaryFixture({
          id: "sandbox-old",
          hostId: "host-old",
          displayName: "Former sandbox",
        }),
      ];
      mocks.taskHosts = ["host-a"];
      renderDialog(usageSummaryResponse, () => ({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage,
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
          {
            sandboxId: "sandbox-old",
            settledAmountMc: 5000,
            awakeMinutes: 50,
            suspendedMinutes: 3,
            lifetimeAwakeMinutes: 700,
            days: [],
          },
        ],
      }));
      const heading = await screen.findByRole("heading", {
        name: "Sandboxes · $1.25",
      });
      const summary = heading.closest("section");
      if (summary === null) throw new Error("missing sandbox summary");
      expect(screen.getByRole("button", { name: "Alpha" })).toBeDefined();
      expect(within(summary).getByText("Total unavailable")).toBeDefined();
      if (coverage === "partial")
        expect(
          within(summary).getByText("Sandbox charges are still catching up."),
        ).toBeDefined();
      expect(screen.queryByText("Former sandbox")).toBeNull();
      expect(screen.queryByText("$5.00")).toBeNull();
      expect(screen.queryByText("$6.25")).toBeNull();
    },
  );

  it("hides cached charges when a pinned host loses its RPC endpoint and waits for a fresh recovery report", async () => {
    const listeners = new Set<() => void>();
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => {
          if (hostId !== mockLocalHostEntry.hostId) return null;
          return mocks.endpointAvailable
            ? mockLocalHostEntry
            : { ...mockLocalHostEntry, websocketUrl: null };
        },
        onDirectoryChanged: (listener) => {
          listeners.add(listener);
          return {
            dispose: () => {
              listeners.delete(listener);
            },
          };
        },
      },
      leases: null,
    });
    onTestFinished(() => resetHostConnectionRegistryForTest());
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    const row = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockReturnValueOnce({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [row],
      })
      .mockReturnValueOnce(pending.promise);
    const { client } = renderDialog(usageSummaryResponse, handler);
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    act(() => {
      mocks.endpointAvailable = false;
      for (const listener of listeners) listener();
    });
    expect(client.getActiveHostId()).toBe(mockLocalHostEntry.hostId);
    expect(client.getActiveHost()?.websocketUrl).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Sandboxes · Unavailable" }),
    ).toBeDefined();
    act(() => {
      mocks.endpointAvailable = true;
      for (const listener of listeners) listener();
    });
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.queryByText("Total unavailable")).toBeNull();
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [{ ...row, settledAmountMc: 2500 }],
      });
      await pending.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $2.50" }),
    ).toBeDefined();
  });

  it("withholds the old report while a changed task membership awaits its replacement", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
      sandboxSummaryFixture({
        id: "sandbox-old",
        hostId: "host-old",
        displayName: "Former sandbox",
      }),
    ];
    mocks.taskHosts = ["host-a", "host-old"];
    const active = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const former = {
      sandboxId: "sandbox-old",
      settledAmountMc: 5000,
      awakeMinutes: 50,
      suspendedMinutes: 3,
      lifetimeAwakeMinutes: 700,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockReturnValueOnce({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [active, former],
      })
      .mockReturnValueOnce(pending.promise);
    const { rerender } = renderDialog(usageSummaryResponse, handler);
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $6.25" }),
    ).toBeDefined();
    mocks.taskHosts = ["host-a"];
    act(() => rerender());
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.queryByText("Total unavailable")).toBeNull();
    expect(screen.queryByText("Former sandbox")).toBeNull();
    expect(screen.queryByText("$6.25")).toBeNull();
    expect(screen.queryByText("$8.75*")).toBeNull();
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [active],
      });
      await pending.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    expect(await screen.findByText("$3.75*")).toBeDefined();
  });

  it("revalidates a prior A report after membership changes A to B to A", async () => {
    mocks.queryStaleTime = 60_000;
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
      sandboxSummaryFixture({
        id: "sandbox-b",
        hostId: "host-b",
        displayName: "Beta",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    const rowA = {
      sandboxId: "sandbox-a",
      settledAmountMc: 1250,
      awakeMinutes: 35,
      suspendedMinutes: 8,
      lifetimeAwakeMinutes: 900,
      days: [],
    };
    const rowB = {
      sandboxId: "sandbox-b",
      settledAmountMc: 2000,
      awakeMinutes: 10,
      suspendedMinutes: 1,
      lifetimeAwakeMinutes: 200,
      days: [],
    };
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi
      .fn()
      .mockReturnValueOnce({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [rowA],
      })
      .mockReturnValueOnce({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [rowB],
      })
      .mockReturnValueOnce(pending.promise);
    const { rerender } = renderDialog(usageSummaryResponse, handler);
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    mocks.taskHosts = ["host-b"];
    act(() => rerender());
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $2.00" }),
    ).toBeDefined();
    mocks.taskHosts = ["host-a"];
    act(() => rerender());
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(3));
    expect(
      screen.getByText("Loading sandbox usage…").closest('[role="status"]'),
    ).not.toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeNull();
    expect(screen.queryByText("Total unavailable")).toBeNull();
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [{ ...rowA, settledAmountMc: 3000 }],
      });
      await pending.promise;
    });
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $3.00" }),
    ).toBeDefined();
  });

  it("withholds an unmapped report row when the current task has no attached hosts", async () => {
    mocks.taskHosts = [];
    mocks.sandboxRows = [];
    const handler = vi.fn((): SandboxUsageResponse => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [
        {
          sandboxId: "unknown-sandbox",
          settledAmountMc: 1250,
          awakeMinutes: 10,
          suspendedMinutes: 0,
          lifetimeAwakeMinutes: 10,
          days: [],
        },
      ],
    }));
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const heading = screen.getByRole("heading", {
      name: "Sandboxes · Unavailable",
    });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(within(summary).getByText("Total unavailable")).toBeDefined();
    expect(within(summary).queryByText("$1.25")).toBeNull();
    expect(within(summary).queryByText("unknown-sandbox")).toBeNull();
    expect(within(summary).queryAllByRole("row")).toHaveLength(1);
  });

  it("includes an attached ended sandbox's charges alongside an active sandbox without offering ended navigation", async () => {
    const user = userEvent.setup();
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-old",
        hostId: "host-old",
        displayName: "Ended sandbox",
      }),
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-old", "host-a"];
    mocks.endedTaskHosts = ["host-old"];
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [
        {
          sandboxId: "sandbox-old",
          settledAmountMc: 1250,
          awakeMinutes: 35,
          suspendedMinutes: 8,
          lifetimeAwakeMinutes: 900,
          days: [],
        },
        {
          sandboxId: "sandbox-a",
          settledAmountMc: 2000,
          awakeMinutes: 50,
          suspendedMinutes: 3,
          lifetimeAwakeMinutes: 700,
          days: [],
        },
      ],
    }));
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $3.25" }),
    ).toBeDefined();
    expect(await screen.findByText("$5.75*")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Ended sandbox" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Sandboxes$/ }));
    expect(useSandboxUsageNavigation.getState().request).toMatchObject({
      sandboxId: "sandbox-a",
      origin: "task",
    });
  });

  it("keeps an authorized ended-host charge when the destroyed sandbox is absent from the account list", async () => {
    mocks.sandboxRows = [];
    mocks.taskHosts = ["host-old"];
    mocks.endedTaskHosts = ["host-old"];
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [
        {
          sandboxId: "destroyed-omitted",
          settledAmountMc: 1250,
          awakeMinutes: 35,
          suspendedMinutes: 8,
          lifetimeAwakeMinutes: 900,
          days: [],
        },
      ],
    }));
    const heading = await screen.findByRole("heading", {
      name: "Sandboxes · $1.25",
    });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(within(summary).getByText("$1.25")).toBeDefined();
    expect(within(summary).queryAllByRole("button")).toHaveLength(0);
    expect(
      screen
        .getByRole("button", { name: /^Sandboxes$/ })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("includes attached ended-only charges while keeping navigation disabled", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-old",
        hostId: "host-old",
        displayName: "Ended sandbox",
      }),
    ];
    mocks.taskHosts = ["host-old"];
    mocks.endedTaskHosts = ["host-old"];
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [
        {
          sandboxId: "sandbox-old",
          settledAmountMc: 1250,
          awakeMinutes: 35,
          suspendedMinutes: 8,
          lifetimeAwakeMinutes: 900,
          days: [],
        },
      ],
    }));
    expect(
      await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
    ).toBeDefined();
    expect(await screen.findByText("$3.75*")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Ended sandbox" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: /^Sandboxes$/ })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it.each(["denied", "unknown"] as const)(
    "withholds attached charges when task membership is %s",
    async (scope) => {
      mocks.sandboxRows = [
        sandboxSummaryFixture({
          id: "sandbox-old",
          hostId: "host-old",
          displayName: "Ended sandbox",
        }),
      ];
      mocks.taskHosts = ["host-old"];
      mocks.endedTaskHosts = ["host-old"];
      mocks.taskHostsDenied = scope === "denied";
      mocks.taskHostsResolved = scope !== "unknown";
      renderDialog(usageSummaryResponse, () => ({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-old",
            settledAmountMc: 1250,
            awakeMinutes: 35,
            suspendedMinutes: 8,
            lifetimeAwakeMinutes: 900,
            days: [],
          },
        ],
      }));
      await screen.findByTestId("usage-cost-figure");
      expect(
        screen.getByRole("heading", { name: "Sandboxes · Unavailable" }),
      ).toBeDefined();
      expect(screen.getByText("Total unavailable")).toBeDefined();
      expect(screen.queryByText("$1.25")).toBeNull();
      expect(
        screen
          .getByRole("button", { name: /^Sandboxes$/ })
          .hasAttribute("disabled"),
      ).toBe(true);
    },
  );

  it("keeps verified task rows visible with unavailable charges when reporting is down", async () => {
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByText("Sandbox usage unavailable.");
    const name = await screen.findByRole("button", { name: "Alpha" });
    const row = name.closest("tr");
    if (row === null) throw new Error("missing sandbox summary row");
    expect(within(row).getAllByText("Unavailable")).toHaveLength(3);
    expect(within(row).queryByText("$0.00")).toBeNull();
  });

  it("opens a verified task sandbox even when sandbox billing is unavailable", async () => {
    const user = userEvent.setup();
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "sandbox-a",
        hostId: "host-a",
        displayName: "Alpha",
      }),
    ];
    mocks.taskHosts = ["host-a"];
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByText("Sandbox usage unavailable.");
    const button = screen.getByRole("button", {
      name: /^Sandboxes$/,
    });
    expect(button.hasAttribute("disabled")).toBe(false);
    await user.click(button);
    expect(useSandboxUsageNavigation.getState().request).toMatchObject({
      epicId: "epic-1",
      sandboxId: "sandbox-a",
      name: "Alpha",
      origin: "task",
    });
  });

  it.each(["unresolved", "unbound"] as const)(
    "does not navigate to an %s task sandbox when billing is unavailable",
    async (state) => {
      mocks.sandboxRows = [
        sandboxSummaryFixture({
          id: "sandbox-a",
          hostId: "host-a",
          displayName: "Alpha",
        }),
      ];
      mocks.taskHosts = [];
      mocks.taskHostsResolved = state !== "unresolved";
      renderDialog(usageSummaryResponse, undefined);
      await screen.findByText("Sandbox usage unavailable.");
      expect(
        screen
          .getByRole("button", { name: /^Sandboxes$/ })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(useSandboxUsageNavigation.getState().request).toBeNull();
    },
  );

  it("shows the empty sandbox state and model-only total when task membership is resolved", async () => {
    mocks.taskHosts = [];
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [],
    }));
    const heading = await screen.findByRole("heading", { name: "Sandboxes" });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).getByText("No sandbox usage in this period."),
    ).toBeDefined();
    expect(await within(summary).findByText("$2.50*")).toBeDefined();
    expect(within(summary).queryByRole("table")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: /^Sandboxes$/ })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it.each(["unresolved", "denied"] as const)(
    "does not dispatch the sandbox report while task membership is %s, then dispatches when resolved",
    async (state) => {
      mocks.sandboxRows = [
        sandboxSummaryFixture({
          id: "sandbox-a",
          hostId: "host-a",
          displayName: "Alpha",
        }),
      ];
      mocks.taskHosts = ["host-a"];
      mocks.taskHostsResolved = state !== "unresolved";
      mocks.taskHostsDenied = state === "denied";
      const handler = vi.fn((): SandboxUsageResponse => ({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1250,
            awakeMinutes: 1,
            suspendedMinutes: 0,
            lifetimeAwakeMinutes: 1,
            days: [],
          },
        ],
      }));
      const { queryClient, rerender } = renderDialog(
        usageSummaryResponse,
        handler,
      );
      await screen.findByTestId("usage-cost-figure");
      await waitFor(() => {
        const observed = queryClient.getQueryCache().findAll({
          predicate: (query) =>
            hostQueryKeys.matchesMethodOnAnyHost(
              query.queryKey,
              "host.usage.sandboxSummary",
            ) && query.getObserversCount() > 0,
        });
        expect(observed).toHaveLength(1);
        expect(observed[0]?.isActive()).toBe(false);
      });
      expect(handler).not.toHaveBeenCalled();
      expect(
        screen.getByRole("heading", { name: "Sandboxes · Unavailable" }),
      ).toBeDefined();
      mocks.taskHostsResolved = true;
      mocks.taskHostsDenied = false;
      act(() => rerender());
      expect(
        await screen.findByRole("heading", { name: "Sandboxes · $1.25" }),
      ).toBeDefined();
      expect(handler).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the combined total unavailable while task membership is unresolved", async () => {
    mocks.taskHosts = [];
    mocks.taskHostsResolved = false;
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [],
    }));
    await screen.findByTestId("usage-cost-figure");
    const heading = screen.getByRole("heading", {
      name: "Sandboxes · Unavailable",
    });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(within(summary).getByText("Total unavailable")).toBeDefined();
    expect(
      within(summary).queryByText("No sandbox usage in this period."),
    ).toBeNull();
    expect(within(summary).queryByText("$2.50*")).toBeNull();
  });

  it("disables the Sandboxes navigation when the authorized report has no rows", async () => {
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [],
    }));
    await screen.findByText("No sandbox usage in this period.");
    expect(screen.getByRole("heading", { name: "Sandboxes" })).toBeDefined();
    const button = screen.getByRole("button", {
      name: /^Sandboxes$/,
    });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it("does not offer task navigation to a bot-style caller", async () => {
    mocks.taskNavigation = false;
    mocks.sandboxRows = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [
        {
          sandboxId: "sandbox-a",
          settledAmountMc: 1250,
          awakeMinutes: 1,
          suspendedMinutes: 0,
          lifetimeAwakeMinutes: 900,
          days: [],
        },
      ],
    }));
    await screen.findByText("Alpha");
    expect(screen.queryByRole("navigation", { name: "Task usage" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Alpha" })).toBeNull();
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it.each([
    { scope: "report-only", taskNavigation: false, expectedStaleTime: 60_000 },
    { scope: "task", taskNavigation: true, expectedStaleTime: 0 },
  ])(
    "uses the expected query stale time for $scope usage",
    async ({ taskNavigation, expectedStaleTime }) => {
      mocks.queryStaleTime = 60_000;
      mocks.taskNavigation = taskNavigation;
      const handler = vi.fn((): SandboxUsageResponse => ({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage: "complete",
        sandboxes: [],
      }));
      const { queryClient } = renderDialog(usageSummaryResponse, handler);
      await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
      const query = queryClient
        .getQueryCache()
        .findAll({
          predicate: (entry) =>
            hostQueryKeys.matchesMethodOnAnyHost(
              entry.queryKey,
              "host.usage.sandboxSummary",
            ),
        })
        .at(0);
      if (query === undefined) throw new Error("missing sandbox usage query");
      expect(query.options).toHaveProperty("staleTime", expectedStaleTime);
    },
  );

  it("shows the partial combined total and catching-up message to a report-only bot caller", async () => {
    mocks.taskNavigation = false;
    mocks.sandboxRows = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "partial",
      sandboxes: [
        {
          sandboxId: "sandbox-a",
          settledAmountMc: 1250,
          awakeMinutes: 10,
          suspendedMinutes: 0,
          lifetimeAwakeMinutes: 10,
          days: [],
        },
      ],
    }));
    const heading = await screen.findByRole("heading", {
      name: "Sandboxes · $1.25",
    });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(within(summary).getByText("$3.75*")).toBeDefined();
    expect(
      within(summary).getByText("Sandbox charges are still catching up."),
    ).toBeDefined();
  });

  it("shows the report-only empty state despite an unrelated account sandbox", async () => {
    mocks.taskNavigation = false;
    mocks.sandboxRows = [
      sandboxSummaryFixture({
        id: "unrelated-sandbox",
        hostId: "host-outside-task",
        displayName: "Unrelated",
      }),
    ];
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [],
    }));

    await screen.findByText("No sandbox usage in this period.");
    const heading = await screen.findByRole("heading", { name: "Sandboxes" });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).getByText("No sandbox usage in this period."),
    ).toBeDefined();
    expect(within(summary).queryByText("Unrelated")).toBeNull();
    expect(
      within(summary).queryByText("Sandbox usage unavailable."),
    ).toBeNull();
    expect(within(summary).queryByRole("table")).toBeNull();
  });

  it.each([
    { label: "partial", coverage: "partial" as const },
    { label: "unavailable", coverage: "unavailable" as const },
  ])(
    "preserves $label report behavior with a nonempty account list and no task rows",
    async ({ coverage }) => {
      mocks.taskNavigation = true;
      mocks.taskHosts = [];
      mocks.sandboxRows = [
        sandboxSummaryFixture({
          id: "unrelated-sandbox",
          hostId: "host-outside-task",
          displayName: "Unrelated",
        }),
      ];
      renderDialog(usageSummaryResponse, () => ({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage,
        sandboxes: [],
      }));

      const heading = await screen.findByRole("heading", {
        name: "Sandboxes · Unavailable",
      });
      const summary = heading.closest("section");
      if (summary === null) throw new Error("missing sandbox summary");
      await within(summary).findByText(
        coverage === "partial"
          ? "Sandbox charges are still catching up."
          : "Sandbox usage unavailable.",
      );
      expect(
        within(summary).queryByText("No sandbox usage in this period."),
      ).toBeNull();
      if (coverage === "partial") {
        expect(
          within(summary).getByText("Sandbox charges are still catching up."),
        ).toBeDefined();
      } else {
        expect(
          within(summary).getByText("Sandbox usage unavailable."),
        ).toBeDefined();
      }
    },
  );

  it("shows an empty report-only task state after a failed report with an empty account list", async () => {
    mocks.taskNavigation = false;
    mocks.sandboxRows = [];
    renderDialog(usageSummaryResponse, () =>
      Promise.reject(
        new HostRpcError({
          code: "FORBIDDEN",
          message: "Access denied",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      ),
    );

    await screen.findByText("No sandbox usage in this period.");
    const heading = await screen.findByRole("heading", { name: "Sandboxes" });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).getByText("No sandbox usage in this period."),
    ).toBeDefined();
    expect(
      within(summary).queryByText("Sandbox usage unavailable."),
    ).toBeNull();
    expect(within(summary).queryByRole("table")).toBeNull();
  });

  it("shows the task empty state after a failed report with a successfully empty account list", async () => {
    mocks.taskNavigation = true;
    mocks.taskHosts = [];
    mocks.sandboxRows = [];
    renderDialog(usageSummaryResponse, () =>
      Promise.reject(
        new HostRpcError({
          code: "FORBIDDEN",
          message: "Access denied",
          requestId: "sandbox-read",
          method: "host.usage.sandboxSummary",
          fatalDetails: null,
        }),
      ),
    );

    await screen.findByText("No sandbox usage in this period.");
    const heading = await screen.findByRole("heading", { name: "Sandboxes" });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).queryByText("Sandbox usage unavailable."),
    ).toBeNull();
    expect(within(summary).queryByRole("table")).toBeNull();
  });

  it.each(["partial", "unavailable"] as const)(
    "shows the report-only empty state for %s coverage with an empty account list",
    async (coverage) => {
      mocks.taskNavigation = false;
      mocks.sandboxRows = [];
      renderDialog(usageSummaryResponse, () => ({
        window: { fromAtMs: 0, toAtMs: 1 },
        coverage,
        sandboxes: [],
      }));

      await screen.findByText("No sandbox usage in this period.");
      const heading = await screen.findByRole("heading", {
        name: "Sandboxes",
      });
      const summary = heading.closest("section");
      if (summary === null) throw new Error("missing sandbox summary");
      expect(
        within(summary).queryByText("Sandbox usage unavailable."),
      ).toBeNull();
      expect(within(summary).queryByRole("table")).toBeNull();
    },
  );

  it("shows the task empty state for a complete report when task rows are unavailable", async () => {
    mocks.taskNavigation = true;
    mocks.sandboxListError = true;
    renderDialog(usageSummaryResponse, () => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [],
    }));

    await screen.findByText("No sandbox usage in this period.");
    const heading = await screen.findByRole("heading", { name: "Sandboxes" });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).getByText("No sandbox usage in this period."),
    ).toBeDefined();
    expect(
      within(summary).queryByText("Sandbox usage unavailable."),
    ).toBeNull();
    expect(within(summary).queryByRole("table")).toBeNull();
  });

  it("uses the confirmed empty account list when task-host lookup is denied", async () => {
    mocks.taskNavigation = true;
    mocks.taskHostsDenied = true;
    mocks.sandboxRows = [];
    const sandboxHandler = vi.fn((): SandboxUsageResponse => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "complete",
      sandboxes: [],
    }));
    renderDialog(usageSummaryResponse, sandboxHandler);

    await screen.findByText("No sandbox usage in this period.");
    const heading = await screen.findByRole("heading", { name: "Sandboxes" });
    const summary = heading.closest("section");
    if (summary === null) throw new Error("missing sandbox summary");
    expect(
      within(summary).queryByText("Sandbox usage unavailable."),
    ).toBeNull();
    expect(within(summary).queryByRole("table")).toBeNull();
    expect(sandboxHandler).not.toHaveBeenCalled();
  });

  it("does not offer a navigation target from unavailable reporting coverage", async () => {
    const handler = vi.fn((): SandboxUsageResponse => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "unavailable",
      sandboxes: [
        {
          sandboxId: "sandbox-a",
          settledAmountMc: 1250,
          awakeMinutes: 1,
          suspendedMinutes: 0,
          lifetimeAwakeMinutes: 900,
          days: [],
        },
      ],
    }));
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalled());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(
      screen
        .getByRole("button", { name: /^Sandboxes$/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByText("Sandbox usage unavailable.")).toBeDefined();
    expect(useSandboxUsageNavigation.getState().request).toBeNull();
  });

  it("does not pass lifetime minutes from an unavailable report into selected detail", async () => {
    mocks.selectedSandboxId = "sandbox-a";
    const handler = vi.fn((): SandboxUsageResponse => ({
      window: { fromAtMs: 0, toAtMs: 1 },
      coverage: "unavailable",
      sandboxes: [
        {
          sandboxId: "sandbox-a",
          settledAmountMc: 1250,
          awakeMinutes: 1,
          suspendedMinutes: 0,
          lifetimeAwakeMinutes: 900,
          days: [],
        },
      ],
    }));
    const { queryClient } = renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalled());
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByTestId("selected-sandbox-lifetime").textContent).toBe(
      "Unavailable",
    );
    expect(screen.getByTestId("selected-sandbox-daily").textContent).toBe(
      "null",
    );
  });

  it("passes the selected sandbox daily report for the current window", async () => {
    const user = userEvent.setup();
    mocks.selectedSandboxId = "sandbox-a";
    const handler = vi.fn(
      (request: SandboxUsageRequest): SandboxUsageResponse => ({
        window: { fromAtMs: 0, toAtMs: request.windowDays === 7 ? 100 : 200 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1000,
            awakeMinutes: 1,
            suspendedMinutes: 0,
            lifetimeAwakeMinutes: 10,
            days: [
              {
                date: request.windowDays === 7 ? "2026-12-09" : "2026-12-01",
                settledAmountMc: request.windowDays === 7 ? -250 : 12345,
              },
            ],
          },
          {
            sandboxId: "sandbox-other",
            settledAmountMc: 5000,
            awakeMinutes: 2,
            suspendedMinutes: 0,
            lifetimeAwakeMinutes: 20,
            days: [{ date: "2026-12-10", settledAmountMc: 5000 }],
          },
        ],
      }),
    );
    renderDialog(usageSummaryResponse, handler);
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("selected-sandbox-daily").textContent),
      ).toEqual({
        coverage: "complete",
        days: [{ date: "2026-12-09", settledAmountMc: -250 }],
        windowDays: 7,
        timezone: "UTC",
        fromAtMs: 0,
        toAtMs: 100,
      }),
    );
    await user.click(screen.getByTestId("usage-window-30"));
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("selected-sandbox-daily").textContent),
      ).toEqual({
        coverage: "complete",
        days: [{ date: "2026-12-01", settledAmountMc: 12345 }],
        windowDays: 30,
        timezone: "UTC",
        fromAtMs: 0,
        toAtMs: 200,
      }),
    );
    expect(handler.mock.calls.at(-1)?.[0]).toMatchObject({
      epicId: "epic-1",
      owner: null,
      windowDays: 30,
    });
  });

  it("passes the report request timezone even if the renderer timezone changes while it is pending", async () => {
    mocks.selectedSandboxId = "sandbox-a";
    mocks.sandboxRows = [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
    ];
    mocks.timezone = "America/Los_Angeles";
    const pending = Promise.withResolvers<SandboxUsageResponse>();
    const handler = vi.fn((_request: SandboxUsageRequest) => pending.promise);
    const { rerender } = renderDialog(usageSummaryResponse, handler);
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    expect(handler.mock.calls[0]?.[0]).toMatchObject({
      timezone: "America/Los_Angeles",
    });
    mocks.timezone = "Asia/Kolkata";
    act(() => rerender());
    await act(async () => {
      pending.resolve({
        window: { fromAtMs: 0, toAtMs: 100 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sandbox-a",
            settledAmountMc: 1250,
            awakeMinutes: 1,
            suspendedMinutes: 0,
            lifetimeAwakeMinutes: 10,
            days: [{ date: "2026-12-01", settledAmountMc: 1250 }],
          },
        ],
      });
      await pending.promise;
    });
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("selected-sandbox-daily").textContent),
      ).toMatchObject({
        timezone: "America/Los_Angeles",
        days: [{ date: "2026-12-01", settledAmountMc: 1250 }],
      }),
    );
  });

  it("passes partial reporting as partial rather than a complete daily chart", async () => {
    mocks.selectedSandboxId = "sandbox-a";
    const handler = vi.fn((): SandboxUsageResponse => ({
      window: { fromAtMs: 0, toAtMs: 200 },
      coverage: "partial",
      sandboxes: [
        {
          sandboxId: "sandbox-a",
          settledAmountMc: null,
          awakeMinutes: null,
          suspendedMinutes: null,
          lifetimeAwakeMinutes: null,
          days: [{ date: "2026-12-01", settledAmountMc: 500 }],
        },
      ],
    }));
    renderDialog(usageSummaryResponse, handler);
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId("selected-sandbox-daily").textContent),
      ).toEqual({
        coverage: "partial",
        days: [{ date: "2026-12-01", settledAmountMc: 500 }],
        windowDays: 7,
        timezone: "UTC",
        fromAtMs: 0,
        toAtMs: 200,
      }),
    );
  });

  it("renders the headline and the by-chat breakdown once open", async () => {
    renderDialog(usageSummaryResponse, undefined);
    const costFigure = await screen.findByTestId("usage-cost-figure");
    expect(within(costFigure).getByText("$2.50*")).toBeTruthy();
    expect(
      within(costFigure).getByTestId("usage-cost-footnote").textContent,
    ).toContain("if billed at full API rate");
    await waitFor(() => {
      expect(screen.getByTestId("usage-chat-breakdown")).toBeTruthy();
    });
    expect(screen.getByText("Chat chat-1")).toBeTruthy();
  });

  it("closes and hands off to the Settings usage dashboard from 'View full usage'", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");

    await user.click(screen.getByTestId("epic-usage-view-full-dashboard"));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mocks.openSettings).toHaveBeenCalledWith({
      section: "usage",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  });

  it("plots the requested response window", async () => {
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");
    await waitFor(() => {
      expect(screen.getByTestId("usage-daily-chart")).toBeTruthy();
    });
    expect(chartDayCount()).toBe(30);
  });

  it("groups the chart by harness by default, and by model after switching the toggle", async () => {
    const user = userEvent.setup();
    renderDialog(usageSummaryResponseWithTwoBuckets, undefined);
    await screen.findByTestId("usage-cost-figure");
    await waitFor(() => {
      expect(screen.getByTestId("usage-daily-chart")).toBeTruthy();
    });
    expect(chartSeriesNames()).toEqual(["claude", "codex"]);

    await user.click(screen.getByTestId("usage-chart-groupby-model"));

    await waitFor(() => {
      expect(chartSeriesNames()).toEqual(["claude-sonnet-5", "gpt-5.6-sol"]);
    });
    // The harness split keeps its own harness-keyed scale: with the chart's
    // key space now models, a single shared scale would drop every split
    // row to the "Other" fallback token.
    const dot = screen
      .getByTestId("usage-harness-split-row-claude")
      .querySelector("span");
    expect(dot?.style.getPropertyValue("--swatch")).toBe(
      "var(--usage-harness-claude)",
    );
  });

  it("routes an empty window to the empty state, offering only wider windows", async () => {
    const user = userEvent.setup();
    const handler = vi.fn(
      (_request: UsageSummaryRequest): UsageSummaryResponse => {
        const base = usageSummaryResponse();
        return {
          ...base,
          summary: {
            ...base.summary,
            totals: { ...base.summary.totals, factCount: 0, knownCostUsd: 0 },
            buckets: [],
            chatBuckets: [],
          },
        };
      },
    );
    renderDialog(handler, undefined);

    await screen.findByTestId("usage-dialog-empty");
    // The empty routing owns the state entirely: no hero, no breakdown, no
    // toggle - not a loaded layout full of zero-crumbs.
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    expect(screen.queryByTestId("usage-chat-breakdown")).toBeNull();
    expect(screen.queryByTestId("usage-chart-groupby-harness")).toBeNull();
    expect(screen.queryByTestId("usage-chart-groupby-model")).toBeNull();

    // The default 7-day empty offers the two WIDER windows, and a chip
    // re-issues the request at its window.
    expect(screen.getByTestId("usage-empty-window-30")).toBeTruthy();
    await user.click(screen.getByTestId("usage-empty-window-90"));
    await waitFor(() => {
      expect(handler.mock.calls.at(-1)?.at(0)).toMatchObject({
        windowDays: 90,
      });
    });
    expect(
      screen.getByTestId("usage-window-90").getAttribute("data-state"),
    ).toBe("active");

    // A 90-day empty offers none - a chip that re-requests the current
    // window would be a broken control.
    await screen.findByTestId("usage-dialog-empty");
    expect(screen.queryByTestId("usage-empty-window-30")).toBeNull();
    expect(screen.queryByTestId("usage-empty-window-90")).toBeNull();
  });

  it("qualifies an empty local-plane read instead of claiming an account-wide zero", async () => {
    renderDialog((_request: UsageSummaryRequest): UsageSummaryResponse => {
      const base = usageSummaryResponse();
      return {
        ...base,
        // A local read speaks for THIS machine only, so its zero is not the
        // account's zero. The loaded branch carries that qualification on
        // the cost figure; routing to the empty state must not drop it.
        servedBy: "local",
        summary: {
          ...base.summary,
          totals: { ...base.summary.totals, factCount: 0, knownCostUsd: 0 },
          buckets: [],
          chatBuckets: [],
        },
      };
    }, undefined);

    await screen.findByTestId("usage-dialog-empty");
    expect(
      screen.getByTestId("usage-served-by-local-note").textContent,
    ).toContain("This computer's usage only");
  });

  it("keeps the absent-usage disclaimer with the stat tiles", async () => {
    renderDialog((_request: UsageSummaryRequest): UsageSummaryResponse => {
      const base = usageSummaryResponse();
      return {
        ...base,
        summary: {
          ...base.summary,
          // Turns that reported nothing add a silent zero to every token sum
          // in the tiles, so the tiles cannot stand unqualified.
          usageCompletenessBreakdown: { measured: 1, partial: 0, absent: 2 },
        },
      };
    }, undefined);

    const note = await screen.findByTestId("usage-stat-tiles-absent-note");
    expect(note.textContent).toContain("2 turns");
    // Paired with the tiles themselves, the way Settings pairs them.
    expect(
      within(screen.getByTestId("epic-usage-hero")).getByTestId(
        "usage-stat-tiles-absent-note",
      ),
    ).toBeTruthy();
  });

  it("renders the layout skeleton inside the constant frame while loading", async () => {
    renderDialog(usageSummaryResponse, undefined);

    // Synchronously after mount the query has not resolved: the body shows
    // the layout-mirroring skeleton, never a spinner line, while the frame
    // (window picker, footer) is already in place around it.
    expect(screen.getByTestId("usage-dialog-skeleton")).toBeTruthy();
    // The skeleton blocks are `aria-hidden`, so the state carries its name
    // in an sr-only status instead - visually a skeleton, audibly still
    // "Loading usage…", which the spinner line it replaced used to say.
    const status = screen.getByTestId("usage-dialog-skeleton");
    expect(status.getAttribute("role")).toBe("status");
    expect(screen.getByText("Loading usage…").className).toContain("sr-only");
    expect(screen.getByTestId("usage-window-7")).toBeTruthy();
    expect(screen.getByTestId("epic-usage-view-full-dashboard")).toBeTruthy();

    // Every block must override the primitive's `bg-muted`: preset themes
    // define `--muted` identical to `--popover` (the dialog surface), which
    // made the whole skeleton render invisibly. A foreground-alpha fill is
    // the surface-independent guarantee.
    const blocks = status.querySelectorAll('[data-slot="skeleton"]');
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block.className).toContain("bg-foreground/10");
      expect(block.className).not.toContain("bg-muted");
    }

    await screen.findByTestId("usage-cost-figure");
    expect(screen.queryByTestId("usage-dialog-skeleton")).toBeNull();
  });

  it("keeps the fixed-frame and responsive structure classes on the shell", async () => {
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");

    // jsdom can't exercise container queries or viewport variants - the
    // structure and classes ARE the testable contract here; rendering-level
    // verification is the manual pass.
    const content = screen.getByTestId("epic-usage-dialog");
    expect(content.className).toContain("h-[min(88dvh,46rem)]");
    expect(content.className).toContain("sm:max-w-3xl");
    expect(content.className).toContain("max-[28rem]:bottom-0");
    expect(content.className).toContain("max-[28rem]:h-[94dvh]");
    expect(screen.getByTestId("usage-dialog-body").className).toContain(
      "@container",
    );
    expect(screen.getByTestId("epic-usage-hero").className).toContain(
      "@min-[40rem]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]",
    );
    // This dialog HAS a footer, and the footer is what absorbs the sheet's
    // home-indicator inset - the body must not double it.
    expect(screen.getByTestId("usage-dialog-body").className).not.toContain(
      "safe-area-inset-bottom",
    );
  });

  it("renders a retryable error card, never a silent fallback, when the RPC fails", async () => {
    renderDialog(() => {
      throw new Error("boom");
    }, undefined);
    expect(await screen.findByTestId("usage-error-card")).toBeTruthy();
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    // The frame stays constant around the error fill.
    expect(screen.getByTestId("usage-window-7")).toBeTruthy();
    expect(screen.getByTestId("epic-usage-view-full-dashboard")).toBeTruthy();
  });

  it("hides model image actions while sandbox detail is selected", async () => {
    mocks.selectedSandboxId = "sandbox-a";
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("selected-sandbox-lifetime");
    expect(screen.queryByTestId("epic-usage-copy-image")).toBeNull();
    expect(screen.queryByTestId("epic-usage-download-image")).toBeNull();
    expect(screen.queryByTestId("epic-usage-share-image")).toBeNull();
  });

  it("enables the image-export footer buttons and renders the capture region once loaded", async () => {
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");

    const copyButton = screen.getByTestId("epic-usage-copy-image");
    const downloadButton = screen.getByTestId("epic-usage-download-image");
    expect(copyButton instanceof HTMLButtonElement && copyButton.disabled).toBe(
      false,
    );
    expect(
      downloadButton instanceof HTMLButtonElement && downloadButton.disabled,
    ).toBe(false);
    expect(screen.getByTestId("epic-usage-export-region")).toBeTruthy();
  });

  it("hides export actions when a model query fails over previously loaded data", async () => {
    const { queryClient } = renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");
    expect(screen.getByTestId("epic-usage-copy-image")).toBeDefined();
    const query = queryClient
      .getQueryCache()
      .findAll({
        predicate: (entry) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            entry.queryKey,
            "host.usage.summary",
          ),
      })
      .at(0);
    if (query === undefined || query.state.data === undefined)
      throw new Error("missing loaded model query");
    act(() =>
      query.setState({ status: "error", error: new Error("read failed") }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("epic-usage-copy-image")).toBeNull(),
    );
    expect(query.state.data).toBeDefined();
    expect(screen.queryByTestId("epic-usage-download-image")).toBeNull();
  });

  it("hides the image-export footer buttons when the window has no facts", async () => {
    const handler = vi.fn(
      (_request: UsageSummaryRequest): UsageSummaryResponse => {
        const base = usageSummaryResponse();
        return {
          ...base,
          summary: {
            ...base.summary,
            totals: { ...base.summary.totals, factCount: 0, knownCostUsd: 0 },
            buckets: [],
            chatBuckets: [],
          },
        };
      },
    );
    renderDialog(handler, undefined);

    await screen.findByTestId("usage-dialog-empty");
    expect(screen.queryByTestId("epic-usage-copy-image")).toBeNull();
    expect(screen.queryByTestId("epic-usage-download-image")).toBeNull();
    expect(screen.queryByTestId("epic-usage-share-image")).toBeNull();
  });

  it("captures the export region and copies it to the clipboard from 'Copy image'", async () => {
    const user = userEvent.setup();
    const blob = new Blob(["fake-png-bytes"], { type: "image/png" });
    mocks.captureUsageExportImageBlob.mockResolvedValue(blob);
    mocks.copyImageBlobPromiseToClipboard.mockResolvedValue(undefined);
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");
    const exportRegion = screen.getByTestId("epic-usage-export-region");

    await user.click(screen.getByTestId("epic-usage-copy-image"));

    await waitFor(() => {
      expect(mocks.copyImageBlobPromiseToClipboard).toHaveBeenCalledTimes(1);
    });
    const [captured] = mocks.copyImageBlobPromiseToClipboard.mock.calls[0];
    await expect(captured).resolves.toBe(blob);
    expect(mocks.captureUsageExportImageBlob).toHaveBeenCalledWith({
      region: exportRegion,
      heading: "Usage",
      subheading: "Cost and token usage for this task.",
    });
    expect(mocks.saveBlobToDisk).not.toHaveBeenCalled();
  });

  it("hands the pending capture to the clipboard on click, before it resolves", async () => {
    const user = userEvent.setup();
    const blob = new Blob(["fake-png-bytes"], { type: "image/png" });
    let resolveCapture: (value: Blob) => void = () => undefined;
    mocks.captureUsageExportImageBlob.mockReturnValue(
      new Promise<Blob>((resolve) => {
        resolveCapture = resolve;
      }),
    );
    mocks.copyImageBlobPromiseToClipboard.mockResolvedValue(undefined);
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");

    await user.click(screen.getByTestId("epic-usage-copy-image"));

    // The clipboard call is what has to happen inside the click's user
    // activation, so it must already have been made while the capture it was
    // handed is still pending - not after the blob lands.
    expect(mocks.copyImageBlobPromiseToClipboard).toHaveBeenCalledTimes(1);
    const [captured] = mocks.copyImageBlobPromiseToClipboard.mock.calls[0];
    resolveCapture(blob);
    await expect(captured).resolves.toBe(blob);
  });

  it("disables the download button too while a copy export is in flight", async () => {
    const user = userEvent.setup();
    const blob = new Blob(["fake-png-bytes"], { type: "image/png" });
    let resolveCapture: (value: Blob) => void = () => undefined;
    mocks.captureUsageExportImageBlob.mockReturnValue(
      new Promise<Blob>((resolve) => {
        resolveCapture = resolve;
      }),
    );
    mocks.copyImageBlobPromiseToClipboard.mockImplementation(
      async (blobPromise) => {
        await blobPromise;
      },
    );
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");

    await user.click(
      screen.getByRole<HTMLButtonElement>("button", { name: "Copy image" }),
    );

    // A capture is a full-region rasterisation, so the two legs share one
    // mutation: while the copy runs, DOWNLOAD is disabled too - not just the
    // button that was pressed.
    const downloadButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Download image",
    });
    await waitFor(() => {
      expect(downloadButton.disabled).toBe(true);
    });
    expect(mocks.captureUsageExportImageBlob).toHaveBeenCalledTimes(1);

    resolveCapture(blob);

    await waitFor(() => {
      expect(downloadButton.disabled).toBe(false);
    });
  });

  it("captures the export region and saves it to disk from 'Download image'", async () => {
    const user = userEvent.setup();
    const blob = new Blob(["fake-png-bytes"], { type: "image/png" });
    mocks.captureUsageExportImageBlob.mockResolvedValue(blob);
    mocks.downloadBlobToDevice.mockResolvedValue({
      name: "traycer-usage-7d.png",
      path: null,
    });
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");
    const exportRegion = screen.getByTestId("epic-usage-export-region");

    await user.click(screen.getByTestId("epic-usage-download-image"));

    await waitFor(() => {
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledWith(
        blob,
        "traycer-usage-7d.png",
        // This harness mounts no runner host, so there is no native save
        // route and the download falls through to the browser APIs.
        null,
      );
    });
    expect(mocks.captureUsageExportImageBlob).toHaveBeenCalledWith({
      region: exportRegion,
      heading: "Usage",
      subheading: "Cost and token usage for this task.",
    });
    expect(mocks.copyImageBlobPromiseToClipboard).not.toHaveBeenCalled();
  });

  it("adds share alongside copy on a shell whose save route is an OS chooser", async () => {
    // Same policy as the Settings surface, from the same shared hook: the
    // two usage surfaces cannot drift into different control sets.
    mocks.hasSeparateDownloadRoute.mockReturnValue(true);
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");

    expect(screen.getByTestId("epic-usage-copy-image").textContent).toContain(
      "Copy image",
    );
    expect(screen.getByTestId("epic-usage-share-image").textContent).toContain(
      "Share image",
    );
    expect(
      screen.getByTestId("epic-usage-download-image").textContent,
    ).toContain("Download image");
  });

  it("drops copy where the shell cannot put an image on the clipboard", async () => {
    mocks.hasSeparateDownloadRoute.mockReturnValue(true);
    mocks.useCanCopyImages.mockReturnValue(false);
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");

    expect(screen.queryByTestId("epic-usage-copy-image")).toBeNull();
    expect(screen.getByTestId("epic-usage-share-image")).toBeTruthy();
    expect(screen.getByTestId("epic-usage-download-image")).toBeTruthy();
  });

  it("sends share through the shell's own save route and download past it", async () => {
    const user = userEvent.setup();
    const blob = new Blob(["fake-png-bytes"], { type: "image/png" });
    mocks.hasSeparateDownloadRoute.mockReturnValue(true);
    mocks.captureUsageExportImageBlob.mockResolvedValue(blob);
    mocks.saveBlobToDisk.mockResolvedValue({ name: "shared.png", path: null });
    mocks.downloadBlobToDevice.mockResolvedValue({
      name: "traycer-usage-7d.png",
      path: "file:///docs/Traycer/traycer-usage-7d.png",
    });
    renderDialog(usageSummaryResponse, undefined);
    await screen.findByTestId("usage-cost-figure");

    await user.click(screen.getByTestId("epic-usage-share-image"));
    await waitFor(() => {
      expect(mocks.saveBlobToDisk).toHaveBeenCalledTimes(1);
    });
    expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("epic-usage-download-image"));
    await waitFor(() => {
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1);
    });
    expect(mocks.saveBlobToDisk).toHaveBeenCalledTimes(1);
  });
});
