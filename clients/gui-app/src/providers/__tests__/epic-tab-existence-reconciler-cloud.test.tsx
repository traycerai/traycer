// The reconciler force-closes tabs of epics it believes are gone, so on
// Traycer cloud with no computer it keeps waiting for one: a cloud that cannot
// vouch for absence is never asked to, and no open tab is closed on its word.
// The REAL reconciler under the REAL runtime, with a recording transport for
// the pool.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  HostCompatibilityProvider,
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { EpicTabExistenceReconciler } from "@/providers/epic-tab-existence-reconciler";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  collectOpenEpicIds,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

const OPEN_EPIC_ID = "epic-open-unknown";

let messengers: MockHostMessenger<HostRpcRegistry>[] = [];

const messengerFactory: MessengerFactory<HostRpcRegistry> = (args) => {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: args.registry,
    requestId: () => "req-pool",
    handlers: {
      "epic.getTaskContexts": () => ({
        tasks: { [OPEN_EPIC_ID]: { status: "confirmed-absent" } },
      }),
    },
  });
  messengers.push(messenger);
  return messenger;
};

beforeEach(() => {
  messengers = [];
  settleProcessHostRpcTierPlan(poolEntry);
  mountTestSelectionAuthority({ hosts: [], readyComputers: [], pool: "ready" });
  recordNegotiatedHostMethods(POOL_HOST_ID, ["epic.getTaskContexts"]);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "test-user", userName: "Test User", email: "test@example.com" },
      { userId: "test-user", username: "Test User" },
      [],
    );
  useEpicCanvasStore.getState().openEpicTab(OPEN_EPIC_ID, "Open Epic");
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
  useEpicCanvasStore.getState().closeTabsForEpics([OPEN_EPIC_ID]);
});

describe("EpicTabExistenceReconciler on Traycer cloud with no computer", () => {
  it("sends nothing to the pool and keeps an open tab of an unknown task", async () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <RunnerHostProvider runnerHost={host}>
        <QueryClientProvider client={queryClient}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts" as const, entries: [] })
            }
            fallback={<div data-testid="runtime-fallback" />}
          >
            <HostCompatibilityProvider>
              <EpicTabExistenceReconciler />
            </HostCompatibilityProvider>
          </HostRuntimeProvider>
        </QueryClientProvider>
      </RunnerHostProvider>,
    );
    await waitFor(() => {
      expect(screen.queryByTestId("runtime-fallback")).toBeNull();
    });
    for (let turn = 0; turn < 5; turn += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }

    expect(
      messengers.flatMap((messenger) =>
        messenger.calls
          .filter((call) => call.method === "epic.getTaskContexts")
          .map((call) => call.authority.endpoint.hostId),
      ),
    ).toEqual([]);
    expect(collectOpenEpicIds()).toContain(OPEN_EPIC_ID);
    queryClient.clear();
  });
});
