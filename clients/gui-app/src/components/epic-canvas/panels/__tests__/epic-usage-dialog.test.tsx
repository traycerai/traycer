import "@/components/usage-analytics/__tests__/preload-echarts";
import {
  mocks,
  factory,
  usageSummaryResponse,
  renderDialog,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
} from "@/components/epic-canvas/panels/__tests__/epic-usage-dialog-harness";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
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

function startInteractionClock(): void {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

// Let delayed dispatch run without crossing the shortest regular poll (one minute).
async function flushInteraction(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(59_999);
  });
}

describe("<EpicUsageDialog />", () => {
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

  it("switches the daily chart between cost, tokens and turns without re-requesting or changing scope", async () => {
    const handler = vi.fn((_request: UsageSummaryRequest) => {
      const base = usageSummaryResponseWithTwoBuckets();
      const [claude, codex] = base.summary.buckets;
      return {
        ...base,
        coverage: {
          pricedFactCount: 3,
          unpricedFactCount: 2,
          pricedTokenCount: 570,
          unpricedTokenCount: 15,
        },
        summary: {
          ...base.summary,
          outcomeBreakdown: { ...base.summary.outcomeBreakdown, completed: 5 },
          usageCompletenessBreakdown: {
            ...base.summary.usageCompletenessBreakdown,
            measured: 5,
          },
          totals: {
            ...base.summary.totals,
            factCount: 5,
            knownCostUsd: 2.5,
            knownReasoningTokens: 20,
            tokens: {
              uncachedInputTokens: 110,
              cacheReadInputTokens: 400,
              cacheCreationTokens: 20,
              outputTokens: 55,
            },
          },
          buckets: [
            {
              ...claude,
              factCount: 3,
              tokens: {
                uncachedInputTokens: 100,
                cacheReadInputTokens: 400,
                cacheCreationTokens: 20,
                outputTokens: 50,
              },
              knownReasoningTokens: 20,
            },
            {
              ...codex,
              factCount: 2,
              knownCostUsd: 0,
              costProvenance: "unpriced" as const,
              tokens: {
                uncachedInputTokens: 10,
                cacheReadInputTokens: 0,
                cacheCreationTokens: 0,
                outputTokens: 5,
              },
            },
          ],
        },
      };
    });
    renderDialog(handler, undefined);
    await screen.findByTestId("usage-cost-figure");
    const plottedAug9 = (): readonly string[] => {
      const row = within(screen.getByTestId("usage-daily-chart-data-table"))
        .getAllByRole("row")
        .find((entry) => entry.querySelector("th")?.textContent === "Aug 9");
      if (row === undefined) throw new Error("no Aug 9 row in the chart table");
      return Array.from(row.querySelectorAll("td"), (cell) => cell.textContent);
    };
    expect(plottedAug9()).toEqual(["$2.50", "$0.00"]);
    expect(handler.mock.calls[0]?.[0]).toMatchObject({ epicId: "epic-1" });
    const callsBefore = handler.mock.calls.length;

    startInteractionClock();
    fireEvent.mouseDown(screen.getByTestId("usage-metric-tokens"));
    expect(plottedAug9()).toEqual(["570", "15"]);

    fireEvent.mouseDown(screen.getByTestId("usage-metric-turns"));
    expect(plottedAug9()).toEqual(["3", "2"]);
    expect(screen.getByTestId("usage-cost-footnote").textContent).toContain(
      "2 turns not counted",
    );

    await flushInteraction();
    expect(handler).toHaveBeenCalledTimes(callsBefore);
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

  it.each([true, false])(
    "Usage sends no dashboard requests with dashboard support %s",
    async (supported) => {
      const metrics = vi.fn();
      const config = vi.fn();
      const items = vi.fn();
      factory.handlers = {
        "host.factory.metrics": metrics,
        "host.factory.dashboard.get": config,
        "host.work.items.list": items,
      };
      recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
        "host.usage.summary",
        "host.usage.sandboxSummary",
        ...(supported
          ? [
              "host.factory.metrics",
              "host.factory.dashboard.get",
              "host.work.items.list",
            ]
          : []),
      ]);
      renderDialog(usageSummaryResponse, undefined);

      await screen.findByTestId("usage-cost-figure");
      expect(screen.getByRole("heading", { name: "Usage" })).toBeDefined();
      expect(screen.queryByRole("heading", { name: "Dashboard" })).toBeNull();
      expect(screen.queryByTestId("factory-dashboard")).toBeNull();
      expect(metrics).not.toHaveBeenCalled();
      expect(config).not.toHaveBeenCalled();
      expect(items).not.toHaveBeenCalled();
    },
  );
});
