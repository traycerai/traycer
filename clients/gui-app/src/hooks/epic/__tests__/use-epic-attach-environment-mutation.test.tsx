import { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  isAttachEnvironmentUnsupported,
  useEpicAttachEnvironment,
} from "../use-epic-attach-environment-mutation";
import {
  createAttachClientRig,
  type AttachClientRig,
} from "./attach-environment-client-rig";

const TEAM_ENVIRONMENT = {
  environmentId: "env-team-9",
  ownerKind: "organization" as const,
  ownerId: "team-9",
  roomId: "room-team-9",
  label: "Team",
  effectiveRole: "editor" as const,
  kind: "team" as const,
  hostCount: 1,
  providerHandle: "team-9",
};

function signedInResponse(userId: string): Response {
  return new Response(
    JSON.stringify({
      user: {
        id: userId,
        name: userId,
        providerId: `gh-${userId}`,
        providerHandle: userId,
        providerType: "GITHUB",
        email: `${userId}@example.com`,
        avatarUrl: null,
        activatedAt: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        lastSeenAt: null,
        privacyMode: false,
        isLearningEnabled: true,
      },
      userSubscription: {
        id: `sub-${userId}`,
        userID: userId,
        orgID: null,
        teamID: null,
        customerId: `cus-${userId}`,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "x-traycer-user-record-version": "2.0",
      },
    },
  );
}

/** Every step of the attach, in the order it went out. */
let events: string[] = [];
let rig: AttachClientRig;
let binding: HostRuntimeBinding<HostRpcRegistry>;
let attachTaskEnvironment: MockInstance<
  MockRunnerHost["attachTaskEnvironment"]
>;
let listEnvironments: MockInstance<MockRunnerHost["listEnvironments"]>;
let disposeBinding: () => void;

beforeEach(async () => {
  events = [];
  rig = createAttachClientRig((method) => events.push(method));
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  vi.stubGlobal("fetch", () => Promise.resolve(signedInResponse("person")));
  const auth = new AuthService({ runnerHost });
  await runnerHost.tokenStore.signIn(
    { token: "person-token", refreshToken: "person-token-refresh" },
    { id: "person", email: "person@example.com", name: "Person" },
  );
  await auth.start();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "person", userName: "Person", email: "person@example.com" },
      { userId: "person", username: "Person" },
      [],
    );
  listEnvironments = vi
    .spyOn(runnerHost, "listEnvironments")
    .mockImplementation(() => {
      events.push("auth.listEnvironments");
      return Promise.resolve({
        kind: "ok",
        list: { environments: [TEAM_ENVIRONMENT] },
      });
    });
  attachTaskEnvironment = vi
    .spyOn(runnerHost, "attachTaskEnvironment")
    .mockImplementation(() => {
      events.push("auth.attachTaskEnvironment");
      return Promise.resolve({ kind: "ok" });
    });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [] }),
    onRegistryPollTick: null,
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.getCredentialGeneration(),
    localHostIdSeeder: () => Promise.resolve("host-binding"),
  });
  const queryClient = new QueryClient();
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "binding-req",
      handlers: {},
    }),
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    connectionRegistry: null,
    selectedHostId: () => "host-binding",
    servingDecision: () => NO_SERVING_PEER_DECISION,
    singleAttemptMessenger: null,
  });
  binding = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: "host-binding",
  };
  disposeBinding = () => {
    runtime.dispose();
    directory.dispose();
    auth.dispose();
    queryClient.clear();
  };
});

afterEach(() => {
  cleanup();
  rig.dispose();
  disposeBinding();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useAuthStore.getState().setSignedOut();
});

function mountAttach(client: HostClient<HostRpcRegistry>) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    </HostRuntimeContext.Provider>
  );
  return renderHook(() => useEpicAttachEnvironment(client, "modal"), {
    wrapper,
  });
}

function attachRequest() {
  return {
    epicId: "epic-1",
    teamId: "team-9",
    operation: binding.auth.environmentCloud(),
  };
}

