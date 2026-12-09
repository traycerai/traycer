import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  hashKey,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { ReactNode } from "react";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { providersListQueryKey, queryKeys } from "@/lib/query-keys";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { RunTargetHost } from "@/hooks/rate-limits/use-run-target-host";
import { __resetProviderRateLimitFetchesForTests } from "@/lib/rate-limits/provider-rate-limit-fetch";
import type { RateLimitUsageResponse } from "@/lib/rate-limits/rate-limit-envelope";
import { rateLimitProviderState } from "./profile-usage-fixtures";

// `useProfileUsageComparison` builds its target-host scope through
// `useRunTargetHost`, which is separately covered by
// `use-run-target-host.test.tsx` (default vs tab vs unreachable-host
// resolution). Here we mock it to hand back scopes built from two real
// `HostClient`s over independently-spyable `MockHostMessenger`s, so these
// tests can assert exactly which host's transport received a request without
// standing up real WebSocket connections.
const scopesRef = vi.hoisted(() => ({
  byHostId: new Map<string | null, RunTargetHost>(),
}));
const providerStateRef = vi.hoisted(() => ({
  providers: [] as ReadonlyArray<ProviderCliState>,
}));
vi.mock("@/hooks/rate-limits/use-run-target-host", () => ({
  useRunTargetHost: (runTargetHostId: string | null) => {
    const scope = scopesRef.byHostId.get(runTargetHostId);
    if (scope === undefined) {
      throw new Error(
        `no test scope configured for ${String(runTargetHostId)}`,
      );
    }
    return scope;
  },
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: { providers: providerStateRef.providers },
  }),
}));

import { useProfileUsageComparison } from "@/hooks/rate-limits/use-profile-usage-comparison";

function profile(
  profileId: string,
  kind: "ambient" | "managed",
  label: string,
  overrides: Partial<ProviderProfile>,
): ProviderProfile {
  return {
    profileId,
    kind,
    authType: "oauth",
    label,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
    ...overrides,
    enabled: overrides.enabled ?? true,
  };
}

type RateLimitUsageHandler = (
  params: unknown,
) => RateLimitUsageResponse | Promise<RateLimitUsageResponse>;

