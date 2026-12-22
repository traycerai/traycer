import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { ProvidersDeepLink } from "../providers-deep-link";
import {
  hostOptionsFixture,
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const fixture = vi.hoisted(() => ({
  local: false,
  teamId: "team-a",
  hosts: [] as HostScopeOption[],
  listsFailed: false,
  listLoading: false,
  retryListsCalls: 0,
  onRetryLists: null as (() => void) | null,
  ownSettingsHostIds: [] as string[],
  personalEnvironmentId: "personal" as string | null,
  personalResolved: true,
  personalRetryCalls: 0,
  onRetryPersonal: null as (() => void) | null,
  personalMemberHostIds: [] as string[],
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
      hosts: fixture.hosts,
    }),
}));
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({
      hosts: fixture.hosts,
      isLoading: fixture.listLoading,
      listsFailed: fixture.listsFailed,
      retryLists: () => {
        fixture.retryListsCalls += 1;
        fixture.onRetryLists?.();
      },
    }),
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
  useHostEnvironmentBindings: (hostIds: readonly string[]) => ({
    byHostId:
      fixture.local || fixture.ownSettingsHostIds.includes("host-a")
        ? new Map()
        : new Map([
            [
              "host-a",
              {
                explicit: true,
                environment: { environmentId: fixture.teamId },
              },
            ],
          ]),
    ownSettingsHostIds: fixture.ownSettingsHostIds.filter((hostId) =>
      hostIds.includes(hostId),
    ),
    failedHostIds: [],
    retryFailed: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => ({
    environmentId: fixture.personalEnvironmentId,
    resolved: fixture.personalResolved,
    absent: false,
    retry: () => {
      fixture.personalRetryCalls += 1;
      fixture.onRetryPersonal?.();
    },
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
          if (
            args.environmentId === "personal" &&
            fixture.personalMemberHostIds.length > 0
          ) {
            return {
              hosts: fixture.personalMemberHostIds.map((hostId) => ({
                hostId,
                hostLabel: `Member ${hostId}`,
                hostPlatform: null,
                enrolledByUserId: null,
                boundAt: 1,
                kind: "personal" as const,
                reachable: true,
                lastReportedAt: 1,
                applied: [],
                hasLocalRow: false,
              })),
            };
          }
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
  fixture.hosts = [hostScopeOptionFixture({ hostId: "host-a" })];
  fixture.listsFailed = false;
  fixture.listLoading = false;
  fixture.retryListsCalls = 0;
  fixture.onRetryLists = null;
  fixture.ownSettingsHostIds = [];
  fixture.personalEnvironmentId = "personal";
  fixture.personalResolved = true;
  fixture.personalRetryCalls = 0;
  fixture.onRetryPersonal = null;
  fixture.personalMemberHostIds = [];
  fixture.reads = [];
  fixture.statusReads = 0;
  fixture.deferred = null;
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useProvidersFocusStore.setState(useProvidersFocusStore.getInitialState());
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "remembered" },
  });
});
afterEach(() => {
  cleanup();
  useSettingsHostScopeStore.getState().reset();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

it("ends a Team link after a cached membership refusal is refused again", async () => {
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
  useProvidersFocusStore.getState().setProfileFocus({
    harnessId: "codex",
    hostId: "host-a",
    profileId: "work",
    startSignIn: true,
  });
  render(
    <QueryClientProvider client={client}>
      <ProvidersDeepLink shownHostId={null}>
        <div>Remembered page</div>
      </ProvidersDeepLink>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(fixture.reads).toEqual(["team-a"]));
  expect(screen.queryByText("Remembered page")).toBeNull();
  await act(async () => {
    pending.reject(refusal());
    await pending.promise.catch(() => undefined);
  });
  expect(await screen.findByText("Remembered page")).toBeTruthy();
  expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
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
  useProvidersFocusStore.getState().setProfileFocus({
    harnessId: "codex",
    hostId: "host-a",
    profileId: "work",
    startSignIn: true,
  });
  render(
    <QueryClientProvider client={client}>
      <ProvidersDeepLink shownHostId={null}>
        <div>Local page</div>
      </ProvidersDeepLink>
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
  useProvidersFocusStore.getState().setProfileFocus({
    harnessId: "codex",
    hostId: "host-a",
    profileId: "work",
    startSignIn: true,
  });
  const page = () => (
    <QueryClientProvider client={client}>
      <ProvidersDeepLink shownHostId={null}>
        <div>Remembered page</div>
      </ProvidersDeepLink>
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
  expect(await screen.findByText("Remembered page")).toBeTruthy();
});

it.each(["recovers", "refusedAgain"] as const)(
  "gives a cached Personal refusal with null identity its own single retry after list recovery (%s)",
  async (outcome) => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "owner-1", username: "owner" },
    });
    const baseSandbox = {
      state: "awake" as const,
      registryState: "awake" as const,
      frozen: false,
      summary: null,
      ownerKind: "user" as const,
      teamOwned: false,
    };
    const sandboxHost = hostScopeOptionFixture({
      hostId: "host-a",
      name: "Owner Stopped Sandbox",
      isLocalMachine: false,
      registered: true,
      item: {
        ...sandboxHostListItemFixture("host-a", "awake", false),
        owner: { kind: "user", id: "owner-1" },
      },
      sandbox: baseSandbox,
    });
    fixture.hosts = [sandboxHost];
    fixture.ownSettingsHostIds = ["host-a"];
    fixture.listsFailed = true;
    fixture.personalEnvironmentId = null;
    fixture.personalResolved = true;
    if (outcome === "recovers") {
      fixture.personalMemberHostIds = ["other-personal-host"];
    }

    let completeListRetry: (() => void) | null = null;
    fixture.onRetryLists = () => {
      fixture.listLoading = true;
      completeListRetry = () => {
        fixture.listLoading = false;
        fixture.listsFailed = false;
        fixture.hosts = [
          {
            ...sandboxHost,
            sandbox: {
              ...baseSandbox,
              summary: sandboxSummaryFixture({
                id: "sbx-a",
                hostId: "host-a",
                displayName: "Owner Stopped Sandbox",
                kind: "agent",
                burst: false,
                state: "awake",
              }),
            },
          },
        ];
      };
    };

    let completePersonalRetry: (() => void) | null = null;
    fixture.onRetryPersonal = () => {
      fixture.personalResolved = false;
      completePersonalRetry = () => {
        fixture.personalResolved = true;
        fixture.personalEnvironmentId =
          outcome === "recovers" ? "personal" : null;
      };
    };

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    useProvidersFocusStore.getState().setProfileFocus({
      harnessId: "codex",
      hostId: "host-a",
      profileId: "work",
      startSignIn: true,
    });
    const page = () => (
      <QueryClientProvider client={client}>
        <ProvidersDeepLink shownHostId={null}>
          <div>Remembered page</div>
        </ProvidersDeepLink>
      </QueryClientProvider>
    );
    const control = render(page());

    await waitFor(() => expect(fixture.retryListsCalls).toBe(1));
    expect(fixture.personalRetryCalls).toBe(0);
    expect(screen.queryByText("Remembered page")).toBeNull();

    act(() => {
      completeListRetry?.();
    });
    control.rerender(page());

    await waitFor(() => expect(fixture.personalRetryCalls).toBe(1));
    control.rerender(page());
    expect(fixture.retryListsCalls).toBe(1);
    expect(screen.queryByText("Remembered page")).toBeNull();

    act(() => {
      completePersonalRetry?.();
    });
    control.rerender(page());

    expect(await screen.findByText("Remembered page")).toBeTruthy();
    expect(fixture.retryListsCalls).toBe(1);
    expect(fixture.personalRetryCalls).toBe(1);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    if (outcome === "recovers") {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "personal",
      });
      expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
        personal: { hostId: "host-a", name: "Owner Stopped Sandbox" },
      });
    } else {
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "remembered",
      });
      expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
        {},
      );
    }
  },
);
