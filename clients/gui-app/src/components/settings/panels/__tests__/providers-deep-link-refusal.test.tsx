import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostSettingsEntry } from "../../environment/host-settings-entry";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";

import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const fixture = vi.hoisted(() => ({
  local: false,
  teamId: "team-a",
  reads: [] as string[],
  statusReads: 0,
  deferred: null as {
    readonly promise: Promise<never>;
    readonly reject: (error: Error) => void;
  } | null,
}));
const refusal = () =>
  new HostRpcError({
    code: "FORBIDDEN",
    method: "environment.host.list",
    requestId: "refusal",
    message: "refused",
    fatalDetails: null,
  });
vi.mock("@/components/settings/host-scope/use-host-scope", () => ({
  WINDOW_HOST_SELECTION: {
    scopedHostId: null,
    setScopedHostId: () => undefined,
  },
  useHostScopeFor: () =>
    hostScopeFixture({
      hostId: "host-a",
      hosts: [hostScopeOptionFixture({ hostId: "host-a" })],
    }),
}));
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({ listsResolved: true, listsFailed: false }),
}));
vi.mock(
  "@/components/settings/environment/use-environment-status-model",
  () => ({
    useEnvironmentStatusModel: () => ({
      picker: {
        localRows: fixture.local ? [{ hostId: "host-a", name: "A" }] : [],
        defaultPick: { kind: "personal" },
      },
      statuses: new Map([["host-a", environmentStatusFixture({})]]),
    }),
  }),
);
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  readsHostBindingsFromPool: () => false,
  useHostEnvironmentBindings: () => ({
    accountByHostId: new Map(),
    byHostId: fixture.local
      ? new Map()
      : new Map([
          [
            "host-a",
            { explicit: true, environment: { environmentId: fixture.teamId } },
          ],
        ]),
    failedHostIds: [],
    retryFailed: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => ({
    environmentId: "personal",
    resolved: true,
    retry: () => undefined,
  }),
}));
vi.mock("@/components/settings/personal/use-personal-computers", () => ({
  usePersonalComputers: () => ({
    computers: [],
    statuses: new Map(),
    versions: new Map(),
    participants: [],
  }),
}));
vi.mock("@/hooks/environment/use-configuration-host-list-query", () => ({
  useConfigurationHostListQuery: (args: {
    environmentId: string;
    enabled: boolean;
  }) =>
    useQuery(
      queryOptions({
        queryKey: ["membership-test", args.environmentId],
        queryFn: async () => {
          fixture.reads.push(args.environmentId);
          if (fixture.deferred !== null) return fixture.deferred.promise;
          throw refusal();
        },
        enabled: args.enabled,
        retry: false,
        staleTime: Infinity,
      }),
    ),
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersions: () => new Map([["host-a", true]]),
}));
vi.mock("@/lib/host/session-connectivity", () => ({
  redialHostForRetry: () => undefined,
}));

beforeEach(() => {
  fixture.local = false;
  fixture.teamId = "team-a";
  fixture.reads = [];
  fixture.statusReads = 0;
  fixture.deferred = null;
  useSettingsHostScopeStore.setState({ providerRequest: null });
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "remembered" },
  });
});
afterEach(() => {
  cleanup();
  useSettingsHostScopeStore.getState().reset();
});

it("blocks the remembered editor when a Team membership refusal repeats", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const key = ["membership-test", "team-a"];
  client.setQueryData(key, { hosts: [] });
  await client
    .fetchQuery(
      queryOptions({
        queryKey: key,
        queryFn: () => Promise.reject(refusal()),
        retry: false,
        staleTime: 0,
      }),
    )
    .catch(() => undefined);
  const pending = Promise.withResolvers<never>();
  fixture.deferred = pending;
  armSettingsOpenIntent({
    section: "providers",
    draft: null,
    tab: null,
    resetToGeneral: false,
    hostId: "host-a",
    provider: {
      harnessId: "codex",

      profileId: "work",
      startSignIn: true,
    },
  });
  render(
    <QueryClientProvider client={client}>
      <HostSettingsEntry>
        <div>Remembered page</div>
      </HostSettingsEntry>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(fixture.reads).toEqual(["team-a"]));
  expect(screen.queryByText("Remembered page")).toBeNull();
  await act(async () => {
    pending.reject(refusal());
    await pending.promise.catch(() => undefined);
  });
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.queryByText("Remembered page")).toBeNull();
  expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("host-a");
});

it("keeps a Local link when a disabled membership observer has a cached refusal", async () => {
  fixture.local = true;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await client
    .fetchQuery(
      queryOptions({
        queryKey: ["membership-test", "personal"],
        queryFn: () => Promise.reject(refusal()),
        retry: false,
      }),
    )
    .catch(() => undefined);
  const key = hostQueryKeys.method<HostRpcRegistry, "environment.status">(
    "host-a",
    "environment.status",
    {},
  );
  await client.prefetchQuery(
    queryOptions({
      queryKey: key,
      queryFn: () => {
        fixture.statusReads += 1;
        return fixture.statusReads === 1
          ? Promise.reject(new Error("offline"))
          : Promise.resolve(environmentStatusFixture({}));
      },
      retry: false,
    }),
  );
  armSettingsOpenIntent({
    section: "providers",
    draft: null,
    tab: null,
    resetToGeneral: false,
    hostId: "host-a",
    provider: {
      harnessId: "codex",

      profileId: "work",
      startSignIn: true,
    },
  });
  render(
    <QueryClientProvider client={client}>
      <HostSettingsEntry>
        <div>Local page</div>
      </HostSettingsEntry>
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(useSettingsEnvironmentPickStore.getState().pick).toMatchObject({
      kind: "local",
      hostId: "host-a",
    }),
  );
  expect(fixture.statusReads).toBe(2);
});

it("keeps waiting for the current membership read when the binding changes", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  for (const [id, count] of [
    ["team-a", 1],
    ["team-b", 2],
  ] as const) {
    const key = ["membership-test", id];
    client.setQueryData(key, { hosts: [] });
    for (let read = 0; read < count; read++) {
      await client
        .fetchQuery(
          queryOptions({
            queryKey: key,
            queryFn: () => Promise.reject(refusal()),
            retry: false,
            staleTime: 0,
          }),
        )
        .catch(() => undefined);
    }
  }
  const pending = Promise.withResolvers<never>();
  fixture.deferred = pending;
  armSettingsOpenIntent({
    section: "providers",
    draft: null,
    tab: null,
    resetToGeneral: false,
    hostId: "host-a",
    provider: {
      harnessId: "codex",

      profileId: "work",
      startSignIn: true,
    },
  });
  const page = () => (
    <QueryClientProvider client={client}>
      <HostSettingsEntry>
        <div>Remembered page</div>
      </HostSettingsEntry>
    </QueryClientProvider>
  );
  const control = render(page());
  await waitFor(() => expect(fixture.reads).toEqual(["team-a"]));
  expect(screen.queryByText("Remembered page")).toBeNull();
  fixture.teamId = "team-b";
  control.rerender(page());
  expect(screen.queryByText("Remembered page")).toBeNull();
  expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("host-a");
  // An errored query is always stale, so the key change reads team-b while the
  // link holds; its cached refusals do not end the hold.
  await waitFor(() => expect(fixture.reads).toContain("team-b"));
  await act(async () => {
    pending.reject(refusal());
    await pending.promise.catch(() => undefined);
  });
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.queryByText("Remembered page")).toBeNull();
});
