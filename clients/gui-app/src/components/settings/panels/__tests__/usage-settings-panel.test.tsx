import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { UsageSettingsPanel } from "@/components/settings/panels/usage-settings-panel";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useAuthStore } from "@/stores/auth/auth-store";
import { resetEnvironmentPick } from "./credits-environment-fixture";

const usageHost = vi.hoisted(
  (): { client: HostClient<HostRpcRegistry> | null } => ({ client: null }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => usageHost.client,
}));
vi.mock("@/hooks/host/use-addressable-host-id", async () => {
  const { mockLocalHostEntry: entry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return { useAddressableHostId: () => entry.hostId };
});
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { mockLocalHostEntry: entry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useAccountHostScope: () => ({
      hosts: [{ hostId: entry.hostId, name: "This machine" }],
      activeHost: { hostId: entry.hostId, name: "This machine" },
      isLoading: false,
    }),
  };
});

type UsageSummaryResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
type UsageSummaryRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;

/** The `host.usage.summary` requests received by the mock host. */
const usageRequests: {
  requests: UsageSummaryRequest[];
} = { requests: [] };
const usageResponseOverride: {
  current: ((request: UsageSummaryRequest) => UsageSummaryResponse) | null;
} = { current: null };

beforeEach(() => {
  resetEnvironmentPick();
  // The panel is a cloud surface: it only mounts for a session that holds a
  // cloud verdict. Every case below presumes one unless it says otherwise.
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-usage", userName: "U", email: "u@example.com" },
      { userId: "user-usage", username: "U" },
      [],
    );
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  usageRequests.requests.length = 0;
  usageResponseOverride.current = null;
});

const ZERO_PROVENANCE_SPLIT: UsageSummaryResponse["summary"]["totals"]["provenanceSplit"] =
  {
    providerReported: { costUsd: 0, factCount: 0, tokenCount: 0 },
    modelPriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
    unpriced: { costUsd: 0, factCount: 0, tokenCount: 0 },
  };

