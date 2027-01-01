import { vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  HostRequestOptions,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { ArtifactTitlesBridge } from "@/components/layout/bridges/artifact-titles-bridge";
import { NotificationRow } from "@/components/notifications/notification-row";
import { AuthService } from "@/lib/auth/auth-service";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createAppQueryClient } from "@/lib/query-client";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

export const COMPUTER = "computer-a";
export const VIEWER = {
  userId: "viewer-1",
  userName: "viewer-1",
  email: "viewer-1@example.com",
};
export const VIEWER_CONTEXT = { userId: "viewer-1", username: "viewer-1" };

export const OWN_COMPUTER: RemoteHostDirectoryEntry = {
  ...remoteEntry(COMPUTER, null),
  owner: { kind: "user", id: "viewer-1" },
};
export const UNKNOWN_OWNER_COMPUTER = remoteEntry(COMPUTER, null);
export const TEAM_COMPUTER: RemoteHostDirectoryEntry = {
  ...remoteEntry(COMPUTER, null),
  owner: { kind: "team", id: "team-1", name: "Team" },
};
export const POOL_WITH_TITLES = [
  ...BASE_COMPUTER_METHODS,
  "epic.getArtifactTitles",
];

/** What is answered, for every artifact asked about. */
export const serverTitle =
  vi.fn<() => string | null | Promise<string | null>>();

class PoolRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = poolEntry.websocketUrl ?? "";
}

export function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function requestContextOf(userId: string) {
  return createRequestContextFixture({
    origin: "renderer",
    bearerToken: "token",
    identity: { userId, username: userId, providerHandle: userId },
  });
}

export interface AppInput {
  /** The person's computer: listed, ready and offering the method. */
  readonly computer: RemoteHostDirectoryEntry;
  readonly build: "pool" | "no-pool";
  /** The pool's handshake; null while there is none. */
  readonly poolMethods: ReadonlyArray<string> | null;
  /** When the transport is done with a call that was cancelled. */
  readonly cancelledCalls: "end-at-once" | "end-with-answer";
}

/** A transport that stays busy with a cancelled call until it is answered. */
class EndsWithAnswerMessenger extends MockHostMessenger<HostRpcRegistry> {
  override async request<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    const answered = serverTitle.mock.results.length;
    try {
      return await super.request(method, params, options);
    } catch (error) {
      await serverTitle.mock.results[answered]?.value;
      throw error;
    }
  }
}

export interface TitlesApp {
  /** Unmounts and ends the app, on the test's fake clock. */
  readonly dispose: () => Promise<void>;
  /** How many comment rows of the one artifact are drawn; 0 is a closed list. */
  readonly showRows: (rows: number) => void;
  readonly switchAccount: (userId: string) => void;
  /** The pool's connection is back, as the host client is told of it. */
  readonly recoverPool: () => void;
  readonly titleCalls: () => MockHostMessenger<HostRpcRegistry>["calls"];
}

/**
 * The app's runtime with the messenger as the only fake, and the bridge beside
 * one comment row whose list is open. The tier plan is frozen per process, so a
 * file mounts one kind of build.
 */
export async function mountTitlesApp(
  { computer, build, poolMethods, cancelledCalls }: AppInput,
  row: MergedNotificationRow,
): Promise<TitlesApp> {
  signIn("viewer-1");
  if (build === "pool") settleProcessHostRpcTierPlan(poolEntry);
  const queryClient = createAppQueryClient();
  let requestSeq = 0;
  const Messenger =
    cancelledCalls === "end-at-once"
      ? MockHostMessenger<HostRpcRegistry>
      : EndsWithAnswerMessenger;
  const messenger = new Messenger({
    registry: hostRpcRegistry,
    requestId: () => `titles-${++requestSeq}`,
    handlers: {
      "epic.getArtifactTitles": async ({ artifacts }) => {
        const title = await serverTitle();
        return {
          titles: artifacts.map((artifact) => ({ ...artifact, title })),
        };
      },
    },
  });
  const runnerHostInput = {
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [computer],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  };
  const runnerHost =
    build === "pool"
      ? new PoolRunnerHost(runnerHostInput)
      : new MockRunnerHost(runnerHostInput);
  const auth = new AuthService({ runnerHost });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({ kind: "hosts", entries: [computer] }),
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
  });
  await directory.start();
  await directory.refresh();
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: COMPUTER,
        kind: "remote",
        route: "relay",
        teamOwned: computer.owner?.kind === "team",
      },
    ],
    readyComputers: [COMPUTER],
    pool: build === "pool" ? "ready" : "disabled",
  });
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
  runtime.hostClient.setRequestContext(requestContextOf("viewer-1"));
  recordNegotiatedHostMethods(COMPUTER, POOL_WITH_TITLES);
  if (poolMethods !== null) {
    recordNegotiatedHostMethods(POOL_HOST_ID, poolMethods);
  }
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  const app = (rows: number) => (
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        <ArtifactTitlesBridge />
        <ul>
          {Array.from({ length: rows }, (_, at) => (
            <NotificationRow
              key={at}
              feedId={row.feedId}
              highlightRelocation={false}
              onActivate={vi.fn()}
              onAcknowledge={vi.fn()}
              virtual={undefined}
            />
          ))}
        </ul>
      </QueryClientProvider>
    </HostRuntimeContext.Provider>
  );
  vi.useFakeTimers();
  const view = render(app(1));
  return {
    dispose: async () => {
      cleanup();
      // A title's timer outlives the views; it runs out on this test's clock.
      await vi.advanceTimersByTimeAsync(60_000);
      runtime.dispose();
      directory.dispose();
      auth.dispose();
      queryClient.clear();
      resetNegotiatedManifests();
    },
    showRows: (rows) => view.rerender(app(rows)),
    switchAccount: (userId) =>
      act(() => {
        runtime.hostClient.setRequestContext(requestContextOf(userId));
        signIn(userId);
      }),
    recoverPool: () =>
      act(() => {
        runtime.hostClient.notifyHostAvailabilityRecovered(
          POOL_HOST_ID,
          "reconnect",
        );
      }),
    titleCalls: () =>
      messenger.calls.filter(
        (call) => call.method === "epic.getArtifactTitles",
      ),
  };
}
