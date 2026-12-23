import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ProfileRecordClient } from "@traycer-clients/shared/host-client/profile-record-actions";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createTestSignIn } from "@/hooks/environment/__tests__/test-sign-in";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys";
import { createAppQueryClient } from "@/lib/query-client";
import { useNameProfileRecordForClient } from "@/hooks/providers/use-name-profile-record-mutation";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";

const auth = vi.hoisted(() => ({
  environmentCloud: (): EnvironmentCloud => {
    throw new Error("the test sign-in is not set");
  },
  nameProfileRecord: vi.fn<ProfileRecordClient["nameProfileRecord"]>(),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => auth,
}));

const HOST_A: HostDirectoryEntry = {
  hostId: "host-A",
  label: "Host A",
  kind: "local",
  websocketUrl: "ws://host-a.invalid",
  version: "test",
  transportDialability: "dialable",
};

/** A list holding one shared account's record, under the computer's name for it. */
function recordProvidersList(label: string): ProvidersListResponse {
  return {
    native: null,
    profileRecordsEnvironmentId: "record-environment",
    providers: [
      {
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
        nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
        managedInstallState: null,
        versionVisibility: null,
        advisory: null,
        profiles: [
          {
            profileId: "work",
            environmentProfileId: "work",
            aliases: [],
            kind: "managed",
            authType: "oauth",
            label,
            enabled: true,
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: { email: null, tier: null, accountUuid: null },
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            ambientDriftNotice: null,
            accentColor: null,
          },
        ],
      },
    ],
  };
}

function wrapperFor(queryClient: QueryClient) {
  return (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

/** The rename hook on Host A, whose list holds the record as "Work". */
function mountRename(
  queryClient: QueryClient,
  handlers: MockHandlerMap<HostRpcRegistry>,
) {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-name-record",
    handlers,
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_A.hostId ? HOST_A : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-name-record",
    }),
  );
  const clientA = spine.createRequester(HOST_A);
  const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
    HOST_A.hostId,
    "providers.list",
    { native: null },
  );
  queryClient.setQueryData(listKey, recordProvidersList("Work"));

  // The list is observed, as under the dialog, so the reread refetches it.
  const { result } = renderHook(
    () => {
      useProvidersListForClient(clientA, {
        enabled: true,
        subscribed: true,
      });
      return useNameProfileRecordForClient(
        clientA,
        "claude-code",
        "record-environment",
      );
    },
    { wrapper: wrapperFor(queryClient) },
  );
  return { messenger, listKey, result };
}

describe("useNameProfileRecordForClient", () => {
  afterEach(() => cleanup());

  it("hands an accepted rename to the computer, so the list it rereads has the new name", async () => {
    const queryClient = createAppQueryClient();
    let authnName = "Work";
    let computerName = "Work";
    const signIn = createTestSignIn("user-1");
    auth.environmentCloud = () => signIn.environmentCloud();
    auth.nameProfileRecord.mockReset();
    auth.nameProfileRecord.mockImplementation(
      (_target, harnessId, change, _signal) => {
        authnName = change.name;
        return Promise.resolve({
          kind: "ok",
          profileId: change.profileId,
          harnessId,
          recordRevision: "2",
          name: change.name,
        });
      },
    );
    const { messenger, listKey, result } = mountRename(queryClient, {
      "providers.list": () => recordProvidersList(computerName),
      "environment.readNow": () => {
        computerName = authnName;
        return { applied: true };
      },
    });
    await act(() =>
      result.current.mutateAsync({
        providerId: "claude-code",
        profileId: "work",
        label: "Renamed",
        enabled: true,
        environmentProfileId: "work",
      }),
    );

    expect({
      handOvers: messenger.calls
        .filter((call) => call.method === "environment.readNow")
        .map((call) => [call.authority.endpoint.hostId, call.params]),
      listedNames: queryClient
        .getQueryData<ProvidersListResponse>(listKey)
        ?.providers.flatMap((provider) => provider.profiles)
        .map((profile) => profile.label),
    }).toEqual({
      handOvers: [[HOST_A.hostId, { environmentId: "record-environment" }]],
      listedNames: ["Renamed"],
    });
  });

  it("hands nothing to the computer when the sign-in changes while an accepted rename is in flight", async () => {
    const queryClient = createAppQueryClient();
    const signIn = createTestSignIn("user-1");
    auth.environmentCloud = () => signIn.environmentCloud();
    let accept: () => void = () => undefined;
    auth.nameProfileRecord.mockReset();
    auth.nameProfileRecord.mockImplementation(
      (_target, harnessId, change, _signal) =>
        new Promise((resolve) => {
          accept = () =>
            resolve({
              kind: "ok",
              profileId: change.profileId,
              harnessId,
              recordRevision: "2",
              name: change.name,
            });
        }),
    );
    const { messenger, result } = mountRename(queryClient, {
      "providers.list": () => recordProvidersList("Work"),
      "environment.readNow": () => ({ applied: true }),
    });
    let write: Promise<unknown> = Promise.resolve();
    act(() => {
      write = Promise.allSettled([
        result.current.mutateAsync({
          providerId: "claude-code",
          profileId: "work",
          label: "Renamed",
          enabled: true,
          environmentProfileId: "work",
        }),
      ]);
    });
    await waitFor(() =>
      expect(auth.nameProfileRecord).toHaveBeenCalledTimes(1),
    );

    act(() => signIn.switchTo("user-2"));
    await act(async () => {
      accept();
      await write;
    });

    expect(auth.nameProfileRecord).toHaveBeenCalledTimes(1);
    expect(
      messenger.calls
        .filter((call) => call.method === "environment.readNow")
        .map((call) => call.params),
    ).toEqual([]);
  });
});
