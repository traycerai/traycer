import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JSX, ReactNode } from "react";

/**
 * Coverage for `useProvidersRefreshPackDiscovery`. The extended
 * `joinResponseTimeoutMs` the policy table advertises for
 * `providers.refreshPackDiscovery` is only a PERMISSION: it does nothing
 * unless the caller actually rides `useHostMutationWithResponseTimeout`,
 * which calls `client.requestWithResponseTimeout(method, params,
 * responseTimeoutMs)` rather than plain `client.request`. A hook that
 * quietly regressed to plain `useHostMutation` would still compile, still
 * pass every outcome-shaped test, and silently run on the transport's 30s
 * default.
 */

const HOST_ID = "host-1";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  requestWithResponseTimeout: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  getActiveHostId: vi.fn<() => string | null>(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    info: mocks.toastInfo,
  },
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({
    request: mocks.request,
    requestWithResponseTimeout: mocks.requestWithResponseTimeout,
    getActiveHostId: mocks.getActiveHostId,
  }),
}));

import {
  createVersionManagerPanelToken,
  registerVersionManagerPanel,
  resetVersionManagerPanelPresence,
} from "@/components/settings/panels/provider-pack-version-manager-presence";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";
import { useProvidersRefreshPackDiscovery } from "@/hooks/providers/use-providers-refresh-pack-discovery-mutation";

