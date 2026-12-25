import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  queryOptions,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys, providersListQueryKey } from "@/lib/query-keys";
import { retireProfileUsage } from "@/lib/rate-limits/retire-profile-usage";
import {
  buildProviderRateLimitEnvelopeFromSnapshot,
  type ProviderRateLimitEnvelope,
  type AvailableProviderRateLimits,
} from "@/lib/rate-limits/rate-limit-envelope";
import { ProfileUsageObserverMount } from "@/providers/providers-changed-stream-mount";
import { useProvidersRefreshProfileStatusForClient } from "@/hooks/providers/use-providers-refresh-profile-status-mutation";
import { useSignOutProviderProfileForClient } from "@/hooks/providers/use-sign-out-provider-profile-mutation";

const identity = {
  kind: "spend-scoped",
  spendScopeKey: { providerId: "codex", email: "person@example.test" },
  provenance: "test",
};
const unidentified = {
  kind: "unidentified",
  provenance: "test",
  reason: "unknown",
};
function profile(
  revision: number | "unknown",
  credentialIdentity: typeof identity | typeof unidentified,
  state: "absent" | null,
) {
  return {
    profileId: "work",
    kind: "managed",
    auth: { status: state === null ? "authenticated" : "unauthenticated" },
    usageUpdatedAt: null,
    credentialIdentity,
    credentialHome: {
      homeAddress: "home",
      bindingVersion: 4,
      materialRevision: revision,
      environmentPresence:
        state === null
          ? null
          : { scope: "local", state, cause: "signed-out-by-person" },
    },
  };
}
function list<T extends { readonly profileId: string }>(row: T) {
  return {
    native: null,
    providers: [
      { providerId: "codex", profiles: [row, { ...row, profileId: "other" }] },
    ],
  };
}
const CODEX_USAGE: AvailableProviderRateLimits = {
  provider: "codex",
  available: true,
  planType: "plus",
  limitId: null,
  limitName: null,
  primary: null,
  secondary: null,
  extraWindows: [],
  credits: null,
  individualLimit: null,
  resetCredits: null,
  rateLimitReachedType: null,
};
const readings = new Map<string, ProviderRateLimitEnvelope>();
/** The same stored reading for each use of a name, so a test can tell which one is held. */
function reading(name: string): ProviderRateLimitEnvelope {
  const held =
    readings.get(name) ??
    buildProviderRateLimitEnvelopeFromSnapshot(undefined, CODEX_USAGE, 1);
  readings.set(name, held);
  return held;
}
function usage(hostId: string, profileId: string) {
  return hostQueryKeys.method<HostRpcRegistry, "host.getRateLimitUsage">(
    hostId,
    "host.getRateLimitUsage",
    {
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
      providerId: "codex",
      profileId: profileId === "ambient" ? null : profileId,
    },
  );
}
function wrap(client: QueryClient) {
  return (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={client}>{props.children}</QueryClientProvider>
  );
}
afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
});

