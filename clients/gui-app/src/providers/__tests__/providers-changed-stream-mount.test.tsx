import { providersListQueryKey } from "@/lib/query-keys";
import { observeProfileUsageRetirements } from "@/lib/rate-limits/observe-profile-usage-retirements";
import {
  retireProfileUsage,
  retireProfileUsageForRecord,
} from "@/lib/rate-limits/retire-profile-usage";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import {
  QueryClientProvider,
  QueryObserver,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  hostConnectionRefCountForTest,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { hostQueryKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import { ProvidersChangedStreamMount } from "@/providers/providers-changed-stream-mount";

interface OpenedProvidersStream {
  readonly emitChanged: (providerId: ProviderId) => void;
  readonly emitStatus: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ) => void;
}

interface ProvidersMountStreamState {
  readonly opened: Array<OpenedProvidersStream>;
  closes: number;
  support: StreamMethodSupport | null;
  hostId: string | null;
  hasClient: boolean;
}

const providersMountStreamState = vi.hoisted((): ProvidersMountStreamState => ({
  opened: [],
  closes: 0,
  support: "supported",
  hostId: "host-A",
  hasClient: true,
}));

const stubProvidersWsStreamClient = vi.hoisted((): { readonly stub: true } => ({
  stub: true,
}));

vi.mock(
  "@traycer-clients/shared/host-transport/providers-changed-stream-client",
  () => ({
    ProvidersChangedStreamClient: class {
      constructor(options: {
        readonly onChanged: (providerId: ProviderId) => void;
        readonly onConnectionStatus: (
          status: StreamConnectionStatus,
          reason: StreamCloseReason | null,
        ) => void;
      }) {
        providersMountStreamState.opened.push({
          emitChanged: options.onChanged,
          emitStatus: options.onConnectionStatus,
        });
      }

      close(): void {
        providersMountStreamState.closes += 1;
      }
    },
  }),
);

vi.mock("@/lib/host/stream-runtime-context", () => ({
  StreamRuntimeContext: {
    Provider: ({ children }: { children: ReactNode }) => children,
  },
  useWsStreamClient: () =>
    providersMountStreamState.hasClient ? stubProvidersWsStreamClient : null,
  useStreamMethodSupport: () => providersMountStreamState.support,
  useStreamHostId: () => providersMountStreamState.hostId,
}));

vi.mock("@/hooks/providers/use-providers-changed-host", () => ({
  useProvidersChangedHost: () => undefined,
  useProvidersChangedHostIds: () => ["host-A"],
}));

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => ({
    wsStreamClient: stubProvidersWsStreamClient,
    hostId: "host-A",
    retain: null,
  }),
}));

function renderProvidersChangedStreamMount(queryClient: QueryClient): void {
  render(
    <QueryClientProvider client={queryClient}>
      <ProvidersChangedStreamMount />
    </QueryClientProvider>,
  );
}

function emitProvidersMountStatus(
  status: StreamConnectionStatus,
  reason: StreamCloseReason | null,
): void {
  const stream = providersMountStreamState.opened.at(-1);
  if (stream === undefined) throw new Error("no providers stream opened");
  act(() => {
    stream.emitStatus(status, reason);
  });
}

function providersMountFatalClose(code: string): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code,
      reason: `test close: ${code}`,
      incompatibleMethods: null,
      upgradeGuidance: null,
    },
  };
}

function seedProviderScopes(queryClient: QueryClient, hostId: string): void {
  for (const method of PROVIDER_INVALIDATIONS) {
    queryClient.setQueryData(hostQueryKeys.methodScope(hostId, method), {
      hostId,
      method,
    });
  }
}

/** The reads a change to one provider outdates, each keyed by its harness. */
const CATALOG_METHODS = [
  "agent.gui.listModels",
  "agent.gui.listCommands",
  "agent.gui.listAgentSkills",
] as const;

/**
 * One harness's model, command and agent skill catalog slots, keyed as
 * `useHostQuery` keys them.
 */