function buildHostScope(
  hostId: string,
  queryClient: QueryClient,
  handler: RateLimitUsageHandler,
): {
  readonly scope: RunTargetHost;
  readonly requestSpy: RateLimitUsageHandler;
} {
  const entry = { ...mockLocalHostEntry, hostId };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (id) => (id === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        "host.getRateLimitUsage": (params) => handler(params),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(entry);
  const scope: RunTargetHost = {
    hostId,
    client,
    isReady: true,
    fetchScope: {
      hostId,
      queryClient,
      request: (method, params, responseTimeoutMs) =>
        client.requestWithResponseTimeout(method, params, responseTimeoutMs),
    },
  };
  return { scope, requestSpy: handler };
}

function wrapperFor(queryClient: QueryClient) {
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

function goodResponse(): RateLimitUsageResponse {
  return {
    totalTokens: 0,
    remainingTokens: 0,
    providerRateLimits: {
      provider: "claude-code" as const,
      available: true as const,
      subscriptionType: "max" as const,
      fiveHour: { usedPercent: 10, resetsAt: null, durationMinutes: 300 },
      sevenDay: null,
      sevenDayOpus: null,
      sevenDaySonnet: null,
      modelScoped: [],
      extraUsage: null,
    },
  };
}

describe("useProfileUsageComparison", () => {
  beforeEach(() => {
    __resetProviderRateLimitFetchesForTests();
    scopesRef.byHostId.clear();
    providerStateRef.providers = [
      rateLimitProviderState("claude-code", "authenticated"),
      rateLimitProviderState("openrouter", "authenticated"),
    ];
  });
  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
    __resetProviderRateLimitFetchesForTests();
    scopesRef.byHostId.clear();
    providerStateRef.providers = [];
  });

  it.each([
    ["6.0", 0, 0],
    ["6.1", 1, 2],
  ] as const)(
    "lists Antigravity's profiles for comparison only from a host.getRateLimitUsage 6.1 host (%s)",
    (_name, minor, entryCount) => {
      recordNegotiatedHostManifest("default-host", {
        "host.getRateLimitUsage": { major: 6, minor },
      });
      providerStateRef.providers = [
        rateLimitProviderState("antigravity", "authenticated"),
      ];
      const queryClient = new QueryClient();
      const request = vi.fn(goodResponse);
      const { scope } = buildHostScope("default-host", queryClient, request);
      scopesRef.byHostId.set(null, scope);

      const { result } = renderHook(
        () =>
          useProfileUsageComparison({
            runTargetHostId: null,
            providerId: "antigravity",
            profiles: [
              profile("ambient-1", "ambient", "Terminal account", {}),
              profile("work-1", "managed", "Work", {}),
            ],
          }),
        { wrapper: wrapperFor(queryClient) },
      );

      expect(result.current.entries.size).toBe(entryCount);
      expect(request).not.toHaveBeenCalled();
    },
  );

  it("issues zero host.getRateLimitUsage calls purely from mounting (cache-only observation)", () => {
    const queryClient = new QueryClient();
    const defaultRequest = vi.fn(goodResponse);
    const { scope } = buildHostScope(
      "default-host",
      queryClient,
      defaultRequest,
    );
    scopesRef.byHostId.set(null, scope);

    const ambient = profile("ambient-1", "ambient", "Terminal account", {});
    const managed = profile("work-1", "managed", "Work", {});

    renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "claude-code",
          profiles: [ambient, managed],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    expect(defaultRequest).not.toHaveBeenCalled();
  });

  it("resolves never-checked vs semantic-only vs fresh from the cheap host summary and cached envelope", () => {
    const queryClient = new QueryClient();
    const { scope } = buildHostScope("default-host", queryClient, goodResponse);
    scopesRef.byHostId.set(null, scope);

    const neverChecked = profile("p-never", "managed", "Never", {
      rateLimitStatus: "ok",
      rateLimitLimitedScopes: null,
      usageUpdatedAt: null,
    });
    const semanticOnly = profile("p-semantic", "managed", "Semantic", {
      rateLimitStatus: "near_limit",
      rateLimitLimitedScopes: null,
      usageUpdatedAt: Date.now(),
    });
    const freshProfile = profile("p-fresh", "managed", "Fresh", {
      rateLimitStatus: "ok",
      rateLimitLimitedScopes: null,
      usageUpdatedAt: Date.now(),
    });

    // Seed the fresh profile's exact cache key as if a prior observer/refresh
    // already wrote it - the passive observer must reflect it without itself
    // fetching.
    const freshKey = queryKeys.hostMethod<
      HostRpcRegistry,
      "host.getRateLimitUsage"
    >("default-host", "host.getRateLimitUsage", {
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
      providerId: "claude-code",
      profileId: "p-fresh",
    });
    queryClient.setQueryData(freshKey, {
      latest: goodResponse().providerRateLimits,
      lastGood: goodResponse().providerRateLimits,
      lastGoodAt: Date.now(),
      lastFailureAt: null,
    });

    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "claude-code",
          profiles: [neverChecked, semanticOnly, freshProfile],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    expect(result.current.entries.get("p-never")?.detail.kind).toBe(
      "never-checked",
    );
    expect(result.current.entries.get("p-semantic")?.detail).toEqual({
      kind: "semantic-only",
      status: "near_limit",
    });
    expect(result.current.entries.get("p-fresh")?.detail.kind).toBe("fresh");
  });

  it("addresses the ambient profile with the ambient null identity, not the wire kind sentinel", () => {
    const queryClient = new QueryClient();
    const { scope } = buildHostScope("default-host", queryClient, goodResponse);
    scopesRef.byHostId.set(null, scope);

    const ambientKey = queryKeys.hostMethod<
      HostRpcRegistry,
      "host.getRateLimitUsage"
    >("default-host", "host.getRateLimitUsage", {
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
      providerId: "claude-code",
      profileId: null,
    });
    queryClient.setQueryData(ambientKey, {
      latest: goodResponse().providerRateLimits,
      lastGood: goodResponse().providerRateLimits,
      lastGoodAt: Date.now(),
      lastFailureAt: null,
    });

    const ambient = profile(
      "ambient-sentinel-id",
      "ambient",
      "Terminal account",
      {},
    );

    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "claude-code",
          profiles: [ambient],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    // Keyed by the ambient commit id (null), not the wire `profileId` sentinel.
    expect(result.current.entries.has(null)).toBe(true);
    expect(result.current.entries.has("ambient-sentinel-id")).toBe(false);
    expect(result.current.entries.get(null)?.detail.kind).toBe("fresh");
  });

  it("exposes refresh eligibility only for the authenticated managed target and never fetches ambient", async () => {
    const queryClient = new QueryClient();
    const calls: Array<unknown> = [];
    const { scope } = buildHostScope("default-host", queryClient, (params) => {
      calls.push(params);
      return goodResponse();
    });
    scopesRef.byHostId.set(null, scope);
    const ambient = profile("ambient-sentinel-id", "ambient", "Terminal", {
      auth: {
        status: "unauthenticated",
        badgeText: null,
        label: null,
        detail: null,
      },
    });
    const managed = profile("p-managed", "managed", "Work", {});
    providerStateRef.providers = [
      {
        ...rateLimitProviderState("claude-code", "unauthenticated"),
        authPending: true,
      },
    ];

    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "claude-code",
          profiles: [ambient, managed],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    expect(result.current.entries.get(null)?.fetchEligible).toBe(false);
    expect(result.current.entries.get("p-managed")?.fetchEligible).toBe(true);

    await result.current.entries.get(null)?.refresh();
    expect(calls).toEqual([]);
    await result.current.entries.get("p-managed")?.refresh();
    expect(calls).toEqual([
      {
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "claude-code",
        profileId: "p-managed",
        force: true,
      },
    ]);
  });

  it("routes an explicit refresh to exactly the previewed profile via fetchProviderRateLimits, and never to a sibling profile", async () => {
    const queryClient = new QueryClient();
    const calls: Array<unknown> = [];
    const { scope } = buildHostScope("default-host", queryClient, (params) => {
      calls.push(params);
      return goodResponse();
    });
    scopesRef.byHostId.set(null, scope);

    const profileA = profile("p-a", "managed", "A", {});
    const profileB = profile("p-b", "managed", "B", {});

    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "claude-code",
          profiles: [profileA, profileB],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    await result.current.entries.get("p-a")?.refresh();

    expect(calls).toEqual([
      {
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "claude-code",
        profileId: "p-a",
        force: true,
      },
    ]);
  });

  it("ensureFresh fetches once for a cold profile, then no-ops on still-fresh cache while a forced refresh still fires and refetches the list", async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    const listKey = hashKey(providersListQueryKey("default-host"));
    const listRefetches = (): number =>
      invalidate.mock.calls.filter(
        ([filters]) =>
          filters?.queryKey !== undefined &&
          hashKey(filters.queryKey) === listKey &&
          filters.exact === true,
      ).length;
    const calls: Array<unknown> = [];
    const { scope } = buildHostScope("default-host", queryClient, (params) => {
      calls.push(params);
      return goodResponse();
    });
    scopesRef.byHostId.set(null, scope);

    const profileA = profile("p-a", "managed", "A", {});

    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "claude-code",
          profiles: [profileA],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    // Cold cache: the automatic check spends its one request.
    await result.current.entries.get("p-a")?.ensureFresh();
    expect(calls).toHaveLength(1);

    // Fresh cache: the non-forced path must NOT re-spawn a subprocess - this
    // is what makes the banner's automatic check burst-safe when several
    // composers nominate the same probe target.
    await result.current.entries.get("p-a")?.ensureFresh();
    expect(calls).toHaveLength(1);
    // An automatic read can be answered from the host's gauge, so it leaves
    // the list - and the profile's Updated time - where they are.
    expect(listRefetches()).toBe(0);

    // A user-initiated refresh bypasses the freshness floor as before, then
    // refetches the list once for the capture time of what it read.
    await result.current.entries.get("p-a")?.refresh();
    expect(calls).toHaveLength(2);
    expect(listRefetches()).toBe(1);
  });

  it("routes an explicit refresh for the httpFetch lane through the profile's own passive query, addressing exactly that profile", async () => {
    const queryClient = new QueryClient();
    const calls: Array<unknown> = [];
    const { scope } = buildHostScope("default-host", queryClient, (params) => {
      calls.push(params);
      return { totalTokens: 0, remainingTokens: 0, providerRateLimits: null };
    });
    scopesRef.byHostId.set(null, scope);

    const profileA = profile("p-a", "managed", "A", {});
    const profileB = profile("p-b", "managed", "B", {});

    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "openrouter",
          profiles: [profileA, profileB],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    await result.current.entries.get("p-a")?.refresh();

    expect(calls).toEqual([
      {
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "openrouter",
        profileId: "p-a",
      },
    ]);
  });

  it("targets the explicit tab host and never touches the default host's client or cache", async () => {
    const queryClient = new QueryClient();
    const defaultRequest = vi.fn(goodResponse);
    const tabCalls: Array<unknown> = [];
    const { scope: defaultScope } = buildHostScope(
      "default-host",
      queryClient,
      defaultRequest,
    );
    const { scope: tabScope } = buildHostScope(
      "tab-host",
      queryClient,
      (params) => {
        tabCalls.push(params);
        return goodResponse();
      },
    );
    scopesRef.byHostId.set(null, defaultScope);
    scopesRef.byHostId.set("tab-host", tabScope);

    const managed = profile("p-tab", "managed", "Tab profile", {});

    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: "tab-host",
          providerId: "claude-code",
          profiles: [managed],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    expect(result.current.hostId).toBe("tab-host");
    await result.current.entries.get("p-tab")?.refresh();

    expect(defaultRequest).not.toHaveBeenCalled();
    expect(tabCalls).toEqual([
      {
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "claude-code",
        profileId: "p-tab",
        // `force` rides the WIRE request only; the query key below stays
        // force-less so manual and automatic pulls share one cache entry.
        force: true,
      },
    ]);
    expect(
      queryClient.getQueryData(
        queryKeys.hostMethod<HostRpcRegistry, "host.getRateLimitUsage">(
          "tab-host",
          "host.getRateLimitUsage",
          {
            accountContext: DEFAULT_ACCOUNT_CONTEXT,
            providerId: "claude-code",
            profileId: "p-tab",
          },
        ),
      ),
    ).toBeDefined();
    expect(
      queryClient.getQueryData(
        queryKeys.hostMethod<HostRpcRegistry, "host.getRateLimitUsage">(
          "default-host",
          "host.getRateLimitUsage",
          {
            accountContext: DEFAULT_ACCOUNT_CONTEXT,
            providerId: "claude-code",
            profileId: "p-tab",
          },
        ),
      ),
    ).toBeUndefined();
  });

  it("runs two profiles' ephemeralProcess refreshes CONCURRENTLY rather than serializing them", async () => {
    // The deleted shared serial queue used to hold p-b's request behind p-a's
    // until p-a settled. `fetchProviderRateLimits` has no such lane: both
    // requests reach the host independently, so p-b - which resolves right
    // away - finishes well before p-a's gate is ever released.
    const queryClient = new QueryClient();
    const order: string[] = [];
    const releaseFirstRef: { current: (() => void) | null } = { current: null };
    const firstGate = new Promise<void>((resolve) => {
      releaseFirstRef.current = resolve;
    });
    const { scope } = buildHostScope("default-host", queryClient, (params) => {
      const profileId = (params as { readonly profileId: string }).profileId;
      order.push(`start:${profileId}`);
      if (profileId === "p-a") {
        return firstGate.then(() => {
          order.push("end:p-a");
          return goodResponse();
        });
      }
      order.push(`end:${profileId}`);
      return goodResponse();
    });
    scopesRef.byHostId.set(null, scope);

    const profileA = profile("p-a", "managed", "A", {});
    const profileB = profile("p-b", "managed", "B", {});

    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "claude-code",
          profiles: [profileA, profileB],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    const refreshA = result.current.entries.get("p-a")?.refresh();
    const refreshB = result.current.entries.get("p-b")?.refresh();

    // Both requests are dispatched, and p-b's unbated one has already
    // resolved, before p-a's gate is touched at all - independence, not a
    // serial hand-off.
    await waitFor(() =>
      expect(order).toEqual(["start:p-a", "start:p-b", "end:p-b"]),
    );
    await waitFor(() =>
      expect(result.current.entries.get("p-b")?.refreshStatus).toBe("idle"),
    );
    expect(result.current.entries.get("p-a")?.refreshStatus).toBe("refreshing");

    releaseFirstRef.current?.();
    await refreshA;
    await refreshB;

    expect(order).toEqual(["start:p-a", "start:p-b", "end:p-b", "end:p-a"]);
    await waitFor(() =>
      expect(result.current.entries.get("p-a")?.refreshStatus).toBe("idle"),
    );
  });

  it("retains the last-good reading (dimmed) after a refresh resolves with a transient failure", async () => {
    const queryClient = new QueryClient();
    let resolveWithFailure = false;
    const { scope } = buildHostScope("default-host", queryClient, () =>
      resolveWithFailure
        ? {
            totalTokens: 0,
            remainingTokens: 0,
            providerRateLimits: {
              provider: "claude-code" as const,
              available: false as const,
              reason: "usage_fetch_failed" as const,
            },
          }
        : goodResponse(),
    );
    scopesRef.byHostId.set(null, scope);

    const managed = profile("p-a", "managed", "A", {});
    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "claude-code",
          profiles: [managed],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    await result.current.entries.get("p-a")?.refresh();
    await waitFor(() =>
      expect(result.current.entries.get("p-a")?.detail.kind).toBe("fresh"),
    );

    resolveWithFailure = true;
    await result.current.entries.get("p-a")?.refresh();
    await waitFor(() =>
      expect(result.current.entries.get("p-a")?.detail.kind).toBe(
        "failed-with-last-good",
      ),
    );
    const detail = result.current.entries.get("p-a")?.detail;
    if (detail?.kind !== "failed-with-last-good") {
      throw new Error("expected failed-with-last-good");
    }
    expect(detail.usage.provider).toBe("claude-code");
  });

  it("surfaces a rejected host refresh while retaining the last-good reading", async () => {
    const queryClient = new QueryClient();
    let rejectRequest = false;
    const { scope } = buildHostScope("default-host", queryClient, () => {
      if (rejectRequest) throw new Error("host transport failed");
      return goodResponse();
    });
    scopesRef.byHostId.set(null, scope);

    const managed = profile("p-a", "managed", "A", {});
    const { result } = renderHook(
      () =>
        useProfileUsageComparison({
          runTargetHostId: null,
          providerId: "claude-code",
          profiles: [managed],
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    await result.current.entries.get("p-a")?.refresh();
    await waitFor(() =>
      expect(result.current.entries.get("p-a")?.detail.kind).toBe("fresh"),
    );

    rejectRequest = true;
    await result.current.entries.get("p-a")?.refresh();
    await waitFor(() =>
      expect(result.current.entries.get("p-a")?.detail.kind).toBe(
        "failed-with-last-good",
      ),
    );
  });
});