describe("profile usage retirement", () => {
  it.each([
    [
      "unidentified material changed",
      profile(7, unidentified, null),
      profile(8, unidentified, null),
      true,
    ],
    [
      "identified account renewed",
      profile(7, identity, null),
      profile(8, identity, null),
      false,
    ],
    [
      "unknown material",
      profile("unknown", unidentified, null),
      profile("unknown", unidentified, null),
      false,
    ],
    [
      "local sign-out",
      profile("unknown", unidentified, null),
      profile("unknown", unidentified, "absent"),
      true,
    ],
  ])("observes %s on a remote host", (_name, before, after, removed) => {
    const client = new QueryClient();
    client.setQueryData(providersListQueryKey("remote"), list(before));
    client.setQueryData(usage("remote", "work"), reading("old"));
    client.setQueryData(usage("remote", "other"), reading("other"));
    client.setQueryData(usage("local", "work"), reading("local"));
    render(<ProfileUsageObserverMount />, { wrapper: wrap(client) });
    act(() => {
      client.setQueryData(providersListQueryKey("remote"), {
        ...list(after),
        providers: [
          {
            providerId: "codex",
            profiles: [after, { ...before, profileId: "other" }],
          },
        ],
      });
    });
    expect(client.getQueryData(usage("remote", "work"))).toBe(
      removed ? undefined : reading("old"),
    );
    expect(client.getQueryData(usage("remote", "other"))).toBe(
      reading("other"),
    );
    expect(client.getQueryData(usage("local", "work"))).toBe(reading("local"));
  });

  it("retires the prior ambient usage reading when its folded managed owner has a different account", () => {
    const client = new QueryClient();
    const key = providersListQueryKey("remote");
    const previousAmbient = {
      ...profile("unknown", identity, null),
      profileId: "ambient",
      kind: "ambient",
    };
    const changedIdentity = {
      ...identity,
      spendScopeKey: { providerId: "codex", email: "other@example.test" },
    };
    const foldedOwner = {
      ...profile("unknown", changedIdentity, null),
      terminalOnThisComputer: true,
    };
    client.setQueryData(key, list(previousAmbient));
    client.setQueryData(
      usage("remote", "ambient"),
      reading("old ambient reading"),
    );
    render(<ProfileUsageObserverMount />, { wrapper: wrap(client) });

    act(() => {
      client.setQueryData(key, list(foldedOwner));
    });

    expect(client.getQueryData(usage("remote", "ambient"))).toBeUndefined();
  });

  it("keeps the same-account fold and retires the ambient reading when the folded owner's binding changes", () => {
    const client = new QueryClient();
    const key = providersListQueryKey("remote");
    const previousAmbient = {
      ...profile("unknown", identity, null),
      profileId: "ambient",
      kind: "ambient",
    };
    const foldedOwner = {
      ...profile("unknown", identity, null),
      terminalOnThisComputer: true,
    };
    client.setQueryData(key, list(previousAmbient));
    client.setQueryData(
      usage("remote", "ambient"),
      reading("old ambient reading"),
    );
    render(<ProfileUsageObserverMount />, { wrapper: wrap(client) });

    act(() => {
      client.setQueryData(key, {
        native: null,
        providers: [
          {
            providerId: "codex",
            profiles: [foldedOwner],
          },
        ],
      });
    });

    expect(client.getQueryData(usage("remote", "ambient"))).toBe(
      reading("old ambient reading"),
    );

    const changedOwner = {
      ...foldedOwner,
      credentialHome: {
        ...foldedOwner.credentialHome,
        bindingVersion: 5,
      },
    };
    act(() => {
      client.setQueryData(key, {
        native: null,
        providers: [
          {
            providerId: "codex",
            profiles: [changedOwner],
          },
        ],
      });
    });

    expect(client.getQueryData(usage("remote", "ambient"))).toBeUndefined();
  });

  it("retires a folded ambient reading when its provider disappears and does not restore it when the provider returns", () => {
    const client = new QueryClient();
    const key = providersListQueryKey("remote");
    const markedManaged = {
      ...profile("unknown", identity, null),
      terminalOnThisComputer: true,
    };
    const provider = {
      providerId: "codex",
      profiles: [markedManaged],
      localSignIn: { status: "signed-in", needsSignIn: false },
    };
    client.setQueryData(key, { native: null, providers: [provider] });
    client.setQueryData(
      usage("remote", "ambient"),
      reading("old ambient reading"),
    );
    render(<ProfileUsageObserverMount />, { wrapper: wrap(client) });

    act(() => {
      client.setQueryData(key, { native: null, providers: [] });
    });

    expect(client.getQueryData(usage("remote", "ambient"))).toBeUndefined();

    const returningIdentity = {
      ...identity,
      spendScopeKey: { providerId: "codex", email: "next@example.test" },
    };
    act(() => {
      client.setQueryData(key, {
        native: null,
        providers: [
          {
            ...provider,
            profiles: [
              {
                ...markedManaged,
                profileId: "next-work",
                credentialIdentity: returningIdentity,
              },
            ],
          },
        ],
      });
    });

    expect(client.getQueryData(usage("remote", "ambient"))).toBeUndefined();
  });

  it("clears a mounted reader before a timeout for the next account", async () => {
    const client = new QueryClient();
    const key = usage("host-a", "work");
    client.setQueryData(key, reading("old"));
    const hook = renderHook(
      () =>
        useQuery(
          queryOptions({
            queryKey: key,
            queryFn: (): Promise<ProviderRateLimitEnvelope> =>
              Promise.reject(new Error("unused")),
            enabled: false,
          }),
        ),
      { wrapper: wrap(client) },
    );
    expect(hook.result.current.data?.lastGood).toEqual(CODEX_USAGE);
    act(() => retireProfileUsage(client, "host-a", "codex", "work"));
    await waitFor(() => expect(hook.result.current.data).toBeUndefined());
    act(() => {
      client.setQueryData<ProviderRateLimitEnvelope>(key, (previous) =>
        buildProviderRateLimitEnvelopeFromSnapshot(
          previous,
          { provider: "codex", available: false, reason: "timeout" },
          2,
        ),
      );
    });
    await waitFor(() => expect(hook.result.current.data?.lastGood).toBeNull());
  });

  it("compares after list eviction and an unknown observation", () => {
    const client = new QueryClient();
    const key = providersListQueryKey("remote");
    client.setQueryData(key, list(profile(7, unidentified, null)));
    client.setQueryData(usage("remote", "work"), reading("old"));
    render(<ProfileUsageObserverMount />, { wrapper: wrap(client) });
    act(() => {
      client.removeQueries({ queryKey: key, exact: true });
    });
    act(() => {
      client.setQueryData(key, list(profile("unknown", unidentified, null)));
    });
    expect(client.getQueryData(usage("remote", "work"))).toBe(reading("old"));
    act(() => {
      client.setQueryData(key, list(profile(8, unidentified, null)));
    });
    expect(client.getQueryData(usage("remote", "work"))).toBeUndefined();
  });

  it("does not carry retired identity into a new home", () => {
    const client = new QueryClient();
    const key = providersListQueryKey("remote");
    const before = profile(7, identity, null);
    const newHome = {
      ...before,
      credentialIdentity: undefined,
      credentialHome: {
        ...before.credentialHome,
        homeAddress: "new-home",
        materialRevision: 1,
        bindingVersion: 1,
      },
    };
    client.setQueryData(key, list(before));
    client.setQueryData(usage("remote", "work"), reading("old"));
    render(<ProfileUsageObserverMount />, { wrapper: wrap(client) });
    act(() => {
      client.setQueryData(key, list(newHome));
    });
    expect(client.getQueryData(usage("remote", "work"))).toBeUndefined();
    client.setQueryData(usage("remote", "work"), reading("new"));
    act(() => {
      client.setQueryData(
        key,
        list({
          ...newHome,
          credentialIdentity: {
            ...identity,
            spendScopeKey: { providerId: "codex", email: "other@example.test" },
          },
        }),
      );
    });
    expect(client.getQueryData(usage("remote", "work"))).toBe(reading("new"));
  });

  it("retains known identity through an unidentified observation", () => {
    const client = new QueryClient();
    const key = providersListQueryKey("remote");
    const before = profile("unknown", identity, null);
    client.setQueryData(key, list(before));
    client.setQueryData(usage("remote", "work"), reading("old"));
    render(<ProfileUsageObserverMount />, { wrapper: wrap(client) });
    act(() => {
      client.setQueryData(key, list(profile("unknown", unidentified, null)));
    });
    expect(client.getQueryData(usage("remote", "work"))).toBe(reading("old"));
    const changed = {
      ...identity,
      spendScopeKey: { providerId: "codex", email: "other@example.test" },
    };
    act(() => {
      client.setQueryData(key, list(profile("unknown", changed, null)));
    });
    expect(client.getQueryData(usage("remote", "work"))).toBeUndefined();
  });

  it("keeps identity evidence when a list temporarily omits a row", () => {
    const client = new QueryClient();
    const key = providersListQueryKey("remote");
    client.setQueryData(key, list(profile("unknown", identity, null)));
    client.setQueryData(usage("remote", "work"), reading("old"));
    render(<ProfileUsageObserverMount />, { wrapper: wrap(client) });
    act(() => {
      client.setQueryData(key, {
        providers: [{ providerId: "codex", profiles: [] }],
      });
    });
    expect(client.getQueryData(usage("remote", "work"))).toBe(reading("old"));
    const changed = {
      ...identity,
      spendScopeKey: { providerId: "codex", email: "other@example.test" },
    };
    act(() => {
      client.setQueryData(key, list(profile("unknown", changed, null)));
    });
    expect(client.getQueryData(usage("remote", "work"))).toBeUndefined();
  });

  it("applies a tombstone after a temporary row omission", () => {
    const client = new QueryClient();
    const key = providersListQueryKey("remote");
    client.setQueryData(key, list(profile("unknown", identity, null)));
    client.setQueryData(usage("remote", "work"), reading("old"));
    render(<ProfileUsageObserverMount />, { wrapper: wrap(client) });
    act(() => {
      client.setQueryData(key, {
        providers: [{ providerId: "codex", profiles: [] }],
      });
    });
    act(() => {
      client.setQueryData(key, {
        providers: [{ providerId: "codex", profiles: [] }],
        removedProfiles: [
          { providerId: "codex", profileId: "work", aliases: [] },
        ],
      });
    });
    expect(client.getQueryData(usage("remote", "work"))).toBeUndefined();
  });

  it("fences a pending status refresh across omission and account replacement", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const host = { ...mockLocalHostEntry, hostId: "host-a" };
    recordNegotiatedHostManifest(host.hostId, {
      "host.getRateLimitUsage": { major: 6, minor: 1 },
    });
    let resolveRefresh: (
      value: ResponseOfMethod<
        HostRpcRegistry,
        "providers.refreshProfileStatus"
      >,
    ) => void = () => {
      throw new Error("refresh was not started");
    };
    let started = false;
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "refresh-test",
      handlers: {
        "providers.refreshProfileStatus": () => {
          started = true;
          return new Promise((resolve) => {
            resolveRefresh = resolve;
          });
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (id) => (id === host.hostId ? host : null),
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "test-token",
      }),
    );
    const requester = spine.createRequester(host);
    const key = providersListQueryKey(host.hostId);
    const rateKey = hostQueryKeys.method<
      HostRpcRegistry,
      "host.getRateLimitUsage"
    >(host.hostId, "host.getRateLimitUsage", {
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
      providerId: "antigravity",
      profileId: "work",
    });
    const before = { ...profile("unknown", identity, null), enabled: false };
    queryClient.setQueryData(key, {
      providers: [{ providerId: "antigravity", profiles: [before] }],
    });
    render(<ProfileUsageObserverMount />, { wrapper: wrap(queryClient) });
    const hook = renderHook(
      () => useProvidersRefreshProfileStatusForClient(requester),
      { wrapper: wrap(queryClient) },
    );
    let pending: Promise<
      ResponseOfMethod<HostRpcRegistry, "providers.refreshProfileStatus">
    > | null = null;
    act(() => {
      pending = hook.result.current.mutateAsync({
        providerId: "antigravity",
        profileId: "work",
      });
    });
    await waitFor(() => expect(started).toBe(true));
    expect(queryClient.getQueryData(rateKey)).toBeUndefined();
    act(() => {
      queryClient.setQueryData(key, {
        providers: [{ providerId: "antigravity", profiles: [] }],
      });
    });
    const changed = {
      ...identity,
      spendScopeKey: { providerId: "codex", email: "other@example.test" },
    };
    act(() => {
      queryClient.setQueryData(key, {
        providers: [
          {
            providerId: "antigravity",
            profiles: [{ ...before, credentialIdentity: changed }],
          },
        ],
      });
    });
    await act(async () => {
      resolveRefresh({
        providerRateLimits: {
          provider: "antigravity",
          available: true,
          planName: "old",
          groups: [],
        },
      });
      await pending;
    });
    expect(queryClient.getQueryData(rateKey)).toBeUndefined();
  });

  it("clears only the signed-out profile after the host confirms sign-out", async () => {
    const queryClient = new QueryClient();
    const host = { ...mockLocalHostEntry, hostId: "host-a" };
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "signout-test",
      handlers: { "providers.signOutProfile": () => ({ signedOut: true }) },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (id) => (id === host.hostId ? host : null),
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "test-token",
      }),
    );
    const requester = spine.createRequester(host);
    queryClient.setQueryData(usage("host-a", "work"), reading("old"));
    queryClient.setQueryData(usage("host-a", "other"), reading("other"));
    const hook = renderHook(
      () => useSignOutProviderProfileForClient(requester),
      { wrapper: wrap(queryClient) },
    );
    await act(async () => {
      await hook.result.current.mutateAsync({
        providerId: "codex",
        profileId: "work",
      });
    });
    expect(queryClient.getQueryData(usage("host-a", "work"))).toBeUndefined();
    expect(queryClient.getQueryData(usage("host-a", "other"))).toBe(
      reading("other"),
    );
  });
});
