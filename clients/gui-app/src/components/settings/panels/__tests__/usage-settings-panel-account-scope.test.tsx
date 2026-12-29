import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { teamSandboxEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { UsageSettingsPanel } from "@/components/settings/panels/usage-settings-panel";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

type UsageSummaryResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;

const ACTIVE_HOST_ID = mockLocalHostEntry.hostId;
/** The host the sidebar's Host-group picker is pointed at - dead, and unrelated to this section. */
const DEAD_PICKED_HOST_ID = "host-that-vanished";

let activeEntry: HostDirectoryEntry = mockLocalHostEntry;
const liveHostClientSpine = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  schedulingPolicy: hostRpcSchedulingPolicy,
  invalidator: { invalidateHostScope: () => undefined },
  findHostById: (hostId) => (hostId === ACTIVE_HOST_ID ? activeEntry : null),
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: { "host.usage.summary": () => usageSummaryResponse() },
  }),
});
liveHostClientSpine.setRequestContext(
  createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
);
const liveHostClient = liveHostClientSpine.createRequester(mockLocalHostEntry);

// The Host-group pick is unreachable, so the scope carries NO client and a
// non-`following` status - exactly the shape `HostScopeGate` used to refuse to
// render behind. This section must not consult any of it for transport.
vi.mock("@/components/settings/host-scope/use-host-scope", () => {
  const useHostScope = () => ({
    hosts: [
      { hostId: ACTIVE_HOST_ID, name: "This machine" },
      { hostId: DEAD_PICKED_HOST_ID, name: "Old laptop" },
    ],
    host: null,
    hostId: DEAD_PICKED_HOST_ID,
    hostLabel: "Old laptop",
    vanishedHostId: DEAD_PICKED_HOST_ID,
    vanishedSelection: null,
    activeHostId: ACTIVE_HOST_ID,
    activeHost: { hostId: ACTIVE_HOST_ID, name: "This machine" },
    isViewingActive: false,
    status: "vanished",
    client: null,
    isLoading: false,
    listsFailed: false,
  });
  return {
    useHostScope,
    usePersonalHostScope: useHostScope,
    useAccountHostScope: useHostScope,
  };
});

const activeHostIdHolder: { current: string | null } = {
  current: ACTIVE_HOST_ID,
};

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => activeHostIdHolder.current,
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => liveHostClient };
});

beforeEach(() => {
  // The panel is a cloud surface and only mounts for a session holding a
  // cloud verdict; every case here is about the account scope of such one.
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
  activeHostIdHolder.current = ACTIVE_HOST_ID;
  useAuthStore.getState().setSignedOut();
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
        startAtInclusive: Date.parse("2026-07-11T00:00:00Z"),
        endAtExclusive: Date.parse("2026-08-10T00:00:00Z"),
      },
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
        knownCostUsd: 7.25,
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
          knownCostUsd: 7.25,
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

function renderPanel(): void {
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

describe("<UsageSettingsPanel /> account-group scoping", () => {
  it("explains where to see usage on a team sandbox in a build without a pool", () => {
    activeEntry = { ...teamSandboxEntry, hostId: ACTIVE_HOST_ID };
    const request = vi.spyOn(liveHostClientSpine, "requestForWithOptions");
    try {
      recordNegotiatedHostMethods(ACTIVE_HOST_ID, ["host.usage.summary"]);
      renderPanel();
      expect(
        screen.getByText(
          "To see your usage, switch to Traycer cloud or a personal computer.",
        ),
      ).toBeTruthy();
      expect(request).not.toHaveBeenCalled();
    } finally {
      activeEntry = mockLocalHostEntry;
      request.mockRestore();
    }
  });

  it("reads account usage from the serving computer even when the sidebar pick is offline", async () => {
    // This section moved from the Host group to Account, but it kept
    // resolving transport and gating through the Host-group picker's REMEMBERED
    // scope. Picking a host that had gone away therefore hid an account-level
    // dashboard whose own default is "All computers", behind a notice about a host
    // it never needed.
    recordNegotiatedHostMethods(ACTIVE_HOST_ID, ["host.usage.summary"]);
    renderPanel();

    const costFigure = await screen.findByTestId("usage-cost-figure");
    expect(costFigure.textContent).toContain("$7.25");
    await waitFor(() => {
      expect(screen.getByTestId("usage-daily-chart")).toBeTruthy();
    });
    // None of the host-scope refusals may appear on an Account section.
    expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
    expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
    expect(screen.queryByTestId("host-scope-connecting")).toBeNull();
    expect(screen.queryByTestId("usage-unsupported-notice")).toBeNull();
  });

  it("checks account usage support on the serving computer despite a different sidebar pick", async () => {
    // The dead pick advertising the method must not enable the section, and -
    // more importantly - its silence must not disable it either.
    recordNegotiatedHostMethods(DEAD_PICKED_HOST_ID, ["host.usage.summary"]);
    renderPanel();

    expect(await screen.findByTestId("usage-support-pending")).toBeTruthy();
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
  });

  it("shows the no-host notice when no computer serves the app", async () => {
    // A fresh install has no computer to answer the capability check.
    activeHostIdHolder.current = null;
    renderPanel();

    expect(await screen.findByTestId("usage-no-host-notice")).toBeTruthy();
    expect(screen.queryByTestId("usage-support-pending")).toBeNull();
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
  });

  it("says the host is too old only once it has actually answered without the method", async () => {
    recordNegotiatedHostMethods(ACTIVE_HOST_ID, ["epic.list"]);
    renderPanel();

    const notice = await screen.findByTestId("usage-unsupported-notice");
    // The notice names the computer that answered the capability check.
    expect(notice.textContent).toContain("This machine");
    expect(screen.queryByTestId("usage-support-pending")).toBeNull();
  });
});