function seedCatalogScopes(
  queryClient: QueryClient,
  hostId: string,
  harnessId: "claude" | "opencode",
): void {
  queryClient.setQueryData(
    hostQueryKeys.method<HostRpcRegistry, "agent.gui.listModels">(
      hostId,
      "agent.gui.listModels",
      { harnessId, workingDirectory: null },
    ),
    { harnessId },
  );
  queryClient.setQueryData(
    hostQueryKeys.method<HostRpcRegistry, "agent.gui.listCommands">(
      hostId,
      "agent.gui.listCommands",
      {
        harnessId,
        workingDirectory: null,
        workingDirectories: [],
        profileId: null,
      },
    ),
    { harnessId },
  );
  queryClient.setQueryData(
    hostQueryKeys.method<HostRpcRegistry, "agent.gui.listAgentSkills">(
      hostId,
      "agent.gui.listAgentSkills",
      {
        harnessId,
        epicId: "epic-1",
        chat: { kind: "existing", chatId: "chat-1" },
      },
    ),
    { harnessId },
  );
}

/** The `agent.gui.listCommands` query key for one harness, as `useHostQuery` keys it. */
function listCommandsQueryKey(
  hostId: string,
  harnessId: "claude" | "opencode",
): QueryKey {
  return hostQueryKeys.method<HostRpcRegistry, "agent.gui.listCommands">(
    hostId,
    "agent.gui.listCommands",
    {
      harnessId,
      workingDirectory: null,
      workingDirectories: [],
      profileId: null,
    },
  );
}

function expectCatalogScopesInvalidated(
  queryClient: QueryClient,
  hostId: string,
  harnessId: "claude" | "opencode",
  invalidated: boolean,
): void {
  for (const method of CATALOG_METHODS) {
    const states = queryClient
      .getQueryCache()
      .findAll({
        queryKey: [...hostQueryKeys.methodScope(hostId, method), { harnessId }],
      })
      .map((query) => query.state.isInvalidated);
    expect(states).toEqual([invalidated]);
  }
}

function expectProviderScopesInvalidated(
  queryClient: QueryClient,
  hostId: string,
  invalidated: boolean,
): void {
  for (const method of PROVIDER_INVALIDATIONS) {
    expect(
      queryClient.getQueryState(hostQueryKeys.methodScope(hostId, method))
        ?.isInvalidated,
    ).toBe(invalidated);
  }
}

