import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UsageSummaryPanel } from "@/components/usage-analytics/usage-summary-panel";
import {
  createUsageHostClient,
  NO_ENVIRONMENT_ACCOUNT,
  hostBucket,
  response,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";

afterEach(cleanup);

function renderPanel(input: {
  /** A function receives the request, so a test can answer a FILTERED query differently. */
  readonly response:
    | UsageSummaryResponse
    | ((request: UsageSummaryRequest) => UsageSummaryResponse);
  readonly hostNames: ReadonlyMap<string, string>;
}): { readonly requests: UsageSummaryRequest[] } {
  const { client, requests } = createUsageHostClient(
    (request) =>
      typeof input.response === "function"
        ? input.response(request)
        : input.response,
    null,
    null,
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
  render(
    <UsageSummaryPanel
      client={client}
      hostNames={input.hostNames}
      currentHostId={mockLocalHostEntry.hostId}
      plane={null}
      account={NO_ENVIRONMENT_ACCOUNT}
      notice={null}
      transactions={false}
    />,
    { wrapper },
  );
  return { requests };
}

describe("<UsageSummaryPanel /> activity section", () => {
  it("falls back to a shorter calendar when the host is too old for the year window", async () => {
    // Hosts update independently of the app: one released before this
    // feature caps windowDays at 90 and rejects the year outright. That
    // must degrade to a shorter calendar, not an error.
    const seen: number[] = [];
    renderPanel({
      response: (request) => {
        seen.push(request.windowDays);
        if (request.windowDays === 365) {
          throw new Error("windowDays must be an integer between 1 and 90");
        }
        return response({
          servedBy: "cloud",
          hostBuckets: [hostBucket("host-a", 3)],
        });
      },
      hostNames: new Map([["host-a", "Studio Mac"]]),
    });

    await screen.findByTestId("usage-cost-figure");
    expect(await screen.findByTestId("usage-activity-heatmap")).toBeTruthy();
    expect(screen.queryByTestId("usage-error-card")).toBeNull();
    expect(seen).toContain(90);
  });

  it("does NOT shrink the calendar for a transient year-read failure", async () => {
    // The 90-day fallback exists for ONE failure: an old host's window cap.
    // A transient error on the year read followed by a lucky 90-day success
    // must surface as an error, not quietly present a quarter of the
    // calendar as if it were the whole thing.
    const seen: number[] = [];
    renderPanel({
      response: (request) => {
        seen.push(request.windowDays);
        if (request.windowDays === 365) {
          throw new Error("socket hang up");
        }
        return response({
          servedBy: "cloud",
          hostBuckets: [hostBucket("host-a", 3)],
        });
      },
      hostNames: new Map([["host-a", "Studio Mac"]]),
    });

    await screen.findByTestId("usage-cost-figure");
    const section = await screen.findByTestId("usage-activity-section");
    expect(await within(section).findByTestId("usage-error-card")).toBeTruthy();
    expect(screen.queryByTestId("usage-activity-heatmap")).toBeNull();
    // And the narrower read never even fired.
    expect(seen).not.toContain(90);
  });

  it("offers hosts that only the FALLBACK calendar read knows about", async () => {
    // An old host that rejects the year can still surface a host (active
    // e.g. 60 days ago) that neither the directory nor the 30-day window
    // knows - the filter has to learn it from the fallback response too.
    const user = userEvent.setup();
    renderPanel({
      response: (request) => {
        if (request.windowDays === 365) {
          throw new Error(
            "windowDays must be an integer between 1 and 90, got 365",
          );
        }
        return response({
          servedBy: "cloud",
          hostBuckets:
            request.windowDays === 90
              ? [hostBucket("host-a", 3), hostBucket("host-sixty-days", 2)]
              : [hostBucket("host-a", 3)],
        });
      },
      hostNames: new Map(),
    });

    await screen.findByTestId("usage-activity-heatmap");
    await user.click(await screen.findByTestId("usage-host-filter"));
    expect(
      await screen.findByTestId("usage-host-filter-option-host-sixty-days"),
    ).toBeTruthy();
  });

  it("shows an error with a retry only once BOTH activity reads fail", async () => {
    // The page's own Retry refetches the window query alone, so a dropped
    // activity error would leave the section silently absent with no way
    // back.
    let attempts = 0;
    renderPanel({
      response: (request) => {
        if (request.windowDays === 365 || request.windowDays === 90) {
          attempts += 1;
          throw new Error("activity read failed");
        }
        return response({
          servedBy: "cloud",
          hostBuckets: [hostBucket("host-a", 3)],
        });
      },
      hostNames: new Map([["host-a", "Studio Mac"]]),
    });

    // The dashboard itself still renders - one failed section must not
    // blank a working page.
    await screen.findByTestId("usage-cost-figure");
    const section = await screen.findByTestId("usage-activity-section");
    const card = await within(section).findByTestId("usage-error-card");
    expect(card).toBeTruthy();
    expect(screen.queryByTestId("usage-activity-heatmap")).toBeNull();

    const before = attempts;
    await userEvent.click(within(card).getByRole("button", { name: /retry/i }));
    await waitFor(() => {
      expect(attempts).toBeGreaterThan(before);
    });
  });
});

describe("<UsageSummaryPanel /> host scope", () => {
  it("defaults to All computers - the request carries no host filter at all", async () => {
    const { requests } = renderPanel({
      response: response({
        servedBy: "cloud",
        hostBuckets: [hostBucket("host-a", 3), hostBucket("host-b", 1)],
      }),
      hostNames: new Map([["host-a", "Studio Mac"]]),
    });

    await screen.findByTestId("usage-host-split");
    // ONE dashboard with a filter, not a per-host surface: the unfiltered
    // read is the default, so an account's total is what a reader sees first.
    expect(requests[0].hostId).toBeUndefined();
    const hostFilter = screen.getByTestId("usage-host-filter");
    expect(hostFilter.textContent).toContain("All computers");
    expect(hostFilter.getAttribute("aria-label")).toContain("All computers");
    expect(screen.queryByTestId("usage-host-filter-pinned")).toBeNull();
  });

  it("names known hosts and uses a generic name for unnamed hosts", async () => {
    const unnamedHostId = "host-without-a-name";
    const idNamedHostId = "host-used-as-its-own-name";
    renderPanel({
      response: response({
        servedBy: "cloud",
        hostBuckets: [
          hostBucket("host-a", 3),
          hostBucket(unnamedHostId, 1),
          hostBucket(idNamedHostId, 1),
        ],
      }),
      hostNames: new Map([
        ["host-a", "Studio Mac"],
        [idNamedHostId, idNamedHostId],
      ]),
    });

    const split = await screen.findByTestId("usage-host-split");
    expect(within(split).getByText("Studio Mac")).toBeTruthy();
    expect(
      within(split).getAllByText("Unnamed computer", { exact: true }),
    ).toHaveLength(2);
    expect(split.textContent).not.toContain(unnamedHostId);
    expect(split.textContent).not.toContain(idNamedHostId);
  });

  it("omits the by-host section when there is only one host to show", async () => {
    renderPanel({
      response: response({
        servedBy: "cloud",
        hostBuckets: [hostBucket("host-a", 3)],
      }),
      hostNames: new Map([["host-a", "Studio Mac"]]),
    });

    // A one-row "By host" list says nothing the filter did not already say.
    await screen.findByTestId("usage-cost-figure");
    expect(screen.queryByTestId("usage-host-split")).toBeNull();
  });

  it("pins the filter to this machine on the local plane, with copy instead of a dead dropdown", async () => {
    renderPanel({
      response: response({
        servedBy: "local",
        hostBuckets: [hostBucket(mockLocalHostEntry.hostId, 3)],
      }),
      hostNames: new Map([[mockLocalHostEntry.hostId, "Studio Mac"]]),
    });

    // Not a disabled dropdown: there is nothing to choose BETWEEN, because
    // that plane can only ever see the machine it runs on.
    const pinned = await screen.findByTestId("usage-host-filter-pinned");
    expect(pinned.textContent).toContain("Studio Mac");
    expect(screen.queryByTestId("usage-host-filter")).toBeNull();
    // And the headline still states the plane's own scope.
    expect(screen.getByTestId("usage-served-by-local-note")).toBeTruthy();
  });

  it("leaves the headline unqualified for an unfiltered cloud read", async () => {
    renderPanel({
      response: response({
        servedBy: "cloud",
        hostBuckets: [hostBucket("host-a", 3), hostBucket("host-b", 1)],
      }),
      hostNames: new Map(),
    });

    await screen.findByTestId("usage-cost-figure");
    // The account-wide total is exactly what the reader expects here, so a
    // scope note would be noise - the qualifier appears only once the read
    // is narrowed.
    expect(screen.queryByTestId("usage-served-by-local-note")).toBeNull();
  });

  it("offers hosts that only the year-long activity read knows about", async () => {
    // The calendar spans a year; the picker's own read spans 30 days. A
    // host active months ago, absent from the directory, showed up in the
    // All-hosts calendar with no way to isolate it.
    const user = userEvent.setup();
    renderPanel({
      response: (request) =>
        response({
          servedBy: "cloud",
          hostBuckets:
            request.windowDays === 365
              ? [hostBucket("host-a", 3), hostBucket("host-dormant", 9)]
              : [hostBucket("host-a", 3)],
        }),
      hostNames: new Map(),
    });

    await screen.findByTestId("usage-cost-figure");
    await user.click(await screen.findByTestId("usage-host-filter"));
    expect(
      await screen.findByTestId("usage-host-filter-option-host-dormant"),
    ).toBeTruthy();
  });

  it("keeps every discovered host in the picker after narrowing to one", async () => {
    // The shared aggregator filters facts by `hostId` BEFORE grouping, so a
    // filtered response's `hostBuckets` names only the selected host. With an
    // empty directory - hosts that have usage but the client cannot name -
    // rebuilding the options from the current response alone left no way to
    // move from one such host straight to another.
    const user = userEvent.setup();
    const { requests } = renderPanel({
      response: (request) =>
        response({
          servedBy: "cloud",
          hostBuckets:
            request.hostId === undefined || request.hostId === null
              ? [hostBucket("host-a", 3), hostBucket("host-b", 1)]
              : [hostBucket(request.hostId, 3)],
        }),
      hostNames: new Map(),
    });

    await screen.findByTestId("usage-cost-figure");
    await user.click(screen.getByTestId("usage-host-filter"));
    await user.click(
      await screen.findByTestId("usage-host-filter-option-host-a"),
    );

    await waitFor(() => {
      expect(screen.getByTestId("usage-host-filter").textContent).not.toContain(
        "All computers",
      );
      // The picker updating locally is not enough - the follow-up request
      // must actually carry the narrowed host filter.
      expect(requests.at(-1)).toMatchObject({ hostId: "host-a" });
    });

    await user.click(screen.getByTestId("usage-host-filter"));
    // host-b is absent from THIS response's buckets and from the directory -
    // it survives only because the unfiltered response was remembered.
    expect(
      await screen.findByTestId("usage-host-filter-option-host-b"),
    ).toBeTruthy();
  });
});

describe("<UsageSummaryPanel /> metric", () => {
  it("sits in the daily chart's header and drives the chart and the activity calendar", async () => {
    // The dearest day used the fewest tokens, so the two metrics shade the
    // calendar's days the opposite way round.
    const bucket = (day: string, costUsd: number, outputTokens: number) => ({
      day,
      harnessId: "claude",
      model: "claude-sonnet-5",
      factCount: 1,
      tokens: {
        uncachedInputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens,
      },
      knownCostUsd: costUsd,
      knownCacheSavingsUsd: 0,
      knownReasoningTokens: 0,
      costProvenance: "providerReported" as const,
    });
    const base = response({
      servedBy: "cloud",
      hostBuckets: [hostBucket("host-a", 101)],
    });
    renderPanel({
      response: {
        ...base,
        summary: {
          ...base.summary,
          buckets: [
            bucket("2026-08-08", 100, 10),
            bucket("2026-08-09", 1, 1_000_000),
          ],
        },
      },
      hostNames: new Map(),
    });
    const user = userEvent.setup();
    const chart = await screen.findByTestId("usage-daily-chart");
    await screen.findByTestId("usage-activity-heatmap");
    const header = chart.previousElementSibling;
    if (!(header instanceof HTMLElement)) throw new Error("missing header");
    expect(
      within(header).getByRole("tablist", { name: "Group chart by" }),
    ).toBeDefined();
    const metric = within(header).getByRole("tablist", { name: "Metric" });
    const levelOf = (day: string): number => {
      const tile = screen
        .getAllByTestId("usage-activity-day")
        .find((entry) => entry.getAttribute("data-day") === day);
      return Number(tile?.getAttribute("data-level"));
    };
    const table = () =>
      screen.getByTestId("usage-daily-chart-data-table").textContent;
    expect(table()).toContain("$100.00");
    expect(levelOf("2026-08-08")).toBeGreaterThan(levelOf("2026-08-09"));

    await user.click(within(metric).getByRole("tab", { name: "Tokens" }));

    expect(table()).not.toContain("$100.00");
    expect(levelOf("2026-08-09")).toBeGreaterThan(levelOf("2026-08-08"));
  });
});
