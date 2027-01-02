import "@/components/usage-analytics/__tests__/preload-echarts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UsageSummaryPanel } from "@/components/usage-analytics/usage-summary-panel";
import {
  ENVIRONMENTS,
  TEAM_ID,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import type { UsageOwnerControl } from "@/hooks/usage-analytics/use-usage-owner-control";
import { buildUsageOwnerOptions } from "@/lib/usage-analytics/usage-owner-scope";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { formatDateRangeLabel } from "@/lib/usage-analytics/format-metric-value";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";

type UsageSummaryResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
type UsageSummaryRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;

const mocks = vi.hoisted(() => ({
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

// The shell capability behind "Copy image". Mocked at the hook rather than by
// mounting a runner host, so a case states the one fact it varies.
vi.mock("@/hooks/images/use-can-copy-images", () => ({
  useCanCopyImages: mocks.useCanCopyImages,
}));

// html-to-image's `toBlob` rasterises via a canvas that jsdom can't back -
// the hook's own capture step is stubbed here so these tests exercise the
// panel's wiring (which node it resolves, what it hands off) rather than
// real rasterisation. Mirrors the mocking pattern in
// `epic-usage-dialog.test.tsx`.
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
  // Browser-runtime shape: the picker never reports a path, so the saved
  // toast has no "Open file" action to offer.
  canOpenSavedFile: () => false,
  openSavedFile: vi.fn(),
}));

beforeEach(() => {
  // The shape of every shell whose own save route IS the download - desktop
  // and a plain browser tab. The share-sheet shape is opted into per case.
  mocks.hasSeparateDownloadRoute.mockReturnValue(false);
  // Every shell but a chooser-only one can honour a Download.
  mocks.canDownloadToDevice.mockReturnValue(true);
  mocks.useCanCopyImages.mockReturnValue(true);
});

afterEach(() => {
  cleanup();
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

const RESPONSE_WINDOW = {
  timezone: "UTC",
  windowDays: 30,
  startAtInclusive: Date.parse("2026-07-11T00:00:00Z"),
  endAtExclusive: Date.parse("2026-08-10T00:00:00Z"),
} satisfies UsageSummaryResponse["summary"]["window"];

// The panel builds its subheading from the response's own window (see
// `daysForResponse`/`formatDateRangeLabel` in `usage-summary-panel.tsx`) -
// computed here with the same helpers rather than hand-typed, so the
// assertion tracks the panel's actual label instead of a guess at its format.
const EXPECTED_DATE_RANGE = formatDateRangeLabel(
  lastNCalendarDays(
    RESPONSE_WINDOW.windowDays,
    RESPONSE_WINDOW.timezone,
    RESPONSE_WINDOW.endAtExclusive - 1,
  ),
);

// The metric is part of the subheading because the activity calendar in the
// image follows it with no toggle beside it. The separator and the metric
// wording are asserted literally - this is the text a reader of the exported PNG
// sees.
const EXPECTED_SUBHEADING = `${EXPECTED_DATE_RANGE} · Cost`;

function usageSummaryResponse(): UsageSummaryResponse {
  return {
    servedBy: "cloud",
    summary: {
      window: RESPONSE_WINDOW,
      epicId: null,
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
      chatBuckets: [],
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

const FIXED_OWNER: UsageOwnerControl = {
  kind: "fixed",
  owner: { kind: "none" },
};

function renderPanel(
  handler: (
    request: UsageSummaryRequest,
  ) => UsageSummaryResponse | Promise<UsageSummaryResponse>,
  initial: UsageOwnerControl,
): { readonly setControl: (control: UsageOwnerControl) => void } {
  // The connection registry owns the host row. The requester routes calls
  // to that host through the shared client.
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    // Load-bearing, not boilerplate: a requester resolves its entry through
    // this at property-access time, and `captureAuthority` refuses a routed
    // entry that no longer matches the live directory. Omit it and every
    // request is silently never issued - the panel renders but no figure ever
    // arrives.
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: { "host.usage.summary": handler },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
  const panel = (ownerControl: UsageOwnerControl): ReactNode => (
    <UsageSummaryPanel
      client={client}
      hostNames={new Map()}
      currentHostId={mockLocalHostEntry.hostId}
      plane={null}
      ownerControl={ownerControl}
    />
  );
  const view = render(panel(initial), { wrapper });
  return { setControl: (control) => view.rerender(panel(control)) };
}

describe("<UsageSummaryPanel /> image export", () => {
  it("waits for the year despite a cached quarter and retries only the failed year", async () => {
    const user = userEvent.setup();
    const year = Promise.withResolvers<UsageSummaryResponse>();
    const reads: number[] = [];
    renderPanel((request) => {
      reads.push(request.windowDays);
      if (
        request.windowDays === 365 &&
        reads.filter((days) => days === 365).length === 1
      )
        return year.promise;
      return usageSummaryResponse();
    }, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");
    await user.click(screen.getByRole("tab", { name: "90 days" }));
    await screen.findByTestId("usage-cost-figure");
    expect(reads).toContain(90);
    expect(
      screen.getByTestId("usage-download-image").hasAttribute("disabled"),
    ).toBe(true);
    year.reject(new Error("socket hang up"));
    const retry = await screen.findByTestId("usage-error-retry");
    expect(screen.queryByTestId("usage-activity-heatmap")).toBeNull();
    const beforeRetry = reads.length;
    await user.click(retry);
    await screen.findByTestId("usage-activity-heatmap");
    expect(reads.slice(beforeRetry)).toEqual([365]);
  });

  it("enables both export buttons and renders the capture region once loaded", async () => {
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    // Both reads, not just the primary one: `exportReady` also waits for the
    // activity lane to settle, so waiting on the cost figure alone would
    // assert on a pass where the buttons are still legitimately disabled.
    await screen.findByTestId("usage-cost-figure");
    await screen.findByTestId("usage-activity-section");

    const copyButton = screen.getByTestId("usage-copy-image");
    const downloadButton = screen.getByTestId("usage-download-image");
    expect(copyButton instanceof HTMLButtonElement && copyButton.disabled).toBe(
      false,
    );
    expect(
      downloadButton instanceof HTMLButtonElement && downloadButton.disabled,
    ).toBe(false);
    expect(screen.getByTestId("usage-export-region")).toBeTruthy();
  });

  it("disables both export buttons until the query resolves, then enables them", async () => {
    renderPanel(usageSummaryResponse, FIXED_OWNER);

    // Synchronously after mount the query has not resolved yet, so
    // `query.data` is still `undefined` - `exportReady` gates on exactly
    // that (not on fact count), and the buttons must not race ahead of it.
    const copyButton = screen.getByTestId("usage-copy-image");
    const downloadButton = screen.getByTestId("usage-download-image");
    expect(copyButton instanceof HTMLButtonElement && copyButton.disabled).toBe(
      true,
    );
    expect(
      downloadButton instanceof HTMLButtonElement && downloadButton.disabled,
    ).toBe(true);

    await screen.findByTestId("usage-cost-figure");
    await screen.findByTestId("usage-activity-section");
    expect(copyButton instanceof HTMLButtonElement && copyButton.disabled).toBe(
      false,
    );
    expect(
      downloadButton instanceof HTMLButtonElement && downloadButton.disabled,
    ).toBe(false);
  });

  it("captures the export region and copies it to the clipboard from 'Copy image'", async () => {
    const user = userEvent.setup();
    const blob = new Blob(["fake-png-bytes"], { type: "image/png" });
    mocks.captureUsageExportImageBlob.mockResolvedValue(blob);
    mocks.copyImageBlobPromiseToClipboard.mockResolvedValue(undefined);
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");
    const exportRegion = screen.getByTestId("usage-export-region");

    await user.click(screen.getByTestId("usage-copy-image"));

    await waitFor(() => {
      expect(mocks.copyImageBlobPromiseToClipboard).toHaveBeenCalledTimes(1);
    });
    const [captured] = mocks.copyImageBlobPromiseToClipboard.mock.calls[0];
    await expect(captured).resolves.toBe(blob);
    expect(mocks.captureUsageExportImageBlob).toHaveBeenCalledWith({
      region: exportRegion,
      heading: "Usage",
      subheading: EXPECTED_SUBHEADING,
    });
    expect(mocks.saveBlobToDisk).not.toHaveBeenCalled();
  });

  it("names the selected metric in the subheading after the toggle switches", async () => {
    const user = userEvent.setup();
    const blob = new Blob(["fake-png-bytes"], { type: "image/png" });
    mocks.captureUsageExportImageBlob.mockResolvedValue(blob);
    mocks.copyImageBlobPromiseToClipboard.mockResolvedValue(undefined);
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");
    await screen.findByTestId("usage-activity-section");

    await user.click(screen.getByTestId("usage-metric-tokens"));
    await user.click(screen.getByTestId("usage-copy-image"));

    await waitFor(() => {
      expect(mocks.captureUsageExportImageBlob).toHaveBeenCalledWith({
        region: screen.getByTestId("usage-export-region"),
        heading: "Usage",
        subheading: `${EXPECTED_DATE_RANGE} · Tokens`,
      });
    });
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
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");

    await user.click(screen.getByTestId("usage-copy-image"));

    // The clipboard call is what has to happen inside the click's user
    // activation, so it must already have been made while the capture it was
    // handed is still pending - not after the blob lands.
    expect(mocks.copyImageBlobPromiseToClipboard).toHaveBeenCalledTimes(1);
    const [captured] = mocks.copyImageBlobPromiseToClipboard.mock.calls[0];
    resolveCapture(blob);
    await expect(captured).resolves.toBe(blob);
  });

  it("captures the export region and saves it to disk from 'Download image'", async () => {
    const user = userEvent.setup();
    const blob = new Blob(["fake-png-bytes"], { type: "image/png" });
    mocks.captureUsageExportImageBlob.mockResolvedValue(blob);
    mocks.downloadBlobToDevice.mockResolvedValue({
      name: "traycer-usage-30d.png",
      path: null,
    });
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");
    const exportRegion = screen.getByTestId("usage-export-region");

    await user.click(screen.getByTestId("usage-download-image"));

    await waitFor(() => {
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledWith(
        blob,
        expect.stringMatching(/^traycer-usage-30d\.png$/),
        // This harness mounts no runner host, so there is no native save
        // route and the download falls through to the browser APIs.
        null,
      );
    });
    expect(mocks.captureUsageExportImageBlob).toHaveBeenCalledWith({
      region: exportRegion,
      heading: "Usage",
      subheading: EXPECTED_SUBHEADING,
    });
    expect(mocks.copyImageBlobPromiseToClipboard).not.toHaveBeenCalled();
  });

  it("offers no share control on a shell whose save route is already the download", async () => {
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");

    expect(screen.queryByTestId("usage-share-image")).toBeNull();
    expect(screen.getByTestId("usage-copy-image")).toBeTruthy();
  });

  it("adds share alongside copy on a shell whose save route is an OS chooser", async () => {
    // The iOS install: its `saveFile` reaches the share sheet, so share and
    // download are two different acts - and WKWebView does honour an image
    // clipboard write, so Copy stays. All three controls.
    mocks.hasSeparateDownloadRoute.mockReturnValue(true);
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");
    await screen.findByTestId("usage-activity-section");

    expect(screen.getByTestId("usage-copy-image")).toBeTruthy();
    const shareButton = screen.getByTestId("usage-share-image");
    expect(
      shareButton instanceof HTMLButtonElement && shareButton.disabled,
    ).toBe(false);
    expect(screen.getByTestId("usage-download-image")).toBeTruthy();
  });

  it("drops copy where the shell cannot put an image on the clipboard", async () => {
    // The Android install: the write RESOLVES having written nothing, so a
    // Copy button would report a success the clipboard never received. Share
    // and download are unaffected, and the sheet's own Copy action is the
    // route that works.
    mocks.hasSeparateDownloadRoute.mockReturnValue(true);
    mocks.useCanCopyImages.mockReturnValue(false);
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");
    await screen.findByTestId("usage-activity-section");

    expect(screen.queryByTestId("usage-copy-image")).toBeNull();
    expect(screen.getByTestId("usage-share-image")).toBeTruthy();
    expect(screen.getByTestId("usage-download-image")).toBeTruthy();
  });

  it("drops copy on a clipboard-less shell even with no share route", async () => {
    // The two capabilities are independent: losing Copy must not depend on
    // having gained Share.
    mocks.useCanCopyImages.mockReturnValue(false);
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");

    expect(screen.queryByTestId("usage-copy-image")).toBeNull();
    expect(screen.queryByTestId("usage-share-image")).toBeNull();
    expect(screen.getByTestId("usage-download-image")).toBeTruthy();
  });

  it("sends share through the shell's own save route and download past it", async () => {
    const user = userEvent.setup();
    const blob = new Blob(["fake-png-bytes"], { type: "image/png" });
    mocks.hasSeparateDownloadRoute.mockReturnValue(true);
    mocks.captureUsageExportImageBlob.mockResolvedValue(blob);
    mocks.saveBlobToDisk.mockResolvedValue({ name: "shared.png", path: null });
    mocks.downloadBlobToDevice.mockResolvedValue({
      name: "traycer-usage-30d.png",
      path: "file:///docs/Traycer/traycer-usage-30d.png",
    });
    renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");
    await screen.findByTestId("usage-activity-section");

    await user.click(screen.getByTestId("usage-share-image"));
    await waitFor(() => {
      expect(mocks.saveBlobToDisk).toHaveBeenCalledTimes(1);
    });
    expect(mocks.downloadBlobToDevice).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("usage-download-image"));
    await waitFor(() => {
      expect(mocks.downloadBlobToDevice).toHaveBeenCalledTimes(1);
    });
    // The share leg did not run again: the two controls are genuinely
    // separate routes, not one route under two labels.
    expect(mocks.saveBlobToDisk).toHaveBeenCalledTimes(1);
  });

  it("names a team owner's kind, never its label, in the subheading of a picker's export", async () => {
    const user = userEvent.setup();
    mocks.captureUsageExportImageBlob.mockResolvedValue(
      new Blob(["fake-png-bytes"], { type: "image/png" }),
    );
    mocks.copyImageBlobPromiseToClipboard.mockResolvedValue(undefined);
    renderPanel(usageSummaryResponse, {
      kind: "picker",
      options: buildUsageOwnerOptions(ENVIRONMENTS, false),
      defaultOwner: { kind: "environment", environmentId: TEAM_ID },
    });
    await screen.findByTestId("usage-cost-figure");
    await screen.findByTestId("usage-activity-section");
    // The picker shows the team's own label; the image must not.
    expect(screen.getByTestId("usage-owner-picker").textContent).toContain(
      "acme",
    );

    await user.click(screen.getByTestId("usage-copy-image"));

    await waitFor(() => {
      expect(mocks.captureUsageExportImageBlob).toHaveBeenCalledWith(
        expect.objectContaining({
          subheading: `Team · ${EXPECTED_SUBHEADING}`,
        }),
      );
    });
  });

  it("keeps export disabled while the default owner is pending, though the stand-in key's read is cached", async () => {
    const { setControl } = renderPanel(usageSummaryResponse, FIXED_OWNER);
    await screen.findByTestId("usage-cost-figure");
    await screen.findByTestId("usage-activity-section");

    // A picker with no default owner reads under the same `{ kind: "none" }`
    // key the fixed control just filled, so its data is already cached.
    setControl({
      kind: "picker",
      options: buildUsageOwnerOptions(ENVIRONMENTS, false),
      defaultOwner: null,
    });

    expect(await screen.findByText("Loading usage…")).toBeTruthy();
    expect(screen.queryByTestId("usage-export-region")).toBeNull();
    const copyButton = screen.getByTestId("usage-copy-image");
    expect(copyButton instanceof HTMLButtonElement && copyButton.disabled).toBe(
      true,
    );

    setControl({
      kind: "picker",
      options: buildUsageOwnerOptions(ENVIRONMENTS, false),
      defaultOwner: { kind: "environment", environmentId: TEAM_ID },
    });
    await screen.findByTestId("usage-activity-section");
    await waitFor(() => {
      const enabled = screen.getByTestId("usage-copy-image");
      expect(enabled instanceof HTMLButtonElement && enabled.disabled).toBe(
        false,
      );
    });
    expect(screen.getByTestId("usage-export-region")).toBeTruthy();
  });
});
