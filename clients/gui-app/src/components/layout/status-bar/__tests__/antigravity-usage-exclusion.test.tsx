/**
 * Antigravity stays out of GUI usage even when the host still reports it as
 * eligible. The poll walks the real configured-provider list, and the status
 * bar draws the real windowed cluster. Only the host boundary is doubled.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { focusManager, type QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type {
  ProviderAuthStatus,
  ProviderId,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Popover } from "@/components/ui/popover";
import { useRateLimitProfileSelection } from "@/hooks/rate-limits/use-rate-limit-profile-selection";
import { useStatusBarWindowedProviders } from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import {
  HOST_METHOD_POLL_TABLE,
  hostRpcSchedulingPolicy,
} from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { __resetProviderRateLimitFetchesForTests } from "@/lib/rate-limits/provider-rate-limit-fetch";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

let harnessClient: HostRequester<
  typeof import("@/lib/host").hostRpcRegistry
> | null = null;
let providerStates: ProvidersListResponse["providers"] = [];

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => harnessClient,
  };
});

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => ({ data: { providers: providerStates } }),
  useProvidersListForClient: () => ({ data: { providers: providerStates } }),
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "mock-local",
}));

import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { StatusBarRateLimitCluster } from "@/components/layout/status-bar/status-bar-rate-limit-cluster";
import { RateLimitPollProvider } from "@/providers/rate-limit-poll-provider";

const HOST_ID = "mock-local";

interface UsageHarness {
  readonly queryClient: QueryClient;
  readonly calledProviderIds: Array<ProviderId | undefined>;
}

function createUsageHarness(): UsageHarness {
  const queryClient = createAppQueryClient();
  const calledProviderIds: Array<ProviderId | undefined> = [];
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "usage-exclusion-req",
      handlers: {
        "host.getRateLimitUsage": (params) => {
          calledProviderIds.push(params.providerId);
          return {
            totalTokens: 0,
            remainingTokens: 0,
            providerRateLimits: null,
          };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  harnessClient = spine.createRequester(mockLocalHostEntry);
  return { queryClient, calledProviderIds };
}

function auth(
  status: ProviderAuthStatus,
): ProvidersListResponse["providers"][number]["auth"] {
  return { status, badgeText: null, label: null, detail: null };
}

/** Same credential and reporting flags on every row, including Antigravity. */
function eligibleProvider(
  providerId: ProviderId,
): ProvidersListResponse["providers"][number] {
  return {
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    providerId,
    auth: auth("authenticated"),
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
    profiles: [],
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    usageReporting: true,
  };
}

function requestedProviders(
  calledProviderIds: ReadonlyArray<ProviderId | undefined>,
): string[] {
  return [
    ...new Set(
      calledProviderIds.filter(
        (providerId): providerId is ProviderId => providerId !== undefined,
      ),
    ),
  ].sort();
}

function callCounts(
  calledProviderIds: ReadonlyArray<ProviderId | undefined>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const providerId of calledProviderIds) {
    if (providerId === undefined) continue;
    counts[providerId] = (counts[providerId] ?? 0) + 1;
  }
  return counts;
}

const WINDOWED_MOUNT_READS = {
  "claude-code": 1,
  codex: 1,
  opencode: 1,
} as const;

function Wrapper(props: {
  readonly client: QueryClient;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <QueryClientProvider client={props.client}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
}

function StatusBarProbe(): ReactNode {
  const providers = useStatusBarWindowedProviders();
  const profileSelection = useRateLimitProfileSelection(HOST_ID);
  return (
    <Popover>
      <StatusBarRateLimitCluster
        hostId={HOST_ID}
        providers={providers}
        profileSelection={profileSelection}
        editing={false}
      />
    </Popover>
  );
}

describe("Antigravity is excluded from GUI usage", () => {
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    harnessClient = null;
    providerStates = [];
    __resetProviderRateLimitFetchesForTests();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });

  it("skips Antigravity in the poll walk while the other ephemeral providers are still fetched", async () => {
    const harness = createUsageHarness();
    providerStates = [
      eligibleProvider("antigravity"),
      eligibleProvider("codex"),
      eligibleProvider("claude-code"),
      eligibleProvider("opencode"),
    ];

    render(<RateLimitPollProvider />, {
      wrapper: (props) => (
        <Wrapper client={harness.queryClient}>{props.children}</Wrapper>
      ),
    });

    await waitFor(() =>
      expect(requestedProviders(harness.calledProviderIds)).toEqual([
        "claude-code",
        "codex",
      ]),
    );
  });

  it("hides Antigravity and polls OpenCode on the table's fixed cadence", async () => {
    vi.useFakeTimers();
    focusManager.setFocused(true);
    const harness = createUsageHarness();
    providerStates = [
      eligibleProvider("antigravity"),
      eligibleProvider("codex"),
      eligibleProvider("claude-code"),
      eligibleProvider("opencode"),
    ];

    render(<StatusBarProbe />, {
      wrapper: (props) => (
        <Wrapper client={harness.queryClient}>{props.children}</Wrapper>
      ),
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(callCounts(harness.calledProviderIds)).toEqual(WINDOWED_MOUNT_READS);
    expect(
      screen.getByTestId("status-bar-provider-segment-codex"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("status-bar-provider-segment-claude-code"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("status-bar-provider-segment-opencode"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("status-bar-provider-segment-antigravity"),
    ).toBeNull();

    const { intervalMs } =
      HOST_METHOD_POLL_TABLE["host.getRateLimitUsage"].poll;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(intervalMs - 1);
    });
    expect(callCounts(harness.calledProviderIds)).toEqual(WINDOWED_MOUNT_READS);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(callCounts(harness.calledProviderIds)).toEqual({
      ...WINDOWED_MOUNT_READS,
      opencode: 2,
    });
  });
});