function wrapper(
  queryClient: QueryClient,
): (props: { children: ReactNode }) => JSX.Element {
  return function Wrapper(props: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

beforeEach(() => {
  resetVersionManagerPanelPresence();
  mocks.request.mockReset();
  mocks.requestWithResponseTimeout.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
  mocks.toastInfo.mockReset();
  mocks.getActiveHostId.mockReset();
  mocks.getActiveHostId.mockReturnValue(HOST_ID);
});

afterEach(() => {
  cleanup();
  resetVersionManagerPanelPresence();
});

describe("useProvidersRefreshPackDiscovery response budget", () => {
  it("rides requestWithResponseTimeout with the extended budget, never the plain request", async () => {
    mocks.requestWithResponseTimeout.mockResolvedValue({
      result: { ok: true, outcome: "unchanged" },
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(
      () => useProvidersRefreshPackDiscovery(null),
      {
        wrapper: wrapper(queryClient),
      },
    );

    result.current.mutate({ packId: "opencode" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(mocks.requestWithResponseTimeout).toHaveBeenCalledWith(
      "providers.refreshPackDiscovery",
      { packId: "opencode" },
      hostRpcSchedulingPolicy.joinResponseTimeoutMs(
        "providers.refreshPackDiscovery",
      ),
    );
    // The whole point of this pin: a plain `useHostMutation` regression would
    // still pass every outcome-shaped test while quietly running on the
    // transport's 30s default via `request`.
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("budgets for a joined full-set tick and the deferred keyring load", () => {
    // The internal mirror reads the managed pack count from PROVIDERS.json.
    const MANAGED_PACK_COUNT = 18;
    const SIGNED_READS_PER_PACK = 2; // generation pointer and channel head
    const REQUESTS_PER_SIGNED_READ = 2; // object and detached signature
    const REGISTRY_METADATA_TIMEOUT_MS = 10_000;
    const KEYRING_MARGIN_MS = 60_000;
    const pollMs =
      MANAGED_PACK_COUNT *
      SIGNED_READS_PER_PACK *
      REQUESTS_PER_SIGNED_READ *
      REGISTRY_METADATA_TIMEOUT_MS;

    expect(
      hostRpcSchedulingPolicy.joinResponseTimeoutMs(
        "providers.refreshPackDiscovery",
      ),
    ).toBe(pollMs + KEYRING_MARGIN_MS);
  });
});

describe("useProvidersRefreshPackDiscovery providers.list invalidation", () => {
  it("invalidates providers.list scoped to the host captured in onMutate", async () => {
    mocks.requestWithResponseTimeout.mockResolvedValue({
      result: { ok: true, outcome: "moved" },
    });
    const queryClient = makeQueryClient();
    const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_ID,
      "providers.list",
      { native: null },
    );
    queryClient.setQueryData(listKey, { native: null, providers: [] });

    const { result } = renderHook(
      () => useProvidersRefreshPackDiscovery(null),
      {
        wrapper: wrapper(queryClient),
      },
    );
    result.current.mutate({ packId: "opencode" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
  });

  it("invalidates nothing when the captured host id is null", async () => {
    mocks.getActiveHostId.mockReturnValue(null);
    mocks.requestWithResponseTimeout.mockResolvedValue({
      result: { ok: true, outcome: "moved" },
    });
    const queryClient = makeQueryClient();
    const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_ID,
      "providers.list",
      { native: null },
    );
    queryClient.setQueryData(listKey, { native: null, providers: [] });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { result } = renderHook(
      () => useProvidersRefreshPackDiscovery(null),
      {
        wrapper: wrapper(queryClient),
      },
    );
    result.current.mutate({ packId: "opencode" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(false);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});

describe("useProvidersRefreshPackDiscovery refusal delivery", () => {
  it("toasts a typed refusal when no panel is mounted to draw it inline", async () => {
    mocks.requestWithResponseTimeout.mockResolvedValue({
      result: { ok: false, code: "pack-disabled", detail: null },
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(
      () => useProvidersRefreshPackDiscovery(null),
      {
        wrapper: wrapper(queryClient),
      },
    );

    result.current.mutate({ packId: "opencode" });

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Enable this provider to check for updates.",
      );
    });
  });

  it("stays silent on a refusal while the requesting panel is still mounted", async () => {
    const panel = createVersionManagerPanelToken("opencode");
    const release = registerVersionManagerPanel(panel);
    mocks.requestWithResponseTimeout.mockResolvedValue({
      result: { ok: false, code: "discovery-unavailable", detail: null },
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(
      () => useProvidersRefreshPackDiscovery(panel),
      { wrapper: wrapper(queryClient) },
    );

    result.current.mutate({ packId: "opencode" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    // The panel owns the inline notice; a toast here would double-report it.
    expect(mocks.toastError).not.toHaveBeenCalled();
    release();
  });

  it("toasts once the requesting panel has unmounted, even though it was mounted at the start", async () => {
    const panel = createVersionManagerPanelToken("opencode");
    const release = registerVersionManagerPanel(panel);
    mocks.requestWithResponseTimeout.mockResolvedValue({
      result: { ok: false, code: "pack-disabled", detail: null },
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(
      () => useProvidersRefreshPackDiscovery(panel),
      { wrapper: wrapper(queryClient) },
    );

    result.current.mutate({ packId: "opencode" });
    // The popover closes mid-flight.
    release();

    await waitFor(() => {
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Enable this provider to check for updates.",
      );
    });
  });
});

describe("useProvidersRefreshPackDiscovery success delivery", () => {
  it("never toasts a successful outcome while a panel is mounted", async () => {
    const panel = createVersionManagerPanelToken("opencode");
    const release = registerVersionManagerPanel(panel);
    mocks.requestWithResponseTimeout.mockResolvedValue({
      result: { ok: true, outcome: "unchanged" },
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(
      () => useProvidersRefreshPackDiscovery(panel),
      { wrapper: wrapper(queryClient) },
    );

    result.current.mutate({ packId: "opencode" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    release();
  });

  it("never toasts a successful outcome with no panel mounted either — the plan is explicit: no result toast on success", async () => {
    mocks.requestWithResponseTimeout.mockResolvedValue({
      result: { ok: true, outcome: "moved" },
    });
    const queryClient = makeQueryClient();
    const { result } = renderHook(
      () => useProvidersRefreshPackDiscovery(null),
      {
        wrapper: wrapper(queryClient),
      },
    );

    result.current.mutate({ packId: "opencode" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });
});
