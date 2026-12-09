import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { EFFECTIVE_HOST_POST_SESSION_CEILING_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import type { HostFleetEntry } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { useHostClient } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  useDerivedEffectiveHostId,
  useEffectiveHostId,
} from "@/hooks/host/use-effective-host-id";
import { useComposerPlacement } from "@/hooks/host/use-composer-placement";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostQueries } from "@/hooks/host/use-host-queries";

class PoolRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = poolEntry.websocketUrl ?? "";
}

const COMPUTER_A = "computer-a";
const COMPUTER_B = "computer-b";
const PICK = "computer-p";
const INCUMBENT = "incumbent";

function relayComputer(hostId: string): HostFleetEntry {
  return { hostId, kind: "remote", route: "relay", teamOwned: false };
}

interface BatchView {
  readonly settled: boolean;
  readonly computerNeeded: boolean;
  readonly code: string | undefined;
}

const noProviders = { providers: [], native: null };

interface World {
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

/**
 * The app's runtime over the real selection-authority store, with the
 * messenger as the only fake: it records every frame a call would send.
 */
async function mountWorld(computers: ReadonlyArray<string>): Promise<World> {
  settleProcessHostRpcTierPlan(poolEntry);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-1",
    handlers: { "providers.list": () => noProviders },
  });
  const runnerHost = new PoolRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: computers.map((hostId) => remoteEntry(hostId, null)),
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({
        kind: "hosts",
        entries: computers.map((hostId) => remoteEntry(hostId, null)),
      }),
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
  });
  await directory.start();
  await directory.refresh();
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger,
    singleAttemptMessenger: null,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    connectionRegistry: null,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => useSelectionAuthorityStore.getState().effectiveHostId,
    servingDecision: () =>
      readHostServingDecision((hostId) => directory.findById(hostId)),
  });
  runtime.start();
  runtime.hostClient.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test-token",
      identity: {
        userId: "user-1",
        username: "User",
        providerHandle: "user",
      },
    }),
  );
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    </HostRuntimeContext.Provider>
  );
  onWorldDispose.push(() => {
    runtime.dispose();
    directory.dispose();
    auth.dispose();
    queryClient.clear();
  });
  return { messenger, Wrapper };
}

const onWorldDispose: Array<() => void> = [];

beforeEach(() => {
  useSelectionAuthorityStore.getState().reset();
});

afterEach(() => {
  cleanup();
  for (const dispose of onWorldDispose.splice(0)) dispose();
});

function useProvidersQuery() {
  const client = useHostClient();
  return useHostQuery({
    client,
    cacheKeyIdentity: undefined,
    method: "providers.list",
    params: { native: null },
    options: null,
  });
}

describe("a computer-only read while Traycer cloud serves", () => {
  it("settles at once with computerNeeded and sends nothing when no computer is effective", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    const { messenger, Wrapper } = await mountWorld([]);

    const rendered = renderHook(() => useProvidersQuery(), {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(rendered.result.current.isError).toBe(true);
    });
    expect(rendered.result.current.computerNeeded).toBe(true);
    expect(rendered.result.current.isPending).toBe(false);
    expect(rendered.result.current.error?.code).toBe("E_COMPUTER_NEEDED");
    expect(messenger.calls).toEqual([]);
  });

  it("does the same while the saved pick is only connecting, and never dials it", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [relayComputer(PICK)],
      savedPick: PICK,
    });
    const { messenger, Wrapper } = await mountWorld([PICK]);
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(authority.snapshot().effectiveHostId).toBe(PICK);

    const rendered = renderHook(() => useProvidersQuery(), {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(rendered.result.current.isError).toBe(true);
    });
    expect(rendered.result.current.computerNeeded).toBe(true);
    expect(rendered.result.current.error?.code).toBe("E_COMPUTER_NEEDED");
    expect(messenger.calls).toEqual([]);
    expect(authority.hasLiveTransport(PICK)).toBe(false);
  });

  it("gives every result of a batch the same computerNeeded", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    const { messenger, Wrapper } = await mountWorld([]);

    const rendered = renderHook(
      () => {
        const client = useHostClient();
        return useHostQueries<
          HostRpcRegistry,
          "providers.list",
          Array<BatchView>
        >({
          client,
          cacheKeyIdentity: undefined,
          requests: [
            { method: "providers.list", params: { native: null } },
            { method: "providers.list", params: { native: null } },
          ],
          options: { enabled: true },
          combine: (results) =>
            results.map((result) => ({
              settled: result.isError,
              computerNeeded: result.computerNeeded,
              code: result.error?.code,
            })),
        });
      },
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.every((result) => result.settled)).toBe(
        true,
      );
    });
    expect(
      rendered.result.current.map((result) => result.computerNeeded),
    ).toEqual([true, true]);
    expect(rendered.result.current.map((result) => result.code)).toEqual([
      "E_COMPUTER_NEEDED",
      "E_COMPUTER_NEEDED",
    ]);
    expect(messenger.calls).toEqual([]);
  });
});

