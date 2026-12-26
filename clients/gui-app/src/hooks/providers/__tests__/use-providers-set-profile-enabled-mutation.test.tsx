import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  QueryClientProvider,
  QueryObserver,
  type QueryClient,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ProfileRecordEnablementResult } from "@traycer-clients/shared/host-client/provider-profile-enablement";
import {
  HostRpcError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  type ProviderCliState,
  type ProviderProfile,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import { useProfileEligibilityGate } from "@/components/chat/composer/use-profile-eligibility-gate";
import {
  useProviderProfileEnablementPending,
  useProvidersSetProfileEnabledForClient,
} from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import { useAccountProfileSetEnabledForClient } from "@/hooks/providers/use-account-profile-set-enabled";

const auth = vi.hoisted(() => ({
  environmentCloud: () => ({ onOriginSignIn: () => true }),
  setProfileRecordEnabled:
    vi.fn<
      (
        environmentId: string,
        harnessId: string,
        request: { readonly profileId: string; readonly enabled: boolean },
        callerSignal: AbortSignal | null,
      ) => Promise<ProfileRecordEnablementResult>
    >(),
}));

/** The window around the surface: its bound computer and the app's active one. */
const surroundings = vi.hoisted(() => ({
  binding: null as {
    readonly hostClient: HostClient<HostRpcRegistry>;
    readonly hostId: string;
  } | null,
  activeHostId: null as string | null,
}));

// The gate's Enable profile writes a shared account's record through the
// person's session.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth, ...surroundings.binding }),
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => surroundings.activeHostId,
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string) => findTestHost(hostId),
}));

const HOST_A: HostDirectoryEntry = {
  hostId: "host-A",
  label: "Host A",
  kind: "local",
  websocketUrl: "ws://host-a.invalid",
  version: "test",
  transportDialability: "dialable",
};

const HOST_B: HostDirectoryEntry = {
  ...HOST_A,
  hostId: "host-B",
  label: "Host B",
};

const HOST_C: HostDirectoryEntry = {
  ...HOST_A,
  hostId: "host-C",
  label: "Host C",
};

function findTestHost(hostId: string): HostDirectoryEntry | null {
  if (hostId === HOST_A.hostId) return HOST_A;
  if (hostId === HOST_B.hostId) return HOST_B;
  if (hostId === HOST_C.hostId) return HOST_C;
  return null;
}

function profile(enabled: boolean): ProviderProfile {
  return {
    profileId: "work",
    kind: "managed",
    authType: "oauth",
    label: "Work",
    enabled,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: {
      email: "work@example.test",
      tier: "Pro",
      accountUuid: "account-work",
    },
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
  };
}

function providerState(enabled: boolean): ProviderCliState {
  return {
    providerId: "claude-code",
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    profiles: [profile(enabled)],
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
  };
}

function providersList(enabled: boolean): ProvidersListResponse {
  return { providers: [providerState(enabled)], native: null };
}

/** The same list, its profile a shared account's record. */
function recordProvidersList(enabled: boolean): ProvidersListResponse {
  const current = providersList(enabled);
  return {
    ...current,
    profileRecordsEnvironmentId: "record-environment",
    providers: current.providers.map((provider) => ({
      ...provider,
      profiles: provider.profiles.map((candidate) => ({
        ...candidate,
        aliases: [],
        environmentProfileId: candidate.profileId,
      })),
    })),
  };
}

function providersListWithPersonalProfile(
  enabled: boolean,
): ProvidersListResponse {
  const current = providersList(enabled);
  return {
    ...current,
    providers: current.providers.map((provider) => ({
      ...provider,
      profiles: [
        ...provider.profiles,
        { ...profile(false), profileId: "personal", label: "Personal" },
      ],
    })),
  };
}

type ProjectedProvidersList = ProvidersListResponse & {
  readonly futureKey: string;
};

