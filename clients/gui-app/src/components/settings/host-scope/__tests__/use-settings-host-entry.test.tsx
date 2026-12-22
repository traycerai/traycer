import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  render,
  screen,
  fireEvent,
} from "@testing-library/react";
import {
  queryOptions,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { localPickerRow } from "@/components/settings/environment/environment-picker-model";
import type { LocalPickerRow } from "@/components/settings/environment/environment-picker-model";
import { queryKeys } from "@/lib/query-keys";

const harness = vi.hoisted(() => ({
  hosts: [] as HostScopeOption[],
  localRows: [] as LocalPickerRow[],
  answeredStatusHostIds: [] as string[],
  bindingHostId: null as string | null,
  resolvedBindingHostIds: [] as string[],
  ownSettingsHostIds: [] as string[],
  listLoading: false,
  listsResolved: true,
  listsFailed: false,
  retryListsCalls: 0,
  personalMembershipHostIds: [] as string[],
  teamMembershipHostIds: [] as string[],
  bindingRequests: [] as string[],
  membershipReads: [] as string[],
  membershipState: "ready" as "ready" | "loading" | "failed",
  defaultPick: { kind: "personal" } as EnvironmentPick,
}));

vi.mock("@/providers/use-runner-host", () => {
  const runnerHost = {
    hostManagement: null,
  };
  return {
    useRunnerHost: () => runnerHost,
    useRunnerHostOrNull: () => runnerHost,
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } = await import("../host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: harness.hosts,
        isLoading: harness.listLoading,
        listsResolved: harness.listsResolved,
        listsFailed: harness.listsFailed,
        retryLists: () => {
          harness.retryListsCalls += 1;
        },
      }),
  };
});
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => {
    const membership = (
      target:
        | { readonly kind: "personal" }
        | { readonly kind: "team"; readonly environmentId: string },
    ) => ({
      hosts: (target.kind === "team"
        ? harness.teamMembershipHostIds
        : harness.personalMembershipHostIds
      ).map((hostId) => ({ hostId, name: `Name ${hostId}` })),
      state: harness.membershipState,
      retry: () => undefined,
      thisComputerUnread: false,
      readFailed: false,
    });
    return {
      useHostsRunningPersonal: () => ({
        hosts: [],
        state: "ready" as const,
        thisComputerUnread: false,
        readFailed: false,
        retry: () => undefined,
      }),
      useHostsRunningConfiguration: membership,
      useHostsRunningConfigurationRead: (
        target:
          | { readonly kind: "personal" }
          | { readonly kind: "team"; readonly environmentId: string },
        enabled: boolean,
      ) => {
        if (enabled) harness.membershipReads.push(target.kind);
        return { membership: membership(target), refusalCount: 0 };
      },
    };
  },
);
vi.mock(
  "@/components/settings/environment/use-environment-status-model",
  () => ({
    useEnvironmentStatusModel: () => ({
      picker: {
        localRows: harness.localRows,
        defaultPick: harness.defaultPick,
      },
      statuses: new Map(
        harness.hosts.map((host) => [
          host.hostId,
          harness.answeredStatusHostIds.includes(host.hostId) ? {} : null,
        ]),
      ),
    }),
  }),
);
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  useHostEnvironmentBindings: (hostIds: readonly string[]) => {
    harness.bindingRequests.push(...hostIds);
    return {
      byHostId: new Map<string, EnvironmentHostBinding>([
        ...(harness.bindingHostId === null
          ? []
          : [
              [
                harness.bindingHostId,
                {
                  hostId: harness.bindingHostId,
                  explicit: true,
                  environment: {
                    environmentId: "team-sandbox",
                    ownerKind: "organization",
                    ownerId: "fixture-team",
                    roomId: "team-room",
                    label: "Team",
                  },
                  enrolledByUserId: null,
                  canUnbind: false,
                },
              ] as const,
            ]),
        ...harness.resolvedBindingHostIds
          .filter((hostId) => hostId !== harness.bindingHostId)
          .map(
            (hostId) =>
              [
                hostId,
                {
                  hostId,
                  explicit: false,
                  environment: {
                    environmentId: "personal",
                    ownerKind: "user",
                    ownerId: "fixture-owner",
                    roomId: "personal-room",
                    label: "Personal",
                  },
                  enrolledByUserId: null,
                  canUnbind: false,
                },
              ] as const,
          ),
      ]),
      ownSettingsHostIds: harness.ownSettingsHostIds.filter((hostId) =>
        hostIds.includes(hostId),
      ),
      failedHostIds: [],
      retryFailed: () => undefined,
    };
  },
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostClient: () => entryClient };
});
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => entryClient,
}));
const redialRemoteSessionsFor = vi.hoisted(() => vi.fn());
// A case that drives a relay session's readiness on its own sets `driven`;
// every other case reads the real session registry.
const sessionReadiness = vi.hoisted(() => ({
  driven: false,
  ready: new Set<string>(),
  listeners: new Set<() => void>(),
  set(hostId: string, ready: boolean): void {
    if (ready) this.ready.add(hostId);
    else this.ready.delete(hostId);
    for (const listener of [...this.listeners]) listener();
  },
}));
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
      >();
    return {
      ...actual,
      redialRemoteSessionsFor,
      hasReadyRemoteSession: (hostId: string) =>
        sessionReadiness.driven
          ? sessionReadiness.ready.has(hostId)
          : actual.hasReadyRemoteSession(hostId),
      subscribeRemoteSessionReadiness: (listener: () => void) => {
        if (!sessionReadiness.driven)
          return actual.subscribeRemoteSessionReadiness(listener);
        sessionReadiness.listeners.add(listener);
        return () => {
          sessionReadiness.listeners.delete(listener);
        };
      },
    };
  },
);
vi.mock("@/hooks/environment/use-environment-invitations", () => ({
  useEnvironmentInvitationsQuery: () => ({
    data: { invitations: [] },
    isError: false,
    isPending: false,
    isEnabled: false,
  }),
  useEnvironmentInvitationsEntryHash: () => "invitations-entry",
  useEnvironmentInvitationAcceptMutation: () => ({
    isPending: false,
    mutate: () => undefined,
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: [] },
    isError: false,
    isPending: false,
    isEnabled: false,
  }),
}));
let entryClient: HostClient<HostRpcRegistry>;

import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { EnvironmentsPage } from "@/components/settings/environments/environments-page";
import {
  useHostScope,
  type SettingsHostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { HostScopeGate } from "@/components/settings/host-scope/host-scope-gate";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  PERSONAL_PICK,
  UNRESOLVED_PICK,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);
import {
  clearHostDoorState,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import {
  HostRpcError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";

function makeClient(): HostClient<HostRpcRegistry> {
  const entry: HostDirectoryEntry = {
    hostId: "ambient",
    label: "Ambient",
    kind: "remote",
    websocketUrl: "wss://mock-remote.invalid/rpc",
    version: "1.1.11",
    transportDialability: "dialable",
  };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-settings-entry",
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok" }),
  );
  return client.createRequester(entry);
}

function targetOption(
  hostId: string,
  kind: "local" | "sandbox" | "remote",
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: `Option ${hostId}`,
    isLocalMachine: kind === "local",
    registered: kind !== "local",
    sandbox:
      kind === "sandbox"
        ? {
            state: "awake",
            registryState: "awake",
            frozen: false,
            summary: null,
            ownerKind: "unknown",
            teamOwned: false,
          }
        : null,
    isActive: hostId === "ambient",
  });
}