describe("a failover where one computer serves while another is the pick", () => {
  it("sends computer work to the serving computer, which the composer names", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        relayComputer(COMPUTER_A),
        relayComputer(COMPUTER_B),
        relayComputer(INCUMBENT),
      ],
      savedPick: INCUMBENT,
      readyComputers: [INCUMBENT],
    });
    authority.loseSession(INCUMBENT);
    authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(await authority.activate(COMPUTER_A)).toEqual({ ok: true });
    authority.connectComputer(COMPUTER_B);
    authority.finishReturnDamping();
    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: COMPUTER_B,
    });
    expect(authority.snapshot().effectiveHostId).toBe(COMPUTER_A);
    const { messenger, Wrapper } = await mountWorld([
      COMPUTER_A,
      COMPUTER_B,
      INCUMBENT,
    ]);

    const rendered = renderHook(
      () => ({
        effective: useEffectiveHostId(),
        derived: useDerivedEffectiveHostId(),
        query: useProvidersQuery(),
        placement: useComposerPlacement(null),
      }),
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.query.isSuccess).toBe(true);
    });
    expect(rendered.result.current.effective).toBe(COMPUTER_B);
    expect(rendered.result.current.derived).toBe(COMPUTER_A);
    expect(rendered.result.current.query.computerNeeded).toBe(false);
    expect(
      messenger.calls.map((call) => call.authority.endpoint.hostId),
    ).toEqual([COMPUTER_B]);
    expect(rendered.result.current.placement.target.resolvedHostId).toBe(
      COMPUTER_B,
    );
  });
});

describe("a build with no pool", () => {
  it("reads the store's effective computer in each state it reaches", async () => {
    const authority = mountTestSelectionAuthority({
      hosts: [relayComputer(COMPUTER_A)],
      readyComputers: [COMPUTER_A],
      pool: "disabled",
    });
    const { Wrapper } = await mountWorld([COMPUTER_A]);
    const rendered = renderHook(() => useEffectiveHostId(), {
      wrapper: Wrapper,
    });
    const effectiveInStore = (): string | null =>
      useSelectionAuthorityStore.getState().effectiveHostId;

    expect(effectiveInStore()).toBe(COMPUTER_A);
    expect(rendered.result.current).toBe(effectiveInStore());

    authority.loseSession(COMPUTER_A);
    await waitFor(() => {
      expect(rendered.result.current).toBe(effectiveInStore());
    });
    expect(
      useSelectionAuthorityStore
        .getState()
        .leases.find((lease) => lease.hostId === COMPUTER_A)?.status,
    ).toBe("connecting");
    expect(rendered.result.current).toBe(COMPUTER_A);

    authority.publishFleet([], null);
    await waitFor(() => {
      expect(rendered.result.current).toBeNull();
    });
    expect(effectiveInStore()).toBeNull();
  });
});