function projectedProvidersList(enabled: boolean): ProjectedProvidersList {
  const base = providersListWithPersonalProfile(enabled);
  return {
    ...base,
    offersSignIns: true,
    removedProfiles: [
      {
        providerId: "claude-code",
        profileId: "removed-work",
        aliases: ["old-work"],
      },
    ],
    futureKey: "kept",
    providers: base.providers.map((provider) => ({
      ...provider,
      profiles: provider.profiles.map((candidate) =>
        candidate.profileId === "work"
          ? {
              ...candidate,
              aliases: ["legacy-work"],
              otherNames: ["Claude account"],
              personNotice: "waiting",
            }
          : candidate,
      ),
    })),
  };
}

function withProfileEnabled(
  answer: ProjectedProvidersList,
  profileId: string,
  enabled: boolean,
): ProjectedProvidersList {
  return {
    ...answer,
    providers: answer.providers.map((provider) => ({
      ...provider,
      profiles: provider.profiles.map((candidate) =>
        candidate.profileId === profileId
          ? { ...candidate, enabled }
          : candidate,
      ),
    })),
  };
}

function profileEnabled(
  response: ProvidersListResponse | undefined,
  profileId: string,
): boolean | undefined {
  return response?.providers
    .flatMap((provider) => provider.profiles)
    .find((candidate) => candidate.profileId === profileId)?.enabled;
}