/** The error the next seeded status read rejects with. */
const statusRejection = { error: new Error("status read failed") };

async function rejectEnvironmentStatus(
  queryClient: QueryClient,
  hostId: string,
  error: Error,
): Promise<void> {
  statusRejection.error = error;
  await queryClient
    .fetchQuery(
      queryOptions({
        queryKey: queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
          hostId,
          "environment.status",
          {},
        ),
        queryFn: () => Promise.reject(statusRejection.error),
      }),
    )
    .catch(() => undefined);
}

function requestEntry(host: HostScopeOption) {
  harness.hosts = [host];
  useSettingsEnvironmentPickStore.setState({
    pick: PERSONAL_PICK,
    defaultPick: PERSONAL_PICK,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rendered = renderHook(() => useHostScope(), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  act(() => carryViewedHostIntoSettingsScope(host.hostId));
  rendered.rerender();
  return { rendered, queryClient };
}

interface EntryOutcome {
  readonly hostId: string | null;
  readonly pendingHostId: string | null;
  readonly pick: EnvironmentPick | null;
  readonly hostSelection:
    | { readonly hostId: string; readonly name: string }
    | undefined;
  readonly bindingHostIds: readonly string[];
  readonly retryAvailable: boolean;
}

function entryOutcome(scope: SettingsHostScope): EntryOutcome {
  const store = useSettingsHostScopeStore.getState();
  return {
    hostId: scope.hostId,
    pendingHostId: store.pendingHostId,
    pick: useSettingsEnvironmentPickStore.getState().pick,
    hostSelection: store.hostByEnvironment.personal,
    bindingHostIds: [...new Set(harness.bindingRequests)],
    retryAvailable: scope.retryEntryStatus !== null,
  };
}

async function neverReadOfflineOutcome(
  target: HostScopeOption,
): Promise<EntryOutcome> {
  harness.resolvedBindingHostIds = [target.hostId];
  harness.personalMembershipHostIds = [target.hostId];
  const { rendered } = requestEntry({ ...target, connectable: false });
  await waitFor(() =>
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull(),
  );
  const outcome = entryOutcome(rendered.result.current);
  rendered.unmount();
  useSettingsHostScopeStore.getState().reset();
  harness.bindingRequests = [];
  return outcome;
}

afterEach(() => {
  cleanup();
  sessionReadiness.driven = false;
  sessionReadiness.ready.clear();
  sessionReadiness.listeners.clear();
  resetNegotiatedManifests();
  useSelectionAuthorityStore.getState().reset();
  useSettingsHostScopeStore.getState().reset();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: PERSONAL_PICK,
  });
  harness.hosts = [];
  harness.localRows = [];
  harness.answeredStatusHostIds = [];
  harness.bindingHostId = null;
  harness.resolvedBindingHostIds = [];
  harness.ownSettingsHostIds = [];
  harness.listLoading = false;
  harness.listsResolved = true;
  harness.listsFailed = false;
  harness.retryListsCalls = 0;
  harness.personalMembershipHostIds = [];
  harness.teamMembershipHostIds = [];
  harness.membershipState = "ready";
  harness.defaultPick = { kind: "personal" };
  harness.bindingRequests = [];
  harness.membershipReads = [];
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("Settings entry host resolution", () => {
  it("uses the active registered host with an unresolved default after terminal refusal", async () => {
    entryClient = makeClient();
    const target = {
      ...targetOption("active-unreachable", "remote"),
      isLocalMachine: false,
      isActive: true,
    };
    harness.hosts = [target];
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: target.hostId,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: [target.hostId],
      pool: "disabled",
    });
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: UNRESOLVED_PICK,
      defaultHostId: null,
    });
    harness.defaultPick = UNRESOLVED_PICK;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const rendered = renderHook(() => useHostScope(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    expect(rendered.result.current.hostId).toBeNull();
    expect(rendered.result.current.isLoading).toBe(true);
    act(() =>
      noteHostDoorState({
        hostId: target.hostId,
        kind: "not-admitted",
        detail: { code: "UNAUTHORIZED", doorReason: "not_admitted" },
      }),
    );

    await waitFor(() => {
      expect(rendered.result.current.hostId).toBe(target.hostId);
      expect(rendered.result.current.shownFromRow).toBe(true);
    });
    expect(rendered.result.current.status).toBe("unreachable");
    expect(rendered.result.current.client).toBeNull();
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });

  it("keeps a first not-admitted status refusal waiting for token recovery", async () => {
    entryClient = makeClient();
    const target = {
      ...targetOption("recovering-target", "remote"),
      isLocalMachine: false,
    };
    const { rendered, queryClient } = requestEntry(target);
    await act(async () => {
      await queryClient
        .fetchQuery(
          queryOptions({
            queryKey: queryKeys.hostMethod<
              HostRpcRegistry,
              "environment.status"
            >(target.hostId, "environment.status", {}),
            queryFn: () =>
              Promise.reject(
                new HostRpcError({
                  code: "UNAUTHORIZED",
                  message: "A fresh token may still recover access.",
                  requestId: "first-refusal",
                  method: "environment.status",
                  fatalDetails: null,
                  doorRefusal: {
                    code: "UNAUTHORIZED",
                    reason: "The host has not admitted this token.",
                    incompatibleMethods: null,
                    upgradeGuidance: null,
                    doorReason: "not_admitted",
                  },
                }),
              ),
          }),
        )
        .catch(() => undefined);
    });

    expect(rendered.result.current.hostId).toBeNull();
    expect(rendered.result.current.isLoading).toBe(true);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    expect(harness.bindingRequests).toEqual([]);
  });

  it("keeps a named host waiting while its status read is in flight", async () => {
    entryClient = makeClient();
    const target = {
      ...targetOption("in-flight-status", "remote"),
      isLocalMachine: false,
    };
    const { rendered, queryClient } = requestEntry(target);
    const statusRead = Promise.withResolvers<EnvironmentStatusResponseV14>();
    const queryKey = queryKeys.hostMethod<
      HostRpcRegistry,
      "environment.status"
    >(target.hostId, "environment.status", {});

    act(() => {
      void queryClient.fetchQuery(
        queryOptions({ queryKey, queryFn: () => statusRead.promise }),
      );
    });
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("fetching"),
    );

    expect(rendered.result.current.hostId).toBeNull();
    expect(rendered.result.current.isLoading).toBe(true);
    expect(rendered.result.current.shownFromRow).toBe(false);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    expect(harness.bindingRequests).toEqual([]);

    await act(async () => {
      statusRead.resolve(environmentStatusFixture({}));
      await statusRead.promise;
    });
  });

  it("keeps a retryable status refusal waiting for its next attempt", async () => {
    entryClient = makeClient();
    const target = {
      ...targetOption("retryable-target", "remote"),
      isLocalMachine: false,
    };
    const { rendered, queryClient } = requestEntry(target);
    await act(async () =>
      rejectEnvironmentStatus(
        queryClient,
        target.hostId,
        new HostRpcError({
          code: "RPC_ERROR",
          message: "The host asked the app to retry.",
          requestId: "retryable-refusal",
          method: "environment.status",
          fatalDetails: null,
          doorRefusal: {
            code: "RPC_ERROR",
            reason: "The host could not verify access yet.",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
            doorReason: "keys_unavailable",
          },
        }),
      ),
    );

    expect(rendered.result.current.hostId).toBeNull();
    expect(rendered.result.current.isLoading).toBe(true);
    expect(rendered.result.current.shownFromRow).toBe(false);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    expect(harness.bindingRequests).toEqual([]);
  });

  it("keeps a named host waiting when its route is missing", () => {
    entryClient = makeClient();
    const target = {
      ...targetOption("missing-route-target", "remote"),
      isLocalMachine: false,
      connectable: false,
    };
    const { rendered } = requestEntry(target);
    act(() =>
      noteHostDoorState({
        hostId: target.hostId,
        kind: "not-admitted",
        detail: { code: "UNAUTHORIZED", doorReason: "not_admitted" },
      }),
    );

    expect(rendered.result.current.hostId).toBeNull();
    expect(rendered.result.current.isLoading).toBe(true);
    expect(rendered.result.current.shownFromRow).toBe(false);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
  });

  it("offers no retry for a host whose door says it is too old, whatever it reports", async () => {
    entryClient = makeClient();
    const hostId = "older-host-door";
    const target = { ...targetOption(hostId, "remote"), isLocalMachine: false };
    const { rendered } = requestEntry(target);
    act(() =>
      noteHostDoorState({
        hostId,
        kind: "older-host",
        detail: { code: "UNAUTHORIZED", doorReason: null },
      }),
    );

    await waitFor(() =>
      expect(rendered.result.current.shownFromRow).toBe(true),
    );
    expect(rendered.result.current.hostId).toBe(hostId);
    expect(rendered.result.current.retryEntryStatus).toBeNull();
  });

  it("shows a registered host below the version floor while status is unread", async () => {
    entryClient = makeClient();
    const entry = remoteEntry("old-unread-host", null);
    const target = {
      ...targetOption("old-unread-host", "remote"),
      isLocalMachine: false,
      entry: {
        ...entry,
        remoteStatus: { ...entry.remoteStatus, appVersion: "1.0.0" },
      },
    };
    const { rendered } = requestEntry(target);

    await waitFor(() => {
      expect(rendered.result.current.hostId).toBe(target.hostId);
      expect(rendered.result.current.shownFromRow).toBe(true);
    });
    expect(rendered.result.current.status).toBe("unreachable");
    expect(rendered.result.current.client).toBeNull();
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    expect(harness.bindingRequests).toEqual([]);
    expect(rendered.result.current.retryEntryStatus).toBeNull();
  });

  it.each(["terminal refusal", "settled status failure"] as const)(
    "shows the registered named host after a %s",
    async (failure) => {
      entryClient = makeClient();
      const hostId = `unreachable-${failure}`;
      const target = {
        ...targetOption(hostId, "remote"),
        isLocalMachine: false,
      };
      const { rendered, queryClient } = requestEntry(target);
      if (failure === "terminal refusal") {
        act(() =>
          noteHostDoorState({
            hostId,
            kind: "not-admitted",
            detail: { code: "UNAUTHORIZED", doorReason: "not_admitted" },
          }),
        );
      } else {
        await act(async () =>
          rejectEnvironmentStatus(
            queryClient,
            hostId,
            new Error("status read exhausted"),
          ),
        );
      }

      await waitFor(() => {
        expect(rendered.result.current.hostId).toBe(hostId);
        expect(rendered.result.current.shownFromRow).toBe(true);
      });
      expect(rendered.result.current.hosts.map((host) => host.hostId)).toEqual([
        hostId,
      ]);
      expect(rendered.result.current.status).toBe("unreachable");
      expect(rendered.result.current.client).toBeNull();
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(hostId);
      expect(harness.bindingRequests).toEqual([]);
      expect(rendered.result.current.retryEntryStatus).not.toBeNull();
    },
  );

  it("completes the named entry after its projected target is placed", async () => {
    entryClient = makeClient();
    const previous = targetOption("active-before-projection", "remote");
    const target = targetOption("placed-after-projection", "remote");
    harness.hosts = [previous, target];
    harness.personalMembershipHostIds = [previous.hostId];
    harness.membershipState = "loading";
    useSettingsEnvironmentPickStore.setState({
      pick: PERSONAL_PICK,
      defaultPick: PERSONAL_PICK,
    });
    const observedHostIds: (string | null)[] = [];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const rendered = renderHook(
      () => {
        const scope = useHostScope();
        observedHostIds.push(scope.hostId);
        return scope;
      },
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
    act(() => carryViewedHostIntoSettingsScope(target.hostId));
    rendered.rerender();
    act(() =>
      noteHostDoorState({
        hostId: target.hostId,
        kind: "not-admitted",
        detail: { code: "UNAUTHORIZED", doorReason: "not_admitted" },
      }),
    );

    await waitFor(() => {
      expect(rendered.result.current.hostId).toBe(target.hostId);
      expect(rendered.result.current.shownFromRow).toBe(true);
    });

    harness.answeredStatusHostIds = [target.hostId];
    harness.resolvedBindingHostIds = [target.hostId];
    clearHostDoorState(target.hostId);
    act(() => rendered.rerender());
    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
        target.hostId,
      );
      expect(rendered.result.current.hostId).toBeNull();
      expect(rendered.result.current.shownFromRow).toBe(false);
    });
    expect(observedHostIds).not.toContain(previous.hostId);

    harness.personalMembershipHostIds = [previous.hostId, target.hostId];
    harness.membershipState = "ready";
    act(() => rendered.rerender());

    await waitFor(() =>
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull(),
    );
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal,
    ).toEqual({
      hostId: target.hostId,
      name: `Name ${target.hostId}`,
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(rendered.result.current.hostId).toBe(target.hostId);
    expect(rendered.result.current.shownFromRow).toBe(false);
    expect(rendered.result.current.status).toBe("ready");
    expect(observedHostIds).not.toContain(previous.hostId);
  });

  it("abandons a recovered projected target when membership omits it", async () => {
    entryClient = makeClient();
    const target = targetOption("recovered-unlisted-target", "remote");
    harness.membershipState = "loading";
    const { rendered } = requestEntry(target);
    act(() =>
      noteHostDoorState({
        hostId: target.hostId,
        kind: "not-admitted",
        detail: { code: "UNAUTHORIZED", doorReason: "not_admitted" },
      }),
    );

    await waitFor(() =>
      expect(rendered.result.current.shownFromRow).toBe(true),
    );
    const abandonHostEntry =
      useSettingsHostScopeStore.getState().abandonHostEntry;
    const abandon = vi.fn(abandonHostEntry);
    useSettingsHostScopeStore.setState({ abandonHostEntry: abandon });
    try {
      harness.answeredStatusHostIds = [target.hostId];
      harness.resolvedBindingHostIds = [target.hostId];
      clearHostDoorState(target.hostId);
      harness.membershipState = "ready";
      act(() => rendered.rerender());

      await waitFor(() =>
        expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull(),
      );
      expect(abandon).toHaveBeenCalledWith(target.hostId);
      expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
        {},
      );
      expect(rendered.result.current.hostId).toBeNull();
    } finally {
      useSettingsHostScopeStore.setState({ abandonHostEntry });
    }
  });

  it("keeps another pin when returning from a projected named entry", async () => {
    entryClient = makeClient();
    const previousHost = targetOption("projected-previous-pin", "remote");
    const target = targetOption("returning-projected-target", "remote");
    harness.hosts = [previousHost, target];
    harness.personalMembershipHostIds = [previousHost.hostId];
    useSettingsEnvironmentPickStore.setState({
      pick: PERSONAL_PICK,
      defaultPick: PERSONAL_PICK,
    });
    useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
      hostId: previousHost.hostId,
      name: previousHost.name,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const rendered = renderHook(() => useHostScope(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    act(() => carryViewedHostIntoSettingsScope(target.hostId));
    act(() =>
      noteHostDoorState({
        hostId: target.hostId,
        kind: "not-admitted",
        detail: { code: "UNAUTHORIZED", doorReason: "not_admitted" },
      }),
    );

    await waitFor(() =>
      expect(rendered.result.current.shownFromRow).toBe(true),
    );
    act(() => rendered.result.current.returnToActive());

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal,
    ).toEqual({
      hostId: previousHost.hostId,
      name: previousHost.name,
    });
    expect(rendered.result.current.hostId).toBe(previousHost.hostId);
  });

  it("does not project a refused named entry once its outcome resolves", async () => {
    entryClient = makeClient();
    const target = targetOption("resolved-refused-target", "remote");
    harness.hosts = [target];
    harness.answeredStatusHostIds = [target.hostId];
    harness.resolvedBindingHostIds = [target.hostId];
    harness.personalMembershipHostIds = [target.hostId];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const queryKey = queryKeys.hostMethod<
      HostRpcRegistry,
      "environment.status"
    >(target.hostId, "environment.status", {});
    queryClient.setQueryData(queryKey, environmentStatusFixture({}));
    const shownStates: boolean[] = [];
    const rendered = renderHook(
      () => {
        const scope = useHostScope();
        shownStates.push(scope.shownFromRow);
        return scope;
      },
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );

    act(() => {
      carryViewedHostIntoSettingsScope(target.hostId);
      noteHostDoorState({
        hostId: target.hostId,
        kind: "not-a-member",
        detail: { code: "FORBIDDEN", doorReason: "not_a_member" },
      });
    });

    await waitFor(() =>
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull(),
    );
    expect(shownStates).not.toContain(true);
    expect(rendered.result.current.hostId).toBe(target.hostId);
    expect(rendered.result.current.status).toBe("ready");
  });

  it("does not project a terminally refused target after main stops waiting on a failed entry", async () => {
    entryClient = makeClient();
    const target = targetOption("failed-entry-target", "remote");
    const { rendered } = requestEntry(target);
    harness.answeredStatusHostIds = [target.hostId];
    harness.resolvedBindingHostIds = [target.hostId];
    harness.membershipState = "failed";
    act(() => {
      noteHostDoorState({
        hostId: target.hostId,
        kind: "not-a-member",
        detail: { code: "FORBIDDEN", doorReason: "not_a_member" },
      });
      rendered.rerender();
    });

    await waitFor(() =>
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
        target.hostId,
      ),
    );
    expect(rendered.result.current.isLoading).toBe(false);
    expect(rendered.result.current.listsFailed).toBe(true);
    expect(rendered.result.current.shownFromRow).toBe(false);
  });

  it("keeps the serving computer out of the account row fallback when the Settings default resolves", () => {
    entryClient = makeClient();
    const target = {
      ...targetOption("resolved-default-target", "remote"),
      isActive: true,
    };
    harness.hosts = [target];
    harness.defaultPick = PERSONAL_PICK;
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: target.hostId,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: [target.hostId],
      pool: "disabled",
    });
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: UNRESOLVED_PICK,
      defaultHostId: null,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const queryKey = queryKeys.hostMethod<
      HostRpcRegistry,
      "environment.status"
    >(target.hostId, "environment.status", {});
    queryClient.setQueryData(queryKey, environmentStatusFixture({}));
    const shownStates: boolean[] = [];
    const rendered = renderHook(
      () => {
        const scope = useHostScope();
        shownStates.push(scope.shownFromRow);
        return scope;
      },
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
    act(() =>
      noteHostDoorState({
        hostId: target.hostId,
        kind: "not-a-member",
        detail: { code: "FORBIDDEN", doorReason: "not_a_member" },
      }),
    );

    expect(rendered.result.current.shownFromRow).toBe(false);
    expect(shownStates).not.toContain(true);
  });

  it("does not let a stale return abandon a newer request", async () => {
    entryClient = makeClient();
    const previousHost = targetOption("stale-return-previous", "remote");
    const target = targetOption("stale-return-target", "remote");
    harness.hosts = [previousHost, target];
    harness.personalMembershipHostIds = [previousHost.hostId];
    useSettingsEnvironmentPickStore.setState({
      pick: PERSONAL_PICK,
      defaultPick: PERSONAL_PICK,
    });
    useSettingsHostScopeStore.getState().selectHost(PERSONAL_PICK, {
      hostId: previousHost.hostId,
      name: previousHost.name,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const rendered = renderHook(() => useHostScope(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    act(() => carryViewedHostIntoSettingsScope(target.hostId));
    act(() =>
      noteHostDoorState({
        hostId: target.hostId,
        kind: "not-admitted",
        detail: { code: "UNAUTHORIZED", doorReason: "not_admitted" },
      }),
    );
    await waitFor(() =>
      expect(rendered.result.current.shownFromRow).toBe(true),
    );
    const staleReturn = rendered.result.current.returnToActive;

    act(() => {
      useSettingsHostScopeStore.getState().requestHost(target.hostId);
      staleReturn();
    });

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
  });

  it("completes an entry on the target's Local row", async () => {
    entryClient = makeClient();
    const target = targetOption("local-target", "local");
    const { rendered } = requestEntry(target);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    expect(rendered.result.current.isLoading).toBe(true);

    harness.localRows = [
      {
        kind: "local",
        hostId: target.hostId,
        name: "Local target",
        subtitle: "Settings on this computer only",
        verb: null,
        needsUpdate: false,
        defaultsToLocal: false,
      },
    ];
    harness.answeredStatusHostIds = [target.hostId];
    act(() => rendered.rerender());

    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "local-target",
      hostName: "Local target",
    });
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
      "local:local-target": { hostId: "local-target", name: "Local target" },
    });
  });

  it("completes a sandbox entry for its explicitly bound team", async () => {
    entryClient = makeClient();
    const target = targetOption("sandbox-target", "sandbox");
    harness.bindingHostId = target.hostId;
    harness.teamMembershipHostIds = [target.hostId];

    requestEntry(target);

    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "team-sandbox",
    });
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
      "team:team-sandbox": {
        hostId: "sandbox-target",
        name: "Name sandbox-target",
      },
    });
  });

  it("settles an awake stopped owner personal sandbox from ownSettingsHostIds onto Personal once membership is ready", async () => {
    entryClient = makeClient();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "owner-1", username: "owner" },
    });
    const hostId = "stopped-owner-sandbox";
    const summary = sandboxSummaryFixture({
      id: "sbx-stopped-owner",
      hostId,
      displayName: "Owner Stopped Sandbox",
      kind: "agent",
      state: "awake",
    });
    const baseSandbox = {
      state: "awake" as const,
      registryState: "awake" as const,
      frozen: false,
      summary: null,
      ownerKind: "user" as const,
      teamOwned: false,
    };
    const target = hostScopeOptionFixture({
      hostId,
      name: "Owner Stopped Sandbox",
      isLocalMachine: false,
      registered: true,
      item: {
        ...sandboxHostListItemFixture(hostId, "awake", false),
        owner: { kind: "user", id: "owner-1" },
      },
      sandbox: baseSandbox,
    });
    harness.ownSettingsHostIds = [hostId];
    harness.listLoading = true;
    harness.listsResolved = false;
    harness.membershipState = "loading";

    const { rendered } = requestEntry(target);

    // Holds pending while sandbox.list summary is unread and Personal membership is loading.
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(hostId);
    expect(rendered.result.current.hostId).toBeNull();
    expect(harness.membershipReads).toEqual([]);

    harness.hosts = [
      {
        ...target,
        sandbox: {
          ...baseSandbox,
          summary,
        },
      },
    ];
    harness.listLoading = false;
    harness.listsResolved = true;
    harness.membershipState = "failed";
    act(() => rendered.rerender());

    // Surfaces failed Personal membership handling once sandbox summary settles.
    expect(harness.membershipReads).toContain("personal");
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(hostId);
    expect(rendered.result.current.listsFailed).toBe(true);

    // Completes onto Personal once Personal membership is ready, even though membership omits the stopped sandbox.
    harness.membershipState = "ready";
    act(() => rendered.rerender());

    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
      personal: { hostId, name: "Owner Stopped Sandbox" },
    });
    expect(rendered.result.current.hostId).toBe(hostId);
  });

  it("abandons non-owner, burst, and ordinary-computer targets in ownSettingsHostIds without mistaking them for Personal", async () => {
    entryClient = makeClient();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "owner-1", username: "owner" },
    });

    const foreignSandbox = hostScopeOptionFixture({
      hostId: "foreign-stopped-sandbox",
      name: "Foreign Stopped Sandbox",
      isLocalMachine: false,
      registered: true,
      item: {
        ...sandboxHostListItemFixture(
          "foreign-stopped-sandbox",
          "awake",
          false,
        ),
        owner: { kind: "user", id: "someone-else" },
      },
      sandbox: {
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: sandboxSummaryFixture({
          hostId: "foreign-stopped-sandbox",
          kind: "agent",
          state: "awake",
        }),
        ownerKind: "user",
        teamOwned: false,
      },
    });
    const burstSandbox = hostScopeOptionFixture({
      hostId: "burst-stopped-sandbox",
      name: "Burst Stopped Sandbox",
      isLocalMachine: false,
      registered: true,
      item: {
        ...sandboxHostListItemFixture("burst-stopped-sandbox", "awake", false),
        owner: { kind: "user", id: "owner-1" },
      },
      sandbox: {
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: sandboxSummaryFixture({
          hostId: "burst-stopped-sandbox",
          kind: "agent",
          burst: true,
          state: "awake",
        }),
        ownerKind: "user",
        teamOwned: false,
      },
    });
    const unlistedLocalComputer = {
      ...targetOption("unlisted-local-computer", "remote"),
      isLocalMachine: false,
      registered: false,
    };

    for (const excluded of [
      foreignSandbox,
      burstSandbox,
      unlistedLocalComputer,
    ]) {
      harness.ownSettingsHostIds = [excluded.hostId];
      harness.personalMembershipHostIds = [excluded.hostId];
      harness.membershipReads = [];
      const { rendered } = requestEntry(excluded);
      await waitFor(() => {
        expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      });
      expect(harness.membershipReads).toEqual([]);
      expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual(
        {},
      );
      rendered.unmount();
      useSettingsHostScopeStore.getState().reset();
    }
  });

  it.each(["ownSettings", "unlistedImplicitPersonal"] as const)(
    "distinguishes loading from failed lists when sandbox summary is missing (%s) and preserves HostsPage retry",
    async (mode) => {
      entryClient = makeClient();
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "owner-1", username: "owner" },
      });
      const hostId = `missing-summary-${mode}`;
      const summary = sandboxSummaryFixture({
        id: `sbx-${mode}`,
        hostId,
        displayName: "Owner Stopped Sandbox",
        kind: "agent",
        state: "awake",
      });
      const baseSandbox = {
        state: "awake" as const,
        registryState: "awake" as const,
        frozen: false,
        summary: null,
        ownerKind: "user" as const,
        teamOwned: false,
      };
      const target = hostScopeOptionFixture({
        hostId,
        name: "Owner Stopped Sandbox",
        isLocalMachine: false,
        connectable: mode === "ownSettings",
        registered: true,
        item: {
          ...sandboxHostListItemFixture(hostId, "awake", false),
          owner: { kind: "user", id: "owner-1" },
        },
        sandbox: baseSandbox,
      });
      if (mode === "ownSettings") {
        harness.ownSettingsHostIds = [hostId];
      } else {
        harness.resolvedBindingHostIds = [hostId];
      }
      harness.listLoading = true;
      harness.listsResolved = false;
      harness.listsFailed = false;

      const { rendered } = requestEntry(target);

      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(hostId);
      expect(rendered.result.current.isLoading).toBe(true);
      expect(rendered.result.current.listsFailed).toBe(false);

      // Lists settle with an error while summary is still null: no longer loading,
      // pending entry is preserved for HostsPage retry rather than abandoned.
      harness.listLoading = false;
      harness.listsResolved = true;
      harness.listsFailed = true;
      act(() => rendered.rerender());

      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(hostId);
      expect(rendered.result.current.isLoading).toBe(false);
      expect(rendered.result.current.listsFailed).toBe(true);

      act(() => {
        rendered.result.current.retryLists();
      });
      expect(harness.retryListsCalls).toBe(1);

      harness.hosts = [
        {
          ...target,
          sandbox: {
            ...baseSandbox,
            summary,
          },
        },
      ];
      harness.listsFailed = false;
      act(() => rendered.rerender());

      await waitFor(() => {
        expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      });
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
        personal: { hostId, name: "Owner Stopped Sandbox" },
      });
    },
  );

  it("surfaces failed primary lists on HostsPage when the named target is missing from directory and retries lists once per press", async () => {
    entryClient = makeClient();
    const target = {
      ...targetOption("missing-until-retry", "remote"),
      isLocalMachine: false,
      connectable: false,
    };
    harness.hosts = [];
    harness.listLoading = true;
    harness.listsResolved = false;
    harness.listsFailed = false;
    useSettingsEnvironmentPickStore.setState({
      pick: PERSONAL_PICK,
      defaultPick: PERSONAL_PICK,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const rendered = renderHook(() => useHostScope(), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
    act(() => carryViewedHostIntoSettingsScope(target.hostId));
    rendered.rerender();

    expect(rendered.result.current.isLoading).toBe(true);
    expect(rendered.result.current.listsFailed).toBe(false);

    harness.listLoading = false;
    harness.listsResolved = true;
    harness.listsFailed = true;
    act(() => rendered.rerender());

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    expect(rendered.result.current.isLoading).toBe(false);
    expect(rendered.result.current.listsFailed).toBe(true);

    const view = render(
      <HostScopeGate scope={rendered.result.current} skeleton={null}>
        <div>Host panel</div>
      </HostScopeGate>,
    );
    expect(screen.getByText("Couldn't load your hosts")).toBeTruthy();
    fireEvent.click(screen.getByTestId("host-scope-retry-lists"));
    expect(harness.retryListsCalls).toBe(1);

    harness.hosts = [target];
    harness.listsFailed = false;
    harness.resolvedBindingHostIds = [target.hostId];
    harness.personalMembershipHostIds = [target.hostId];
    act(() => rendered.rerender());
    view.rerender(
      <HostScopeGate scope={rendered.result.current} skeleton={null}>
        <div>Host panel</div>
      </HostScopeGate>,
    );

    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(rendered.result.current.hostId).toBe(target.hostId);
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
      personal: { hostId: target.hostId, name: `Name ${target.hostId}` },
    });
  });

  it("holds an entry pending while its environment cannot be resolved", async () => {
    entryClient = makeClient();
    const target = targetOption("unresolved-target", "remote");
    harness.membershipState = "loading";

    const { rendered } = requestEntry(target);

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      "unresolved-target",
    );
    expect(rendered.result.current.hostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({});

    harness.bindingHostId = target.hostId;
    harness.teamMembershipHostIds = [target.hostId];
    harness.membershipState = "ready";
    harness.answeredStatusHostIds = [target.hostId];
    act(() => rendered.rerender());

    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(rendered.result.current.hostId).toBe("unresolved-target");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "team-sandbox",
    });
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({
      "team:team-sandbox": {
        hostId: "unresolved-target",
        name: "Name unresolved-target",
      },
    });
  });

  it("waits for a binding even when membership is ready", () => {
    entryClient = makeClient();
    const target = {
      ...targetOption("binding-in-flight", "remote"),
      isLocalMachine: false,
    };
    harness.answeredStatusHostIds = [target.hostId];
    const { rendered } = requestEntry(target);

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    expect(rendered.result.current.isLoading).toBe(true);
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({});
  });

  it("places a not-connectable computer under Personal", async () => {
    entryClient = makeClient();
    const target = targetOption("personal-computer", "remote");
    expect(await neverReadOfflineOutcome(target)).toEqual({
      hostId: target.hostId,
      pendingHostId: null,
      pick: PERSONAL_PICK,
      hostSelection: { hostId: target.hostId, name: `Name ${target.hostId}` },
      bindingHostIds: [target.hostId],
      retryAvailable: false,
    });
  });

  it.each([false, true])(
    "resolves a known-absent status method through the legacy entry path (read errored: %s)",
    async (errored) => {
      entryClient = makeClient();
      const target = targetOption("legacy-computer", "remote");
      const expected = await neverReadOfflineOutcome(target);
      harness.resolvedBindingHostIds = [];
      recordNegotiatedHostManifest(target.hostId, {
        "host.status": { major: 1, minor: 0 },
      });
      const { rendered, queryClient } = requestEntry(target);
      if (errored)
        await act(async () => {
          await queryClient
            .fetchQuery(
              queryOptions({
                queryKey: queryKeys.hostMethod<
                  HostRpcRegistry,
                  "environment.status"
                >(target.hostId, "environment.status", {}),
                queryFn: () => Promise.reject(new Error("method unavailable")),
              }),
            )
            .catch(() => undefined);
        });
      expect(rendered.result.current.retryEntryStatus).toBeNull();
      harness.resolvedBindingHostIds = [target.hostId];
      act(() => rendered.rerender());
      await waitFor(() =>
        expect(entryOutcome(rendered.result.current)).toEqual(expected),
      );
      render(
        <HostScopeGate scope={rendered.result.current} skeleton={null}>
          {null}
        </HostScopeGate>,
      );
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(screen.queryByText("Finding your hosts…")).toBeNull();
    },
  );

  it("releases an older computer to its needs-update row when its manifest answers", async () => {
    entryClient = makeClient();
    const target = targetOption("old-computer", "remote");
    const row = localPickerRow(target, null, false);
    if (row === null) throw new Error("missing legacy row");
    harness.localRows = [row];
    const expected = await neverReadOfflineOutcome(target);
    harness.localRows = [];
    const { rendered, queryClient } = requestEntry(target);
    await act(async () => {
      await queryClient
        .fetchQuery(
          queryOptions({
            queryKey: queryKeys.hostMethod<
              HostRpcRegistry,
              "environment.status"
            >(target.hostId, "environment.status", {}),
            queryFn: () => Promise.reject(new Error("method unavailable")),
          }),
        )
        .catch(() => undefined);
    });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    act(() => {
      harness.localRows = [row];
      recordNegotiatedHostManifest(target.hostId, {
        "host.status": { major: 1, minor: 0 },
      });
    });
    await waitFor(() =>
      expect(entryOutcome(rendered.result.current)).toEqual(expected),
    );
  });

  it("keeps an advertised status method pending after a failed read", async () => {
    entryClient = makeClient();
    const target = targetOption("advertised-status", "remote");
    recordNegotiatedHostManifest(target.hostId, {
      "environment.status": { major: 1, minor: 2 },
    });
    const { rendered, queryClient } = requestEntry(target);
    await act(async () => {
      await queryClient
        .fetchQuery(
          queryOptions({
            queryKey: queryKeys.hostMethod<
              HostRpcRegistry,
              "environment.status"
            >(target.hostId, "environment.status", {}),
            queryFn: () => Promise.reject(new Error("status unavailable")),
          }),
        )
        .catch(() => undefined);
    });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    expect(harness.bindingRequests).toEqual([]);
    expect(rendered.result.current.retryEntryStatus).not.toBeNull();
  });

  describe("a failed status read when the computer comes back", () => {
    /** The named computer's status read, failing with `error` until `answer` is set. */
    const TRANSPORT_LOST = new RetryableTransportError({
      replaySafetyFromKey: false,
      code: "RPC_ERROR",
      message: "The relay did not answer.",
      requestId: "req-returning",
      method: "environment.status",
      fatalDetails: null,
    });

    /**
     * The named computer's status read. Each read fails with `error`, or
     * waits on `reads.hold` when one is set, until `reads.answer` is set.
     */
    async function failedEntry(error: Error) {
      entryClient = makeClient();
      const target = targetOption("returning-computer", "remote");
      const authority = mountTestSelectionAuthority({
        hosts: [
          {
            hostId: target.hostId,
            kind: "remote",
            teamOwned: false,
            route: "relay",
          },
        ],
        readyComputers: [target.hostId],
      });
      recordNegotiatedHostManifest(target.hostId, {
        "environment.status": { major: 1, minor: 2 },
      });
      const { rendered, queryClient } = requestEntry(target);
      const reads = {
        count: 0,
        answer: null as EnvironmentStatusResponseV14 | null,
        hold: null as Promise<void> | null,
      };
      const read = (): Promise<EnvironmentStatusResponseV14> =>
        queryClient.fetchQuery(
          queryOptions({
            queryKey: queryKeys.hostMethod<
              HostRpcRegistry,
              "environment.status"
            >(target.hostId, "environment.status", {}),
            // Each read's outcome is decided when it is sent.
            queryFn: async () => {
              reads.count += 1;
              const { answer, hold } = reads;
              if (hold !== null) await hold;
              if (answer === null) throw error;
              return answer;
            },
            staleTime: 0,
          }),
        );
      await act(async () => {
        await read().catch(() => undefined);
      });
      expect(rendered.result.current.retryEntryStatus).not.toBeNull();
      reads.answer = environmentStatusFixture({});
      const reconnect = (): void => {
        act(() => {
          harness.hosts = [{ ...target, connectable: false }];
          rendered.rerender();
        });
        act(() => {
          harness.hosts = [target];
          rendered.rerender();
        });
      };
      return {
        rendered,
        reads,
        reconnect,
        read,
        hostId: target.hostId,
        authority,
      };
    }

    it("reads a connection-lost status again once when the connection recovers while the computer stays dialable", async () => {
      const entry = await failedEntry(TRANSPORT_LOST);
      act(() => {
        entry.authority.loseSession(entry.hostId);
      });
      expect(
        entry.authority
          .snapshot()
          .leases.find((lease) => lease.hostId === entry.hostId)?.status,
      ).toBe("connecting");

      act(() => {
        entry.authority.connectComputer(entry.hostId);
      });
      expect(
        entry.authority
          .snapshot()
          .leases.find((lease) => lease.hostId === entry.hostId)?.status,
      ).toBe("ready");

      await waitFor(() => expect(entry.reads.count).toBe(2));
      await waitFor(() =>
        expect(entry.rendered.result.current.retryEntryStatus).toBeNull(),
      );
    });

    it("reads again once when the lost read fails only after the connection recovered", async () => {
      const entry = await failedEntry(TRANSPORT_LOST);
      act(() => {
        entry.authority.loseSession(entry.hostId);
      });
      expect(
        entry.authority
          .snapshot()
          .leases.find((lease) => lease.hostId === entry.hostId)?.status,
      ).toBe("connecting");
      entry.reads.answer = null;
      let release: () => void = () => undefined;
      entry.reads.hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const hanging = entry.read().catch(() => undefined);

      act(() => {
        entry.authority.connectComputer(entry.hostId);
      });
      expect(
        entry.authority
          .snapshot()
          .leases.find((lease) => lease.hostId === entry.hostId)?.status,
      ).toBe("ready");
      entry.reads.hold = null;
      entry.reads.answer = environmentStatusFixture({});
      await act(async () => {
        release();
        await hanging;
      });

      await waitFor(() => expect(entry.reads.count).toBe(3));
      await waitFor(() =>
        expect(entry.rendered.result.current.retryEntryStatus).toBeNull(),
      );
    });

    it("reads a status lost to a relay host detach again once when the session re-attaches while the lease stays ready", async () => {
      sessionReadiness.driven = true;
      sessionReadiness.ready.add("returning-computer");
      const entry = await failedEntry(
        new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "Remote host is detached from the relay",
          requestId: "req-detached",
          method: "environment.status",
          fatalDetails: null,
        }),
      );
      const leaseStatus = (): string | undefined =>
        entry.authority
          .snapshot()
          .leases.find((lease) => lease.hostId === entry.hostId)?.status;

      act(() => sessionReadiness.set(entry.hostId, false));
      expect(leaseStatus()).toBe("ready");
      expect(entry.reads.count).toBe(1);

      act(() => sessionReadiness.set(entry.hostId, true));
      expect(leaseStatus()).toBe("ready");

      await waitFor(() => expect(entry.reads.count).toBe(2));
      await waitFor(() =>
        expect(entry.rendered.result.current.retryEntryStatus).toBeNull(),
      );
    });

    it("reads a connection-lost status again once, by itself, when the computer is back", async () => {
      const entry = await failedEntry(TRANSPORT_LOST);
      expect(entry.reads.count).toBe(1);

      entry.reconnect();

      await waitFor(() => expect(entry.reads.count).toBe(2));
      await waitFor(() =>
        expect(entry.rendered.result.current.retryEntryStatus).toBeNull(),
      );
      act(() => entry.rendered.rerender());
      expect(entry.reads.count).toBe(2);
    });

    it("leaves a refused status for Try again when the computer is back", async () => {
      const entry = await failedEntry(
        new HostRpcError({
          code: "UNAUTHORIZED",
          message: "refused",
          requestId: "req-refused",
          method: "environment.status",
          fatalDetails: null,
        }),
      );

      entry.reconnect();
      await act(async () => {
        await Promise.resolve();
      });

      expect(entry.reads.count).toBe(1);
      expect(entry.rendered.result.current.retryEntryStatus).not.toBeNull();
    });
  });

  it("redials the remote computer whose failed status read a person retries", async () => {
    entryClient = makeClient();
    const target = targetOption("retried-status", "remote");
    recordNegotiatedHostManifest(target.hostId, {
      "environment.status": { major: 1, minor: 2 },
    });
    const { rendered, queryClient } = requestEntry(target);
    await act(async () => {
      await queryClient
        .fetchQuery(
          queryOptions({
            queryKey: queryKeys.hostMethod<
              HostRpcRegistry,
              "environment.status"
            >(target.hostId, "environment.status", {}),
            queryFn: () => Promise.reject(new Error("status unavailable")),
          }),
        )
        .catch(() => undefined);
    });
    redialRemoteSessionsFor.mockClear();
    act(() => rendered.result.current.retryEntryStatus?.());
    expect(redialRemoteSessionsFor).toHaveBeenCalledExactlyOnceWith(
      target.hostId,
      "user-retry",
    );
  });

  it("holds a failed status entry in loading, retries its status, then completes Local", async () => {
    entryClient = makeClient();
    const target = targetOption("status-error-computer", "local");
    const { rendered, queryClient } = requestEntry(target);
    let statusReads = 0;
    const options = queryOptions({
      queryKey: queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
        target.hostId,
        "environment.status",
        {},
      ),
      queryFn: () => {
        statusReads += 1;
        if (statusReads === 1)
          return Promise.reject(new Error("status unavailable"));
        harness.answeredStatusHostIds = [target.hostId];
        harness.localRows = [
          {
            kind: "local",
            hostId: target.hostId,
            name: target.name,
            subtitle: "",
            verb: null,
            needsUpdate: false,
            defaultsToLocal: true,
          },
        ];
        return Promise.resolve(
          environmentStatusFixture({
            principal: null,
            planes: { records: "local", broker: "local", room: "local" },
          }),
        );
      },
    });
    const view = render(
      <HostScopeGate scope={rendered.result.current} skeleton={null}>
        {null}
      </HostScopeGate>,
    );
    expect(screen.getByText("Finding your hosts…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await act(async () => {
      await queryClient.fetchQuery(options).catch(() => undefined);
    });
    view.rerender(
      <HostScopeGate scope={rendered.result.current} skeleton={null}>
        {null}
      </HostScopeGate>,
    );
    expect(screen.getByText("Finding your hosts…")).toBeTruthy();
    expect(screen.queryByText("Couldn't load your hosts")).toBeNull();
    expect(harness.bindingRequests).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(statusReads).toBe(2);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: target.hostId,
      hostName: target.name,
    });
  });

  it.each(["local", "personal"])(
    "holds retained %s data throughout a deferred failed-status retry",
    async (kind) => {
      entryClient = makeClient();
      const target = targetOption("retained-status", "local");
      const { rendered, queryClient } = requestEntry(target);
      const retry = Promise.withResolvers<EnvironmentStatusResponseV14>();
      const oldStatus = environmentStatusFixture({});
      const queryKey = queryKeys.hostMethod<
        HostRpcRegistry,
        "environment.status"
      >(target.hostId, "environment.status", {});
      let reads = 0;
      await act(async () => {
        queryClient.setQueryData(queryKey, oldStatus);
        await queryClient
          .fetchQuery(
            queryOptions({
              queryKey,
              staleTime: 0,
              queryFn: () => {
                reads += 1;
                return reads === 1
                  ? Promise.reject(new Error("status unavailable"))
                  : retry.promise;
              },
            }),
          )
          .catch(() => undefined);
        harness.answeredStatusHostIds = [target.hostId];
        harness.localRows =
          kind === "local"
            ? [
                {
                  kind: "local",
                  hostId: target.hostId,
                  name: target.name,
                  subtitle: "",
                  verb: null,
                  needsUpdate: false,
                  defaultsToLocal: true,
                },
              ]
            : [];
      });
      expect(rendered.result.current.retryEntryStatus).not.toBeNull();
      act(() => rendered.result.current.retryEntryStatus?.());
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("fetching");
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
        target.hostId,
      );
      expect(harness.bindingRequests).toEqual([]);
      expect(rendered.result.current.retryEntryStatus).toBeNull();
      await act(async () => {
        retry.resolve(oldStatus);
        await retry.promise;
      });
      await waitFor(() => {
        if (kind === "local")
          expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
        else expect(harness.bindingRequests).toContain(target.hostId);
      });
      expect(reads).toBe(2);
    },
  );

  it.each([false, true])(
    "matches the never-read offline entry after route loss (retry active: %s)",
    async (retryActive) => {
      entryClient = makeClient();
      const target = targetOption("offline-computer", "remote");
      const expected = await neverReadOfflineOutcome(target);
      const { rendered, queryClient } = requestEntry(target);
      const retry = Promise.withResolvers<EnvironmentStatusResponseV14>();
      const queryKey = queryKeys.hostMethod<
        HostRpcRegistry,
        "environment.status"
      >(target.hostId, "environment.status", {});
      let reads = 0;
      await act(async () => {
        await queryClient
          .fetchQuery(
            queryOptions({
              queryKey,
              queryFn: () => {
                reads += 1;
                return reads === 1
                  ? Promise.reject(new Error("status unavailable"))
                  : retry.promise;
              },
            }),
          )
          .catch(() => undefined);
      });
      if (retryActive) {
        act(() => rendered.result.current.retryEntryStatus?.());
        expect(queryClient.getQueryState(queryKey)?.status).toBe("pending");
        expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe(
          "fetching",
        );
      }
      harness.hosts = [{ ...target, connectable: false }];
      act(() => rendered.rerender());
      await waitFor(() =>
        expect(entryOutcome(rendered.result.current)).toEqual(expected),
      );
      render(
        <HostScopeGate scope={rendered.result.current} skeleton={null}>
          {null}
        </HostScopeGate>,
      );
      expect(screen.queryByText("Finding your hosts…")).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      if (retryActive)
        await act(async () => {
          retry.resolve(environmentStatusFixture({}));
          await retry.promise;
        });
    },
  );

  it("drops the dead status retry while an offline entry resolves its binding", async () => {
    entryClient = makeClient();
    const target = targetOption("offline-binding", "remote");
    const expected = await neverReadOfflineOutcome(target);
    harness.resolvedBindingHostIds = [];
    const { rendered, queryClient } = requestEntry(target);
    await act(async () => {
      await queryClient
        .fetchQuery(
          queryOptions({
            queryKey: queryKeys.hostMethod<
              HostRpcRegistry,
              "environment.status"
            >(target.hostId, "environment.status", {}),
            queryFn: () => Promise.reject(new Error("status unavailable")),
          }),
        )
        .catch(() => undefined);
    });
    harness.hosts = [{ ...target, connectable: false }];
    act(() => rendered.rerender());
    const view = render(
      <HostScopeGate scope={rendered.result.current} skeleton={null}>
        {null}
      </HostScopeGate>,
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(harness.bindingRequests).toContain(target.hostId);
    harness.resolvedBindingHostIds = [target.hostId];
    act(() => rendered.rerender());
    await waitFor(() =>
      expect(entryOutcome(rendered.result.current)).toEqual(expected),
    );
    view.rerender(
      <HostScopeGate scope={rendered.result.current} skeleton={null}>
        {null}
      </HostScopeGate>,
    );
    expect(screen.queryByText("Finding your hosts…")).toBeNull();
  });

  it("abandons a resolved entry with no target in the ready host lists", async () => {
    entryClient = makeClient();
    const target = targetOption("missing-target", "remote");
    const { rendered } = requestEntry(target);
    harness.hosts = [];
    act(() => rendered.rerender());

    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(rendered.result.current.hostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
  });

  it("abandons when a resolved binding has no membership row and stops loading", async () => {
    entryClient = makeClient();
    const target = {
      ...targetOption("not-a-member", "remote"),
      isLocalMachine: false,
    };
    harness.answeredStatusHostIds = [target.hostId];
    harness.resolvedBindingHostIds = [target.hostId];
    const { rendered } = requestEntry(target);

    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(rendered.result.current.isLoading).toBe(false);
    expect(useSettingsHostScopeStore.getState().hostByEnvironment).toEqual({});
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
  });

  it.each([
    ["loading", true, false, false],
    ["failed", false, true, true],
    ["not started", false, false, false],
  ])(
    "keeps the entry pending while host lists are %s",
    (_label, loading, resolved, failed) => {
      entryClient = makeClient();
      const target = targetOption("uncertain-host-lists", "remote");
      const { rendered } = requestEntry(target);
      harness.hosts = [];
      harness.listLoading = loading;
      harness.listsResolved = resolved;
      harness.listsFailed = failed;
      act(() => rendered.rerender());

      expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
        target.hostId,
      );
      expect(rendered.result.current.hostId).toBeNull();
    },
  );
});

