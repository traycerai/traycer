import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ANTIGRAVITY_USAGE_REQUIREMENT } from "@/lib/rate-limits/antigravity-usage-capability";
import { renderHook } from "@testing-library/react";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestWithOptions: vi.fn(() =>
    Promise.resolve({
      totalTokens: 0,
      remainingTokens: 0,
      providerRateLimits: null,
    }),
  ),
}));
const hostState = vi.hoisted<{ hostId: string | null }>(() => ({
  hostId: "host-b",
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({
    requestWithOptions: mocks.requestWithOptions,
  }),
  // The SPINE, a separate export.
  useHostRuntimeClient: () => ({
    requestWithOptions: mocks.requestWithOptions,
  }),
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => hostState.hostId,
}));

import { useProviderRateLimitFetchScope } from "@/hooks/rate-limits/use-provider-rate-limit-fetch-scope";

function wrapperFor(queryClient: QueryClient) {
  return function Wrapper({ children }: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

describe("useProviderRateLimitFetchScope", () => {
  beforeEach(() => {
    hostState.hostId = "host-b";
    mocks.requestWithOptions.mockClear();
  });

  it("captures the context-selected host, client, and shared query cache", async () => {
    const queryClient = new QueryClient();
    const { result } = renderHook(() => useProviderRateLimitFetchScope(), {
      wrapper: wrapperFor(queryClient),
    });
    const scope = result.current;
    expect(scope?.hostId).toBe("host-b");
    expect(scope?.queryClient).toBe(queryClient);
    if (scope === null) throw new Error("Expected a selected host scope");

    await scope.request(
      "host.getRateLimitUsage",
      {
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "codex",
        profileId: "work-profile",
      },
      90_000,
    );

    // No `hostId` first argument any more - the scope's own `hostId` is what
    // names the target, and `request` forwards straight to
    // `requestWithOptions` on the already-pinned client.
    expect(mocks.requestWithOptions).toHaveBeenCalledWith(
      "host.getRateLimitUsage",
      {
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "codex",
        profileId: "work-profile",
      },
      {
        responseTimeoutMs: 90_000,
        idempotencyKey: null,
        signal: undefined,
        requiredHostMethodVersion: null,
      },
    );
  });

  // The scope routes through `requestWithOptions` rather than the plain
  // `request` precisely so the CALLER's budget decides how long to wait: an
  // `ephemeralProcess` read spawns a provider CLI and legitimately outruns the
  // client's default frame timeout. Asserting a second, different value keeps
  // this honest - a hard-coded constant would satisfy the case above.
  it("threads the caller's response budget through on every call", async () => {
    const { result } = renderHook(() => useProviderRateLimitFetchScope(), {
      wrapper: wrapperFor(new QueryClient()),
    });
    const scope = result.current;
    if (scope === null) throw new Error("Expected a selected host scope");

    await scope.request(
      "host.getRateLimitUsage",
      {
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "claude-code",
        profileId: null,
      },
      12_345,
    );

    expect(mocks.requestWithOptions).toHaveBeenCalledWith(
      "host.getRateLimitUsage",
      expect.anything(),
      {
        responseTimeoutMs: 12_345,
        idempotencyKey: null,
        signal: undefined,
        requiredHostMethodVersion: null,
      },
    );
  });

  it("requires the supported host method version for Antigravity usage", async () => {
    const { result } = renderHook(() => useProviderRateLimitFetchScope(), {
      wrapper: wrapperFor(new QueryClient()),
    });
    const scope = result.current;
    if (scope === null) throw new Error("Expected a selected host scope");

    await scope.request(
      "host.getRateLimitUsage",
      {
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "antigravity",
        profileId: null,
      },
      90_000,
    );

    expect(mocks.requestWithOptions).toHaveBeenCalledWith(
      "host.getRateLimitUsage",
      {
        accountContext: DEFAULT_ACCOUNT_CONTEXT,
        providerId: "antigravity",
        profileId: null,
      },
      {
        responseTimeoutMs: 90_000,
        idempotencyKey: null,
        signal: undefined,
        requiredHostMethodVersion: ANTIGRAVITY_USAGE_REQUIREMENT,
      },
    );
  });

  it("returns null while the selected host client is unbound", () => {
    hostState.hostId = null;
    const { result } = renderHook(() => useProviderRateLimitFetchScope(), {
      wrapper: wrapperFor(new QueryClient()),
    });
    expect(result.current).toBeNull();
  });
});