function wrapperFor(queryClient: QueryClient) {
  return (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

describe("useProvidersSetProfileEnabledForClient host-scoped mutation", () => {
  afterEach(() => {
    cleanup();
    surroundings.binding = null;
    surroundings.activeHostId = null;
  });

  it("optimistically updates and rolls back only the captured host's exact list key while pending is shared", async () => {
    const queryClient = createAppQueryClient();
    let rejectRequest: (error: Error) => void = () => undefined;
    const pendingRequest = new Promise<{
      profileId: string;
      enabled: boolean;
    }>((_resolve, reject) => {
      rejectRequest = (error) => reject(error);
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-profile-enabled",
        handlers: {
          "providers.setProfileEnabled": () => pendingRequest,
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-profile-enabled",
      }),
    );
    const clientA = spine.createRequester(HOST_A);
    const wrapper = wrapperFor(queryClient);
    const exactA = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_A.hostId,
      "providers.list",
      { native: null },
    );
    const otherA = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_A.hostId,
      "providers.list",
      { native: null, forceAuthRefresh: true },
    );
    const exactB = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_B.hostId,
      "providers.list",
      { native: null },
    );
    const snapshotA = providersListWithPersonalProfile(false);
    const snapshotB = providersListWithPersonalProfile(false);
    const otherSnapshotA = providersListWithPersonalProfile(false);
    queryClient.setQueryData(exactA, snapshotA);
    queryClient.setQueryData(otherA, otherSnapshotA);
    queryClient.setQueryData(exactB, snapshotB);

    const mutation = renderHook(
      () =>
        useProvidersSetProfileEnabledForClient(
          clientA,
          "claude-code",
          undefined,
        ),
      { wrapper },
    );
    const pending = renderHook(
      () => useProviderProfileEnablementPending(clientA, "claude-code"),
      { wrapper },
    );

    act(() => {
      mutation.result.current.mutate({
        providerId: "claude-code",
        profileId: "work",
        enabled: true,
      });
    });

    await waitFor(() => expect(pending.result.current("work")).toBe(true));
    expect(pending.result.current("personal")).toBe(false);
    expect(queryClient.getQueryData(exactA)).toEqual(
      providersListWithPersonalProfile(true),
    );
    expect(queryClient.getQueryData(otherA)).toEqual(otherSnapshotA);
    expect(queryClient.getQueryData(exactB)).toEqual(snapshotB);

    act(() => rejectRequest(new Error("profile write rejected")));

    await waitFor(() => expect(mutation.result.current.isError).toBe(true));
    expect(queryClient.getQueryData(exactA)).toEqual(snapshotA);
    expect(queryClient.getQueryData(otherA)).toEqual(otherSnapshotA);
    expect(queryClient.getQueryData(exactB)).toEqual(snapshotB);
    await waitFor(() => {
      expect(pending.result.current("work")).toBe(false);
      expect(pending.result.current("personal")).toBe(false);
    });
  });

  it("keeps the list envelope and projected profile fields through optimistic enable and rollback", async () => {
    const queryClient = createAppQueryClient();
    let rejectRequest: (error: Error) => void = () => undefined;
    const pendingRequest = new Promise<{
      profileId: string;
      enabled: boolean;
    }>((_resolve, reject) => {
      rejectRequest = (error) => reject(error);
    });
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-profile-enabled-preservation",
      handlers: {
        "providers.setProfileEnabled": () => pendingRequest,
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-profile-enabled-preservation",
      }),
    );
    const client = spine.createRequester(HOST_A);
    const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_A.hostId,
      "providers.list",
      { native: null },
    );
    const snapshot = projectedProvidersList(false);
    queryClient.setQueryData(listKey, snapshot);
    const mutation = renderHook(
      () =>
        useProvidersSetProfileEnabledForClient(
          client,
          "claude-code",
          undefined,
        ),
      { wrapper: wrapperFor(queryClient) },
    );

    act(() => {
      mutation.result.current.mutate({
        providerId: "claude-code",
        profileId: "work",
        enabled: true,
      });
    });

    await waitFor(() => {
      expect(queryClient.getQueryData(listKey)).toEqual(
        withProfileEnabled(snapshot, "work", true),
      );
    });
    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.setProfileEnabled",
        ),
      ).toHaveLength(1);
    });
    act(() => rejectRequest(new Error("profile write rejected")));
    await waitFor(() => expect(mutation.result.current.isError).toBe(true));
    expect(queryClient.getQueryData(listKey)).toEqual(snapshot);
    expect(
      messenger.calls.filter(
        (call) => call.method === "providers.setProfileEnabled",
      ),
    ).toHaveLength(1);
    expect(messenger.calls.map((call) => call.method)).toEqual([
      "providers.setProfileEnabled",
    ]);
  });

  it("keeps an optimistic profile value and list error until the invalidation refetch succeeds", async () => {
    const queryClient = createAppQueryClient();
    let rejectRequest: (error: Error) => void = () => undefined;
    const pendingRequest = new Promise<{
      profileId: string;
      enabled: boolean;
    }>((_resolve, reject) => {
      rejectRequest = (error) => reject(error);
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-profile-enabled-list-error",
        handlers: {
          "providers.setProfileEnabled": () => pendingRequest,
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-profile-enabled-list-error",
      }),
    );
    const client = spine.createRequester(HOST_A);
    const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_A.hostId,
      "providers.list",
      { native: null },
    );
    const snapshot = projectedProvidersList(false);
    const refreshedList: ProjectedProvidersList = {
      ...projectedProvidersList(false),
      offersSignIns: false,
    };
    let listReads = 0;
    let releaseRefetch!: (response: ProvidersListResponse) => void;
    const heldRefetch = new Promise<ProvidersListResponse>((resolve) => {
      releaseRefetch = resolve;
    });
    queryClient.setQueryData(listKey, snapshot);
    const observer = new QueryObserver(queryClient, {
      queryKey: listKey,
      queryFn: () => {
        listReads += 1;
        if (listReads === 1) {
          throw new HostRpcError({
            code: "RPC_ERROR",
            message: "providers.list failed",
            requestId: "req-profile-enabled-list-error",
            method: "providers.list",
            fatalDetails: null,
          });
        }
        return heldRefetch;
      },
      staleTime: Infinity,
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      const mutation = renderHook(
        () =>
          useProvidersSetProfileEnabledForClient(
            client,
            "claude-code",
            undefined,
          ),
        { wrapper: wrapperFor(queryClient) },
      );

      act(() => {
        mutation.result.current.mutate({
          providerId: "claude-code",
          profileId: "work",
          enabled: true,
        });
      });
      await waitFor(() => {
        expect(queryClient.getQueryData(listKey)).toEqual(
          withProfileEnabled(snapshot, "work", true),
        );
      });

      await act(async () => {
        await observer.refetch();
      });
      expect(queryClient.getQueryState(listKey)?.status).toBe("error");
      const retainedOptimisticList = withProfileEnabled(snapshot, "work", true);
      expect(queryClient.getQueryData(listKey)).toEqual(retainedOptimisticList);

      act(() => rejectRequest(new Error("profile write rejected")));
      await waitFor(() => expect(listReads).toBe(2));
      await waitFor(() => {
        expect(queryClient.getQueryState(listKey)?.fetchStatus).toBe(
          "fetching",
        );
      });
      expect(queryClient.getQueryState(listKey)?.status).toBe("error");
      expect(queryClient.getQueryData(listKey)).toEqual(snapshot);
      expect(profileEnabled(queryClient.getQueryData(listKey), "work")).toBe(
        false,
      );

      releaseRefetch(refreshedList);
      await waitFor(() => expect(mutation.result.current.isError).toBe(true));
      expect(queryClient.getQueryState(listKey)?.status).toBe("success");
      expect(queryClient.getQueryData(listKey)).toEqual(refreshedList);
      expect(listReads).toBe(2);
    } finally {
      unsubscribe();
      releaseRefetch(refreshedList);
    }
  });

  it("rolls back only the failed profile across overlapping optimistic enables", async () => {
    const queryClient = createAppQueryClient();
    let rejectA: (error: Error) => void = () => undefined;
    let rejectB: (error: Error) => void = () => undefined;
    const pendingA = new Promise<{
      profileId: string;
      enabled: boolean;
    }>((_resolve, reject) => {
      rejectA = reject;
    });
    const pendingB = new Promise<{
      profileId: string;
      enabled: boolean;
    }>((_resolve, reject) => {
      rejectB = reject;
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-profile-enabled-overlap",
        handlers: {
          "providers.setProfileEnabled": (variables) => {
            if (variables.profileId === "work") return pendingA;
            return pendingB;
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-profile-enabled-overlap",
      }),
    );
    const clientA = spine.createRequester(HOST_A);
    const wrapper = wrapperFor(queryClient);
    const exactA = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_A.hostId,
      "providers.list",
      { native: null },
    );
    const reportUpdatedAt = 1000;
    queryClient.setQueryData(exactA, providersListWithPersonalProfile(false), {
      updatedAt: reportUpdatedAt,
    });

    const mutation = renderHook(
      () =>
        useProvidersSetProfileEnabledForClient(
          clientA,
          "claude-code",
          undefined,
        ),
      { wrapper },
    );
    const pending = renderHook(
      () => useProviderProfileEnablementPending(clientA, "claude-code"),
      { wrapper },
    );

    act(() => {
      mutation.result.current.mutate({
        providerId: "claude-code",
        profileId: "work",
        enabled: true,
      });
    });
    await waitFor(() => expect(pending.result.current("work")).toBe(true));
    expect(profileEnabled(queryClient.getQueryData(exactA), "work")).toBe(true);
    expect(queryClient.getQueryState(exactA)?.dataUpdatedAt).toBe(
      reportUpdatedAt,
    );

    act(() => {
      mutation.result.current.mutate({
        providerId: "claude-code",
        profileId: "personal",
        enabled: true,
      });
    });
    await waitFor(() => expect(pending.result.current("personal")).toBe(true));
    expect(profileEnabled(queryClient.getQueryData(exactA), "work")).toBe(true);
    expect(profileEnabled(queryClient.getQueryData(exactA), "personal")).toBe(
      true,
    );

    act(() => rejectA(new Error("profile A write rejected")));
    await waitFor(() => expect(pending.result.current("work")).toBe(false));

    // The captured-host refetch confirms A is still disabled while B's
    // optimistic write remains pending.
    queryClient.setQueryData<ProvidersListResponse>(exactA, (current) => {
      if (current === undefined) return current;
      return {
        ...current,
        providers: current.providers.map((provider) => ({
          ...provider,
          profiles: provider.profiles.map((profile) =>
            profile.profileId === "work"
              ? { ...profile, enabled: false }
              : profile,
          ),
        })),
      };
    });
    expect(profileEnabled(queryClient.getQueryData(exactA), "work")).toBe(
      false,
    );
    expect(profileEnabled(queryClient.getQueryData(exactA), "personal")).toBe(
      true,
    );

    act(() => rejectB(new Error("profile B write rejected")));
    await waitFor(() => expect(pending.result.current("personal")).toBe(false));

    // B's rollback must not replay its snapshot of A's speculative enable;
    // the disabled row remains closed to selection/send gates.
    expect(profileEnabled(queryClient.getQueryData(exactA), "work")).toBe(
      false,
    );
    expect(profileEnabled(queryClient.getQueryData(exactA), "personal")).toBe(
      false,
    );
  });

  it("keeps an enabled profile unavailable through its real gate until the enable settles", async () => {
    const queryClient = createAppQueryClient();
    let resolveEnable: (value: {
      profileId: string;
      enabled: boolean;
    }) => void = () => undefined;
    const pendingEnable = new Promise<{
      profileId: string;
      enabled: boolean;
    }>((resolve) => {
      resolveEnable = resolve;
    });
    let serverEnabled = false;
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-profile-enable-gate",
        handlers: {
          "providers.list": () => providersList(serverEnabled),
          "providers.setProfileEnabled": () => pendingEnable,
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-profile-enable-gate",
      }),
    );
    const clientA = spine.createRequester(HOST_A);
    const exactA = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_A.hostId,
      "providers.list",
      { native: null },
    );
    queryClient.setQueryData(exactA, providersList(false));

    const gate = renderHook(
      () => useProfileEligibilityGate(clientA, "claude", "work", true),
      { wrapper: wrapperFor(queryClient) },
    );
    expect(gate.result.current.disabled).toBe(true);

    act(() => gate.result.current.enableProfile());
    await waitFor(() => {
      expect(gate.result.current.enablePending).toBe(true);
      expect(gate.result.current.disabled).toBe(true);
    });

    serverEnabled = true;
    act(() => resolveEnable({ profileId: "work", enabled: true }));
    await waitFor(() => {
      expect(gate.result.current.enablePending).toBe(false);
      expect(gate.result.current.disabled).toBe(false);
    });
  });

  it("keeps an enabled shared profile unavailable through its real gate until its record write settles", async () => {
    const queryClient = createAppQueryClient();
    let resolveRecord: (value: ProfileRecordEnablementResult) => void = () =>
      undefined;
    const warning = vi.spyOn(toast, "warning");
    auth.setProfileRecordEnabled.mockReset();
    auth.setProfileRecordEnabled.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRecord = resolve;
        }),
    );
    let computerEnabled = false;
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-record-enable-gate",
      handlers: {
        "providers.list": () => recordProvidersList(computerEnabled),
        "environment.readNow": () => {
          computerEnabled = true;
          return { applied: true };
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-record-enable-gate",
      }),
    );
    const clientA = spine.createRequester(HOST_A);
    queryClient.setQueryData(
      hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        HOST_A.hostId,
        "providers.list",
        { native: null },
      ),
      recordProvidersList(false),
    );

    const gate = renderHook(
      () => useProfileEligibilityGate(clientA, "claude", "work", true),
      { wrapper: wrapperFor(queryClient) },
    );
    expect(gate.result.current.disabled).toBe(true);

    act(() => gate.result.current.enableProfile());
    await waitFor(() => {
      expect(gate.result.current.enablePending).toBe(true);
      expect(gate.result.current.disabled).toBe(true);
    });
    expect(auth.setProfileRecordEnabled).toHaveBeenCalledTimes(1);

    act(() => resolveRecord({ kind: "ok" }));
    await waitFor(() => {
      expect(gate.result.current.enablePending).toBe(false);
      expect(gate.result.current.disabled).toBe(false);
    });
    expect(
      messenger.calls
        .filter((call) => call.method === "environment.readNow")
        .map((call) => [call.authority.endpoint.hostId, call.params]),
    ).toEqual([[HOST_A.hostId, { environmentId: "record-environment" }]]);
    expect(warning).not.toHaveBeenCalled();
    warning.mockRestore();
  });

  it("names the computer that has not picked up the saved record", async () => {
    const queryClient = createAppQueryClient();
    const warning = vi.spyOn(toast, "warning");
    auth.setProfileRecordEnabled.mockReset();
    auth.setProfileRecordEnabled.mockResolvedValue({ kind: "ok" });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-record-enable-behind",
        handlers: {
          "providers.list": () => recordProvidersList(false),
          "environment.readNow": () => ({ applied: false }),
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-record-enable-behind",
      }),
    );
    const clientA = spine.createRequester(HOST_A);
    queryClient.setQueryData(
      hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        HOST_A.hostId,
        "providers.list",
        { native: null },
      ),
      recordProvidersList(false),
    );
    const gate = renderHook(
      () => useProfileEligibilityGate(clientA, "claude", "work", true),
      { wrapper: wrapperFor(queryClient) },
    );

    act(() => gate.result.current.enableProfile());

    await waitFor(() =>
      expect(warning).toHaveBeenCalledExactlyOnceWith(
        "Saved. Host A hasn't picked up the change yet.",
        { id: `save-not-picked-up:${HOST_A.hostId}` },
      ),
    );
    warning.mockRestore();
  });

  it("gives the lines of two switches one failed read answered the same toast id", async () => {
    const queryClient = createAppQueryClient();
    const warning = vi.spyOn(toast, "warning");
    auth.setProfileRecordEnabled.mockReset();
    auth.setProfileRecordEnabled.mockResolvedValue({ kind: "ok" });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-record-enable-two",
        handlers: {
          "environment.readNow": () => ({ applied: false }),
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-record-enable-two",
      }),
    );
    const clientA = spine.createRequester(HOST_A);
    const listed = recordProvidersList(false).providers[0].profiles[0];
    const profiles = ["work", "home"].map((profileId) => ({
      ...listed,
      profileId,
      environmentProfileId: profileId,
    }));
    const switches = renderHook(
      () =>
        useAccountProfileSetEnabledForClient(clientA, "claude-code", {
          profiles,
          environmentId: "record-environment",
        }),
      { wrapper: wrapperFor(queryClient) },
    );

    act(() => {
      for (const { profileId } of profiles)
        switches.result.current.mutate({
          providerId: "claude-code",
          profileId,
          enabled: true,
        });
    });

    const line = [
      "Saved. Host A hasn't picked up the change yet.",
      { id: `save-not-picked-up:${HOST_A.hostId}` },
    ];
    await waitFor(() => expect(warning.mock.calls).toEqual([line, line]));
    warning.mockRestore();
  });

  it("hands a composer's record Enable to its computer and the active one, and reports on the composer's", async () => {
    const queryClient = createAppQueryClient();
    const warning = vi.spyOn(toast, "warning");
    auth.setProfileRecordEnabled.mockReset();
    auth.setProfileRecordEnabled.mockResolvedValue({ kind: "ok" });
    const messenger: MockHostMessenger<HostRpcRegistry> =
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-record-enable-composer",
        handlers: {
          "providers.list": () => recordProvidersList(false),
          // Only the composer's computer is behind. The messenger records a
          // call just before it runs the handler.
          "environment.readNow": () => ({
            applied:
              messenger.calls[messenger.calls.length - 1].authority.endpoint
                .hostId !== HOST_B.hostId,
          }),
        },
      });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-record-enable-composer",
      }),
    );
    const clientB = spine.createRequester(HOST_B);
    surroundings.binding = {
      hostClient: spine.createRequester(HOST_C),
      hostId: HOST_C.hostId,
    };
    surroundings.activeHostId = HOST_A.hostId;
    queryClient.setQueryData(
      hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        HOST_B.hostId,
        "providers.list",
        { native: null },
      ),
      recordProvidersList(false),
    );
    const gate = renderHook(
      () => useProfileEligibilityGate(clientB, "claude", "work", true),
      { wrapper: wrapperFor(queryClient) },
    );

    act(() => gate.result.current.enableProfile());

    await waitFor(() =>
      expect(warning).toHaveBeenCalledExactlyOnceWith(
        "Saved. Host B hasn't picked up the change yet.",
        { id: `save-not-picked-up:${HOST_B.hostId}` },
      ),
    );
    expect(
      messenger.calls
        .filter((call) => call.method === "environment.readNow")
        .map((call) => [call.authority.endpoint.hostId, call.params])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      [HOST_A.hostId, { environmentId: "record-environment" }],
      [HOST_B.hostId, { environmentId: "record-environment" }],
    ]);
    warning.mockRestore();
  });

  it("keeps reused variables pending under each host key across a requester change", async () => {
    const queryClient = createAppQueryClient();
    let resolveA: (value: {
      profileId: string;
      enabled: boolean;
    }) => void = () => undefined;
    let resolveB: (value: {
      profileId: string;
      enabled: boolean;
    }) => void = () => undefined;
    const writeA = new Promise<{ profileId: string; enabled: boolean }>(
      (resolve) => {
        resolveA = resolve;
      },
    );
    const writeB = new Promise<{ profileId: string; enabled: boolean }>(
      (resolve) => {
        resolveB = resolve;
      },
    );
    let sent = 0;
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-profile-enable-host-${String(sent + 1)}`,
      handlers: {
        "providers.setProfileEnabled": () => {
          sent += 1;
          return sent === 1 ? writeA : writeB;
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: findTestHost,
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "tok-profile-enable-host-switch",
      }),
    );
    const clientA = spine.createRequester(HOST_A);
    const clientB = spine.createRequester(HOST_B);
    const exactA = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_A.hostId,
      "providers.list",
      { native: null },
    );
    const exactB = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_B.hostId,
      "providers.list",
      { native: null },
    );
    queryClient.setQueryData(exactA, providersList(false));
    queryClient.setQueryData(exactB, providersList(false));
    const wrapper = wrapperFor(queryClient);
    const mutation = renderHook(
      ({ client }: { readonly client: HostClient<HostRpcRegistry> }) =>
        useProvidersSetProfileEnabledForClient(
          client,
          "claude-code",
          undefined,
        ),
      { initialProps: { client: clientA }, wrapper },
    );
    const pendingA = renderHook(
      () => useProviderProfileEnablementPending(clientA, "claude-code"),
      { wrapper },
    );
    const pendingB = renderHook(
      () => useProviderProfileEnablementPending(clientB, "claude-code"),
      { wrapper },
    );
    const reusedRequest: RequestOfMethod<
      HostRpcRegistry,
      "providers.setProfileEnabled"
    > = {
      providerId: "claude-code",
      profileId: "work",
      enabled: true,
    };

    act(() => mutation.result.current.mutate(reusedRequest));
    await waitFor(() => expect(pendingA.result.current("work")).toBe(true));

    mutation.rerender({ client: clientB });
    act(() => mutation.result.current.mutate(reusedRequest));
    await waitFor(() => expect(pendingB.result.current("work")).toBe(true));
    expect(pendingA.result.current("work")).toBe(true);
    expect(
      messenger.calls.map((call) => call.authority.endpoint.hostId),
    ).toEqual([HOST_A.hostId, HOST_B.hostId]);

    act(() => resolveA({ profileId: "work", enabled: true }));
    await waitFor(() => expect(pendingA.result.current("work")).toBe(false));
    expect(pendingB.result.current("work")).toBe(true);

    act(() => resolveB({ profileId: "work", enabled: true }));
    await waitFor(() => expect(pendingB.result.current("work")).toBe(false));
  });
});