describe("Settings entry host resolution after a later pick in the sidebar", () => {
  it("pending host entry then a later sidebar pick: keeps the pick made while the entry waited", async () => {
    entryClient = makeClient();
    const target = targetOption("local-target", "local");
    const spare = targetOption("spare", "local");
    const localRow = (host: HostScopeOption): LocalPickerRow => ({
      kind: "local",
      hostId: host.hostId,
      name: host.name,
      subtitle: "Settings on this computer only",
      verb: null,
      needsUpdate: false,
      defaultsToLocal: false,
    });
    harness.localRows = [localRow(spare)];
    const { rendered, queryClient } = requestEntry(target);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );
    render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentsPage />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("environments-row-local-spare"));
    fireEvent.click(screen.getByTestId("environments-open-settings"));
    const sparePick = {
      kind: "local",
      hostId: "spare",
      hostName: spare.name,
    };
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(sparePick);

    harness.localRows = [localRow(spare), localRow(target)];
    harness.answeredStatusHostIds = [target.hostId];
    act(() => rendered.rerender());

    await waitFor(() => {
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(sparePick);
  });
});

describe("Settings entry host resolution after a later pick of the same configuration", () => {
  it("leaves the page's computer alone when a named entry resolves after a later pick", async () => {
    entryClient = makeClient();
    const target = targetOption("late-entry", "remote");
    harness.membershipState = "loading";
    harness.resolvedBindingHostIds = [target.hostId];
    harness.personalMembershipHostIds = [target.hostId];
    const { rendered } = requestEntry({ ...target, connectable: false });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    });
    harness.membershipState = "ready";
    act(() => rendered.rerender());

    await waitFor(() =>
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull(),
    );
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal,
    ).toBeUndefined();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
  });

  it("retires an entry whose answer never comes as soon as the person picks", () => {
    entryClient = makeClient();
    const target = targetOption("hung-entry", "remote");
    harness.membershipState = "loading";
    harness.resolvedBindingHostIds = [target.hostId];
    harness.personalMembershipHostIds = [target.hostId];
    requestEntry({ ...target, connectable: false });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      target.hostId,
    );

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
    });

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });
});
