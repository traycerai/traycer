import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_ACCOUNT_CONTEXT } from "@traycer/protocol/common/schemas";
import type { HostRpcRegistry } from "@/lib/host";
import {
  hostQueryKeys,
  providersListQueryKey,
  queryKeys,
} from "@/lib/query-keys";
import {
  __resetProviderRateLimitFetchesForTests,
  fetchProviderRateLimits,
  type ProviderRateLimitFetchScope,
} from "@/lib/rate-limits/provider-rate-limit-fetch";
import type { RateLimitUsageResponse } from "@/lib/rate-limits/rate-limit-envelope";
import { refetchProvidersListAfterRefresh } from "@/lib/rate-limits/refetch-providers-list-after-refresh";

const HOST_ID = "host-1";
const OTHER_HOST_ID = "host-2";
const PROFILES = ["work-profile", "home-profile"];

function usageKey(profileId: string) {
  return queryKeys.hostMethod<HostRpcRegistry, "host.getRateLimitUsage">(
    HOST_ID,
    "host.getRateLimitUsage",
    {
      accountContext: DEFAULT_ACCOUNT_CONTEXT,
      providerId: "codex",
      profileId,
    },
  );
}

function deferredResponse(): {
  readonly promise: Promise<RateLimitUsageResponse>;
  readonly resolve: () => void;
} {
  let resolve: () => void = () => undefined;
  const promise = new Promise<RateLimitUsageResponse>((settle) => {
    resolve = () =>
      settle({ totalTokens: 0, remainingTokens: 0, providerRateLimits: null });
  });
  return { promise, resolve };
}

/**
 * Mounts one active `providers.list` observer for `hostId`, as the popover
 * does, already holding the list at capture time 0. Its host answers each
 * fetch with a later capture time; `onFetch` runs when the host is asked, so
 * a test can record what the cache held then.
 */
function observeProvidersList(
  queryClient: QueryClient,
  hostId: string,
  onFetch: () => void,
): { readonly fetches: () => number; readonly dispose: () => void } {
  const host = { fetches: 0 };
  const answer = (): Promise<{ capturedAt: number }> => {
    host.fetches += 1;
    onFetch();
    return Promise.resolve({ capturedAt: host.fetches });
  };
  const observer = new QueryObserver(queryClient, {
    queryKey: providersListQueryKey(hostId),
    queryFn: answer,
    initialData: { capturedAt: 0 },
    staleTime: Infinity,
  });
  const dispose = observer.subscribe(() => undefined);
  return { fetches: () => host.fetches, dispose };
}

describe("refetchProvidersListAfterRefresh", () => {
  afterEach(() => {
    __resetProviderRateLimitFetchesForTests();
  });

  it("refetches this host's providers.list once, after every forced read the click started has landed", async () => {
    const queryClient = new QueryClient();
    const pending = new Map(
      PROFILES.map((profileId) => [profileId, deferredResponse()]),
    );
    const scope: ProviderRateLimitFetchScope = {
      hostId: HOST_ID,
      queryClient,
      request: (_method, params) => {
        const deferred = pending.get(params.profileId ?? "");
        if (deferred === undefined) throw new Error("unexpected profile");
        return deferred.promise;
      },
    };
    const landedWhenListFetched: boolean[][] = [];
    const list = observeProvidersList(queryClient, HOST_ID, () => {
      landedWhenListFetched.push(
        PROFILES.map(
          (profileId) =>
            queryClient.getQueryData(usageKey(profileId)) !== undefined,
        ),
      );
    });
    const otherHostList = observeProvidersList(
      queryClient,
      OTHER_HOST_ID,
      () => undefined,
    );

    const click = refetchProvidersListAfterRefresh(
      scope,
      PROFILES.map((profileId) =>
        fetchProviderRateLimits(
          scope,
          {
            providerId: "codex",
            accountContext: DEFAULT_ACCOUNT_CONTEXT,
            profileId,
          },
          { force: true },
        ),
      ),
    );
    pending.get("home-profile")?.resolve();
    pending.get("work-profile")?.resolve();
    await click;

    expect(landedWhenListFetched).toEqual([[true, true]]);
    expect(list.fetches()).toBe(1);
    expect(queryClient.getQueryData(providersListQueryKey(HOST_ID))).toEqual({
      capturedAt: 1,
    });
    expect(otherHostList.fetches()).toBe(0);
    list.dispose();
    otherHostList.dispose();
  });

  it("refetches environment-scoped native:null providers.list entries without disturbing native sub-queries", async () => {
    const queryClient = new QueryClient();
    const scope: ProviderRateLimitFetchScope = {
      hostId: HOST_ID,
      queryClient,
      request: () =>
        Promise.resolve({
          totalTokens: 0,
          remainingTokens: 0,
          providerRateLimits: null,
        }),
    };
    let envFetches = 0;
    const envObserver = new QueryObserver(queryClient, {
      queryKey: [
        ...hostQueryKeys.method<HostRpcRegistry, "providers.list">(
          HOST_ID,
          "providers.list",
          { native: null, expectedEnvironmentId: "env-a" },
        ),
        '["viewer-1",1]',
      ],
      queryFn: () => {
        envFetches += 1;
        return Promise.resolve({ capturedAt: envFetches });
      },
      initialData: { capturedAt: 0 },
      staleTime: Infinity,
    });
    const disposeEnv = envObserver.subscribe(() => undefined);

    let nativeFetches = 0;
    const nativeObserver = new QueryObserver(queryClient, {
      queryKey: hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        HOST_ID,
        "providers.list",
        {
          native: {
            kind: "skills",
            providerId: "claude-code",
            scope: "global",
            workspaceRoot: null,
          },
        },
      ),
      queryFn: () => {
        nativeFetches += 1;
        return Promise.resolve({ capturedAt: nativeFetches });
      },
      initialData: { capturedAt: 0 },
      staleTime: Infinity,
    });
    const disposeNative = nativeObserver.subscribe(() => undefined);

    await refetchProvidersListAfterRefresh(scope, [Promise.resolve()]);

    expect(envFetches).toBe(1);
    expect(nativeFetches).toBe(0);
    disposeEnv();
    disposeNative();
  });
});
