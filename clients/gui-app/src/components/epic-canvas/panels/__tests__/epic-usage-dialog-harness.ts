/**
 * The real Usage dialog over a mock host, with the mocks both of its test
 * files run under. Import it before anything that reads a mocked module.
 */
import { cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode } from "react";
import { afterEach, beforeEach, vi, type Mock } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TaskDashboardDialog } from "@/components/factory-dashboard/task-dashboard-dialog";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { EpicUsageDialog } from "@/components/epic-canvas/panels/epic-usage-dialog";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { taskSandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxUsageNavigation } from "@/stores/sandboxes/sandbox-usage-navigation";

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
  sandboxListRetainsCachedData: false,
  sandboxListFetching: false,
  sandboxListStale: false,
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
  }) =>
    createElement(
      Fragment,
      null,
      createElement(
        "div",
        { "data-testid": "selected-sandbox-lifetime" },
        props.reportLoading ? "Loading…" : null,
        !props.reportLoading &&
          (props.lifetimeAwakeMinutes === null
            ? "Unavailable"
            : `${String(props.lifetimeAwakeMinutes)} min`),
      ),
      createElement(
        "div",
        { "data-testid": "selected-sandbox-daily" },
        props.reportLoading ? "Loading…" : JSON.stringify(props.dailyCharges),
      ),
    ),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => ({
    data:
      mocks.sandboxListError && !mocks.sandboxListRetainsCachedData
        ? undefined
        : { sandboxes: mocks.sandboxRows },
    isSuccess: !mocks.sandboxListError,
    isError: mocks.sandboxListError,
    isFetching: mocks.sandboxListFetching,
    isStale: mocks.sandboxListStale,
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
  factory.handlers = {};
  resetNegotiatedManifests();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  mocks.sandboxRows = [];
  mocks.sandboxListError = false;
  mocks.sandboxListRetainsCachedData = false;
  mocks.sandboxListFetching = false;
  mocks.sandboxListStale = false;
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

type SandboxUsageRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;
type SandboxUsageResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;

const FIRST_PAGE: Pick<SandboxUsageRequest, "page" | "sandboxId"> = {
  page: { limit: 10, cursor: null, sortBy: "charge" },
  sandboxId: null,
};

function firstArgAt<Request>(
  calls: readonly (readonly [Request])[],
  index: number,
): Request {
  const call = calls.at(index);
  if (call === undefined) throw new Error(`no call at ${String(index)}`);
  return call[0];
}

// Handlers for the work dashboard's calls; a case that wants them sets this
// and records the methods its host negotiated. Reset after every case.
const factory: { handlers: MockHandlerMap<HostRpcRegistry> } = {
  handlers: {},
};

function renderDialog(
  handler: (request: UsageSummaryRequest) => UsageSummaryResponse,
  sandboxHandler:
    | ((
        request: SandboxUsageRequest,
      ) => SandboxUsageResponse | Promise<SandboxUsageResponse>)
    | undefined,
) {
  return renderSurface("usage", handler, sandboxHandler);
}
function renderSurface(
  viewKind: "usage" | "dashboard",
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
        ...factory.handlers,
        "host.usage.summary": handler,
        "host.usage.sandboxSummary":
          sandboxHandler ??
          ((request: SandboxUsageRequest) =>
            taskSandboxUsageAnswer(request, {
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
  const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
    createElement(QueryClientProvider, {
      client: queryClient,
      children: props.children,
    });
  const onOpenChange = vi.fn();
  const dialog = (): ReactNode =>
    viewKind === "dashboard"
      ? createElement(TaskDashboardDialog, {
          hostId: mockLocalHostEntry.hostId,
          viewTabId: "view-tab",
          epicId: "epic-1",
          client,
          open: true,
          onOpenChange,
          initialTabId: null,
          sandboxId: null,
          onSandboxBack: () => undefined,
        })
      : createElement(EpicUsageDialog, {
          epicId: "epic-1",
          client,
          open: true,
          onOpenChange,
          chatTitles: new Map([["chat-1", "Chat chat-1"]]),
          selectedSandboxId: mocks.selectedSandboxId,
          onSandboxOverview: mocks.taskNavigation
            ? mocks.overviewAction
            : undefined,
        });
  const view = render(dialog(), { wrapper });
  return {
    onOpenChange,
    queryClient,
    client,
    rerender: () => view.rerender(dialog()),
  };
}

export {
  mocks,
  factory,
  usageSummaryResponse,
  firstArgAt,
  renderDialog,
  renderSurface,
  FIRST_PAGE,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
  type SandboxUsageRequest,
  type SandboxUsageResponse,
};