describe("<ProvidersChangedStreamMount />", () => {
  afterEach(() => {
    cleanup();
    resetHostConnectionRegistryForTest();
    providersMountStreamState.opened.length = 0;
    providersMountStreamState.closes = 0;
    providersMountStreamState.support = "supported";
    providersMountStreamState.hostId = "host-A";
    providersMountStreamState.hasClient = true;
  });

  it.each(["local", "removed", "updated"])(
    "clears both the saved alias and the current Antigravity profile on %s retirement",
    (event) => {
      const client = createAppQueryClient();
      const stop = observeProfileUsageRetirements(client);
      const key = (profileId: string) =>
        hostQueryKeys.method<HostRpcRegistry, "agent.gui.listModels">(
          "host-A",
          "agent.gui.listModels",
          { harnessId: "antigravity", profileId, workingDirectory: null },
        );
      const profile = {
        profileId: "work",
        kind: "managed",
        aliases: ["older-pin"],
        credentialHome: {
          homeAddress: "home",
          bindingVersion: 1,
          materialRevision: 1,
        },
      };
      const list = providersListQueryKey("host-A");
      client.setQueryData(list, {
        providers: [{ providerId: "antigravity", profiles: [profile] }],
      });
      for (const id of ["work", "older-pin", "other"])
        client.setQueryData(key(id), ["old"]);
      const observer = new QueryObserver(client, {
        queryKey: key("older-pin"),
        staleTime: Infinity,
        queryFn: () => new Promise<string[]>(() => {}),
      });
      const unsubscribe = observer.subscribe(() => undefined);
      try {
        if (event === "local")
          retireProfileUsageForRecord(client, "host-A", "antigravity", "work");
        else if (event === "removed")
          client.setQueryData(list, {
            providers: [],
            removedProfiles: [
              {
                providerId: "antigravity",
                profileId: "work",
                aliases: ["older-pin"],
              },
            ],
          });
        else
          client.setQueryData(list, {
            providers: [
              {
                providerId: "antigravity",
                profiles: [
                  {
                    ...profile,
                    aliases: [],
                    credentialHome: {
                      ...profile.credentialHome,
                      bindingVersion: 2,
                      materialRevision: 2,
                    },
                  },
                ],
              },
            ],
          });
        expect(client.getQueryData(key("work"))).toBeUndefined();
        expect(observer.getCurrentResult().data).toBeUndefined();
        expect(client.getQueryData(key("other"))).toEqual(["old"]);
      } finally {
        unsubscribe();
        stop();
        client.clear();
      }
    },
  );

  it.each(["change", "local", "reconnect"] as const)(
    "removes previous Antigravity models before a replacement read on %s",
    async (event) => {
      const client = createAppQueryClient();
      const key = (hostId: string, profileId: string | null) =>
        hostQueryKeys.method<HostRpcRegistry, "agent.gui.listModels">(
          hostId,
          "agent.gui.listModels",
          {
            harnessId: "antigravity",
            workingDirectory: null,
            ...(profileId ? { profileId } : {}),
          },
        );
      const active = key("host-A", null);
      const inactive = key("host-A", "other");
      client.setQueryData(active, ["old"]);
      client.setQueryData(inactive, ["other"]);
      client.setQueryData(key("host-B", null), ["elsewhere"]);
      const held = Promise.withResolvers<string[]>();
      const observer = new QueryObserver(client, {
        queryKey: active,
        staleTime: Infinity,
        queryFn: () => held.promise,
      });
      const refreshed = Promise.withResolvers<void>();
      const unsubscribe = observer.subscribe((result) => {
        if (result.isSuccess && result.data[0] === "new") refreshed.resolve();
      });
      try {
        renderProvidersChangedStreamMount(client);
        act(() => {
          if (event === "local")
            retireProfileUsage(client, "host-A", "antigravity", "ambient");
          else if (event === "change")
            providersMountStreamState.opened[0]?.emitChanged("antigravity");
          else providersMountStreamState.opened[0]?.emitStatus("open", null);
        });
        expect(observer.getCurrentResult().data).toBeUndefined();
        expect(client.getQueryData(inactive)).toEqual(
          event === "local" ? ["other"] : undefined,
        );
        expect(client.getQueryData(key("host-B", null))).toEqual(["elsewhere"]);
        held.resolve(["new"]);
        await refreshed.promise;
        expect(observer.getCurrentResult().data).toEqual(["new"]);
      } finally {
        unsubscribe();
        client.clear();
      }
    },
  );

  it("invalidates only the captured host's provider scopes, and only the changed provider's catalogs, on changed", async () => {
    const queryClient = createAppQueryClient();
    seedProviderScopes(queryClient, "host-A");
    seedProviderScopes(queryClient, "host-B");
    seedCatalogScopes(queryClient, "host-A", "claude");
    seedCatalogScopes(queryClient, "host-A", "opencode");
    seedCatalogScopes(queryClient, "host-B", "claude");

    renderProvidersChangedStreamMount(queryClient);
    expect(providersMountStreamState.opened).toHaveLength(1);
    expect(hostConnectionRefCountForTest("host-A")).toBe(1);

    act(() => {
      providersMountStreamState.opened[0]?.emitChanged("claude-code");
    });

    await waitFor(() => {
      expectProviderScopesInvalidated(queryClient, "host-A", true);
    });
    expectProviderScopesInvalidated(queryClient, "host-B", false);
    // The event named Claude Code: its harness's catalogs refetch, OpenCode's
    // (whose cold read spawns a server) are left alone.
    expectCatalogScopesInvalidated(queryClient, "host-A", "claude", true);
    expectCatalogScopesInvalidated(queryClient, "host-A", "opencode", false);
    expectCatalogScopesInvalidated(queryClient, "host-B", "claude", false);
  });

  it("a stale first-fetch response delivered after a changed event cannot overwrite the fresh refetch it triggered", async () => {
    const queryClient = createAppQueryClient();
    const claudeKey = listCommandsQueryKey("host-A", "claude");
    const opencodeKey = listCommandsQueryKey("host-A", "opencode");

    let claudeFetches = 0;
    let resolveStaleClaudeFetch: (commands: readonly string[]) => void = () =>
      undefined;
    let resolveFreshClaudeFetch: (commands: readonly string[]) => void = () =>
      undefined;
    let staleClaudeFetch: Promise<readonly string[]> | undefined;
    const claudeQueryFn = (): Promise<readonly string[]> => {
      const fetch = new Promise<readonly string[]>((resolve) => {
        claudeFetches += 1;
        if (claudeFetches === 1) {
          resolveStaleClaudeFetch = resolve;
        } else {
          resolveFreshClaudeFetch = resolve;
        }
      });
      if (claudeFetches === 1) staleClaudeFetch = fetch;
      return fetch;
    };
    // No cached data to join: the real race this guards, per the production
    // comment ("Invalidation alone joins a first fetch with no cached data").
    const claudeObserver = new QueryObserver(queryClient, {
      queryKey: claudeKey,
      queryFn: claudeQueryFn,
    });
    const unsubscribeClaude = claudeObserver.subscribe(() => undefined);

    // A second harness's held first fetch, left running throughout, proving
    // the claude-code event does not touch it.
    let opencodeFetches = 0;
    const opencodeQueryFn = (): Promise<readonly string[]> =>
      new Promise(() => {
        opencodeFetches += 1;
      });
    const opencodeObserver = new QueryObserver(queryClient, {
      queryKey: opencodeKey,
      queryFn: opencodeQueryFn,
    });
    const unsubscribeOpencode = opencodeObserver.subscribe(() => undefined);

    try {
      await waitFor(() => expect(claudeFetches).toBe(1));
      await waitFor(() => expect(opencodeFetches).toBe(1));

      renderProvidersChangedStreamMount(queryClient);

      act(() => {
        providersMountStreamState.opened[0]?.emitChanged("claude-code");
      });

      await waitFor(() => expect(claudeFetches).toBe(2));
      // Still only the one held fetch: claude-code's event never touched it.
      expect(opencodeFetches).toBe(1);

      act(() => {
        // The fresh refetch (triggered by the event) settles first.
        resolveFreshClaudeFetch(["new-skill"]);
      });
      await waitFor(() =>
        expect(claudeObserver.getCurrentResult().data).toEqual(["new-skill"]),
      );

      await act(async () => {
        // The stale first fetch arrives after the fresh one settled.
        resolveStaleClaudeFetch(["stale"]);
        await staleClaudeFetch;
      });
      expect(claudeObserver.getCurrentResult().data).toEqual(["new-skill"]);
      expect(claudeFetches).toBe(2);
    } finally {
      unsubscribeClaude();
      unsubscribeOpencode();
    }
  });

  it("invalidates only the captured host's provider scopes, every harness's catalogs included, when it opens", async () => {
    const queryClient = createAppQueryClient();
    seedProviderScopes(queryClient, "host-A");
    seedProviderScopes(queryClient, "host-B");
    seedCatalogScopes(queryClient, "host-A", "claude");
    seedCatalogScopes(queryClient, "host-A", "opencode");

    renderProvidersChangedStreamMount(queryClient);
    act(() => {
      providersMountStreamState.opened[0]?.emitStatus("open", null);
    });

    await waitFor(() => {
      expectProviderScopesInvalidated(queryClient, "host-A", true);
    });
    expectProviderScopesInvalidated(queryClient, "host-B", false);
    // The catch-up names no provider: any may have changed while disconnected.
    expectCatalogScopesInvalidated(queryClient, "host-A", "claude", true);
    expectCatalogScopesInvalidated(queryClient, "host-A", "opencode", true);
  });

  it("retains reopen backoff across short churn, then resets after an event", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const queryClient = createAppQueryClient();
      renderProvidersChangedStreamMount(queryClient);
      expect(providersMountStreamState.opened).toHaveLength(1);

      // The first close schedules at the initial delay; the next close must
      // inherit the doubled delay unless this stream has proved it healthy.
      emitProvidersMountStatus(
        "closed",
        providersMountFatalClose("UNAUTHORIZED"),
      );
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(providersMountStreamState.opened).toHaveLength(2);

      emitProvidersMountStatus("open", null);
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      emitProvidersMountStatus(
        "closed",
        providersMountFatalClose("UNAUTHORIZED"),
      );
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(providersMountStreamState.opened).toHaveLength(2);
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(providersMountStreamState.opened).toHaveLength(3);

      emitProvidersMountStatus("open", null);
      act(() => {
        providersMountStreamState.opened.at(-1)?.emitChanged("claude-code");
      });
      emitProvidersMountStatus(
        "closed",
        providersMountFatalClose("UNAUTHORIZED"),
      );
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(providersMountStreamState.opened).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("resets reopen backoff after a healthy 30-second dwell", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const queryClient = createAppQueryClient();
      renderProvidersChangedStreamMount(queryClient);

      emitProvidersMountStatus(
        "closed",
        providersMountFatalClose("UNAUTHORIZED"),
      );
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(providersMountStreamState.opened).toHaveLength(2);

      emitProvidersMountStatus("open", null);
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      emitProvidersMountStatus(
        "closed",
        providersMountFatalClose("UNAUTHORIZED"),
      );
      act(() => {
        vi.advanceTimersByTime(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS);
      });
      expect(providersMountStreamState.opened).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