function makeUsageSummaryResponse(): UsageSummaryResponse {
  return {
    servedBy: "cloud",
    summary: {
      window: {
        timezone: "UTC",
        windowDays: 30,
        // A real 30-day window whose last included day is 2026-08-09.
        // `endAtExclusive` is the first instant OUTSIDE it - local midnight
        // tomorrow - which is what the x-axis and range label anchor on.
        startAtInclusive: Date.parse("2026-07-11T00:00:00Z"),
        endAtExclusive: Date.parse("2026-08-10T00:00:00Z"),
      },
      epicId: null,
      chatId: null,
      totals: {
        factCount: 2,
        tokens: {
          uncachedInputTokens: 100,
          cacheReadInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 50,
        },
        knownCostUsd: 4.5,
        knownCacheSavingsUsd: 0,
        knownReasoningTokens: 0,
        costProvenance: "providerReported",
        provenanceSplit: ZERO_PROVENANCE_SPLIT,
      },
      buckets: [
        {
          day: "2026-08-01",
          harnessId: "claude",
          model: "claude-sonnet-5",
          factCount: 2,
          tokens: {
            uncachedInputTokens: 100,
            cacheReadInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 50,
          },
          knownCostUsd: 4.5,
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
        completed: 2,
        stopped: 0,
        interrupted: 0,
        abnormal_exit: 0,
      },
      usageCompletenessBreakdown: { measured: 2, partial: 0, absent: 0 },
      turnRows: null,
      turnRowsTruncated: false,
    },
    coverage: {
      pricedFactCount: 2,
      unpricedFactCount: 0,
      pricedTokenCount: 150,
      unpricedTokenCount: 0,
    },
  };
}

function renderPanel(usageSummary: UsageSummaryResponse): void {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        "host.usage.summary": (params) => {
          usageRequests.requests.push(params);
          if (usageResponseOverride.current !== null) {
            return usageResponseOverride.current(params);
          }
          return usageSummary;
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  usageHost.client = spine.createRequester(mockLocalHostEntry);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  render(<UsageSettingsPanel />, { wrapper });
}

describe("<UsageSettingsPanel />", () => {
  it("withholds the dashboard - and its request - from a session without a cloud verdict", async () => {
    // Without a local-only selector, the host could read account-wide
    // usage through a retained credential. Withhold the panel for an
    // unverified session, including retries and window changes.
    useAuthStore
      .getState()
      .setUnverifiedSession(
        { userId: "user-usage", userName: "U", email: "u@example.com" },
        { userId: "user-usage", username: "U" },
      );
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
      "host.usage.summary",
    ]);
    renderPanel(makeUsageSummaryResponse());

    expect(screen.getByTestId("usage-unverified-notice")).not.toBeNull();
    expect(screen.queryByTestId("usage-unsupported-notice")).toBeNull();
    // A settled tick: a request that WAS going to be issued has been by now.
    await waitFor(() => {
      expect(screen.getByTestId("usage-unverified-notice")).not.toBeNull();
    });
    expect(usageRequests.requests).toHaveLength(0);
  });

  it("admits an unverified session only on usage.summary@2.0 and carries local-only through the window and both activity reads", async () => {
    useAuthStore
      .getState()
      .setUnverifiedSession(
        { userId: "user-usage", userName: "U", email: "u@example.com" },
        { userId: "user-usage", username: "U" },
      );
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
      "host.usage.summary": { major: 2, minor: 0 },
    });
    // Exercise the fallback activity read as well as the primary window and
    // year reads. The handler remains persistent for every refetch; only the
    // year-shaped request gets the classified old-host rejection.
    usageResponseOverride.current = (request) => {
      if (request.windowDays === 365) {
        throw new Error("windowDays must be an integer between 1 and 90");
      }
      return makeUsageSummaryResponse();
    };
    renderPanel(makeUsageSummaryResponse());

    expect(await screen.findByTestId("usage-cost-figure")).toBeTruthy();
    expect(await screen.findByTestId("usage-activity-heatmap")).toBeTruthy();
    expect(screen.queryByTestId("usage-unverified-notice")).toBeNull();
    await waitFor(() => {
      expect(usageRequests.requests).toHaveLength(3);
    });
    expect(usageRequests.requests.map((request) => request.windowDays)).toEqual(
      expect.arrayContaining([30, 365, 90]),
    );
    expect(
      usageRequests.requests.every((request) => request.plane === "local-only"),
    ).toBe(true);
  });

  it("keeps every verdict-holding usage read byte-identical by omitting the plane selector", async () => {
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
      "host.usage.summary",
    ]);
    renderPanel(makeUsageSummaryResponse());

    expect(await screen.findByTestId("usage-cost-figure")).toBeTruthy();
    expect(await screen.findByTestId("usage-activity-heatmap")).toBeTruthy();
    await waitFor(() => {
      expect(usageRequests.requests).toHaveLength(2);
    });
    expect(usageRequests.requests.map((request) => request.windowDays)).toEqual(
      expect.arrayContaining([30, 365]),
    );
    for (const request of usageRequests.requests) {
      expect(JSON.stringify(request)).not.toContain('"plane"');
    }
  });

  it("renders the real data path end to end once the host negotiates the method", async () => {
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
      "host.usage.summary",
    ]);
    renderPanel(makeUsageSummaryResponse());

    const costFigure = await screen.findByTestId("usage-cost-figure");
    expect(within(costFigure).getByText("$4.50*")).toBeTruthy();
    expect(screen.getByTestId("usage-daily-chart")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("usage-breakdown-table")).toBeTruthy();
    });
    expect(
      within(screen.getByTestId("usage-breakdown-table")).getByText("claude"),
    ).toBeTruthy();
    expect(screen.queryByTestId("usage-unsupported-notice")).toBeNull();

    // Dashboard build-out: per-harness split and stat tiles render
    // off the same summary. No standing cost-quality panel.
    expect(screen.getByTestId("usage-harness-split")).toBeTruthy();
    expect(screen.getByTestId("usage-harness-split-row-claude")).toBeTruthy();
    expect(screen.getByTestId("usage-stat-tiles")).toBeTruthy();
    expect(screen.queryByTestId("usage-cost-quality-panel")).toBeNull();
    // Anchored on the RESPONSE's own window, not on a mount-time clock -
    // this panel outlives a local midnight, and a later refetch would
    // otherwise render new-day buckets against a stale axis.
    expect(screen.getByTestId("usage-date-range-label").textContent).toBe(
      "Jul 11 – Aug 9, 2026",
    );
  });

  it("renders a retryable error card, never a silent fallback, when the RPC fails", async () => {
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
      "host.usage.summary",
    ]);
    usageResponseOverride.current = () => {
      throw new Error("host.usage.summary: cloud call failed");
    };
    renderPanel(makeUsageSummaryResponse());

    const card = await screen.findByTestId("usage-error-card");
    expect(card.textContent).toBe("Couldn't load usage data.Retry");
    expect(screen.getByTestId("usage-error-retry")).toBeTruthy();
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
  });
});