describe("useEpicAttachEnvironment on the modal surface", () => {
  it("attaches a task Traycer cloud serves on the person's sign-in, sending no computer prepare", async () => {
    const view = mountAttach(rig.poolClient);

    await view.result.current.mutateAsync(attachRequest());

    expect(rig.frames).toEqual([]);
    expect(listEnvironments).toHaveBeenCalledTimes(1);
    expect(attachTaskEnvironment).toHaveBeenCalledTimes(1);
    expect(attachTaskEnvironment).toHaveBeenCalledWith("person-token", {
      taskId: "epic-1",
      environmentId: TEAM_ENVIRONMENT.environmentId,
    });
    expect(events).toEqual([
      "auth.listEnvironments",
      "auth.attachTaskEnvironment",
    ]);
  });

  it("prepares the task on a computer before attaching it on the sign-in", async () => {
    const view = mountAttach(rig.computerClient);

    await view.result.current.mutateAsync(attachRequest());

    expect(events).toEqual([
      "epic.attachEnvironment",
      "auth.listEnvironments",
      "auth.attachTaskEnvironment",
    ]);
    expect(attachTaskEnvironment).toHaveBeenCalledWith("person-token", {
      taskId: "epic-1",
      environmentId: TEAM_ENVIRONMENT.environmentId,
    });
  });

  it.each([
    { when: "before", sent: [] },
    {
      when: "epic.attachEnvironment",
      sent: ["epic.attachEnvironment", "auth.listEnvironments"],
    },
    {
      when: "auth.listEnvironments",
      sent: ["epic.attachEnvironment", "auth.listEnvironments"],
    },
  ])(
    "attaches the task to no team once the computer has another owner, changed at: $when",
    async ({ when, sent }) => {
      const view = mountAttach(rig.computerClient);

      const attached = view.result.current.mutateAsync({
        ...attachRequest(),
        ownerKept: () => when !== "before" && !events.includes(when),
      });

      await expect(attached).rejects.toBeInstanceOf(HostRequestAbortedError);
      expect(events).toEqual(sent);
      expect(attachTaskEnvironment).not.toHaveBeenCalled();
    },
  );

  it("stops a prepare request still queued when the computer changes owner", async () => {
    const view = mountAttach(rig.computerClient);
    let asked = 0;

    const attached = view.result.current.mutateAsync({
      ...attachRequest(),
      // Kept when the request is made, changed by the time it leaves.
      ownerKept: () => ++asked === 1,
    });

    await expect(attached).rejects.toBeInstanceOf(HostRequestAbortedError);
    expect(events).toEqual([]);
  });

  it("reads a computer's E_HOST_UNSUPPORTED as a computer that predates the method, and attaches nothing", async () => {
    rig.prepareAnswer.current = () =>
      Promise.reject(
        new HostRpcError({
          code: "E_HOST_UNSUPPORTED",
          message: "unsupported",
          requestId: "req-old",
          method: "epic.attachEnvironment",
          fatalDetails: null,
        }),
      );
    const view = mountAttach(rig.computerClient);

    const error: unknown = await view.result.current
      .mutateAsync(attachRequest())
      .then(
        () => null,
        (failure: unknown) => failure,
      );

    expect(isAttachEnvironmentUnsupported(error)).toBe(true);
    expect(attachTaskEnvironment).not.toHaveBeenCalled();
    await waitFor(() => expect(view.result.current.isError).toBe(true));
  });

  it("does not read the cloud's E_COMPUTER_NEEDED as a computer that predates the method", async () => {
    const view = mountAttach(rig.cloudAliasClient);

    const error: unknown = await view.result.current
      .mutateAsync(attachRequest())
      .then(
        () => null,
        (failure: unknown) => failure,
      );

    expect(error).toBeInstanceOf(HostRpcError);
    expect(error instanceof HostRpcError ? error.code : null).toBe(
      "E_COMPUTER_NEEDED",
    );
    expect(isAttachEnvironmentUnsupported(error)).toBe(false);
    expect(rig.frames).toEqual([]);
    expect(attachTaskEnvironment).not.toHaveBeenCalled();
  });
});
